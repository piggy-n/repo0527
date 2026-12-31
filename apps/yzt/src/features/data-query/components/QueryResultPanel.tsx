import { ArrowDown, ArrowUp, Close, FullScreen, Picture, ScaleToOriginal, Warning } from '@element-plus/icons-vue';
import { useMapOverlay } from '@mx/map-vue';
import { MxPanel, MxTitle } from '@mx/ui';
import {
  ElButton,
  ElIcon,
  ElPagination,
  ElRadioButton,
  ElRadioGroup,
  ElTable,
  ElTableColumn,
  ElTooltip,
  vLoading
} from 'element-plus';
import { computed, defineComponent, nextTick, type PropType, ref, shallowRef, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { isFeatureGuid } from '@/shared/map/feature-detail/api';
import { useRegionCatalogQuery } from '@/shared/map/region/queries';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import { TableLoadError } from '@/shared/table/TableLoadError';
import type { ResultRecord } from '../api';
import {
  type ColumnFilter,
  DEFAULT_COLUMN_FILTER,
  filterResultColumns
} from '../column-filter';
import { sentenceHead } from '../conditions';
import type { QueryExport } from '../composables/useQueryExport';
import { type LayerRun, type QueryResults, RESULT_PAGE_SIZE } from '../composables/useQueryResults';
import {
  createStatPreferencesStore,
  type ResultDisplayMode,
  type ResultStatistics,
  type StatPreferencesStore,
  useResultStatistics
} from '../composables/useResultStatistics';
import { useStatLoadingTransition } from '../composables/useStatLoadingTransition';
import {
  formatResultCell,
  formatResultCellDetail,
  type ResultColumn,
  type ResultSortState,
  sortResultRows
} from '../resource-fields';
import type { StatField } from '../stat-api';
import { analyzeRunConditions, formatStatInt } from '../stat-model';
import { ColumnFilterButton } from './ColumnFilterButton';
import { ConditionSentence } from './ConditionSentence';
import { CustomStatView } from './CustomStatView';
import { ExportButton } from './ExportButton';
import { type ObjectTab, ObjectTabs } from './ObjectTabs';
import { OverviewDimensionSelect } from './OverviewDimensionSelect';
import styles from './QueryResultPanel.module.scss';
import { StatChartView, type StatChartViewExposed } from './StatChartView';
import { StatLoadingPanel, TABLE_QUERY_LOADING_COPY } from './StatLoadingPanel';

/** 结果面板的大小：收起只留标题栏，最大化占满所在的列（同旧页面的收起、展开、最大化） */
export type ResultView = 'collapsed' | 'expanded' | 'maximized';

export type { ResultDisplayMode };

// 空值与 -9999 / -999 占位值转为空串，交给全局表格空值样式统一显示 "-"
const cellFormatter = ({ prop }: ResultColumn) => (row: ResultRecord) => formatResultCell(row[prop]);

// 数值列单元格渲染：仅整理改写过的数值悬停展示完整原值，未改动值不弹多余提示
const renderNumericCell =
  (prop: string) =>
  ({ row }: { row: ResultRecord }) => {
    const cell = formatResultCellDetail(row[prop], true);
    if (cell.text === '') {
      return '';
    }
    if (cell.rawTooltip !== undefined) {
      return (
        <ElTooltip {...MAP_TOOLTIP_PROPS} content={`原始值：${cell.rawTooltip}`} placement="top">
          <span class={styles.formattedNum} data-raw-value={cell.rawTooltip}>
            {cell.text}
          </span>
        </ElTooltip>
      );
    }
    return cell.text;
  };

function toResultTab(item: LayerRun): ObjectTab {
  return {
    key: item.key,
    label: item.label,
    color: item.color,
    filtered: item.summary.clauses.length > 0
  };
}

interface OverviewDimSnapshot {
  readonly fields: readonly StatField[];
  readonly current: string | null;
  readonly busy: boolean;
}

const EMPTY_OVERVIEW_DIM: OverviewDimSnapshot = { fields: [], current: null, busy: false };

// 仅在切换到统计图表或自定义统计时挂载，避免属性表格视图或未安装 VueQuery 的独立测试触发统计查询
const QueryStatHost = defineComponent({
  name: 'QueryStatHost',
  props: {
    mode: { type: String as PropType<Exclude<ResultDisplayMode, 'table'>>, required: true },
    run: { type: Object as PropType<LayerRun | null>, default: null },
    revision: { type: Number, required: true },
    store: { type: Object as PropType<StatPreferencesStore>, required: true },
    maximized: { type: Boolean, default: false },
    injectedStats: { type: Object as PropType<ResultStatistics>, default: undefined }
  },
  emits: {
    switchTable: () => true,
    customCompact: (compact: boolean) => typeof compact === 'boolean',
    overviewExportReady: (ready: boolean) => typeof ready === 'boolean',
    overviewDimState: (snapshot: OverviewDimSnapshot) => typeof snapshot === 'object'
  },
  setup(props, { emit, expose }) {
    const chartViewRef = ref<StatChartViewExposed>();
    const regionCatalogQuery = props.injectedStats ? null : useRegionCatalogQuery();
    const owned = props.injectedStats
      ? null
      : useResultStatistics({
          activeRun: computed(() => props.run),
          displayMode: computed(() => props.mode),
          store: props.store,
          revision: computed(() => props.revision),
          regionCatalog: computed(() => regionCatalogQuery?.catalog.value ?? LOCAL_REGION_CATALOG)
        });
    const stats = computed(() => props.injectedStats ?? owned);
    const customCompact = computed(() => {
      if (props.mode !== 'custom') {
        return false;
      }
      const current = stats.value;
      if (!current) {
        return false;
      }
      const state = current.customState.value;
      if (state.kind === 'idle') {
        return !current.customFetching.value;
      }
      const hasToolbar =
        current.selectableFields.value.length > 0 && current.indicators.value.length > 0;
      return state.kind === 'loading' && !hasToolbar && current.customRunId.value === 0;
    });
    const overviewDimSnapshot = computed((): OverviewDimSnapshot => {
      const current = stats.value;
      if (props.mode !== 'chart' || !current) {
        return EMPTY_OVERVIEW_DIM;
      }
      return {
        fields: current.overviewFields.value,
        current: current.overviewDimension.value,
        busy: current.overviewFetching.value
      };
    });
    watch(
      customCompact,
      compact => {
        emit('customCompact', compact);
      },
      { immediate: true, flush: 'sync' }
    );
    watch(
      overviewDimSnapshot,
      snapshot => {
        emit('overviewDimState', snapshot);
      },
      { immediate: true, flush: 'sync' }
    );
    watch(
      () => props.mode,
      mode => {
        if (mode !== 'chart') {
          emit('overviewExportReady', false);
        }
      },
      { immediate: true, flush: 'sync' }
    );
    expose({
      downloadOverviewPng: () => chartViewRef.value?.downloadPng(),
      setOverviewDimension: (code: string) => stats.value?.setOverviewDimension(code)
    });
    return () => {
      const current = stats.value;
      if (!current) {
        return null;
      }
      const targetLabel = props.run?.label ?? '查询结果';
      const scopeLabel = props.run?.summary.scope.text ?? '';
      if (props.mode === 'chart') {
        return (
          <StatChartView
            key="chart"
            ref={chartViewRef}
            stats={current}
            maximized={props.maximized}
            targetKey={props.run?.key ?? null}
            targetLabel={targetLabel}
            scopeLabel={scopeLabel}
            onSwitchTable={() => emit('switchTable')}
            onExportReady={(ready: boolean) => emit('overviewExportReady', ready)}
          />
        );
      }
      return (
        <CustomStatView
          key="custom"
          stats={current}
          targetLabel={targetLabel}
          scopeLabel={scopeLabel}
          targetKey={props.run?.key ?? null}
          onSwitchTable={() => emit('switchTable')}
        />
      );
    };
  }
});

/**
 * 查询结果（地图底部、查询面板右边）：支持「统计图表」「自定义统计」「属性表格」三视图切换；
 * 标题栏下方为下划线对象页签与生效查询条件；表格按资源登记的列显示，每页 100 条；导出当前对象，右上角可收起/最大化/关闭
 */
export const QueryResultPanel = defineComponent({
  name: 'QueryResultPanel',
  directives: { loading: vLoading },
  props: {
    result: { type: Object as PropType<QueryResults>, required: true },
    exporter: { type: Object as PropType<QueryExport>, required: true },
    view: { type: String as PropType<ResultView>, required: true },
    /** 条件查询改了对象、范围或条件，还没再查 */
    stale: { type: Boolean, default: false },
    /** 摘要里的字段名是否能点回条件表单（智能问数和已移出列表的对象不可点） */
    focusable: { type: Boolean, default: true },
    /** 当前已定位要素的 guid（在属性表格中高亮该行并自动滚入视口） */
    locatedGuid: { type: String as PropType<string | null>, default: null },
    /** 测试时注入统计状态拥有者 */
    stats: { type: Object as PropType<ResultStatistics>, default: undefined }
  },
  emits: {
    'update:view': (view: ResultView) => typeof view === 'string',
    /** 换了页签 */
    select: (key: string) => typeof key === 'string',
    /** 点击结果页签上的 × 快捷移除该对象 */
    remove: (key: string) => typeof key === 'string',
    /** 点了摘要里的条件 */
    focus: (key: string, field: string) => typeof key === 'string' && typeof field === 'string',
    /** 点击结果行操作列的定位 */
    locate: (row: ResultRecord) => typeof row === 'object',
    /** 表格当前实际展示顺序（含列头排序后顺序，供详情连续翻页对齐） */
    orderedRows: (rows: readonly ResultRecord[]) => Array.isArray(rows),
    /** 条件过时时点击顶栏警示图标立即重新查询 */
    refresh: () => true,
    /** 属性表格进度加载期间点击取消，交由外层同步中止查询并回退表单状态 */
    cancel: () => true,
    close: () => true
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    const tableWrap = ref<HTMLElement>();
    const tableRef = ref<{ clearSort?: () => void }>();
    const collapseTip = ref<{ readonly onClose?: () => void; readonly hide?: () => void }>();
    const maximizeTip = ref<{ readonly onClose?: () => void; readonly hide?: () => void }>();
    // 面板展开、收起或全屏切换会瞬间改变顶栏位置：取消待触发的延迟显示并同步收起提示，避免按钮位移留下残影
    const dismissHeaderTips = () => {
      collapseTip.value?.onClose?.();
      collapseTip.value?.hide?.();
      maximizeTip.value?.onClose?.();
      maximizeTip.value?.hide?.();
    };
    watch(() => props.view, dismissHeaderTips);
    useMapOverlay(element, 'bottom');
    const displayMode = ref<ResultDisplayMode>('table');
    const customCompact = ref(false);
    const overviewExportReady = ref(false);
    const overviewDim = shallowRef<OverviewDimSnapshot>(EMPTY_OVERVIEW_DIM);
    const statHostRef = ref<{
      readonly downloadOverviewPng: () => Promise<void> | undefined;
      readonly setOverviewDimension: (code: string) => void;
    }>();
    const activeConditionSummary = computed(() => {
      const run = props.result.active.value;
      return run ? analyzeRunConditions(run.request.conditions, run.summary.clauses) : null;
    });
    const overviewAvailability = computed(
      () =>
        activeConditionSummary.value?.availability ?? {
          enabled: false as const,
          kind: 'no-conditions' as const,
          reason: '请先添加至少一项属性条件后查看统计图表'
        }
    );
    watch(displayMode, next => {
      if (next !== 'chart') {
        overviewExportReady.value = false;
        overviewDim.value = EMPTY_OVERVIEW_DIM;
      }
    });
    // 切换至无属性条件或仅含非分类条件的对象页签，或重查后不再满足可分组条件时自动回退至属性表格
    watch(
      () => [props.result.active.value?.key, overviewAvailability.value.enabled] as const,
      ([, enabled]) => {
        if (displayMode.value === 'chart' && !enabled) {
          displayMode.value = 'table';
        }
      },
      { flush: 'sync' }
    );
    const statStore = createStatPreferencesStore();
    const sortState = shallowRef<ResultSortState | null>(null);
    const showMask = useDelayedFlag(() => props.result.refreshing.value && !props.result.submitting.value);
    const tableLoadingState = computed(() => {
      if (props.result.isError.value) {
        return { kind: 'error' as const };
      }
      if (props.result.initialLoading.value || props.result.submitting.value) {
        return { kind: 'loading' as const };
      }
      return props.result.page.value !== undefined ? { kind: 'ready' as const } : { kind: 'idle' as const };
    });
    const tableLoading = useStatLoadingTransition({
      state: tableLoadingState,
      fetching: computed(() => props.result.initialLoading.value || props.result.submitting.value),
      enabled: computed(() => displayMode.value === 'table' && props.view !== 'collapsed' && props.result.active.value !== null),
      triggerId: computed(() => props.result.revision.value),
      targetKey: computed(() => props.result.active.value?.key ?? null)
    });
    // 左侧面板或快捷键取消查询时同步中止过渡动画，避免回滚旧结果误播完成打勾动画
    watch(
      () => props.result.cancelRevision.value,
      () => {
        tableLoading.cancel();
      },
      { flush: 'sync' }
    );
    // 整个加载周期内锁定取消按钮占位，避免完成态 submitting 变 false 时卸载按钮导致卡片上下跳动
    const tableCanCancel = ref(props.result.submitting.value);
    watch(
      [() => tableLoading.phase.value, () => props.result.submitting.value] as const,
      ([phase, submitting]) => {
        if (phase === null) {
          tableCanCancel.value = false;
          return;
        }
        if (submitting) {
          tableCanCancel.value = true;
        }
      },
      { immediate: true }
    );
    const handleTableCancel = () => {
      tableLoading.cancel();
      emit('cancel');
    };
    // 按结果对象独立保存列显示过滤与统计视图偏好，对象被移出或清空结果时同步清理
    const columnFilters = shallowRef<ReadonlyMap<string, ColumnFilter>>(new Map());
    watch(
      () => props.result.runs.value,
      runs => {
        const alive = new Set(runs.map(item => item.key));
        const nextFilters = new Map([...columnFilters.value].filter(([key]) => alive.has(key)));
        if (nextFilters.size !== columnFilters.value.size) {
          columnFilters.value = nextFilters;
        }
        const nextStatPrefs = new Map([...statStore.byLayer.value].filter(([key]) => alive.has(key)));
        if (nextStatPrefs.size !== statStore.byLayer.value.size) {
          statStore.byLayer.value = nextStatPrefs;
        }
        if (runs.length === 0) {
          displayMode.value = 'table';
          statStore.overviewCollapsed.value = false;
        }
      }
    );
    const currentFilter = computed((): ColumnFilter => {
      const key = props.result.active.value?.key;
      return key ? (columnFilters.value.get(key) ?? DEFAULT_COLUMN_FILTER) : DEFAULT_COLUMN_FILTER;
    });
    const visibleColumns = computed(() => filterResultColumns(props.result.columns.value, currentFilter.value));
    const sortedRows = computed(() => sortResultRows(props.result.page.value?.list ?? [], sortState.value));
    // 切换对象、翻页或新提交查询时清掉列头排序，防止跨对象残留无效排序列
    watch(
      () => [props.result.active.value?.key, props.result.pageNum.value, props.result.revision.value] as const,
      () => {
        if (sortState.value !== null) {
          sortState.value = null;
          tableRef.value?.clearSort?.();
        }
      }
    );
    // 通过列设置隐藏当前排序列时同步清除排序，避免无箭头却仍按隐藏列排序
    watch(visibleColumns, cols => {
      const current = sortState.value;
      if (current !== null && !cols.some(col => col.prop.toLowerCase() === current.prop.toLowerCase())) {
        sortState.value = null;
        tableRef.value?.clearSort?.();
      }
    });
    watch(
      sortedRows,
      rows => {
        emit('orderedRows', rows);
      },
      { immediate: true, flush: 'sync' }
    );
    const handleSortChange = ({ prop, order }: { readonly prop?: string | null; readonly order?: string | null }) => {
      if (prop && (order === 'ascending' || order === 'descending')) {
        sortState.value = { prop, order };
      } else {
        sortState.value = null;
      }
    };
    const updateColumnFilter = (nextFilter: ColumnFilter) => {
      const key = props.result.active.value?.key;
      if (!key) {
        return;
      }
      const next = new Map(columnFilters.value);
      next.set(key, nextFilter);
      columnFilters.value = next;
    };

    // 连续核查切换定位要素时，将当前高亮行滚入属性表格可视区
    watch(
      () => [props.locatedGuid, displayMode.value, props.view] as const,
      async ([guid, mode, view]) => {
        if (!guid || mode !== 'table' || view === 'collapsed') {
          return;
        }
        await nextTick();
        const highlighted = tableWrap.value?.querySelector<HTMLElement>(`tr.${CSS.escape(styles.locatedRow ?? '')}`);
        highlighted?.scrollIntoView({ block: 'nearest' });
      }
    );

    const switchDisplayMode = (next: ResultDisplayMode) => {
      if (next === 'chart' && !overviewAvailability.value.enabled) {
        return;
      }
      if (next !== 'custom') {
        customCompact.value = false;
      }
      displayMode.value = next;
      if (props.view === 'collapsed') {
        emit('update:view', 'expanded');
      }
    };

    const renderEmpty = () => {
      if (props.result.initialLoading.value) {
        return '';
      }
      if (props.result.isError.value) {
        return <TableLoadError onRetry={() => void props.result.refresh()} />;
      }
      if (props.result.columns.value.length > 0 && visibleColumns.value.length === 0) {
        return '已隐藏全部列，请在列设置中重新勾选';
      }
      return '没有符合条件的数据';
    };

    const renderActionCell = ({ row }: { row: ResultRecord }) => {
      if (isFeatureGuid(row.guid)) {
        return (
          <ElButton link type="primary" onClick={() => emit('locate', row)}>
            定位
          </ElButton>
        );
      }
      return (
        <ElTooltip {...MAP_TOOLTIP_PROPS} content="该结果缺少要素标识，暂不支持定位" placement="left">
          <span class={styles.disabledAction}>
            <ElButton link type="primary" disabled>
              定位
            </ElButton>
          </span>
        </ElTooltip>
      );
    };

    // 随 locatedGuid 变化返回新函数引用，促使 ElTable 立即重算高亮行类名且平时不引发多余重绘
    const rowClassName = computed(() => {
      const target = props.locatedGuid;
      const highlight = styles.locatedRow ?? '';
      return ({ row }: { row: ResultRecord }) => (target !== null && row.guid === target ? highlight : '');
    });

    const renderTable = () => {
      const columns = visibleColumns.value;
      const rows = columns.length === 0 && props.result.columns.value.length > 0 ? [] : [...sortedRows.value];
      return (
        <div ref={tableWrap} class={[styles.table, tableLoading.revealAnimated.value && styles.tableReveal]}>
          <ElTable
            ref={tableRef}
            data={rows}
            height="100%"
            defaultSort={sortState.value ? { ...sortState.value } : undefined}
            rowClassName={rowClassName.value}
            v-loading={showMask.value}
            onSort-change={handleSortChange}
          >
            {{
              default: () => [
                ...columns.map(column =>
                  column.numeric ? (
                    <ElTableColumn
                      key={column.prop}
                      prop={column.prop}
                      label={column.label}
                      minWidth={140}
                      align="right"
                      className={styles.numericCell}
                      sortable="custom"
                    >
                      {{ default: renderNumericCell(column.prop) }}
                    </ElTableColumn>
                  ) : (
                    <ElTableColumn
                      key={column.prop}
                      prop={column.prop}
                      label={column.label}
                      minWidth={140}
                      sortable="custom"
                      showOverflowTooltip
                      formatter={cellFormatter(column)}
                    />
                  )
                ),
                columns.length > 0 && (
                  <ElTableColumn key="__actions" label="操作" width="80" align="center" fixed="right">
                    {{ default: renderActionCell }}
                  </ElTableColumn>
                )
              ],
              empty: renderEmpty
            }}
          </ElTable>
        </div>
      );
    };

    // 紧凑分页栏：上下留白 8px、垂直居中，为上方属性表格留出更多展示高度；总条数使用千分位
    const renderPagination = () => (
      <div class={styles.pagination}>
        <ElPagination
          size="small"
          layout="slot, prev, pager, next, jumper"
          total={props.result.total.value}
          pageSize={RESULT_PAGE_SIZE}
          currentPage={props.result.pageNum.value}
          onUpdate:current-page={(page: number) => props.result.setPage(page)}
        >
          <span class="el-pagination__total">共 {formatStatInt(props.result.total.value)} 条</span>
        </ElPagination>
      </div>
    );

    // 查询时的范围和条件写成一句（之后改了表单也不变）；对象在页签里，这里从范围写起
    const renderSummary = (run: LayerRun) => {
      const { scope, clauses, match } = run.summary;
      return (
        <div class={styles.summary} data-query-summary>
          <ConditionSentence
            head={sentenceHead(scope.text, clauses, match)}
            clauses={clauses}
            inline
            size="base"
            focusable={props.focusable && run.source === 'query'}
            onFocus={(field: string) => emit('focus', run.key, field)}
          />
        </div>
      );
    };

    return () => {
      const { view } = props;
      const mode = displayMode.value;
      const collapsed = view === 'collapsed';
      const loading = props.result.initialLoading.value;
      const run = props.result.active.value;
      const runs = props.result.runs.value;
      const sizeClass =
        view === 'expanded' && mode === 'custom'
          ? customCompact.value
            ? styles.expandedCustomCompact
            : styles.expandedCustom
          : styles[view];

      return (
        <div ref={element} class={[styles.root, sizeClass]} data-query-result data-display-mode={mode}>
          <MxPanel floating flush headerTone="muted" class={styles.panel}>
            {{
              header: () => (
                <div class={styles.header}>
                  <MxTitle level="panel">查询结果</MxTitle>
                  {/* 条数在前、过时图标在后：图标出现、消失时标题和条数都不动（用户 2026-12-09） */}
                  <span class={styles.meta}>
                    {!loading && !props.result.isError.value && (
                      <span key="count" data-query-count>
                        {formatStatInt(props.result.total.value)} 条
                      </span>
                    )}
                    {props.stale && (
                      <ElTooltip
                        key="stale"
                        {...MAP_TOOLTIP_PROPS}
                        content="条件已改动，点击立即重新查询"
                        placement="top"
                      >
                        <button
                          type="button"
                          class={styles.stale}
                          aria-label="条件已改动，点击重新查询"
                          data-query-stale
                          onClick={() => emit('refresh')}
                        >
                          <ElIcon>
                            <Warning />
                          </ElIcon>
                        </button>
                      </ElTooltip>
                    )}
                  </span>
                  <div class={styles.viewGroup}>
                    <ElRadioGroup
                      class={styles.views}
                      size="small"
                      modelValue={mode === 'custom' ? '' : mode}
                      aria-label="查询结果视图"
                      onUpdate:modelValue={(value: string | number | boolean | undefined) => {
                        if (value === 'chart' || value === 'table') {
                          switchDisplayMode(value);
                        }
                      }}
                    >
                      <ElRadioButton value="table">属性表格</ElRadioButton>
                      <ElTooltip
                        {...MAP_TOOLTIP_PROPS}
                        content={overviewAvailability.value.enabled ? '' : overviewAvailability.value.reason}
                        disabled={overviewAvailability.value.enabled}
                        placement="top"
                      >
                        <ElRadioButton value="chart" disabled={!overviewAvailability.value.enabled}>
                          统计图表
                        </ElRadioButton>
                      </ElTooltip>
                    </ElRadioGroup>
                    <span class={styles.viewDivider} aria-hidden="true" />
                    <button
                      type="button"
                      class={[styles.customToggle, mode === 'custom' && styles.customToggleActive]}
                      aria-pressed={mode === 'custom'}
                      data-view-mode="custom"
                      onClick={() => switchDisplayMode('custom')}
                    >
                      自定义统计
                    </button>
                  </div>
                </div>
              ),
              // 标题栏下面：左侧下划线对象页签 | 细竖线 | 查询条件语境 [| 统计图表态最右侧紧凑维度下拉]
              subheader:
                collapsed || !run
                  ? undefined
                  : () => (
                      <div class={styles.bar}>
                        <ObjectTabs
                          class={styles.tabs}
                          label="查询结果的对象"
                          removable
                          tabs={runs.map(toResultTab)}
                          current={run.key}
                          onSelect={(key: string) => emit('select', key)}
                          onRemove={(key: string) => emit('remove', key)}
                        />
                        <span class={styles.barDivider} aria-hidden="true" />
                        <div class={styles.conditionGroup}>
                          <span class={styles.summaryLabel}>查询条件</span>
                          {renderSummary(run)}
                        </div>
                        {mode === 'chart' && overviewDim.value.fields.length > 0 && (
                          <OverviewDimensionSelect
                            fields={overviewDim.value.fields}
                            current={overviewDim.value.current}
                            valueSummaryByCode={activeConditionSummary.value?.valueSummaryByCode ?? new Map()}
                            nonGroupable={activeConditionSummary.value?.nonGroupable ?? []}
                            maximized={view === 'maximized'}
                            disabled={overviewDim.value.busy}
                            onSelect={(code: string) => statHostRef.value?.setOverviewDimension(code)}
                          />
                        )}
                      </div>
                    ),
              // 右上角图标按钮：竖线与左侧视图切换区隔开，按视图展示列设置/导出或统计图表下载 PNG，统一为纯图标风格
              actions: () => (
                <div class={styles.tools} onMousedown={dismissHeaderTips}>
                  <span class={styles.toolsDivider} aria-hidden="true" />
                  {!collapsed && mode === 'table' && (
                    <ColumnFilterButton
                      key="columns"
                      columns={props.result.columns.value}
                      filter={currentFilter.value}
                      onUpdate={updateColumnFilter}
                    />
                  )}
                  {mode === 'table' && (
                    <ExportButton
                      key="export"
                      exporter={props.exporter}
                      target={run?.label}
                      targetColor={run?.color}
                      stale={props.stale}
                    />
                  )}
                  {!collapsed && mode === 'chart' && (
                    <ElTooltip key="overview-png" {...MAP_TOOLTIP_PROPS} content="下载 PNG" placement="top">
                      <span class={styles.disabledAction}>
                        <ElButton
                          link
                          icon={Picture}
                          aria-label="下载 PNG"
                          disabled={!overviewExportReady.value}
                          data-stat-overview-export-png
                          onClick={() => void statHostRef.value?.downloadOverviewPng()}
                        />
                      </span>
                    </ElTooltip>
                  )}
                  <ElTooltip
                    key="collapse"
                    ref={collapseTip}
                    {...MAP_TOOLTIP_PROPS}
                    content={collapsed ? '展开' : '收起'}
                    placement="top"
                  >
                    <ElButton
                      link
                      icon={collapsed ? ArrowUp : ArrowDown}
                      aria-label={collapsed ? '展开查询结果' : '收起查询结果'}
                      aria-expanded={!collapsed}
                      onClick={(event: MouseEvent) => {
                        dismissHeaderTips();
                        if (event.currentTarget instanceof HTMLElement) {
                          event.currentTarget.blur();
                        }
                        emit('update:view', collapsed ? 'expanded' : 'collapsed');
                      }}
                    />
                  </ElTooltip>
                  {!collapsed && (
                    <ElTooltip
                      key="maximize"
                      ref={maximizeTip}
                      {...MAP_TOOLTIP_PROPS}
                      content={view === 'maximized' ? '还原' : '全屏'}
                      placement="top"
                    >
                      <ElButton
                        link
                        icon={view === 'maximized' ? ScaleToOriginal : FullScreen}
                        aria-label={view === 'maximized' ? '还原查询结果' : '最大化查询结果'}
                        onClick={(event: MouseEvent) => {
                          dismissHeaderTips();
                          if (event.currentTarget instanceof HTMLElement) {
                            event.currentTarget.blur();
                          }
                          emit('update:view', view === 'maximized' ? 'expanded' : 'maximized');
                        }}
                      />
                    </ElTooltip>
                  )}
                  <ElTooltip key="close" {...MAP_TOOLTIP_PROPS} content="关闭" placement="top">
                    <ElButton link icon={Close} aria-label="关闭查询结果" onClick={() => emit('close')} />
                  </ElTooltip>
                </div>
              ),
              default: () => {
                if (collapsed) {
                  return null;
                }
                if (mode === 'table') {
                  const phase = tableLoading.phase.value;
                  if (phase !== null) {
                    return (
                      <StatLoadingPanel
                        phase={phase}
                        exiting={tableLoading.exiting.value}
                        elapsedMs={tableLoading.elapsedMs.value}
                        copy={TABLE_QUERY_LOADING_COPY}
                        compact={view !== 'maximized'}
                        cancelable={tableCanCancel.value}
                        onCancel={handleTableCancel}
                      />
                    );
                  }
                  return renderTable();
                }
                return (
                  <QueryStatHost
                    key="stat"
                    ref={statHostRef}
                    mode={mode}
                    run={run}
                    revision={props.result.revision.value}
                    store={statStore}
                    maximized={view === 'maximized'}
                    injectedStats={props.stats}
                    onCustomCompact={(compact: boolean) => (customCompact.value = compact)}
                    onOverviewExportReady={(ready: boolean) => (overviewExportReady.value = ready)}
                    onOverviewDimState={(snapshot: OverviewDimSnapshot) => (overviewDim.value = snapshot)}
                    onSwitchTable={() => (displayMode.value = 'table')}
                  />
                );
              },
              footer: collapsed || mode !== 'table' || tableLoading.phase.value !== null ? undefined : renderPagination
            }}
          </MxPanel>
        </div>
      );
    };
  }
});
