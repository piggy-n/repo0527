import { computed, type Ref } from 'vue';
import type { ResourceCatalog } from '@/shared/resource-catalog/catalog';
import { type DetailSpecOf, detailSpecOf } from '../detail-fields';
import { type RelatedKey, useRelatedRecordsQuery } from '../queries';
import { relatedCodeOf, relatedYear, type RelatedStatus } from '../related';
import { tilesetOf } from '../style-registry';
import type { FeaturePick } from './useFeaturePick';

/** 详情里挂接的汇总：页面把拥有者交给详情窗口，开发页的样例给固定的状态 */
export interface RelatedSummary {
  /** 详情里正在看的要素的挂接记录；不在看详情、没登记挂接、挂接的资源不在目录里或没有不晚于它的年份时为 null */
  readonly status: Readonly<Ref<RelatedStatus | null>>;
  /** 失败时重新查询；其他时候什么也不做 */
  readonly retry: () => void;
}

// 要查的挂接记录和挂接资源的名称；按字段选资源、详情还没到、点选时的属性里又没有这个字段时还不知道查哪个（pending）
type RelatedTarget = { readonly name: string; readonly key: RelatedKey } | { readonly pending: true };

const sameKey = (a: RelatedKey, b: RelatedKey) =>
  a.layerCode === b.layerCode && a.field === b.field && a.guid === b.guid;

/**
 * 详情里按编号汇总挂接的资源（拥有者）：跟着点选详情里正在看的要素，按登记的 related 查挂接资源里写着它 guid 的记录，
 * 年份取挂接资源里不晚于这个要素的最近一年。按要素的字段选挂接的资源时，字段先看详情接口的属性，详情还没到时看点选时的；
 * 换了要素后查询要到下一轮调度才换过来，期间的结果属于上一个要素，不当成这个的
 */
export function useRelatedSummary(
  pick: Pick<FeaturePick, 'state' | 'detail'>,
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
    if (!related) {
      return null;
    }
    const detail = pick.detail.value;
    const code = relatedCodeOf(related, detail?.kind === 'ready' ? detail.detail.properties : state.candidate.properties);
    if (code === null) {
      return detail?.kind === 'loading' ? { pending: true } : null;
    }
    const resource = catalog()?.resources.get(code);
    const year = resource ? relatedYear(resource.years, feature.year) : null;
    if (!resource || year === null) {
      return null;
    }
    return { name: resource.name, key: { layerCode: tilesetOf(code, year), field: related.key, guid } };
  });
  const query = useRelatedRecordsQuery(() => {
    const current = target.value;
    return current && 'key' in current ? current.key : null;
  });
  const status = computed((): RelatedStatus | null => {
    const current = target.value;
    if (!current) {
      return null;
    }
    if (!('key' in current)) {
      return { kind: 'loading', name: '' };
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
