import {
  type InfiniteData,
  type Query,
  skipToken,
  useInfiniteQuery,
  useQuery,
  useQueryClient
} from '@tanstack/vue-query';
import { computed, type MaybeRefOrGetter, toValue } from 'vue';
import {
  type FeatureDetail,
  type FeatureRecord,
  fetchFeatureDetail,
  fetchIndustryStats,
  fetchResourceMinZooms,
  fetchResourceTree,
  isFeatureGuid,
  queryRelatedRecords,
  type SearchCondition,
  searchFeatures
} from './api';
import { buildCatalog } from './catalog';
import { FILTER_SCAN_PAGES } from './feature-query';
import type { IndustryStats } from './industry-stats';
import type { ResourceMinZooms } from './min-zooms';

/** 资源图层的 query key 只在这里拼 */
export const resourceMapKeys = {
  all: ['resource-map'] as const,
  tree: () => [...resourceMapKeys.all, 'tree'] as const,
  featureDetail: (layerCode: string, guid: string) => [...resourceMapKeys.all, 'feature', layerCode, guid] as const,
  related: (layerCode: string, field: string, guid: string) =>
    [...resourceMapKeys.all, 'related', layerCode, field, guid] as const,
  industryStats: (xzqdm: string) => [...resourceMapKeys.all, 'industry-stats', xzqdm] as const,
  search: (layerCode: string, conditions: string) => [...resourceMapKeys.all, 'search', layerCode, conditions] as const
};

interface CatalogSources {
  readonly tree: Awaited<ReturnType<typeof fetchResourceTree>>;
  readonly minZooms: ResourceMinZooms;
}

const catalogOf = ({ tree, minZooms }: CatalogSources) => buildCatalog(tree, minZooms);

/**
 * 资源目录：查询缓存保存接口树和部署的最小显示级别（ADR 0137），`select` 由它们得出目录。引用不变时不重新得出，
 * 后台刷新的内容没变时，结构共享会保留原来的数据，面板、图例、拥有者拿到的还是同一个目录
 */
export function useResourceCatalogQuery() {
  return useQuery({
    queryKey: resourceMapKeys.tree(),
    queryFn: async ({ signal }): Promise<CatalogSources> => {
      const [tree, minZooms] = await Promise.all([fetchResourceTree(signal), fetchResourceMinZooms(signal)]);
      return { tree, minZooms };
    },
    select: catalogOf
  });
}

/** 要查详情的要素：图层编码是"资源编码_年份" */
export interface FeatureKey {
  readonly layerCode: string;
  readonly guid: string;
}

/** 查询结果带着它属于哪个要素 */
export interface FeatureDetailEntry {
  readonly feature: FeatureKey;
  readonly detail: FeatureDetail;
}

/**
 * 要素的详情（ADR 0047 第 3 节）：按图层编码和 guid 缓存；为 null 时不查询。换了要素时上一个请求没有别的使用者，
 * 查询缓存会取消它。换了要素后结果要到下一轮调度才换成新要素的，期间 data 仍是上一个要素的，用 feature 区分
 */
export function useFeatureDetailQuery(feature: MaybeRefOrGetter<FeatureKey | null>) {
  return useQuery(
    computed(() => {
      const key = toValue(feature);
      const queryFn = key
        ? ({ signal }: { signal: AbortSignal }) => fetchFeatureDetail(key.layerCode, key.guid, signal)
        : skipToken;
      return {
        queryKey: resourceMapKeys.featureDetail(key?.layerCode ?? '', key?.guid ?? ''),
        queryFn,
        // 缓存里只存详情，读出时标上要素
        select: (detail: FeatureDetail): FeatureDetailEntry => ({ feature: key ?? { layerCode: '', guid: '' }, detail })
      };
    })
  );
}

/** 要汇总的挂接记录：挂接资源的图层编码（"资源编码_年份"）、写着本要素 guid 的字段、本要素的 guid */
export interface RelatedKey {
  readonly layerCode: string;
  readonly field: string;
  readonly guid: string;
}

/** 挂接的记录带着它属于哪次查询 */
export interface RelatedEntry {
  readonly key: RelatedKey;
  readonly records: readonly FeatureRecord[];
}

const NO_RELATED: RelatedKey = { layerCode: '', field: '', guid: '' };

/**
 * 详情里挂接的记录（按编号汇总）：按图层编码、字段和 guid 缓存，两个资源按不同字段挂同一个资源时不串；为 null 时不查询。
 * 换了要素后结果要到下一轮调度才换过来，期间 data 仍是上一个的，用 key 区分（同 useFeatureDetailQuery）。
 * 记录最多一千条，原样交给汇总，不做深层的响应式
 */
export function useRelatedRecordsQuery(related: MaybeRefOrGetter<RelatedKey | null>) {
  return useQuery(
    computed(() => {
      const key = toValue(related);
      const queryFn = key
        ? ({ signal }: { signal: AbortSignal }) => queryRelatedRecords(key.layerCode, key.field, key.guid, signal)
        : skipToken;
      return {
        queryKey: resourceMapKeys.related(key?.layerCode ?? '', key?.field ?? '', key?.guid ?? ''),
        queryFn,
        select: (records: FeatureRecord[]): RelatedEntry => ({ key: key ?? NO_RELATED, records }),
        shallow: true
      };
    })
  );
}

