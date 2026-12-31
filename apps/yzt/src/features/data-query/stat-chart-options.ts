import type { BarSeriesOption, LineSeriesOption, PieSeriesOption } from 'echarts/charts';
import type {
  DataZoomComponentOption,
  GridComponentOption,
  LegendComponentOption,
  TooltipComponentOption
} from 'echarts/components';
import type { ComposeOption } from 'echarts/core';
import type { StatAggregateItem, StatAggregateResult, StatAxisItem, StatMethod, StatSeriesItem } from './stat-api';
import {
  avgUnitOf,
  formatAxisShort,
  formatMeasure,
  formatStatDecimal,
  formatStatInt,
  formatStatRatio,
  METHOD_COLORS,
  METHOD_LABELS,
  type StatDisplayItem
} from './stat-model';

export type CustomChartType = 'bar' | 'line';

export type StatChartOption = ComposeOption<
  | BarSeriesOption
  | LineSeriesOption
  | PieSeriesOption
  | DataZoomComponentOption
  | GridComponentOption
  | LegendComponentOption
  | TooltipComponentOption
>;

const FONT_FAMILY = "'Alibaba PuHuiTi', 'Microsoft YaHei', sans-serif";
const TOOLTIP_STYLE = {
  confine: true,
  backgroundColor: 'rgba(255,255,255,0.98)',
  borderColor: '#E6EBF3',
  borderWidth: 1,
  textStyle: { color: '#333333', fontSize: 12 }
} as const;

interface MetricDescriptor {
  readonly key: StatMethod;
  readonly seriesName: string;
  readonly axisName: string;
  readonly unit: string;
  readonly scale: number;
  readonly color: string;
}

/** 按当前绘图区宽度与可见柱数推导的 X 轴标签防重叠布局 */
export interface XAxisLabelLayout {
  readonly width: number;
  readonly interval: number;
  readonly ellipsis: string;
  readonly hideOverlap: true;
}

/** 统计图绘图区左右预留宽度估算（用于初始渲染前的槽位与标签预算） */
export const OVERVIEW_BAR_RESERVED_X = 76;
export const CUSTOM_SINGLE_AXIS_RESERVED_X = 88;
export const CUSTOM_DUAL_AXIS_RESERVED_X = 148;

const X_LABEL_GAP = 8;
// 12px 普惠体下 1 个中文字符（12px）+ 省略号（~11px）+ 余量
const X_LABEL_MIN_WIDTH = 28;
const X_LABEL_MAX_WIDTH = 180;
const X_LABEL_MIN_SLOT = X_LABEL_MIN_WIDTH + X_LABEL_GAP;

/** 按容器宽和单柱水平槽宽估算初始可见柱数，确保 X 轴标签正向水平不拥挤 */
export function computeVisibleSlots(
  containerWidth: number,
  minSlotWidth: number,
  fallbackCount: number,
  reservedHorizontal = 88
): number {
  if (containerWidth <= 0) {
    return fallbackCount;
  }
  return Math.max(3, Math.floor((containerWidth - reservedHorizontal) / minSlotWidth));
}

/**
 * 根据绘图区水平宽度与当前可见类目数计算 X 轴标签的动态宽度和抽稀间隔：
 * - 单柱可用槽宽 >= 36px 时每柱展示，按可用宽度截断加省略号（最窄仍可清晰显示 1 字 + ...）
 * - 更密集（如缩放展开全部 58 项）时按最小可读槽宽自动步长抽稀，并开启 hideOverlap 兜底不重叠
 */
export function computeXAxisLabelLayout(plotWidth: number, visibleCount: number): XAxisLabelLayout {
  const safePlot = Math.max(80, plotWidth);
  const count = Math.max(1, Math.round(visibleCount));
  const slotWidth = safePlot / count;
  if (slotWidth >= X_LABEL_MIN_SLOT) {
    const width = Math.min(X_LABEL_MAX_WIDTH, Math.max(X_LABEL_MIN_WIDTH, Math.floor(slotWidth - X_LABEL_GAP)));
    return { width, interval: 0, ellipsis: '...', hideOverlap: true };
  }
  const step = Math.ceil(X_LABEL_MIN_SLOT / slotWidth);
  const width = Math.min(X_LABEL_MAX_WIDTH, Math.max(X_LABEL_MIN_WIDTH, Math.floor(slotWidth * step - X_LABEL_GAP)));
  return { width, interval: Math.max(0, step - 1), ellipsis: '...', hideOverlap: true };
}

