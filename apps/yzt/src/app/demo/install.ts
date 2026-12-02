import { getAdapter } from 'axios';
import { appConfig } from '@/shared/config/app-config';
import type { HttpHooks, HttpMock } from '@/shared/http/configure';
import type { DemoData } from './demo-features';
import { DEMO_TILE_PROTOCOL, demoTileUrl } from './demo-resources';
import type { DemoTileProtocol } from './mock-tiles';

// 演示的 Mock 的安装（docs/demo/industry-space.md）：开关 VITE_DEMO_MOCK 打开时由 app 调用。
// 这里是一层薄壳，跟着 app/http.ts 进入口包；Mock 的处理函数、编码器和数据都在第一次用到时动态导入

// 第一次调用时加载，之后共用；加载失败时下次重新加载
function lazily<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined;
  return () => {
    if (!loading) {
      const started = load();
      loading = started;
      started.catch(() => {
        if (loading === started) {
          loading = undefined;
        }
      });
    }
    return loading;
  };
}

// 各资源的数据由用到它的接口或瓦片第一次读，接口和瓦片共用
const DEMO_DATA: DemoData = {
  enterprises: () => import('./enterprises').then(({ loadDemoEnterprises }) => loadDemoEnterprises()),
  buildings: () => import('./buildings').then(({ loadDemoBuildings }) => loadDemoBuildings())
};

// 不归 Mock 的请求交给浏览器的默认适配器，进度和取消照常
const backendAdapter = lazily(() =>
  import('./mock-backend').then(({ createDemoAdapter }) =>
    createDemoAdapter({ ...DEMO_DATA, fallback: getAdapter(['xhr', 'fetch']) })
  )
);

const tileProtocol = lazily(() =>
  import('./mock-tiles').then(({ createDemoTileProtocol }) => createDemoTileProtocol(DEMO_DATA))
);

/** 接口请求先给 Mock 后端，演示资源的瓦片地址改成自定义协议 */
export const DEMO_HTTP_MOCK = Object.freeze<HttpMock>({
  adapter: async config => (await backendAdapter())(config),
  mapUrl: demoTileUrl
});

/** 交给 configureHttp 的部分：开关打开时是 mock，关着时是空对象，请求和没有 Mock 时一样 */
export function demoHttpHooks(enabled = appConfig.demoMock): Pick<HttpHooks, 'mock'> {
  return enabled ? { mock: DEMO_HTTP_MOCK } : {};
}

/** 演示资源瓦片的协议处理函数：结构上和 maplibre-gl 的 AddProtocolAction 兼容 */
export const demoTileProtocol: DemoTileProtocol = async (request, abortController) =>
  (await tileProtocol())(request, abortController);

/**
 * 开关打开时注册演示资源瓦片的协议，关着时什么都不做。addProtocol 由地图页的运行时传入，maplibre-gl 不进入口包；
 * 协议对整个页面生效，重复注册是同一个处理函数
 */
export function installDemoTiles(
  addProtocol: (name: string, action: DemoTileProtocol) => void,
  enabled = appConfig.demoMock
): void {
  if (enabled) {
    addProtocol(DEMO_TILE_PROTOCOL, demoTileProtocol);
  }
}
