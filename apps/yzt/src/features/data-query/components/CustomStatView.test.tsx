import { mount } from '@vue/test-utils';
import { ElCascader, ElMessage, ElOption, ElSelect } from 'element-plus';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, nextTick, ref, shallowRef } from 'vue';
import { required } from '@/shared/testing/required';
import type {
  CustomRegionChangeResult,
  CustomRegionTarget,
  ResultStatistics,
  StatTopN,
  StatViewState
} from '../composables/useResultStatistics';
import type { StatAggregateResult, StatIndicator, StatMethod } from '../stat-api';
import type { CustomRegionScope } from '../stat-region';
import { CustomStatView } from './CustomStatView';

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
  readonly canResetCustom?: boolean;
  readonly setCustomRegions?: (codes: readonly string[], target?: CustomRegionTarget) => CustomRegionChangeResult;
  readonly resetCustom?: () => void;
  readonly exportCsv?: () => Promise<boolean>;
}

const DEFAULT_SCOPE: CustomRegionScope = {
  kind: 'selectable',
  baseCode: '320000',
  baseName: '江苏省',
  options: [
    {
      value: '320100',
      label: '南京市',
      children: [
        { value: '320102', label: '玄武区' },
        { value: '320104', label: '秦淮区' },
        { value: '320105', label: '建邺区' }
      ]
    }
  ],
  allowedCodes: new Set(['320102', '320104', '320105']),
  placeholder: '全部（江苏省）'
};

function makeStats(
  data: StatAggregateResult,
  initialMethods: readonly StatMethod[],
  initialTopN: StatTopN,
  overrides: MakeStatsOverrides = {}
) {
  const customState = shallowRef<StatViewState>(overrides.state ?? { kind: 'ready', data });
  const methods = ref<readonly StatMethod[]>(initialMethods);
  const topN = ref<StatTopN>(initialTopN);
  const overviewCollapsed = ref(false);
  const customRegions = ref<readonly string[]>(overrides.customRegions ?? []);
  const canResetCustom = ref(overrides.canResetCustom ?? false);
  const resetCustom = vi.fn<() => void>(overrides.resetCustom ?? (() => undefined));
  const exportCsv = vi.fn<() => Promise<boolean>>(overrides.exportCsv ?? (async () => true));
  const setCustomRegions = vi.fn<(codes: readonly string[], target?: CustomRegionTarget) => CustomRegionChangeResult>(
    overrides.setCustomRegions ??
      (codes => {
        customRegions.value = codes;
        return { accepted: true };
      })
  );
  const stats: ResultStatistics = {
    isLanduse: computed(() => true),
    supportsArea: computed(() => true),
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
    indicator: computed(() => 'TBMJ'),
    methods: computed(() => methods.value),
    chartType: computed(() => 'bar'),
    topN: computed(() => topN.value),
    customRegionScope: computed(() => overrides.customRegionScope ?? DEFAULT_SCOPE),
    customRegions: computed(() => customRegions.value),
    canResetCustom: computed(() => canResetCustom.value),
    overviewCollapsed,
    overviewState: computed(() => ({ kind: 'loading' })),
    customState: computed(() => customState.value),
    exportingCsv: ref(false),
    setLanduseLevel: () => undefined,
    setDimension: () => undefined,
    setIndicator: () => undefined,
    toggleMethod: () => undefined,
    setChartType: () => undefined,
    setTopN: next => {
      topN.value = next;
    },
    setCustomRegions,
    resetCustom,
    setOverviewCollapsed: next => {
      overviewCollapsed.value = next;
    },
    retry: () => undefined,
    exportCsv
  };
  return { stats, overviewCollapsed, resetCustom, setCustomRegions, exportCsv, canResetCustom };
}

