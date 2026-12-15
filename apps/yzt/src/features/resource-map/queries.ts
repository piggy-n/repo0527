import { skipToken, useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, type MaybeRefOrGetter, toValue } from 'vue';
import { featureDetailKey } from '@/shared/map/feature-detail/queries';
import { type FeatureRecord, fetchIndustryStats, queryRelatedRecords } from './api';
import type { IndustryStats } from './industry-stats';

export {
  type FeatureDetailEntry,
  type FeatureKey,
  useFeatureDetailQuery
} from '@/shared/map/feature-detail/queries';

/** 资源图层的 query key 只在这里拼 */
export const resourceMapKeys = {
  all: ['resource-map'] as const,
  featureDetail: featureDetailKey,
  related: (layerCode: string, field: string, guid: string) =>
    [...resourceMapKeys.all, 'related', layerCode, field, guid] as const,
  industryStats: (xzqdm: string) => [...resourceMapKeys.all, 'industry-stats', xzqdm] as const
};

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
  const failedWithoutData = (key: readonly unknown[]) => {
    const state = queryClient.getQueryState(key);
    return state !== undefined && state.data === undefined && state.errorUpdatedAt > 0;
  };
  return useQuery(
    computed(() => {
      const code = toValue(xzqdm);
      const queryKey = resourceMapKeys.industryStats(code);
      const before = shown;
      shown = code;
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

