import 'element-plus/dist/index.css';
import { MxPanel } from '@mx/ui';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, shallowRef } from 'vue';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import type { FeatureRecord } from '../api';
import type { FeatureSearch, FeatureSearchState } from '../composables/useFeatureSearch';
import { NO_FILTER } from '../feature-filter';
import { type PickResource, serverCandidates } from '../feature-query';
import { resourceSourceId } from '../resource-layers';
import { tilesetOf } from '../style-registry';
import { FeatureSearchPanel } from './FeatureSearchPanel';

const CATALOG = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [{ code: 'csxhjctb_xxp', name: '学校点层', geoType: 'Point', yearList: [2025] }]
  }
]);
const SCHOOL: PickResource = {
  resource: required(CATALOG.resources.get('csxhjctb_xxp'), '学校点层'),
  year: 2025,
  sourceId: resourceSourceId('csxhjctb_xxp'),
  layerCode: tilesetOf('csxhjctb_xxp', 2025),
  filter: NO_FILTER
};
// 与页面一致的布局令牌，feature 测试不反向导入 app
const TOKENS = {
  '--space-xs': '4px',
  '--space-sm': '8px',
  '--space-md': '12px',
  '--space-lg': '16px',
  '--font-size-xs': '12px',
  '--font-size-base': '14px',
  '--font-size-lg': '16px',
  '--font-weight-semibold': '600',
  '--color-bg-container': '#ffffff'
};

// 25 个结果，每 5 个里有一个很长的名称和很长的分类
const RECORDS: FeatureRecord[] = Array.from({ length: 25 }, (_, index) => ({
  guid: (index + 1).toString(16).padStart(32, '0'),
  name: index % 5 === 0 ? `南京市第${index + 1}实验学校（集团）江北新区分校国际部附属小学` : `南京市第${index + 1}小学`,
  type: index % 5 === 0 ? '九年一贯制学校（含附设幼儿园和特殊教育班）' : '小学'
}));

const results = (stale: boolean): Extract<FeatureSearchState, { kind: 'results' }> => ({
  kind: 'results',
  key: { layerCode: SCHOOL.layerCode, conditions: "name LIKE '%南京%'", match: '南京', text: '南京' },
  candidates: serverCandidates(SCHOOL, RECORDS),
  total: 57,
  scanned: 25,
  filtered: false,
  stale,
  hasMore: !stale,
  more: { kind: 'idle' }
});

const ignore = () => undefined;

// 外壳和页面的功能面板（MapPanelGroup）一样是浮层、浅灰标题栏，内容区上内边距 8、内部滚动；拥有者是固定状态的假对象
function setup(width: number) {
  const host = document.body.appendChild(document.createElement('div'));
  host.style.width = `${width}px`;
  const tokens = host.appendChild(document.createElement('style'));
  tokens.textContent = `:root { ${Object.entries(TOKENS).map(([key, value]) => `${key}: ${value};`).join(' ')} }`;
  const state = shallowRef(results(false));
  const search: FeatureSearch = {
    targets: computed(() => [SCHOOL]),
    target: computed(() => SCHOOL),
    labels: computed(() => ({ name: '学校名称', code: '统一社会信用代码' })),
    keyword: shallowRef('南京'),
    state: computed(() => state.value),
    choose: ignore,
    input: ignore,
    submit: ignore,
    loadMore: ignore,
    retry: ignore,
    clear: ignore
  };
  const Page = defineComponent(() => () => (
    <MxPanel floating headerTone="muted" title="搜索" style={{ height: '360px', flex: 'none', ...TOKENS }}>
      <FeatureSearchPanel search={search} />
    </MxPanel>
  ));
  const wrapper = mount(Page, { attachTo: host });
  const panel = wrapper.get<HTMLElement>('[data-feature-search-panel]').element;
  const scroller = required(panel.parentElement, '滚动区');
  return {
    state,
    panel,
    scroller,
    head: required(panel.firstElementChild, '搜索框那一块'),
    input: wrapper.get<HTMLInputElement>('input').element,
    // 搜索框的外框（ElInput 的根元素），里面的 input 上下各有 1 像素
    box: wrapper.get<HTMLElement>('.el-input').element,
    [Symbol.dispose]() {
      wrapper.unmount();
      host.remove();
    }
  };
}

