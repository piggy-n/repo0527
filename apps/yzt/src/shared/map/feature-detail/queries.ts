import { hashKey, skipToken, useQuery } from '@tanstack/vue-query';
import { computed, type MaybeRefOrGetter, shallowRef, toValue, watch } from 'vue';
import { type FeatureDetail, fetchFeatureDetail } from './api';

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

/** 要素详情的 query key（现状底图与数据查询共用缓存） */
export const featureDetailKey = (layerCode: string, guid: string) =>
  ['feature-detail', layerCode, guid] as const;

/**
 * 要素的详情（ADR 0047 第 3 节）：按图层编码和 guid 缓存；为 null 时不查询。换了要素时上一个请求没有别的使用者，
 * 查询缓存会取消它。换了要素后结果要到下一轮调度才换成新要素的，期间 data 仍是上一个要素的，用 feature 区分，
 * 错误态同样按当前 key 同步状态过滤，避免同步读取窗口内串入上一要素的失败状态
 */
export function useFeatureDetailQuery(feature: MaybeRefOrGetter<FeatureKey | null>) {
  const keyRef = computed(() => toValue(feature));
  const queryKey = computed(() => {
    const key = keyRef.value;
    return featureDetailKey(key?.layerCode ?? '', key?.guid ?? '');
  });
  const query = useQuery(
    computed(() => {
      const key = keyRef.value;
      const queryFn = key
        ? ({ signal }: { signal: AbortSignal }) => fetchFeatureDetail(key.layerCode, key.guid, signal)
        : skipToken;
      return {
        queryKey: queryKey.value,
        queryFn,
        // 缓存里只存详情，读出时标上要素
        select: (detail: FeatureDetail): FeatureDetailEntry => ({
          feature: key ?? { layerCode: '', guid: '' },
          detail
        })
      };
    })
  );
  // 紧跟在 useQuery 之后注册：同轮调度先跑 Vue Query 的 observer.setOptions，再放行新要素的错误态
  const currentHash = computed(() => hashKey(queryKey.value));
  const syncedHash = shallowRef(currentHash.value);
  watch(currentHash, next => {
    syncedHash.value = next;
  });
  const synced = computed(() => syncedHash.value === currentHash.value);

  return {
    ...query,
    isError: computed(() => synced.value && query.isError.value),
    error: computed(() => (synced.value ? query.error.value : null)),
    refetch: (...args: Parameters<typeof query.refetch>) => {
      syncedHash.value = currentHash.value;
      return query.refetch(...args);
    }
  };
}
