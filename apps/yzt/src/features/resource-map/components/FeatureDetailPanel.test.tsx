import type { Point } from 'geojson';
import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, shallowRef } from 'vue';
import { FEATURE_PICK_TOOL } from '@/shared/map/toolbar/toolbar-items';
import type { ResourceTreeCategory } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import type { DetailSpec, DetailSpecOf } from '../detail-fields';
import { NO_FILTER } from '../feature-filter';
import type { PickCandidate, PickResource } from '../feature-query';
import type { CandidateList, FeatureDetailStatus, FeaturePick, FeaturePickState } from '../composables/useFeaturePick';
import type { RelatedSummary } from '../composables/useRelatedSummary';
import type { RelatedStatus } from '../related';
import { FeatureDetailPanel } from './FeatureDetailPanel';
import styles from './FeatureDetailPanel.module.scss';
import { FeatureDetailWindow } from './FeatureDetailWindow';

// 测试用的详情登记，不依赖真实资源的登记：标题取空间类型，分类取利用状态，三个必显字段（一个是面积），隐藏 cc
const PARCEL_SPEC = vi.hoisted(
  (): DetailSpec => ({
    title: ['kind'],
    category: ['status'],
    fields: [
      { field: 'kind', label: '空间类型', always: true },
      { field: 'status', label: '利用状态', always: true },
      { field: 'farea', label: '占地面积', always: true, format: { kind: 'area', zeroIsEmpty: true } }
    ],
    hidden: ['cc']
  })
);
vi.mock('../detail-fields', async importOriginal => {
  const actual = await importOriginal<typeof import('../detail-fields')>();
  return { ...actual, detailSpecOf: (code: string) => (code === 'test_parcel' ? PARCEL_SPEC : actual.detailSpecOf(code)) };
});

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };

const tree: ResourceTreeCategory[] = [
  {
    code: null,
    name: '测试',
    children: [
      { code: 'bgdc_dltb', name: '地类图斑', geoType: 'Polygon', yearList: [2022] },
      { code: 'szy_kt', name: '坑塘', geoType: 'Polygon', yearList: [2025] },
      { code: 'test_parcel', name: '产业地块', geoType: 'Polygon', yearList: [2026] }
    ]
  }
];
const CATALOG = buildCatalog(tree);

function targetOf(code: string, year: number): PickResource {
  const resource = CATALOG.resources.get(code);
  if (!resource) {
    throw new Error(`测试目录里没有 ${code}`);
  }
  return { resource, year, sourceId: `resources-${code}`, layerCode: `${code}_${year}`, filter: NO_FILTER };
}

const DLTB = targetOf('bgdc_dltb', 2022);
const SZY = targetOf('szy_kt', 2025);
const PARCEL = targetOf('test_parcel', 2026);

function candidate(target: PickResource, index: number, properties: Record<string, unknown>): PickCandidate {
  const guid = String(index).repeat(32);
  return { key: `${target.sourceId}:${guid}`, target, guid, properties, origin: 'rendered', distance: 0 };
}

const FIRST = candidate(DLTB, 1, { guid: '1'.repeat(32), dlmc: '水田', dlbm: '0101', bsm: '3201' });
const SECOND = candidate(DLTB, 2, { guid: '2'.repeat(32), dlmc: '', dlbm: '0103' });
const LIST: CandidateList = { id: 1, mode: 'pick', target: DLTB, candidates: [FIRST, SECOND], pages: null };
// 框选出的几千个候选，名称是前缀加序号
const many = (prefix: string) =>
  Array.from({ length: 3000 }, (_, index) => candidate(DLTB, index, { dlmc: `${prefix} ${index}` }));
const POINT: Point = { type: 'Point', coordinates: [119, 33] };

/** 只记调用的拥有者：状态和详情由测试设置 */
function fakePick(initial: FeaturePickState, initialDetail: FeatureDetailStatus | null = null) {
  const state = shallowRef(initial);
  const detail = shallowRef(initialDetail);
  const pick: FeaturePick = {
    state,
    boxDraft: computed(() => null),
    hint: computed(() => null),
    detail: computed(() => detail.value),
    tools: { [FEATURE_PICK_TOOL]: { persistent: true } },
    choose: vi.fn<FeaturePick['choose']>(),
    open: vi.fn<FeaturePick['open']>(),
    back: vi.fn<FeaturePick['back']>(),
    loadMore: vi.fn<FeaturePick['loadMore']>(),
    retry: vi.fn<FeaturePick['retry']>(),
    locate: vi.fn<FeaturePick['locate']>(),
    close: vi.fn<FeaturePick['close']>(),
    deriveGroup: () => ({ sources: {}, layers: [] }),
    labelEmphasis: computed(() => null),
    deriveLabelsGroup: () => ({ sources: {}, layers: [] })
  };
  return { pick, state, detail };
}