const centerOf = (element: Element) => {
  const rect = element.getBoundingClientRect();
  return [rect.left + rect.width / 2, rect.top + rect.height / 2] as const;
};

const hitAt = (x: number, y: number) => document.elementFromPoint(x, y);

describe('FeatureSearchPanel 的布局', () => {
  it('294 宽：没有横向溢出，每行 34 高，长名称省略、分类不换行', () => {
    using ctx = setup(294);
    expect(getComputedStyle(ctx.scroller).overflowY).toBe('auto');
    expect(ctx.scroller.scrollWidth).toBeLessThanOrEqual(ctx.scroller.clientWidth);
    expect(ctx.input.scrollWidth).toBeLessThanOrEqual(ctx.input.clientWidth);
    const rows = [...ctx.panel.querySelectorAll<HTMLElement>('ul li button')];
    expect(rows).toHaveLength(25);
    expect(rows.map(row => row.getBoundingClientRect().height)).toStrictEqual(rows.map(() => 34));
    expect(rows.filter(row => row.scrollWidth > row.clientWidth)).toStrictEqual([]);
    const name = required(rows[0]?.firstElementChild, '第一行的名称');
    expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
    expect(getComputedStyle(name).textOverflow).toBe('ellipsis');
    const first = required(rows[0], '第一行');
    const category = required(first.lastElementChild, '第一行的分类');
    expect(getComputedStyle(category).whiteSpace).toBe('nowrap');
    expect(category.getBoundingClientRect().right).toBeLessThanOrEqual(first.getBoundingClientRect().right);
  });

  it('294 宽：没有找到一长串连续的字母时折行，不往两边伸出内容区，左边不被裁掉', async () => {
    using ctx = setup(294);
    const text = 'a'.repeat(50);
    ctx.state.value = {
      ...results(false),
      key: { layerCode: SCHOOL.layerCode, conditions: `name LIKE '%${text}%'`, match: text, text },
      candidates: [],
      total: 0,
      scanned: 0,
      hasMore: false
    };
    await nextTick();
    const empty = required(
      [...ctx.panel.querySelectorAll('span')].find(span => span.textContent === `没有找到"${text}"`),
      '没有找到的那一行'
    );
    const content = ctx.panel.getBoundingClientRect();
    expect(empty.getBoundingClientRect().left).toBeGreaterThanOrEqual(content.left);
    expect(empty.getBoundingClientRect().right).toBeLessThanOrEqual(content.right);
    expect(ctx.scroller.scrollWidth).toBeLessThanOrEqual(ctx.scroller.clientWidth);
  });

  it('往下滚时搜索框不动，吸在滚动区的上沿，上面不露出滚过去的结果', () => {
    using ctx = setup(320);
    const top = ctx.scroller.getBoundingClientRect().top;
    expect(getComputedStyle(ctx.head).position).toBe('sticky');
    expect(ctx.head.getBoundingClientRect().top).toBe(top);
    expect(ctx.box.getBoundingClientRect().top).toBe(top + 8);

    ctx.scroller.scrollTop = ctx.scroller.scrollHeight;
    expect(ctx.scroller.scrollTop).toBeGreaterThan(400);
    expect(ctx.head.getBoundingClientRect().top).toBe(top);
    expect(ctx.box.getBoundingClientRect().top).toBe(top + 8);
    const [x, y] = centerOf(ctx.input);
    expect(hitAt(x, y)).toBe(ctx.input);
    // 搜索框上面那 8 像素也是这一块，不是滚过去的结果
    const edge = hitAt(x, top + 2);
    expect(edge !== null && ctx.head.contains(edge)).toBe(true);
  });

  it('显示旧结果时的遮罩只盖列表，滚动以后也不盖到搜索框上', async () => {
    using ctx = setup(320);
    ctx.state.value = results(true);
    // 遮罩延迟 300 毫秒出现
    const mask = await vi.waitFor(() => required(ctx.panel.querySelector('.el-loading-mask'), '遮罩'));
    ctx.scroller.scrollTop = 300;
    const [x, y] = centerOf(ctx.input);
    expect(hitAt(x, y)).toBe(ctx.input);
    // 搜索框下面的列表是遮罩
    const below = hitAt(x, ctx.head.getBoundingClientRect().bottom + 40);
    expect(below !== null && mask.contains(below)).toBe(true);
  });
});
