import { describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { RouteName } from '@/shared/router/route-names';
import type { MapPreloadOptions } from './map-preload';
import { lazyPageLoaders, markMapPage, preloadPagesAfterMap, setupPagePreload } from './page-preload';
import { routes } from './router/routes';

const Empty = { render: () => null };
type Loader = () => Promise<typeof Empty>;

// 空闲回调由测试手动执行；两个路由共用一个加载函数，地图页用 markMapPage 登记，开发页不预加载
function setup(options: MapPreloadOptions = {}) {
  const shared = vi.fn<Loader>(() => Promise.resolve(Empty));
  const files = vi.fn<Loader>(() => Promise.reject(new Error('分块加载失败')));
  const map = markMapPage(vi.fn<Loader>(() => Promise.resolve(Empty)));
  const dev = vi.fn<Loader>(() => Promise.resolve(Empty));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: RouteName.login, component: Empty },
      { path: '/map', component: map },
      { path: '/users', component: shared },
      { path: '/roles', component: shared },
      { path: '/files', component: files },
      { path: '/dev/map', component: dev }
    ]
  });
  const idle: (() => void)[] = [];
  setupPagePreload(router, { whenIdle: callback => idle.push(callback), saveData: () => false, ...options });
  return { router, idle, shared, files, map, dev };
}

describe('setupPagePreload', () => {
  it('登录页上不安排；进了别的页面后安排一次，空闲时加载还没加载的页面，共用的加载函数只调一次，开发页不加载，失败不抛出', async () => {
    const { router, idle, shared, files, dev } = setup();

    await router.push('/login');
    expect(idle).toHaveLength(0);
    await router.push('/users');
    expect(idle).toHaveLength(1);
    expect(files).not.toHaveBeenCalled();
    idle[0]?.();

    // 进 /users 时路由调过一次；/roles 的记录还是加载函数，预加载只调它一次
    expect(shared).toHaveBeenCalledTimes(2);
    expect(files).toHaveBeenCalledTimes(1);
    expect(dev).not.toHaveBeenCalled();
    await router.push('/roles');
    expect(idle).toHaveLength(1);
  });

  it('进的是地图页时导航完成不安排，等画面第一次稳定（preloadPagesAfterMap）；之后的页面不再安排', async () => {
    const { router, idle, files } = setup();

    await router.push('/map');
    expect(idle).toHaveLength(0);
    preloadPagesAfterMap();
    expect(idle).toHaveLength(1);
    idle[0]?.();
    await router.push('/users');
    preloadPagesAfterMap();

    expect(idle).toHaveLength(1);
    expect(files).toHaveBeenCalledTimes(1);
  });

  it('省流量模式时不安排', async () => {
    const { router, idle } = setup({ saveData: () => true });

    await router.push('/users');
    preloadPagesAfterMap();

    expect(idle).toHaveLength(0);
  });
});

describe('lazyPageLoaders', () => {
  it('真实路由表：按需加载的页面都在里面，布局、登录页这类已经是组件的不算', () => {
    const router = createRouter({ history: createMemoryHistory(), routes });
    const loaders = lazyPageLoaders(router.getRoutes());
    const lazyRecords = router
      .getRoutes()
      .filter(record => !record.path.startsWith('/dev/') && typeof record.components?.default === 'function');

    expect(loaders.length).toBeGreaterThan(5);
    for (const record of lazyRecords) {
      expect(loaders).toContain(record.components?.default);
    }
  });
});
