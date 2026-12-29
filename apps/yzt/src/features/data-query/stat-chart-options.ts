import type { BarSeriesOption, LineSeriesOption, PieSeriesOption } from 'echarts/charts';
import type {
  DataZoomComponentOption,
  GridComponentOption,
  LegendComponentOption,
  TooltipComponentOption
} from 'echarts/components';
import type { ComposeOption } from 'echarts/core';
import type { StatAggregateItem, StatAggregateResult, StatMethod } from './stat-api';
import {
  avgUnitOf,
  formatAxisShort,
  formatMeasure,
  formatStatDecimal,
  formatStatInt,
  METHOD_COLORS,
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
        const areaRow = supportsArea
          ? `<div>面积：<b>${formatStatDecimal(item.sum, 2)}</b> 公顷（${item.ratio}%）</div>`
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
        const areaRow = supportsArea
          ? `<div>面积：<b>${formatStatDecimal(item.sum, 2)}</b> 公顷（${item.ratio}%）</div>`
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
