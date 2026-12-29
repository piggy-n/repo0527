import { hashKey, useQuery } from '@tanstack/vue-query';
import { computed, type ComputedRef, type MaybeRefOrGetter, onScopeDispose, shallowRef, toValue, watch } from 'vue';
import { createAreaAnalyzer } from '@/shared/map/area/area-analyzer';
import { readShpGeometry, type ShpGeometryResult } from './shp-geometry';
import {
  fetchStatAggregate,
  fetchStatFields,
  fetchStatIndicators,
  fetchStatLayers,
  type StatAggregateResult,
  type StatFieldsParams,
  type StatIndicatorCode,
  type StatIndicatorsParams,
  type StatScopeParams
} from './stat-api';

/** 聚合查询缓存参数：后端一次返回 sum / avg / ratio 全部度量，缓存键不随前端计算方法组合变化 */
export type StatAggregateQueryParams = StatScopeParams & {
  readonly layerCode: string;
  readonly property: string;
  readonly year: number;
  readonly conditions: string;
  readonly dimension: string;
  readonly indicator: StatIndicatorCode;
};

export type StatFieldTarget = StatFieldsParams;

export type StatIndicatorTarget = StatIndicatorsParams;

export interface ShpGeometryTarget {
  readonly fileId: number;
  readonly file: File;
}

const normalizedFieldTarget = (target: StatFieldTarget | null) =>
  target ? { ...target, property: target.property.toUpperCase() } : null;

const normalizedAggregateParams = (params: StatAggregateQueryParams | null) =>
  params ? { ...params, property: params.property.toUpperCase() } : null;

/** 数据查询统计的 query key 只在这里拼 */
export const dataQueryStatKeys = {
  all: ['data-query-stat'] as const,
  layers: () => [...dataQueryStatKeys.all, 'layers'] as const,
  indicators: (target: StatIndicatorTarget | null) =>
    [...dataQueryStatKeys.all, 'indicators', normalizedFieldTarget(target)] as const,
  fields: (target: StatFieldTarget | null) =>
    [...dataQueryStatKeys.all, 'fields', normalizedFieldTarget(target)] as const,
  aggregate: (params: StatAggregateQueryParams | null) =>
    [...dataQueryStatKeys.all, 'aggregate', normalizedAggregateParams(params)] as const,
  shpGeometry: (fileId: number | null) => [...dataQueryStatKeys.all, 'shp-geometry', fileId] as const
};

/** 全部可统计图层列表（静态元数据，停留期间长缓存） */
export function useStatLayersQuery(enabled: MaybeRefOrGetter<boolean>) {
  return useQuery({
    queryKey: dataQueryStatKeys.layers(),
    queryFn: ({ signal }) => fetchStatLayers(undefined, signal),
    enabled: computed(() => toValue(enabled)),
    staleTime: 10 * 60 * 1000
  });
}

/** 图层的动态统计指标列表（POST /api/query-stat/indicators，按资源与年份缓存并核对归属） */
export function useStatIndicatorsQuery(target: ComputedRef<StatIndicatorTarget | null>) {
  const currentKey = computed(() => hashKey([normalizedFieldTarget(target.value)]));
  const query = useQuery({
    queryKey: computed(() => dataQueryStatKeys.indicators(target.value)),
    queryFn: async ({ queryKey: [, , params], signal }) => {
      if (params === null) {
        throw new Error('缺少图层目标');
      }
      const indicators = await fetchStatIndicators(params, signal);
      return { key: hashKey([params]), indicators };
    },
    enabled: computed(() => target.value !== null),
    staleTime: 5 * 60 * 1000
  });
  const syncedKey = shallowRef(currentKey.value);
  watch(currentKey, next => {
    syncedKey.value = next;
  });
  const synced = computed(() => syncedKey.value === currentKey.value);
  const data = computed(() =>
    query.data.value?.key === currentKey.value ? query.data.value.indicators : undefined
  );
  const isError = computed(() => synced.value && query.isError.value);
  const refetch = (...args: Parameters<typeof query.refetch>) => {
    syncedKey.value = currentKey.value;
    return query.refetch(...args);
  };
  return { ...query, data, isError, refetch };
}