afterEach(() => {
  charts.length = 0;
  observed.clear();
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

    // 触发 datazoom 事件并推进一帧动画帧，验证实时更新 X 轴防重叠配置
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

  it('统计配置区标题简洁为“统计配置”与“重置”，不含二次筛选表述，支持行政区划多选与上限回退', async () => {
    const warn = vi.spyOn(ElMessage, 'warning').mockImplementation(() => ({ close: () => undefined }));
    const { stats, resetCustom, canResetCustom } = makeStats(buildManyItemsResult(), ['sum'], '15', {
      setCustomRegions: codes =>
        codes.length > 2 ? { accepted: false, reason: '当前最多同时选择 9 个区县' } : { accepted: true }
    });
    const wrapper = mount(CustomStatView, { props: { stats } });
    await nextTick();

    const text = wrapper.text();
    expect(text).toContain('统计配置');
    expect(text).toContain('行政区划');
    expect(text).toContain('重置');
    expect(text).not.toContain('二次筛选');
    expect(text).not.toContain('二次统计');
    expect(text).not.toContain('二次分析');

    const resetBtn = wrapper.get('[data-custom-stat-reset]');
    expect(resetBtn.attributes('disabled')).toBeDefined();
    canResetCustom.value = true;
    await nextTick();
    expect(resetBtn.attributes('disabled')).toBeUndefined();
    await resetBtn.trigger('click');
    expect(resetCustom).toHaveBeenCalledTimes(1);

    expect(wrapper.find('[data-custom-region-cascader]').exists()).toBe(true);
    expect(wrapper.find('[data-custom-region-locked]').exists()).toBe(false);

    // 触发超出数量上限时提示警告并重挂载级联选择器以清除未生效勾选
    const cascader = wrapper.findComponent(ElCascader);
    cascader.vm.$emit('update:modelValue', ['320102', '320104', '320105']);
    await nextTick();
    expect(warn).toHaveBeenCalledWith({ message: '当前最多同时选择 9 个区县', grouping: true });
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

    expect(wrapper.find('[data-custom-region-cascader]').exists()).toBe(false);
    const locked = wrapper.get('[data-custom-region-locked]');
    expect(locked.get<HTMLInputElement>('input').element.value).toBe('南京市 / 玄武区');
    expect(locked.get<HTMLInputElement>('input').element.disabled).toBe(true);
    expect(wrapper.find('[data-custom-stat-toolbar]').exists()).toBe(true);
    expect(wrapper.text()).toContain('统计维度仅支持属性条件中已选中的非数值型字段：QSXZ');
  });

  it('行政区划下拉展开期间连续勾选仅暂存草稿，收起面板后统一提交一次；下拉关闭时清空立即生效', async () => {
    const { stats, setCustomRegions } = makeStats(buildManyItemsResult(), ['sum'], '15');
    const wrapper = mount(CustomStatView, { props: { stats } });
    await nextTick();

    const cascader = wrapper.findComponent(ElCascader);
    // 展开下拉连续勾选 2 个区县：期间不发请求
    cascader.vm.$emit('visibleChange', true);
    cascader.vm.$emit('update:modelValue', ['320102']);
    cascader.vm.$emit('update:modelValue', ['320102', '320104']);
    await nextTick();
    expect(setCustomRegions).toHaveBeenCalledTimes(0);

    // 收起下拉面板：一次性提交合并后的区划列表
    cascader.vm.$emit('visibleChange', false);
    await nextTick();
    expect(setCustomRegions).toHaveBeenCalledTimes(1);
    expect(setCustomRegions).toHaveBeenLastCalledWith(['320102', '320104']);

    // 再次展开未作变动直接收起：不重复触发提交
    cascader.vm.$emit('visibleChange', true);
    cascader.vm.$emit('visibleChange', false);
    await nextTick();
    expect(setCustomRegions).toHaveBeenCalledTimes(1);

    // 下拉关闭状态下点清空或移标签：立即提交
    cascader.vm.$emit('update:modelValue', []);
    await nextTick();
    expect(setCustomRegions).toHaveBeenCalledTimes(2);
    expect(setCustomRegions).toHaveBeenLastCalledWith([]);
  });

  it('行政区划下拉未收起时切换页签、点导出 CSV 或卸载，均把草稿提交到原对象而非串写新对象', async () => {
    const calls: string[] = [];
    const { stats, setCustomRegions, exportCsv } = makeStats(buildManyItemsResult(), ['sum'], '15', {
      setCustomRegions: (codes, target) => {
        calls.push(`set:${target?.key ?? 'active'}:${codes.join(',')}`);
        return { accepted: true };
      },
      exportCsv: async () => {
        calls.push('export');
        return true;
      }
    });
    const wrapper = mount(CustomStatView, { props: { stats, targetKey: 'layer_a' } });
    await nextTick();

    // 展开但未修改就切换页签：不产生多余提交
    const cascader = wrapper.findComponent(ElCascader);
    cascader.vm.$emit('visibleChange', true);
    await wrapper.setProps({ targetKey: 'layer_b' });
    await nextTick();
    expect(setCustomRegions).toHaveBeenCalledTimes(0);

    // 在 layer_b 展开并勾选玄武区后直接切回 layer_a：草稿精准提交回 layer_b
    cascader.vm.$emit('visibleChange', true);
    cascader.vm.$emit('update:modelValue', ['320102']);
    await wrapper.setProps({ targetKey: 'layer_a' });
    await nextTick();
    expect(setCustomRegions).toHaveBeenCalledTimes(1);
    expect(setCustomRegions).toHaveBeenLastCalledWith(['320102'], { key: 'layer_b', scope: DEFAULT_SCOPE });

    // 展开并勾选秦淮区后直接点“导出 CSV”：先落盘草稿再调用 exportCsv
    calls.length = 0;
    cascader.vm.$emit('visibleChange', true);
    cascader.vm.$emit('update:modelValue', ['320104']);
    const exportBtn = required(
      wrapper.findAll('button').find(btn => btn.text().includes('导出 CSV')),
      '导出 CSV 按钮'
    );
    await exportBtn.trigger('click');
    await nextTick();
    expect(exportCsv).toHaveBeenCalledTimes(1);
    expect(calls).toStrictEqual(['set:layer_a:320104', 'export']);

    // 展开并勾选建邺区后直接卸载（切回表格/统计图表）：卸载前自动提交到 layer_a
    calls.length = 0;
    cascader.vm.$emit('visibleChange', true);
    cascader.vm.$emit('update:modelValue', ['320105']);
    wrapper.unmount();
    expect(calls).toStrictEqual(['set:layer_a:320105']);
  });

  it('统计指标下拉支持搜索且无单位指标不带空括号，指标未就绪时不闪烁配置栏', async () => {
    const { stats: loadingStats } = makeStats(buildManyItemsResult(), ['sum'], '15', {
      state: { kind: 'loading' },
      indicators: []
    });
    const loadingWrapper = mount(CustomStatView, { props: { stats: loadingStats } });
    await nextTick();
    expect(loadingWrapper.find('[data-custom-stat-toolbar]').exists()).toBe(false);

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

    // 后端未返回任何统计指标时展示空态引导并支持切回属性表格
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
});