/**
 * 产业统计：按区划代码缓存，查询从挂载起（统计标签打开时）。换区划时上一个区划的结果留作占位，这个区划失败过、
 * 又没有数据时不占位；数据里回显的 xzqdm 就是它属于哪个区划（fetchIndustryStats 核对过），面板按它分辨，不另外标 key
 */
export function useIndustryStatsQuery(xzqdm: MaybeRefOrGetter<string>) {
  const queryClient = useQueryClient();
  // 上一次的区划：它失败了、显示着失败时，换区划不拿更早成功的区划占位（previous 是最后一个有数据的查询的）
  let shown: string | null = null;
  return useQuery(
    computed(() => {
      const code = toValue(xzqdm);
      const queryKey = resourceMapKeys.industryStats(code);
      const before = shown;
      shown = code;
      const failedWithoutData = (key: readonly unknown[]) => {
        const state = queryClient.getQueryState(key);
        return state !== undefined && state.data === undefined && state.errorUpdatedAt > 0;
      };
      return {
        queryKey,
        queryFn: ({ signal }: { signal: AbortSignal }) => fetchIndustryStats(code, signal),
        // 重试失败过的区划时不拿别的区划占位，否则失败提示换成上一个区划的数（同 resource-management 的分页）
        placeholderData: (previous: IndustryStats | undefined) => {
          const last = before === null ? null : resourceMapKeys.industryStats(before);
          return failedWithoutData(queryKey) || (last !== null && failedWithoutData(last)) ? undefined : previous;
        }
      };
    })
  );
}

/** 要素搜索一次取的条数 */
export const SEARCH_PAGE_SIZE = 20;

/** 要搜的：图层编码（"资源编码_年份"）和条件；text 是提交的输入（去掉首尾空白），"没有找到"里写它 */
export interface FeatureSearchKey extends SearchCondition {
  readonly layerCode: string;
  readonly text: string;
}

/**
 * 搜索的一批：查到第 loaded 页为止的记录，没筛过，带着它属于哪次搜索。key 变了以后 data 要到下一轮调度才换，
 * 占位数据也还是上一次的，拥有者按这里的 key 分辨（http.md"给结果标上 key"的同一个目的）。不用 select 标：
 * 占位数据会再经过当前的 select，标上的是新 key（query-core 5.104 queryObserver.ts:650-666）
 */
export interface FeatureSearchBatch {
  readonly key: FeatureSearchKey;
  readonly records: readonly FeatureRecord[];
  readonly total: number;
  /** 查到了第几页 */
  readonly loaded: number;
}

type SearchData = InfiniteData<FeatureSearchBatch, number>;
type SearchQueryKey = ReturnType<typeof resourceMapKeys.search>;

// 从第 first 页查后端；passes 给出时（过滤着）这一页一个都不符合、后面还有页，就接着查下一页，最多 FILTER_SCAN_PAGES 页
// （同点选的 scanPages，ADR 0173）。中止时以 AbortError 结束
async function scanSearchPages(
  key: FeatureSearchKey,
  first: number,
  passes: ((record: FeatureRecord) => boolean) | null,
  signal: AbortSignal
): Promise<FeatureSearchBatch> {
  const records: FeatureRecord[] = [];
  for (let pageNum = first; ; pageNum++) {
    // oxlint-disable-next-line no-await-in-loop -- 一页一页查，有符合的就不再查
    const page = await searchFeatures(key.layerCode, key.conditions, { pageNum, pageSize: SEARCH_PAGE_SIZE }, signal);
    records.push(...page.list);
    const more = pageNum * SEARCH_PAGE_SIZE < page.total;
    // 命中同 serverCandidates：guid 不合格的列不出来，不算
    const hit = passes !== null && page.list.some(record => isFeatureGuid(record.guid) && passes(record));
    if (signal.aborted || !passes || !more || hit || pageNum - first + 1 >= FILTER_SCAN_PAGES) {
      return { key, records, total: page.total, loaded: pageNum };
    }
  }
}

/**
 * 要素搜索（用户 2026-12-01：全省、结果跟着过滤）：按图层编码和条件缓存没筛过的记录，分批加载更多；为 null 时不查询。
 * passes 是查询那一刻的过滤，只决定一批连查几页，不进 key：过滤变了不重查，由拥有者重新筛。
 * 同一个图层换条件时，上一次的结果留作占位（docs/modules/table.md）；换资源、换年份时不留，候选要按它自己的资源算。
 * 结果不做深层的响应式：记录有几百条，原样交给点选和地图
 */
export function useFeatureSearchQuery(
  search: MaybeRefOrGetter<FeatureSearchKey | null>,
  passes: () => ((record: FeatureRecord) => boolean) | null
) {
  return useInfiniteQuery(
    computed(() => {
      const key = toValue(search);
      return {
        queryKey: resourceMapKeys.search(key?.layerCode ?? '', key?.conditions ?? ''),
        queryFn: key
          ? ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
              scanSearchPages(key, pageParam, passes(), signal)
          : skipToken,
        initialPageParam: 1,
        getNextPageParam: (last: FeatureSearchBatch) =>
          last.loaded * SEARCH_PAGE_SIZE < last.total ? last.loaded + 1 : undefined,
        placeholderData: (
          previous: SearchData | undefined,
          previousQuery: Query<SearchData, Error, SearchData, SearchQueryKey> | undefined
        ) => (key && previousQuery?.queryKey[2] === key.layerCode ? previous : undefined),
        shallow: true
      };
    })
  );
}
