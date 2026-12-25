import { MAP_RUNTIME_PRELOAD } from '@mx/map-vue';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent } from 'vue';
import { REGION_TREE_GEOMETRY_ENDPOINT } from '../region/api';
import { prefetchRegionGeometry } from '../region/queries';
import { regionGeometryResponse } from '../region/test-data';
import { BOUNDARY_OPTIONS } from './boundary-style';
import { type Boundaries, useBoundaries } from './useBoundaries';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// 每个打开的级别一个数据源，从下到上
function levelSources(boundaries: Boundaries) {
  return Object.keys(boundaries.deriveGroup().sources);
}

function opacities(boundaries: Boundaries) {
  return boundaries.deriveGroup().layers.map(layer => (layer.type === 'line' ? layer.paint?.['line-opacity'] : undefined));
}

describe('useBoundaries', () => {
  it('进入页面时只显示省界，透明度 1', () => {
    const boundaries = useBoundaries();

    expect(boundaries.options).toBe(BOUNDARY_OPTIONS);
    expect(boundaries.visible.value).toStrictEqual({ province: true, city: false, county: false });
    expect(boundaries.opacity.value).toBe(1);
    expect(levelSources(boundaries)).toStrictEqual(['boundaries-province']);
  });

  it('打开、关闭某一级后推导随之变化，其他级别不变', () => {
    const boundaries = useBoundaries();

    boundaries.setVisible('county', true);
    expect(boundaries.visible.value).toStrictEqual({ province: true, city: false, county: true });
    expect(levelSources(boundaries)).toStrictEqual(['boundaries-county', 'boundaries-province']);

    boundaries.setVisible('province', false);
    expect(levelSources(boundaries)).toStrictEqual(['boundaries-county']);
  });

  it('透明度作用于所有打开的级别', () => {
    const boundaries = useBoundaries();
    boundaries.setVisible('city', true);
    const full = opacities(boundaries);

    boundaries.setOpacity(0.5);

    expect(boundaries.opacity.value).toBe(0.5);
    // 市界、省界的每一条线（色带、白边、核心线）都减半
    expect(full).toHaveLength(5);
    expect(opacities(boundaries)).toStrictEqual(full.map(value => (typeof value === 'number' ? value / 2 : value)));
  });

  it('包进 computed 时只在状态变化后重新推导；相同的显隐和透明度不触发', () => {
    const boundaries = useBoundaries();
    boundaries.setOpacity(0.6);
    const group = computed(() => boundaries.deriveGroup());
    const initial = group.value;

    boundaries.setVisible('province', true);
    boundaries.setVisible('city', false);
    boundaries.setOpacity(0.6);

    expect(group.value).toBe(initial);

    boundaries.setVisible('city', true);

    expect(group.value).not.toBe(initial);
  });

  it.each([-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY])('透明度为 %s 时抛错，状态不变', value => {
    const boundaries = useBoundaries();
    boundaries.setOpacity(0.3);

    expect(() => boundaries.setOpacity(value)).toThrow(RangeError);
    expect(boundaries.opacity.value).toBe(0.3);
  });

  it('透明度可以是 0 和 1', () => {
    const boundaries = useBoundaries();

    expect(() => boundaries.setOpacity(0)).not.toThrow();
    expect(boundaries.opacity.value).toBe(0);
    expect(() => boundaries.setOpacity(1)).not.toThrow();
    expect(boundaries.opacity.value).toBe(1);
  });

  it('每次调用各有一份状态', () => {
    const first = useBoundaries();
    const second = useBoundaries();

    first.setVisible('city', true);

    expect(second.visible.value.city).toBe(false);
  });

  it('初始存在可见边界（默认省界）时，即使带地图预加载器也立即拉取接口边界', async () => {
    const hits = vi.fn<() => void>();
    server.use(
      mock.get(`/backend${REGION_TREE_GEOMETRY_ENDPOINT}`, () => {
        hits();
        return HttpResponse.json(regionGeometryResponse());
      })
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let owner: Boundaries | undefined;
    const Host = defineComponent(() => {
      owner = useBoundaries();
      return () => null;
    });
    mount(Host, {
      global: {
        plugins: [[VueQueryPlugin, { queryClient }]],
        provide: { [MAP_RUNTIME_PRELOAD as symbol]: () => undefined }
      }
    });

    await vi.waitFor(() => expect(owner && levelSources(owner)).toStrictEqual(['boundaries-province']));
    expect(hits).toHaveBeenCalledOnce();
  });

  it('初始边界全关且带地图预加载器时等待预加载，预加载到位后再勾选可立即渲染接口边界', async () => {
    const hits = vi.fn<() => void>();
    server.use(
      mock.get(`/backend${REGION_TREE_GEOMETRY_ENDPOINT}`, () => {
        hits();
        return HttpResponse.json(regionGeometryResponse());
      })
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let owner: Boundaries | undefined;
    const Host = defineComponent(() => {
      owner = useBoundaries({ initialVisible: { province: false, city: false, county: false } });
      return () => null;
    });
    mount(Host, {
      global: {
        plugins: [[VueQueryPlugin, { queryClient }]],
        provide: { [MAP_RUNTIME_PRELOAD as symbol]: () => undefined }
      }
    });

    await new Promise(resolve => setTimeout(resolve, 10));
    expect(hits).not.toHaveBeenCalled();
    expect(owner?.deriveGroup()).toStrictEqual({ sources: {}, layers: [] });

    await prefetchRegionGeometry(queryClient);
    owner?.setVisible('province', true);
    await vi.waitFor(() => expect(owner && levelSources(owner)).toStrictEqual(['boundaries-province']));
    expect(hits).toHaveBeenCalledOnce();
  });

  it('初始边界全关且预加载尚未触发时，用户手动打开边界立即拉取接口几何', async () => {
    const hits = vi.fn<() => void>();
    server.use(
      mock.get(`/backend${REGION_TREE_GEOMETRY_ENDPOINT}`, () => {
        hits();
        return HttpResponse.json(regionGeometryResponse());
      })
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let owner: Boundaries | undefined;
    const Host = defineComponent(() => {
      owner = useBoundaries({ initialVisible: { province: false, city: false, county: false } });
      return () => null;
    });
    mount(Host, {
      global: {
        plugins: [[VueQueryPlugin, { queryClient }]],
        provide: { [MAP_RUNTIME_PRELOAD as symbol]: () => undefined }
      }
    });

    await new Promise(resolve => setTimeout(resolve, 10));
    expect(hits).not.toHaveBeenCalled();

    owner?.setVisible('city', true);
    await vi.waitFor(() => expect(owner && levelSources(owner)).toStrictEqual(['boundaries-city']));
    expect(hits).toHaveBeenCalledOnce();
  });

  it('传 source: local 时不请求后端区划几何接口，始终使用本地静态边界', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let owner: Boundaries | undefined;
    const Host = defineComponent(() => {
      owner = useBoundaries({ source: 'local' });
      return () => null;
    });
    mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });

    expect(owner?.status.value).toBe('ready');
    expect(owner && levelSources(owner)).toStrictEqual(['boundaries-province']);
  });

  it('初始拉取或手动勾选失败后状态为 failed，调用 retry 或再次勾选可重新拉取恢复边界', async () => {
    let fail = true;
    const hits = vi.fn<() => void>();
    server.use(
      mock.get(`/backend${REGION_TREE_GEOMETRY_ENDPOINT}`, () => {
        hits();
        if (fail) {
          return HttpResponse.json({ code: 500, msg: '异常' }, { status: 500 });
        }
        return HttpResponse.json(regionGeometryResponse());
      })
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let owner: Boundaries | undefined;
    const Host = defineComponent(() => {
      owner = useBoundaries();
      return () => null;
    });
    mount(Host, {
      global: {
        plugins: [[VueQueryPlugin, { queryClient }]],
        provide: { [MAP_RUNTIME_PRELOAD as symbol]: () => undefined }
      }
    });

    // 初始自动拉取失败 -> 状态变为 failed
    await vi.waitFor(() => expect(owner?.status.value).toBe('failed'));
    expect(hits).toHaveBeenCalledTimes(1);

    // 手动勾选某一级仍失败
    owner?.setVisible('city', true);
    await vi.waitFor(() => expect(hits).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(owner?.status.value).toBe('failed'));

    // 服务恢复后再次勾选任一级别，应主动 refetch 并恢复渲染
    fail = false;
    owner?.setVisible('county', true);
    await vi.waitFor(() => expect(owner?.status.value).toBe('ready'));
    expect(owner && levelSources(owner)).toStrictEqual([
      'boundaries-county',
      'boundaries-city',
      'boundaries-province'
    ]);
    expect(hits).toHaveBeenCalledTimes(3);
  });

  it('拉取失败且用户未改勾选时，点击 retry 也能重新拉取并恢复边界', async () => {
    let fail = true;
    server.use(
      mock.get(`/backend${REGION_TREE_GEOMETRY_ENDPOINT}`, () =>
        fail
          ? HttpResponse.json({ code: 500, msg: '异常' }, { status: 500 })
          : HttpResponse.json(regionGeometryResponse())
      )
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let owner: Boundaries | undefined;
    const Host = defineComponent(() => {
      owner = useBoundaries({ initialVisible: { province: true, city: true, county: true } });
      return () => null;
    });
    mount(Host, {
      global: {
        plugins: [[VueQueryPlugin, { queryClient }]],
        provide: { [MAP_RUNTIME_PRELOAD as symbol]: () => undefined }
      }
    });

    await vi.waitFor(() => expect(owner?.status.value).toBe('failed'));

    fail = false;
    owner?.retry();
    await vi.waitFor(() => expect(owner?.status.value).toBe('ready'));
    expect(owner && levelSources(owner)).toStrictEqual([
      'boundaries-county',
      'boundaries-city',
      'boundaries-province'
    ]);
  });
});
