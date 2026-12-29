import { LatestController } from '@mx/utils';
import { computed, type ComputedRef, getCurrentScope, onScopeDispose, readonly, type Ref, ref, shallowRef, watch } from 'vue';
import { saveFile } from '@/shared/file-transfer';
import { ApiError } from '@/shared/http/errors';
import { LOCAL_REGION_CATALOG, type RegionCatalog } from '@/shared/map/region/region-catalog';
import {
  exportStatCsv,
  type StatAggregateResult,
  type StatField,
  type StatIndicator,
  type StatIndicatorCode,
  type StatMethod,
  type StatScopeParams
} from '../stat-api';
import type { CustomChartType } from '../stat-chart-options';
import {
  isLanduseLayer,
  isMissingAreaError,
  type LanduseStatLevel,
  pickDefaultDimension,
  pickDefaultIndicator,
  pickOverviewIndicator,
  sanitizeMethodsForIndicator,
  selectableFieldsOf,
  toggleStatMethods
} from '../stat-model';
import {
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

/** 按查询对象（表名）独立记忆的统计视图交互状态 */
export interface LayerStatPreferences {
  readonly landuseLevel: LanduseStatLevel;
  readonly dimension: string | null;
  readonly indicator: StatIndicatorCode | null;
  readonly methods: readonly StatMethod[];
  readonly chartType: CustomChartType;
  readonly topN: StatTopN;
  /** 自定义统计行政区划多选值（末级区划码列表，空表示沿用主查询快照范围） */
  readonly customRegions: readonly string[];
  /** customRegions 对应的主查询快照范围键；主查询范围变动后自动复位 */
  readonly customRegionsBase: string | null;
}

const DEFAULT_PREFS: LayerStatPreferences = {
  landuseLevel: 'primary',
  dimension: null,
  indicator: null,
  methods: ['sum', 'avg'],
  chartType: 'bar',
  topN: '15',
  customRegions: [],
  customRegionsBase: null
};

/** 统计视图的统一状态机 */
export type StatViewState =
  | { readonly kind: 'scope-error'; readonly message: string }
  | { readonly kind: 'unsupported-layer' }
  | { readonly kind: 'no-conditions' }
  | { readonly kind: 'no-fields' }
  | { readonly kind: 'no-indicators' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message?: string }
  | { readonly kind: 'empty'; readonly data: StatAggregateResult }
  | { readonly kind: 'ready'; readonly data: StatAggregateResult };

/** 自定义统计区划选择结果 */
export type CustomRegionChangeResult =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly reason: string };