/** 页面创建地图，渲染面板（面板登记为悬浮元素，要在 provideMap 下面）；不传登记时用默认的登记表 */
function mountPanel(pick: FeaturePick, specOf?: DetailSpecOf, related?: RelatedSummary) {
  const Page = defineComponent(() => {
    provideMap({ groups: ['selection'], camera: CAMERA });
    return () => <FeatureDetailPanel pick={pick} specOf={specOf} related={related} />;
  });
  return mount(Page);
}

/** 只记调用的挂接汇总：状态由测试设置 */
function fakeRelated(initial: RelatedStatus | null) {
  const status = shallowRef(initial);
  const related: RelatedSummary = { status, retry: vi.fn<RelatedSummary['retry']>() };
  return { related, status };
}

// 传入的登记：产业地块换成标题取名称、运行状态是停用时有警示条的登记（同一个资源，和 PARCEL_SPEC 分得开）
const SITE_SPEC: DetailSpec = {
  title: ['name'],
  category: [],
  fields: [
    { field: 'name', label: '名称', always: true },
    { field: 'state', label: '运行状态', always: true }
  ],
  alert: { field: 'state', values: ['停用'] }
};
const siteSpecOf: DetailSpecOf = code => (code === 'test_parcel' ? SITE_SPEC : null);

// 面板里从上到下的几块：标题、提示条（按语气）、字段表
const blocks = (wrapper: VueWrapper) =>
  [...wrapper.get('[data-feature-detail-panel]').element.children].map(child => {
    if (child.classList.contains(styles.heading)) {
      return 'heading';
    }
    return child.getAttribute('data-notice') ?? child.tagName.toLowerCase();
  });

function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAll('button').find(item => item.text() === text);
  if (!found) {
    throw new Error(`没有"${text}"按钮`);
  }
  return found;
}

afterEach(() => {
  vi.useRealTimers();
});

// jsdom 没有实现元素的 scrollTo，虚拟列表回到顶部要用：按 top 设置 scrollTop
beforeAll(() => {
  Object.defineProperty(Element.prototype, 'scrollTo', {
    configurable: true,
    value(this: Element, options: ScrollToOptions) {
      this.scrollTop = options.top ?? this.scrollTop;
    }
  });
});

afterAll(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollTo');
});

const rows = (wrapper: VueWrapper) =>
  wrapper.findAll('dl > div').map(row => [row.get('dt').text(), row.get('dd').text()]);

// 候选的每一行：序号、名称、分类
const candidateRows = (wrapper: VueWrapper) =>
  wrapper.findAll('li').map(item => item.findAll('button > span').map(span => span.text()));

const titleOf = (wrapper: VueWrapper) => wrapper.get('h3').text();

const notice = (wrapper: VueWrapper, tone: string) => wrapper.find(`[data-notice="${tone}"]`);

// 还在加载的值（挂接的汇总）
const pendingCells = (wrapper: VueWrapper) => wrapper.findAll('dd[data-pending]');

