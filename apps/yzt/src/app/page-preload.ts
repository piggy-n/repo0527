import type { RouteComponent, RouteLocationNormalized, RouteRecordNormalized, Router } from 'vue-router';
import { RouteName } from '@/shared/router/route-names';
import { browserSaveData, type MapPreloadOptions, whenBrowserIdle } from './map-preload';

type LazyRouteComponent = () => Promise<RouteComponent>;

// 和 Vue Router 的判断一致：组件是对象，按需加载的是返回 Promise 的函数
function isLazy(component: unknown): component is LazyRouteComponent {
  return typeof component === 'function' && !('displayName' in component) && !('props' in component);
}

/** 路由表里还没加载过的页面，同一个加载函数只算一次；开发页不算（Vue Router 加载过的页面换成了组件本身） */
export function lazyPageLoaders(records: readonly RouteRecordNormalized[]): LazyRouteComponent[] {
  const loaders = new Set<LazyRouteComponent>();
  for (const record of records) {
    const component = record.components?.default;
    if (!record.path.startsWith('/dev/') && isLazy(component)) {
      loaders.add(component);
    }
  }
  return [...loaders];
}

const mapPageLoaders = new WeakSet<object>();

/** 登记地图页的加载函数（withMapRuntime 给出的）：进地图页时等画面第一次稳定再预加载别的页面 */
export function markMapPage<T extends object>(loader: T): T {
  mapPageLoaders.add(loader);
  return loader;
}

function isMapRoute(to: RouteLocationNormalized): boolean {
  return to.matched.some(record => {
    const component = record.components?.default;
    return component !== undefined && mapPageLoaders.has(component);
  });
}

let requestPreload: (() => void) | null = null;

/** 地图页的画面第一次稳定：可以预加载别的页面了（和三维模块的预加载同一个时机，ADR 0091） */
export function preloadPagesAfterMap(): void {
  requestPreload?.();
}

/**
 * 预加载各页面的分块（ADR 0184）：第一个页面加载完以后，浏览器空闲时调用路由表里每个还没加载的页面的加载函数，
 * 点菜单时不再下载，不用排在地图瓦片后面等连接。登录页上不做（和地图页的预加载抢带宽）；进的是地图页时等画面第一次稳定，
 * 别的页面在导航完成后。只做一次；省流量模式时跳过；失败时不提示、不重试，进入那个路由时照常加载
 */
export function setupPagePreload(router: Router, options: MapPreloadOptions = {}): void {
  const { whenIdle = whenBrowserIdle, saveData = browserSaveData } = options;
  let scheduled = false;
  const request = () => {
    if (scheduled || saveData()) {
      return;
    }
    scheduled = true;
    whenIdle(() => {
      for (const load of lazyPageLoaders(router.getRoutes())) {
        load().catch(() => undefined);
      }
    });
  };
  requestPreload = request;
  // 地图页的加载函数在导航完成后换成了组件，所以在导航开始时判断
  let toMap = false;
  router.beforeEach(to => {
    toMap = isMapRoute(to);
  });
  router.afterEach((to, _from, failure) => {
    if (!failure && to.name !== RouteName.login && !toMap) {
      request();
    }
  });
}
