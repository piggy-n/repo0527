import { ArrowRight, InfoFilled, WarningFilled } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { useResizeObserver } from '@vueuse/core';
import type { ECharts } from 'echarts/core';
import { ElButton, ElIcon } from 'element-plus';
import { computed, defineComponent, nextTick, onBeforeUnmount, type PropType, ref, shallowRef, watch } from 'vue';
import { saveFile } from '@/shared/file-transfer';
import type { ResultStatistics } from '../composables/useResultStatistics';
import { useStatLoadingTransition } from '../composables/useStatLoadingTransition';
import type { StatAggregateItem } from '../stat-api';
import { composeOverviewPngBlob } from '../stat-chart-export';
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
  filterLanduseByPrimary,
  findLandusePrimary,
  formatAreaSmart,
  formatOverviewPngTitle,
  formatStatInt,
  formatStatRatio,
  GENERIC_CHART_PALETTE,
  type LanduseStatLevel,
  normalizeStatItems,
  rollupLandusePrimary,
  type StatDisplayItem,
  summarizeDisplayItems,
  toAllDisplayItems
} from '../stat-model';
import {
  type OverviewCategoryFilter,
  OverviewCategoryFilterButton
} from './OverviewCategoryFilterButton';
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

/** 暴露给外层结果栏调用的总览图导出能力 */
export interface StatChartViewExposed {
  readonly downloadPng: () => Promise<void>;
}

/**
 * 查询结果「统计图表」视图：常规展开态为左指标卡 + 中环形图 + 右柱状图三列；
 * 全屏展开态（maximized）切为上 3 列横排指标卡 + 中全宽环形图与明细图例 + 下全宽宽幅柱状图（方案 B）；
 * 支持地类一二级联动下钻与面包屑返回、长尾分类展开/筛选以及总览合图 PNG 下载
 */
