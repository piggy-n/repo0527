import { MAP_RUNTIME_PRELOAD, type MapRuntimePreloader } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Component, defineComponent, inject } from 'vue';
import type { TiandituConfig } from '@/shared/config/runtime-config';
import { NO_SERVER_BASEMAPS, SERVER_BASEMAPS, type ServerBasemaps } from '@/shared/map/basemap/server-basemaps';
import { type MapBasemapRuntime, TIANDITU_CONFIG } from '@/shared/map/basemap/tianditu-config';
import { loginToMap } from '@/shared/perf/login-to-map';
import * as mapPreload from './map-preload';
import {
  basemapRuntimeOnce,
  loadBasemapRuntime,
  loadMapRuntime,
  loadServerBasemaps,
  type MapRuntime,
  withMapRuntime
} from './map-framework';

// 由测试决定何时结束的加载
function pending<T>() {
  let settle: ((value: T) => void) | undefined;
  const promise = new Promise<T>(resolve => (settle = resolve));
  return { promise, resolve: (value: T) => settle?.(value) };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
});

const TIANDITU: TiandituConfig = { key: '0123456789abcdef0123456789abcdef' };
const SERVERS: ServerBasemaps = [
  { id: 'imagery', root: 'http://intranet.test/basemap/imagery/', thumbnail: 'data:image/png;base64,' }
];

describe('withMapRuntime', () => {
  it('同时开始加载运行时、页面和底图运行时；都到了以后先设置、再预热、再记下 runtime，最后给出包了一层的页面', async () => {
    const calls: string[] = [];
    vi.spyOn(loginToMap, 'mark').mockImplementation(step => calls.push(`mark ${step}`));
    const runtime = pending<MapRuntime>();
    const page = pending<Component>();
    const basemap = pending<MapBasemapRuntime>();
    const received: { tianditu?: TiandituConfig | null; servers?: ServerBasemaps } = {};
    const Page = defineComponent({
      name: 'Page',
      setup() {
        received.tianditu = inject(TIANDITU_CONFIG);
        received.servers = inject(SERVER_BASEMAPS);
        return () => null;
      }
    });
    const load = withMapRuntime(
      () => {
        calls.push('load page');
        return page.promise;
      },
      () => {
        calls.push('load runtime');
        return runtime.promise;
      },
      () => {
        calls.push('load basemap');
        return basemap.promise;
      }
    );

    const loading = load();
    expect(calls).toStrictEqual(['load runtime', 'load page', 'load basemap']);
    runtime.resolve({ setup: () => calls.push('setup'), prewarm: () => calls.push('prewarm') });
    await flush();
    // 页面还没到时不设置、不预热
    expect(calls).toStrictEqual(['load runtime', 'load page', 'load basemap']);
    page.resolve(Page);
    await flush();
    // 配置和探测还没结束时也不给出页面：底图的选项在拥有者创建时就确定（ADR 0165 第 4 节、ADR 0198）
    expect(calls).toStrictEqual(['load runtime', 'load page', 'load basemap']);
    basemap.resolve({ tianditu: null, servers: SERVERS });

    // 外面包了一层提供运行时的组件（ADR 0079 第 2 节），包装的行为见 map-runtime-provider 的测试
    const component = await loading;
    expect(component).not.toBe(Page);
    expect(component).toHaveProperty('name', 'MapRuntimeProvider');
    expect(calls).toStrictEqual(['load runtime', 'load page', 'load basemap', 'setup', 'prewarm', 'mark runtime']);
    // 配置和探测结果交给页面
    mount(component);
    expect(received.tianditu).toBeNull();
    expect(received.servers).toBe(SERVERS);
  });

  it('页面加载失败时不设置运行时，错误交给路由', async () => {
    const setup = vi.fn<() => void>();
    const load = withMapRuntime(
      () => Promise.reject(new Error('分块加载失败')),
      () => Promise.resolve({ setup, prewarm: vi.fn<() => void>() }),
      () => Promise.resolve({ tianditu: null, servers: NO_SERVER_BASEMAPS })
    );

    await expect(load()).rejects.toThrow('分块加载失败');
    expect(setup).not.toHaveBeenCalled();
  });

  it('传 preloadRegions: false 时不安排区划几何预加载与 2 秒兜底定时器', async () => {
    vi.useFakeTimers();
    const idle = vi.spyOn(mapPreload, 'whenBrowserIdle').mockImplementation(() => undefined);
    vi.spyOn(mapPreload, 'preloadRuntimeWhenIdle').mockImplementation(() => undefined);
    let preloader: MapRuntimePreloader | undefined;
    const Page = defineComponent({
      name: 'LocalPage',
      setup() {
        preloader = inject(MAP_RUNTIME_PRELOAD);
        return () => null;
      }
    });
    const load = withMapRuntime(
      () => Promise.resolve(Page),
      () => Promise.resolve({ setup: () => undefined, prewarm: () => undefined }),
      () => Promise.resolve({ tianditu: null, servers: NO_SERVER_BASEMAPS }),
      { preloadRegions: false }
    );

    const component = await load();
    const wrapper = mount(component);
    preloader?.(() => Promise.resolve());
    vi.advanceTimersByTime(3000);

    expect(idle).not.toHaveBeenCalled();
    wrapper.unmount();
    vi.useRealTimers();
  });
});