/** 将上传的 SHP / ZIP 文件在 Worker 中异步解析并按需简化为 GeoJSON 几何字符串，按 fileId 长期缓存 */
export function useShpGeometryQuery(target: ComputedRef<ShpGeometryTarget | null>) {
  // Worker 在首次 SHP 解析请求时才按需创建，作用域销毁时释放（ADR 0023、0025）
  const analyzer = typeof Worker === 'undefined' ? null : createAreaAnalyzer();
  onScopeDispose(() => analyzer?.[Symbol.dispose]());
  const currentId = computed(() => target.value?.fileId ?? null);
  const query = useQuery({
    queryKey: computed(() => dataQueryStatKeys.shpGeometry(currentId.value)),
    queryFn: async ({ signal }): Promise<{ readonly fileId: number; readonly result: ShpGeometryResult }> => {
      const current = target.value;
      if (!current) {
        throw new Error('缺少 SHP 文件');
      }
      return { fileId: current.fileId, result: await readShpGeometry(current.file, { analyzer, signal }) };
    },
    enabled: computed(() => target.value !== null),
    staleTime: Infinity
  });
  const syncedId = shallowRef(currentId.value);
  watch(currentId, next => {
    syncedId.value = next;
  });
  const synced = computed(() => syncedId.value === currentId.value);
  const data = computed(() => (query.data.value?.fileId === currentId.value ? query.data.value.result : undefined));
  const isError = computed(() => synced.value && query.isError.value);
  return { ...query, data, isError };
}

/** 图层在当前属性条件下的可选统计维度字段（POST /api/query-stat/fields） */
export function useStatFieldsQuery(target: ComputedRef<StatFieldTarget | null>) {
  const currentKey = computed(() => hashKey([normalizedFieldTarget(target.value)]));
  const query = useQuery({
    queryKey: computed(() => dataQueryStatKeys.fields(target.value)),
    queryFn: async ({ queryKey: [, , params], signal }) => {
      if (params === null) {
        throw new Error('缺少图层目标');
      }
      const fields = await fetchStatFields(params, signal);
      return { key: hashKey([params]), fields };
    },
    enabled: computed(() => target.value !== null),
    staleTime: 5 * 60 * 1000
  });
  const syncedKey = shallowRef(currentKey.value);
  watch(currentKey, next => {
    syncedKey.value = next;
  });
  const synced = computed(() => syncedKey.value === currentKey.value);
  const data = computed(() => (query.data.value?.key === currentKey.value ? query.data.value.fields : undefined));
  const isError = computed(() => synced.value && query.isError.value);
  const refetch = (...args: Parameters<typeof query.refetch>) => {
    syncedKey.value = currentKey.value;
    return query.refetch(...args);
  };
  return { ...query, data, isError, refetch };
}

interface OwnedAggregateResult {
  readonly requestKey: string;
  readonly result: StatAggregateResult;
}

/**
 * 按维度聚合统计：用 requestKey 核对归属，切对象、改条件或切维度时不泄露上一轮结果；
 * 后端一次返回 sum / avg / ratio 全部度量，请求固定传 method: 'sum' 复用缓存
 */
export function useStatAggregateQuery(params: ComputedRef<StatAggregateQueryParams | null>) {
  const currentKey = computed(() => hashKey([normalizedAggregateParams(params.value)]));
  const query = useQuery({
    queryKey: computed(() => dataQueryStatKeys.aggregate(params.value)),
    queryFn: async ({ queryKey: [, , target], signal }): Promise<OwnedAggregateResult> => {
      if (target === null) {
        throw new Error('缺少统计聚合参数');
      }
      const result = await fetchStatAggregate({ ...target, method: 'sum' }, signal);
      return { requestKey: hashKey([target]), result };
    },
    enabled: computed(() => params.value !== null),
    staleTime: 5 * 60 * 1000
  });
  const syncedKey = shallowRef(currentKey.value);
  watch(currentKey, next => {
    syncedKey.value = next;
  });
  const synced = computed(() => syncedKey.value === currentKey.value);
  const data = computed(() =>
    query.data.value?.requestKey === currentKey.value ? query.data.value.result : undefined
  );
  const isError = computed(() => synced.value && query.isError.value);
  const error = computed(() => (synced.value ? query.error.value : null));
  const refetch = (...args: Parameters<typeof query.refetch>) => {
    syncedKey.value = currentKey.value;
    return query.refetch(...args);
  };
  return { ...query, data, isError, error, refetch };
}
