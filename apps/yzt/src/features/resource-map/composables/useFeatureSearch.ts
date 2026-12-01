import { useTimeoutFn } from '@vueuse/core';
import { computed, type ComputedRef, getCurrentScope, type ShallowRef, shallowReadonly, shallowRef } from 'vue';
import { searchCondition } from '../api';
import { detailSpecOf } from '../detail-fields';
import { filterMatcher, isFiltering, sameFilter } from '../feature-filter';
import {
  type PickCandidate,
  type PickResource,
  type SearchLabels,
  searchLabels,
  searchTargets,
  serverCandidates
} from '../feature-query';
import { type FeatureSearchKey, SEARCH_PAGE_SIZE, useFeatureSearchQuery } from '../queries';
import type { MoreStatus } from './useFeaturePick';
import type { ResourceLayers } from './useResourceLayers';

/** 停止输入多久以后搜 */
export const SEARCH_DELAY = 300;

/** 搜索的状态；结果由查询缓存持有，这里按当前的资源和过滤推出来 */
export type FeatureSearchState =
  /** 地图上没有能搜的资源 */
  | { readonly kind: 'unavailable' }
  /** 还没有关键字，或者只剩会被去掉的字符 */
  | { readonly kind: 'idle' }
  /** 这个资源的第一批在路上，没有能显示的旧结果 */
  | { readonly kind: 'searching' }
  | { readonly kind: 'failed'; readonly error: unknown }
  | {
      readonly kind: 'results';
      /** 结果属于哪次搜索；stale 时是同一个资源上一次的 */
      readonly key: FeatureSearchKey;
      /** 按当前过滤筛过、按 guid 去重（serverCandidates），按接口返回的顺序 */
      readonly candidates: readonly PickCandidate[];
      /** 后端的总数，筛之前的 */
      readonly total: number;
      /** 已经查过的条数，筛之前的 */
      readonly scanned: number;
      readonly filtered: boolean;
      /** 输入变了、新的结果还没到：显示的是上一次的 */
      readonly stale: boolean;
      /** 后端还有没查的；stale 时为 false */
      readonly hasMore: boolean;
      readonly more: MoreStatus;
    };

/** 要素搜索的拥有者：页面在 setup 里创建，搜索面板通过 props 拿到它，只显示和调用 */
export interface FeatureSearch {
  /** 能搜的资源，从上到下；只改透明度等时还是同一个数组 */
  readonly targets: ComputedRef<readonly PickResource[]>;
  /** 正在搜的资源：选过的还能搜时是它，否则是第一个；没有能搜的资源时为 null */
  readonly target: ComputedRef<PickResource | null>;
  /** 正在搜的资源登记的字段叫法（搜索框的提示用） */
  readonly labels: ComputedRef<SearchLabels | null>;
  /** 输入框里的文字，原样 */
  readonly keyword: Readonly<ShallowRef<string>>;
  readonly state: ComputedRef<FeatureSearchState>;
  /** 换资源，同时马上按输入框里的字搜；不是能搜的资源时抛错 */
  readonly choose: (code: string) => void;
  /** 输入：停 SEARCH_DELAY 毫秒后搜，再输入就重新计时；清空时马上回到 idle */
  readonly input: (keyword: string) => void;
  /** 回车：马上搜；条件没变、上次失败了时重查 */
  readonly submit: () => void;
  /** 加载下一批；没有更多、正在加载、显示的是旧结果时什么也不做 */
  readonly loadMore: () => void;
  /** 第一批失败时重查，加载更多失败时再加载；其他时候什么也不做 */
  readonly retry: () => void;
  /** 清空关键字和结果（关掉搜索标签时），选的资源保留 */
  readonly clear: () => void;
}

const UNAVAILABLE: FeatureSearchState = Object.freeze({ kind: 'unavailable' });
const IDLE: FeatureSearchState = Object.freeze({ kind: 'idle' });
const SEARCHING: FeatureSearchState = Object.freeze({ kind: 'searching' });
const MORE_IDLE: MoreStatus = Object.freeze({ kind: 'idle' });
const MORE_LOADING: MoreStatus = Object.freeze({ kind: 'loading' });

// 两个能搜的资源一样：资源、年份、过滤条件都相同
const sameTarget = (a: PickResource, b: PickResource | undefined) =>
  b !== undefined && a.resource === b.resource && a.year === b.year && sameFilter(a.filter, b.filter);

const sameTargets = (a: readonly PickResource[], b: readonly PickResource[]) =>
  a.length === b.length && a.every((item, index) => sameTarget(item, b[index]));

const sameKey = (a: FeatureSearchKey, b: FeatureSearchKey) =>
  a.layerCode === b.layerCode && a.conditions === b.conditions && a.text === b.text;

/**
 * 创建要素搜索的拥有者（用户 2026-12-01：全省、不按区划，结果跟着过滤），在组件的 setup 中调用。按 ADR 0039 是状态收敛：
 * 查询的 key 由资源和提交的输入推出，换了 key 时旧请求由查询缓存取消，作用域销毁时防抖的定时器和在途请求一起停掉
 */
