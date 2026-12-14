import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { ElInput } from 'element-plus';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, nextTick, shallowRef } from 'vue';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import type { FeatureRecord } from '../api';
import type { FeatureSearch, FeatureSearchState } from '../composables/useFeatureSearch';
import { NO_FILTER } from '../feature-filter';
import { type PickResource, type SearchLabels, serverCandidates } from '../feature-query';
import { resourceSourceId } from '../resource-layers';
import { tilesetOf } from '../style-registry';
import { ariaLabelOf, countText, FeatureSearchPanel, placeholderOf } from './FeatureSearchPanel';

// 学校点、产业面各一年；都没登记详情字段时名称、分类按资源的前缀取（name、type）
const CATALOG = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [
      { code: 'csxhjctb_xxp', name: '学校点层', geoType: 'Point', yearList: [2025] },
      { code: 'csxhjctb_cya', name: '产业面', geoType: 'Polygon', yearList: [2026] }
    ]
  }
]);

function targetOf(code: string): PickResource {
  const resource = required(CATALOG.resources.get(code), `目录里的 ${code}`);
  const year = required(resource.years.at(-1), `${code} 的年份`);
  return { resource, year, sourceId: resourceSourceId(code), layerCode: tilesetOf(code, year), filter: NO_FILTER };
}

const SCHOOL = targetOf('csxhjctb_xxp');
const PARK = targetOf('csxhjctb_cya');
const LABELS: SearchLabels = { name: '学校名称', code: '统一社会信用代码' };

const guid = (index: number) => index.toString(16).padStart(32, '0');
const school = (index: number, name: string | null, type = '小学'): FeatureRecord => ({ guid: guid(index), name, type });

// 一组结果：不过滤，第一批 3 个、共 3 个
function results(overrides: Partial<Extract<FeatureSearchState, { kind: 'results' }>> = {}): FeatureSearchState {
  const records = [school(1, '南京市琅琊路小学'), school(2, '南京外国语学校', '中学'), school(3, null)];
  return {
    kind: 'results',
    key: { layerCode: SCHOOL.layerCode, conditions: "name LIKE '%南京%'", match: '南京', text: '南京' },
    candidates: serverCandidates(SCHOOL, records),
    total: 3,
    scanned: 3,
    filtered: false,
    stale: false,
    hasMore: false,
    more: { kind: 'idle' },
    ...overrides
  };
}

// 假的拥有者：状态、能搜的资源、叫法由用例改，操作都是 vi.fn
function fakeSearch(initial: FeatureSearchState, targets: readonly PickResource[] = [SCHOOL]) {
  const state = shallowRef(initial);
  const available = shallowRef(targets);
  const labels = shallowRef<SearchLabels | null>(LABELS);
  const keyword = shallowRef('南京');
  const search: FeatureSearch = {
    targets: computed(() => available.value),
    target: computed(() => available.value[0] ?? null),
    labels: computed(() => labels.value),
    keyword,
    state: computed(() => state.value),
    choose: vi.fn<FeatureSearch['choose']>(),
    input: vi.fn<FeatureSearch['input']>(),
    submit: vi.fn<FeatureSearch['submit']>(),
    loadMore: vi.fn<FeatureSearch['loadMore']>(),
    retry: vi.fn<FeatureSearch['retry']>(),
    clear: vi.fn<FeatureSearch['clear']>()
  };
  return { search, state, available, labels };
}

// 一组结果的数量那一行
function count(overrides: Partial<Extract<FeatureSearchState, { kind: 'results' }>>) {
  const state = results(overrides);
  return state.kind === 'results' ? countText(state) : null;
}

const mountPanel = (search: FeatureSearch, props: { selectedKey?: string | null; active?: boolean } = {}) =>
  mount(FeatureSearchPanel, { props: { search, ...props }, attachTo: document.body });

