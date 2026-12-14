import { hashKey, useQueries, useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, type ComputedRef, type MaybeRefOrGetter, shallowRef, toValue, watch } from 'vue';
import {
  type AttributeField,
  fetchAttributeFields,
  fetchResultFeatures,
  fetchResultPage,
  type LayerFieldsCatalog,
  type PageParams,
  type QueryRequest,
  type ResultFeatures,
  type ResultPage,
  type TableFieldMeta
} from './api';

/** 结果表的参数：查询加上页码；没有查询时不请求 */
export interface ResultPageParams extends PageParams {
  readonly request: QueryRequest | null;
}

/** 数据查询的 query key 只在这里拼 */
export const dataQueryKeys = {
  all: ['data-query'] as const,
  page: (params: ResultPageParams) => [...dataQueryKeys.all, 'page', params] as const,
  features: (request: QueryRequest) => [...dataQueryKeys.all, 'features', request] as const,
  fields: (code: string, year: number) => [...dataQueryKeys.all, 'fields', code, year] as const
};

const sameRequest = (a: QueryRequest | null, b: QueryRequest | null) => hashKey([a]) === hashKey([b]);

/** 结果表的一页，带着它属于哪次查询（hashKey），用于换页签或重查时核对归属 */
export interface OwnedResultPage extends ResultPage {
  readonly requestKey: string;
}

/** 结果表的一页（交给 usePagedList）：同一次查询翻页时保留上一页，换了查询不保留（不同图层的列不同） */
export function useResultPageQuery(params: ComputedRef<ResultPageParams>) {
  const queryClient = useQueryClient();
  const currentRequest = computed(() => hashKey([params.value.request]));
  const query = useQuery({
    queryKey: computed(() => dataQueryKeys.page(params.value)),
    // 参数从 key 里取，请求用的参数和缓存的 key 一定一致；没有查询时 enabled 为 false，不会调用
    queryFn: async ({ queryKey: [, , page], signal }): Promise<OwnedResultPage> => {
      if (page.request === null) {
        throw new Error('没有查询时不请求结果');
      }
      const result = await fetchResultPage(page.request, page, signal);
      return { ...result, requestKey: hashKey([page.request]) };
    },
    enabled: computed(() => params.value.request !== null),
    placeholderData: (previous, previousQuery) =>
      previousQuery && sameRequest(previousQuery.queryKey[2].request, params.value.request) ? previous : undefined
  });
  // 紧跟在 useQuery 之后注册：同轮调度先跑 Vue Query 的 observer.setOptions，再放行新查询的状态
  const syncedRequest = shallowRef(currentRequest.value);
  watch(currentRequest, next => {
    syncedRequest.value = next;
  });
  const synced = computed(() => syncedRequest.value === currentRequest.value);

  const data = computed(() =>
    query.data.value?.requestKey === currentRequest.value ? query.data.value : undefined
  );
  const isError = computed(() => synced.value && query.isError.value);
  const isSuccess = computed(() => synced.value && query.isSuccess.value);
  const refetch = (...args: Parameters<typeof query.refetch>) => {
    syncedRequest.value = currentRequest.value;
    return query.refetch(...args);
  };

  function rememberPage(pageParams: ResultPageParams, page: OwnedResultPage) {
    queryClient.setQueryData(dataQueryKeys.page(pageParams), page);
  }

  return { ...query, data, isError, isSuccess, refetch, rememberPage };
}

/** 一个空间查询命中的要素，标上请求的身份（hashKey） */
export interface RequestFeatures {
  readonly key: string;
  readonly features: ResultFeatures;
}

/**
 * 空间类的查询命中的全部要素，画在地图上（每个图层一个查询）；属性类的不请求。
 * 结果标上请求的身份，图层重排时按身份取、不按数组下标硬配对
 */
export function useResultFeaturesQueries(requests: MaybeRefOrGetter<readonly QueryRequest[]>) {
  return useQueries({
    queries: computed(() =>
      toValue(requests).map(request => {
        const key = hashKey([request]);
        return {
          queryKey: dataQueryKeys.features(request),
          queryFn: ({ signal }: { signal: AbortSignal }) => {
            if (request.kind === 'attribute') {
              throw new Error('属性类的查询不请求要素');
            }
            return fetchResultFeatures(request, signal);
          },
          select: (features: ResultFeatures): RequestFeatures => ({ key, features }),
          enabled: request.kind !== 'attribute'
        };
      })
    )
  });
}

/** 重新请求指定空间查询的命中要素（同条件再提交时 observer 复用，不会自动重新请求） */
export function useResultFeaturesRefetch() {
  const queryClient = useQueryClient();
  return (request: QueryRequest) => {
    if (request.kind !== 'attribute') {
      void queryClient.refetchQueries({ queryKey: dataQueryKeys.features(request), exact: true });
    }
  };
}

/** 一个查询对象的字段，标上对象的身份 */
export interface ObjectFields {
  readonly key: string;
  readonly fields: readonly AttributeField[];
  readonly allFields: readonly TableFieldMeta[];
}

/**
 * 查询对象的字段（每个对象一个查询）；按默认策略在重新挂载时后台刷新最新配置（页面停留期间同对象复用缓存）。
 * 对象换了顺序后结果要到下一轮才跟上，所以结果标上对象的身份（key），按身份取
 */
export function useAttributeFieldsQueries(
  objects: MaybeRefOrGetter<readonly { readonly key: string; readonly code: string; readonly year: number }[]>
) {
  return useQueries({
    queries: computed(() =>
      toValue(objects).map(({ key, code, year }) => ({
        queryKey: dataQueryKeys.fields(code, year),
        queryFn: ({ signal }: { signal: AbortSignal }) => fetchAttributeFields(code, year, signal),
        select: ({ fields, allFields }: LayerFieldsCatalog): ObjectFields => ({ key, fields, allFields })
      }))
    )
  });
}