// 夹紧横向 dataZoom 视窗起止下标，保证容器宽度变化后保留用户当前滚动位置且不越界
function clampedZoomRange(total: number, visibleSlots: number, startValue: number): readonly [number, number] {
  const maxStart = Math.max(0, total - visibleSlots);
  const start = Math.max(0, Math.min(Math.round(startValue), maxStart));
  return [start, Math.min(total - 1, start + visibleSlots - 1)];
}

/** 读取图表当前横向 dataZoom 的可见起止类目下标，未启用缩放时返回全量区间 */
export function readChartVisibleSpan(
  chart: { readonly getOption: () => unknown } | null,
  total: number
): readonly [number, number] {
  const last = Math.max(0, total - 1);
  if (!chart || total <= 1) {
    return [0, last];
  }
  const option = chart.getOption() as
    | { dataZoom?: readonly { startValue?: unknown; endValue?: unknown; start?: unknown; end?: unknown }[] }
    | undefined;
  const zoom = option?.dataZoom?.[0];
  if (!zoom) {
    return [0, last];
  }
  const startRaw =
    typeof zoom.startValue === 'number' && Number.isFinite(zoom.startValue)
      ? Math.round(zoom.startValue)
      : typeof zoom.start === 'number' && Number.isFinite(zoom.start)
        ? Math.round((zoom.start / 100) * last)
        : 0;
  const endRaw =
    typeof zoom.endValue === 'number' && Number.isFinite(zoom.endValue)
      ? Math.round(zoom.endValue)
      : typeof zoom.end === 'number' && Number.isFinite(zoom.end)
        ? Math.round((zoom.end / 100) * last)
        : last;
  const start = Math.max(0, Math.min(last, startRaw));
  const end = Math.max(start, Math.min(last, endRaw));
  return [start, end];
}

/** 读取图表当前横向 dataZoom 的起始类目下标，未启用缩放或尚未初始化时返回 0 */
export function readChartZoomStart(chart: { readonly getOption: () => unknown } | null, total: number): number {
  return readChartVisibleSpan(chart, total)[0];
}

interface PixelMeasurableChart {
  readonly getOption: () => unknown;
  readonly convertToPixel?: (finder: { readonly xAxisIndex: number }, value: number) => unknown;
}

