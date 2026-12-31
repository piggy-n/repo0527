import { mount } from '@vue/test-utils';
import { ElOption, ElSelect } from 'element-plus';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, nextTick, ref, shallowRef } from 'vue';
import { required } from '@/shared/testing/required';
import type { ResultStatistics, StatTopN, StatViewState } from '../composables/useResultStatistics';
import type { StatAggregateResult, StatIndicator, StatMethod } from '../stat-api';
import type { CustomRegionScope } from '../stat-region';
import { CustomStatView } from './CustomStatView';
import { RegionLevelSelect } from './RegionLevelSelect';

interface FakeChart {
  readonly dom: HTMLElement;
  readonly options: unknown[];
  zoomStart: number;
  zoomEnd: number | undefined;
  readonly listeners: Map<string, () => void>;
  readonly setOption: ReturnType<typeof vi.fn<(option: unknown) => void>>;
  readonly resize: ReturnType<typeof vi.fn<() => void>>;
  readonly dispose: ReturnType<typeof vi.fn<() => void>>;
  readonly getDom: () => HTMLElement;
  readonly getOption: () => unknown;
  readonly getDataURL: ReturnType<typeof vi.fn<() => string>>;
  readonly on: ReturnType<typeof vi.fn<(event: string, handler: () => void) => void>>;
}

const charts = vi.hoisted((): FakeChart[] => []);
vi.mock('../stat-chart-runtime', () => ({
  createStatChart: (dom: HTMLElement) => {
    const listeners = new Map<string, () => void>();
    const chart: FakeChart = {
      dom,
      options: [],
      zoomStart: 0,
      zoomEnd: undefined,
      listeners,
      setOption: vi.fn<(option: unknown) => void>(option => {
        chart.options.push(option);
      }),
      resize: vi.fn<() => void>(),
      dispose: vi.fn<() => void>(),
      getDom: () => dom,
      getOption: () => ({
        dataZoom: [
          chart.zoomEnd === undefined
            ? { startValue: chart.zoomStart }
            : { startValue: chart.zoomStart, endValue: chart.zoomEnd }
        ]
      }),
      getDataURL: vi.fn<() => string>(() => 'data:image/png;base64,'),
      on: vi.fn<(event: string, handler: () => void) => void>((event, handler) => {
        listeners.set(event, handler);
      })
    };
    charts.push(chart);
    return chart;
  }
}));

const observed = new Map<Element, () => void>();
class ResizeObserverStub {
  readonly #callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.#callback = callback;
  }
  observe(target: Element) {
    observed.set(target, () => {
      this.#callback([{ target } as unknown as ResizeObserverEntry], this);
    });
  }
  unobserve() {}
  disconnect() {}
}

function buildManyItemsResult(): StatAggregateResult {
  // 后端固定按 sum 降序返回；第 17 项 sum 很小但均面积最高（4.44）
  const items = Array.from({ length: 18 }, (_, index) => ({
    code: `c${index}`,
    name: index === 16 ? '湖泊水面' : `地类${index}`,
    count: index === 16 ? 2 : 100,
    sum: 1000 - index * 50,
    avg: index === 16 ? 4.44 : Number((0.5 + (index % 3) * 0.1).toFixed(2)),
    ratio: Number((10 - index * 0.5).toFixed(2))
  }));
  return {
    layerCode: 'bgdc_dltb_2022',
    property: 'BGDC_DLTB',
    year: 2022,
    xzqdm: '320102',
    dimension: 'DLMC',
    dimensionName: '地类名称',
    indicator: 'TBMJ',
    indicatorName: '图斑面积',
    unit: '公顷',
    categoryCount: 18,
    totalCount: 1702,
    totalSum: 10_350,
    avgPerCategory: 575,
    maxName: '地类0',
    maxSum: 1000,
    maxRatio: 10,
    minName: '地类17',
    minSum: 150,
    minRatio: 1.5,
    overview: '概况',
    items
  };
}

interface MakeStatsOverrides {
  readonly state?: StatViewState;
  readonly indicators?: readonly StatIndicator[];
  readonly customRegionScope?: CustomRegionScope;
  readonly customRegions?: readonly string[];
  readonly selectedSeries?: readonly string[] | null;
  readonly canResetCustom?: boolean;
  readonly customFetching?: boolean;
  readonly customRunId?: number;
  readonly setCustomRegions?: (codes: readonly string[]) => void;
  readonly startCustomStat?: () => void;
  readonly cancelCustomStat?: () => void;
  readonly cancelOverviewStat?: () => boolean;
  readonly resetCustom?: () => void;
  readonly exportReport?: () => Promise<boolean>;
}

