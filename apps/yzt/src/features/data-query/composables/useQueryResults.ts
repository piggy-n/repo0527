import { hashKey } from '@tanstack/vue-query';
import { bbox } from '@turf/bbox';
import type { StyleGroup, ViewBounds } from '@mx/map-core';
import type { CameraOperation, MapContext } from '@mx/map-vue';
import { LatestController } from '@mx/utils';
import type { FeatureCollection } from 'geojson';
import {
  computed,
  type ComputedRef,
  getCurrentScope,
  nextTick,
  onScopeDispose,
  readonly,
  ref,
  type Ref,
  type ShallowRef,
  shallowReadonly,
  shallowRef,
  toRaw,
  watch
} from 'vue';
import { appConfig } from '@/shared/config/app-config';
import { JIANGSU_BOUNDS } from '@/shared/map/jiangsu';
import {
  fetchRegionGeometry,
  resolveRegionBoundaryLoader,
  tryUseQueryClient,
  useRegionCatalogQuery
} from '@/shared/map/region/queries';
import { findRegion } from '@/shared/map/region/region-catalog';
import type { RegionBoundaryLoader } from '@/shared/map/region/region-geometry';
import { usePagedList } from '@/shared/table/usePagedList';
import type { QueryRequest, ResultPage, TableFieldMeta } from '../api';
import { dataQueryKeys, useResultFeaturesQueries, useResultFeaturesRefetch, useResultPageQuery } from '../queries';
import { dataQueryStatKeys } from '../stat-queries';
import { buildResultColumns, type ResultColumn } from '../resource-fields';
import { featureCollection, type LayerShape, PROVINCE_CODE, queryTileBase, resultGroup } from '../result-layers';
import type { Clause, Join } from '../conditions';
import type { ScopeSummary, ScopeTarget } from './useQueryScope';

/** 每页条数，同旧页面 */
export const RESULT_PAGE_SIZE = 100;

// 定位到结果时最多放大到这一级，同旧页面
const FIT_MAX_ZOOM = 14;
// 画的范围按外包框放大一倍定位，周围的结果也看得到（同旧页面）
const SHAPE_FIT_SCALE = 2;

/** 一次查询结果的来源：条件查询或智能问数 */
export type RunSource = 'query' | 'ai';

/** 一个查询对象的一次查询 */
export interface LayerRun {
  /** 表名，也是结果的身份 */
  readonly key: string;
  /** 资源代码 */
  readonly code: string;
  /** 数据年份 */
  readonly year: number;
  /** 资源名称（详情卡片副标题用） */
  readonly resourceName: string;
  readonly source: RunSource;
  /** 结果区显示的名称：资源名 年份 */
  readonly label: string;
  /** 导出的文件名：资源名-年份 */
  readonly fileName: string;
  readonly shape: LayerShape;
  readonly minzoom?: number;
  readonly request: QueryRequest;
  /** 地图上和页签上的颜色，同查询对象的 */
  readonly color: string;
  /** 查询时的范围和条件，结果区的摘要按它显示（之后改了条件不变） */
  readonly summary: RunSummary;
}

export interface RunSummary {
  readonly scope: ScopeSummary;
  readonly match: Join;
  /** 填了值的条件写成的中文，字段名点了回到表单 */
  readonly clauses: readonly Clause[];
}

/** 空间类的查询画完了：页面据此提示（如"空间查询成功，已绘制 N 个结果"）；每次提交一个新的对象 */
export type DrawOutcome =
  | { readonly status: 'success'; readonly total: number }
  | { readonly status: 'partial'; readonly total: number; readonly failed: number }
  | { readonly status: 'error' };

/**
 * 数据查询的结果（ADR 0176 第 7 节）：一次查询每个查询对象一份结果，结果表只请求当前对象的那一页，
 * 地图上画全部图层的结果，各用对象的颜色，当前对象在最上面
 */