/** 根据已渲染图表的真实像素槽距计算当前缩放视窗下的 X 轴防重叠标签布局 */
export function resolveChartXAxisLabelLayout(
  chart: PixelMeasurableChart | null,
  total: number,
  fallbackPlotWidth: number
): XAxisLabelLayout {
  const [startIdx, endIdx] = readChartVisibleSpan(chart, total);
  const visibleCount = Math.max(1, endIdx - startIdx + 1);
  let plotWidth = fallbackPlotWidth;
  if (chart && typeof chart.convertToPixel === 'function' && endIdx > startIdx) {
    const startPx = chart.convertToPixel({ xAxisIndex: 0 }, startIdx);
    const endPx = chart.convertToPixel({ xAxisIndex: 0 }, endIdx);
    if (typeof startPx === 'number' && typeof endPx === 'number' && Number.isFinite(startPx) && Number.isFinite(endPx)) {
      const spanPx = Math.abs(endPx - startPx);
      if (spanPx > 0) {
        plotWidth = (spanPx / (endIdx - startIdx)) * visibleCount;
      }
    }
  }
  return computeXAxisLabelLayout(plotWidth, visibleCount);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function dataIndexOf(params: unknown): number {
  const first = Array.isArray(params) ? (params[0] as unknown) : params;
  if (typeof first === 'object' && first !== null && 'dataIndex' in first) {
    const index = (first as { dataIndex?: unknown }).dataIndex;
    return typeof index === 'number' ? index : -1;
  }
  return -1;
}

/** 统计图表：环形构成图配置 */
export function buildDonutChartOption(items: readonly StatDisplayItem[], supportsArea: boolean): StatChartOption {
  return {
    animationDuration: 320,
    textStyle: { fontFamily: FONT_FAMILY },
    tooltip: {
      ...TOOLTIP_STYLE,
      trigger: 'item',
      formatter: params => {
        const item = items[dataIndexOf(params)];
        if (!item) {
          return '';
        }
        const safeName = escapeHtml(item.name);
        const ratioSuffix =
          item.globalRatio !== undefined
            ? `本类 ${item.ratio}% · 占全部 ${item.globalRatio}%`
            : `${item.ratio}%`;
        const areaRow = supportsArea
          ? `<div>面积：<b>${formatStatDecimal(item.sum, 2)}</b> 公顷（${ratioSuffix}）</div>`
          : '';
        return [
          `<div style="font-weight:600;color:#1F2937;margin-bottom:4px">`,
          `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${item.color};margin-right:6px"></span>`,
          `${safeName}</div>`,
          areaRow,
          `<div>图斑数：<b>${formatStatInt(item.count)}</b> 个（${item.countRatio}%）</div>`
        ].join('');
      }
    },
    series: [
      {
        type: 'pie',
        radius: ['62%', '86%'],
        center: ['50%', '50%'],
        avoidLabelOverlap: false,
        itemStyle: { borderColor: '#FFFFFF', borderWidth: 2, borderRadius: 3 },
        label: { show: false },
        emphasis: { scale: true, scaleSize: 4 },
        data: items.map(item => ({
          name: item.name,
          value: supportsArea ? item.sum : item.count,
          itemStyle: { color: item.color }
        }))
      }
    ]
  };
}

/** 统计图表：图斑数量柱状图（X 轴正向水平不倾斜，分类较多时自动启用横向缩放滑条；全屏态支持柱顶直标数值） */
export function buildOverviewBarOption(
  items: readonly StatDisplayItem[],
  supportsArea: boolean,
  visibleSlots: number,
  startValue = 0,
  plotWidth?: number,
  showValueLabels = false
): StatChartOption {
  const zoomed = items.length > visibleSlots;
  const [zoomStart, zoomEnd] = clampedZoomRange(items.length, visibleSlots, startValue);
  const visibleCount = zoomed ? zoomEnd - zoomStart + 1 : Math.max(1, items.length);
  const labelLayout = computeXAxisLabelLayout(plotWidth ?? visibleCount * 68, visibleCount);
  return {
    animationDuration: 320,
    textStyle: { fontFamily: FONT_FAMILY },
    grid: {
      top: showValueLabels ? 24 : 10,
      right: 10,
      bottom: zoomed ? 26 : 4,
      left: 6,
      outerBoundsMode: 'same'
    },
    dataZoom: zoomed
      ? [
          {
            type: 'slider',
            height: 12,
            bottom: 4,
            borderColor: '#E6EBF3',
            backgroundColor: '#F5F7FB',
            fillerColor: 'rgba(89,126,247,0.2)',
            handleStyle: { color: '#597EF7', borderColor: '#597EF7' },
            moveHandleSize: 0,
            showDetail: false,
            brushSelect: false,
            startValue: zoomStart,
            endValue: zoomEnd
          },
          {
            type: 'inside',
            zoomOnMouseWheel: true,
            moveOnMouseMove: true,
            moveOnMouseWheel: true,
            startValue: zoomStart,
            endValue: zoomEnd
          }
        ]
      : [],
    tooltip: {
      ...TOOLTIP_STYLE,
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(89,126,247,0.06)' } },
      formatter: params => {
        const item = items[dataIndexOf(params)];
        if (!item) {
          return '';
        }
        const safeName = escapeHtml(item.name);
        const ratioSuffix =
          item.globalRatio !== undefined
            ? `本类 ${item.ratio}% · 占全部 ${item.globalRatio}%`
            : `${item.ratio}%`;
        const areaRow = supportsArea
          ? `<div>面积：<b>${formatStatDecimal(item.sum, 2)}</b> 公顷（${ratioSuffix}）</div>`
          : '';
        return [
          `<div style="font-weight:600;color:#1F2937;margin-bottom:4px">`,
          `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${item.color};margin-right:6px"></span>`,
          `${safeName}</div>`,
          `<div>图斑数：<b>${formatStatInt(item.count)}</b> 个（${item.countRatio}%）</div>`,
          areaRow
        ].join('');
      }
    },
    xAxis: {
      type: 'category',
      data: items.map(item => item.name),
      axisLine: { lineStyle: { color: '#E6EBF3' } },
      axisTick: { show: false },
      axisLabel: {
        ...labelLayout,
        rotate: 0,
        color: '#4B5563',
        fontSize: 12,
        overflow: 'truncate'
      }
    },
    yAxis: {
      type: 'value',
      splitNumber: 4,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: '#EDF1F7', type: 'dashed' } },
      axisLabel: { color: '#8A94A6', fontSize: 12, formatter: formatAxisShort }
    },
    series: [
      {
        type: 'bar',
        barMaxWidth: showValueLabels ? 34 : 28,
        label: showValueLabels
          ? {
              show: true,
              position: 'top',
              distance: 4,
              color: '#4B5563',
              fontSize: 12,
              formatter: params => {
                const value = typeof params.value === 'number' ? params.value : Number(params.value);
                return Number.isFinite(value) ? formatAxisShort(value) : '';
              }
            }
          : { show: false },
        data: items.map(item => ({
          value: item.count,
          itemStyle: { color: item.color, borderRadius: [3, 3, 0, 0] }
        })),
        emphasis: {
          focus: 'self',
          itemStyle: { shadowBlur: 8, shadowColor: 'rgba(25,55,110,0.2)' }
        }
      }
    ]
  };
}