const DEFAULT_SCOPE: CustomRegionScope = {
  kind: 'selectable',
  baseCode: '320000',
  baseName: '江苏省',
  levelMode: 'two-level',
  options: [
    {
      value: '320100',
      label: '南京市',
      children: [
        { value: '320102', label: '玄武区' },
        { value: '320104', label: '秦淮区' },
        { value: '320105', label: '建邺区' }
      ]
    },
    {
      value: '320200',
      label: '无锡市',
      children: [{ value: '320205', label: '锡山区' }]
    }
  ],
  cityCodes: new Set(['320100', '320200']),
  districtCodes: new Set(['320102', '320104', '320105', '320205']),
  allowedCodes: new Set(['320100', '320200', '320102', '320104', '320105', '320205']),
  codeToName: new Map([
    ['320100', '南京市'],
    ['320200', '无锡市'],
    ['320102', '玄武区'],
    ['320104', '秦淮区'],
    ['320105', '建邺区'],
    ['320205', '锡山区']
  ]),
  placeholder: '全部（江苏省）'
};

function makeStats(
  data: StatAggregateResult,
  initialMethods: readonly StatMethod[],
  initialTopN: StatTopN,
  overrides: MakeStatsOverrides = {}
) {
  const customState = shallowRef<StatViewState>(overrides.state ?? { kind: 'ready', data });
  const customFetching = ref(overrides.customFetching ?? false);
  const customRunId = ref(overrides.customRunId ?? 0);
  const methods = ref<readonly StatMethod[]>(initialMethods);
  const appliedMethods = ref<readonly StatMethod[]>(initialMethods);
  const topN = ref<StatTopN>(initialTopN);
  const overviewCollapsed = ref(false);
  const customRegions = ref<readonly string[]>(overrides.customRegions ?? []);
  const selectedSeries = shallowRef<readonly string[] | null>(overrides.selectedSeries ?? null);
  const canResetCustom = ref(overrides.canResetCustom ?? false);
  const resetCustom = vi.fn<() => void>(overrides.resetCustom ?? (() => undefined));
  const exportReport = vi.fn<() => Promise<boolean>>(overrides.exportReport ?? (async () => true));
  const setCustomRegions = vi.fn<(codes: readonly string[]) => void>(
    overrides.setCustomRegions ??
      (codes => {
        customRegions.value = codes;
      })
  );
  const startCustomStat = vi.fn<() => void>(
    overrides.startCustomStat ??
      (() => {
        appliedMethods.value = [...methods.value];
        customRunId.value += 1;
      })
  );
  const cancelCustomStat = vi.fn<() => void>(overrides.cancelCustomStat ?? (() => undefined));
  const cancelOverviewStat = vi.fn<() => boolean>(overrides.cancelOverviewStat ?? (() => true));
  const stats: ResultStatistics = {
    isLanduse: computed(() => true),
    supportsArea: computed(() => true),
    overviewFields: computed(() => []),
    overviewDimension: computed(() => null),
    selectableFields: computed(() => [
      { code: 'DLMC', name: '地类名称', fieldType: 'Char', selectable: true, dict: null }
    ]),
    indicators: computed(
      () =>
        overrides.indicators ?? [
          { code: 'TBMJ', name: '图斑面积', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }
        ]
    ),
    landuseLevel: computed(() => 'primary'),
    dimension: computed(() => 'DLMC'),
    indicator: computed(() => (overrides.indicators && overrides.indicators.length === 0 ? null : 'TBMJ')),
    methods: computed(() => methods.value),
    appliedMethods: computed(() => appliedMethods.value),
    chartType: computed(() => 'bar'),
    topN: computed(() => topN.value),
    customRegionScope: computed(() => overrides.customRegionScope ?? DEFAULT_SCOPE),
    customRegions: computed(() => customRegions.value),
    isMultiRegionDraft: computed(() => customRegions.value.length >= 2),
    selectedSeries: computed(() => selectedSeries.value),
    canResetCustom: computed(() => canResetCustom.value),
    overviewCollapsed,
    overviewState: computed(() => ({ kind: 'loading' })),
    overviewFetching: computed(() => false),
    overviewRunId: computed(() => 0),
    customState: computed(() => customState.value),
    customFetching: computed(() => customFetching.value),
    customRunId: computed(() => customRunId.value),
    exportingReport: ref(false),
    setLanduseLevel: () => undefined,
    setOverviewDimension: () => undefined,
    setDimension: () => undefined,
    setIndicator: () => undefined,
    toggleMethod: () => undefined,
    setChartType: () => undefined,
    setTopN: next => {
      topN.value = next;
    },
    setCustomRegions,
    setSelectedSeries: codes => {
      selectedSeries.value = codes;
    },
    startCustomStat,
    cancelCustomStat,
    cancelOverviewStat,
    resetCustom,
    setOverviewCollapsed: next => {
      overviewCollapsed.value = next;
    },
    retry: () => undefined,
    exportReport
  };
  return {
    stats,
    customState,
    customFetching,
    customRunId,
    overviewCollapsed,
    resetCustom,
    setCustomRegions,
    selectedSeries,
    startCustomStat,
    cancelCustomStat,
    cancelOverviewStat,
    exportReport,
    canResetCustom
  };
}