describe('FeatureDetailPanel', () => {
  it('候选列表：标题是资源名，下面是年份和个数；每行是序号、名称和分类，没有名称的写"未命名"；点一行选中它', async () => {
    const { pick } = fakePick({ kind: 'candidates', list: LIST, more: { kind: 'idle' } });
    const wrapper = mountPanel(pick);
    // 虚拟列表在容器挂载后的下一轮渲染出行
    await nextTick();

    expect(titleOf(wrapper)).toBe('地类图斑');
    expect(wrapper.text()).toContain('2022 · 共 2 个');
    expect(candidateRows(wrapper)).toStrictEqual([
      ['1', '水田', '0101'],
      ['2', '未命名', '0103']
    ]);

    await wrapper.findAll('li button')[1]?.trigger('click');
    // 拥有者按对象身份确认候选在列表里，交过去的要是列表里的原对象，不能是响应式代理
    expect(vi.mocked(pick.choose).mock.calls[0]?.[0]).toBe(SECOND);
    expect(wrapper.findAll('button').some(item => item.text() === '加载更多')).toBe(false);
  });

  it('过滤着的后端结果（ADR 0173）：没筛完时写已列出的和还没筛的，筛完了才写"共"', () => {
    const partial: CandidateList = { ...LIST, pages: { geometry: POINT, loaded: 1, total: 45, filtered: true } };
    const first = mountPanel(fakePick({ kind: 'candidates', list: partial, more: { kind: 'idle' } }).pick);
    expect(first.text()).toContain('2022 · 已筛出 2 个，15 个未筛');
    expect(first.findAll('button').some(item => item.text() === '加载更多')).toBe(true);

    const done: CandidateList = { ...LIST, pages: { geometry: POINT, loaded: 2, total: 45, filtered: true } };
    const second = mountPanel(fakePick({ kind: 'candidates', list: done, more: { kind: 'idle' } }).pick);
    expect(second.text()).toContain('2022 · 共 2 个');
    expect(second.text()).not.toContain('45');
  });

  it('后端识别还有更多页时可以加载更多，加载中不能再点；失败时显示原因并可以重试', async () => {
    const list: CandidateList = { ...LIST, pages: { geometry: POINT, loaded: 1, total: 45, filtered: false } };
    const { pick, state } = fakePick({ kind: 'candidates', list, more: { kind: 'idle' } });
    const wrapper = mountPanel(pick);

    expect(wrapper.text()).toContain('2022 · 共 45 个，已列出 2 个');
    // 单击的结果没有批量高亮，不提示
    expect(wrapper.text()).not.toContain('放大到 14 级以上');
    await button(wrapper, '加载更多').trigger('click');
    expect(pick.loadMore).toHaveBeenCalledOnce();

    state.value = { kind: 'candidates', list, more: { kind: 'loading' } };
    await nextTick();
    expect(button(wrapper, '正在加载…').attributes('disabled')).toBeDefined();

    state.value = { kind: 'candidates', list, more: { kind: 'failed', error: new Error('系统异常') } };
    await nextTick();
    expect(notice(wrapper, 'error').text()).toContain('加载失败：系统异常');
    await button(wrapper, '重试').trigger('click');
    expect(pick.loadMore).toHaveBeenCalledTimes(2);
  });

  it('详情：要素名称作标题，下面是资源和年份；详情到了用完整的属性；没有列表时不能返回，详情到了才能定位', async () => {
    const { pick, detail } = fakePick({ kind: 'detail', candidate: FIRST, back: null }, { kind: 'loading' });
    const wrapper = mountPanel(pick);

    expect(titleOf(wrapper)).toBe('水田');
    expect(wrapper.text()).toContain('地类图斑 · 2022');
    expect(wrapper.findAll('button').some(item => item.text() === '返回列表')).toBe(false);
    expect(wrapper.get('[aria-label="定位到要素"]').attributes('disabled')).toBeDefined();

    const properties = { guid: FIRST.guid, bsm: '3201', dlmc: '旱地' };
    detail.value = { kind: 'ready', detail: { properties, fields: [], geometry: POINT } };
    await nextTick();
    expect(titleOf(wrapper)).toBe('旱地');
    expect(rows(wrapper)).toStrictEqual([
      ['标识码', '3201'],
      ['地类名称', '旱地']
    ]);
    await wrapper.get('[aria-label="定位到要素"]').trigger('click');
    expect(pick.locate).toHaveBeenCalledOnce();
  });

  it('没有值的字段不收起，照返回的顺序列出，值是灰色的"-"；字段名表里没有的显示字段编码', () => {
    const properties = { guid: FIRST.guid, BSM: '3201', ngrade: '7', ZLDWMC: '', name: '-9999', tbmj: -9999 };
    const { pick } = fakePick(
      { kind: 'detail', candidate: FIRST, back: null },
      { kind: 'ready', detail: { properties, fields: [], geometry: POINT } }
    );
    const wrapper = mountPanel(pick);

    expect(rows(wrapper)).toStrictEqual([
      ['标识码', '3201'],
      ['ngrade', '7'],
      ['坐落单位名称', '-'],
      ['name', '-'],
      ['图斑面积', '-']
    ]);
    const dims = wrapper.findAll('dd').map(item => item.attributes('data-empty') !== undefined);
    expect(dims).toStrictEqual([false, false, true, true, true]);
    expect(wrapper.text()).not.toContain('没有值');
    expect(wrapper.findAll('button').some(item => item.text() === '显示')).toBe(false);
  });

  it('有重要字段时默认只列重要字段，"显示全部"切换全部和只显示重要字段，换了要素仍显示全部；没有重要字段时没有按钮', async () => {
    const properties = { dlmc: '旱地', bsm: '3201', tbmj: 12 };
    const fields = [
      { code: 'dlmc', name: '地类', important: true },
      { code: 'bsm', name: null, important: false },
      { code: 'tbmj', name: null, important: true }
    ];
    const { pick, detail } = fakePick(
      { kind: 'detail', candidate: FIRST, back: null },
      { kind: 'ready', detail: { properties, fields, geometry: POINT } }
    );
    const wrapper = mountPanel(pick);
    expect(rows(wrapper)).toStrictEqual([
      ['地类', '旱地'],
      ['图斑面积', '12']
    ]);

    await button(wrapper, '显示全部').trigger('click');
    expect(rows(wrapper)).toStrictEqual([
      ['地类', '旱地'],
      ['标识码', '3201'],
      ['图斑面积', '12']
    ]);

    detail.value = { kind: 'ready', detail: { properties: { ...properties, dlmc: '水田' }, fields, geometry: POINT } };
    await nextTick();
    expect(rows(wrapper)).toHaveLength(3);
    await button(wrapper, '只显示重要字段').trigger('click');
    expect(rows(wrapper)).toHaveLength(2);

    const plain = fields.map(({ code, name }) => ({ code, name, important: false }));
    detail.value = { kind: 'ready', detail: { properties, fields: plain, geometry: POINT } };
    await nextTick();
    expect(rows(wrapper)).toHaveLength(3);
    expect(wrapper.findAll('button').some(item => ['显示全部', '只显示重要字段'].includes(item.text()))).toBe(false);
  });

  it('显示全部以后换到没有重要字段的要素：登记为隐藏的不列；字段全是重要字段时没有按钮', async () => {
    const properties = { dlmc: '旱地', bsm: '3201', secret: 'x' };
    const fields = [
      { code: 'dlmc', name: '地类', important: true },
      { code: 'bsm', name: null, important: false },
      { code: 'secret', name: null, important: false }
    ];
    const spec: DetailSpec = { title: [], category: [], fields: [], hidden: ['secret'] };
    const { pick, detail } = fakePick(
      { kind: 'detail', candidate: FIRST, back: null },
      { kind: 'ready', detail: { properties, fields, geometry: POINT } }
    );
    const wrapper = mountPanel(pick, () => spec);
    await button(wrapper, '显示全部').trigger('click');
    expect(rows(wrapper).map(([label]) => label)).toContain('secret');

    const plain = fields.map(({ code, name }) => ({ code, name, important: false }));
    detail.value = { kind: 'ready', detail: { properties, fields: plain, geometry: POINT } };
    await nextTick();
    expect(rows(wrapper).map(([label]) => label)).not.toContain('secret');

    const important = fields.map(({ code, name }) => ({ code, name, important: true }));
    detail.value = { kind: 'ready', detail: { properties, fields: important, geometry: POINT } };
    await nextTick();
    expect(rows(wrapper)).toHaveLength(3);
    expect(wrapper.findAll('button').some(item => ['显示全部', '只显示重要字段'].includes(item.text()))).toBe(false);
  });

  it('从列表进入的详情可以返回列表', async () => {
    const { pick } = fakePick({ kind: 'detail', candidate: FIRST, back: { list: LIST, camera: CAMERA } }, null);
    const wrapper = mountPanel(pick);

    await button(wrapper, '返回列表').trigger('click');

    expect(pick.back).toHaveBeenCalledOnce();
  });

  it('详情失败时显示原因并可以重试；不能查详情的资源列出地图上的属性，没有"定位"', async () => {
    const error = new Error('系统异常');
    const failed = fakePick({ kind: 'detail', candidate: FIRST, back: null }, { kind: 'failed', error });
    const wrapper = mountPanel(failed.pick);

    expect(notice(wrapper, 'error').text()).toContain('详情加载失败：系统异常');
    await button(wrapper, '重试').trigger('click');
    expect(failed.pick.retry).toHaveBeenCalledOnce();

    const pond = candidate(SZY, 3, { guid: '3'.repeat(32), name: '某坑塘', mj: 120 });
    const unsupported = fakePick({ kind: 'detail', candidate: pond, back: null }, { kind: 'unsupported' });
    const other = mountPanel(unsupported.pick);
    expect(titleOf(other)).toBe('某坑塘');
    expect(rows(other)).toStrictEqual([
      ['name', '某坑塘'],
      ['mj', '120']
    ]);
    expect(other.find('[aria-label="定位到要素"]').exists()).toBe(false);
  });

  it('不能查详情的资源：说明不常显，放在说明行后面图标的提示里，键盘能聚焦，读屏名称是同一句', async () => {
    const tip = '这个资源暂不支持查询完整信息，下面是地图上的属性';
    const pond = candidate(SZY, 3, { guid: '3'.repeat(32), name: '某坑塘', mj: 120 });
    const unsupported = fakePick({ kind: 'detail', candidate: pond, back: null }, { kind: 'unsupported' });
    const wrapper = mountPanel(unsupported.pick);

    expect(wrapper.find('[data-notice]').exists()).toBe(false);
    expect(document.body.textContent).not.toContain(tip);
    const hint = wrapper.get('[data-detail-hint]');
    expect(hint.text()).toBe('');
    expect(hint.attributes()).toMatchObject({ role: 'img', 'aria-label': tip, tabindex: '0' });
    // 紧跟在"资源名 · 年份"后面，不在标题右边的操作里
    expect(hint.element.parentElement?.textContent).toBe('坑塘 · 2025');

    await hint.trigger('focus');
    await vi.waitFor(() => expect(document.body.textContent).toContain(tip));

    // 能查详情的资源没有这个图标
    const ready: FeatureDetailStatus = { kind: 'ready', detail: { properties: FIRST.properties, fields: [], geometry: POINT } };
    const { pick } = fakePick({ kind: 'detail', candidate: FIRST, back: null }, ready);
    expect(mountPanel(pick).find('[data-detail-hint]').exists()).toBe(false);
  });

  it('没有名称字段的要素：标题是资源名称', () => {
    const plain = candidate(DLTB, 4, { guid: '4'.repeat(32), bsm: '3201' });
    const { pick } = fakePick({ kind: 'detail', candidate: plain, back: null }, { kind: 'loading' });

    expect(titleOf(mountPanel(pick))).toBe('地类图斑');
  });

  it('登记了详情字段的资源：候选每行的名称、分类用登记的字段', async () => {
    const list: CandidateList = {
      id: 3,
      mode: 'pick',
      target: PARCEL,
      candidates: [
        candidate(PARCEL, 5, { name: '不用的名称', kind: '工业空间', status: '空置' }),
        candidate(PARCEL, 6, { kind: '', status: '在用' })
      ],
      pages: null
    };
    const wrapper = mountPanel(fakePick({ kind: 'candidates', list, more: { kind: 'idle' } }).pick);
    await nextTick();

    expect(candidateRows(wrapper)).toStrictEqual([
      ['1', '工业空间', '空置'],
      ['2', '未命名', '在用']
    ]);
  });

  it('登记了详情字段的资源：标题和字段按登记；没有值的列出灰色的"-"；面积两行', () => {
    const properties = {
      guid: '7'.repeat(32),
      cc: '1001',
      farea: '12085.0',
      bsm: '3201',
      kind: '工业空间',
      status: '-9999',
      ifcon: '-9999'
    };
    const parcel = candidate(PARCEL, 7, properties);
    const { pick } = fakePick(
      { kind: 'detail', candidate: parcel, back: null },
      { kind: 'ready', detail: { properties, fields: [], geometry: POINT } }
    );
    const wrapper = mountPanel(pick);

    expect(titleOf(wrapper)).toBe('工业空间');
    const fields = wrapper.findAll('dl > div');
    expect(fields.map(row => row.get('dt').text())).toStrictEqual(['空间类型', '利用状态', '占地面积', '标识码', 'ifcon']);
    const status = required(fields[1], '利用状态的行').get('dd');
    expect([status.text(), status.attributes('data-empty')]).toStrictEqual(['-', 'true']);
    expect(rows(wrapper).at(-1)).toStrictEqual(['ifcon', '-']);

    // 面积：值一行，下面灰色的换算一行；数字不从中间断开
    const area = required(fields[2], '占地面积的行').get('dd');
    const lines = [...area.element.childNodes].filter(node => node.nodeType !== Node.COMMENT_NODE);
    expect(lines.map(node => node.textContent)).toStrictEqual(['12,085 平方米', '1.21 公顷 · 18.13 亩']);
    expect(area.get('span').classes()).toContain(styles.secondary);
    expect(area.classes()).toContain(styles.measured);
    // 别的值没有第二行
    expect(wrapper.findAll(`.${styles.secondary}`)).toHaveLength(1);
  });

  it('框选的列表：标题注明框选；渲染要素的写"地图上已画出的"，后端的写总数并提示低级别看不到高亮', async () => {
    const box: CandidateList = { ...LIST, mode: 'box' };
    const { pick, state } = fakePick({ kind: 'candidates', list: box, more: { kind: 'idle' } });
    const wrapper = mountPanel(pick);

    expect(titleOf(wrapper)).toBe('框选 · 地类图斑');
    expect(wrapper.text()).toContain('2022 · 地图上已画出的 2 个');
    expect(notice(wrapper, 'info').exists()).toBe(false);

    const pages = { geometry: POINT, loaded: 1, total: 45, filtered: false };
    state.value = { kind: 'candidates', list: { ...box, pages }, more: { kind: 'idle' } };
    await nextTick();
    expect(wrapper.text()).toContain('2022 · 共 45 个，已列出 2 个');
    expect(notice(wrapper, 'info').text()).toBe('低级别下地图上可能看不到高亮，放大到 14 级以上可以看到');
  });

  it('框选的列表只渲染看得见的几行：几千个候选时也只有几十行', async () => {
    const list: CandidateList = { ...LIST, mode: 'box', candidates: many('地类') };
    const { pick } = fakePick({ kind: 'candidates', list, more: { kind: 'idle' } });
    const wrapper = mountPanel(pick);
    await nextTick();

    expect(wrapper.text()).toContain('地图上已画出的 3000 个');
    expect(wrapper.findAll('li').length).toBeLessThan(50);
    expect(candidateRows(wrapper)[0]).toStrictEqual(['1', '地类 0']);
  });

  it('连续框选：新一轮的列表从头显示；加载更多时保留滚动位置', async () => {
    const first: CandidateList = { ...LIST, id: 1, mode: 'box', candidates: many('第一轮') };
    const { pick, state } = fakePick({ kind: 'candidates', list: first, more: { kind: 'idle' } });
    const wrapper = mountPanel(pick);
    await nextTick();
    const scroller = () => wrapper.get('ul').element.parentElement as HTMLElement;
    const firstRow = () => candidateRows(wrapper)[0];

    // 滚到第 40 行（每行 34 像素），前面多渲染 10 行
    scroller().scrollTop = 1360;
    scroller().dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(firstRow()).toStrictEqual(['32', '第一轮 31']);

    // 加载更多：同一轮，位置不变
    state.value = { kind: 'candidates', list: { ...first, candidates: [...first.candidates] }, more: { kind: 'idle' } };
    await nextTick();
    await nextTick();
    expect(scroller().scrollTop).toBe(1360);
    expect(firstRow()).toStrictEqual(['32', '第一轮 31']);

    // 新一轮框选（中间不经过别的状态，面板不重新挂载）：回到顶部
    const second: CandidateList = { ...LIST, id: 2, mode: 'box', candidates: many('第二轮') };
    state.value = { kind: 'candidates', list: second, more: { kind: 'idle' } };
    await nextTick();
    await nextTick();
    expect(scroller().scrollTop).toBe(0);
    expect(firstRow()).toStrictEqual(['1', '第二轮 0']);
  });

  it('框里要素过多时说明估数和上限，提示缩小框选范围', () => {
    const { pick } = fakePick({ kind: 'too-many', target: DLTB, estimate: 12000 });
    const wrapper = mountPanel(pick);

    expect(notice(wrapper, 'warning').text()).toBe(
      '框里约 12000 个地类图斑，超过 5000 个，没有查询。请缩小框选范围后再试'
    );
  });

  it('区划边界太复杂：框选提示缩小范围或放大，单击提示放大', async () => {
    const { pick, state } = fakePick({ kind: 'too-complex', target: DLTB, mode: 'box' });
    const wrapper = mountPanel(pick);

    expect(notice(wrapper, 'warning').text()).toBe(
      '这里的区划边界太复杂，没法和框选范围一起查询地类图斑。请缩小框选范围，或者放大地图后再试'
    );

    state.value = { kind: 'too-complex', target: DLTB, mode: 'pick' };
    await nextTick();
    expect(notice(wrapper, 'warning').text()).toBe(
      '这里的区划边界太复杂，没法和点击的位置一起查询地类图斑。请放大地图后再试'
    );
  });

  it('没有结果时说明怎么点；识别失败时显示原因，可以重试；规划出错（没有资源）时只写识别失败', async () => {
    const { pick, state } = fakePick({ kind: 'empty' });
    const wrapper = mountPanel(pick);
    expect(wrapper.text()).toBe('这里没有可查询的要素点在勾选的资源上，或放大地图后再点');

    state.value = { kind: 'failed', target: DLTB, error: new Error('系统异常') };
    await nextTick();
    expect(notice(wrapper, 'error').text()).toBe('地类图斑识别失败：系统异常重试');
    await button(wrapper, '重试').trigger('click');
    expect(pick.retry).toHaveBeenCalledOnce();

    state.value = { kind: 'failed', target: null, error: new Error('求交失败') };
    await nextTick();
    expect(notice(wrapper, 'error').text()).toBe('识别失败：求交失败重试');
  });

  it('识别和加载详情很快结束时不显示提示，超过 300 毫秒才显示', async () => {
    vi.useFakeTimers();
    const { pick } = fakePick({ kind: 'identifying' });
    const wrapper = mountPanel(pick);
    expect(wrapper.text()).not.toContain('正在识别');

    await vi.advanceTimersByTimeAsync(300);
    expect(wrapper.text()).toContain('正在识别');
  });

  it('登记了警示条的资源：取值命中时标题下面一条警告"叫法：原值"，在字段前面；没命中时没有', async () => {
    const properties = { guid: '8'.repeat(32), name: '东区泵站', state: '停用' };
    const { pick, detail } = fakePick(
      { kind: 'detail', candidate: candidate(PARCEL, 8, properties), back: null },
      { kind: 'ready', detail: { properties, fields: [], geometry: POINT } }
    );
    const wrapper = mountPanel(pick, siteSpecOf);

    expect(notice(wrapper, 'warning').exists()).toBe(true);
    expect(notice(wrapper, 'warning').text()).toBe('运行状态：停用');
    expect(notice(wrapper, 'warning').attributes('role')).toBeUndefined();
    expect(blocks(wrapper)).toStrictEqual(['heading', 'warning', 'dl']);

    detail.value = { kind: 'ready', detail: { properties: { ...properties, state: '在用' }, fields: [], geometry: POINT } };
    await nextTick();
    expect(notice(wrapper, 'warning').exists()).toBe(false);
    expect(blocks(wrapper)).toStrictEqual(['heading', 'dl']);
  });

  it('警示条：详情到了以前按候选的属性，到了按完整的属性；详情失败时仍在，错误在它下面', async () => {
    const using = candidate(PARCEL, 8, { guid: '8'.repeat(32), name: '东区泵站', state: '在用' });
    const { pick, detail } = fakePick({ kind: 'detail', candidate: using, back: null }, { kind: 'loading' });
    const wrapper = mountPanel(pick, siteSpecOf);
    expect(notice(wrapper, 'warning').exists()).toBe(false);

    const properties = { ...using.properties, state: '停用' };
    detail.value = { kind: 'ready', detail: { properties, fields: [], geometry: POINT } };
    await nextTick();
    expect(notice(wrapper, 'warning').exists()).toBe(true);
    expect(notice(wrapper, 'warning').text()).toBe('运行状态：停用');

    const stopped = candidate(PARCEL, 9, { guid: '9'.repeat(32), name: '西区泵站', state: '停用' });
    const error = new Error('系统异常');
    const failed = fakePick({ kind: 'detail', candidate: stopped, back: null }, { kind: 'failed', error });
    expect(blocks(mountPanel(failed.pick, siteSpecOf))).toStrictEqual(['heading', 'warning', 'error']);
  });

  it('传入的登记代替登记表：同一个要素，不传时按登记表，传了按传入的', () => {
    const properties = { guid: '8'.repeat(32), name: '东区泵站', kind: '工业空间', state: '停用' };
    const status: FeatureDetailStatus = { kind: 'ready', detail: { properties, fields: [], geometry: POINT } };
    const state: FeaturePickState = { kind: 'detail', candidate: candidate(PARCEL, 8, properties), back: null };

    const registered = mountPanel(fakePick(state, status).pick);
    expect(titleOf(registered)).toBe('工业空间');
    expect(notice(registered, 'warning').exists()).toBe(false);

    const passed = mountPanel(fakePick(state, status).pick, siteSpecOf);
    expect(titleOf(passed)).toBe('东区泵站');
  });

  it('详情窗口把传入的登记交给面板', () => {
    const properties = { guid: '8'.repeat(32), name: '东区泵站', kind: '工业空间', state: '停用' };
    const { pick } = fakePick(
      { kind: 'detail', candidate: candidate(PARCEL, 8, properties), back: null },
      { kind: 'ready', detail: { properties, fields: [], geometry: POINT } }
    );
    const Page = defineComponent(() => {
      provideMap({ groups: ['selection'], camera: CAMERA });
      return () => <FeatureDetailWindow pick={pick} specOf={siteSpecOf} />;
    });
    const wrapper = mount(Page);

    expect(titleOf(wrapper)).toBe('东区泵站');
    expect(notice(wrapper, 'warning').exists()).toBe(true);
    expect(notice(wrapper, 'warning').text()).toBe('运行状态：停用');
  });
});