describe('loadServerBasemaps（ADR 0165 第 4 节、ADR 0198）', () => {
  it('启用天地图时不探测，也不加载探测的分块', async () => {
    const loadProbe = vi.fn<() => Promise<{ probeServerBasemaps: () => Promise<ServerBasemaps> }>>(() =>
      Promise.resolve({ probeServerBasemaps: () => Promise.resolve(SERVERS) })
    );

    await expect(loadServerBasemaps(TIANDITU, loadProbe)).resolves.toBe(NO_SERVER_BASEMAPS);
    expect(loadProbe).not.toHaveBeenCalled();
  });

  it('内网加载探测的分块，用默认的设置探测，结果原样交出', async () => {
    const probeServerBasemaps = vi.fn<() => Promise<ServerBasemaps>>(() => Promise.resolve(SERVERS));

    await expect(loadServerBasemaps(null, () => Promise.resolve({ probeServerBasemaps }))).resolves.toBe(SERVERS);
    expect(probeServerBasemaps).toHaveBeenCalledExactlyOnceWith();
  });

  it('探测的分块加载失败时不拒绝，记一条警告，按没有服务器底图', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(loadServerBasemaps(null, () => Promise.reject(new Error('分块加载失败')))).resolves.toBe(
      NO_SERVER_BASEMAPS
    );
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('loadBasemapRuntime（ADR 0198）', () => {
  it('公网运行时配置带天地图 key：跳过服务器底图探测', async () => {
    const loadProbe = vi.fn<() => Promise<{ probeServerBasemaps: () => Promise<ServerBasemaps> }>>();

    await expect(loadBasemapRuntime(() => Promise.resolve({ tianditu: TIANDITU }), loadProbe)).resolves.toStrictEqual({
      tianditu: TIANDITU,
      servers: NO_SERVER_BASEMAPS
    });
    expect(loadProbe).not.toHaveBeenCalled();
  });

  it('内网运行时配置 tianditu 为 null：探测服务器底图并返回结果', async () => {
    const probeServerBasemaps = vi.fn<() => Promise<ServerBasemaps>>(() => Promise.resolve(SERVERS));

    await expect(
      loadBasemapRuntime(() => Promise.resolve({ tianditu: null }), () => Promise.resolve({ probeServerBasemaps }))
    ).resolves.toStrictEqual({
      tianditu: null,
      servers: SERVERS
    });
  });

  it('运行时配置读取异常时安全回退到内网默认并继续探测服务器底图', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const probeServerBasemaps = vi.fn<() => Promise<ServerBasemaps>>(() => Promise.resolve(SERVERS));

    await expect(
      loadBasemapRuntime(() => Promise.reject(new Error('网络错误')), () => Promise.resolve({ probeServerBasemaps }))
    ).resolves.toStrictEqual({
      tianditu: null,
      servers: SERVERS
    });
    expect(warn).toHaveBeenCalledOnce();
  });

  it('整个文档读一次配置并探测一次：各地图页拿到同一个结果', async () => {
    const load = vi.fn<() => Promise<MapBasemapRuntime>>(() =>
      Promise.resolve({ tianditu: TIANDITU, servers: NO_SERVER_BASEMAPS })
    );
    const first = basemapRuntimeOnce(load);
    const second = basemapRuntimeOnce(load);

    expect(first).toBe(second);
    await expect(first).resolves.toStrictEqual({ tianditu: TIANDITU, servers: NO_SERVER_BASEMAPS });
    expect(load).toHaveBeenCalledOnce();
  });
});

describe('loadMapRuntime', () => {
  it('运行时是 map-runtime 的设置和预热', async () => {
    const runtime = await loadMapRuntime();
    const { setupMapRuntime, prewarmMapRuntime } = await import('./map-runtime');

    expect(runtime).toStrictEqual({ setup: setupMapRuntime, prewarm: prewarmMapRuntime });
  });
});