afterEach(() => {
  charts.length = 0;
  observed.clear();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('CustomStatView', () => {
  it('仅选均值且截断为前 15 项时，先按 avg 降序排列再截取，不丢弃高均面积地类', async () => {
    const { stats } = makeStats(buildManyItemsResult(), ['avg'], '15');
    mount(CustomStatView, { props: { stats } });
    await nextTick();

    const chart = charts[0];
    expect(chart).toBeDefined();
    const option = chart?.options.at(-1) as { xAxis?: { data?: readonly string[] } };
    expect(option.xAxis?.data).toHaveLength(15);
    expect(option.xAxis?.data?.[0]).toBe('湖泊水面');
  });

  it('收起统计概况时不触发全量重绘重置 dataZoom，容器宽度变化时保留已滚动视窗位置', async () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    const { stats } = makeStats(buildManyItemsResult(), ['sum'], 'all');
    const wrapper = mount(CustomStatView, { props: { stats } });
    await nextTick();

    const chart = required(charts[0], '自定义统计图表实例');
    const callsAfterMount = chart.setOption.mock.calls.length;
    chart.zoomStart = 8;

    // 收起概况仅改变容器高度：不重跑 setOption，横滚视窗不被重置
    await wrapper.get('[data-overview-toggle]').trigger('click');
    await nextTick();
    observed.get(chart.dom)?.();
    expect(chart.setOption).toHaveBeenCalledTimes(callsAfterMount);
    expect(chart.resize).toHaveBeenCalled();

    // 容器宽度变化导致可见柱数变化：重建配置但保留 startValue = 8
    Object.defineProperty(chart.dom, 'clientWidth', { configurable: true, value: 860 });
    observed.get(chart.dom)?.();
    const fullOption = chart.options
      .toReversed()
      .find(item => typeof item === 'object' && item !== null && 'dataZoom' in item) as
      | { dataZoom?: readonly { startValue?: number; endValue?: number }[] }
      | undefined;
    expect(fullOption?.dataZoom?.[0]?.startValue).toBe(8);
  });

  it('切换至全部多分类并拉宽 DataZoom 视窗时，动态更新 X 轴截断宽度与抽稀步长避免重叠', async () => {
    const items58 = Array.from({ length: 58 }, (_, index) => ({
      code: `c${index}`,
      name: `较长地类分类名称${index}`,
      count: 100 - index,
      sum: 1000 - index * 10,
      avg: 10,
      ratio: Number((100 / 58).toFixed(2))
    }));
    const data58: StatAggregateResult = {
      ...buildManyItemsResult(),
      categoryCount: 58,
      items: items58
    };
    const { stats } = makeStats(data58, ['sum', 'avg'], 'all');
    mount(CustomStatView, { props: { stats } });
    await nextTick();

    const chart = required(charts[0], '自定义统计图表实例');
    Object.defineProperty(chart.dom, 'clientWidth', { configurable: true, value: 960 });
    chart.zoomStart = 0;
    chart.zoomEnd = 57;

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    chart.listeners.get('datazoom')?.();
    for (const cb of rafCallbacks) {
      cb(0);
    }

    const lastPatch = chart.options.at(-1) as {
      xAxis?: { axisLabel?: { width?: number; interval?: number; ellipsis?: string; hideOverlap?: boolean } };
    };
    expect(lastPatch.xAxis?.axisLabel).toMatchObject({
      ellipsis: '...',
      hideOverlap: true
    });
    expect(lastPatch.xAxis?.axisLabel?.interval).toBeGreaterThan(0);
    expect(lastPatch.xAxis?.axisLabel?.width).toBeGreaterThanOrEqual(28);
  });

  it('未开始时下方干净留白（无空态提示卡片与骨架屏）；使用同级多选区划器；开始统计按钮纯文字无图标', async () => {
    const { stats, resetCustom, setCustomRegions, startCustomStat, canResetCustom } = makeStats(
      buildManyItemsResult(),
      ['sum'],
      '15',
      { state: { kind: 'idle' } }
    );
    const wrapper = mount(CustomStatView, { props: { stats } });
    await nextTick();

    const text = wrapper.text();
    expect(text).toContain('统计配置');
    expect(text).toContain('行政区划');
    expect(text).toContain('重置');
    expect(text).not.toContain('二次筛选');
    expect(text).not.toContain('二次统计');
    expect(text).not.toContain('配置完成后点击');
    expect(wrapper.find('[data-stat-skeleton]').exists()).toBe(false);
    expect(wrapper.find('[data-stat-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-custom-stat-idle]').exists()).toBe(true);
    expect(wrapper.find('[data-stat-overview]').exists()).toBe(false);

    // 「开始统计」纯文字主按钮，不附带图标
    const startBtn = wrapper.get('[data-custom-stat-start]');
    expect(startBtn.text().trim()).toBe('开始统计');
    expect(startBtn.find('svg').exists()).toBe(false);

    // 使用同级多选行政区划器 RegionLevelSelect
    const regionSelect = wrapper.findComponent(RegionLevelSelect);
    expect(regionSelect.exists()).toBe(true);
    regionSelect.vm.$emit('update:modelValue', ['320100', '320200']);
    await nextTick();
    expect(setCustomRegions).toHaveBeenLastCalledWith(['320100', '320200']);

    const resetBtn = wrapper.get('[data-custom-stat-reset]');
    expect(resetBtn.attributes('disabled')).toBeDefined();
    canResetCustom.value = true;
    await nextTick();
    expect(resetBtn.attributes('disabled')).toBeUndefined();
    await resetBtn.trigger('click');
    expect(resetCustom).toHaveBeenCalledTimes(1);

    await startBtn.trigger('click');
    expect(startCustomStat).toHaveBeenCalledTimes(1);
  });

  it('点击开始统计走常驻 DOM 4 阶段统一 Loading 过渡，且加载期间统一禁用全部配置控件，跨阶段不重建卡片', async () => {
    vi.useFakeTimers();
    const data = buildManyItemsResult();
    const { stats, customState, customFetching, customRunId } = makeStats(data, ['sum', 'avg'], '15', {
      state: { kind: 'idle' },
      canResetCustom: true,
      startCustomStat: () => {
        customFetching.value = true;
        customState.value = { kind: 'loading' };
        customRunId.value += 1;
      }
    });
    const wrapper = mount(CustomStatView, { props: { stats, targetKey: 'bgdc_dltb_2022' } });
    await nextTick();

    // 点击开始统计：立即进入阶段 1（准备条件），全部配置控件统一进入禁用态
    await wrapper.get('[data-custom-stat-start]').trigger('click');
    await nextTick();
    const cardEl1 = wrapper.get('[data-stat-loading]').element;
    expect(cardEl1.getAttribute('data-phase')).toBe('starting');
    expect(wrapper.get('[data-loading-title]').text()).toBe('开始计算');
    expect(wrapper.get('[data-timeline-step="1"]').attributes('data-status')).toBe('active');
    expect(wrapper.get('[data-timeline-step="2"]').attributes('data-status')).toBe('pending');
    expect(wrapper.get('[data-custom-stat-start]').text().trim()).toBe('统计中…');
    expect(wrapper.get('[data-custom-stat-start]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-custom-stat-reset]').attributes('disabled')).toBeDefined();
    expect(wrapper.findComponent(RegionLevelSelect).props('disabled')).toBe(true);
    const selectsDuringLoad = wrapper.findAllComponents(ElSelect);
    expect(selectsDuringLoad.every(sel => sel.props('disabled') === true)).toBe(true);
    expect(wrapper.findAll('[data-stat-method]').every(btn => btn.attributes('disabled') !== undefined)).toBe(true);

    // 推进 220ms：同一常驻 DOM 节点切入阶段 2（聚合计算），不重建卡片
    vi.advanceTimersByTime(220);
    await nextTick();
    const cardEl2 = wrapper.get('[data-stat-loading]').element;
    expect(cardEl2).toBe(cardEl1);
    expect(cardEl2.getAttribute('data-phase')).toBe('loading');
    expect(wrapper.get('[data-loading-title]').text()).toBe('正在聚合统计数据');
    expect(wrapper.get('[data-timeline-step="1"]').attributes('data-status')).toBe('done');
    expect(wrapper.get('[data-timeline-step="2"]').attributes('data-status')).toBe('active');
    expect(wrapper.get('[data-timeline-connector="1"]').attributes('data-state')).toBe('flowing');

    // 接口在 500ms 后返回：同一常驻 DOM 节点切入阶段 3（完成打勾）
    vi.advanceTimersByTime(500);
    customFetching.value = false;
    customState.value = { kind: 'ready', data };
    await nextTick();
    vi.advanceTimersByTime(20);
    await nextTick();
    const cardEl3 = wrapper.get('[data-stat-loading]').element;
    expect(cardEl3).toBe(cardEl1);
    expect(cardEl3.getAttribute('data-phase')).toBe('completing');
    expect(wrapper.get('[data-loading-title]').text()).toBe('统计完成');
    expect(wrapper.get('[data-timeline-step="3"]').attributes('data-status')).toBe('done');
    expect(wrapper.get('[data-custom-stat-start]').text().trim()).toBe('已完成');

    // 完成停留 + 淡出（460 + 180ms）后进入阶段 4 展示统计结果与图表，全部配置控件恢复可用
    vi.advanceTimersByTime(650);
    await nextTick();
    expect(wrapper.find('[data-stat-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-stat-overview]').exists()).toBe(true);
    expect(wrapper.get('[data-custom-stat-start]').text().trim()).toBe('开始统计');
    expect(wrapper.get('[data-custom-stat-start]').attributes('disabled')).toBeUndefined();
    expect(wrapper.get('[data-custom-stat-reset]').attributes('disabled')).toBeUndefined();
    expect(wrapper.findComponent(RegionLevelSelect).props('disabled')).toBe(false);
    expect(wrapper.findAllComponents(ElSelect).every(sel => sel.props('disabled') === false)).toBe(true);
  });

  it('多区划对比渲染柱折组合图与多区划概况，支持「筛选分类」浮层快捷预设、单分类勾选与导出 Excel', async () => {
    const series = Array.from({ length: 7 }, (_, index) => ({
      code: `c${index}`,
      name: `权属分类${index}`,
      totalCount: 1000 - index * 100,
      totalSum: 10_000 - index * 1000,
      values: [
        { code: '320100', name: '南京市', count: 600 - index * 50, sum: 6000 - index * 500, avg: 10, ratio: 30 - index * 3 },
        { code: '320200', name: '无锡市', count: 400 - index * 50, sum: 4000 - index * 500, avg: 10, ratio: 25 - index * 2 }
      ]
    }));
    const multiData: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320100,320200',
      dimension: 'QSXZ',
      dimensionName: '权属性质',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 7,
      totalCount: 5600,
      totalSum: 56_000,
      avgPerCategory: 8000,
      maxName: '权属分类0',
      maxSum: 10_000,
      maxRatio: 17.86,
      minName: '权属分类6',
      minSum: 4000,
      minRatio: 7.14,
      overview: '概况',
      groupedByRegion: true,
      xaxisType: 'REGION',
      xaxis: [
        { code: '320100', name: '南京市' },
        { code: '320200', name: '无锡市' }
      ],
      regions: [
        { xzqdm: '320100', xzqmc: '南京市', totalCount: 3400, totalSum: 34_000, avgPerCategory: 4857, items: [] },
        { xzqdm: '320200', xzqmc: '无锡市', totalCount: 2200, totalSum: 22_000, avgPerCategory: 3143, items: [] }
      ],
      series,
      items: series.map(item => ({
        code: item.code,
        name: item.name,
        count: item.totalCount,
        sum: item.totalSum,
        avg: 10,
        ratio: Number(((item.totalSum / 56_000) * 100).toFixed(2))
      }))
    };

    const { stats, exportReport } = makeStats(multiData, ['sum'], '15', {
      customRegions: ['320100', '320200']
    });
    const wrapper = mount(CustomStatView, {
      props: { stats, targetLabel: '地类图斑 2025', scopeLabel: '江苏省' },
      attachTo: document.body
    });
    await nextTick();

    // 简洁标题（区划 + 资源对象 + 维度指标对比）、4 列多区划概况、导出 Excel、默认前 5 项筛选按钮、隐藏柱/折切换
    expect(wrapper.text()).toContain('南京市、无锡市 · 地类图斑 2025 · 权属性质图斑面积对比');
    expect(wrapper.text()).toContain('已选 2 个区划 · 图斑总面积');
    expect(wrapper.text()).toContain('最高区划');
    expect(wrapper.text()).toContain('最低区划');
    expect(wrapper.text()).toContain('主导分类');
    expect(wrapper.find('[data-chart-type]').exists()).toBe(false);
    expect(wrapper.get('[data-custom-stat-export]').text().trim()).toBe('导出 Excel');
    expect(wrapper.get('[data-stat-category-count]').text().trim()).toBe('5/7');

    // 柱折组合图：1 根区划总面积柱 + 默认前 5 条分类折线 = 6 个系列
    const chart = required(charts[0], '多区划组合图实例');
    const firstOpt = chart.options.at(-1) as { series?: readonly { type?: string; name?: string }[] };
    expect(firstOpt.series).toHaveLength(6);
    expect(firstOpt.series?.[0]).toMatchObject({ type: 'bar', name: '区划总面积' });
    expect(firstOpt.series?.slice(1).every(item => item.type === 'line')).toBe(true);

    // 点开「筛选分类」浮层，切到「全选」后 7 条折线全部上屏（1 柱 + 7 线 = 8 个系列）
    await wrapper.get('[data-stat-category-filter-trigger]').trigger('click');
    await nextTick();
    const filterPop = required(
      document.body.querySelector<HTMLElement>('[data-stat-category-filter-popover]'),
      '分类筛选浮层'
    );
    required(filterPop.querySelector<HTMLButtonElement>('[data-stat-cat-preset="all"]'), '全选预设').click();
    await nextTick();
    await nextTick();
    expect(wrapper.get('[data-stat-category-count]').text().trim()).toBe('7/7');
    const allOpt = chart.options.at(-1) as { series?: readonly { type?: string }[] };
    expect(allOpt.series).toHaveLength(8);

    // 点击清空：仍保留底层区划汇总柱，不销毁图表
    required(filterPop.querySelector<HTMLButtonElement>('[data-stat-cat-clear]'), '清空按钮').click();
    await nextTick();
    await nextTick();
    expect(wrapper.get('[data-stat-category-count]').text().trim()).toBe('0/7');
    const onlyBarOpt = chart.options.at(-1) as { series?: readonly { type?: string }[] };
    expect(onlyBarOpt.series).toHaveLength(1);
    expect(onlyBarOpt.series?.[0]?.type).toBe('bar');

    // 点击导出 Excel 触发 exportReport
    await wrapper.get('[data-custom-stat-export]').trigger('click');
    expect(exportReport).toHaveBeenCalledTimes(1);
  });

  it('末级区县或空间范围快照下行政区划呈锁定禁用态，业务错误透传服务端文案且保留配置区', async () => {
    const { stats } = makeStats(buildManyItemsResult(), ['sum'], '15', {
      customRegionScope: {
        kind: 'locked',
        reason: 'leaf',
        label: '南京市 / 玄武区',
        tooltip: '当前查询已限定至末级区县'
      },
      state: { kind: 'error', message: '统计维度仅支持属性条件中已选中的非数值型字段：QSXZ' }
    });
    const wrapper = mount(CustomStatView, { props: { stats } });
    await nextTick();

    expect(wrapper.find('[data-custom-region-select]').exists()).toBe(false);
    const locked = wrapper.get('[data-custom-region-locked]');
    expect(locked.get<HTMLInputElement>('input').element.value).toBe('南京市 / 玄武区');
    expect(locked.get<HTMLInputElement>('input').element.disabled).toBe(true);
    expect(wrapper.find('[data-custom-stat-toolbar]').exists()).toBe(true);
    expect(wrapper.text()).toContain('统计维度仅支持属性条件中已选中的非数值型字段：QSXZ');
  });

  it('统计指标下拉支持搜索且无单位指标不带空括号，指标未就绪时不闪烁配置栏，空指标展示切回引导', async () => {
    const { stats: loadingStats } = makeStats(buildManyItemsResult(), ['sum'], '15', {
      state: { kind: 'loading' },
      indicators: []
    });
    const loadingWrapper = mount(CustomStatView, { props: { stats: loadingStats } });
    await nextTick();
    expect(loadingWrapper.find('[data-custom-stat-toolbar]').exists()).toBe(false);
    expect(loadingWrapper.find('[data-stat-loading]').exists()).toBe(false);

    const { stats } = makeStats(buildManyItemsResult(), ['sum'], '15', {
      indicators: [
        { code: 'DCMJ', name: '调查面积', unit: '公顷', label: '调查面积（DCMJ）· 公顷' },
        { code: 'COUNT', name: '图斑数量', unit: '个', label: '图斑数量（COUNT）· 个' },
        { code: 'KCXS', name: '扣除系数', unit: '', label: '扣除系数（KCXS）' }
      ]
    });
    const wrapper = mount(CustomStatView, { props: { stats } });
    await nextTick();

    const selects = wrapper.findAllComponents(ElSelect);
    const indicatorSelect = required(selects[1], '统计指标下拉');
    expect(indicatorSelect.props('filterable')).toBe(true);
    const labels = indicatorSelect.findAllComponents(ElOption).map(opt => opt.props('label'));
    expect(labels).toStrictEqual(['调查面积（公顷）', '图斑数量（个）', '扣除系数']);

    const { stats: emptyIndicatorStats } = makeStats(buildManyItemsResult(), ['sum'], '15', {
      state: { kind: 'no-indicators' },
      indicators: []
    });
    const emptyWrapper = mount(CustomStatView, { props: { stats: emptyIndicatorStats } });
    await nextTick();
    expect(emptyWrapper.text()).toContain('当前图层没有可用于统计的指标');
    await emptyWrapper.get('button').trigger('click');
    expect(emptyWrapper.emitted('switchTable')).toHaveLength(1);
  });

  it('Loading 过渡面板在 starting/loading 阶段展示取消按钮并触发 cancelCustomStat，completing 阶段隐去禁用', async () => {
    vi.useFakeTimers();
    const { stats, customState, customFetching, cancelCustomStat } = makeStats(buildManyItemsResult(), ['sum'], '15', {
      state: { kind: 'idle' }
    });
    const wrapper = mount(CustomStatView, { props: { stats, targetKey: 'bgdc_dltb_2022' } });
    await nextTick();

    // 点击开始统计进入 starting，立即展示可点击的取消按钮
    customFetching.value = true;
    customState.value = { kind: 'loading' };
    await wrapper.get('[data-custom-stat-start]').trigger('click');
    await nextTick();
    const cancelBtn = wrapper.get('[data-stat-loading-cancel]');
    expect(cancelBtn.text()).toBe('取消');
    expect((cancelBtn.element as HTMLButtonElement).disabled).toBe(false);

    // 点击取消：调用 cancelCustomStat 并立刻退出 Loading、解锁统计配置控件
    cancelCustomStat.mockImplementation(() => {
      customFetching.value = false;
      customState.value = { kind: 'idle' };
    });
    await cancelBtn.trigger('click');
    await nextTick();
    expect(cancelCustomStat).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-stat-loading]').exists()).toBe(false);
    expect((wrapper.get('[data-custom-stat-start]').element as HTMLButtonElement).disabled).toBe(false);

    // 再次开始并推进到 completing 阶段：取消按钮禁用隐藏，不打断打勾动效
    customFetching.value = true;
    customState.value = { kind: 'loading' };
    await wrapper.get('[data-custom-stat-start]').trigger('click');
    await nextTick();
    vi.advanceTimersByTime(220);
    await nextTick();
    vi.advanceTimersByTime(200);
    customFetching.value = false;
    customState.value = { kind: 'ready', data: buildManyItemsResult() };
    await nextTick();
    vi.advanceTimersByTime(20);
    await nextTick();
    expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('completing');
    expect((wrapper.get('[data-stat-loading-cancel]').element as HTMLButtonElement).disabled).toBe(true);
  });

  it('下载 PNG 经离屏 Canvas 补齐图表标题与对象副标题后保存文件', async () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-png');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clickedDownloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedDownloads.push(this.download);
    });

    const drawnTexts: string[] = [];
    class FakeImage extends EventTarget {
      width = 1200;
      height = 500;
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event('load')));
      }
    }
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      font: '',
      textAlign: 'left',
      textBaseline: 'middle',
      scale: () => undefined,
      fillRect: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      quadraticCurveTo: () => undefined,
      closePath: () => undefined,
      fill: () => undefined,
      measureText: (text: string) => ({ width: text.length * 10 }),
      fillText: (text: string) => drawnTexts.push(text),
      drawImage: () => undefined
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb =>
      cb(new Blob(['titled-png'], { type: 'image/png' }))
    );

    const { stats } = makeStats(buildManyItemsResult(), ['sum'], '15');
    const wrapper = mount(CustomStatView, {
      props: { stats, targetLabel: '地类图斑 2022', scopeLabel: '江苏省' }
    });
    await nextTick();
    await nextTick();

    const downloadBtn = required(
      wrapper.findAll('button').find(btn => btn.text().includes('下载 PNG')),
      '下载 PNG 按钮'
    );
    await downloadBtn.trigger('click');
    await vi.waitFor(() => expect(clickedDownloads).toHaveLength(1));

    // state.data.xzqdm 为 320102（玄武区），页面与 PNG 导出使用同一简洁标题
    expect(clickedDownloads[0]).toBe('玄武区-地类图斑 2022-地类名称图斑面积.png');
    expect(drawnTexts).toStrictEqual(['玄武区 · 地类图斑 2022 · 地类名称图斑面积']);
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
  });

  it('多区划对比：旧 selectedSeries 与新地区集合零交集时回落默认前 5 条，主动清空（[]）保持仅展示底柱', async () => {
    const series = Array.from({ length: 6 }, (_, index) => ({
      code: `new_${index}`,
      name: `新分类${index}`,
      totalCount: 600 - index * 50,
      totalSum: 6000 - index * 500,
      values: [
        { code: '320100', name: '南京市', count: 300 - index * 20, sum: 3000 - index * 200, avg: 10, ratio: 20 },
        { code: '320200', name: '无锡市', count: 300 - index * 30, sum: 3000 - index * 300, avg: 10, ratio: 20 }
      ]
    }));
    const multiData: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320100,320200',
      dimension: 'QSXZ',
      dimensionName: '权属性质',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 6,
      totalCount: 2850,
      totalSum: 28_500,
      avgPerCategory: 4750,
      maxName: '新分类0',
      maxSum: 6000,
      maxRatio: 21.05,
      minName: '新分类5',
      minSum: 3500,
      minRatio: 12.28,
      overview: '概况',
      groupedByRegion: true,
      xaxisType: 'REGION',
      xaxis: [
        { code: '320100', name: '南京市' },
        { code: '320200', name: '无锡市' }
      ],
      regions: [
        { xzqdm: '320100', xzqmc: '南京市', totalCount: 1500, totalSum: 15_000, avgPerCategory: 2500, items: [] },
        { xzqdm: '320200', xzqmc: '无锡市', totalCount: 1350, totalSum: 13_500, avgPerCategory: 2250, items: [] }
      ],
      series,
      items: series.map(item => ({
        code: item.code,
        name: item.name,
        count: item.totalCount,
        sum: item.totalSum,
        avg: 10,
        ratio: Number(((item.totalSum / 28_500) * 100).toFixed(2))
      }))
    };

    const { stats: staleStats } = makeStats(multiData, ['sum'], '15', {
      customRegions: ['320100', '320200'],
      selectedSeries: ['obsolete_a', 'obsolete_b']
    });
    const staleWrapper = mount(CustomStatView, { props: { stats: staleStats } });
    await nextTick();
    expect(staleWrapper.get('[data-stat-category-count]').text().trim()).toBe('5/6');
    const staleOpt = charts.at(-1)?.options.at(-1) as { series?: readonly { type?: string }[] };
    expect(staleOpt.series).toHaveLength(6);

    const { stats: clearedStats } = makeStats(multiData, ['sum'], '15', {
      customRegions: ['320100', '320200'],
      selectedSeries: []
    });
    const clearedWrapper = mount(CustomStatView, { props: { stats: clearedStats } });
    await nextTick();
    expect(clearedWrapper.get('[data-stat-category-count]').text().trim()).toBe('0/6');
    const clearedOpt = charts.at(-1)?.options.at(-1) as { series?: readonly { type?: string }[] };
    expect(clearedOpt.series).toHaveLength(1);
  });
});
