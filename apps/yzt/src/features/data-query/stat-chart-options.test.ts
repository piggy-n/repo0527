// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { StatAggregateResult } from './stat-api';
import {
  buildCustomChartOption,
  buildOverviewBarOption,
  computeVisibleSlots,
  computeXAxisLabelLayout,
  customSlotWidthOf,
  readChartVisibleSpan,
  readChartZoomStart,
  resolveChartXAxisLabelLayout
} from './stat-chart-options';
import type { StatDisplayItem } from './stat-model';

const DISPLAY_ITEMS: readonly StatDisplayItem[] = Array.from({ length: 10 }, (_, index) => ({
  code: `0${index}`,
  name: `地类类别${index}`,
  color: '#597EF7',
  count: 1000 * (10 - index),
  sum: 500 * (10 - index),
  avg: 0.5,
  ratio: 10,
  countRatio: 10
}));

const AGGREGATE_RESULT: StatAggregateResult = {
  layerCode: 'bgdc_dltb_2025',
  property: 'BGDC_DLTB',
  year: 2025,
  xzqdm: '320000',
  dimension: 'QSXZ',
  dimensionName: '权属性质',
  indicator: 'TBMJ',
  indicatorName: '图斑面积',
  unit: '公顷',
  categoryCount: 8,
  totalCount: 100_000,
  totalSum: 500_000,
  avgPerCategory: 62_500,
  maxName: '集体土地所有权',
  maxSum: 300_000,
  maxRatio: 60,
  minName: '其他',
  minSum: 100,
  minRatio: 0.02,
  overview: '概况',
  items: Array.from({ length: 8 }, (_, index) => ({
    code: `${index}`,
    name: `权属类别名称${index}`,
    count: 10_000,
    sum: 50_000 - index * 5000,
    avg: 0.5 + index * 0.1,
    ratio: 12.5
  }))
};