function metricDescriptorOf(data: StatAggregateResult, method: StatMethod): MetricDescriptor {
  const maxSum = data.items.reduce((acc, item) => Math.max(acc, item.sum), 0);
  if (method === 'sum') {
    const scaled = formatMeasure(maxSum, data.indicator, data.unit);
    return {
      key: 'sum',
      seriesName: scaled.unit ? `${data.indicatorName} · 求和（${scaled.unit}）` : `${data.indicatorName} · 求和`,
      axisName: scaled.unit,
      unit: scaled.unit,
      scale: scaled.scale,
      color: METHOD_COLORS.sum
    };
  }
  if (method === 'avg') {
    const unit = avgUnitOf(data.unit);
    return {
      key: 'avg',
      seriesName: unit ? `${data.indicatorName} · 均值（${unit}）` : `${data.indicatorName} · 均值`,
      axisName: unit,
      unit,
      scale: 1,
      color: METHOD_COLORS.avg
    };
  }
  return {
    key: 'ratio',
    seriesName: `${data.indicatorName} · 占比（%）`,
    axisName: '%',
    unit: '%',
    scale: 1,
    color: METHOD_COLORS.ratio
  };
}

/** 估算自定义统计单个类目的水平标签槽宽 */
export function customSlotWidthOf(items: readonly StatAggregateItem[]): number {
  const maxLen = items.reduce((acc, item) => Math.max(acc, item.name.length), 4);
  return Math.min(132, Math.max(92, maxLen * 13 + 20));
}

/** 估算多区划对比单个行政区划横轴槽宽 */
export function multiRegionSlotWidthOf(axes: readonly StatAxisItem[]): number {
  const maxLen = axes.reduce((acc, item) => Math.max(acc, item.name.length), 3);
  return Math.min(120, Math.max(78, maxLen * 14 + 28));
}

/** 带折线配色的多区划维度系列 */
export interface ColoredStatSeries {
  readonly item: StatSeriesItem;
  readonly color: string;
}

const REGION_BAR_PRIMARY = '#597EF7';

function regionBarLabelOf(data: StatAggregateResult, method: StatMethod): string {
  if (method === 'avg' && data.indicator !== 'COUNT') {
    return data.unit === '公顷' ? '区划均面积' : '区划整体均值';
  }
  if (data.indicator === 'COUNT') {
    return '区划总数';
  }
  if (data.indicator === 'TBMJ') {
    return '区划总面积';
  }
  return `区划${data.indicatorName}合计`;
}

/**
 * 多区划对比「柱折组合图」配置：
 * - X 轴：所选各行政区划（正向水平防重叠 + 多区划横向 DataZoom）；
 * - 底层柔和柱状图：各行政区划汇总统计值（求和/占比走蓝色右轴，均值与分类折线量级一致共用左轴）；
 * - 上层多折线图：已筛选的维度分类明细（直线防 0 值过冲 + 圆点 + 悬停聚焦单线 + 单行可翻页图例）
 */