export const StatChartView = defineComponent({
  name: 'StatChartView',
  props: {
    stats: { type: Object as PropType<ResultStatistics>, required: true },
    maximized: { type: Boolean, default: false },
    /** 当前查询对象标识（用于切页签时清理上一对象的过渡计时器与下钻态） */
    targetKey: { type: String as PropType<string | null>, default: null },
    /** 当前查询对象的显示名称（导出总览 PNG 标题与文件名用） */
    targetLabel: { type: String, default: '查询结果' },
    /** 当前主查询快照范围名称（如江苏省、框选区域，供总览 PNG 标题用） */
    scopeLabel: { type: String, default: '' }
  },
  emits: {
    switchTable: () => true,
    exportReady: (ready: boolean) => typeof ready === 'boolean'
  },
  setup(props, { emit, expose }) {
    const loading = useStatLoadingTransition({
      state: computed(() => props.stats.overviewState.value),
      fetching: computed(() => props.stats.overviewFetching.value),
      enabled: computed(() => true),
      triggerId: computed(() => props.stats.overviewRunId.value),
      targetKey: computed(() => props.targetKey)
    });
    const donutEl = ref<HTMLElement>();
    const barEl = ref<HTMLElement>();
    const filterBtnRef = ref<{ readonly open: () => void }>();
    const donutInstance = shallowRef<ECharts | null>(null);
    const barInstance = shallowRef<ECharts | null>(null);
    const hoveredIndex = ref(-1);
    const drilledPrimary = ref<string | null>(null);
    const categoryFilter = shallowRef<OverviewCategoryFilter>({ mode: 'top11' });
    let lastBarSlots = -1;
    let lastBarLabelLayout: XAxisLabelLayout | null = null;
    let barLabelSyncFrame = 0;

    // 仅地类图斑按 DLBM 统计时启用《三调》13 个一级类归并与 A/K 二级类名称补齐；按其他字段统计时按普通分类展示
    const isLanduseCode = computed(() => {
      const state = props.stats.overviewState.value;
      return state.kind === 'ready' && props.stats.isLanduse.value && state.data.dimension.toUpperCase() === 'DLBM';
    });

    // 切对象、聚合数据变化或切地类层级时自动复位下钻态与分类筛选态
    watch(
      [
        () => props.targetKey,
        () => (props.stats.overviewState.value.kind === 'ready' ? props.stats.overviewState.value.data : null)
      ],
      () => {
        drilledPrimary.value = null;
        categoryFilter.value = { mode: 'top11' };
      }
    );
    watch(
      () => props.stats.landuseLevel.value,
      () => {
        drilledPrimary.value = null;
        categoryFilter.value = { mode: 'top11' };
      }
    );

    const enrichedItems = computed((): readonly StatAggregateItem[] => {
      const state = props.stats.overviewState.value;
      if (state.kind !== 'ready') {
        return [];
      }
      return normalizeStatItems(state.data.items, isLanduseCode.value);
    });

    const drilledInfo = computed(() =>
      isLanduseCode.value && drilledPrimary.value !== null ? findLandusePrimary(drilledPrimary.value) : null
    );

    const drilledItems = computed((): readonly StatDisplayItem[] => {
      if (!drilledInfo.value) {
        return [];
      }
      return filterLanduseByPrimary(enrichedItems.value, drilledInfo.value.code);
    });

    const isPrimaryDrillable = computed(
      () => isLanduseCode.value && props.stats.landuseLevel.value === 'primary' && drilledInfo.value === null
    );

    // 可按「前 11 项 / 全部 / 自定义勾选」筛选的原始明细列表（地类全量二级类、下钻后二级类或普通多分类）
    const filterableRawItems = computed((): readonly StatAggregateItem[] => {
      const state = props.stats.overviewState.value;
      if (state.kind !== 'ready' || isPrimaryDrillable.value) {
        return [];
      }
      if (drilledInfo.value) {
        return drilledItems.value;
      }
      return enrichedItems.value;
    });

    const canFilterCategories = computed(() => filterableRawItems.value.length > 12);

    const rawColorMap = computed(() => {
      const map = new Map<string, string>();
      filterableRawItems.value.forEach((item, index) => {
        map.set(item.code, GENERIC_CHART_PALETTE[index % GENERIC_CHART_PALETTE.length] ?? '#597EF7');
      });
      return map;
    });

    const colorOfRawCategory = (code: string): string => rawColorMap.value.get(code) ?? '#597EF7';

    const displayItems = computed((): readonly StatDisplayItem[] => {
      const state = props.stats.overviewState.value;
      if (state.kind !== 'ready') {
        return [];
      }
      const { data } = state;
      const landuseCode = isLanduseCode.value;
      if (isPrimaryDrillable.value) {
        return rollupLandusePrimary(enrichedItems.value, data.totalSum, data.totalCount);
      }
      if (drilledInfo.value) {
        const items = drilledItems.value;
        if (items.length <= 12) {
          return items;
        }
        const filter = categoryFilter.value;
        if (filter.mode === 'all') {
          return items;
        }
        if (filter.mode === 'custom') {
          const chosen = new Set(filter.codes);
          return items.filter(item => chosen.has(item.code));
        }
        const groupSum = items.reduce((acc, item) => acc + item.sum, 0);
        const groupCount = items.reduce((acc, item) => acc + item.count, 0);
        return summarizeDisplayItems(items, groupSum, groupCount, 11, count => `其余 ${count} 个二级类`);
      }

      const raw = enrichedItems.value;
      const filter = categoryFilter.value;
      if (raw.length > 12) {
        if (filter.mode === 'all') {
          return toAllDisplayItems(raw, data.totalCount);
        }
        if (filter.mode === 'custom') {
          const chosen = new Set(filter.codes);
          return toAllDisplayItems(
            raw.filter(item => chosen.has(item.code)),
            data.totalCount,
            colorOfRawCategory
          );
        }
      }
      return summarizeDisplayItems(
        raw,
        data.totalSum,
        data.totalCount,
        11,
        landuseCode ? count => `其余 ${count} 个二级类` : count => `其余 ${count} 类`
      );
    });

    const supportsArea = computed(() => {
      const state = props.stats.overviewState.value;
      return state.kind === 'ready' && state.data.indicator !== 'COUNT' && state.data.unit === '公顷';
    });

    // 下钻至具体一级类时，左侧 3 张 KPI 与环形圆心同步联动为该一级类口径
    const activeSummary = computed(() => {
      const state = props.stats.overviewState.value;
      if (state.kind !== 'ready') {
        return { totalCount: 0, totalSum: 0, categoryCount: 0 };
      }
      if (drilledInfo.value) {
        const items = drilledItems.value;
        return {
          totalCount: items.reduce((acc, item) => acc + item.count, 0),
          totalSum: Number(items.reduce((acc, item) => acc + item.sum, 0).toFixed(2)),
          categoryCount: items.length
        };
      }
      const isPrimary = isLanduseCode.value && props.stats.landuseLevel.value === 'primary';
      return {
        totalCount: state.data.totalCount,
        totalSum: state.data.totalSum,
        categoryCount: isPrimary ? displayItems.value.length : state.data.categoryCount
      };
    });

    const defaultCenterReadout = computed(() => {
      const state = props.stats.overviewState.value;
      if (state.kind !== 'ready') {
        return { value: '', sub: '' };
      }
      const summary = activeSummary.value;
      if (supportsArea.value) {
        const fmt = formatAreaSmart(summary.totalSum);
        return { value: fmt.value, sub: `${fmt.unit} · 总面积` };
      }
      return { value: formatStatInt(summary.totalCount), sub: '个 · 图斑总数' };
    });

    const centerReadout = computed(() => {
      const active = hoveredIndex.value >= 0 ? displayItems.value[hoveredIndex.value] : undefined;
      if (active) {
        return { value: formatStatRatio(active.ratio), sub: active.name };
      }
      return defaultCenterReadout.value;
    });

    const canExportOverview = computed(
      () =>
        loading.phase.value === null &&
        props.stats.overviewState.value.kind === 'ready' &&
        displayItems.value.length > 0
    );

    watch(
      canExportOverview,
      ready => {
        emit('exportReady', ready);
      },
      { immediate: true, flush: 'sync' }
    );

    function drillIntoPrimary(primaryCode: string): void {
      if (!isPrimaryDrillable.value || !findLandusePrimary(primaryCode)) {
        return;
      }
      hoveredIndex.value = -1;
      categoryFilter.value = { mode: 'top11' };
      drilledPrimary.value = primaryCode;
    }

    function exitDrill(): void {
      hoveredIndex.value = -1;
      drilledPrimary.value = null;
      categoryFilter.value = { mode: 'top11' };
    }

    function handleLevelToggle(level: LanduseStatLevel): void {
      hoveredIndex.value = -1;
      drilledPrimary.value = null;
      categoryFilter.value = { mode: 'top11' };
      if (props.stats.landuseLevel.value !== level) {
        props.stats.setLanduseLevel(level);
      }
    }

    function handleCategoryActivate(index: number): void {
      const item = displayItems.value[index];
      if (!item) {
        return;
      }
      if (isPrimaryDrillable.value) {
        drillIntoPrimary(item.code);
        return;
      }
      if (item.code === '__other__') {
        filterBtnRef.value?.open();
        return;
      }
      panBarToIndex(index);
    }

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
            handleCategoryActivate(params.dataIndex);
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
        chart.on('click', params => {
          if (typeof params.dataIndex === 'number') {
            const clicked = displayItems.value[params.dataIndex];
            if (clicked && isPrimaryDrillable.value) {
              drillIntoPrimary(clicked.code);
            } else if (clicked?.code === '__other__') {
              filterBtnRef.value?.open();
            }
          }
        });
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

    async function downloadPng(): Promise<void> {
      const state = props.stats.overviewState.value;
      const donut = donutInstance.value;
      const bar = barInstance.value;
      const items = displayItems.value;
      if (state.kind !== 'ready' || !donut || !bar || items.length === 0) {
        return;
      }
      const landuseCode = isLanduseCode.value;
      const area = supportsArea.value;
      const summary = activeSummary.value;
      const areaFmt = area ? formatAreaSmart(summary.totalSum) : null;
      const topItem = items[0];
      const thirdTitle = landuseCode ? '地类层级数量' : '分类数量';
      const thirdUnit = '个';
      const drilled = drilledInfo.value;
      const measureWord = area ? '面积' : '数量';
      const dimLabel = state.data.dimensionName.trim() || '分类';
      const donutTitle = drilled
        ? `${drilled.name}二级类${measureWord}构成`
        : landuseCode
          ? `地类${measureWord}构成`
          : `${dimLabel}${measureWord}构成`;
      const barTitle = drilled
        ? `${drilled.name}图斑数量`
        : landuseCode
          ? '各地类图斑数量'
          : `各${dimLabel}图斑数量`;
      const title = formatOverviewPngTitle({
        scopeLabel: props.scopeLabel,
        targetLabel: props.targetLabel,
        dimensionName: state.data.dimensionName,
        isLanduseCode: landuseCode,
        landuseLevel: props.stats.landuseLevel.value,
        drilledPrimaryName: drilled?.name ?? null
      });

      const kpis = [
        { title: '图斑总数', value: formatStatInt(summary.totalCount), unit: '个' },
        area && areaFmt
          ? { title: '图斑总面积', value: areaFmt.value, unit: areaFmt.unit }
          : {
              title: '占比最高分类',
              value: topItem ? formatStatRatio(topItem.ratio) : '-',
              unit: topItem?.name ?? ''
            },
        { title: thirdTitle, value: formatStatInt(summary.categoryCount), unit: thirdUnit }
      ];

      const center = defaultCenterReadout.value;
      const donutDataUrl = donut.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#FFFFFF' });
      const barDataUrl = bar.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#FFFFFF' });
      const blob = await composeOverviewPngBlob({
        title,
        kpis,
        donutTitle,
        donutDataUrl,
        donutCenterValue: center.value,
        donutCenterSub: center.sub,
        legendItems: items.map(item => ({
          color: item.color,
          name: item.name,
          ratioText: formatStatRatio(item.ratio)
        })),
        barTitle,
        barUnit: '单位：个',
        barDataUrl,
        pixelRatio: 2
      });
      const fileName = `${title.replaceAll(/\s*·\s*/g, '-')}.png`;
      saveFile({ blob, fileName });
    }

    expose({ downloadPng });

    const renderLevelToggle = () => {
      if (!isLanduseCode.value) {
        return null;
      }
      const current = props.stats.landuseLevel.value;
      const drilled = drilledInfo.value !== null;
      const levels: readonly { readonly value: LanduseStatLevel; readonly label: string }[] = [
        { value: 'primary', label: '一级类' },
        { value: 'secondary', label: '二级类' }
      ];
      return (
        <div class={styles.levelSwitch} role="group" aria-label="地类层级">
          {levels.map(item => {
            const active = !drilled && current === item.value;
            return (
              <button
                key={item.value}
                type="button"
                class={[styles.levelBtn, active && styles.levelActive]}
                aria-pressed={active}
                data-landuse-level={item.value}
                onClick={() => handleLevelToggle(item.value)}
              >
                {item.label}
              </button>
            );
          })}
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

      const items = displayItems.value;
      const landuseCode = isLanduseCode.value;
      const area = supportsArea.value;
      const summary = activeSummary.value;
      const areaFmt = area ? formatAreaSmart(summary.totalSum) : null;
      const topItem = items[0];
      const drilled = drilledInfo.value;
      const thirdTitle = landuseCode ? '地类层级数量' : '分类数量';
      const thirdValue = formatStatInt(summary.categoryCount);
      const thirdUnit = '个';
      const measureWord = area ? '面积' : '数量';
      const dimLabel = state.data.dimensionName.trim() || '分类';
      const donutTitle = landuseCode ? `地类${measureWord}构成` : `${dimLabel}${measureWord}构成`;
      const barTitle = drilled
        ? `${drilled.name}图斑数量`
        : landuseCode
          ? '各地类图斑数量'
          : `各${dimLabel}图斑数量`;
      const maxRatio = items.reduce((acc, item) => Math.max(acc, item.ratio), 0);
      const legendValueOf = (item: StatDisplayItem): string => {
        if (area) {
          const fmt = formatAreaSmart(item.sum);
          return `${fmt.value} ${fmt.unit}`;
        }
        return `${formatStatInt(item.count)} 个`;
      };
      const emptyFiltered = items.length === 0 && categoryFilter.value.mode === 'custom';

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
                <span class={styles.kpiValue}>{formatStatInt(summary.totalCount)}</span>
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
              {drilled ? (
                <nav class={styles.breadcrumb} aria-label="地类层级导航" data-stat-breadcrumb>
                  <span class={styles.breadcrumbBar} aria-hidden="true" />
                  <button
                    type="button"
                    class={styles.breadcrumbRoot}
                    data-stat-breadcrumb-root
                    onClick={exitDrill}
                  >
                    全部一级类
                  </button>
                  <span class={styles.breadcrumbSep} aria-hidden="true">
                    /
                  </span>
                  <span class={styles.breadcrumbCurrent} title={drilled.name} data-stat-breadcrumb-current>
                    {drilled.name}
                  </span>
                </nav>
              ) : (
                <MxTitle level="section">{donutTitle}</MxTitle>
              )}
              <div class={styles.cardTools}>
                {canFilterCategories.value && (
                  <OverviewCategoryFilterButton
                    ref={filterBtnRef}
                    items={filterableRawItems.value}
                    filter={categoryFilter.value}
                    supportsArea={area}
                    colorOf={colorOfRawCategory}
                    onUpdate:filter={(next: OverviewCategoryFilter) => (categoryFilter.value = next)}
                  />
                )}
                {renderLevelToggle()}
              </div>
            </div>
            {emptyFiltered ? (
              <div class={styles.emptyFilter}>
                <span>未勾选展示分类</span>
                <ElButton
                  link
                  type="primary"
                  size="small"
                  onClick={() => (categoryFilter.value = { mode: 'all' })}
                >
                  显示全部
                </ElButton>
              </div>
            ) : (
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
                <div
                  class={[
                    styles.legend,
                    items.length <= 6 && styles.legendSingle,
                    items.length > 12 && styles.legendScrollTop
                  ]}
                >
                  {items.map((item, index) => {
                    const isOther = item.code === '__other__';
                    const drillable = isPrimaryDrillable.value;
                    return (
                      <button
                        key={`${index}:${item.code}`}
                        type="button"
                        class={[
                          styles.legendItem,
                          hoveredIndex.value === index && styles.legendHighlight,
                          hoveredIndex.value >= 0 && hoveredIndex.value !== index && styles.legendDimmed,
                          isOther && styles.legendOther
                        ]}
                        title={item.name}
                        data-stat-legend-item={item.code}
                        data-stat-other-row={isOther ? 'true' : undefined}
                        onMouseenter={() => syncHighlight(index, 'legend')}
                        onMouseleave={() => syncHighlight(-1, 'legend')}
                        onClick={() => handleCategoryActivate(index)}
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
                        {(drillable || isOther) && (
                          <ElIcon class={styles.legendArrow} aria-hidden="true">
                            <ArrowRight />
                          </ElIcon>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          <section class={styles.card} data-stat-bar-card>
            <div class={styles.cardHeader}>
              <MxTitle level="section">{barTitle}</MxTitle>
              <span class={styles.cardUnit}>单位：个</span>
            </div>
            {emptyFiltered ? (
              <div class={styles.emptyFilter}>
                <span>未勾选展示分类</span>
              </div>
            ) : (
              <div ref={barEl} class={styles.barCanvas} />
            )}
          </section>
        </div>
      );
    };
  }
});