describe('stat-chart-options 图表配置', () => {
  it('统计图表柱状图始终保持水平 X 轴（rotate: 0），分类超出可见槽位时启用横向 DataZoom', () => {
    const option = buildOverviewBarOption(DISPLAY_ITEMS, true, 4);
    const xAxis = option.xAxis as { axisLabel?: { rotate?: number } };
    expect(xAxis.axisLabel?.rotate).toBe(0);
    expect(Array.isArray(option.dataZoom) && option.dataZoom.length).toBe(2);

    const compact = buildOverviewBarOption(DISPLAY_ITEMS.slice(0, 3), true, 4);
    expect(compact.dataZoom).toStrictEqual([]);
  });

  it('自定义统计图表双计算方法生成双纵轴与派生单位，且 X 轴正向水平不倾斜', () => {
    const slotWidth = customSlotWidthOf(AGGREGATE_RESULT.items);
    const visible = computeVisibleSlots(600, slotWidth, 6);
    const option = buildCustomChartOption(
      AGGREGATE_RESULT,
      AGGREGATE_RESULT.items,
      ['sum', 'avg'],
      'bar',
      visible,
      slotWidth
    );
    const yAxes = option.yAxis as readonly {
      name?: string;
      position?: string;
      nameTextStyle?: { color?: string };
      axisLabel?: { color?: string };
    }[];
    expect(yAxes).toHaveLength(2);
    expect(yAxes[0]).toMatchObject({
      name: '万公顷',
      position: 'left',
      nameTextStyle: { color: '#597EF7' },
      axisLabel: { color: '#597EF7' }
    });
    expect(yAxes[1]).toMatchObject({
      name: '公顷/个',
      position: 'right',
      nameTextStyle: { color: '#F0A020' },
      axisLabel: { color: '#F0A020' }
    });
    const xAxis = option.xAxis as { axisLabel?: { rotate?: number } };
    expect(xAxis.axisLabel?.rotate).toBe(0);
    expect(Array.isArray(option.dataZoom) && option.dataZoom.length).toBe(2);

    // 任意双轴组合（如均值 + 占比）两侧纵轴均跟随对应系列色；单纵轴保持中性灰
    const avgRatioOption = buildCustomChartOption(
      AGGREGATE_RESULT,
      AGGREGATE_RESULT.items,
      ['avg', 'ratio'],
      'line',
      visible,
      slotWidth
    );
    const avgRatioAxes = avgRatioOption.yAxis as readonly {
      nameTextStyle?: { color?: string };
      axisLabel?: { color?: string };
    }[];
    expect(avgRatioAxes[0]).toMatchObject({ nameTextStyle: { color: '#F0A020' }, axisLabel: { color: '#F0A020' } });
    expect(avgRatioAxes[1]).toMatchObject({ nameTextStyle: { color: '#1F9D57' }, axisLabel: { color: '#1F9D57' } });

    const singleOption = buildCustomChartOption(
      AGGREGATE_RESULT,
      AGGREGATE_RESULT.items,
      ['sum'],
      'bar',
      visible,
      slotWidth
    );
    const singleAxes = singleOption.yAxis as readonly {
      nameTextStyle?: { color?: string };
      axisLabel?: { color?: string };
    }[];
    expect(singleAxes[0]).toMatchObject({ nameTextStyle: { color: '#8A94A6' }, axisLabel: { color: '#8A94A6' } });
  });

  it('折线图模式生成 smooth line 系列', () => {
    const option = buildCustomChartOption(AGGREGATE_RESULT, AGGREGATE_RESULT.items, ['ratio'], 'line', 10, 100);
    const series = option.series as readonly { type?: string; name?: string }[];
    expect(series).toHaveLength(1);
    expect(series[0]).toMatchObject({ type: 'line', name: '图斑面积 · 占比（%）' });
  });

  it('大区域换算为万公顷时保留小类目的非零精度，不把小于 50 公顷的类目抹零', () => {
    const items = [
      { code: '01', name: '大类', count: 1000, sum: 25_000, avg: 25, ratio: 99.9 },
      { code: '02', name: '小面积类', count: 5, sum: 25, avg: 5, ratio: 0.1 }
    ];
    const option = buildCustomChartOption(
      { ...AGGREGATE_RESULT, items },
      items,
      ['sum'],
      'bar',
      6,
      100
    );
    const series = option.series as readonly { data?: readonly number[] }[];
    expect(series[0]?.data).toStrictEqual([2.5, 0.0025]);
  });

  it('支持透传并夹紧 dataZoom 起始视窗下标，readChartZoomStart 兼容 startValue 与百分比回退', () => {
    const barOption = buildOverviewBarOption(DISPLAY_ITEMS, true, 4, 8);
    const barZoom = barOption.dataZoom as readonly { startValue?: number; endValue?: number }[];
    expect(barZoom[0]).toMatchObject({ startValue: 6, endValue: 9 });
    expect(barZoom[1]).toMatchObject({ startValue: 6, endValue: 9 });

    const customOption = buildCustomChartOption(AGGREGATE_RESULT, AGGREGATE_RESULT.items, ['sum'], 'bar', 4, 100, 3);
    const customZoom = customOption.dataZoom as readonly { startValue?: number; endValue?: number }[];
    expect(customZoom[0]).toMatchObject({ startValue: 3, endValue: 6 });
    expect(customZoom[1]).toMatchObject({ startValue: 3, endValue: 6 });

    expect(readChartZoomStart({ getOption: () => ({ dataZoom: [{ startValue: 5 }] }) }, 10)).toBe(5);
    expect(readChartZoomStart({ getOption: () => ({ dataZoom: [{ start: 50 }] }) }, 11)).toBe(5);
    expect(readChartZoomStart(null, 10)).toBe(0);
  });

  it('按单柱可用宽度动态截断 X 轴标签并在过密（如全部 58 项展开）时自动步长抽稀避免重叠', () => {
    // 单柱宽裕：每柱展示并按可用宽度截断
    expect(computeXAxisLabelLayout(800, 5)).toStrictEqual({
      width: 152,
      interval: 0,
      ellipsis: '...',
      hideOverlap: true
    });

    // 刚好容纳 1 字 + ...（slotWidth = 36.36px）：仍每柱展示不重叠
    expect(computeXAxisLabelLayout(800, 22)).toStrictEqual({
      width: 28,
      interval: 0,
      ellipsis: '...',
      hideOverlap: true
    });

    // 58 个分类全部展开到 860px（单柱 14.8px）：自动按步长抽稀并计算每段可用宽
    const dense = computeXAxisLabelLayout(860, 58);
    expect(dense.interval).toBe(2);
    expect(dense.width).toBe(36);
    expect(dense.ellipsis).toBe('...');
    expect(dense.hideOverlap).toBe(true);

    // 读取百分比缩放区间并结合 convertToPixel 推算真实像素槽距
    const fakeZoomedChart = {
      getOption: () => ({ dataZoom: [{ start: 0, end: 100 }] }),
      convertToPixel: (_finder: { readonly xAxisIndex: number }, value: number) => 60 + value * 14
    };
    expect(readChartVisibleSpan(fakeZoomedChart, 58)).toStrictEqual([0, 57]);
    const resolved = resolveChartXAxisLabelLayout(fakeZoomedChart, 58, 900);
    expect(resolved.interval).toBe(2);
    expect(resolved.width).toBe(34);
    expect(resolved.hideOverlap).toBe(true);
  });

  it('动态非 TBMJ 指标按真实指标名与单位生成坐标轴、图例与提示，无单位时不显示空括号', () => {
    const areaDynamic = buildCustomChartOption(
      { ...AGGREGATE_RESULT, indicator: 'DCMJ', indicatorName: '调查面积', unit: '公顷' },
      AGGREGATE_RESULT.items,
      ['sum', 'avg'],
      'bar',
      8,
      100
    );
    const areaSeries = areaDynamic.series as readonly { name?: string }[];
    expect(areaSeries.map(s => s.name)).toStrictEqual(['调查面积 · 求和（万公顷）', '调查面积 · 均值（公顷/个）']);
    const areaTooltip = (areaDynamic.tooltip as { formatter?: (params: unknown) => string }).formatter?.([
      { dataIndex: 0 }
    ]);
    expect(areaTooltip).toContain('调查面积 · 求和');
    expect(areaTooltip).toContain('公顷/个');

    const unitless = buildCustomChartOption(
      {
        ...AGGREGATE_RESULT,
        indicator: 'KCXS',
        indicatorName: '扣除地类系数',
        unit: '',
        items: [{ code: '1', name: '≤2°', count: 100, sum: 12.5, avg: 0.13, ratio: 100 }]
      },
      [{ code: '1', name: '≤2°', count: 100, sum: 12.5, avg: 0.13, ratio: 100 }],
      ['sum', 'avg'],
      'bar',
      8,
      100
    );
    const unitlessSeries = unitless.series as readonly { name?: string }[];
    const unitlessAxes = unitless.yAxis as readonly { name?: string }[];
    expect(unitlessSeries.map(s => s.name)).toStrictEqual(['扣除地类系数 · 求和', '扣除地类系数 · 均值']);
    expect(unitlessAxes.map(a => a.name)).toStrictEqual(['', '']);
    const unitlessTooltip = (unitless.tooltip as { formatter?: (params: unknown) => string }).formatter?.([
      { dataIndex: 0 }
    ]);
    expect(unitlessTooltip).toContain('扣除地类系数 · 求和');
    expect(unitlessTooltip).not.toContain('（）');
    expect(unitlessTooltip).not.toContain('/个');
  });
});
