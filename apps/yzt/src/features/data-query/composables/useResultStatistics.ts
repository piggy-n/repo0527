import { hashKey, useQueryClient } from '@tanstack/vue-query';
import { LatestController } from '@mx/utils';
import {
  computed,
  type ComputedRef,
  getCurrentScope,
  nextTick,
  onScopeDispose,
  readonly,
  type Ref,
  ref,
  shallowRef,
  watch
} from 'vue';
import { saveFile } from '@/shared/file-transfer';
import { ApiError } from '@/shared/http/errors';
import { LOCAL_REGION_CATALOG, type RegionCatalog } from '@/shared/map/region/region-catalog';
import {
  exportStatReport,
  type StatAggregateResult,
  type StatField,
  type StatIndicator,
  type StatIndicatorCode,
  type StatMethod,
  type StatScopeParams
} from '../stat-api';
import type { CustomChartType } from '../stat-chart-options';
import {
  analyzeRunConditions,
  isLanduseLayer,
  isMissingAreaError,
  type LanduseStatLevel,
  orderOverviewFields,
  pickDefaultDimension,
  pickDefaultIndicator,
  pickOverviewIndicator,
  sanitizeMethodsForIndicator,
  selectableFieldsOf,
  toggleStatMethods
} from '../stat-model';
import {
  dataQueryStatKeys,
  type ShpGeometryTarget,
  type StatAggregateQueryParams,
  type StatFieldTarget,
  type StatIndicatorTarget,
  useShpGeometryQuery,
  useStatAggregateQuery,
  useStatFieldsQuery,
  useStatIndicatorsQuery,
  useStatLayersQuery
} from '../stat-queries';
import {
  type CustomRegionScope,
  deriveCustomRegionScope,
  resolveCustomRegionXzqdm,
  snapshotScopeKeyOf
} from '../stat-region';
import type { LayerRun } from './useQueryResults';

/** 结果面板的三种展示视图 */
export type ResultDisplayMode = 'chart' | 'custom' | 'table';

/** 高基数分类的展示截断档位 */
export type StatTopN = '15' | '30' | 'all';

/** 已点击「开始统计」提交生效的自定义统计配置快照 */
export interface CustomStatSubmission {
  readonly scopeKey: string;
  readonly regions: readonly string[];
  readonly dimension: string;
  readonly indicator: StatIndicatorCode;
  readonly methods: readonly StatMethod[];
  /** 每次手动触发或重试递增，用于驱动统一 Loading 过渡并支持同参数重算 */
  readonly runId: number;
}

/** 按查询对象（表名）独立记忆的统计视图交互状态 */
export interface LayerStatPreferences {
  readonly landuseLevel: LanduseStatLevel;
  /** 统计图表按当前属性条件手动切换的统计维度；null 表示沿用默认维度 */
  readonly overviewDimension: string | null;
  readonly dimension: string | null;
  readonly indicator: StatIndicatorCode | null;
  readonly methods: readonly StatMethod[];
  readonly chartType: CustomChartType;
  readonly topN: StatTopN;
  /** 自定义统计行政区划同级多选草稿（同级市或区县代码列表，空表示沿用主查询快照范围） */
  readonly customRegions: readonly string[];
  /** customRegions 对应的主查询快照范围键；主查询范围变动后自动复位 */
  readonly customRegionsBase: string | null;
  /** 多区划柱折组合图已勾选的折线分类代码；null 表示默认前 5 项 */
  readonly selectedSeries: readonly string[] | null;
  /** 已点击「开始统计」提交生效的自定义统计快照；null 表示尚未开始统计 */
  readonly submitted: CustomStatSubmission | null;
}

const DEFAULT_PREFS: LayerStatPreferences = {
  landuseLevel: 'primary',
  overviewDimension: null,
  dimension: null,
  indicator: null,
  methods: ['sum', 'avg'],
  chartType: 'bar',
  topN: '15',
  customRegions: [],
  customRegionsBase: null,
  selectedSeries: null,
  submitted: null
};

/** 统计视图的统一状态机 */
export type StatViewState =
  | { readonly kind: 'scope-error'; readonly message: string }
  | { readonly kind: 'unsupported-layer' }
  | { readonly kind: 'no-conditions' }
  | { readonly kind: 'no-fields' }
  | { readonly kind: 'no-indicators' }
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message?: string }
  | { readonly kind: 'empty'; readonly data: StatAggregateResult }
  | { readonly kind: 'ready'; readonly data: StatAggregateResult };

/** 可跨面板切换持久化的统计偏好容器（由 QueryResultPanel 持有） */
export interface StatPreferencesStore {
  readonly byLayer: Ref<ReadonlyMap<string, LayerStatPreferences>>;
  readonly areaUnsupported: Ref<ReadonlySet<string>>;
  readonly overviewCollapsed: Ref<boolean>;
}

/** 创建跨切换保持的统计偏好存储 */
export function createStatPreferencesStore(): StatPreferencesStore {
  return {
    byLayer: shallowRef<ReadonlyMap<string, LayerStatPreferences>>(new Map()),
    areaUnsupported: shallowRef<ReadonlySet<string>>(new Set()),
    overviewCollapsed: ref(false)
  };
}