export function useFeatureSearch(resources: Pick<ResourceLayers, 'state' | 'configErrors'>): FeatureSearch {
  if (!getCurrentScope()) {
    throw new Error('useFeatureSearch 只能在组件的 setup 或 effectScope 中调用');
  }
  const keyword = shallowRef('');
  // 提交的输入（去掉首尾空白）：停下输入、回车、换资源时才跟上输入框
  const submitted = shallowRef('');
  // 选过的资源；不能搜了以后先用第一个，又能搜时回到它
  const chosen = shallowRef<string | null>(null);
  const { start, stop } = useTimeoutFn(
    () => {
      submitted.value = keyword.value.trim();
    },
    SEARCH_DELAY,
    { immediate: false }
  );

  // 内容没变时还是同一个数组：拖透明度、预览颜色时结果不重筛
  const targets = computed((previous?: readonly PickResource[]): readonly PickResource[] => {
    const next = searchTargets(resources.state.value, resources.configErrors.value);
    return previous && sameTargets(previous, next) ? previous : next;
  });
  const target = computed(
    () => targets.value.find(item => item.resource.code === chosen.value) ?? targets.value[0] ?? null
  );
  const labels = computed(() => target.value && searchLabels(target.value.resource.code));

  // 条件没变时还是同一个对象，查询的选项不跟着重算
  const key = computed((previous?: FeatureSearchKey | null): FeatureSearchKey | null => {
    const current = target.value;
    const spec = current && detailSpecOf(current.resource.code)?.search;
    const condition = spec ? searchCondition(spec, submitted.value) : null;
    if (!current || !condition) {
      return null;
    }
    const next: FeatureSearchKey = { layerCode: current.layerCode, ...condition, text: submitted.value };
    return previous && sameKey(previous, next) ? previous : next;
  });

  // 查询那一刻的过滤：只决定一批连查几页，在 queryFn 里读，不跟踪
  const passes = () => {
    const current = target.value;
    return current && isFiltering(current.filter) ? filterMatcher(current.resource.code, current.filter) : null;
  };
  const query = useFeatureSearchQuery(key, passes);

  const batches = computed(() => query.data.value?.pages ?? []);
  // 缓存里这个资源的记录按当前过滤筛：过滤变了只重筛，不重查；isFetching 等变了不重筛
  const listed = computed((): readonly PickCandidate[] => {
    const current = target.value;
    if (!current || batches.value[0]?.key.layerCode !== current.layerCode) {
      return [];
    }
    return serverCandidates(current, batches.value.flatMap(batch => batch.records));
  });

  const moreStatus = (): MoreStatus => {
    if (query.isFetchingNextPage.value) {
      return MORE_LOADING;
    }
    return query.isFetchNextPageError.value ? { kind: 'failed', error: query.error.value } : MORE_IDLE;
  };

  // previous：上一次推出的状态。占位的旧结果只在刚才显示着结果时留着（table.md：显示着旧数据时用延迟遮罩）；
  // 清空以后再搜时缓存里更早的结果不拿出来，是 searching
  const state = computed((previous?: FeatureSearchState): FeatureSearchState => {
    const current = target.value;
    const search = key.value;
    if (!current) {
      return UNAVAILABLE;
    }
    if (!search) {
      return IDLE;
    }
    const [first] = batches.value;
    const last = batches.value.at(-1);
    const stale = first !== undefined && first.key.conditions !== search.conditions;
    if (!first || !last || first.key.layerCode !== search.layerCode || (stale && previous?.kind !== 'results')) {
      // 没有数据的查询重查时回到 pending（query-core 的 fetchState），是转圈；后台重查失败时还有这个资源的数据，走下面照常显示
      return query.isError.value ? { kind: 'failed', error: query.error.value } : SEARCHING;
    }
    return {
      kind: 'results',
      // 条件相同的两次输入共用一个查询，批次里记的是先到的那次；不是旧结果时写这次的
      key: stale ? first.key : search,
      candidates: listed.value,
      total: last.total,
      scanned: Math.min(last.loaded * SEARCH_PAGE_SIZE, last.total),
      filtered: isFiltering(current.filter),
      stale,
      hasMore: !stale && query.hasNextPage.value,
      more: stale ? MORE_IDLE : moreStatus()
    };
  });

  const input = (value: string) => {
    keyword.value = value;
    if (value.trim() === '') {
      stop();
      submitted.value = '';
      return;
    }
    start();
  };

  // 条件比的是拼出的条件：只差会被去掉的字符、代码的大小写时查询的 key 不变，查询不会自己重查
  const submit = () => {
    stop();
    const failed = state.value.kind === 'failed';
    const before = key.value;
    submitted.value = keyword.value.trim();
    const after = key.value;
    const same = before && after && before.layerCode === after.layerCode && before.conditions === after.conditions;
    if (failed && same) {
      void query.refetch();
    }
  };

  const choose = (code: string) => {
    if (!targets.value.some(item => item.resource.code === code)) {
      throw new RangeError(`资源 ${code} 不能搜索`);
    }
    chosen.value = code;
    stop();
    submitted.value = keyword.value.trim();
  };

  const loadMore = () => {
    const current = state.value;
    if (current.kind === 'results' && current.hasMore && current.more.kind !== 'loading') {
      void query.fetchNextPage();
    }
  };

  const retry = () => {
    const current = state.value;
    if (current.kind === 'failed') {
      void query.refetch();
    } else if (current.kind === 'results' && current.more.kind === 'failed') {
      void query.fetchNextPage();
    }
  };

  const clear = () => {
    stop();
    keyword.value = '';
    submitted.value = '';
  };

  return {
    targets,
    target,
    labels,
    keyword: shallowReadonly(keyword),
    state,
    choose,
    input,
    submit,
    loadMore,
    retry,
    clear
  };
}
