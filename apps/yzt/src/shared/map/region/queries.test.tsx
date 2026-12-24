import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref, shallowRef } from 'vue';
import { useLocationPoint } from '../location/useLocationPoint';
import { REGION_TREE_ENDPOINT, REGION_TREE_GEOMETRY_ENDPOINT } from './api';
import { createRegionCatalog } from './region-catalog';
import {
  createQueryRegionBoundaryLoader,
  fetchRegionGeometry,
  prefetchRegionGeometry,
  regionKeys,
  useRegionCatalogQuery,
  useRegionGeometryQuery
} from './queries';
import { regionGeometryResponse, regionTreeResponse } from './test-data';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function createClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

describe('region queries', () => {
  it('useRegionCatalogQuery 走轻量目录接口且不拉取全量几何；脱离插件时回退本地目录', async () => {
    const treeHits = vi.fn<() => void>();
    server.use(
      mock.get(`/backend${REGION_TREE_ENDPOINT}`, () => {
        treeHits();
        return HttpResponse.json(regionTreeResponse());
      })
    );

    const queryClient = createClient();
    let result: ReturnType<typeof useRegionCatalogQuery> | undefined;
    const Host = defineComponent(() => {
      result = useRegionCatalogQuery();
      return () => null;
    });

    mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
    await vi.waitFor(() => expect(result?.status.value).toBe('ready'));
    expect(result?.catalog.value?.cities).toHaveLength(13);
    expect(treeHits).toHaveBeenCalledOnce();

    // 不安装 VueQueryPlugin 时立即返回本地目录，不发请求
    let offline: ReturnType<typeof useRegionCatalogQuery> | undefined;
    const OfflineHost = defineComponent(() => {
      offline = useRegionCatalogQuery();
      return () => null;
    });
    mount(OfflineHost);
    expect(offline?.status.value).toBe('ready');
    expect(offline?.catalog.value?.cities).toHaveLength(13);
    expect(treeHits).toHaveBeenCalledOnce();
  });

  it('全量几何并发获取与预加载自动合并为单次请求，完成后同步填充轻量目录缓存，退出清空后重新拉取', async () => {
    const geometryHits = vi.fn<() => void>();
    server.use(
      mock.get(`/backend${REGION_TREE_GEOMETRY_ENDPOINT}`, () => {
        geometryHits();
        return HttpResponse.json(regionGeometryResponse());
      })
    );

    const queryClient = createClient();
    const loader = createQueryRegionBoundaryLoader(queryClient);

    // 并发触发：预加载 + 区划加载 + 落区判断只发一次 HTTP 请求
    const [boundary, district] = await Promise.all([
      loader.load({ code: '320100', name: '南京市', level: 'city', cityCode: '320100' }),
      loader.districtCodeAt([118.79786, 32.04864]),
      prefetchRegionGeometry(queryClient)
    ]);

    expect(geometryHits).toHaveBeenCalledOnce();
    expect(boundary.code).toBe('320100');
    expect(district).toBe('320102');
    // 几何加载完成后自动填充 tree 缓存
    expect(queryClient.getQueryData(regionKeys.tree())).toBeDefined();

    // 再次获取直接命中缓存且保持原始对象引用（关闭 structuralSharing）
    const first = await fetchRegionGeometry(queryClient);
    const second = await fetchRegionGeometry(queryClient);
    expect(first).toBe(second);
    expect(geometryHits).toHaveBeenCalledOnce();

    // 退出登录清空缓存后下次再拉取
    queryClient.clear();
    expect(queryClient.getQueryData(regionKeys.geometry())).toBeUndefined();
    await fetchRegionGeometry(queryClient);
    expect(geometryHits).toHaveBeenCalledTimes(2);
  });

  it('useRegionGeometryQuery 在 enabled 为 false 时不主动请求，预加载写入缓存后被动响应', async () => {
    const geometryHits = vi.fn<() => void>();
    server.use(
      mock.get(`/backend${REGION_TREE_GEOMETRY_ENDPOINT}`, () => {
        geometryHits();
        return HttpResponse.json(regionGeometryResponse());
      })
    );

    const queryClient = createClient();
    const enabled = ref(false);
    let query: ReturnType<typeof useRegionGeometryQuery> | undefined;
    const Host = defineComponent(() => {
      query = useRegionGeometryQuery(enabled);
      return () => null;
    });

    mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(geometryHits).not.toHaveBeenCalled();
    expect(query?.data.value).toBeUndefined();

    // 模拟地图稳定后的空闲预加载
    await prefetchRegionGeometry(queryClient);
    await vi.waitFor(() => expect(query?.data.value?.collections.province.features).toHaveLength(1));
    expect(geometryHits).toHaveBeenCalledOnce();
  });

  it('轻量目录接口先发失败时，useLocationPoint 落入新增功能区先保留代码，目录恢复后自动刷新为完整区划', async () => {
    server.use(
      mock.get(`/backend${REGION_TREE_ENDPOINT}`, () => HttpResponse.json({ code: 500, msg: '异常' }, { status: 500 }))
    );

    const queryClient = createClient();
    const map = {
      useCamera: () => shallowRef({ center: [119, 32] as [number, number], zoom: 7, bearing: 0, pitch: 0 }),
      releaseTool: () => undefined,
      runCameraOperation: () => undefined
    };
    let owner: ReturnType<typeof useLocationPoint> | undefined;
    const Host = defineComponent(() => {
      owner = useLocationPoint(map, { regions: { districtCodeAt: () => Promise.resolve('320513') } });
      return () => null;
    });
    mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });

    owner?.place([120.72, 31.32], 'pick');
    await vi.waitFor(() =>
      expect(owner?.region.value).toStrictEqual({ kind: 'ready', region: null, code: '320513' })
    );

    const online = createRegionCatalog({ code: '320000', name: '江苏省' }, [
      { code: '320500', name: '苏州市', districts: [{ code: '320513', name: '苏州工业园区' }] }
    ]);
    queryClient.setQueryData(regionKeys.tree(), online);
    await vi.waitFor(() =>
      expect(owner?.region.value).toStrictEqual({
        kind: 'ready',
        region: { code: '320513', name: '苏州工业园区', level: 'district', cityCode: '320500' }
      })
    );
  });
});
