import { Download, InfoFilled, Picture, WarningFilled } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { useResizeObserver } from '@vueuse/core';
import type { ECharts } from 'echarts/core';
import { ElButton, ElIcon, ElInput, ElMessage, ElOption, ElSelect, ElTooltip } from 'element-plus';
import { computed, defineComponent, nextTick, onBeforeUnmount, type PropType, ref, shallowRef, watch } from 'vue';
import { saveFile } from '@/shared/file-transfer';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { ResultStatistics, StatTopN } from '../composables/useResultStatistics';
import { useStatLoadingTransition } from '../composables/useStatLoadingTransition';
import type { StatIndicatorCode, StatMethod } from '../stat-api';
import { composeChartPngBlob } from '../stat-chart-export';
import {
  buildCustomChartOption,
  buildMultiRegionComboChartOption,
  type ColoredStatSeries,
  computeVisibleSlots,
  CUSTOM_DUAL_AXIS_RESERVED_X,
  CUSTOM_SINGLE_AXIS_RESERVED_X,
  type CustomChartType,
  customSlotWidthOf,
  multiRegionSlotWidthOf,
  readChartZoomStart,
  resolveChartXAxisLabelLayout,
  type XAxisLabelLayout
} from '../stat-chart-options';
import { createStatChart } from '../stat-chart-runtime';
import {
  buildMultiRegionOverview,
  buildStructuredOverview,
  defaultSelectedSeriesCodes,
  formatCustomChartTitle,
  formatIndicatorOptionLabel,
  formatStatInt,
  isMultiRegionResult,
  METHOD_LABELS,
  METHOD_ORDER,
  MULTI_REGION_LINE_PALETTE,
  normalizeStatItems,
  normalizeStatSeries
} from '../stat-model';
import styles from './CustomStatView.module.scss';
import { RegionLevelSelect } from './RegionLevelSelect';
import { StatCategoryFilterButton } from './StatCategoryFilterButton';
import { CUSTOM_STAT_LOADING_COPY, StatLoadingPanel } from './StatLoadingPanel';

function renderFallback(
  tone: 'info' | 'neutral' | 'danger',
  title: string,
  action?: { readonly label: string; readonly onClick: () => void }
) {
  return (
    <div class={styles.stateBox} data-stat-state={tone}>
      <div class={[styles.stateIcon, styles[`icon_${tone}`]]}>
        <ElIcon>{tone === 'danger' ? <WarningFilled /> : <InfoFilled />}</ElIcon>
      </div>
      <p class={styles.stateTitle}>{title}</p>
      {action && (
        <ElButton type="primary" size="small" onClick={action.onClick}>
          {action.label}
        </ElButton>
      )}
    </div>
  );
}

/**
 * 查询结果「自定义统计」视图：顶部「统计配置」（行政区划同级多选 | 统计维度 | 统计指标 | 计算方法 | 开始统计 | 重置）、
 * 4 阶段常驻 DOM 统一 Loading 过渡面板、4 列两层高对比「统计概况」以及单区划柱/折图或多区划柱折组合对比图
 */
