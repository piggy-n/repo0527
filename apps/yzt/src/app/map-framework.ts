import type { Component } from 'vue';
import { useSessionStore } from '@/shared/auth/session-store';
import {
  DEFAULT_RUNTIME_CONFIG,
  fetchRuntimeConfig,
  type RuntimeConfig,
  type TiandituConfig
} from '@/shared/config/runtime-config';
import { NO_SERVER_BASEMAPS, type ServerBasemaps } from '@/shared/map/basemap/server-basemaps';
import type { MapBasemapRuntime } from '@/shared/map/basemap/tianditu-config';
import { loginToMap } from '@/shared/perf/login-to-map';
import { preloadRuntimeWhenIdle, whenBrowserIdle } from './map-preload';
import { markMapPage, preloadPagesAfterMap } from './page-preload';
import { pinia } from './pinia';
import { queryClient } from './query-client';

/** 地图的运行时（MapLibre，二三维共用，ADR 0147）：模块加载后先做全局设置，地图页分块也到了再预热 */
export interface MapRuntime {
  setup(): void;
  prewarm(): void;
}

/** 加载运行时，不做设置；动态导入，maplibre-gl 不进入口包（ADR 0019、0023） */
export function loadMapRuntime(): Promise<MapRuntime> {
  return import('./map-runtime').then(({ setupMapRuntime, prewarmMapRuntime }) => ({
    setup: setupMapRuntime,
    prewarm: prewarmMapRuntime
  }));
}

// 只用到探测函数；整个模块是动态导入的分块
type ServerBasemapProbeModule = Pick<typeof import('@/shared/map/basemap/server-basemap-probe'), 'probeServerBasemaps'>;

/**
 * 探测这台服务器有哪些服务器底图（ADR 0165 第 4 节、ADR 0198）：运行时启用天地图时不探测，也不加载探测的分块。
 * 探测导入 map-core 的读取器，所以动态导入，maplibre-gl 不进入口包。不拒绝：分块加载失败也按没有
 */
export function loadServerBasemaps(
  tianditu: TiandituConfig | null,
  loadProbe: () => Promise<ServerBasemapProbeModule> = () => import('@/shared/map/basemap/server-basemap-probe')
): Promise<ServerBasemaps> {
  if (tianditu) {
    return Promise.resolve(NO_SERVER_BASEMAPS);
  }
  return loadProbe().then(
    ({ probeServerBasemaps }) => probeServerBasemaps(),
    (error: unknown) => {
      console.warn('[basemap] 探测服务器底图的模块加载失败，这次浏览没有服务器底图', error);
      return NO_SERVER_BASEMAPS;
    }
  );
}

/**
 * 读取部署的运行时配置并按需探测服务器底图（ADR 0198）：
 * 先读 /runtime-config.json（异常安全回退到内网默认），公网直接跳过 /basemap/ 探测，内网再并发探测服务器底图
 */
export async function loadBasemapRuntime(
  loadConfig: () => Promise<RuntimeConfig> = fetchRuntimeConfig,
  loadProbe?: () => Promise<ServerBasemapProbeModule>
): Promise<MapBasemapRuntime> {
  const { tianditu } = await loadConfig().catch((error: unknown) => {
    console.warn('[runtime-config] 读不到部署的运行时配置，这次按内网默认（不请求天地图）', error);
    return DEFAULT_RUNTIME_CONFIG;
  });
  const servers = await loadServerBasemaps(tianditu, loadProbe);
  return { tianditu, servers };
}

let pageBasemapRuntime: Promise<MapBasemapRuntime> | undefined;

/** 整个文档读一次运行时配置并探测一次，各地图页和登录页的预加载共用结果；异常时按内网默认继续，刷新重试 */
export function basemapRuntimeOnce(
  load: () => Promise<MapBasemapRuntime> = loadBasemapRuntime
): Promise<MapBasemapRuntime> {
  pageBasemapRuntime ??= load();
  return pageBasemapRuntime;
}

// 地图首次稳定后在空闲时预加载全量区划几何：不阻塞首屏，不跳过省流量，仅登录态触发，动态导入不进入口包
function preloadRegionGeometryAfterMap(): void {
  whenBrowserIdle(() => {
    if (!useSessionStore(pinia).isActive()) {
      return;
    }
    void import('@/shared/map/region/queries').then(({ prefetchRegionGeometry }) =>
      prefetchRegionGeometry(queryClient)
    );
  });
}

/** 地图页运行时的可选配置 */
export interface MapRuntimeOptions {
  /** 地图首次稳定后是否空闲预加载全量区划几何；纯本地页面传 false 跳过 */
  readonly preloadRegions?: boolean;
}

/**
 * 地图页的加载函数（ADR 0061 第 2 节）：同时加载运行时、页面和底图运行时（配置 + 按需探测），都到了以后设置运行时、预热，
 * 再返回包了一层的页面（页面里的画布从这一层取预加载三维模块的函数和三维引擎，ADR 0079 第 2 节、ADR 0091；
 * 底图的拥有者从这一层取运行时天地图配置和服务器底图探测结果，ADR 0165 第 4 节、ADR 0198）。
 * 路由和登录页的预加载共用它；页面模块执行时不创建地图，所以设置放在页面加载之后也来得及
 */
export function withMapRuntime(
  loadPage: () => Promise<Component>,
  options?: MapRuntimeOptions
): () => Promise<Component>;
export function withMapRuntime(
  loadPage: () => Promise<Component>,
  loadRuntime: () => Promise<MapRuntime>,
  loadBasemap?: () => Promise<MapBasemapRuntime>,
  options?: MapRuntimeOptions
): () => Promise<Component>;
export function withMapRuntime(
  loadPage: () => Promise<Component>,
  loadRuntimeOrOptions: (() => Promise<MapRuntime>) | MapRuntimeOptions = loadMapRuntime,
  loadBasemap: () => Promise<MapBasemapRuntime> = basemapRuntimeOnce,
  extraOptions?: MapRuntimeOptions
): () => Promise<Component> {
  const loadRuntime = typeof loadRuntimeOrOptions === 'function' ? loadRuntimeOrOptions : loadMapRuntime;
  const options = typeof loadRuntimeOrOptions === 'function' ? extraOptions : loadRuntimeOrOptions;
  const preloadRegions = options?.preloadRegions ?? true;
  const preloadRegionsAfterMap = preloadRegions ? preloadRegionGeometryAfterMap : undefined;
  return markMapPage(async () => {
    const [runtime, page, { withRuntimeLoader }, basemap] = await Promise.all([
      loadRuntime(),
      loadPage(),
      import('./map-runtime-provider'),
      loadBasemap()
    ]);
    runtime.setup();
    // 两个分块都下完再预热：Worker 脚本不和它们抢带宽（实验里提前预热让 Slow 4G 的视图就绪晚了 0.8 秒）
    runtime.prewarm();
    loginToMap.mark('runtime');
    // 画布交来要预加载的内容（MapLibre 引擎的三维模块），这里只决定时机；别的页面的分块和区划边界几何也在这时预加载（ADR 0184）
    return withRuntimeLoader(
      page,
      load => {
        preloadRuntimeWhenIdle(load);
        preloadPagesAfterMap();
        preloadRegionsAfterMap?.();
      },
      basemap,
      preloadRegionsAfterMap
    );
  });
}
