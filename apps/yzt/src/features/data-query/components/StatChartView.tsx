import { InfoFilled, WarningFilled } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { useResizeObserver } from '@vueuse/core';
import type { ECharts } from 'echarts/core';
import { ElButton, ElIcon } from 'element-plus';
import { computed, defineComponent, nextTick, onBeforeUnmount, type PropType, ref, shallowRef, watch } from 'vue';
import type { ResultStatistics } from '../composables/useResultStatistics';
import { useStatLoadingTransition } from '../composables/useStatLoadingTransition';
import {
  buildDonutChartOption,
  buildOverviewBarOption,
  computeVisibleSlots,
  OVERVIEW_BAR_RESERVED_X,
  readChartZoomStart,
  resolveChartXAxisLabelLayout,
  type XAxisLabelLayout
} from '../stat-chart-options';
import { createStatChart } from '../stat-chart-runtime';
import {
  formatAreaSmart,
  formatStatInt,
  formatStatRatio,
  type LanduseStatLevel,
  normalizeStatItems,
  rollupLandusePrimary,
  type StatDisplayItem,
  summarizeDisplayItems
} from '../stat-model';
import styles from './StatChartView.module.scss';
import { OVERVIEW_STAT_LOADING_COPY, StatLoadingPanel } from './StatLoadingPanel';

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
 * 查询结果「统计图表」视图：常规展开态为左指标卡 + 中环形图 + 右柱状图三列；
 * 全屏展开态（maximized）切为上 3 列横排指标卡 + 中全宽环形图与明细图例 + 下全宽宽幅柱状图（方案 B）
 */