export const CustomStatView = defineComponent({
  name: 'CustomStatView',
  props: {
    stats: { type: Object as PropType<ResultStatistics>, required: true },
    /** 当前查询对象的显示名称（标题与导出图片命名用） */
    targetLabel: { type: String, default: '查询结果' },
    /** 主查询快照的统计范围名称（如江苏省、框选区域，供单区划与空间查询标题展示） */
    scopeLabel: { type: String, default: '' },
    /** 当前查询对象标识（用于切页签时清理上一对象的过渡计时器） */
    targetKey: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    switchTable: () => true
  },
  setup(props, { emit }) {
    const chartEl = ref<HTMLElement>();
    const chartInstance = shallowRef<ECharts | null>(null);
    let lastVisibleSlots = -1;
    let lastLabelLayout: XAxisLabelLayout | null = null;
    let labelSyncFrame = 0;

    const showToolbar = computed(
      () => props.stats.selectableFields.value.length > 0 && props.stats.indicators.value.length > 0
    );

    const loading = useStatLoadingTransition({
      state: computed(() => props.stats.customState.value),
      fetching: computed(() => props.stats.customFetching.value),
      enabled: showToolbar,
      triggerId: computed(() => props.stats.customRunId.value),
      targetKey: computed(() => props.targetKey)
    });

    const isComputing = computed(() => loading.phase.value !== null || props.stats.customFetching.value);
    const canStart = computed(
      () => props.stats.dimension.value !== null && props.stats.indicator.value !== null
    );

    const isMultiRegion = computed(() => {
      const state = props.stats.customState.value;
      return state.kind === 'ready' && isMultiRegionResult(state.data);
    });

    const isLanduseCode = computed(() => {
      const state = props.stats.customState.value;
      return state.kind === 'ready' && props.stats.isLanduse.value && state.data.dimension.toUpperCase() === 'DLBM';
    });

    const normalizedSeries = computed(() => {
      const state = props.stats.customState.value;
      if (state.kind !== 'ready' || !isMultiRegion.value) {
        return [];
      }
      return normalizeStatSeries(state.data.series ?? [], isLanduseCode.value);
    });

    const seriesColorMap = computed(() => {
      const map = new Map<string, string>();
      normalizedSeries.value.forEach((item, index) => {
        map.set(item.code, MULTI_REGION_LINE_PALETTE[index % MULTI_REGION_LINE_PALETTE.length] ?? '#1D39C4');
      });
      return map;
    });

    const colorOfSeries = (code: string): string => seriesColorMap.value.get(code) ?? '#1D39C4';

    const selectedSeriesCodes = computed((): readonly string[] => {
      const all = normalizedSeries.value;
      if (all.length === 0) {
        return [];
      }
      const saved = props.stats.selectedSeries.value;
      if (saved === null) {
        return defaultSelectedSeriesCodes(all);
      }
      // 空数组表示用户主动清空折线；非空数组在新地区集合下无交集时回落默认前 5 条，避免画布无端变空
      if (saved.length === 0) {
        return [];
      }
      const valid = new Set(all.map(item => item.code));
      const matched = saved.filter(code => valid.has(code));
      return matched.length > 0 ? matched : defaultSelectedSeriesCodes(all);
    });

    const selectedColoredSeries = computed((): readonly ColoredStatSeries[] => {
      const chosen = new Set(selectedSeriesCodes.value);
      return normalizedSeries.value
        .filter(item => chosen.has(item.code))
        .map(item => ({ item, color: colorOfSeries(item.code) }));
    });

    const enrichedItems = computed(() => {
      const state = props.stats.customState.value;
      if (state.kind !== 'ready') {
        return [];
      }
      return normalizeStatItems(state.data.items, isLanduseCode.value);
    });

    const displayedItems = computed(() => {
      const all = enrichedItems.value;
      const primary = props.stats.appliedMethods.value[0] ?? 'sum';
      // 后端聚合默认按 sum 降序返回；主计算方法为均值时先按 avg 降序排列再按 TopN 截断
      const ordered = primary === 'avg' ? [...all].toSorted((a, b) => b.avg - a.avg || b.sum - a.sum) : all;
      const topN = props.stats.topN.value;
      if (ordered.length <= 15 || topN === 'all') {
        return ordered;
      }
      return ordered.slice(0, Number(topN));
    });

    const structuredOverview = computed(() => {
      const state = props.stats.customState.value;
      if (state.kind !== 'ready') {
        return null;
      }
      if (isMultiRegion.value) {
        return buildMultiRegionOverview(state.data, props.stats.appliedMethods.value[0] ?? 'sum', isLanduseCode.value);
      }
      return buildStructuredOverview(state.data, props.stats.appliedMethods.value, isLanduseCode.value);
    });

    function cancelLabelSync(): void {
      if (labelSyncFrame !== 0) {
        cancelAnimationFrame(labelSyncFrame);
        labelSyncFrame = 0;
      }
    }

    function reservedHorizontalOf(): number {
      if (isMultiRegion.value) {
        const primary = props.stats.appliedMethods.value[0] ?? 'sum';
        return primary !== 'avg' ? CUSTOM_DUAL_AXIS_RESERVED_X : CUSTOM_SINGLE_AXIS_RESERVED_X;
      }
      return props.stats.appliedMethods.value.length > 1
        ? CUSTOM_DUAL_AXIS_RESERVED_X
        : CUSTOM_SINGLE_AXIS_RESERVED_X;
    }

    function xAxisCountOf(): number {
      const state = props.stats.customState.value;
      if (state.kind !== 'ready') {
        return 0;
      }
      if (isMultiRegion.value) {
        return state.data.xaxis?.length ?? 0;
      }
      return displayedItems.value.length;
    }

    function syncXAxisLabels(): void {
      const chart = chartInstance.value;
      const host = chartEl.value;
      const total = xAxisCountOf();
      if (!chart || !host || host.clientWidth <= 0 || total === 0) {
        return;
      }
      const fallbackPlot = Math.max(120, host.clientWidth - reservedHorizontalOf());
      const next = resolveChartXAxisLabelLayout(chart, total, fallbackPlot);
      if (
        lastLabelLayout &&
        lastLabelLayout.interval === next.interval &&
        Math.abs(lastLabelLayout.width - next.width) < 2
      ) {
        return;
      }
      lastLabelLayout = next;
      chart.setOption({ xAxis: { axisLabel: next } });
    }

    function scheduleLabelSync(): void {
      if (labelSyncFrame !== 0) {
        return;
      }
      labelSyncFrame = requestAnimationFrame(() => {
        labelSyncFrame = 0;
        syncXAxisLabels();
      });
    }

    function disposeChart(): void {
      cancelLabelSync();
      chartInstance.value?.dispose();
      chartInstance.value = null;
      lastVisibleSlots = -1;
      lastLabelLayout = null;
    }

    function renderChart(preserveZoom = false): void {
      const state = props.stats.customState.value;
      const host = chartEl.value;
      const axisCount = xAxisCountOf();
      if (loading.phase.value !== null || state.kind !== 'ready' || !host || axisCount === 0) {
        disposeChart();
        return;
      }
      const existing = chartInstance.value && chartInstance.value.getDom() === host ? chartInstance.value : null;
      const startValue = preserveZoom ? readChartZoomStart(existing, axisCount) : 0;
      if (!existing) {
        cancelLabelSync();
        chartInstance.value?.dispose();
        const chart = createStatChart(host);
        chart.on('datazoom', scheduleLabelSync);
        chartInstance.value = chart;
      }
      const reserved = reservedHorizontalOf();
      const plotWidth = host.clientWidth > 0 ? Math.max(120, host.clientWidth - reserved) : undefined;
      let option;
      if (isMultiRegion.value) {
        const axes = state.data.xaxis ?? [];
        const slotWidth = multiRegionSlotWidthOf(axes);
        const visibleSlots = computeVisibleSlots(host.clientWidth, slotWidth, 8, reserved);
        lastVisibleSlots = visibleSlots;
        option = buildMultiRegionComboChartOption(
          state.data,
          selectedColoredSeries.value,
          props.stats.appliedMethods.value[0] ?? 'sum',
          visibleSlots,
          slotWidth,
          startValue,
          plotWidth
        );
      } else {
        const items = displayedItems.value;
        const slotWidth = customSlotWidthOf(items);
        const visibleSlots = computeVisibleSlots(host.clientWidth, slotWidth, 6, reserved);
        lastVisibleSlots = visibleSlots;
        option = buildCustomChartOption(
          state.data,
          items,
          props.stats.appliedMethods.value,
          props.stats.chartType.value,
          visibleSlots,
          slotWidth,
          startValue,
          plotWidth
        );
      }
      const xAxisLabel = (option.xAxis as { axisLabel?: XAxisLabelLayout } | undefined)?.axisLabel;
      lastLabelLayout = xAxisLabel ?? null;
      const activeChart = chartInstance.value;
      activeChart?.setOption(option, true);
      if (activeChart && typeof activeChart.convertToPixel === 'function') {
        syncXAxisLabels();
      }
    }

    watch(
      [
        loading.phase,
        () => props.stats.customState.value,
        displayedItems,
        selectedColoredSeries,
        () => props.stats.appliedMethods.value,
        () => props.stats.chartType.value
      ],
      async (nextValues, prevValues) => {
        await nextTick();
        // 多区划模式下仅筛选折线分类时保留当前横向滚动位置
        const onlySeriesFilterChanged =
          prevValues !== undefined &&
          isMultiRegion.value &&
          nextValues[0] === prevValues[0] &&
          nextValues[1] === prevValues[1] &&
          nextValues[3] !== prevValues[3];
        renderChart(onlySeriesFilterChanged);
        chartInstance.value?.resize();
      },
      { immediate: true }
    );

    useResizeObserver(chartEl, () => {
      const host = chartEl.value;
      const chart = chartInstance.value;
      const state = props.stats.customState.value;
      if (!chart || !host || state.kind !== 'ready' || xAxisCountOf() === 0) {
        return;
      }
      chart.resize();
      const reserved = reservedHorizontalOf();
      const visibleSlots = isMultiRegion.value
        ? computeVisibleSlots(host.clientWidth, multiRegionSlotWidthOf(state.data.xaxis ?? []), 8, reserved)
        : computeVisibleSlots(host.clientWidth, customSlotWidthOf(displayedItems.value), 6, reserved);
      if (visibleSlots !== lastVisibleSlots) {
        renderChart(true);
      } else {
        syncXAxisLabels();
      }
    });

    onBeforeUnmount(disposeChart);

    // 按已提交生效的数据快照解析范围名称（不随未点击「开始统计」的草稿改动飘移）
    const effectiveScopeLabel = computed(() => {
      const state = props.stats.customState.value;
      if (state.kind !== 'ready') {
        return props.scopeLabel;
      }
      const xzqdm = state.data.xzqdm?.trim();
      const scope = props.stats.customRegionScope.value;
      if (xzqdm && !xzqdm.includes(',') && scope.kind === 'selectable') {
        if (xzqdm === scope.baseCode) {
          return scope.baseName;
        }
        const named = scope.codeToName.get(xzqdm);
        if (named) {
          return named;
        }
      }
      return props.scopeLabel;
    });

    const activeChartTitle = computed(() => {
      const state = props.stats.customState.value;
      if (state.kind !== 'ready') {
        return '';
      }
      return formatCustomChartTitle({
        scopeLabel: effectiveScopeLabel.value,
        targetLabel: props.targetLabel,
        dimensionName: state.data.dimensionName,
        indicatorName: state.data.indicatorName,
        multiRegion: isMultiRegion.value,
        ...(state.data.xaxis ? { axes: state.data.xaxis } : {})
      });
    });

    const downloadPng = async () => {
      const chart = chartInstance.value;
      const state = props.stats.customState.value;
      if (!chart || state.kind !== 'ready') {
        return;
      }
      const title = activeChartTitle.value;
      const dataUrl = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#FFFFFF' });
      const fileName = `${title.replaceAll(/\s*·\s*/g, '-')}.png`;
      const blob = await composeChartPngBlob(dataUrl, {
        title,
        pixelRatio: 2
      });
      saveFile({ blob, fileName });
    };

    const handleMethodClick = (method: StatMethod) => {
      if (isComputing.value) {
        return;
      }
      const current = props.stats.methods.value;
      if (props.stats.isMultiRegionDraft.value) {
        if (current.length === 1 && current[0] === method) {
          return;
        }
        props.stats.toggleMethod(method);
        return;
      }
      if (current.includes(method) && current.length === 1) {
        ElMessage.warning({ message: '至少保留一种计算方法', grouping: true });
        return;
      }
      props.stats.toggleMethod(method);
    };

    const methodDisabledReason = (method: StatMethod): string | null => {
      const isCount = props.stats.indicator.value === 'COUNT';
      const active = props.stats.methods.value.includes(method);
      if (method === 'avg' && isCount) {
        return '图斑数量无单图斑均值概念';
      }
      if (!props.stats.isMultiRegionDraft.value && !active && props.stats.methods.value.length >= 2) {
        return '双纵轴最多同时对比 2 种计算方法，请先取消一项';
      }
      return null;
    };

    const handleStartStat = () => {
      if (isComputing.value || !canStart.value) {
        return;
      }
      props.stats.startCustomStat();
    };

    const handleCancelStat = () => {
      loading.cancel();
      props.stats.cancelCustomStat();
    };

    const renderRegionControl = () => {
      const scope = props.stats.customRegionScope.value;
      if (scope.kind === 'locked') {
        return (
          <ElTooltip {...MAP_TOOLTIP_PROPS} content={scope.tooltip} placement="top" disabled={!scope.tooltip}>
            <span class={styles.regionWrap} data-custom-region-locked>
              <ElInput
                class={styles.regionSelect}
                modelValue={scope.label}
                readonly
                disabled
                aria-label="行政区划"
              />
            </span>
          </ElTooltip>
        );
      }
      return (
        <span class={[styles.regionWrap, styles.regionSelect]}>
          <RegionLevelSelect
            key={scope.baseCode}
            scope={scope}
            modelValue={props.stats.customRegions.value}
            disabled={isComputing.value}
            onUpdate:modelValue={props.stats.setCustomRegions}
          />
        </span>
      );
    };

    const renderToolbar = () => {
      const fields = props.stats.selectableFields.value;
      const indicators = props.stats.indicators.value;
      const supportsArea = props.stats.supportsArea.value;
      const activeMethods = props.stats.methods.value;
      const busy = isComputing.value;
      const startLabel = loading.phase.value === 'completing' ? '已完成' : busy ? '统计中…' : '开始统计';
      return (
        <section class={styles.configCard} data-custom-stat-toolbar>
          <div class={styles.configHead}>
            <MxTitle level="section">统计配置</MxTitle>
            <ElButton
              class={styles.resetBtn}
              link
              type="primary"
              disabled={busy || !props.stats.canResetCustom.value}
              data-custom-stat-reset
              onClick={props.stats.resetCustom}
            >
              重置
            </ElButton>
          </div>
          <div class={styles.configControls}>
            <div class={styles.ctrlField}>
              <span class={styles.ctrlLabel}>行政区划</span>
              {renderRegionControl()}
            </div>
            <div class={styles.ctrlField}>
              <span class={styles.ctrlLabel}>统计维度</span>
              <ElSelect
                class={[styles.select, styles.dimensionSelect]}
                filterable
                disabled={busy}
                modelValue={props.stats.dimension.value ?? undefined}
                placeholder="选择统计维度"
                aria-label="统计维度"
                onUpdate:modelValue={(value: string) => props.stats.setDimension(value)}
              >
                {fields.map(field => (
                  <ElOption key={field.code} value={field.code} label={field.name} />
                ))}
              </ElSelect>
            </div>
            <div class={styles.ctrlField}>
              <span class={styles.ctrlLabel}>统计指标</span>
              <ElSelect
                class={styles.select}
                filterable
                disabled={busy}
                modelValue={props.stats.indicator.value ?? undefined}
                aria-label="统计指标"
                onUpdate:modelValue={(value: StatIndicatorCode) => props.stats.setIndicator(value)}
              >
                {indicators.map(item => {
                  const disabled = item.code === 'TBMJ' && !supportsArea;
                  const label = formatIndicatorOptionLabel(item);
                  return (
                    <ElOption
                      key={item.code}
                      value={item.code}
                      label={disabled ? `${label} · 不支持` : label}
                      disabled={disabled}
                    />
                  );
                })}
              </ElSelect>
            </div>
            <div class={styles.ctrlField}>
              <span class={styles.ctrlLabel}>计算方法</span>
              <div class={styles.methodGroup} role="group" aria-label="计算方法">
                {METHOD_ORDER.map(method => {
                  const active = activeMethods.includes(method);
                  const reason = busy ? null : methodDisabledReason(method);
                  const button = (
                    <button
                      key={method}
                      type="button"
                      class={[styles.methodBtn, active && styles.methodActive]}
                      aria-pressed={active}
                      disabled={busy || reason !== null}
                      data-stat-method={method}
                      onClick={() => handleMethodClick(method)}
                    >
                      {METHOD_LABELS[method]}
                    </button>
                  );
                  if (reason) {
                    return (
                      <ElTooltip key={method} {...MAP_TOOLTIP_PROPS} content={reason} placement="top">
                        <span class={styles.methodWrap}>{button}</span>
                      </ElTooltip>
                    );
                  }
                  return button;
                })}
              </div>
            </div>
            <ElButton
              type="primary"
              class={styles.startBtn}
              disabled={busy || !canStart.value}
              data-custom-stat-start
              onClick={handleStartStat}
            >
              {startLabel}
            </ElButton>
          </div>
        </section>
      );
    };

    const renderTopNSwitch = (total: number) => {
      if (total <= 15) {
        return null;
      }
      const current = props.stats.topN.value;
      const options: readonly { readonly value: StatTopN; readonly label: string }[] = [
        { value: '15', label: '前 15 项' },
        { value: '30', label: '前 30 项' },
        { value: 'all', label: `全部 (${formatStatInt(total)})` }
      ];
      return (
        <div class={styles.miniSegment} role="group" aria-label="展示数量">
          {options.map(option => (
            <button
              key={option.value}
              type="button"
              class={[styles.miniBtn, current === option.value && styles.miniActive]}
              aria-pressed={current === option.value}
              data-stat-topn={option.value}
              onClick={() => props.stats.setTopN(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      );
    };

    const renderChartTypeSwitch = () => {
      const current = props.stats.chartType.value;
      const types: readonly { readonly value: CustomChartType; readonly label: string }[] = [
        { value: 'bar', label: '柱状图' },
        { value: 'line', label: '折线图' }
      ];
      return (
        <div class={styles.miniSegment} role="group" aria-label="图表类型">
          {types.map(item => (
            <button
              key={item.value}
              type="button"
              class={[styles.miniBtn, current === item.value && styles.miniActive]}
              aria-pressed={current === item.value}
              data-chart-type={item.value}
              onClick={() => props.stats.setChartType(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      );
    };

    return () => {
      const state = props.stats.customState.value;
      if (state.kind === 'scope-error') {
        return renderFallback('info', state.message, {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }
      if (state.kind === 'unsupported-layer') {
        return renderFallback('neutral', '当前图层暂不支持统计分析', {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }
      if (state.kind === 'no-conditions') {
        return renderFallback('info', '请先添加属性筛选条件后再使用自定义统计', {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }
      if (state.kind === 'no-fields') {
        return renderFallback('neutral', '当前查询条件下没有可用于统计的维度字段', {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }
      if (state.kind === 'no-indicators') {
        return renderFallback('neutral', '当前图层没有可用于统计的指标', {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }

      const collapsed = props.stats.overviewCollapsed.value;
      const ov = structuredOverview.value;
      const phase = loading.phase.value;
      const idleCompact = phase === null && (state.kind === 'idle' || state.kind === 'loading');

      return (
        <div
          class={[styles.root, idleCompact && styles.rootIdle]}
          data-custom-stat-view
          data-custom-stat-idle={idleCompact ? 'true' : undefined}
        >
          {showToolbar.value && renderToolbar()}
          {phase !== null ? (
            <StatLoadingPanel
              phase={phase}
              exiting={loading.exiting.value}
              elapsedMs={loading.elapsedMs.value}
              copy={CUSTOM_STAT_LOADING_COPY}
              cancelable
              onCancel={handleCancelStat}
            />
          ) : state.kind === 'idle' || state.kind === 'loading' ? null : state.kind === 'error' ? (
            renderFallback('danger', state.message ?? '统计数据加载失败', {
              label: '重新加载',
              onClick: props.stats.retry
            })
          ) : state.kind === 'empty' ? (
            renderFallback('neutral', '当前查询范围内没有可统计的图斑')
          ) : (
            <div class={styles.scroll} data-custom-stat-scroll>
              {ov && (
                <section
                  class={[
                    styles.overviewCard,
                    collapsed && styles.overviewCollapsed,
                    loading.revealAnimated.value && styles.resultRevealOverview
                  ]}
                  data-stat-overview
                >
                  <div class={styles.overviewHead}>
                    <MxTitle level="section">统计概况</MxTitle>
                    {collapsed && (
                      <div class={styles.overviewBrief}>
                        {ov.brief.map(item => (
                          <span key={item.prefix} class={styles.briefItem}>
                            <span class={styles.briefLabel}>{item.prefix}</span>
                            <strong class={item.tone === 'num' ? styles.briefNum : styles.briefCat}>
                              {item.emphasis}
                            </strong>
                            {item.suffix && <span class={styles.briefUnit}>{item.suffix}</span>}
                            {item.trailingNum && <strong class={styles.briefNum}>{item.trailingNum}</strong>}
                          </span>
                        ))}
                      </div>
                    )}
                    <ElButton
                      class={styles.overviewToggle}
                      link
                      type="primary"
                      aria-expanded={!collapsed}
                      data-overview-toggle
                      onClick={() => props.stats.setOverviewCollapsed(!collapsed)}
                    >
                      {collapsed ? '展开' : '收起'}
                    </ElButton>
                  </div>
                  {!collapsed && (
                    <div class={styles.overviewGrid}>
                      {ov.cells.map(cell => (
                        <div key={cell.label} class={styles.ovCell}>
                          <div class={styles.ovHead}>
                            <span class={styles.ovLabel}>{cell.label}</span>
                            {cell.name && (
                              <span class={styles.ovName} title={cell.name}>
                                {cell.name}
                              </span>
                            )}
                          </div>
                          <div class={styles.ovMain}>
                            <span class={styles.ovVal}>{cell.value}</span>
                            {cell.unit && <span class={styles.ovUnit}>{cell.unit}</span>}
                            {cell.badge && <span class={styles.ovBadge}>{cell.badge}</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              <section class={[styles.chartCard, loading.revealAnimated.value && styles.resultRevealChart]}>
                <div class={styles.chartHeader}>
                  <MxTitle level="section">{activeChartTitle.value}</MxTitle>
                  <div class={styles.chartActions}>
                    {isMultiRegion.value ? (
                      <StatCategoryFilterButton
                        key="cat-filter"
                        series={normalizedSeries.value}
                        selectedCodes={selectedSeriesCodes.value}
                        indicator={state.data.indicator}
                        unit={state.data.unit}
                        totalSum={state.data.totalSum}
                        colorOf={colorOfSeries}
                        onUpdate:selectedCodes={props.stats.setSelectedSeries}
                      />
                    ) : (
                      <>
                        {renderTopNSwitch(enrichedItems.value.length)}
                        {renderChartTypeSwitch()}
                      </>
                    )}
                    <ElButton
                      size="small"
                      icon={Download}
                      loading={props.stats.exportingReport.value}
                      data-custom-stat-export
                      onClick={() => void props.stats.exportReport()}
                    >
                      导出 Excel
                    </ElButton>
                    <ElButton size="small" type="primary" icon={Picture} onClick={() => void downloadPng()}>
                      下载 PNG
                    </ElButton>
                  </div>
                </div>
                <div ref={chartEl} class={styles.chartCanvas} />
              </section>
            </div>
          )}
        </div>
      );
    };
  }
});