export function buildMultiRegionComboChartOption(
  data: StatAggregateResult,
  selectedSeries: readonly ColoredStatSeries[],
  method: StatMethod,
  visibleSlots: number,
  slotWidth: number,
  startValue = 0,
  plotWidth?: number
): StatChartOption {
  const axes = data.xaxis ?? [];
  const regions = data.regions ?? [];
  const zoomed = axes.length > visibleSlots;
  const [zoomStart, zoomEnd] = clampedZoomRange(axes.length, visibleSlots, startValue);
  const visibleCount = zoomed ? zoomEnd - zoomStart + 1 : Math.max(1, axes.length);
  const labelLayout = computeXAxisLabelLayout(plotWidth ?? visibleCount * slotWidth, visibleCount);

  const isDualAxis = method !== 'avg';
  const barSeriesName = regionBarLabelOf(data, method);
  const regBarRawVals = regions.map(region =>
    method === 'avg' && data.indicator !== 'COUNT'
      ? region.totalCount > 0
        ? region.totalSum / region.totalCount
        : 0
      : region.totalSum
  );
  const maxBarRaw = regBarRawVals.reduce((acc, value) => Math.max(acc, value), 0);
  const barMeasure =
    method === 'avg' && data.indicator !== 'COUNT'
      ? { scale: 1, unit: avgUnitOf(data.unit) }
      : formatMeasure(maxBarRaw, data.indicator, data.unit);

  let maxLineRaw = 0;
  for (const { item } of selectedSeries) {
    for (const point of item.values) {
      if (point[method] > maxLineRaw) {
        maxLineRaw = point[method];
      }
    }
  }
  const lineMeasure =
    method === 'ratio'
      ? { scale: 1, unit: '%' }
      : method === 'avg' && data.indicator !== 'COUNT'
        ? { scale: 1, unit: avgUnitOf(data.unit) }
        : formatMeasure(maxLineRaw, data.indicator, data.unit);

  const leftAxisColor = '#8A94A6';
  const rightAxisName = barMeasure.unit ? `汇总(${barMeasure.unit})` : '汇总';
  const yAxis = isDualAxis
    ? [
        {
          type: 'value' as const,
          name: lineMeasure.unit,
          nameGap: 10,
          nameTextStyle: { color: leftAxisColor, fontSize: 12, align: 'left' as const, padding: [0, 0, 0, 0] },
          position: 'left' as const,
          splitNumber: 3,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { lineStyle: { color: '#EDF1F7', type: 'dashed' as const } },
          axisLabel: {
            color: leftAxisColor,
            fontSize: 12,
            formatter: (value: number) => formatStatDecimal(value, method === 'ratio' ? 1 : 2)
          }
        },
        {
          type: 'value' as const,
          name: rightAxisName,
          nameGap: 10,
          nameTextStyle: { color: REGION_BAR_PRIMARY, fontSize: 12, align: 'right' as const, padding: [0, 0, 0, 0] },
          position: 'right' as const,
          splitNumber: 3,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: {
            color: REGION_BAR_PRIMARY,
            fontSize: 12,
            formatter: (value: number) => formatStatDecimal(value, 2)
          }
        }
      ]
    : [
        {
          type: 'value' as const,
          name: lineMeasure.unit,
          nameGap: 10,
          nameTextStyle: { color: leftAxisColor, fontSize: 12, align: 'left' as const, padding: [0, 0, 0, 0] },
          position: 'left' as const,
          splitNumber: 3,
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { lineStyle: { color: '#EDF1F7', type: 'dashed' as const } },
          axisLabel: {
            color: leftAxisColor,
            fontSize: 12,
            formatter: (value: number) => formatStatDecimal(value, 2)
          }
        }
      ];

  const barSeries: BarSeriesOption = {
    name: barSeriesName,
    type: 'bar',
    yAxisIndex: isDualAxis ? 1 : 0,
    z: 1,
    barMaxWidth: 42,
    itemStyle: {
      color: {
        type: 'linear',
        x: 0,
        y: 0,
        x2: 0,
        y2: 1,
        colorStops: [
          { offset: 0, color: 'rgba(89, 126, 247, 0.48)' },
          { offset: 1, color: 'rgba(89, 126, 247, 0.16)' }
        ]
      },
      borderColor: 'rgba(89, 126, 247, 0.68)',
      borderWidth: 1,
      borderRadius: [4, 4, 0, 0]
    },
    emphasis: {
      focus: 'series',
      itemStyle: {
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: 'rgba(89, 126, 247, 0.62)' },
            { offset: 1, color: 'rgba(89, 126, 247, 0.24)' }
          ]
        },
        borderColor: REGION_BAR_PRIMARY,
        borderWidth: 1.5
      }
    },
    data: regBarRawVals.map(value => Number((value / barMeasure.scale).toFixed(6)))
  };

  // 重名分类附加编码区分，防止 ECharts 按同名覆盖折线并在 Tooltip 中错位
  const nameCounts = new Map<string, number>();
  for (const { item } of selectedSeries) {
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  }
  const resolvedSeries = selectedSeries.map((entry, index) => {
    const duplicate = (nameCounts.get(entry.item.name) ?? 0) > 1;
    const displayName = duplicate ? `${entry.item.name} (${entry.item.code || index + 1})` : entry.item.name;
    return { ...entry, displayName };
  });

  const lineSeries: LineSeriesOption[] = resolvedSeries.map(({ item, color, displayName }) => ({
    name: displayName,
    type: 'line',
    yAxisIndex: 0,
    z: 3,
    // 直线连接避免某区划值为 0 时三次样条过冲出现假负值；轻柔白晕保证穿越加深柱体时边缘锐利
    smooth: false,
    symbol: 'circle',
    symbolSize: 6,
    lineStyle: { width: 2.2, color, shadowColor: 'rgba(255, 255, 255, 0.9)', shadowBlur: 3 },
    itemStyle: { color, borderColor: '#FFFFFF', borderWidth: 1.5 },
    emphasis: {
      focus: 'series',
      lineStyle: { width: 3 }
    },
    data: axes.map((_, index) => {
      const point = item.values[index];
      const raw = point ? point[method] : 0;
      return Number((raw / lineMeasure.scale).toFixed(6));
    })
  }));

  const seriesByDisplayName = new Map(resolvedSeries.map(entry => [entry.displayName, entry]));

  return {
    animationDuration: 320,
    textStyle: { fontFamily: FONT_FAMILY },
    legend: {
      type: 'scroll',
      top: 0,
      left: 0,
      right: 8,
      itemWidth: 12,
      itemHeight: 8,
      itemGap: 14,
      pageIconSize: 11,
      pageIconColor: '#597EF7',
      pageIconInactiveColor: '#C7CED9',
      pageTextStyle: { color: '#8A94A6', fontSize: 12 },
      textStyle: { color: '#4B5563', fontSize: 12 }
    },
    tooltip: {
      ...TOOLTIP_STYLE,
      appendToBody: true,
      trigger: 'axis',
      axisPointer: {
        type: 'line',
        lineStyle: { color: '#C9D4FB', width: 1, type: 'dashed' }
      },
      formatter: params => {
        const list = Array.isArray(params) ? params : [params];
        const regionIndex = dataIndexOf(list);
        const axis = axes[regionIndex];
        const region = regions[regionIndex];
        if (!axis || !region) {
          return '';
        }
        const safeRegionName = escapeHtml(axis.name);
        const rows: string[] = [
          `<div style="font-weight:600;color:#1F2937;margin-bottom:5px">${safeRegionName} · ${METHOD_LABELS[method]}</div>`
        ];

        const barVisible = list.some(item => item.seriesType === 'bar');
        if (barVisible) {
          const barRaw = regBarRawVals[regionIndex] ?? 0;
          const barValText =
            method === 'avg' && data.indicator !== 'COUNT'
              ? formatStatDecimal(barRaw, 2)
              : formatStatDecimal(barRaw / barMeasure.scale, 2);
          const barUnitSuffix = barMeasure.unit ? ` ${escapeHtml(barMeasure.unit)}` : '';
          const regShare =
            method !== 'avg' && data.totalSum > 0
              ? ` <span style="color:#8A94A6">(占所选 ${formatStatRatio((region.totalSum / data.totalSum) * 100)})</span>`
              : '';
          rows.push(
            `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 6px;margin-bottom:5px;border-radius:4px;background:#F3F6FF;color:#2F3A4F">` +
              `<span><span style="display:inline-block;width:10px;height:8px;border-radius:2px;background:linear-gradient(180deg,rgba(89,126,247,0.52),rgba(89,126,247,0.18));border:1px solid rgba(89,126,247,0.72);margin-right:6px"></span>${escapeHtml(barSeriesName)}</span>` +
              `<span><b>${barValText}${barUnitSuffix}</b>${regShare}</span>` +
              `</div>`
          );
        }

        const lineEntries = list
          .filter(item => item.seriesType === 'line')
          .map(item => {
            // series[0] 为区域背景柱，折线从 seriesIndex = 1 起与 resolvedSeries 一一对应
            const byIndex =
              typeof item.seriesIndex === 'number' ? resolvedSeries[item.seriesIndex - 1] : undefined;
            const entry =
              byIndex ?? (typeof item.seriesName === 'string' ? seriesByDisplayName.get(item.seriesName) : undefined);
            const point = entry?.item.values[regionIndex];
            return entry && point ? { entry, point } : null;
          })
          .filter(
            (item): item is { readonly entry: (typeof resolvedSeries)[number]; readonly point: StatAggregateItem } =>
              item !== null
          )
          .toSorted((a, b) => b.point[method] - a.point[method]);

        for (const { entry, point } of lineEntries) {
          const valText =
            method === 'ratio'
              ? `${formatStatDecimal(point.ratio, 2)}%`
              : method === 'avg' && data.indicator !== 'COUNT'
                ? `${formatStatDecimal(point.avg, 2)}${lineMeasure.unit ? ` ${escapeHtml(lineMeasure.unit)}` : ''}`
                : `${formatStatDecimal(point.sum / lineMeasure.scale, 2)}${lineMeasure.unit ? ` ${escapeHtml(lineMeasure.unit)}` : ''}`;
          const shareSub =
            method === 'ratio'
              ? ''
              : ` <span style="color:#8A94A6">(${formatStatRatio(point.ratio)})</span>`;
          rows.push(
            `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:2px">` +
              `<span style="color:#4B5563"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${entry.color};margin-right:6px"></span>${escapeHtml(entry.displayName)}</span>` +
              `<span style="color:#1F2937"><b>${valText}</b>${shareSub}</span>` +
              `</div>`
          );
        }

        return rows.join('');
      }
    },
    grid: {
      top: 46,
      left: 14,
      right: isDualAxis ? 16 : 14,
      bottom: zoomed ? 26 : 6,
      outerBoundsMode: 'same'
    },
    dataZoom: zoomed
      ? [
          {
            type: 'slider',
            height: 14,
            bottom: 4,
            borderColor: '#E6EBF3',
            backgroundColor: '#F5F7FB',
            fillerColor: 'rgba(89,126,247,0.2)',
            handleStyle: { color: '#597EF7', borderColor: '#597EF7' },
            moveHandleSize: 0,
            showDetail: false,
            brushSelect: false,
            startValue: zoomStart,
            endValue: zoomEnd
          },
          {
            type: 'inside',
            zoomOnMouseWheel: true,
            moveOnMouseMove: true,
            moveOnMouseWheel: true,
            startValue: zoomStart,
            endValue: zoomEnd
          }
        ]
      : [],
    xAxis: {
      type: 'category',
      boundaryGap: true,
      data: axes.map(axis => axis.name),
      axisLine: { lineStyle: { color: '#E6EBF3' } },
      axisTick: { show: false },
      axisLabel: {
        ...labelLayout,
        rotate: 0,
        color: '#4B5563',
        fontSize: 12,
        overflow: 'truncate'
      }
    },
    yAxis,
    series: [barSeries, ...lineSeries]
  };
}