export interface ResultStatistics {
  readonly isLanduse: ComputedRef<boolean>;
  readonly supportsArea: ComputedRef<boolean>;
  /** 统计图表按当前查询属性条件返回的可切换统计维度列表 */
  readonly overviewFields: ComputedRef<readonly StatField[]>;
  /** 统计图表当前生效的统计维度代码 */
  readonly overviewDimension: ComputedRef<string | null>;
  /** 自定义统计的图层全量可选维度列表 */
  readonly selectableFields: ComputedRef<readonly StatField[]>;
  readonly indicators: ComputedRef<readonly StatIndicator[]>;
  readonly landuseLevel: ComputedRef<LanduseStatLevel>;
  readonly dimension: ComputedRef<string | null>;
  readonly indicator: ComputedRef<StatIndicatorCode | null>;
  /** 当前统计配置草稿中的计算方法（点击「开始统计」后生效） */
  readonly methods: ComputedRef<readonly StatMethod[]>;
  /** 已点击「开始统计」生效的计算方法，用于驱动当前已展示的概况与图表 */
  readonly appliedMethods: ComputedRef<readonly StatMethod[]>;
  readonly chartType: ComputedRef<CustomChartType>;
  readonly topN: ComputedRef<StatTopN>;
  /** 自定义统计行政区划可选范围（锁定于上次已执行查询快照） */
  readonly customRegionScope: ComputedRef<CustomRegionScope>;
  /** 自定义统计已选同级市/区划代码草稿列表（禁止跨级混选，无数量上限） */
  readonly customRegions: ComputedRef<readonly string[]>;
  /** 草稿中是否已选 ≥ 2 个同级区划（决定计算方法是否自动切换为单选） */
  readonly isMultiRegionDraft: ComputedRef<boolean>;
  /** 多区划柱折组合图已筛选的折线分类代码（null 表示默认前 5 项） */
  readonly selectedSeries: ComputedRef<readonly string[] | null>;
  readonly canResetCustom: ComputedRef<boolean>;
  readonly overviewCollapsed: Readonly<Ref<boolean>>;
  readonly overviewState: ComputedRef<StatViewState>;
  /** 统计图表聚合请求是否正在进行（含重试/刷新） */
  readonly overviewFetching: ComputedRef<boolean>;
  /** 统计图表主动刷新/重试递增序号，驱动统一 Loading 面板过渡 */
  readonly overviewRunId: ComputedRef<number>;
  readonly customState: ComputedRef<StatViewState>;
  /** 自定义统计聚合请求是否正在进行（含同参数重算 refetch） */
  readonly customFetching: ComputedRef<boolean>;
  /** 当前对象已手动触发的自定义统计序号（未触发时为 0） */
  readonly customRunId: ComputedRef<number>;
  readonly exportingReport: Readonly<Ref<boolean>>;
  readonly setLanduseLevel: (level: LanduseStatLevel) => void;
  readonly setOverviewDimension: (code: string) => void;
  readonly setDimension: (code: string) => void;
  readonly setIndicator: (code: StatIndicatorCode) => void;
  readonly toggleMethod: (method: StatMethod) => void;
  readonly setChartType: (type: CustomChartType) => void;
  readonly setTopN: (topN: StatTopN) => void;
  readonly setCustomRegions: (codes: readonly string[]) => void;
  readonly setSelectedSeries: (codes: readonly string[] | null) => void;
  readonly startCustomStat: () => void;
  /** 取消在途的自定义统计请求，并回退至上一次已完成的统计快照或紧凑空态 */
  readonly cancelCustomStat: () => void;
  /** 取消在途的统计图表请求；无已缓存结果时返回 true 提示视图切回属性表格 */
  readonly cancelOverviewStat: () => boolean;
  readonly resetCustom: () => void;
  readonly setOverviewCollapsed: (collapsed: boolean) => void;
  readonly retry: () => void;
  readonly exportReport: () => Promise<boolean>;
}

export interface ResultStatisticsOptions {
  readonly activeRun: ComputedRef<LayerRun | null>;
  readonly displayMode: ComputedRef<ResultDisplayMode>;
  readonly store: StatPreferencesStore;
  /** 每次提交查询递增，用于同参数再次提交时刷新当前激活的统计查询缓存（ADR 0039） */
  readonly revision?: Readonly<Ref<number>>;
  /** 行政区划目录（默认回退本地目录，页面层可传入接口拉取的实时目录） */
  readonly regionCatalog?: ComputedRef<RegionCatalog>;
}

type ResolvedScope =
  | { readonly kind: 'ready'; readonly params: StatScopeParams }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string };

