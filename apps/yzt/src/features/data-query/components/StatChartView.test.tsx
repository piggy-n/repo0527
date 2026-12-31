import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, nextTick, ref, shallowRef } from 'vue';
import { required } from '@/shared/testing/required';
import type { ResultStatistics, StatViewState } from '../composables/useResultStatistics';
import type { StatAggregateResult } from '../stat-api';
import type { CustomRegionScope } from '../stat-region';
import { StatChartView } from './StatChartView';

interface FakeChart {
  readonly dom: HTMLElement;
  readonly options: unknown[];
  zoomStart: number;
  readonly listeners: Map<string, (params: { dataIndex?: number }) => void>;
  readonly setOption: ReturnType<typeof vi.fn<(option: unknown) => void>>;
  readonly resize: ReturnType<typeof vi.fn<() => void>>;
  readonly dispose: ReturnType<typeof vi.fn<() => void>>;
  readonly dispatchAction: ReturnType<typeof vi.fn<() => void>>;
  readonly getDom: () => HTMLElement;
  readonly getOption: () => unknown;
  readonly getDataURL: ReturnType<typeof vi.fn<() => string>>;
  readonly on: ReturnType<typeof vi.fn<(event: string, handler: (params: { dataIndex?: number }) => void) => void>>;
}

const charts = vi.hoisted((): FakeChart[] => []);
vi.mock('../stat-chart-runtime', () => ({
  createStatChart: (dom: HTMLElement) => {
    const listeners = new Map<string, (params: { dataIndex?: number }) => void>();
    const chart: FakeChart = {
      dom,
      options: [],
      zoomStart: 0,
      listeners,
      setOption: vi.fn<(option: unknown) => void>(option => {
        chart.options.push(option);
      }),
      resize: vi.fn<() => void>(),
      dispose: vi.fn<() => void>(),
      dispatchAction: vi.fn<() => void>(),
      getDom: () => dom,
      getOption: () => ({ dataZoom: [{ startValue: chart.zoomStart, endValue: chart.zoomStart + 3 }] }),
      getDataURL: vi.fn<() => string>(() => 'data:image/png;base64,'),
      on: vi.fn<(event: string, handler: (params: { dataIndex?: number }) => void) => void>((event, handler) => {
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

function makeStats(data: StatAggregateResult, isLanduse = false, stateOverride?: StatViewState): ResultStatistics {
  const overviewState = shallowRef<StatViewState>(stateOverride ?? { kind: 'ready', data });
  return {
    isLanduse: computed(() => isLanduse),
    supportsArea: computed(() => true),
    overviewFields: computed(() => []),
    overviewDimension: computed(() => 'DLBM'),
    selectableFields: computed(() => []),
    indicators: computed(() => []),
    landuseLevel: computed(() => 'primary'),
    dimension: computed(() => 'DLBM'),
    indicator: computed(() => 'TBMJ'),
    methods: computed(() => ['sum']),
    appliedMethods: computed(() => ['sum']),
    chartType: computed(() => 'bar'),
    topN: computed(() => '15'),
    customRegionScope: computed((): CustomRegionScope => ({
      kind: 'selectable',
      baseCode: '320000',
      baseName: '江苏省',
      levelMode: 'two-level',
      options: [],
      cityCodes: new Set(),
      districtCodes: new Set(),
      allowedCodes: new Set(),
      codeToName: new Map(),
      placeholder: '全部（江苏省）'
    })),
    customRegions: computed(() => []),
    isMultiRegionDraft: computed(() => false),
    selectedSeries: computed(() => null),
    canResetCustom: computed(() => false),
    overviewCollapsed: ref(false),
    overviewState: computed(() => overviewState.value),
    overviewFetching: computed(() => false),
    overviewRunId: computed(() => 0),
    customState: computed(() => ({ kind: 'idle' })),
    customFetching: computed(() => false),
    customRunId: computed(() => 0),
    exportingReport: ref(false),
    setLanduseLevel: () => undefined,
    setOverviewDimension: () => undefined,
    setDimension: () => undefined,
    setIndicator: () => undefined,
    toggleMethod: () => undefined,
    setChartType: () => undefined,
    setTopN: () => undefined,
    setCustomRegions: () => undefined,
    setSelectedSeries: () => undefined,
    startCustomStat: () => undefined,
    cancelCustomStat: () => undefined,
    cancelOverviewStat: () => true,
    resetCustom: () => undefined,
    setOverviewCollapsed: () => undefined,
    retry: () => undefined,
    exportReport: async () => true
  };
}

afterEach(() => {
  charts.length = 0;
  observed.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('StatChartView', () => {
  it('环形图中心与图例使用 formatStatRatio 保留极小占比两位小数，且重复空编码不报 key 警告', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const data: StatAggregateResult = {
      layerCode: 'test_layer_2025',
      property: 'TEST_LAYER',
      year: 2025,
      xzqdm: '320102',
      dimension: 'LX',
      dimensionName: '类型',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 3,
      totalCount: 1000,
      totalSum: 5000,
      avgPerCategory: 1666.67,
      maxName: '大类',
      maxSum: 4998,
      maxRatio: 99.96,
      minName: '茶园',
      minSum: 1,
      minRatio: 0.02,
      overview: '概况',
      items: [
        { code: '', name: '未分类一', count: 990, sum: 4998, avg: 5.05, ratio: 99.96 },
        { code: '', name: '未分类二', count: 5, sum: 1, avg: 0.2, ratio: 0.02 },
        { code: '0202', name: '茶园', count: 5, sum: 1, avg: 0.2, ratio: 0.02 }
      ]
    };

    const wrapper = mount(StatChartView, { props: { stats: makeStats(data) } });
    await nextTick();

    const buttons = wrapper.findAll('button[title]');
    expect(buttons[2]?.text()).toContain('0.02%');
    expect(buttons[2]?.text()).not.toContain('0.0%');

    await buttons[2]?.trigger('mouseenter');
    expect(wrapper.get('[data-donut-center-val]').text()).toBe('0.02%');
    expect(wrapper.get('[data-donut-center-sub]').text()).toBe('茶园');
    expect(warn.mock.calls.some(args => String(args[0]).includes('Duplicate keys'))).toBe(false);
  });

  it('柱状图容器宽度变化重算可见槽位时保留当前 dataZoom 起始位置', async () => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    const items = Array.from({ length: 10 }, (_, index) => ({
      code: `c${index}`,
      name: `分类${index}`,
      count: 100 - index,
      sum: 1000 - index * 50,
      avg: 10,
      ratio: 10
    }));
    const data: StatAggregateResult = {
      layerCode: 'test_layer_2025',
      property: 'TEST_LAYER',
      year: 2025,
      xzqdm: '320102',
      dimension: 'LX',
      dimensionName: '类型',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 10,
      totalCount: 955,
      totalSum: 7750,
      avgPerCategory: 775,
      maxName: '分类0',
      maxSum: 1000,
      maxRatio: 12.9,
      minName: '分类9',
      minSum: 550,
      minRatio: 7.1,
      overview: '概况',
      items
    };

    mount(StatChartView, { props: { stats: makeStats(data) } });
    await nextTick();
    // charts[0] 是环形图，charts[1] 是柱状图
    const bar = required(charts[1], '柱状图实例');
    bar.zoomStart = 4;
    Object.defineProperty(bar.dom, 'clientWidth', { configurable: true, value: 460 });
    observed.get(bar.dom)?.();

    const lastOption = bar.options.at(-1) as { dataZoom?: readonly { startValue?: number; endValue?: number }[] };
    expect(lastOption.dataZoom?.[0]).toMatchObject({ startValue: 4, endValue: 8 });
  });

  it('地类图斑按非 DLBM 维度（如 QSXZ）统计时不展示一级/二级类切换，也不误归并为地类大类', async () => {
    const data: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: null,
      dimension: 'QSXZ',
      dimensionName: '权属性质',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 2,
      totalCount: 100,
      totalSum: 500,
      avgPerCategory: 250,
      maxName: '集体土地所有权',
      maxSum: 400,
      maxRatio: 80,
      minName: '国有土地所有权',
      minSum: 100,
      minRatio: 20,
      overview: '概况',
      items: [
        { code: '30', name: '集体土地所有权', count: 80, sum: 400, avg: 5, ratio: 80 },
        { code: '10', name: '国有土地所有权', count: 20, sum: 100, avg: 5, ratio: 20 }
      ]
    };

    const wrapper = mount(StatChartView, { props: { stats: makeStats(data, true) } });
    await nextTick();

    expect(wrapper.find('[data-landuse-level]').exists()).toBe(false);
    expect(wrapper.text()).toContain('权属性质面积构成');
    expect(wrapper.text()).toContain('各权属性质图斑数量');
    expect(wrapper.text()).toContain('集体土地所有权');
    expect(wrapper.text()).not.toContain('其他土地');
  });

  it('业务错误状态透传 state.message，无具体消息时回退默认失败文案', async () => {
    const dummy: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: null,
      dimension: 'DLBM',
      dimensionName: '地类编码',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 0,
      totalCount: 0,
      totalSum: 0,
      avgPerCategory: 0,
      maxName: '',
      maxSum: 0,
      maxRatio: 0,
      minName: '',
      minSum: 0,
      minRatio: 0,
      overview: '',
      items: []
    };

    const withMessage = mount(StatChartView, {
      props: { stats: makeStats(dummy, false, { kind: 'error', message: '空间范围超限，请缩小查询区域' }) }
    });
    expect(withMessage.text()).toContain('空间范围超限，请缩小查询区域');
    expect(withMessage.text()).not.toContain('统计数据加载失败');

    const fallback = mount(StatChartView, {
      props: { stats: makeStats(dummy, false, { kind: 'error' }) }
    });
    expect(fallback.text()).toContain('统计数据加载失败');
  });

  it('全屏态（maximized）启用方案 B：图例显示面积数值并开启柱顶直标，常规展开态保持紧凑不变', async () => {
    const data: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'DLBM',
      dimensionName: '地类编码',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 2,
      totalCount: 6_320_093,
      totalSum: 4_274_270,
      avgPerCategory: 2_137_135,
      maxName: '水田',
      maxSum: 2_841_200,
      maxRatio: 66.47,
      minName: '旱地',
      minSum: 1_433_070,
      minRatio: 33.53,
      overview: '概况',
      items: [
        { code: '0101', name: '水田', count: 4_120_400, sum: 2_841_200, avg: 0.69, ratio: 66.47 },
        { code: '0103', name: '旱地', count: 2_199_693, sum: 1_433_070, avg: 0.65, ratio: 33.53 }
      ]
    };

    const wrapper = mount(StatChartView, { props: { stats: makeStats(data, true), maximized: false } });
    await nextTick();
    expect(wrapper.find('[data-stat-maximized]').exists()).toBe(false);
    expect(wrapper.find('[data-legend-val]').exists()).toBe(false);
    const bar = required(charts[1], '柱状图实例');
    const compactSeries = (bar.options.at(-1) as { series?: readonly { label?: { show?: boolean } }[] }).series;
    expect(compactSeries?.[0]?.label?.show).toBe(false);

    await wrapper.setProps({ maximized: true });
    await nextTick();
    expect(wrapper.find('[data-stat-maximized="true"]').exists()).toBe(true);
    expect(wrapper.get('[data-legend-val]').text()).toBe('427.43 万公顷');
    const maxSeries = (bar.options.at(-1) as { series?: readonly { label?: { show?: boolean } }[] }).series;
    expect(maxSeries?.[0]?.label?.show).toBe(true);
  });

  it('面积指标非 TBMJ（如 CZCMJ、unit 为公顷）时正常展示图斑总面积与分类面积构成', async () => {
    const data: StatAggregateResult = {
      layerCode: 'bgdc_czcdyd_2022',
      property: 'BGDC_CZCDYD',
      year: 2022,
      xzqdm: '320102',
      dimension: 'CZCLX',
      dimensionName: '城镇村类型',
      indicator: 'CZCMJ',
      indicatorName: '城镇村面积',
      unit: '公顷',
      categoryCount: 2,
      totalCount: 193,
      totalSum: 4947.46,
      avgPerCategory: 2473.73,
      maxName: '城市',
      maxSum: 4803.34,
      maxRatio: 97.09,
      minName: '建制镇',
      minSum: 144.12,
      minRatio: 2.91,
      overview: '概况',
      items: [
        { code: '201', name: '城市', count: 180, sum: 4803.34, avg: 26.69, ratio: 97.09 },
        { code: '202', name: '建制镇', count: 13, sum: 144.12, avg: 11.09, ratio: 2.91 }
      ]
    };

    const wrapper = mount(StatChartView, { props: { stats: makeStats(data, false) } });
    await nextTick();

    expect(wrapper.text()).toContain('图斑总面积');
    expect(wrapper.text()).toContain('4,947.46');
    expect(wrapper.text()).toContain('城镇村类型面积构成');
    expect(wrapper.text()).toContain('各城镇村类型图斑数量');
    expect(wrapper.get('[data-donut-center-val]').text()).toBe('4,947.46');
    expect(wrapper.get('[data-donut-center-sub]').text()).toBe('公顷 · 总面积');
  });

  it('统计图表加载态复用常驻 DOM 统一进度 Loading 面板（专属总览文案，无骨架屏）并平滑过渡至图表', async () => {
    vi.useFakeTimers();
    const data: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'DLBM',
      dimensionName: '地类编码',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 1,
      totalCount: 100,
      totalSum: 500,
      avgPerCategory: 500,
      maxName: '水田',
      maxSum: 500,
      maxRatio: 100,
      minName: '水田',
      minSum: 500,
      minRatio: 100,
      overview: '概况',
      items: [{ code: '0101', name: '水田', count: 100, sum: 500, avg: 5, ratio: 100 }]
    };

    const overviewState = shallowRef<StatViewState>({ kind: 'loading' });
    const overviewFetching = ref(true);
    const overviewRunId = ref(0);
    const stats: ResultStatistics = {
      ...makeStats(data, true),
      overviewState: computed(() => overviewState.value),
      overviewFetching: computed(() => overviewFetching.value),
      overviewRunId: computed(() => overviewRunId.value)
    };
    const wrapper = mount(StatChartView, { props: { stats, targetKey: 'bgdc_dltb_2025' } });
    await nextTick();

    // 无骨架屏，直接展示统计图表专属总览文案的常驻进度 Loading 面板
    expect(wrapper.find('[data-stat-skeleton]').exists()).toBe(false);
    const cardEl1 = wrapper.get('[data-stat-loading]').element;
    expect(cardEl1.getAttribute('data-phase')).toBe('starting');
    expect(wrapper.get('[data-loading-title]').text()).toBe('正在读取结果');
    expect(wrapper.get('[data-timeline-step="1"]').text()).toContain('读取结果');
    expect(wrapper.get('[data-timeline-step="2"]').text()).toContain('汇总指标');
    expect(wrapper.get('[data-timeline-step="3"]').text()).toContain('绘制图表');

    vi.advanceTimersByTime(220);
    await nextTick();
    expect(wrapper.get('[data-stat-loading]').element).toBe(cardEl1);
    expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('loading');
    expect(wrapper.get('[data-loading-title]').text()).toBe('正在生成统计图表');

    // 前一次查询尚未返回（已耗时 1.4s）时再次发起新查询（overviewRunId 递增）：耗时立即归零为 0.0s 并重新计时
    vi.advanceTimersByTime(1200);
    await nextTick();
    expect(Number.parseFloat(wrapper.get('[data-loading-elapsed]').text())).toBeGreaterThanOrEqual(1.3);
    overviewRunId.value += 1;
    await nextTick();
    expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('starting');
    expect(wrapper.get('[data-loading-elapsed]').text()).toBe('0.0s');

    vi.advanceTimersByTime(520);
    await nextTick();
    expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('loading');
    const restartedSec = Number.parseFloat(wrapper.get('[data-loading-elapsed]').text());
    expect(restartedSec).toBeGreaterThanOrEqual(0.4);
    expect(restartedSec).toBeLessThan(0.8);

    overviewFetching.value = false;
    overviewState.value = { kind: 'ready', data };
    await nextTick();
    vi.advanceTimersByTime(20);
    await nextTick();
    expect(wrapper.get('[data-stat-loading]').element).toBe(cardEl1);
    expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('completing');
    expect(wrapper.get('[data-loading-title]').text()).toBe('图表已就绪');

    vi.advanceTimersByTime(650);
    await nextTick();
    expect(wrapper.find('[data-stat-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-stat-chart-view]').exists()).toBe(true);
  });

  it('统计图表加载期间点击取消：首次无缓存时切回属性表格，有缓存刷新时仅退回旧图表不切走', async () => {
    vi.useFakeTimers();
    const data: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'DLBM',
      dimensionName: '地类编码',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 1,
      totalCount: 100,
      totalSum: 500,
      avgPerCategory: 500,
      maxName: '水田',
      maxSum: 500,
      maxRatio: 100,
      minName: '水田',
      minSum: 500,
      minRatio: 100,
      overview: '概况',
      items: [{ code: '0101', name: '水田', count: 100, sum: 500, avg: 5, ratio: 100 }]
    };

    const overviewState = shallowRef<StatViewState>({ kind: 'loading' });
    const overviewFetching = ref(true);
    const cancelOverviewStat = vi.fn<() => boolean>(() => true);
    const stats: ResultStatistics = {
      ...makeStats(data, true),
      overviewState: computed(() => overviewState.value),
      overviewFetching: computed(() => overviewFetching.value),
      cancelOverviewStat
    };
    const wrapper = mount(StatChartView, { props: { stats, targetKey: 'bgdc_dltb_2025' } });
    await nextTick();

    // 首次无缓存点击取消：调用 cancelOverviewStat 并触发 switchTable
    await wrapper.get('[data-stat-loading-cancel]').trigger('click');
    await nextTick();
    expect(cancelOverviewStat).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('switchTable')).toHaveLength(1);

    // 已有缓存图表后触发刷新取消（返回 false）：停留在统计图表不触发 switchTable
    cancelOverviewStat.mockReturnValue(false);
    overviewState.value = { kind: 'ready', data };
    overviewFetching.value = false;
    await nextTick();
    overviewFetching.value = true;
    await nextTick();
    await wrapper.get('[data-stat-loading-cancel]').trigger('click');
    overviewFetching.value = false;
    await nextTick();
    expect(wrapper.emitted('switchTable')).toHaveLength(1);
    expect(wrapper.find('[data-stat-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-stat-chart-view]').exists()).toBe(true);
  });

  it('地类指标卡无括号后缀；点击一级类联动展示下属二级类与面包屑返回；二级类长尾项支持筛选展开全部与总览 PNG 下载', async () => {
    const landuseLevel = ref<'primary' | 'secondary'>('primary');
    const secondaryItems = [
      { code: '0101', name: '水田', count: 600, sum: 3000, avg: 5, ratio: 30 },
      { code: '0103', name: '旱地', count: 400, sum: 1000, avg: 2.5, ratio: 10 },
      { code: '0701', name: '城镇住宅用地', count: 500, sum: 2000, avg: 4, ratio: 20 },
      ...Array.from({ length: 12 }, (_, idx) => ({
        code: `12${String(idx + 1).padStart(2, '0')}`,
        name: `扩展二级类${idx + 1}`,
        count: 100 - idx,
        sum: 300 - idx * 10,
        avg: 3,
        ratio: 3
      }))
    ];
    const data: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'DLBM',
      dimensionName: '地类编码',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: secondaryItems.length,
      totalCount: secondaryItems.reduce((acc, item) => acc + item.count, 0),
      totalSum: secondaryItems.reduce((acc, item) => acc + item.sum, 0),
      avgPerCategory: 500,
      maxName: '水田',
      maxSum: 3000,
      maxRatio: 30,
      minName: '扩展二级类12',
      minSum: 190,
      minRatio: 3,
      overview: '概况',
      items: secondaryItems
    };
    const base = makeStats(data, true);
    const stats: ResultStatistics = {
      ...base,
      landuseLevel: computed(() => landuseLevel.value),
      setLanduseLevel: next => {
        landuseLevel.value = next;
      }
    };

    const wrapper = mount(StatChartView, {
      props: { stats, targetKey: 'bgdc_dltb_2025', targetLabel: '地类图斑 2025', scopeLabel: '江苏省' },
      attachTo: document.body
    });
    await nextTick();
    await nextTick();

    // 指标卡显示「地类层级数量」，不带（一级类）/（二级类）括号后缀
    expect(wrapper.text()).toContain('地类层级数量');
    expect(wrapper.text()).not.toContain('地类层级（一级类）');
    expect(wrapper.text()).not.toContain('地类层级（二级类）');

    // 点击一级类「耕地」：进入下钻态，展示面包屑「全部一级类 / 耕地」、联动右侧柱图标题与左侧 KPI（1,000 个、2 个二级类）
    await wrapper.get('[data-stat-legend-item="01"]').trigger('click');
    await nextTick();
    await nextTick();
    expect(wrapper.get('[data-stat-breadcrumb-root]').text()).toBe('全部一级类');
    expect(wrapper.get('[data-stat-breadcrumb-current]').text()).toBe('耕地');
    expect(wrapper.text()).toContain('耕地图斑数量');
    expect(wrapper.text()).toContain('1,000');
    expect(wrapper.find('[data-stat-legend-item="0101"]').exists()).toBe(true);
    expect(wrapper.find('[data-stat-legend-item="0103"]').exists()).toBe(true);
    expect(wrapper.find('[data-stat-legend-item="0701"]').exists()).toBe(false);

    // 暴露的 downloadPng 导出整张总览合图并带上清晰的钻取标题
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:overview-png');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    const drawnTexts: string[] = [];
    class FakeImage extends EventTarget {
      width = 400;
      height = 300;
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event('load')));
      }
    }
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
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
      stroke: () => undefined,
      measureText: (text: string) => ({ width: text.length * 10 }),
      fillText: (text: string) => drawnTexts.push(text),
      drawImage: () => undefined
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb =>
      cb(new Blob(['overview'], { type: 'image/png' }))
    );

    const exposed = wrapper.vm as unknown as { downloadPng: () => Promise<void> };
    await exposed.downloadPng();
    expect(downloads[0]).toBe('江苏省-地类图斑 2025-耕地二级类统计.png');
    expect(drawnTexts).toContain('江苏省 · 地类图斑 2025 · 耕地二级类统计');
    expect(createObjectUrl).toHaveBeenCalledTimes(1);

    // 点击面包屑「全部一级类」返回总览
    await wrapper.get('[data-stat-breadcrumb-root]').trigger('click');
    await nextTick();
    expect(wrapper.find('[data-stat-breadcrumb]').exists()).toBe(false);
    expect(wrapper.find('[data-stat-legend-item="01"]').exists()).toBe(true);

    // 切到全量二级类（15 项）：默认合并其余 4 个二级类，点击「其余 4 个二级类」打开筛选浮层并可一键显示全部 15 项
    await wrapper.get('[data-landuse-level="secondary"]').trigger('click');
    await nextTick();
    await nextTick();
    expect(wrapper.find('[data-stat-other-row="true"]').exists()).toBe(true);
    expect(wrapper.get('[data-overview-category-count]').text().trim()).toBe('11/15');

    await wrapper.get('[data-stat-other-row="true"]').trigger('click');
    await nextTick();
    const pop = required(
      document.body.querySelector<HTMLElement>('[data-overview-category-popover]'),
      '全部分类明细浮层'
    );
    required(pop.querySelector<HTMLButtonElement>('[data-overview-cat-preset="all"]'), '显示全部按钮').click();
    await nextTick();
    await nextTick();
    expect(wrapper.find('[data-stat-other-row="true"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-stat-legend-item]')).toHaveLength(15);
    expect(wrapper.get('[data-overview-category-count]').text().trim()).toBe('全部 15');
  });

  it('自定义勾选分类保留与筛选浮层一致的原色；overviewState 外壳重建但 data 引用不变时不重置下钻与筛选态；无面积地类按数量构成显示和导出', async () => {
    const landuseLevel = ref<'primary' | 'secondary'>('secondary');
    const secondaryItems = Array.from({ length: 14 }, (_, idx) => ({
      code: idx === 0 ? '0101' : `12${String(idx).padStart(2, '0')}`,
      name: idx === 0 ? '水田' : `分类${idx}`,
      count: 200 - idx * 5,
      sum: 200 - idx * 5,
      avg: 1,
      ratio: Number((100 / 14).toFixed(2))
    }));
    const countOnlyLanduse: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'DLBM',
      dimensionName: '地类编码',
      indicator: 'COUNT',
      indicatorName: '图斑数量',
      unit: '个',
      categoryCount: secondaryItems.length,
      totalCount: secondaryItems.reduce((acc, item) => acc + item.count, 0),
      totalSum: secondaryItems.reduce((acc, item) => acc + item.count, 0),
      avgPerCategory: 100,
      maxName: '水田',
      maxSum: 200,
      maxRatio: 10,
      minName: '分类13',
      minSum: 135,
      minRatio: 6,
      overview: '概况',
      items: secondaryItems
    };
    const overviewState = shallowRef<StatViewState>({ kind: 'ready', data: countOnlyLanduse });
    const stats: ResultStatistics = {
      ...makeStats(countOnlyLanduse, true),
      supportsArea: computed(() => false),
      landuseLevel: computed(() => landuseLevel.value),
      setLanduseLevel: next => {
        landuseLevel.value = next;
      },
      overviewState: computed(() => overviewState.value)
    };

    const wrapper = mount(StatChartView, {
      props: { stats, targetKey: 'bgdc_dltb_2025', targetLabel: '地类图斑 2025', scopeLabel: '江苏省' },
      attachTo: document.body
    });
    await nextTick();
    await nextTick();

    // 无面积地类卡片标题显示「地类数量构成」而非「地类面积构成」
    expect(wrapper.get('[data-stat-donut-card]').text()).toContain('地类数量构成');

    // 打开筛选浮层仅勾选第 14 项（code = 1213）：图例圆点色应与浮层内色点严格一致（而非重置为调色板第 0 色）
    await wrapper.get('[data-overview-category-trigger]').trigger('click');
    await nextTick();
    const pop = required(
      document.body.querySelector<HTMLElement>('[data-overview-category-popover]'),
      '分类筛选浮层'
    );
    required(pop.querySelector<HTMLButtonElement>('[data-overview-cat-clear]'), '清空').click();
    await nextTick();
    const item13Row = required(pop.querySelector<HTMLElement>('[data-overview-cat-item="1213"]'), '第 14 项');
    required(item13Row.querySelector<HTMLInputElement>('input'), '第 14 项复选框').click();
    await nextTick();
    await nextTick();
    const popDotBg = required(item13Row.querySelector<HTMLElement>('span[style*="background"]'), '浮层色点').style
      .backgroundColor;

    const legendRow = wrapper.get('[data-stat-legend-item="1213"]');
    const legendDotBg = required(legendRow.element.querySelector<HTMLElement>('span[style*="background"]'), '图例色点')
      .style.backgroundColor;
    expect(legendDotBg).toBe(popDotBg);
    expect(legendDotBg).not.toBe('');

    // 仅重建 overviewState 外壳对象（data 引用不变）：不误清空当前自定义筛选态
    overviewState.value = { kind: 'ready', data: countOnlyLanduse };
    await nextTick();
    expect(wrapper.findAll('[data-stat-legend-item]')).toHaveLength(1);
    expect(wrapper.find('[data-stat-legend-item="1213"]').exists()).toBe(true);

    // 切到一级类并下钻「耕地」后导出 PNG：无面积图层导出图标题为「耕地二级类数量构成」
    landuseLevel.value = 'primary';
    await nextTick();
    await nextTick();
    await wrapper.get('[data-stat-legend-item="01"]').trigger('click');
    await nextTick();
    await nextTick();

    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:count-png');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const drawnTexts: string[] = [];
    class FakeImage extends EventTarget {
      width = 400;
      height = 300;
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event('load')));
      }
    }
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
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
      stroke: () => undefined,
      measureText: (text: string) => ({ width: text.length * 10 }),
      fillText: (text: string) => drawnTexts.push(text),
      drawImage: () => undefined
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb =>
      cb(new Blob(['count'], { type: 'image/png' }))
    );

    const exposed = wrapper.vm as unknown as { downloadPng: () => Promise<void> };
    await exposed.downloadPng();
    expect(drawnTexts).toContain('耕地二级类数量构成');
  });
});
