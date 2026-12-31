import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import { provideMap } from '@mx/map-vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { useBasemap } from '@/shared/map/basemap/useBasemap';
import { type Boundaries, useBoundaries } from '@/shared/map/boundary/useBoundaries';
import { JIANGSU_CAMERA } from '@/shared/map/jiangsu';
import { required } from '@/shared/testing/required';
import { type Composition, sampleComposition } from '../compose/composition';
import { type ReasoningLog, useReasoningLog } from '../composables/useReasoningLog';
import { useRunFlow } from '../composables/useRunFlow';
import { useSimulationMap } from '../composables/useSimulationMap';
import { type SimulationResult, useSimulationResult } from '../composables/useSimulationResult';
import { type SimulationRun, useSimulationRun } from '../composables/useSimulationRun';
import { useUserPause } from '../composables/useUserPause';
import { ManualClock } from '../engine/test-clock';
import { THINK_MS } from '../flow/frame';
import { createCalculator } from '../model/calculator';
import { defaultParams } from '../model/params';
import { areaScope } from '../model/scope';
import { NINGZHEN_RINGS, testArea } from '../model/test-area';
import { loadTestAtlas } from '../model/test-atlas';
import type { RunView } from '../result/result-view';
import { FlowChart } from './FlowChart';
import { ReasoningPanel } from './ReasoningPanel';
import { RunStage } from './RunStage';

// 规划步骤 1300 毫秒，每步先想 1100 毫秒；各步的时长按推理的话多少给，推进这么久一定计算完
const PLANNING = 1300;
const ENOUGH = 120_000;

async function mountRun(composition: Composition = sampleComposition()) {
  const calculator = createCalculator(await loadTestAtlas());
  const clock = new ManualClock();
  let run: SimulationRun | undefined;
  let log: ReasoningLog | undefined;
  let owner: SimulationResult | undefined;
  let boundaries: Boundaries | undefined;
  const view = ref<RunView>('flow');
  const mapAvailable = ref(true);
  const scopeEditing = ref(false);
  const Host = defineComponent({
    setup() {
      const owned = useSimulationRun(clock);
      run = owned;
      log = useReasoningLog(owned);
      const flow = useRunFlow(owned);
      const userPause = useUserPause(owned);
      // 只有会话没有画布（MapCanvas 换成空的）：地图的分组照常推导，镜头操作等视图就绪（测试里不会就绪）
      const map = provideMap({ groups: [], camera: JIANGSU_CAMERA });
      const result = useSimulationResult(owned);
      owner = result;
      const simulationMap = useSimulationMap(owned, map, result);
      const basemap = useBasemap({ tianditu: null });
      const ownedBoundaries = useBoundaries();
      boundaries = ownedBoundaries;
      return () => (
        <RunStage
          run={owned}
          model={{ status: 'ready', calculator }}
          flow={flow}
          log={log ?? useReasoningLog(owned)}
          userPause={userPause}
          result={result}
          simulationMap={simulationMap}
          basemap={basemap}
          boundaries={ownedBoundaries}
          goToDefaultView={() => undefined}
          mapAvailable={mapAvailable.value}
          scopeEditing={scopeEditing.value}
          view={view.value}
          onUpdate:view={next => (view.value = next)}
        />
      );
    }
  });
  const wrapper = mount(Host, { attachTo: document.body, global: { stubs: { MapCanvas: true } } });
  const started = required(run, '计算的拥有者');
  required(log, '时间线').begin([{ speaker: 'user', text: '计算全省三项指标' }]);
  started.start(composition, calculator);
  await flushPromises();
  return {
    wrapper,
    run: started,
    log: required(log, '时间线'),
    result: required(owner, '结果的拥有者'),
    boundaries: required(boundaries, '行政区边界的拥有者'),
    view,
    clock,
    mapAvailable,
    scopeEditing
  };
}

type Mounted = Awaited<ReturnType<typeof mountRun>>;

const button = ({ wrapper }: Mounted, text: string) =>
  required(
    wrapper.findAll('button').find(item => item.text() === text),
    `"${text}"按钮`
  );