function sameMethodList(a: readonly StatMethod[], b: readonly StatMethod[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function businessErrorMessage(error: unknown): string | undefined {
  if (error instanceof ApiError && error.kind === 'business' && error.message.trim() !== '') {
    return error.message;
  }
  return undefined;
}

/**
 * 查询结果的统计拥有者：管理图层支持校验、字段与指标加载、空间范围与行政区划快照多选筛选、
 * 无面积图层自动降级、统计图表与自定义统计聚合请求及报表导出；作用域销毁时取消在途导出。
 * - 统计图表调 /fields 透传当前查询快照的 conditions，仅返回可分组的分类条件维度并支持动态切换；
 * - 自定义统计调 /fields 传空 conditions 拉取图层全量可选维度；
 * - 两个视图共享 /indicators 缓存，并在 /aggregate 与 /export 中均透传本次查询快照的范围与 conditions；
 * - 自定义统计的行政区划多选范围严格锁定于上次已执行查询快照
 */
export function useResultStatistics({
  activeRun,
  displayMode,
  store,
  revision,
  regionCatalog
}: ResultStatisticsOptions): ResultStatistics {
  if (!getCurrentScope()) {
    throw new Error('useResultStatistics 只能在组件的 setup 或 effectScope 中调用');
  }

  const queryClient = useQueryClient();
  const statActive = computed(() => displayMode.value !== 'table' && activeRun.value !== null);
  const catalog = computed(() => regionCatalog?.value ?? LOCAL_REGION_CATALOG);

  const shpTarget = computed((): ShpGeometryTarget | null => {
    const run = activeRun.value;
    if (!statActive.value || !run || run.request.kind !== 'shp') {
      return null;
    }
    return { fileId: run.request.fileId, file: run.request.file };
  });
  const shpQuery = useShpGeometryQuery(shpTarget);

  const resolvedScope = computed((): ResolvedScope => {
    const run = activeRun.value;
    if (!run) {
      return { kind: 'loading' };
    }
    if (run.request.kind === 'attribute') {
      return { kind: 'ready', params: { xzqdm: run.request.xzqdm } };
    }
    if (run.request.kind === 'geometry') {
      return { kind: 'ready', params: { geometry: run.request.geometry, relation: 'INTERSECTS' } };
    }
    if (shpQuery.isError.value) {
      return { kind: 'error', message: 'SHP 文件解析失败，请重新上传有效的面图层' };
    }
    const parsed = shpQuery.data.value;
    if (!parsed) {
      return { kind: 'loading' };
    }
    if (!parsed.ok) {
      return { kind: 'error', message: parsed.reason };
    }
    return { kind: 'ready', params: { geometry: parsed.geometry, relation: 'INTERSECTS' } };
  });

  const layersQuery = useStatLayersQuery(statActive);

  // 图层支持校验：接口返回列表后核对当前对象是否在可统计清单中（兼容物理表名与 property+year）
  const layerSupported = computed((): 'pending' | 'supported' | 'unsupported' => {
    const run = activeRun.value;
    if (!run) {
      return 'unsupported';
    }
    const layers = layersQuery.data.value;
    if (!layers) {
      return 'pending';
    }
    const lowerTable = run.request.layerCode.toLowerCase();
    const upperProperty = run.code.toUpperCase();
    const matched = layers.some(
      item =>
        item.tableName.toLowerCase() === lowerTable ||
        (item.property.toUpperCase() === upperProperty && item.year === run.year)
    );
    return matched ? 'supported' : 'unsupported';
  });

  const conditionSummary = computed(() => {
    const run = activeRun.value;
    return run ? analyzeRunConditions(run.request.conditions, run.summary.clauses) : null;
  });

  // 统计图表按当前查询快照的 conditions 拉取可分组分类维度（非分类条件由后端标记 selectable: false）
  const overviewFieldTarget = computed((): StatFieldTarget | null => {
    const run = activeRun.value;
    if (
      displayMode.value !== 'chart' ||
      !run ||
      layerSupported.value !== 'supported' ||
      run.request.conditions.trim() === ''
    ) {
      return null;
    }
    return {
      layerCode: run.request.layerCode,
      property: run.code.toUpperCase(),
      year: run.year,
      conditions: run.request.conditions
    };
  });
  const overviewFieldsQuery = useStatFieldsQuery(overviewFieldTarget);

  // 自定义统计沿用空 conditions 拉取图层全量可选维度
  const customFieldTarget = computed((): StatFieldTarget | null => {
    const run = activeRun.value;
    if (displayMode.value !== 'custom' || !run || layerSupported.value !== 'supported') {
      return null;
    }
    return {
      layerCode: run.request.layerCode,
      property: run.code.toUpperCase(),
      year: run.year,
      conditions: ''
    };
  });
  const customFieldsQuery = useStatFieldsQuery(customFieldTarget);

  // 统计图表与自定义统计共享按当前资源与年份动态获取的指标列表（不随属性筛选变化，conditions 传空）
  const indicatorTarget = computed((): StatIndicatorTarget | null => {
    const run = activeRun.value;
    if (!statActive.value || !run || layerSupported.value !== 'supported') {
      return null;
    }
    return {
      layerCode: run.request.layerCode,
      property: run.code.toUpperCase(),
      year: run.year,
      conditions: ''
    };
  });
  const indicatorsQuery = useStatIndicatorsQuery(indicatorTarget);

  const overviewFields = computed((): readonly StatField[] => {
    const raw = overviewFieldsQuery.data.value;
    if (!raw) {
      return [];
    }
    return orderOverviewFields(raw, conditionSummary.value?.groupableCodes ?? []);
  });

  const selectableFields = computed((): readonly StatField[] =>
    customFieldsQuery.data.value ? selectableFieldsOf(customFieldsQuery.data.value) : []
  );

  const isLanduse = computed(() => {
    const run = activeRun.value;
    return run ? isLanduseLayer(run.code) : false;
  });

  const supportsArea = computed(() => {
    const run = activeRun.value;
    return run ? !store.areaUnsupported.value.has(run.key) : true;
  });

  const currentPrefs = computed((): LayerStatPreferences => {
    const key = activeRun.value?.key;
    return key ? (store.byLayer.value.get(key) ?? DEFAULT_PREFS) : DEFAULT_PREFS;
  });

  function updatePrefs(patch: Partial<LayerStatPreferences>): void {
    const key = activeRun.value?.key;
    if (!key) {
      return;
    }
    const next = new Map(store.byLayer.value);
    next.set(key, { ...currentPrefs.value, ...patch });
    store.byLayer.value = next;
  }

  function markAreaUnsupported(key: string): void {
    if (store.areaUnsupported.value.has(key)) {
      return;
    }
    const nextUnsupported = new Set(store.areaUnsupported.value);
    nextUnsupported.add(key);
    store.areaUnsupported.value = nextUnsupported;
    const prev = store.byLayer.value.get(key) ?? DEFAULT_PREFS;
    const nextIndicator = prev.indicator === 'TBMJ' ? null : prev.indicator;
    const nextSubmitted = prev.submitted?.indicator === 'TBMJ' ? null : prev.submitted;
    const nextPrefs = new Map(store.byLayer.value);
    nextPrefs.set(key, {
      ...prev,
      indicator: nextIndicator,
      methods: sanitizeMethodsForIndicator(prev.methods, nextIndicator ?? 'TBMJ'),
      submitted: nextSubmitted
    });
    store.byLayer.value = nextPrefs;
  }

  const indicators = computed((): readonly StatIndicator[] => indicatorsQuery.data.value ?? []);

  const landuseLevel = computed(() => currentPrefs.value.landuseLevel);

  const defaultOverviewDimension = computed(() => {
    const run = activeRun.value;
    const fields = overviewFields.value;
    if (!run || fields.length === 0) {
      return null;
    }
    return pickDefaultDimension(run.code, fields, 'overview');
  });

  const overviewDimension = computed((): string | null => {
    const fields = overviewFields.value;
    if (fields.length === 0) {
      return null;
    }
    const saved = currentPrefs.value.overviewDimension;
    if (saved && fields.some(field => field.code === saved)) {
      return saved;
    }
    return defaultOverviewDimension.value;
  });

  const defaultCustomDimension = computed(() => {
    const run = activeRun.value;
    const fields = customFieldsQuery.data.value;
    if (!run || !fields) {
      return null;
    }
    return pickDefaultDimension(run.code, fields, 'custom');
  });

  const dimension = computed((): string | null => {
    const run = activeRun.value;
    const fields = customFieldsQuery.data.value;
    if (!run || !fields) {
      return null;
    }
    const saved = currentPrefs.value.dimension;
    if (saved && selectableFields.value.some(field => field.code === saved)) {
      return saved;
    }
    return defaultCustomDimension.value;
  });

  const defaultIndicator = computed((): StatIndicatorCode | null => {
    const available = supportsArea.value
      ? indicators.value
      : indicators.value.filter(item => item.code !== 'TBMJ');
    return pickDefaultIndicator(available);
  });
  const defaultMethods = computed((): readonly StatMethod[] =>
    sanitizeMethodsForIndicator(DEFAULT_PREFS.methods, defaultIndicator.value ?? 'TBMJ')
  );

  const indicator = computed((): StatIndicatorCode | null => {
    const saved = currentPrefs.value.indicator;
    if (saved && !(saved === 'TBMJ' && !supportsArea.value) && indicators.value.some(item => item.code === saved)) {
      return saved;
    }
    return defaultIndicator.value;
  });

  // 自定义统计的行政区划可选范围严格绑定上次已执行查询的快照（activeRun.request），不随左侧草稿变动
  const baseScopeKey = computed(() => (activeRun.value ? snapshotScopeKeyOf(activeRun.value.request) : null));
  const customRegionScope = computed((): CustomRegionScope => deriveCustomRegionScope(activeRun.value, catalog.value));
  const rawCustomRegions = computed((): readonly string[] =>
    baseScopeKey.value !== null && currentPrefs.value.customRegionsBase === baseScopeKey.value
      ? currentPrefs.value.customRegions
      : []
  );
  const customRegionResolution = computed(() =>
    resolveCustomRegionXzqdm(customRegionScope.value, rawCustomRegions.value)
  );
  const customRegions = computed((): readonly string[] => customRegionResolution.value.selectedCodes);
  const isMultiRegionDraft = computed(() => customRegions.value.length >= 2);
  const selectedSeries = computed(() => currentPrefs.value.selectedSeries);

  const methods = computed((): readonly StatMethod[] =>
    sanitizeMethodsForIndicator(currentPrefs.value.methods, indicator.value ?? 'TBMJ', isMultiRegionDraft.value)
  );

  const chartType = computed(() => currentPrefs.value.chartType);
  const topN = computed(() => currentPrefs.value.topN);

  // 已提交生效的自定义统计快照：未点「开始统计」或主查询范围变化时为 null
  const activeSubmission = computed((): CustomStatSubmission | null => {
    const sub = currentPrefs.value.submitted;
    if (!sub || baseScopeKey.value === null || sub.scopeKey !== baseScopeKey.value) {
      return null;
    }
    if (!selectableFields.value.some(field => field.code === sub.dimension)) {
      return null;
    }
    if (
      (sub.indicator === 'TBMJ' && !supportsArea.value) ||
      !indicators.value.some(item => item.code === sub.indicator)
    ) {
      return null;
    }
    return sub;
  });

  const appliedMethods = computed((): readonly StatMethod[] => {
    const sub = activeSubmission.value;
    if (!sub) {
      return methods.value;
    }
    return sanitizeMethodsForIndicator(sub.methods, sub.indicator, sub.regions.length >= 2);
  });

  const customSubmittedScope = computed((): ResolvedScope => {
    const sub = activeSubmission.value;
    if (!sub) {
      return resolvedScope.value;
    }
    const scope = customRegionScope.value;
    if (scope.kind === 'selectable') {
      const resolved = resolveCustomRegionXzqdm(scope, sub.regions);
      return { kind: 'ready', params: { xzqdm: resolved.xzqdm } };
    }
    return resolvedScope.value;
  });

  // 重置仅针对 4 项配置草稿（行政区划、统计维度、统计指标、计算方法）
  const canResetCustom = computed(() => {
    if (customRegions.value.length > 0) {
      return true;
    }
    if (dimension.value !== null && defaultCustomDimension.value !== null && dimension.value !== defaultCustomDimension.value) {
      return true;
    }
    if (indicator.value !== defaultIndicator.value) {
      return true;
    }
    return !sameMethodList(methods.value, defaultMethods.value);
  });

  const overviewIndicator = computed((): StatIndicatorCode | null => {
    const list = indicatorsQuery.data.value;
    if (!list) {
      return null;
    }
    return supportsArea.value ? pickOverviewIndicator(list) : 'COUNT';
  });

  const overviewParams = computed((): StatAggregateQueryParams | null => {
    if (displayMode.value !== 'chart' || layerSupported.value !== 'supported') {
      return null;
    }
    const run = activeRun.value;
    const scope = resolvedScope.value;
    const dim = overviewDimension.value;
    const ind = overviewIndicator.value;
    if (!run || scope.kind !== 'ready' || !dim || !ind) {
      return null;
    }
    return {
      ...scope.params,
      layerCode: run.request.layerCode,
      property: run.code.toUpperCase(),
      year: run.year,
      conditions: run.request.conditions,
      dimension: dim,
      indicator: ind
    };
  });

  const customParams = computed((): StatAggregateQueryParams | null => {
    if (displayMode.value !== 'custom' || layerSupported.value !== 'supported' || !indicatorsQuery.data.value) {
      return null;
    }
    const run = activeRun.value;
    const sub = activeSubmission.value;
    const scope = customSubmittedScope.value;
    if (!run || !sub || scope.kind !== 'ready') {
      return null;
    }
    return {
      ...scope.params,
      layerCode: run.request.layerCode,
      property: run.code.toUpperCase(),
      year: run.year,
      conditions: run.request.conditions,
      dimension: sub.dimension,
      indicator: sub.indicator
    };
  });

  const overviewQuery = useStatAggregateQuery(overviewParams);
  const customQuery = useStatAggregateQuery(customParams);
  const overviewRunSeq = ref(0);
  let nextCustomRunId = 0;
  const nextCustomRunSeq = (): number => ++nextCustomRunId;

  const activeRunKey = computed(() => activeRun.value?.key ?? null);
  const activeRequestKey = computed(() => (activeRun.value ? hashKey([activeRun.value.request]) : null));
  let prevOverviewParams: StatAggregateQueryParams | null = null;
  let prevCustomParams: StatAggregateQueryParams | null = null;
  watch(
    overviewParams,
    (next, prev) => {
      if (prev && (!next || hashKey([next]) !== hashKey([prev]))) {
        prevOverviewParams = prev;
      }
    },
    { flush: 'sync' }
  );
  watch(
    customParams,
    (next, prev) => {
      if (prev && (!next || hashKey([next]) !== hashKey([prev]))) {
        prevCustomParams = prev;
      }
    },
    { flush: 'sync' }
  );

  // 每次提交查询或同一对象请求变更时重置计时序号并按需刷新/取消已过期在途请求（ADR 0039）
  watch(
    [() => revision?.value ?? 0, activeRunKey, activeRequestKey],
    ([nextRev, nextKey, nextReq], [prevRev, prevKey, prevReq]) => {
      const submitted = nextRev > prevRev;
      const sameLayerRequestChanged = nextKey !== null && nextKey === prevKey && nextReq !== prevReq;
      if (!submitted && !sameLayerRequestChanged) {
        return;
      }
      if (!statActive.value || activeRun.value === null) {
        return;
      }
      if (displayMode.value === 'chart' && prevOverviewParams !== null) {
        const currentKey = overviewParams.value ? hashKey([overviewParams.value]) : null;
        if (currentKey !== hashKey([prevOverviewParams])) {
          void queryClient.cancelQueries(
            { queryKey: dataQueryStatKeys.aggregate(prevOverviewParams), exact: true },
            { revert: true }
          );
        }
        prevOverviewParams = null;
      }
      if (displayMode.value === 'custom' && prevCustomParams !== null) {
        const currentKey = customParams.value ? hashKey([customParams.value]) : null;
        if (currentKey !== hashKey([prevCustomParams])) {
          void queryClient.cancelQueries(
            { queryKey: dataQueryStatKeys.aggregate(prevCustomParams), exact: true },
            { revert: true }
          );
        }
        prevCustomParams = null;
      }
      if (submitted) {
        if (layersQuery.isError.value && !layersQuery.isFetching.value) {
          if (displayMode.value === 'chart' && activeRun.value.request.conditions.trim() !== '') {
            overviewRunSeq.value += 1;
          }
          void layersQuery.refetch();
          return;
        }
        if (displayMode.value === 'chart' && overviewFieldsQuery.isError.value && !overviewFieldsQuery.isFetching.value) {
          overviewRunSeq.value += 1;
          void overviewFieldsQuery.refetch();
          return;
        }
        if (displayMode.value === 'custom' && customFieldsQuery.isError.value && !customFieldsQuery.isFetching.value) {
          void customFieldsQuery.refetch();
          return;
        }
        if (indicatorsQuery.isError.value && !indicatorsQuery.isFetching.value) {
          if (displayMode.value === 'chart' && activeRun.value.request.conditions.trim() !== '') {
            overviewRunSeq.value += 1;
          }
          void indicatorsQuery.refetch();
          return;
        }
        if (displayMode.value === 'chart') {
          if (activeRun.value.request.conditions.trim() === '' || layerSupported.value === 'unsupported') {
            return;
          }
          overviewRunSeq.value += 1;
          if (overviewParams.value !== null && (nextReq === prevReq || !overviewQuery.isFetching.value)) {
            void overviewQuery.refetch();
          }
        } else if (displayMode.value === 'custom') {
          if (layerSupported.value === 'unsupported') {
            return;
          }
          const sub = activeSubmission.value;
          if (sub) {
            updatePrefs({ submitted: { ...sub, runId: nextCustomRunSeq() } });
            if (customParams.value !== null && (nextReq === prevReq || !customQuery.isFetching.value)) {
              void customQuery.refetch();
            }
          }
        }
        return;
      }
      // 同一对象未递增 revision 但请求已变更且正在拉取（如条件直切）：同样递增序号使耗时归零
      if (displayMode.value === 'chart' && (overviewFetching.value || overviewState.value.kind === 'loading')) {
        overviewRunSeq.value += 1;
      } else if (
        displayMode.value === 'custom' &&
        activeSubmission.value !== null &&
        (customFetching.value || customState.value.kind === 'loading')
      ) {
        updatePrefs({ submitted: { ...activeSubmission.value, runId: nextCustomRunSeq() } });
      }
    },
    { flush: 'post' }
  );

  // 无面积字段的图层首次按面积指标请求返回 40000 时，记住该图层不支持面积并无缝降级为 COUNT
  watch(
    () => [overviewQuery.error.value, overviewParams.value?.indicator, activeRun.value?.key] as const,
    ([err, reqIndicator, key]) => {
      if (key && reqIndicator && reqIndicator !== 'COUNT' && isMissingAreaError(err)) {
        markAreaUnsupported(key);
      }
    },
    { immediate: true }
  );
  watch(
    () => [customQuery.error.value, customParams.value?.indicator, activeRun.value?.key] as const,
    ([err, reqIndicator, key]) => {
      if (key && reqIndicator === 'TBMJ' && isMissingAreaError(err)) {
        markAreaUnsupported(key);
      }
    },
    { immediate: true }
  );

  function deriveViewState(
    query: ReturnType<typeof useStatAggregateQuery>,
    reqParams: StatAggregateQueryParams | null,
    scope: ResolvedScope,
    mode: 'overview' | 'custom'
  ): StatViewState {
    const run = activeRun.value;
    if (!run) {
      return { kind: 'loading' };
    }
    const requireIndicators = mode === 'custom';
    if (mode === 'overview' && run.request.conditions.trim() === '') {
      return { kind: 'no-conditions' };
    }
    if (scope.kind === 'error') {
      return { kind: 'scope-error', message: scope.message };
    }
    if (layersQuery.isError.value) {
      return { kind: 'error' };
    }
    if (layerSupported.value === 'pending') {
      return { kind: 'loading' };
    }
    if (layerSupported.value === 'unsupported') {
      return { kind: 'unsupported-layer' };
    }
    const activeFieldsQuery = mode === 'overview' ? overviewFieldsQuery : customFieldsQuery;
    const activeSelectable = mode === 'overview' ? overviewFields.value : selectableFields.value;
    if (activeFieldsQuery.isError.value) {
      return { kind: 'error' };
    }
    if (!activeFieldsQuery.data.value) {
      return { kind: 'loading' };
    }
    if (activeSelectable.length === 0) {
      return { kind: 'no-fields' };
    }
    if (indicatorsQuery.isError.value) {
      return { kind: 'error' };
    }
    if (!indicatorsQuery.data.value) {
      return { kind: 'loading' };
    }
    if (requireIndicators && indicator.value === null) {
      return { kind: 'no-indicators' };
    }
    if (scope.kind === 'loading') {
      return { kind: 'loading' };
    }
    if (requireIndicators && activeSubmission.value === null) {
      return { kind: 'idle' };
    }
    // 即将降级为 COUNT 时保持 loading，不闪烁错误页
    const fallingBackToCount =
      reqParams !== null &&
      (requireIndicators ? reqParams.indicator === 'TBMJ' : reqParams.indicator !== 'COUNT') &&
      isMissingAreaError(query.error.value);
    if (fallingBackToCount) {
      return { kind: 'loading' };
    }
    if (query.isError.value) {
      const message = businessErrorMessage(query.error.value);
      return message === undefined ? { kind: 'error' } : { kind: 'error', message };
    }
    const data = query.data.value;
    if (!data) {
      return { kind: 'loading' };
    }
    if (data.totalCount === 0 || data.items.length === 0) {
      return { kind: 'empty', data };
    }
    return { kind: 'ready', data };
  }

  const overviewState = computed(() =>
    deriveViewState(overviewQuery, overviewParams.value, resolvedScope.value, 'overview')
  );
  const overviewFetching = computed(
    () =>
      overviewQuery.isFetching.value ||
      layersQuery.isFetching.value ||
      overviewFieldsQuery.isFetching.value ||
      indicatorsQuery.isFetching.value
  );
  const overviewRunId = computed(() => overviewRunSeq.value);
  const customState = computed(() =>
    deriveViewState(customQuery, customParams.value, customSubmittedScope.value, 'custom')
  );
  const customFetching = computed(() => customQuery.isFetching.value);
  const customRunId = computed(() => activeSubmission.value?.runId ?? 0);

  const exportingReport = ref(false);
  const exports = new LatestController();
  onScopeDispose(() => exports[Symbol.dispose]());

  async function exportReport(): Promise<boolean> {
    const params = customParams.value;
    if (exportingReport.value || !params) {
      return false;
    }
    const signal = exports.next();
    exportingReport.value = true;
    try {
      const primaryMethod = appliedMethods.value[0] ?? 'sum';
      const file = await exportStatReport({ ...params, method: primaryMethod }, signal);
      if (signal.aborted) {
        return false;
      }
      saveFile(file);
      return true;
    } catch {
      return false;
    } finally {
      if (!signal.aborted) {
        exportingReport.value = false;
      }
    }
  }

  const previousByLayer = new Map<
    string,
    {
      readonly submitted: CustomStatSubmission | null;
      readonly topN: StatTopN;
      readonly selectedSeries: readonly string[] | null;
    }
  >();

  // 自定义统计落定后清理对应对象的回滚快照，避免过期快照留存
  watch(
    () => [activeRun.value?.key, customQuery.isFetching.value, customState.value.kind] as const,
    ([key, isFetching, kind]) => {
      if (key && !isFetching && (kind === 'ready' || kind === 'empty')) {
        previousByLayer.delete(key);
      }
    }
  );

  function cancelPendingMetadataAndShp(): void {
    const shp = shpTarget.value;
    if (shp && shpQuery.isFetching.value) {
      void queryClient.cancelQueries(
        { queryKey: dataQueryStatKeys.shpGeometry(shp.fileId), exact: true },
        { revert: true }
      );
    }
    if (layersQuery.isFetching.value) {
      void queryClient.cancelQueries({ queryKey: dataQueryStatKeys.layers(), exact: true }, { revert: true });
    }
    if (overviewFieldTarget.value && overviewFieldsQuery.isFetching.value) {
      void queryClient.cancelQueries(
        { queryKey: dataQueryStatKeys.fields(overviewFieldTarget.value), exact: true },
        { revert: true }
      );
    }
    if (customFieldTarget.value && customFieldsQuery.isFetching.value) {
      void queryClient.cancelQueries(
        { queryKey: dataQueryStatKeys.fields(customFieldTarget.value), exact: true },
        { revert: true }
      );
    }
    if (indicatorTarget.value && indicatorsQuery.isFetching.value) {
      void queryClient.cancelQueries(
        { queryKey: dataQueryStatKeys.indicators(indicatorTarget.value), exact: true },
        { revert: true }
      );
    }
  }

  function startCustomStat(): void {
    const run = activeRun.value;
    const scopeKey = baseScopeKey.value;
    const dim = dimension.value;
    const ind = indicator.value;
    if (!run || !scopeKey || !dim || !ind) {
      return;
    }
    const prev = currentPrefs.value;
    const prevKind = customState.value.kind;
    if (prevKind === 'ready' || prevKind === 'empty') {
      const validPrevSubmitted = prev.submitted?.scopeKey === scopeKey ? prev.submitted : null;
      previousByLayer.set(run.key, {
        submitted: validPrevSubmitted,
        topN: prev.topN,
        selectedSeries: prev.selectedSeries
      });
    } else if (prevKind === 'idle') {
      previousByLayer.set(run.key, {
        submitted: null,
        topN: prev.topN,
        selectedSeries: prev.selectedSeries
      });
    } else {
      // 上一次提交失败或仍在途：保留先前同作用域的成功回滚点，避免失败快照污染取消回滚目标
      const existing = previousByLayer.get(run.key);
      if (!existing || (existing.submitted !== null && existing.submitted.scopeKey !== scopeKey)) {
        previousByLayer.set(run.key, {
          submitted: null,
          topN: prev.topN,
          selectedSeries: prev.selectedSeries
        });
      }
    }
    const nextRunId = nextCustomRunSeq();
    const dimensionChanged = prev.submitted !== null && prev.submitted.dimension !== dim;
    updatePrefs({
      submitted: {
        scopeKey,
        regions: [...customRegions.value],
        dimension: dim,
        indicator: ind,
        methods: [...methods.value],
        runId: nextRunId
      },
      ...(dimensionChanged ? { topN: '15', selectedSeries: null } : {})
    });
    // 等待 Vue Query observer 同步新 queryKey：仅在本次提交仍激活且未在拉取时显式刷新，防止同帧取消误刷旧快照
    void nextTick(() => {
      if (
        activeRun.value?.key === run.key &&
        activeSubmission.value?.runId === nextRunId &&
        customParams.value !== null &&
        !customQuery.isFetching.value
      ) {
        void customQuery.refetch();
      }
    });
  }

  function cancelCustomStat(): void {
    const params = customParams.value;
    if (params !== null) {
      void queryClient.cancelQueries({ queryKey: dataQueryStatKeys.aggregate(params), exact: true }, { revert: true });
    }
    cancelPendingMetadataAndShp();
    const key = activeRun.value?.key;
    if (!key) {
      return;
    }
    const rollback = previousByLayer.get(key);
    previousByLayer.delete(key);
    if (rollback) {
      const restoredSubmitted =
        rollback.submitted && rollback.submitted.scopeKey === baseScopeKey.value ? rollback.submitted : null;
      updatePrefs({
        submitted: restoredSubmitted,
        topN: rollback.topN,
        selectedSeries: rollback.selectedSeries
      });
      return;
    }
    // 非本次手动触发（如结果重查刷新）时：已有缓存则保留已展示图表，无缓存则回到紧凑空态
    if (customQuery.data.value === undefined) {
      updatePrefs({ submitted: null });
    }
  }

  // 记录统计图表切维度前的上一次稳定维度，便于加载期间取消时无缝退回上一维度而不切回属性表格
  const previousOverviewDimByLayer = new Map<string, string>();
  watch(
    () => [activeRun.value?.key, overviewQuery.isFetching.value, overviewState.value.kind] as const,
    ([key, isFetching, kind]) => {
      if (key && !isFetching && (kind === 'ready' || kind === 'empty')) {
        previousOverviewDimByLayer.delete(key);
      }
    }
  );

  function setOverviewDimension(code: string): void {
    const run = activeRun.value;
    if (!run || !overviewFields.value.some(field => field.code === code) || overviewDimension.value === code) {
      return;
    }
    const prevKind = overviewState.value.kind;
    if ((prevKind === 'ready' || prevKind === 'empty') && overviewDimension.value !== null) {
      previousOverviewDimByLayer.set(run.key, overviewDimension.value);
    }
    updatePrefs({ overviewDimension: code });
    const nextParams = overviewParams.value;
    if (nextParams !== null && queryClient.getQueryData(dataQueryStatKeys.aggregate(nextParams)) === undefined) {
      overviewRunSeq.value += 1;
    }
  }

  function cancelOverviewStat(): boolean {
    const params = overviewParams.value;
    if (params !== null) {
      void queryClient.cancelQueries({ queryKey: dataQueryStatKeys.aggregate(params), exact: true }, { revert: true });
    }
    cancelPendingMetadataAndShp();
    const key = activeRun.value?.key;
    if (key) {
      const rollbackDim = previousOverviewDimByLayer.get(key);
      previousOverviewDimByLayer.delete(key);
      if (rollbackDim && overviewFields.value.some(field => field.code === rollbackDim)) {
        updatePrefs({ overviewDimension: rollbackDim });
        return false;
      }
    }
    const hasCachedOverview = overviewQuery.data.value !== undefined && layerSupported.value === 'supported';
    return !hasCachedOverview;
  }

  function retry(): void {
    if (layersQuery.isError.value) {
      void layersQuery.refetch();
      return;
    }
    if (displayMode.value === 'chart' && overviewFieldsQuery.isError.value) {
      void overviewFieldsQuery.refetch();
      return;
    }
    if (displayMode.value === 'custom' && customFieldsQuery.isError.value) {
      void customFieldsQuery.refetch();
      return;
    }
    if (indicatorsQuery.isError.value) {
      void indicatorsQuery.refetch();
      return;
    }
    if (displayMode.value === 'chart') {
      overviewRunSeq.value += 1;
      void overviewQuery.refetch();
    } else if (displayMode.value === 'custom') {
      const sub = activeSubmission.value;
      if (sub) {
        updatePrefs({ submitted: { ...sub, runId: nextCustomRunSeq() } });
      }
      void customQuery.refetch();
    }
  }

  return {
    isLanduse,
    supportsArea,
    overviewFields,
    overviewDimension,
    selectableFields,
    indicators,
    landuseLevel,
    dimension,
    indicator,
    methods,
    appliedMethods,
    chartType,
    topN,
    customRegionScope,
    customRegions,
    isMultiRegionDraft,
    selectedSeries,
    canResetCustom,
    overviewCollapsed: readonly(store.overviewCollapsed),
    overviewState,
    overviewFetching,
    overviewRunId,
    customState,
    customFetching,
    customRunId,
    exportingReport: readonly(exportingReport),
    setLanduseLevel: level => updatePrefs({ landuseLevel: level }),
    setOverviewDimension,
    setDimension: code => updatePrefs({ dimension: code }),
    setIndicator: code => {
      if (code === 'TBMJ' && !supportsArea.value) {
        return;
      }
      updatePrefs({
        indicator: code,
        methods: sanitizeMethodsForIndicator(currentPrefs.value.methods, code, isMultiRegionDraft.value)
      });
    },
    toggleMethod: method => {
      const current = indicator.value;
      if (!current) {
        return;
      }
      const next = toggleStatMethods(methods.value, method, current, isMultiRegionDraft.value);
      if (next !== methods.value) {
        updatePrefs({ methods: next });
      }
    },
    setChartType: type => updatePrefs({ chartType: type }),
    setTopN: next => updatePrefs({ topN: next }),
    setSelectedSeries: codes => updatePrefs({ selectedSeries: codes === null ? null : [...codes] }),
    setCustomRegions: codes => {
      const key = activeRun.value?.key;
      const scope = customRegionScope.value;
      if (!key || scope.kind !== 'selectable') {
        return;
      }
      const resolved = resolveCustomRegionXzqdm(scope, codes);
      updatePrefs({
        customRegions: resolved.selectedCodes,
        customRegionsBase: baseScopeKey.value
      });
    },
    startCustomStat,
    cancelCustomStat,
    cancelOverviewStat,
    resetCustom: () =>
      updatePrefs({
        dimension: null,
        indicator: null,
        methods: defaultMethods.value,
        customRegions: [],
        customRegionsBase: baseScopeKey.value
      }),
    setOverviewCollapsed: collapsed => {
      store.overviewCollapsed.value = collapsed;
    },
    retry,
    exportReport
  };
}