/** 提交自定义区划草稿时显式绑定的目标对象与快照作用域（防止切页签串写） */
export interface CustomRegionTarget {
  readonly key: string;
  readonly scope: CustomRegionScope;
}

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
  readonly selectableFields: ComputedRef<readonly StatField[]>;
  readonly indicators: ComputedRef<readonly StatIndicator[]>;
  readonly landuseLevel: ComputedRef<LanduseStatLevel>;
  readonly dimension: ComputedRef<string | null>;
  readonly indicator: ComputedRef<StatIndicatorCode | null>;
  readonly methods: ComputedRef<readonly StatMethod[]>;
  readonly chartType: ComputedRef<CustomChartType>;
  readonly topN: ComputedRef<StatTopN>;
  /** 自定义统计行政区划可选范围（锁定于上次已执行查询快照） */
  readonly customRegionScope: ComputedRef<CustomRegionScope>;
  /** 自定义统计已选末级行政区划代码列表 */
  readonly customRegions: ComputedRef<readonly string[]>;
  readonly canResetCustom: ComputedRef<boolean>;
  readonly overviewCollapsed: Readonly<Ref<boolean>>;
  readonly overviewState: ComputedRef<StatViewState>;
  readonly customState: ComputedRef<StatViewState>;
  readonly exportingCsv: Readonly<Ref<boolean>>;
  readonly setLanduseLevel: (level: LanduseStatLevel) => void;
  readonly setDimension: (code: string) => void;
  readonly setIndicator: (code: StatIndicatorCode) => void;
  readonly toggleMethod: (method: StatMethod) => void;
  readonly setChartType: (type: CustomChartType) => void;
  readonly setTopN: (topN: StatTopN) => void;
  readonly setCustomRegions: (
    codes: readonly string[],
    target?: CustomRegionTarget
  ) => CustomRegionChangeResult;
  readonly resetCustom: () => void;
  readonly setOverviewCollapsed: (collapsed: boolean) => void;
  readonly retry: () => void;
  readonly exportCsv: () => Promise<boolean>;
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
 * 无面积图层自动降级、统计图表与自定义统计聚合请求及 CSV 导出；作用域销毁时取消在途导出。
 * - 两个视图共享 /fields（conditions 传空）拉取图层全量可选维度，避免面积/数值/非字典筛选条件导致无可用维度；
 * - 统计图表与自定义统计的 /aggregate 及 /export 均透传本次查询快照的范围与 conditions；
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

  // 统计图表与自定义统计共用全量可选维度（/fields 不传 conditions，避免面积/文本等非字典筛选导致 selectable 为空）
  const fieldTarget = computed((): StatFieldTarget | null => {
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
  const fieldsQuery = useStatFieldsQuery(fieldTarget);

  // 统计图表与自定义统计共享按当前资源与年份动态获取的指标列表（入参与 /fields 完全一致）
  const indicatorTarget = computed((): StatIndicatorTarget | null => fieldTarget.value);
  const indicatorsQuery = useStatIndicatorsQuery(indicatorTarget);

  const selectableFields = computed((): readonly StatField[] =>
    fieldsQuery.data.value ? selectableFieldsOf(fieldsQuery.data.value) : []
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
    const nextPrefs = new Map(store.byLayer.value);
    nextPrefs.set(key, {
      ...prev,
      indicator: nextIndicator,
      methods: sanitizeMethodsForIndicator(prev.methods, nextIndicator ?? 'TBMJ')
    });
    store.byLayer.value = nextPrefs;
  }

  const indicators = computed((): readonly StatIndicator[] => indicatorsQuery.data.value ?? []);

  const landuseLevel = computed(() => currentPrefs.value.landuseLevel);

  const overviewDimension = computed(() => {
    const run = activeRun.value;
    const fields = fieldsQuery.data.value;
    if (!run || !fields) {
      return null;
    }
    return pickDefaultDimension(run.code, fields, 'overview');
  });

  const defaultCustomDimension = computed(() => {
    const run = activeRun.value;
    const fields = fieldsQuery.data.value;
    if (!run || !fields) {
      return null;
    }
    return pickDefaultDimension(run.code, fields, 'custom');
  });

  const dimension = computed((): string | null => {
    const run = activeRun.value;
    const fields = fieldsQuery.data.value;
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

  const methods = computed((): readonly StatMethod[] =>
    sanitizeMethodsForIndicator(currentPrefs.value.methods, indicator.value ?? 'TBMJ')
  );

  const chartType = computed(() => currentPrefs.value.chartType);
  const topN = computed(() => currentPrefs.value.topN);

  // 自定义统计的行政区划可选范围严格绑定上次已执行查询的快照（activeRun.request），不随左侧草稿变动
  const baseScopeKey = computed(() => (activeRun.value ? snapshotScopeKeyOf(activeRun.value.request) : null));
  const customRegionScope = computed((): CustomRegionScope => deriveCustomRegionScope(activeRun.value, catalog.value));
  const rawCustomRegions = computed((): readonly string[] =>
    baseScopeKey.value !== null && currentPrefs.value.customRegionsBase === baseScopeKey.value
      ? currentPrefs.value.customRegions
      : []
  );
  const customRegionResolution = computed(() =>
    resolveCustomRegionXzqdm(customRegionScope.value, rawCustomRegions.value, catalog.value)
  );
  const customRegions = computed((): readonly string[] =>
    customRegionResolution.value.ok ? customRegionResolution.value.selectedCodes : []
  );

  const customResolvedScope = computed((): ResolvedScope => {
    const scope = customRegionScope.value;
    if (scope.kind === 'selectable') {
      const resolved = customRegionResolution.value;
      const xzqdm = resolved.ok ? resolved.xzqdm : scope.baseCode;
      return { kind: 'ready', params: { xzqdm } };
    }
    return resolvedScope.value;
  });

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
    if (!sameMethodList(methods.value, defaultMethods.value)) {
      return true;
    }
    return chartType.value !== DEFAULT_PREFS.chartType || topN.value !== DEFAULT_PREFS.topN;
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
    const scope = customResolvedScope.value;
    const dim = dimension.value;
    const ind = indicator.value;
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

  const overviewQuery = useStatAggregateQuery(overviewParams);
  const customQuery = useStatAggregateQuery(customParams);

  // 同条件再次提交查询时，在 queryKey 同步后再按需刷新当前激活的统计缓存；新参数已在途拉取的不重复触发
  if (revision) {
    watch(
      revision,
      () => {
        if (!statActive.value || activeRun.value === null) {
          return;
        }
        if (layersQuery.isError.value && !layersQuery.isFetching.value) {
          void layersQuery.refetch();
          return;
        }
        if (fieldsQuery.isError.value && !fieldsQuery.isFetching.value) {
          void fieldsQuery.refetch();
          return;
        }
        if (indicatorsQuery.isError.value && !indicatorsQuery.isFetching.value) {
          void indicatorsQuery.refetch();
          return;
        }
        if (displayMode.value === 'chart') {
          if (overviewParams.value !== null && !overviewQuery.isFetching.value) {
            void overviewQuery.refetch();
          }
        } else if (displayMode.value === 'custom') {
          if (customParams.value !== null && !customQuery.isFetching.value) {
            void customQuery.refetch();
          }
        }
      },
      { flush: 'post' }
    );
  }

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
    requireIndicators = false
  ): StatViewState {
    const run = activeRun.value;
    if (!run) {
      return { kind: 'loading' };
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
    if (fieldsQuery.isError.value) {
      return { kind: 'error' };
    }
    if (!fieldsQuery.data.value) {
      return { kind: 'loading' };
    }
    if (selectableFields.value.length === 0) {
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

  const overviewState = computed(() => deriveViewState(overviewQuery, overviewParams.value, resolvedScope.value));
  const customState = computed(() => deriveViewState(customQuery, customParams.value, customResolvedScope.value, true));

  const exportingCsv = ref(false);
  const exports = new LatestController();
  onScopeDispose(() => exports[Symbol.dispose]());

  async function exportCsv(): Promise<boolean> {
    const params = customParams.value;
    if (exportingCsv.value || !params) {
      return false;
    }
    const signal = exports.next();
    exportingCsv.value = true;
    try {
      const primaryMethod = methods.value[0] ?? 'sum';
      const file = await exportStatCsv({ ...params, method: primaryMethod }, signal);
      if (signal.aborted) {
        return false;
      }
      saveFile(file);
      return true;
    } catch {
      return false;
    } finally {
      if (!signal.aborted) {
        exportingCsv.value = false;
      }
    }
  }

  function retry(): void {
    if (layersQuery.isError.value) {
      void layersQuery.refetch();
      return;
    }
    if (fieldsQuery.isError.value) {
      void fieldsQuery.refetch();
      return;
    }
    if (indicatorsQuery.isError.value) {
      void indicatorsQuery.refetch();
      return;
    }
    if (displayMode.value === 'chart') {
      void overviewQuery.refetch();
    } else if (displayMode.value === 'custom') {
      void customQuery.refetch();
    }
  }

  return {
    isLanduse,
    supportsArea,
    selectableFields,
    indicators,
    landuseLevel,
    dimension,
    indicator,
    methods,
    chartType,
    topN,
    customRegionScope,
    customRegions,
    canResetCustom,
    overviewCollapsed: readonly(store.overviewCollapsed),
    overviewState,
    customState,
    exportingCsv: readonly(exportingCsv),
    setLanduseLevel: level => updatePrefs({ landuseLevel: level }),
    setDimension: code => updatePrefs({ dimension: code, topN: '15' }),
    setIndicator: code => {
      if (code === 'TBMJ' && !supportsArea.value) {
        return;
      }
      updatePrefs({
        indicator: code,
        methods: sanitizeMethodsForIndicator(currentPrefs.value.methods, code)
      });
    },
    toggleMethod: method => {
      const current = indicator.value;
      if (!current) {
        return;
      }
      const next = toggleStatMethods(methods.value, method, current);
      if (next !== methods.value) {
        updatePrefs({ methods: next });
      }
    },
    setChartType: type => updatePrefs({ chartType: type }),
    setTopN: next => updatePrefs({ topN: next }),
    setCustomRegions: (codes, target) => {
      const key = target?.key ?? activeRun.value?.key;
      const scope = target?.scope ?? customRegionScope.value;
      if (!key || scope.kind !== 'selectable') {
        return { accepted: true };
      }
      const resolved = resolveCustomRegionXzqdm(scope, codes, catalog.value);
      if (!resolved.ok) {
        return { accepted: false, reason: resolved.reason };
      }
      const prev = store.byLayer.value.get(key) ?? DEFAULT_PREFS;
      const next = new Map(store.byLayer.value);
      next.set(key, {
        ...prev,
        customRegions: resolved.selectedCodes,
        customRegionsBase: target ? `attr:${scope.baseCode}` : baseScopeKey.value
      });
      store.byLayer.value = next;
      return { accepted: true };
    },
    resetCustom: () =>
      updatePrefs({
        dimension: null,
        indicator: null,
        methods: defaultMethods.value,
        chartType: DEFAULT_PREFS.chartType,
        topN: DEFAULT_PREFS.topN,
        customRegions: [],
        customRegionsBase: baseScopeKey.value
      }),
    setOverviewCollapsed: collapsed => {
      store.overviewCollapsed.value = collapsed;
    },
    retry,
    exportCsv
  };
}