// 时间线的条目、流程图的节点
const entries = ({ wrapper }: Mounted) => wrapper.findAll('[class*="_timeline_"] > li').map(item => item.text());
const nodes = ({ wrapper }: Mounted): Record<string, string> =>
  Object.fromEntries(
    wrapper.findAll('[data-node]').map((node): [string, string] => [node.attributes('data-node') ?? '', node.attributes('data-status') ?? ''])
  );
const advance = async ({ clock }: Mounted, ms: number) => {
  await clock.advance(ms);
  await flushPromises();
};
const titles = ({ wrapper }: Mounted) => wrapper.findAll('h2').map(title => title.text());
// 左侧计算结果的一条指标
const item = ({ wrapper }: Mounted, name: string) =>
  required(
    wrapper.findAll('[aria-expanded]').find(head => head.text().startsWith(name)),
    `"${name}"这一条`
  );

// 行政区边界的浮层挂在 body 下
const boundariesPopover = () => {
  const element = document.querySelector('[data-map-options="boundaries"]');
  return element instanceof HTMLElement ? new DOMWrapper(element) : null;
};

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('RunStage', () => {
  it('时间线先是指令和"正在规划"，开始一步加一条：先思考（轮换的提示），再逐字打出；下一步是虚影；流程图从条件解析长出来', async () => {
    const mounted = await mountRun();
    const { run, wrapper } = mounted;
    // jsdom 没有动画帧：重画一次，代替逐帧刷新
    const redraw = async () => {
      wrapper.findComponent(ReasoningPanel).vm.$forceUpdate();
      await flushPromises();
    };
    // 用户的话右侧是"我"的头像
    expect(entries(mounted)).toEqual(['计算全省三项指标我', '正在规划计算步骤…', '下一步 · 条件解析']);
    expect(nodes(mounted)).toEqual({});

    await advance(mounted, PLANNING + 300);
    await redraw();
    expect(entries(mounted).slice(1)).toEqual(['条件解析进行中正在理解指令…', '下一步 · 数据准备']);
    expect(wrapper.get('[role="status"]').text()).toBe('计算中 · 条件解析');
    // 想了半秒多，提示换成下一句；想完开始打字
    await advance(mounted, 400);
    await redraw();
    expect(entries(mounted)[1]).toBe('条件解析进行中正在拆分年份、范围和指标…');
    await advance(mounted, THINK_MS - 700 + 300);
    await redraw();
    expect(entries(mounted)[1]).toMatch(/^条件解析进行中解析指令：/);

    // 条件解析结束、数据准备刚开始（还在想）：条件解析的节点完成，三路数据还没长出
    await advance(mounted, run.state.value.durations.parse - 1400 + 10);
    expect(nodes(mounted)).toEqual({ parse: 'done' });
    expect(entries(mounted).at(-2)).toBe('数据准备进行中正在连接人口库…');
  });

  it('暂停按钮：计算停住、写已暂停，再点继续；和打开人工干预的暂停互不影响', async () => {
    const mounted = await mountRun();
    const { run, wrapper } = mounted;
    await advance(mounted, PLANNING + 300);
    // 主次：暂停是主按钮，人工干预是默认按钮，停止是红色朴素按钮
    expect(button(mounted, '暂停').classes()).toContain('el-button--primary');
    expect(button(mounted, '人工干预').classes()).not.toContain('el-button--primary');
    expect(button(mounted, '停止').classes()).toEqual(expect.arrayContaining(['el-button--danger', 'is-plain']));
    await button(mounted, '暂停').trigger('click');
    expect(run.state.value.paused).toBe(true);
    expect(button(mounted, '继续').classes()).toContain('el-button--primary');
    expect(wrapper.get('[role="status"]').text()).toBe('已暂停 · 条件解析');
    expect(wrapper.find('[class*="_paused_"]').exists()).toBe(true);

    // 人工干预在流程图右上角：打开时镜头让出右边，不挡住正在生长的树
    expect(wrapper.getComponent(FlowChart).props('reserveRight')).toBe(0);
    await button(mounted, '人工干预').trigger('click');
    expect(wrapper.getComponent(FlowChart).props('reserveRight')).toBe(424);
    // 打开时是浅色的主色
    expect(button(mounted, '人工干预').classes()).toEqual(expect.arrayContaining(['el-button--primary', 'is-plain']));
    await wrapper.get('[aria-label="关闭人工干预"]').trigger('click');
    expect(wrapper.getComponent(FlowChart).props('reserveRight')).toBe(0);
    expect(run.state.value.paused).toBe(true);
    await button(mounted, '继续').trigger('click');
    expect(run.state.value.paused).toBe(false);
  });

  it('完成后节点都完成，时间线每步收成摘要；标题栏只留阶段和视图切换，地图这时才挂上', async () => {
    const mounted = await mountRun();
    const { wrapper } = mounted;
    expect(wrapper.find('map-canvas-stub').exists()).toBe(false);
    expect(wrapper.getComponent(ReasoningPanel).find('footer').exists()).toBe(false);
    await advance(mounted, ENOUGH);

    expect(new Set(Object.values(nodes(mounted)))).toEqual(new Set(['done']));
    // "查看结果""调整条件"固定在左侧 AI计算的底部，流程图里没有
    const footer = wrapper.getComponent(ReasoningPanel).get('footer');
    expect(footer.findAll('button').map(found => found.text())).toEqual(['查看结果', '调整条件']);
    expect(wrapper.getComponent(FlowChart).text()).not.toContain('查看结果');
    const parse = required(
      wrapper.findAll('[class*="_timeline_"] > li').find(entry => entry.text().startsWith('条件解析')),
      '条件解析这一条'
    );
    expect(parse.text()).toBe('条件解析完成2026 年 · 全省 · 3 项');
    await parse.get('button').trigger('click');
    expect(parse.text()).toContain('解析指令：计算 2026 年全省的 3 项指标。');

    expect(wrapper.find('[class*="_state_"][role="status"]').exists()).toBe(false);
    expect(['暂停', '人工干预', '停止'].map(text => wrapper.findAll('button').some(found => found.text() === text))).toEqual([false, false, false]);
    expect(wrapper.get('[aria-label="主区视图"]').text()).toBe('计算流程计算结果');
    expect(wrapper.find('map-canvas-stub').exists()).toBe(true);

    // 底部的"调整条件"回到条件配置
    await required(
      footer.findAll('button').find(found => found.text() === '调整条件'),
      '底部的"调整条件"'
    ).trigger('click');
    expect(mounted.run.state.value.status).toBe('idle');
  });

  it('查看结果：左侧换成计算结果、主区换成地图；每项指标写结果，选中的展开各市；切回计算流程时是 AI计算', async () => {
    const mounted = await mountRun();
    const { wrapper, view } = mounted;
    await advance(mounted, ENOUGH);

    await button(mounted, '查看结果').trigger('click');
    expect(view.value).toBe('result');
    expect(titles(mounted)).toContain('计算结果');
    expect(titles(mounted)).not.toContain('AI计算');
    expect(item(mounted, '公园绿地覆盖率').text()).toBe('公园绿地覆盖率57.1%');
    expect(item(mounted, '公园绿地覆盖率').attributes('aria-expanded')).toBe('true');
    expect(wrapper.findAll('[aria-label^="放大到"]').filter(row => row.element.tagName === 'BUTTON')).not.toHaveLength(0);
    // 行政区划没有覆盖占比这一列
    expect(wrapper.get('[class*="_rankHead_"]').text()).toBe('各市');
    expect(wrapper.find('[class*="_ratio_"]').exists()).toBe(false);
    expect(wrapper.get('[aria-label="图例"]').text()).toContain('公园绿地覆盖率2026 年 · 单位 %');
    // 右下角是地图控制栏（不支持三维，没有 2D/3D）和底图卡片（ADR 0111）
    const controls = wrapper.get('[aria-label="地图视角"]');
    expect(controls.find('button[aria-label="默认视角"]').exists()).toBe(true);
    expect(controls.find('button[aria-label="三维"]').exists()).toBe(false);
    expect(wrapper.find('button[aria-label^="底图："]').exists()).toBe(true);

    await wrapper.get('[aria-label="主区视图"] input[value="flow"]').setValue(true);
    expect(view.value).toBe('flow');
    expect(titles(mounted)).toContain('AI计算');
  });

  it('自定义范围的排行多一列覆盖占比（ADR 0131）：列头写明，部分覆盖是橙色，提示说结果只算这部分、各覆盖几个区县', async () => {
    const area = await testArea(await loadTestAtlas(), NINGZHEN_RINGS);
    const composition = sampleComposition();
    const mounted = await mountRun({ ...composition, conditions: { ...composition.conditions, scope: areaScope(area) } });
    const { wrapper } = mounted;
    await advance(mounted, ENOUGH);
    await button(mounted, '查看结果').trigger('click');

    expect(wrapper.get('[class*="_rankHead_"]').text()).toBe('各市覆盖占比');
    expect(wrapper.find('[class*="_rankNote_"]').exists()).toBe(false);
    const ratios = wrapper.findAll('[class*="_ratio_"]');
    expect(ratios).toHaveLength(area.cityCodes.length);
    const first = required(ratios[0], '第一行的覆盖占比');
    expect(first.text()).toMatch(/^[\d.]+%$/);
    expect(first.classes().join(' ')).toContain('ratioPartial');
    await first.trigger('mouseenter');
    await vi.waitFor(() => expect(document.body.textContent).toContain('，仅统计范围内部分'));
    expect(document.body.textContent).toMatch(/（(完整覆盖 \d+ 个、)?部分覆盖 \d+ 个 \/ 共 \d+ 区县）/);
  });

  it('行政区边界在结果地图的控制栏（ADR 0128）：勾选改页面的拥有者；切到计算流程时浮层隐藏，切回来还在', async () => {
    const mounted = await mountRun();
    const { wrapper, view, boundaries } = mounted;
    await advance(mounted, ENOUGH);
    await button(mounted, '查看结果').trigger('click');
    const entry = () => wrapper.get('[aria-label="地图视角"] button[aria-label="行政区边界"]');

    await entry().trigger('click');
    expect(entry().attributes('aria-pressed')).toBe('true');
    await vi.waitFor(() => expect(boundariesPopover()?.isVisible()).toBe(true));
    await boundariesPopover()?.get('label[aria-label="县界"] input').setValue(true);
    expect(boundaries.visible.value.county).toBe(true);

    view.value = 'flow';
    await flushPromises();
    expect(entry().attributes('aria-pressed')).toBe('false');
    await vi.waitFor(() => expect(boundariesPopover()?.isVisible() ?? false).toBe(false));

    view.value = 'result';
    await flushPromises();
    expect(entry().attributes('aria-pressed')).toBe('true');
    await vi.waitFor(() => expect(boundariesPopover()?.isVisible()).toBe(true));
  });

  it('看结果：换指标、年度，悬停一市（地图描边）、点一市放大、返回计算范围；调整条件回到条件配置', async () => {
    const mounted = await mountRun({ ...sampleComposition(), conditions: { ...sampleComposition().conditions, years: [2025, 2026] } });
    const { wrapper, result, run } = mounted;
    await advance(mounted, ENOUGH);
    await button(mounted, '查看结果').trigger('click');

    await item(mounted, '人均公园绿地').trigger('click');
    expect(wrapper.find('[aria-label="地图着色"]').exists()).toBe(false);
    await wrapper.get('[aria-label="年度"] input[value="2025"]').setValue(true);
    expect(result.selection.value).toEqual({ indicatorId: 'A-39', year: 2025, cityCode: null });
    expect(item(mounted, '人均公园绿地').attributes('aria-expanded')).toBe('true');
    expect(wrapper.get('[aria-label="图例"]').text()).toContain('2025 年 · 单位 m²');

    const suzhou = required(
      wrapper.findAll('button[aria-label="放大到苏州"]').at(0),
      '苏州这一行'
    );
    await suzhou.trigger('mouseenter');
    expect(result.hoverCity.value).toBe('320500');
    await suzhou.trigger('click');
    expect(result.selection.value?.cityCode).toBe('320500');
    await button(mounted, '返回计算范围').trigger('click');
    expect(result.selection.value?.cityCode).toBeNull();

    await button(mounted, '调整条件').trigger('click');
    expect(run.state.value.status).toBe('idle');
  });

  it('看结果时说"回看计算流程"：回到 AI计算，回复先想一下再逐字打完，不停在"正在思考"', async () => {
    // 回复按动画帧逐字打出：假的动画帧和时间
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const mounted = await mountRun();
    const { log, view } = mounted;
    await advance(mounted, ENOUGH);
    await button(mounted, '查看结果').trigger('click');

    // 同对话栏（useRunConversation）：回复先记在时间线上，再切回流程图，AI计算这时才挂上
    log.ai('回到计算流程。');
    view.value = 'flow';
    await flushPromises();
    expect(entries(mounted).at(-1)).toBe('正在思考…');
    vi.advanceTimersByTime(2000);
    await flushPromises();
    expect(entries(mounted).at(-1)).toBe('回到计算流程。');
  });

  it('完成后点流程图的评价节点：看这项指标的结果', async () => {
    const mounted = await mountRun();
    const { wrapper, result, view } = mounted;
    await advance(mounted, ENOUGH);

    await wrapper.get('[aria-label="看人均公园绿地的结果"]').trigger('click');
    expect(view.value).toBe('result');
    expect(result.selection.value?.indicatorId).toBe('A-39');
  });

  it('干预重算：受影响的节点标为待更新，时间线旧的一条标"已调整"，重算时另加一条', async () => {
    const mounted = await mountRun();
    const { run } = mounted;
    await advance(mounted, ENOUGH);
    run.apply({ ...defaultParams(), recognition: 'intersect' });
    await flushPromises();

    expect(nodes(mounted)['sa:B-65:0']).toBe('stale');
    expect(nodes(mounted).qc).toBe('done');
    const adjusted = entries(mounted).filter(text => text.includes('已调整'));
    expect(adjusted.map(text => text.slice(0, 4))).toEqual(['空间分析', '指标计算', '结论生成']);
    await advance(mounted, 2000);
    expect(entries(mounted).at(-2)).toMatch(/^空间分析重算进行中/);
  });

  it('悬停时间线的一步，流程图里这一列以外的节点变淡', async () => {
    const mounted = await mountRun();
    const { wrapper } = mounted;
    await advance(mounted, ENOUGH);
    const prep = required(
      wrapper.findAll('[class*="_timeline_"] > li').find(entry => entry.text().startsWith('数据准备')),
      '数据准备这一条'
    );
    await prep.trigger('mouseenter');
    const dim = (key: string) => wrapper.get(`[data-node="${key}"]`).classes().some(name => name.includes('_dim_'));
    expect([dim('pop'), dim('parse'), dim('report')]).toEqual([false, true, true]);
    await prep.trigger('mouseleave');
    expect(dim('parse')).toBe(false);
  });
});

describe('RunStage 范围弹窗开着时（ADR 0129）', () => {
  it('标题栏写正在选择范围；结果地图让开，关上后回来', async () => {
    const mounted = await mountRun();
    const { wrapper, mapAvailable, scopeEditing } = mounted;
    scopeEditing.value = true;
    await flushPromises();
    expect(wrapper.get('[role="status"]').text()).toBe('已暂停 · 正在选择范围');
    scopeEditing.value = false;
    await advance(mounted, ENOUGH);
    expect(wrapper.find('map-canvas-stub').exists()).toBe(true);

    mapAvailable.value = false;
    await flushPromises();
    expect(wrapper.find('map-canvas-stub').exists()).toBe(false);
    mapAvailable.value = true;
    await flushPromises();
    expect(wrapper.find('map-canvas-stub').exists()).toBe(true);
  });
});
