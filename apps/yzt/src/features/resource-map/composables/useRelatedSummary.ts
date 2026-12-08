import { computed, type Ref } from 'vue';
import type { ResourceCatalog } from '@/shared/resource-catalog/catalog';
import { type DetailSpecOf, detailSpecOf } from '../detail-fields';
import { type RelatedKey, useRelatedRecordsQuery } from '../queries';
import { relatedYear, type RelatedStatus } from '../related';
import { tilesetOf } from '../style-registry';
import type { FeaturePick } from './useFeaturePick';

/** 详情里挂接的汇总：页面把拥有者交给详情窗口，开发页的样例给固定的状态 */
export interface RelatedSummary {
  /** 详情里正在看的要素的挂接记录；不在看详情、没登记挂接、挂接的资源不在目录里或没有不晚于它的年份时为 null */
  readonly status: Readonly<Ref<RelatedStatus | null>>;
  /** 失败时重新查询；其他时候什么也不做 */
  readonly retry: () => void;
}

// 要查的挂接记录和挂接资源的名称
interface RelatedTarget {
  readonly name: string;
  readonly key: RelatedKey;
}

const sameKey = (a: RelatedKey, b: RelatedKey) =>
  a.layerCode === b.layerCode && a.field === b.field && a.guid === b.guid;

/**
 * 详情里按编号汇总挂接的资源（拥有者）：跟着点选详情里正在看的要素，按登记的 related 查挂接资源里写着它 guid 的记录，
 * 年份取挂接资源里不晚于这个要素的最近一年。换了要素后查询要到下一轮调度才换过来，期间的结果属于上一个要素，不当成这个的
 */
export function useRelatedSummary(
  pick: Pick<FeaturePick, 'state'>,
  catalog: () => ResourceCatalog | null,
  specOf: DetailSpecOf = detailSpecOf
): RelatedSummary {
  const target = computed((): RelatedTarget | null => {
    const state = pick.state.value;
    if (state.kind !== 'detail') {
      return null;
    }
    const { target: feature, guid } = state.candidate;
    const related = specOf(feature.resource.code)?.related;
    const resource = related ? catalog()?.resources.get(related.code) : undefined;
    const year = resource ? relatedYear(resource.years, feature.year) : null;
    if (!related || !resource || year === null) {
      return null;
    }
    return { name: resource.name, key: { layerCode: tilesetOf(related.code, year), field: related.key, guid } };
  });
  const query = useRelatedRecordsQuery(() => target.value?.key ?? null);
  const status = computed((): RelatedStatus | null => {
    const current = target.value;
    if (!current) {
      return null;
    }
    const { name, key } = current;
    const entry = query.data.value;
    if (entry && sameKey(entry.key, key)) {
      return { kind: 'ready', name, records: entry.records };
    }
    return query.isError.value ? { kind: 'failed', name, error: query.error.value } : { kind: 'loading', name };
  });
  const retry = () => {
    if (status.value?.kind === 'failed') {
      void query.refetch();
    }
  };
  return { status, retry };
}