// 搜索框（资源的下拉里也有一个 input）
const input = (wrapper: VueWrapper) => wrapper.get<HTMLInputElement>('.el-input input');
// 每一行：名称、分类
const resultRows = (wrapper: VueWrapper) =>
  wrapper.findAll('ul li button').map(button => button.findAll(':scope > span').map(span => span.text()));
const findButton = (wrapper: VueWrapper, text: string) =>
  required(
    wrapper.findAll('button').find(item => item.text() === text),
    `"${text}"按钮`
  );

afterEach(() => {
  vi.useRealTimers();
  // 资源的下拉放在 body 下
  document.body.innerHTML = '';
});

describe('FeatureSearchPanel', () => {
  it('一个能搜的资源时没有资源的下拉，提示写登记的叫法、读屏名称写全；两个时有下拉，选另一个调 choose', async () => {
    const { search, available, labels } = fakeSearch({ kind: 'idle' });
    const wrapper = mountPanel(search);
    expect(wrapper.find('.el-select').exists()).toBe(false);
    expect(input(wrapper).attributes('placeholder')).toBe('学校名称、统一社会信用代码');
    expect(input(wrapper).attributes('aria-label')).toBe('搜索学校名称、统一社会信用代码');

    labels.value = { name: '学校名称', code: null };
    await nextTick();
    expect(input(wrapper).attributes('placeholder')).toBe('学校名称');
    expect(input(wrapper).attributes('aria-label')).toBe('搜索学校名称');

    available.value = [SCHOOL, PARK];
    await nextTick();
    expect(wrapper.get('.el-select').text()).toBe('学校点层');
    const option = required(
      [...document.body.querySelectorAll('.el-select-dropdown__item')].find(item => item.textContent?.trim() === '产业面'),
      '下拉里的产业面'
    );
    required(option.firstElementChild ?? option, '选项的文字').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(search.choose).toHaveBeenCalledExactlyOnceWith('csxhjctb_cya');
  });

  it('提示：不知道叫法时提示和读屏名称都是"搜索"', () => {
    expect(placeholderOf(null)).toBe('搜索');
    expect(ariaLabelOf(null)).toBe('搜索');
    expect(placeholderOf({ name: '企业名称', code: '统一社会信用代码' })).toBe('企业名称、统一社会信用代码');
    expect(ariaLabelOf({ name: '企业名称', code: '统一社会信用代码' })).toBe('搜索企业名称、统一社会信用代码');
  });

  it('输入调 input；回车调 submit，输入法选字时的回车不调', async () => {
    const { search } = fakeSearch({ kind: 'idle' });
    const wrapper = mountPanel(search);
    await input(wrapper).setValue('南京琅琊');
    expect(search.input).toHaveBeenLastCalledWith('南京琅琊');

    await input(wrapper).trigger('keydown', { key: 'Enter', isComposing: true });
    expect(search.submit).not.toHaveBeenCalled();
    await input(wrapper).trigger('keydown', { key: 'Enter' });
    expect(search.submit).toHaveBeenCalledOnce();
  });

  it('没有能搜的资源：输入框置灰，写"没有可搜索的图层"', () => {
    const { search } = fakeSearch({ kind: 'unavailable' }, []);
    const wrapper = mountPanel(search);
    expect(input(wrapper).element.disabled).toBe(true);
    expect(wrapper.get('[data-feature-search-panel]').text()).toContain('没有可搜索的图层');
  });

  it('结果：每行名称（关键字标出来）和分类，没有名称的写"未命名"；点一行发出原来的候选；正在看的那一行是当前', async () => {
    const state = results();
    if (state.kind !== 'results') {
      throw new Error('不是结果');
    }
    const { search } = fakeSearch(state);
    const wrapper = mountPanel(search, { selectedKey: required(state.candidates[1], '第二个候选').key });

    expect(wrapper.get('[aria-label="搜索结果"]').element.tagName).toBe('UL');
    expect(resultRows(wrapper)).toStrictEqual([
      ['南京市琅琊路小学', '小学'],
      ['南京外国语学校', '中学'],
      ['未命名', '小学']
    ]);
    expect(wrapper.findAll('mark').map(mark => mark.text())).toStrictEqual(['南京', '南京']);
    const buttons = wrapper.findAll('ul li button');
    expect(buttons.map(button => button.attributes('aria-current') ?? null)).toStrictEqual([null, 'true', null]);
    expect(buttons.map(button => button.attributes('title') ?? null)).toStrictEqual([
      '南京市琅琊路小学 · 小学',
      '南京外国语学校 · 中学',
      '小学'
    ]);

    await required(buttons[2], '第三行').trigger('click');
    expect(wrapper.emitted('open')).toStrictEqual([[state.candidates[2]]]);
    expect(required(wrapper.emitted('open')?.[0], '发出的 open')[0]).toBe(state.candidates[2]);
  });

  it('按代码精确查的结果不标关键字', () => {
    const state = results();
    if (state.kind !== 'results') {
      throw new Error('不是结果');
    }
    const key = { ...state.key, conditions: "code = '12320000466000000X'", match: null, text: '12320000466000000X' };
    const { search } = fakeSearch({ ...state, key });
    const wrapper = mountPanel(search);
    expect(wrapper.find('mark').exists()).toBe(false);
  });

  it('数量：没查完时写总数和列出的，过滤着时写筛出的和还没筛的；查完了写"共"', () => {
    expect(count({})).toBe('共 3 个');
    expect(count({ total: 57, scanned: 20, hasMore: true })).toBe('共 57 个，已列出 3 个');
    expect(count({ total: 57, scanned: 20, filtered: true, hasMore: true })).toBe('已筛出 3 个，37 个未筛');
    expect(count({ total: 57, scanned: 57, filtered: true })).toBe('共 3 个');
    // 显示旧结果时没有更多，说法不变
    expect(count({ total: 57, scanned: 20, stale: true })).toBe('共 57 个，已列出 3 个');
  });

  it('加载更多：只在还有更多时有；加载中按钮灰着、写"正在加载…"；失败时显示原因，重试调 retry', async () => {
    const { search, state } = fakeSearch(results());
    const wrapper = mountPanel(search);
    expect(wrapper.text()).not.toContain('加载更多');

    state.value = results({ total: 57, scanned: 20, hasMore: true });
    await nextTick();
    await findButton(wrapper, '加载更多').trigger('click');
    expect(search.loadMore).toHaveBeenCalledOnce();

    state.value = results({ total: 57, scanned: 20, hasMore: true, more: { kind: 'loading' } });
    await nextTick();
    expect(findButton(wrapper, '正在加载…').element.hasAttribute('disabled')).toBe(true);

    state.value = results({ total: 57, scanned: 20, hasMore: true, more: { kind: 'failed', error: new Error('超时') } });
    await nextTick();
    expect(wrapper.get('[data-notice="error"]').text()).toBe('加载失败：超时重试');
    await findButton(wrapper, '重试').trigger('click');
    expect(search.retry).toHaveBeenCalledOnce();
    // 列表还在
    expect(resultRows(wrapper)).toHaveLength(3);
  });

  it('没有结果时写"没有找到"和搜的字，没有数量', () => {
    const { search } = fakeSearch(results({ candidates: [], total: 0, scanned: 0 }));
    const wrapper = mountPanel(search);
    expect(wrapper.text()).toContain('没有找到"南京"');
    expect(wrapper.text()).not.toContain('共');
    expect(wrapper.find('ul').exists()).toBe(false);
  });

  it('过滤着、这几页都被筛掉了：写数量，可以加载更多', () => {
    const { search } = fakeSearch(results({ candidates: [], total: 300, scanned: 100, filtered: true, hasMore: true }));
    const wrapper = mountPanel(search);
    expect(wrapper.text()).toContain('已筛出 0 个，200 个未筛');
    expect(wrapper.text()).not.toContain('没有找到');
    expect(findButton(wrapper, '加载更多').exists()).toBe(true);
  });

  it('显示旧结果时都被筛掉了：照旧写数量，不写"没有找到"上一次的字，没有加载更多', () => {
    const stale = results({ candidates: [], total: 300, scanned: 100, filtered: true, stale: true });
    const wrapper = mountPanel(fakeSearch(stale).search);
    expect(wrapper.text()).toContain('已筛出 0 个，200 个未筛');
    expect(wrapper.text()).not.toContain('没有找到');
    expect(wrapper.text()).not.toContain('加载更多');
  });

  it('搜索失败：显示原因，重试调 retry', async () => {
    const { search } = fakeSearch({ kind: 'failed', error: new Error('系统异常') });
    const wrapper = mountPanel(search);
    expect(wrapper.get('[data-notice="error"]').text()).toBe('搜索失败：系统异常重试');
    await findButton(wrapper, '重试').trigger('click');
    expect(search.retry).toHaveBeenCalledOnce();
  });

  it('搜索中 300 毫秒以后才转圈；显示旧结果 300 毫秒以后才出遮罩', async () => {
    vi.useFakeTimers();
    const { search, state } = fakeSearch({ kind: 'searching' });
    const wrapper = mountPanel(search);
    await vi.advanceTimersByTimeAsync(299);
    expect(wrapper.text()).not.toContain('正在搜索');
    await vi.advanceTimersByTimeAsync(1);
    expect(wrapper.text()).toContain('正在搜索');

    state.value = results();
    await vi.advanceTimersByTimeAsync(1000);
    state.value = results({ stale: true });
    await vi.advanceTimersByTimeAsync(299);
    expect(wrapper.find('.el-loading-mask').exists()).toBe(false);
    expect(wrapper.get('[aria-busy]').attributes('aria-busy')).toBe('true');
    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    expect(wrapper.find('.el-loading-mask').exists()).toBe(true);
  });

  it('新的一组结果从头显示；加载更多、显示旧结果时不动滚动位置', async () => {
    const { search, state } = fakeSearch(results());
    // 结果跟着外壳滚：外壳是能滚动的祖先
    const shell = document.body.appendChild(document.createElement('div'));
    shell.style.overflowY = 'auto';
    const wrapper = mount(FeatureSearchPanel, { props: { search }, attachTo: shell });
    shell.scrollTop = 120;

    state.value = results({ total: 57, scanned: 20, hasMore: true });
    await nextTick();
    expect(shell.scrollTop).toBe(120);
    state.value = results({ stale: true });
    await nextTick();
    expect(shell.scrollTop).toBe(120);

    const fresh = results();
    if (fresh.kind !== 'results') {
      throw new Error('不是结果');
    }
    state.value = { ...fresh, key: { ...fresh.key, conditions: "name LIKE '%琅琊%'", match: '琅琊', text: '琅琊' } };
    await nextTick();
    expect(shell.scrollTop).toBe(0);
    expect(wrapper.findAll('mark').map(mark => mark.text())).toStrictEqual(['琅琊']);
  });

  it('隐藏时收起资源的下拉', async () => {
    const { search } = fakeSearch({ kind: 'idle' }, [SCHOOL, PARK]);
    const wrapper = mountPanel(search);
    const trigger = wrapper.get('.el-select__wrapper');
    await trigger.trigger('click');
    const combobox = wrapper.get('.el-select [role="combobox"]');
    expect(combobox.attributes('aria-expanded')).toBe('true');

    await wrapper.setProps({ active: false });
    expect(combobox.attributes('aria-expanded')).toBe('false');
  });

  it('输入框不超过 50 个字', () => {
    const { search } = fakeSearch({ kind: 'idle' });
    const wrapper = mountPanel(search);
    expect(wrapper.getComponent(ElInput).props('maxlength')).toBe(50);
  });
});