export interface QueryResults {
  /** 最后一次提交的查询，从上到下同图层列表；清除后为空 */
  readonly runs: Readonly<ShallowRef<readonly LayerRun[]>>;
  readonly active: ComputedRef<LayerRun | null>;
  readonly columns: ComputedRef<readonly ResultColumn[]>;
  readonly page: ComputedRef<ResultPage | undefined>;
  readonly total: ComputedRef<number>;
  readonly pageNum: Readonly<Ref<number>>;
  readonly initialLoading: ComputedRef<boolean>;
  readonly refreshing: ComputedRef<boolean>;
  /** 空间类的查询正在请求或等待命中要素结算 */
  readonly spatialLoading: ComputedRef<boolean>;
  /** 本次主动提交的查询仍在拉取（不含结果表内的翻页与切页签） */
  readonly submitting: ComputedRef<boolean>;
  readonly isError: Readonly<Ref<boolean>>;
  readonly drawn: Readonly<ShallowRef<DrawOutcome | null>>;
  /** 每次提交查询递增，页面据此区分新提交与结果列表的重排/移除（ADR 0039） */
  readonly revision: Readonly<Ref<number>>;
  /** 每次取消在途查询递增，结果面板据此立即中止 Loading 过渡避免误播完成动画 */
  readonly cancelRevision: Readonly<Ref<number>>;
  /** 提交一次查询：第 1 页，同一个查询再提交时重新请求；定位到查询的范围；initialKey 指定初始显示的对象 */
  readonly submit: (runs: readonly LayerRun[], target: ScopeTarget, initialKey?: string | null) => void;
  /** 取消在途的主动查询并回退至提交前状态（无在途提交时返回 false） */
  readonly cancel: () => boolean;
  readonly clear: () => void;
  /** 去掉这些对象的结果：当前对象去掉时优先切到 preferredActive，否则换到剩下的第一个，都去掉时同 clear */
  readonly drop: (keys: ReadonlySet<string>, preferredActive?: string | null) => void;
  /** 按查询对象列表的最新顺序重排条件查询的结果（顺序不变时不替换） */
  readonly reorder: (keys: readonly string[]) => void;
  /** 换当前对象：回到那个对象上次看的页 */
  readonly setActive: (key: string) => void;
  readonly setPage: (page: number) => void;
  readonly refresh: () => Promise<void>;
  /** 绑定到 query-result 分组 */
  readonly deriveGroup: () => StyleGroup;
}

export interface QueryResultsOptions {
  readonly map: Pick<MapContext, 'beginCameraOperation'>;
  /** 测试时传入；默认是共用的区划边界 */
  readonly loader?: RegionBoundaryLoader;
  /** 取指定图层（表名）的 attribute-dict 全量字段配置，供动态全量表头映射名称 */
  readonly allFieldsOf?: (key: string) => readonly TableFieldMeta[];
}

// 外包框以中心放大 scale 倍
function scaleBounds([west, south, east, north]: ViewBounds, scale: number): ViewBounds {
  const [halfWidth, halfHeight] = [((east - west) * scale) / 2, ((north - south) * scale) / 2];
  const [centerX, centerY] = [(west + east) / 2, (south + north) / 2];
  return [centerX - halfWidth, centerY - halfHeight, centerX + halfWidth, centerY + halfHeight];
}

function boundsOf(collections: readonly FeatureCollection[]): ViewBounds {
  const [west, south, east, north] = bbox({
    type: 'FeatureCollection',
    features: collections.flatMap(collection => collection.features)
  });
  return [west, south, east, north];
}

// 等结果面板挂上再定位：定位要避开它，登记的悬浮元素是在定位的那一刻量的（ADR 0029）
async function fitAfterRender(
  operation: CameraOperation,
  signal: AbortSignal,
  bounds: () => ViewBounds | Promise<ViewBounds>
): Promise<void> {
  try {
    await nextTick();
    const target = await bounds();
    if (!signal.aborted) {
      operation.run(camera => camera.fitBounds(target, { maxZoom: FIT_MAX_ZOOM }));
    }
  } catch {
    // 边界加载失败时不定位，结果照常显示
  }
}

