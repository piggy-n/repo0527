import { type QueryClient, useQuery, VUE_QUERY_CLIENT } from '@tanstack/vue-query';
import { computed, type ComputedRef, hasInjectionContext, inject, type MaybeRefOrGetter } from 'vue';
import { fetchRegionTree, fetchRegionTreeGeometry, type RegionGeometryData } from './api';
import { LOCAL_REGION_CATALOG, type RegionCatalog } from './region-catalog';
import { type RegionBoundaryLoader, sharedRegionBoundaryLoader } from './region-geometry';

/** 行政区划目录与边界几何的 query key，会话内长期缓存、退出登录随 queryClient.clear 清空 */
export const regionKeys = {
  all: ['region'] as const,
  tree: () => [...regionKeys.all, 'tree'] as const,
  geometry: () => [...regionKeys.all, 'geometry'] as const
};

/** 脱离 VueQueryPlugin 的组件单测或浏览器测试返回 null，不触发 Vue 注入警告 */
export function tryUseQueryClient(): QueryClient | null {
  if (!hasInjectionContext()) {
    return null;
  }
  return inject<QueryClient | null>(VUE_QUERY_CLIENT, null);
}

/** 轻量区划目录查询选项 */
export function regionTreeQueryOptions() {
  return {
    queryKey: regionKeys.tree(),
    queryFn: ({ signal }: { readonly signal?: AbortSignal }) => fetchRegionTree(signal),
    staleTime: Infinity,
    gcTime: Infinity,
    structuralSharing: false
  };
}

/** 全量区划边界几何查询选项：关闭结构共享，避免对十几万顶点做深度对比 */
export function regionGeometryQueryOptions(queryClient?: QueryClient | null) {
  return {
    queryKey: regionKeys.geometry(),
    queryFn: async ({ signal }: { readonly signal?: AbortSignal }): Promise<RegionGeometryData> => {
      const data = await fetchRegionTreeGeometry(signal);
      if (queryClient && queryClient.getQueryData(regionKeys.tree()) === undefined) {
        queryClient.setQueryData(regionKeys.tree(), data.catalog);
      }
      return data;
    },
    staleTime: Infinity,
    gcTime: Infinity,
    structuralSharing: false
  };
}

/** 按需获取全量区划几何；并发调用由 TanStack Query 自动合并为单次请求 */
export function fetchRegionGeometry(queryClient: QueryClient): Promise<RegionGeometryData> {
  return queryClient.query(regionGeometryQueryOptions(queryClient));
}

/** 地图首次稳定后空闲预加载区划几何；失败静默，用户真正操作时仍按需重试 */
export function prefetchRegionGeometry(queryClient: QueryClient): Promise<void> {
  return queryClient.query(regionGeometryQueryOptions(queryClient)).then(
    () => undefined,
    () => undefined
  );
}

export interface RegionCatalogQuery {
  readonly catalog: ComputedRef<RegionCatalog | null>;
  readonly status: ComputedRef<'loading' | 'ready' | 'failed'>;
  readonly retry: () => void;
}

export interface UseRegionCatalogOptions {
  readonly enabled?: MaybeRefOrGetter<boolean>;
  /** 仅本地数据（指标 AI 计算、开发样例等）传 true，不请求区划接口 */
  readonly local?: boolean;
}

/**
 * 读取轻量区划目录（约 6 KB）：有查询缓存时走 `/api/query/region/tree`；
 * 未安装 VueQueryPlugin 或显式传 local 时直接给出本地静态目录
 */
export function useRegionCatalogQuery(options: UseRegionCatalogOptions = {}): RegionCatalogQuery {
  const queryClient = options.local ? null : tryUseQueryClient();
  if (!queryClient) {
    return {
      catalog: computed(() => LOCAL_REGION_CATALOG),
      status: computed(() => 'ready'),
      retry: () => undefined
    };
  }
  const query = useQuery({
    ...regionTreeQueryOptions(),
    enabled: options.enabled ?? true
  });
  const catalog = computed(() => query.data.value ?? null);
  const status = computed((): 'loading' | 'ready' | 'failed' => {
    if (catalog.value !== null) {
      return 'ready';
    }
    return query.isError.value ? 'failed' : 'loading';
  });
  return {
    catalog,
    status,
    retry: () => {
      void query.refetch();
    }
  };
}

/**
 * 订阅全量区划几何缓存：enabled 为 false 时只被动监听预加载结果，不主动发起请求；
 * enabled 变为 true 时立即拉取。未安装 VueQueryPlugin 时返回 null
 */
export function useRegionGeometryQuery(enabled: MaybeRefOrGetter<boolean> = false) {
  const queryClient = tryUseQueryClient();
  if (!queryClient) {
    return null;
  }
  return useQuery({
    ...regionGeometryQueryOptions(queryClient),
    enabled
  });
}

/** 基于 TanStack Query 缓存的区划边界加载器：区划定位、位置点、查询定位、监测指标和三维驾驶舱共用 */
export function createQueryRegionBoundaryLoader(queryClient: QueryClient): RegionBoundaryLoader {
  return {
    async load(region) {
      const data = await fetchRegionGeometry(queryClient);
      const boundary = data.boundaryOf(region.code);
      if (!boundary) {
        throw new Error(`边界数据里没有${region.name}（${region.code}）`);
      }
      return boundary;
    },

    async districtCodeAt(lngLat) {
      const data = await fetchRegionGeometry(queryClient);
      return data.districtCodeAt(lngLat);
    }
  };
}

/** 优先用测试注入的加载器；否则有查询缓存时走区划几何接口，脱离插件环境回退到本地静态边界 */
export function resolveRegionBoundaryLoader(injected?: RegionBoundaryLoader): RegionBoundaryLoader {
  if (injected) {
    return injected;
  }
  const queryClient = tryUseQueryClient();
  return queryClient ? createQueryRegionBoundaryLoader(queryClient) : sharedRegionBoundaryLoader();
}
