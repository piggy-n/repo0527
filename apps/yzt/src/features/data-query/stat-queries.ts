import { hashKey, useQuery } from '@tanstack/vue-query';
import { computed, type ComputedRef, type MaybeRefOrGetter, shallowRef, toValue, watch } from 'vue';
import {
  fetchStatAggregate,
  fetchStatFields,
  fetchStatIndicators,
  fetchStatLayers,
  type StatAggregateResult,
  type StatIndicatorCode
} from './stat-api';

/** 聚合查询缓存参数：后端一次返回 sum / avg / ratio 全部度量，缓存键不随前端计算方法组合变化 */
export interface StatAggregateQueryParams {
  readonly property: string;
  readonly year: number;
  readonly xzqdm: string;
  readonly dimension: string;
  readonly indicator: StatIndicatorCode;
}

export interface StatFieldTarget {
  readonly property: string;
  readonly year: number;
}

/** 数据查询统计的 query key 只在这里拼 */
export const dataQueryStatKeys = {
  all: ['data-query-stat'] as const,
  layers: () => [...dataQueryStatKeys.all, 'layers'] as const,
  indicators: () => [...dataQueryStatKeys.all, 'indicators'] as const,
  fields: (property: string, year: number) => [...dataQueryStatKeys.all, 'fields', property.toUpperCase(), year] as const,
  aggregate: (params: StatAggregateQueryParams | null) =>
    [
      ...dataQueryStatKeys.all,
      'aggregate',
      params
        ? {
            ...params,
            property: params.property.toUpperCase()
          }
        : null
    ] as const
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

/** 固定统计指标列表 */
export function useStatIndicatorsQuery(enabled: MaybeRefOrGetter<boolean>) {
  return useQuery({
    queryKey: dataQueryStatKeys.indicators(),
    queryFn: ({ signal }) => fetchStatIndicators(signal),
    enabled: computed(() => toValue(enabled)),
    staleTime: 10 * 60 * 1000
  });
}

/** 图层某年份的可选统计维度字段 */
export function useStatFieldsQuery(target: ComputedRef<StatFieldTarget | null>) {
  const currentKey = computed(() => (target.value ? `${target.value.property.toUpperCase()}:${target.value.year}` : null));
  const query = useQuery({
    queryKey: computed(() => {
      const current = target.value;
      return current ? dataQueryStatKeys.fields(current.property, current.year) : [...dataQueryStatKeys.all, 'fields', null];
    }),
    queryFn: async ({ signal }) => {
      const current = target.value;
      if (!current) {
        throw new Error('缺少图层目标');
      }
      const fields = await fetchStatFields(current.property, current.year, signal);
      return { key: `${current.property.toUpperCase()}:${current.year}`, fields };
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
 * 按维度聚合统计：用 requestKey 核对归属，切对象或切维度时不泄露上一轮结果；
 * 后端一次返回 sum / avg / ratio 全部度量，请求固定传 method: 'sum' 复用缓存
 */
export function useStatAggregateQuery(params: ComputedRef<StatAggregateQueryParams | null>) {
  const currentKey = computed(() => hashKey([params.value ? { ...params.value, property: params.value.property.toUpperCase() } : null]));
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
