import { hashKey, useQueries, useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, type ComputedRef, type MaybeRefOrGetter, toValue } from 'vue';
import {
  type AttributeField,
  fetchAttributeFields,
  fetchResultFeatures,
  fetchResultPage,
  type PageParams,
  type QueryRequest,
  type ResultPage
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

/** 结果表的一页（交给 usePagedList）：同一次查询翻页时保留上一页，换了查询不保留（不同图层的列不同） */
export function useResultPageQuery(params: ComputedRef<ResultPageParams>) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: computed(() => dataQueryKeys.page(params.value)),
    // 参数从 key 里取，请求用的参数和缓存的 key 一定一致；没有查询时 enabled 为 false，不会调用
    queryFn: ({ queryKey: [, , page], signal }) => {
      if (page.request === null) {
        throw new Error('没有查询时不请求结果');
      }
      return fetchResultPage(page.request, page, signal);
    },
    enabled: computed(() => params.value.request !== null),
    placeholderData: (previous, previousQuery) =>
      previousQuery && sameRequest(previousQuery.queryKey[2].request, params.value.request) ? previous : undefined
  });

  function rememberPage(pageParams: ResultPageParams, page: ResultPage) {
    queryClient.setQueryData(dataQueryKeys.page(pageParams), page);
  }

  return { ...query, rememberPage };
}

/** 空间类的查询命中的全部要素，画在地图上（每个图层一个查询，顺序同 requests）；属性类的不请求 */
export function useResultFeaturesQueries(requests: MaybeRefOrGetter<readonly QueryRequest[]>) {
  return useQueries({
    queries: computed(() =>
      toValue(requests).map(request => ({
        queryKey: dataQueryKeys.features(request),
        queryFn: ({ signal }: { signal: AbortSignal }) => {
          if (request.kind === 'attribute') {
            throw new Error('属性类的查询不请求要素');
          }
          return fetchResultFeatures(request, signal);
        },
        enabled: request.kind !== 'attribute'
      }))
    )
  });
}

/** 一个查询对象的字段，标上对象的身份 */
export interface ObjectFields {
  readonly key: string;
  readonly fields: readonly AttributeField[];
}

/**
 * 查询对象的字段（每个对象一个查询）；字段配置改得少，进页面后不再自动刷新。对象换了顺序后结果要到下一轮才跟上，
 * 所以结果标上对象的身份（key），按身份取
 */
export function useAttributeFieldsQueries(
  objects: MaybeRefOrGetter<readonly { readonly key: string; readonly code: string; readonly year: number }[]>
) {
  return useQueries({
    queries: computed(() =>
      toValue(objects).map(({ key, code, year }) => ({
        queryKey: dataQueryKeys.fields(code, year),
        queryFn: ({ signal }: { signal: AbortSignal }) => fetchAttributeFields(code, year, signal),
        select: (fields: AttributeField[]): ObjectFields => ({ key, fields }),
        staleTime: Infinity
      }))
    )
  });
}

/** 每个查询第 1 页的条数：同结果表第 1 页的缓存，看着的那个不另外请求 */
export function useResultTotalsQueries(requests: MaybeRefOrGetter<readonly QueryRequest[]>, pageSize: number) {
  return useQueries({
    queries: computed(() =>
      toValue(requests).map(request => {
        const params: ResultPageParams = { request, pageNum: 1, pageSize };
        return {
          queryKey: dataQueryKeys.page(params),
          queryFn: ({ signal }: { signal: AbortSignal }) => fetchResultPage(request, params, signal)
        };
      })
    )
  });
}