/** 自定义统计：单/双纵轴柱状图或折线图配置（纵坐标展示派生指标单位，X 轴水平 + DataZoom） */
export function buildCustomChartOption(
  data: StatAggregateResult,
  items: readonly StatAggregateItem[],
  methods: readonly StatMethod[],
  chartType: CustomChartType,
  visibleSlots: number,
  slotWidth: number,
  startValue = 0,
  plotWidth?: number
): StatChartOption {
  const descriptors = methods.map(method => metricDescriptorOf(data, method));
  const zoomed = items.length > visibleSlots;
  const [zoomStart, zoomEnd] = clampedZoomRange(items.length, visibleSlots, startValue);
  const visibleCount = zoomed ? zoomEnd - zoomStart + 1 : Math.max(1, items.length);
  const labelLayout = computeXAxisLabelLayout(plotWidth ?? visibleCount * slotWidth, visibleCount);
  const isLine = chartType === 'line';

  const isDualAxis = descriptors.length > 1;
  const yAxis = descriptors.map((desc, index) => {
    // 双纵轴时左右纵轴单位与刻度均跟随各自系列颜色，单纵轴保持中性灰避免视觉过噪
    const axisColor = isDualAxis ? desc.color : '#8A94A6';
    return {
      type: 'value' as const,
      name: desc.axisName,
      nameGap: 10,
      nameTextStyle: {
        color: axisColor,
        fontSize: 12,
        align: index === 0 ? ('left' as const) : ('right' as const),
        padding: [0, 0, 0, 0]
      },
      position: index === 0 ? ('left' as const) : ('right' as const),
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: index === 0 ? { lineStyle: { color: '#EDF1F7', type: 'dashed' as const } } : { show: false },
      axisLabel: {
        color: axisColor,
        fontSize: 12,
        formatter: (value: number) => formatStatDecimal(value, desc.unit === '%' ? 1 : 2)
      }
    };
  });

  const series: (BarSeriesOption | LineSeriesOption)[] = descriptors.map((desc, index) => {
    // 保留 6 位小数避免大区域按万公顷/万个换算时小类目被提前截断为 0，展示精度交由坐标轴与提示控制
    const values = items.map(item => Number((item[desc.key] / desc.scale).toFixed(6)));
    if (isLine) {
      return {
        name: desc.seriesName,
        type: 'line',
        yAxisIndex: index,
        smooth: true,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 2.5, color: desc.color },
        itemStyle: { color: desc.color },
        data: values
      };
    }
    return {
      name: desc.seriesName,
      type: 'bar',
      yAxisIndex: index,
      barMaxWidth: 28,
      barGap: '18%',
      itemStyle: { color: desc.color, borderRadius: [4, 4, 0, 0] },
      data: values
    };
  });

  return {
    animationDuration: 320,
    textStyle: { fontFamily: FONT_FAMILY },
    legend: {
      top: 0,
      left: 0,
      icon: 'roundRect',
      itemWidth: 10,
      itemHeight: isLine ? 3 : 10,
      itemGap: 18,
      textStyle: { color: '#4B5563', fontSize: 12 }
    },
    tooltip: {
      ...TOOLTIP_STYLE,
      trigger: 'axis',
      axisPointer: {
        type: isLine ? 'line' : 'shadow',
        shadowStyle: { color: 'rgba(89,126,247,0.06)' }
      },
      formatter: params => {
        const item = items[dataIndexOf(params)];
        if (!item) {
          return '';
        }
        const safeName = escapeHtml(item.name);
        const safeCode = item.code && item.code !== item.name ? ` <span style="color:#8A94A6">(${escapeHtml(item.code)})</span>` : '';
        const rows = [
          `<div style="font-weight:600;color:#1F2937;margin-bottom:4px">${safeName}${safeCode}</div>`,
          `<div>图斑数量：<b>${formatStatInt(item.count)}</b> 个</div>`
        ];
        if (data.indicator !== 'COUNT') {
          const safeIndName = escapeHtml(data.indicatorName);
          const sumUnit = data.unit ? ` ${escapeHtml(data.unit)}` : '';
          const avgUnit = avgUnitOf(data.unit);
          const avgUnitSuffix = avgUnit ? ` ${escapeHtml(avgUnit)}` : '';
          rows.push(`<div>${safeIndName} · 求和：<b>${formatStatDecimal(item.sum, 2)}</b>${sumUnit}</div>`);
          rows.push(`<div>${safeIndName} · 均值：<b>${formatStatDecimal(item.avg, 2)}</b>${avgUnitSuffix}</div>`);
        }
        rows.push(`<div>占比：<b>${formatStatDecimal(item.ratio, 2)}%</b></div>`);
        return rows.join('');
      }
    },
    grid: {
      top: 46,
      left: 14,
      right: descriptors.length > 1 ? 16 : 14,
      bottom: zoomed ? 26 : 6,
      outerBoundsMode: 'same'
    },
    dataZoom: zoomed
      ? [
          {
            type: 'slider',
            height: 14,
            bottom: 4,
            borderColor: '#E6EBF3',
            backgroundColor: '#F5F7FB',
            fillerColor: 'rgba(89,126,247,0.2)',
            handleStyle: { color: '#597EF7', borderColor: '#597EF7' },
            moveHandleSize: 0,
            showDetail: false,
            brushSelect: false,
            startValue: zoomStart,
            endValue: zoomEnd
          },
          {
            type: 'inside',
            zoomOnMouseWheel: true,
            moveOnMouseMove: true,
            moveOnMouseWheel: true,
            startValue: zoomStart,
            endValue: zoomEnd
          }
        ]
      : [],
    xAxis: {
      type: 'category',
      data: items.map(item => item.name),
      axisLine: { lineStyle: { color: '#E6EBF3' } },
      axisTick: { show: false },
      axisLabel: {
        ...labelLayout,
        rotate: 0,
        color: '#4B5563',
        fontSize: 12,
        overflow: 'truncate'
      }
    },
    yAxis,
    series
  };
}