interface ResultsRollback {
  readonly runs: readonly LayerRun[];
  readonly activeKey: string | null;
  readonly pageNum: number;
  readonly pagesSeen: ReadonlyMap<string, number>;
}

export function useQueryResults({
  map,
  loader: injectedLoader,
  allFieldsOf
}: QueryResultsOptions): QueryResults {
  if (!getCurrentScope()) {
    throw new Error('useQueryResults 只能在组件的 setup 或 effectScope 中调用');
  }
  const queryClient = tryUseQueryClient();
  const loader = resolveRegionBoundaryLoader(injectedLoader);
  const regionCatalog = useRegionCatalogQuery();
  const runs = shallowRef<readonly LayerRun[]>([]);
  const activeKey = shallowRef<string | null>(null);
  const revision = ref(0);
  const cancelRevision = ref(0);
  const activeSubmit = ref(false);
  let pendingRollback: ResultsRollback | null = null;
  // 各对象上次看的页
  let pagesSeen = new Map<string, number>();
  const list = usePagedList({
    emptyFilters: (): { request: QueryRequest | null } => ({ request: null }),
    // 表单是 reactive 的，交给查询缓存前取回原始对象
    normalize: filters => ({ request: filters.request && toRaw(filters.request) }),
    useQuery: useResultPageQuery
  });
  list.changePageSize(RESULT_PAGE_SIZE);
  const tileBase = queryTileBase(appConfig.apiBaseUrl, window.location.origin);

  const active = computed(() => runs.value.find(run => run.key === activeKey.value) ?? null);
  const requests = computed(() => runs.value.map(run => run.request));
  const features = useResultFeaturesQueries(requests);
  const refetchFeatures = useResultFeaturesRefetch();
  // 按请求身份建表并交出新 GeoJSON 对象（不依赖数组下标，重排时不会错位，ADR 0022）
  const collections = computed(() => {
    const byKey = new Map<string, FeatureCollection>();
    for (const result of features.value) {
      if (result.data) {
        byKey.set(result.data.key, featureCollection(result.data.features));
      }
    }
    return runs.value.map(run =>
      run.request.kind === 'attribute' ? null : (byKey.get(hashKey([run.request])) ?? null)
    );
  });

  const columns = computed((): readonly ResultColumn[] => {
    const run = active.value;
    if (!run) {
      return [];
    }
    return buildResultColumns(allFieldsOf?.(run.key) ?? [], list.page.value?.list);
  });

  const show = (run: LayerRun | null) => {
    activeKey.value = run?.key ?? null;
    list.filterForm.request = run?.request ?? null;
    list.search();
    const seen = run ? pagesSeen.get(run.key) : undefined;
    if (seen !== undefined) {
      list.pageNum.value = seen;
    }
  };

  // 空间类等全部图层的要素都到了，报一次画了多少（同旧页面的提示）；shp 定位也在此一并结算，无命中或失败同样清空
  const drawn = shallowRef<DrawOutcome | null>(null);
  const awaitingDraw = ref(false);
  const spatialLoading = computed(
    () =>
      awaitingDraw.value ||
      features.value.some(
        (result, index) => runs.value[index]?.request.kind !== 'attribute' && (result.isFetching || result.isPending)
      )
  );
  const fetchingAny = computed(() => list.initialLoading.value || list.refreshing.value || spatialLoading.value);
  const submitting = computed(() => activeSubmit.value && runs.value.length > 0 && fetchingAny.value);

  // 主动提交查询的所有请求落定后释放提交态与回滚快照，避免普通翻页误触取消入口
  watch(
    [revision, fetchingAny],
    ([, busy]) => {
      if (activeSubmit.value && !busy) {
        activeSubmit.value = false;
        pendingRollback = null;
      }
    },
    { flush: 'post' }
  );
  // 定位：全省、行政区定位到区划，画的范围定位到放大一倍的外包框，shp 等命中的要素到了再定位
  const focuses = new LatestController();
  onScopeDispose(() => focuses[Symbol.dispose]());
  let pendingShp: ((bounds: ViewBounds) => void) | null = null;
  watch(features, results => {
    if (results.length !== runs.value.length) {
      return;
    }
    const spatial = results.filter((_, index) => runs.value[index]?.request.kind !== 'attribute');
    if (spatial.length === 0 || spatial.some(result => result.isFetching || result.isPending)) {
      return;
    }
    if (awaitingDraw.value) {
      awaitingDraw.value = false;
      const failed = spatial.filter(result => result.isError).length;
      if (failed === spatial.length) {
        drawn.value = { status: 'error' };
      } else {
        const total = spatial.reduce((sum, result) => sum + (result.data?.features.length ?? 0), 0);
        drawn.value = failed > 0 ? { status: 'partial', total, failed } : { status: 'success', total };
      }
    }
    if (pendingShp) {
      const run = pendingShp;
      pendingShp = null;
      const found = collections.value.filter(
        (collection): collection is FeatureCollection => (collection?.features.length ?? 0) > 0
      );
      if (found.length > 0) {
        run(boundsOf(found));
      }
    }
  });

  const focus = (target: ScopeTarget) => {
    pendingShp = null;
    const signal = focuses.next();
    const operation = map.beginCameraOperation();
    if (target.kind === 'attribute') {
      const region = regionCatalog.catalog.value?.find(target.xzqdm) ?? findRegion(target.xzqdm);
      const bounds = async () => {
        if (target.xzqdm === PROVINCE_CODE) {
          return JIANGSU_BOUNDS;
        }
        if (region) {
          return (await loader.load(region)).bounds;
        }
        if (!injectedLoader && queryClient) {
          const data = await fetchRegionGeometry(queryClient);
          return data.boundaryOf(target.xzqdm)?.bounds ?? JIANGSU_BOUNDS;
        }
        return JIANGSU_BOUNDS;
      };
      void fitAfterRender(operation, signal, bounds);
      return;
    }
    if (target.kind === 'geometry') {
      void fitAfterRender(operation, signal, () => scaleBounds(target.bounds, SHAPE_FIT_SCALE));
      return;
    }
    pendingShp = bounds => void fitAfterRender(operation, signal, () => bounds);
  };

  const cancelInFlightQueries = () => {
    if (!queryClient) {
      return;
    }
    const requestKeys = new Set(runs.value.map(run => hashKey([run.request])));
    const layerCodes = new Set(runs.value.map(run => run.request.layerCode));
    if (requestKeys.size > 0) {
      // 取消本次查询全部对象正在进行的分页查询（含切页签后滞留在后台的非当前页签请求）
      void queryClient.cancelQueries(
        {
          queryKey: [...dataQueryKeys.all, 'page'],
          predicate: query => {
            const params = query.queryKey[2] as { readonly request?: QueryRequest | null } | undefined;
            return (
              params?.request !== undefined &&
              params.request !== null &&
              requestKeys.has(hashKey([params.request]))
            );
          }
        },
        { revert: true }
      );
    }
    for (const run of runs.value) {
      if (run.request.kind !== 'attribute') {
        void queryClient.cancelQueries(
          { queryKey: dataQueryKeys.features(run.request), exact: true },
          { revert: true }
        );
      }
    }
    if (layerCodes.size > 0) {
      // 同步取消关联本次查询图层的在途统计聚合请求，避免取消查询后统计接口仍在后台跑完
      void queryClient.cancelQueries(
        {
          queryKey: [...dataQueryStatKeys.all, 'aggregate'],
          predicate: query => {
            const params = query.queryKey[2] as { readonly layerCode?: string } | undefined;
            return typeof params?.layerCode === 'string' && layerCodes.has(params.layerCode);
          }
        },
        { revert: true }
      );
    }
  };

  const cancel = (): boolean => {
    if (!activeSubmit.value) {
      return false;
    }
    cancelRevision.value += 1;
    cancelInFlightQueries();
    awaitingDraw.value = false;
    pendingShp = null;
    focuses.abort();
    const rollback = pendingRollback;
    pendingRollback = null;
    activeSubmit.value = false;
    if (rollback && rollback.runs.length > 0) {
      runs.value = rollback.runs;
      pagesSeen = new Map(rollback.pagesSeen);
      const prevActive = rollback.runs.find(run => run.key === rollback.activeKey) ?? rollback.runs[0] ?? null;
      activeKey.value = prevActive?.key ?? null;
      list.restore({ request: prevActive?.request ?? null }, rollback.pageNum);
    } else {
      runs.value = [];
      pagesSeen = new Map();
      activeKey.value = null;
      list.restore({ request: null }, 1);
    }
    return true;
  };

  const clear = () => {
    cancelInFlightQueries();
    activeSubmit.value = false;
    pendingRollback = null;
    awaitingDraw.value = false;
    pendingShp = null;
    focuses.abort();
    if (runs.value.length > 0) {
      runs.value = [];
      pagesSeen = new Map();
      activeKey.value = null;
      list.restore({ request: null }, 1);
    }
  };

  return {
    runs: shallowReadonly(runs),
    active,
    columns,
    page: list.page,
    total: list.total,
    pageNum: readonly(list.pageNum),
    initialLoading: list.initialLoading,
    refreshing: list.refreshing,
    spatialLoading,
    submitting,
    isError: list.isError,
    drawn: shallowReadonly(drawn),
    revision: readonly(revision),
    cancelRevision: readonly(cancelRevision),
    submit: (next, target, initialKey) => {
      if (!activeSubmit.value) {
        pendingRollback = {
          runs: runs.value,
          activeKey: activeKey.value,
          pageNum: list.pageNum.value,
          pagesSeen: new Map(pagesSeen)
        };
      }
      activeSubmit.value = next.length > 0;
      const previousSpatialKeys = new Set(
        runs.value.filter(run => run.request.kind !== 'attribute').map(run => hashKey([run.request]))
      );
      runs.value = next;
      revision.value += 1;
      pagesSeen = new Map();
      awaitingDraw.value = target.kind !== 'attribute' && next.length > 0;
      const initial = (initialKey ? next.find(run => run.key === initialKey) : undefined) ?? next[0] ?? null;
      show(initial);
      focus(target);
      if (target.kind !== 'attribute') {
        for (const run of next) {
          if (previousSpatialKeys.has(hashKey([run.request]))) {
            refetchFeatures(run.request);
          }
        }
      }
    },
    cancel,
    clear,
    drop: (keys, preferredActive) => {
      const next = runs.value.filter(run => !keys.has(run.key));
      if (next.length === runs.value.length) {
        return;
      }
      if (next.length === 0) {
        clear();
        return;
      }
      runs.value = next;
      for (const key of keys) {
        pagesSeen.delete(key);
      }
      if (activeKey.value !== null && keys.has(activeKey.value)) {
        const preferred = preferredActive ? next.find(run => run.key === preferredActive) : undefined;
        show(preferred ?? next[0] ?? null);
      }
    },
    reorder: keys => {
      const current = runs.value;
      if (current.length < 2 || current.some(run => run.source !== 'query')) {
        return;
      }
      const rank = new Map(keys.map((key, index) => [key, index]));
      const next = current.toSorted((a, b) => (rank.get(a.key) ?? keys.length) - (rank.get(b.key) ?? keys.length));
      if (next.some((run, index) => run !== current[index])) {
        runs.value = next;
      }
    },
    setActive: key => {
      const run = runs.value.find(item => item.key === key);
      if (!run || run.key === activeKey.value) {
        return;
      }
      if (activeKey.value !== null) {
        pagesSeen.set(activeKey.value, list.pageNum.value);
      }
      show(run);
    },
    setPage: page => {
      list.pageNum.value = page;
    },
    refresh: list.refresh,
    deriveGroup: () => resultGroup(runs.value, collections.value, tileBase, activeKey.value)
  };
}