export const StatChartView = defineComponent({
  name: 'StatChartView',
  props: {
    stats: { type: Object as PropType<ResultStatistics>, required: true },
    maximized: { type: Boolean, default: false },
    /** 当前查询对象标识（用于切页签时清理上一对象的过渡计时器） */
    targetKey: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    switchTable: () => true
  },
  setup(props, { emit }) {
    const loading = useStatLoadingTransition({
      state: computed(() => props.stats.overviewState.value),
      fetching: computed(() => props.stats.overviewFetching.value),
      enabled: computed(() => true),
      triggerId: computed(() => props.stats.overviewRunId.value),
      targetKey: computed(() => props.targetKey)
    });
    const donutEl = ref<HTMLElement>();
    const barEl = ref<HTMLElement>();
    const donutInstance = shallowRef<ECharts | null>(null);
    const barInstance = shallowRef<ECharts | null>(null);
    const hoveredIndex = ref(-1);
    let lastBarSlots = -1;
    let lastBarLabelLayout: XAxisLabelLayout | null = null;
    let barLabelSyncFrame = 0;

    // 仅地类图斑按 DLBM 统计时启用《三调》13 个一级类归并与 A/K 二级类名称补齐；按其他字段统计时按普通分类展示
    const isLanduseCode = computed(() => {
      const state = props.stats.overviewState.value;
      return state.kind === 'ready' && props.stats.isLanduse.value && state.data.dimension.toUpperCase() === 'DLBM';
    });

    const displayItems = computed((): readonly StatDisplayItem[] => {
      const state = props.stats.overviewState.value;
      if (state.kind !== 'ready') {
        return [];
      }
      const { data } = state;
      const landuseCode = isLanduseCode.value;
      const enriched = normalizeStatItems(data.items, landuseCode);
      if (landuseCode) {
        if (props.stats.landuseLevel.value === 'primary') {
          return rollupLandusePrimary(enriched, data.totalSum, data.totalCount);
        }
        return summarizeDisplayItems(enriched, data.totalSum, data.totalCount, 11, count => `其余 ${count} 个二级类`);
      }
      return summarizeDisplayItems(enriched, data.totalSum, data.totalCount, 11, count => `其余 ${count} 类`);
    });

    const supportsArea = computed(() => {
      const state = props.stats.overviewState.value;
      return state.kind === 'ready' && state.data.indicator !== 'COUNT' && state.data.unit === '公顷';
    });

    const centerReadout = computed(() => {
      const state = props.stats.overviewState.value;
      if (state.kind !== 'ready') {
        return { value: '', sub: '' };
      }
      const active = hoveredIndex.value >= 0 ? displayItems.value[hoveredIndex.value] : undefined;
      if (active) {
        return { value: formatStatRatio(active.ratio), sub: active.name };
      }
      if (supportsArea.value) {
        const fmt = formatAreaSmart(state.data.totalSum);
        return { value: fmt.value, sub: `${fmt.unit} · 总面积` };
      }
      return { value: formatStatInt(state.data.totalCount), sub: '个 · 图斑总数' };
    });

    function cancelBarLabelSync(): void {
      if (barLabelSyncFrame !== 0) {
        cancelAnimationFrame(barLabelSyncFrame);
        barLabelSyncFrame = 0;
      }
    }

    function syncBarXAxisLabels(): void {
      const bar = barInstance.value;
      const host = barEl.value;
      const total = displayItems.value.length;
      if (!bar || !host || host.clientWidth <= 0 || total === 0) {
        return;
      }
      const fallbackPlot = Math.max(120, host.clientWidth - OVERVIEW_BAR_RESERVED_X);
      const next = resolveChartXAxisLabelLayout(bar, total, fallbackPlot);
      if (
        lastBarLabelLayout &&
        lastBarLabelLayout.interval === next.interval &&
        Math.abs(lastBarLabelLayout.width - next.width) < 2
      ) {
        return;
      }
      lastBarLabelLayout = next;
      bar.setOption({ xAxis: { axisLabel: next } });
    }

    function scheduleBarLabelSync(): void {
      if (barLabelSyncFrame !== 0) {
        return;
      }
      barLabelSyncFrame = requestAnimationFrame(() => {
        barLabelSyncFrame = 0;
        syncBarXAxisLabels();
      });
    }

    function disposeCharts(): void {
      cancelBarLabelSync();
      donutInstance.value?.dispose();
      donutInstance.value = null;
      barInstance.value?.dispose();
      barInstance.value = null;
      lastBarSlots = -1;
      lastBarLabelLayout = null;
    }

    function syncHighlight(index: number, source: 'legend' | 'donut' | 'bar'): void {
      hoveredIndex.value = index;
      const donut = donutInstance.value;
      if (donut && source !== 'donut') {
        donut.dispatchAction({ type: 'downplay', seriesIndex: 0 });
        if (index >= 0) {
          donut.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: index });
        }
      }
      const bar = barInstance.value;
      if (bar && source !== 'bar') {
        bar.dispatchAction({ type: 'downplay', seriesIndex: 0 });
        if (index >= 0) {
          bar.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex: index });
        }
      }
    }

    function panBarToIndex(index: number): void {
      const bar = barInstance.value;
      const total = displayItems.value.length;
      if (!bar || total <= 1) {
        return;
      }
      const option = bar.getOption() as { dataZoom?: readonly { startValue?: unknown; endValue?: unknown }[] };
      const zoom = option.dataZoom?.[0];
      if (zoom) {
        const startVal = typeof zoom.startValue === 'number' ? zoom.startValue : 0;
        const endVal = typeof zoom.endValue === 'number' ? zoom.endValue : total - 1;
        const span = Math.max(1, endVal - startVal);
        if (index < startVal || index > endVal) {
          const nextStart = Math.max(0, Math.min(index, total - 1 - span));
          const nextEnd = Math.min(total - 1, nextStart + span);
          bar.dispatchAction({ type: 'dataZoom', startValue: nextStart, endValue: nextEnd });
        }
      }
      bar.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: index });
    }

    function renderCharts(): void {
      const items = displayItems.value;
      const donutHost = donutEl.value;
      const barHost = barEl.value;
      if (loading.phase.value !== null || items.length === 0 || !donutHost || !barHost) {
        disposeCharts();
        return;
      }
      const area = supportsArea.value;
      if (!donutInstance.value || donutInstance.value.getDom() !== donutHost) {
        donutInstance.value?.dispose();
        const chart = createStatChart(donutHost);
        chart.on('mouseover', params => {
          if (typeof params.dataIndex === 'number') {
            syncHighlight(params.dataIndex, 'donut');
          }
        });
        chart.on('mouseout', () => syncHighlight(-1, 'donut'));
        chart.on('click', params => {
          if (typeof params.dataIndex === 'number') {
            panBarToIndex(params.dataIndex);
          }
        });
        donutInstance.value = chart;
      }
      donutInstance.value.setOption(buildDonutChartOption(items, area), true);

      if (!barInstance.value || barInstance.value.getDom() !== barHost) {
        cancelBarLabelSync();
        barInstance.value?.dispose();
        const chart = createStatChart(barHost);
        chart.on('mouseover', params => {
          if (typeof params.dataIndex === 'number') {
            syncHighlight(params.dataIndex, 'bar');
          }
        });
        chart.on('mouseout', () => syncHighlight(-1, 'bar'));
        chart.on('datazoom', scheduleBarLabelSync);
        barInstance.value = chart;
      }
      const minSlot = props.maximized ? 64 : 68;
      const visibleSlots = computeVisibleSlots(barHost.clientWidth, minSlot, 4, OVERVIEW_BAR_RESERVED_X);
      const plotWidth = barHost.clientWidth > 0 ? Math.max(120, barHost.clientWidth - OVERVIEW_BAR_RESERVED_X) : undefined;
      lastBarSlots = visibleSlots;
      const barOption = buildOverviewBarOption(items, area, visibleSlots, 0, plotWidth, props.maximized);
      const xAxisLabel = (barOption.xAxis as { axisLabel?: XAxisLabelLayout } | undefined)?.axisLabel;
      lastBarLabelLayout = xAxisLabel ?? null;
      barInstance.value.setOption(barOption, true);
      if (typeof barInstance.value.convertToPixel === 'function') {
        syncBarXAxisLabels();
      }
    }

    watch(
      [loading.phase, () => props.stats.overviewState.value, displayItems, supportsArea, () => props.maximized],
      async () => {
        hoveredIndex.value = -1;
        await nextTick();
        renderCharts();
        donutInstance.value?.resize();
        barInstance.value?.resize();
      },
      { immediate: true }
    );

    useResizeObserver(donutEl, () => {
      donutInstance.value?.resize();
    });
    useResizeObserver(barEl, () => {
      const barHost = barEl.value;
      const bar = barInstance.value;
      if (bar && barHost && displayItems.value.length > 0) {
        bar.resize();
        const minSlot = props.maximized ? 64 : 68;
        const visibleSlots = computeVisibleSlots(barHost.clientWidth, minSlot, 4, OVERVIEW_BAR_RESERVED_X);
        if (visibleSlots !== lastBarSlots) {
          const startValue = readChartZoomStart(bar, displayItems.value.length);
          const plotWidth =
            barHost.clientWidth > 0 ? Math.max(120, barHost.clientWidth - OVERVIEW_BAR_RESERVED_X) : undefined;
          lastBarSlots = visibleSlots;
          const barOption = buildOverviewBarOption(
            displayItems.value,
            supportsArea.value,
            visibleSlots,
            startValue,
            plotWidth,
            props.maximized
          );
          const xAxisLabel = (barOption.xAxis as { axisLabel?: XAxisLabelLayout } | undefined)?.axisLabel;
          lastBarLabelLayout = xAxisLabel ?? null;
          bar.setOption(barOption, true);
          if (typeof bar.convertToPixel === 'function') {
            syncBarXAxisLabels();
          }
        } else {
          syncBarXAxisLabels();
        }
      }
    });

    onBeforeUnmount(disposeCharts);

    const renderLevelToggle = () => {
      if (!isLanduseCode.value) {
        return null;
      }
      const current = props.stats.landuseLevel.value;
      const levels: readonly { readonly value: LanduseStatLevel; readonly label: string }[] = [
        { value: 'primary', label: '一级类' },
        { value: 'secondary', label: '二级类' }
      ];
      return (
        <div class={styles.levelSwitch} role="group" aria-label="地类层级">
          {levels.map(item => (
            <button
              key={item.value}
              type="button"
              class={[styles.levelBtn, current === item.value && styles.levelActive]}
              aria-pressed={current === item.value}
              data-landuse-level={item.value}
              onClick={() => props.stats.setLanduseLevel(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      );
    };

    const handleCancelOverview = () => {
      loading.cancel();
      if (props.stats.cancelOverviewStat()) {
        emit('switchTable');
      }
    };

    return () => {
      const state = props.stats.overviewState.value;
      const phase = loading.phase.value;
      if (phase !== null) {
        return (
          <StatLoadingPanel
            phase={phase}
            exiting={loading.exiting.value}
            elapsedMs={loading.elapsedMs.value}
            copy={OVERVIEW_STAT_LOADING_COPY}
            compact={!props.maximized}
            cancelable
            onCancel={handleCancelOverview}
          />
        );
      }
      if (state.kind === 'idle' || state.kind === 'loading') {
        return <div class={styles.root} />;
      }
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
        return renderFallback('info', '请先添加属性筛选条件后再查看统计图表', {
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
      if (state.kind === 'error') {
        return renderFallback('danger', state.message ?? '统计数据加载失败', {
          label: '重新加载',
          onClick: props.stats.retry
        });
      }
      if (state.kind === 'empty') {
        return renderFallback('neutral', '当前查询范围内没有可统计的图斑');
      }

      const { data } = state;
      const items = displayItems.value;
      const landuseCode = isLanduseCode.value;
      const area = supportsArea.value;
      const areaFmt = area ? formatAreaSmart(data.totalSum) : null;
      const topItem = items[0];
      const isPrimary = props.stats.landuseLevel.value === 'primary';
      const thirdTitle = landuseCode ? (isPrimary ? '地类层级（一级类）' : '地类层级（二级类）') : '分类统计';
      const thirdValue = landuseCode && isPrimary ? formatStatInt(items.length) : formatStatInt(data.categoryCount);
      const thirdUnit = landuseCode ? '个' : '个分类';
      const donutTitle = landuseCode ? '地类面积构成' : area ? '分类面积构成' : '分类数量构成';
      const barTitle = landuseCode ? '各地类图斑数量' : '各分类图斑数量';
      const maxRatio = items.reduce((acc, item) => Math.max(acc, item.ratio), 0);
      const legendValueOf = (item: StatDisplayItem): string => {
        if (area) {
          const fmt = formatAreaSmart(item.sum);
          return `${fmt.value} ${fmt.unit}`;
        }
        return `${formatStatInt(item.count)} 个`;
      };

      return (
        <div
          class={[styles.root, props.maximized && styles.maximized, loading.revealAnimated.value && styles.reveal]}
          data-stat-chart-view
          data-stat-maximized={props.maximized ? 'true' : undefined}
        >
          <div class={styles.kpiCol}>
            <div class={styles.kpiCard} data-kpi-card>
              <MxTitle level="section">图斑总数</MxTitle>
              <div class={styles.kpiValueRow}>
                <span class={styles.kpiValue}>{formatStatInt(data.totalCount)}</span>
                <span class={styles.kpiUnit}>个</span>
              </div>
            </div>
            {area && areaFmt ? (
              <div key="area" class={styles.kpiCard} data-kpi-card>
                <MxTitle level="section">图斑总面积</MxTitle>
                <div class={styles.kpiValueRow}>
                  <span class={styles.kpiValue}>{areaFmt.value}</span>
                  <span class={styles.kpiUnit}>{areaFmt.unit}</span>
                </div>
              </div>
            ) : (
              <div key="top" class={styles.kpiCard} data-kpi-card>
                <MxTitle level="section">占比最高分类</MxTitle>
                <div class={styles.kpiValueRow}>
                  <span class={styles.kpiValue}>{topItem ? formatStatRatio(topItem.ratio) : '-'}</span>
                  {topItem && (
                    <span class={[styles.kpiUnit, styles.kpiNote]} title={topItem.name}>
                      {topItem.name}
                    </span>
                  )}
                </div>
              </div>
            )}
            <div class={styles.kpiCard} data-kpi-card>
              <MxTitle level="section">{thirdTitle}</MxTitle>
              <div class={styles.kpiValueRow}>
                <span class={styles.kpiValue}>{thirdValue}</span>
                <span class={styles.kpiUnit}>{thirdUnit}</span>
              </div>
            </div>
          </div>

          <section class={styles.card} data-stat-donut-card>
            <div class={styles.cardHeader}>
              <MxTitle level="section">{donutTitle}</MxTitle>
              {renderLevelToggle()}
            </div>
            <div class={styles.donutLayout}>
              <div class={styles.donutWrap}>
                <div ref={donutEl} class={styles.chartCanvas} />
                <div class={styles.donutCenter}>
                  <span class={styles.donutCenterVal} data-donut-center-val>
                    {centerReadout.value.value}
                  </span>
                  <span class={styles.donutCenterSub} data-donut-center-sub>
                    {centerReadout.value.sub}
                  </span>
                </div>
              </div>
              <div class={[styles.legend, items.length <= 6 && styles.legendSingle]}>
                {items.map((item, index) => (
                  <button
                    key={`${index}:${item.code}`}
                    type="button"
                    class={[
                      styles.legendItem,
                      hoveredIndex.value === index && styles.legendHighlight,
                      hoveredIndex.value >= 0 && hoveredIndex.value !== index && styles.legendDimmed
                    ]}
                    title={item.name}
                    onMouseenter={() => syncHighlight(index, 'legend')}
                    onMouseleave={() => syncHighlight(-1, 'legend')}
                    onClick={() => panBarToIndex(index)}
                  >
                    <span class={styles.legendSwatch} style={{ backgroundColor: item.color }} />
                    <span class={styles.legendName}>{item.name}</span>
                    {props.maximized && (
                      <>
                        <span class={styles.legendVal} data-legend-val>
                          {legendValueOf(item)}
                        </span>
                        <span class={styles.legendBarTrack} aria-hidden="true">
                          <span
                            class={styles.legendBarFill}
                            style={{
                              width: `${maxRatio > 0 ? (item.ratio / maxRatio) * 100 : 0}%`,
                              backgroundColor: item.color
                            }}
                          />
                        </span>
                      </>
                    )}
                    <span class={styles.legendPct}>{formatStatRatio(item.ratio)}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section class={styles.card} data-stat-bar-card>
            <div class={styles.cardHeader}>
              <MxTitle level="section">{barTitle}</MxTitle>
              <span class={styles.cardUnit}>单位：个</span>
            </div>
            <div ref={barEl} class={styles.barCanvas} />
          </section>
        </div>
      );
    };
  }
});