describe('FeatureDetailPanel：挂接的汇总', () => {
  // 产业地块的登记加上挂接：子要素的数量、子要素占地之和占地块占地面积的比例，接在占地面积后面
  const LINKED_SPEC: DetailSpec = {
    ...PARCEL_SPEC,
    related: {
      code: 'test_child',
      key: 'parent_guid',
      after: 'farea',
      rows: [
        { kind: 'count', label: '子要素数量', unit: '个' },
        { kind: 'ratio', label: '占地比例', field: 'size', of: 'farea', digits: 1 }
      ]
    }
  };
  const linkedSpecOf: DetailSpecOf = code => (code === 'test_parcel' ? LINKED_SPEC : null);
  const properties = { guid: '7'.repeat(32), kind: '工业空间', status: '在用', farea: '1000' };
  const records = [120, 80].map((size, index) => ({
    guid: String(index).repeat(32),
    parent_guid: '7'.repeat(32),
    size
  }));
  const READY: RelatedStatus = { kind: 'ready', name: '子要素', records };

  function mountLinked(status: RelatedStatus | null) {
    const { pick } = fakePick(
      { kind: 'detail', candidate: candidate(PARCEL, 7, properties), back: null },
      { kind: 'ready', detail: { properties, fields: [], geometry: POINT } }
    );
    const fake = fakeRelated(status);
    return { ...fake, wrapper: mountPanel(pick, linkedSpecOf, fake.related) };
  }

  it('到了：几行紧跟在登记的字段后面，写条数和比例', () => {
    const { wrapper } = mountLinked(READY);

    expect(rows(wrapper)).toStrictEqual([
      ['空间类型', '工业空间'],
      ['利用状态', '在用'],
      ['占地面积', '1,000 平方米0.1 公顷 · 1.5 亩'],
      ['子要素数量', '2 个'],
      ['占地比例', '20%']
    ]);
    expect(blocks(wrapper)).toStrictEqual(['heading', 'dl']);
  });

  it('加载中：值的位置先空着，超过 300 毫秒才转圈，不写"-"；到了换成值', async () => {
    vi.useFakeTimers();
    const { wrapper, status } = mountLinked({ kind: 'loading', name: '子要素' });

    expect(rows(wrapper).slice(3)).toStrictEqual([
      ['子要素数量', ''],
      ['占地比例', '']
    ]);
    expect(pendingCells(wrapper)).toHaveLength(2);
    expect(wrapper.findAll('dd .is-loading')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(300);
    expect(pendingCells(wrapper).map(cell => cell.findAll('.is-loading').length)).toStrictEqual([1, 1]);
    expect(pendingCells(wrapper)[0]?.get('.is-loading').attributes('aria-label')).toBe('正在加载');

    status.value = READY;
    await nextTick();
    expect(pendingCells(wrapper)).toHaveLength(0);
    expect(rows(wrapper).slice(3)).toStrictEqual([
      ['子要素数量', '2 个'],
      ['占地比例', '20%']
    ]);
  });

  it('失败：几行的值写灰色的"-"，字段下面一条出错的提示写挂接资源的名称和原因，可以重试', async () => {
    const { wrapper, related } = mountLinked({ kind: 'failed', name: '子要素', error: new Error('系统异常') });

    expect(rows(wrapper).slice(3)).toStrictEqual([
      ['子要素数量', '-'],
      ['占地比例', '-']
    ]);
    expect(wrapper.findAll('dd[data-empty]')).toHaveLength(2);
    expect(blocks(wrapper)).toStrictEqual(['heading', 'dl', 'error']);
    expect(notice(wrapper, 'error').text()).toBe('子要素加载失败：系统异常重试');

    await button(wrapper, '重试').trigger('click');
    expect(related.retry).toHaveBeenCalledOnce();
  });

  it('失败、只列重要字段而 after 字段不在其中时，几行不出，也没有提示；显示全部时才有', async () => {
    const fields = Object.keys(properties).map(code => ({ code, name: null, important: code === 'kind' }));
    const { pick } = fakePick(
      { kind: 'detail', candidate: candidate(PARCEL, 7, properties), back: null },
      { kind: 'ready', detail: { properties, fields, geometry: POINT } }
    );
    const failed = fakeRelated({ kind: 'failed', name: '子要素', error: new Error('系统异常') });
    const wrapper = mountPanel(pick, linkedSpecOf, failed.related);

    expect(rows(wrapper).map(([label]) => label)).toStrictEqual(['空间类型']);
    expect(notice(wrapper, 'error').exists()).toBe(false);

    await button(wrapper, '显示全部').trigger('click');
    expect(rows(wrapper).map(([label]) => label)).toContain('子要素数量');
    expect(notice(wrapper, 'error').text()).toBe('子要素加载失败：系统异常重试');
  });

  it('没有状态（挂接的资源不在目录里）或没登记挂接时不出这几行，也没有提示', () => {
    expect(rows(mountLinked(null).wrapper).map(([label]) => label)).toStrictEqual(['空间类型', '利用状态', '占地面积']);

    const { pick } = fakePick(
      { kind: 'detail', candidate: candidate(PARCEL, 7, properties), back: null },
      { kind: 'ready', detail: { properties, fields: [], geometry: POINT } }
    );
    const failed = fakeRelated({ kind: 'failed', name: '子要素', error: new Error('系统异常') });
    const plain = mountPanel(pick, undefined, failed.related);
    expect(rows(plain).map(([label]) => label)).toStrictEqual(['空间类型', '利用状态', '占地面积']);
    expect(notice(plain, 'error').exists()).toBe(false);
  });

  it('详情窗口把挂接的汇总交给面板', () => {
    const { pick } = fakePick(
      { kind: 'detail', candidate: candidate(PARCEL, 7, properties), back: null },
      { kind: 'ready', detail: { properties, fields: [], geometry: POINT } }
    );
    const { related } = fakeRelated(READY);
    const Page = defineComponent(() => {
      provideMap({ groups: ['selection'], camera: CAMERA });
      return () => <FeatureDetailWindow pick={pick} specOf={linkedSpecOf} related={related} />;
    });

    expect(rows(mount(Page)).slice(3)).toStrictEqual([
      ['子要素数量', '2 个'],
      ['占地比例', '20%']
    ]);
  });
});
