import 'element-plus/dist/index.css';
import type { CameraState, StyleGroup } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, ref, shallowRef } from 'vue';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import type { AttributeField } from '../api';
import { EMPTY_CONDITIONS, withField, withValue } from '../conditions';
import type { DataQuery, FieldsState, QueryMode } from '../composables/useDataQuery';
import type { QueryExport } from '../composables/useQueryExport';
import { useQueryFeaturePick } from '../composables/useQueryFeaturePick';
import { useQueryLabels } from '../composables/useQueryLabels';
import { useQueryLayers } from '../composables/useQueryLayers';
import type { QueryResults } from '../composables/useQueryResults';
import { useQueryScope } from '../composables/useQueryScope';
import type { ResultFeatureDetail } from '../composables/useResultFeatureDetail';
import { useNaturalLanguage } from '../composables/useNaturalLanguage';
import { useQueryPresets } from '../composables/useQueryPresets';
import { DataQueryPanel } from './DataQueryPanel';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };

const CATALOG = buildCatalog([
  {
    code: null,
    name: '基础库',
    children: [
      { code: 'bgdc_dltb', name: '地类图斑', geoType: 'Polygon', yearList: [2022, 2023, 2024, 2025] },
      { code: 'bgdc_czcdyd', name: '城镇村等用地', geoType: 'Polygon', yearList: [2022, 2023, 2024, 2025] },
      { code: 'bgdc_cjdcq', name: '村级调查区', geoType: 'Polygon', yearList: [2022] },
      { code: 'bgdc_xzq', name: '行政区', geoType: 'Polygon', yearList: [2025] }
    ]
  }
]);

const FIELDS: readonly AttributeField[] = [
  { code: 'TBMJ', name: '图斑面积', control: 'INPUT', important: true, options: [] },
  { code: 'DLMC', name: '地类名称', control: 'INPUT', important: false, options: [] },
  { code: 'BSM', name: '标识码', control: 'INPUT', important: false, options: [] },
  { code: 'TBBH', name: '图斑编号', control: 'INPUT', important: false, options: [] },
  { code: 'BZ', name: '备注', control: 'INPUT', important: false, options: [] }
];

const EMPTY_GROUP: StyleGroup = { sources: {}, layers: [] };

// 与页面一致的设计令牌（feature 浏览器测试不反向导入 app）
const THEME_CSS = `
@font-face {
  font-family: 'Alibaba PuHuiTi';
  font-style: normal;
  font-weight: 400;
  src: url('/fonts/AlibabaPuHuiTi-3-55-Regular.woff2') format('woff2');
}
@font-face {
  font-family: 'Alibaba PuHuiTi';
  font-style: normal;
  font-weight: 600;
  src: url('/fonts/AlibabaPuHuiTi-3-75-SemiBold.woff2') format('woff2');
}
:root {
  --color-primary: #597ef7;
  --color-primary-border: #c9d4fb;
  --color-primary-border-hover: #9fb3ff;
  --color-primary-bg: #eef3ff;
  --color-primary-bg-light: #f3f6ff;
  --color-primary-bg-lighter: #fbfcff;
  --color-primary-alpha-10: rgba(89, 126, 247, 0.1);
  --color-primary-alpha-12: rgba(89, 126, 247, 0.12);
  --color-primary-alpha-14: rgba(89, 126, 247, 0.14);
  --color-primary-alpha-28: rgba(89, 126, 247, 0.28);
  --color-primary-alpha-32: rgba(89, 126, 247, 0.32);
  --color-text-title: #1f2937;
  --color-text-strong: #2f3a4f;
  --color-text-primary: #333333;
  --color-text-regular: #4b5563;
  --color-text-secondary: #8a94a6;
  --color-text-placeholder: #9aa5b8;
  --color-text-disabled: #c7ced9;
  --color-text-inverse: #ffffff;
  --color-border: #e6ebf3;
  --color-border-light: #edf1f7;
  --color-neutral-bg: #eef1f5;
  --color-neutral-bg-light: #f1f4f8;
  --color-bg-page: #f5f7fb;
  --color-bg-container: #ffffff;
  --color-bg-mask: rgba(255, 255, 255, 0.96);
  --color-warning: #f0a020;
  --color-warning-bg: #fff7e8;
  --color-warning-text: #b46b00;
  --color-danger: #e64b4b;
  --color-danger-bg: rgba(245, 108, 108, 0.16);
  --font-family-base: 'Alibaba PuHuiTi', 'Microsoft YaHei', sans-serif;
  --font-size-xs: 12px;
  --font-size-base: 14px;
  --font-size-lg: 16px;
  --font-weight-regular: 400;
  --font-weight-semibold: 600;
  --line-height-compact: 18px;
  --space-xs: 4px;
  --space-sm: 8px;
  --space-md: 12px;
  --space-lg: 16px;
  --radius-xs: 2px;
  --radius-sm: 4px;
  --radius-md: 8px;
  --shadow-sm: 0 4px 16px rgba(25, 55, 110, 0.08);
  --shadow-md: 0 6px 18px rgba(20, 52, 105, 0.16);
  --shadow-lg: 0 8px 24px rgba(20, 52, 105, 0.16);
  --el-font-family: var(--font-family-base);
  --el-font-size-base: var(--font-size-base);
  --el-border-color: var(--color-primary-border);
  font-family: var(--font-family-base);
  font-size: var(--font-size-base);
}
`;

const ignore = () => undefined;

function createFakeResults(): QueryResults {
  return {
    runs: shallowRef([]),
    active: computed(() => null),
    columns: computed(() => []),
    page: computed(() => undefined),
    total: computed(() => 0),
    pageNum: ref(1),
    initialLoading: computed(() => false),
    refreshing: computed(() => false),
    spatialLoading: computed(() => false),
    submitting: computed(() => false),
    isError: ref(false),
    drawn: shallowRef(null),
    revision: ref(0),
    cancelRevision: ref(0),
    submit: ignore,
    cancel: () => false,
    clear: ignore,
    drop: ignore,
    reorder: ignore,
    setActive: ignore,
    setPage: ignore,
    refresh: () => Promise.resolve(),
    deriveGroup: () => EMPTY_GROUP
  };
}

function createFakeDetail(): ResultFeatureDetail {
  return {
    selected: shallowRef(null),
    status: computed(() => null),
    locate: ignore,
    inspect: ignore,
    relocate: ignore,
    retry: ignore,
    close: ignore,
    deriveGroup: () => EMPTY_GROUP
  };
}

function createFakeExporter(): QueryExport {
  return {
    exporting: ref(false),
    blocked: computed(() => null),
    formats: shallowRef(['excel']),
    run: () => Promise.resolve(false)
  };
}

async function setup(height: number, labelBottomLimit?: () => number | null | undefined) {
  const host = document.body.appendChild(document.createElement('div'));
  host.style.display = 'flex';
  host.style.flexDirection = 'column';
  host.style.width = '360px';
  host.style.height = `${height}px`;
  host.style.padding = '16px';
  host.style.boxSizing = 'border-box';
  host.style.background = '#eef2f7';
  const style = host.appendChild(document.createElement('style'));
  style.textContent = THEME_CSS;

  let query: DataQuery | undefined;
  const Host = defineComponent({
    setup() {
      const map = provideMap({ groups: [], camera: CAMERA });
      const mode = ref<QueryMode>('query');
      const layers = useQueryLayers();
      const scope = useQueryScope(map);
      const presets = useQueryPresets();
      const results = createFakeResults();
      const detail = createFakeDetail();
      const pick = useQueryFeaturePick({
        map,
        results,
        detail,
        resourceOf: code => CATALOG.resources.get(code)
      });
      const labels = useQueryLabels({
        mode,
        layers,
        results,
        detail,
        resourceOf: code => CATALOG.resources.get(code)
      });
      const exporter = createFakeExporter();
      const natural = useNaturalLanguage();
      const fieldsState: FieldsState = { status: 'ready', fields: FIELDS };
      query = {
        catalog: computed(() => CATALOG),
        catalogStatus: computed(() => 'ready'),
        retryCatalog: ignore,
        mode,
        setMode: next => {
          mode.value = next;
        },
        layers,
        scope,
        presets,
        results,
        detail,
        pick,
        labels,
        exporter,
        natural,
        presetSnapshot: () => ({ objects: [], currentKey: null, scope: { kind: 'province' } }),
        savePreset: () => null,
        applyPreset: () => ({ ok: true, skipped: 0 }),
        resourceOf: code => CATALOG.resources.get(code),
        fieldsOf: () => fieldsState,
        retryFields: ignore,
        stale: computed(() => false),
        busy: computed(() => false),
        submitting: computed(() => false),
        focus: shallowRef(null),
        focusField: ignore,
        submit: () => ({ kind: 'submitted' }),
        cancelSubmit: ignore,
        ask: () => Promise.resolve({ kind: 'canceled' }),
        removedResults: shallowRef(null),
        showResult: ignore,
        removeResult: ignore,
        locateRow: ignore,
        clearObjects: () => layers.clear(),
        closeResults: ignore,
        derivePreview: () => EMPTY_GROUP
      };
      return () => (
        <div style={{ display: 'flex', flexDirection: 'column', height: `${height - 32}px`, minHeight: '0' }}>
          <DataQueryPanel query={required(query, '数据查询拥有者')} labelBottomLimit={labelBottomLimit} />
        </div>
      );
    }
  });

  const wrapper = mount(Host, { attachTo: host });
  await document.fonts.ready;
  await nextTick();
  return {
    host,
    wrapper,
    query: required(query, '数据查询拥有者'),
    [Symbol.dispose]() {
      wrapper.unmount();
      host.remove();
    }
  };
}

const centerX = (el: Element) => {
  const rect = el.getBoundingClientRect();
  return rect.left + rect.width / 2;
};

const centerY = (el: Element) => {
  const rect = el.getBoundingClientRect();
  return rect.top + rect.height / 2;
};

describe('DataQueryPanel 与属性条件卡片布局（浏览器）', () => {
  it('属性条件卡片：运算符收窄且完整显示"不包含"，右侧 × 垂直对齐，左侧"或"与输入框保留间距不碰撞', async () => {
    using ctx = await setup(860);
    ctx.query.layers.toggleYear('bgdc_dltb', 2022);
    ctx.query.layers.setConditions(
      'bgdc_dltb_2022',
      withValue(withField(EMPTY_CONDITIONS, 'TBMJ'), 'TBMJ', {
        control: 'INPUT',
        items: [
          { operator: 'NOT', text: '' },
          { operator: 'LIKE', text: '' }
        ],
        join: 'OR'
      })
    );
    await nextTick();

    const card = required(ctx.host.querySelector<HTMLElement>('[data-condition-field="TBMJ"]'), '图斑面积卡片');
    const operators = [...card.querySelectorAll<HTMLElement>('.el-input-group__prepend .el-select')];
    expect(operators).toHaveLength(2);
    const firstOp = required(operators[0], '第一项运算符');
    expect(firstOp.getBoundingClientRect().width).toBeLessThanOrEqual(80);
    // "不包含"完整显示，不出现省略或横向溢出（Element Plus 的省略截断设在 .el-select__placeholder 上）
    const selectedText = required(
      firstOp.querySelector<HTMLElement>('.el-select__selected-item.el-select__placeholder'),
      '运算符文案'
    );
    expect(selectedText.textContent?.trim()).toBe('不包含');
    expect(selectedText.clientWidth).toBeGreaterThan(0);
    expect(selectedText.scrollWidth).toBeLessThanOrEqual(selectedText.clientWidth);

    // 卡片右上角 × 与各子项行尾 × 中心与右边缘对齐在同一垂直线上
    const cardRemove = required(card.querySelector<HTMLElement>('button[aria-label="移除条件：图斑面积"]'), '卡片关闭按钮');
    const itemRemoves = [...card.querySelectorAll<HTMLElement>('button[aria-label^="删除图斑面积的第"]')];
    expect(itemRemoves).toHaveLength(2);
    for (const itemRemove of itemRemoves) {
      expect(Math.abs(centerX(cardRemove) - centerX(itemRemove))).toBeLessThanOrEqual(0.5);
      expect(Math.abs(cardRemove.getBoundingClientRect().right - itemRemove.getBoundingClientRect().right)).toBeLessThanOrEqual(0.5);
    }

    // 左侧"或"按钮不超出卡片内容左缘，且与右侧输入框之间保留清晰间距（不碰撞重叠）
    const join = required(card.querySelector<HTMLElement>('button[aria-label^="图斑面积的几项之间"]'), '或按钮');
    const joinRect = join.getBoundingClientRect();
    const cardStyle = getComputedStyle(card);
    const cardInnerLeft =
      card.getBoundingClientRect().left +
      Number.parseFloat(cardStyle.borderLeftWidth) +
      Number.parseFloat(cardStyle.paddingLeft);
    expect(joinRect.left).toBeGreaterThanOrEqual(cardInnerLeft - 0.5);

    const inputs = [...card.querySelectorAll<HTMLElement>('.el-input')];
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.getBoundingClientRect().left - joinRect.right).toBeGreaterThanOrEqual(4);
    }
  });

  it('条件较少且"条件表达式"收起时：底部紧凑，不出现大块空白；展开再收起后恢复紧凑', async () => {
    using ctx = await setup(860);
    ctx.query.layers.toggleYear('bgdc_dltb', 2022);
    await nextTick();

    const scroll = required(ctx.host.querySelector<HTMLElement>('[data-conditions-scroll]'), '条件滚动区');
    const expression = required(ctx.host.querySelector<HTMLElement>('[data-condition-expression]'), '条件表达式');
    const footer = required(ctx.host.querySelector<HTMLElement>('footer'), '底部操作栏');

    await vi.waitFor(() => {
      const gap = footer.getBoundingClientRect().top - expression.getBoundingClientRect().bottom;
      expect(gap).toBeLessThanOrEqual(16);
      expect(scroll.getBoundingClientRect().height).toBeLessThan(110);
    });

    // 展开条件表达式后高度增长，再收起后重新恢复紧凑无空白
    const panel = required(ctx.host.querySelector<HTMLElement>('[data-data-query-panel] > div'), '面板');
    const collapsedPanelHeight = panel.getBoundingClientRect().height;
    const toggle = required(expression.querySelector<HTMLButtonElement>('button[aria-expanded]'), '展开按钮');
    toggle.click();
    await nextTick();
    expect(panel.getBoundingClientRect().height).toBeGreaterThan(collapsedPanelHeight + 40);

    toggle.click();
    await nextTick();
    await vi.waitFor(() => {
      const gap = footer.getBoundingClientRect().top - expression.getBoundingClientRect().bottom;
      expect(gap).toBeLessThanOrEqual(16);
      expect(scroll.getBoundingClientRect().height).toBeLessThan(110);
      expect(Math.abs(panel.getBoundingClientRect().height - collapsedPanelHeight)).toBeLessThanOrEqual(1);
    });
  });

  it('多条件且展开长条件表达式时：外层面板不出现滚动条，仅卡片区与表达式灰框各自独立滚动，且“筛选条件”标题与“+ 添加条件”固定不随卡片滚动', async () => {
    using ctx = await setup(860);
    ctx.query.layers.toggleYear('bgdc_dltb', 2022);
    let conditions = EMPTY_CONDITIONS;
    // 加入前 4 个字段，保留第 5 个字段以便验证“+ 添加条件”按钮固定在滚动区下方
    for (const field of FIELDS.slice(0, 4)) {
      conditions = withValue(conditions, field.code, {
        control: 'INPUT',
        items: [
          { operator: 'LIKE', text: `${field.name}一` },
          { operator: 'LIKE', text: `${field.name}二` }
        ],
        join: 'AND'
      });
    }
    ctx.query.layers.setConditions('bgdc_dltb_2022', { ...conditions, match: 'OR' });
    await nextTick();

    const expression = required(ctx.host.querySelector<HTMLElement>('[data-condition-expression]'), '条件表达式');
    required(expression.querySelector<HTMLButtonElement>('button[aria-expanded]'), '展开按钮').click();
    await nextTick();

    const listHead = required(ctx.host.querySelector<HTMLElement>('[data-condition-list-head]'), '筛选条件标题');
    const scroll = required(ctx.host.querySelector<HTMLElement>('[data-conditions-scroll]'), '条件滚动区');
    const addBar = required(ctx.host.querySelector<HTMLElement>('[data-condition-add-bar]'), '添加条件按钮区');
    const body = required(scroll.closest<HTMLElement>('[data-query-step="conditions"]')?.parentElement, '面板主体');
    const matchSection = required(ctx.host.querySelector<HTMLElement>('[data-condition-match]'), '条件关系');
    const sentence = required(expression.querySelector<HTMLElement>('[data-condition-sentence]'), '表达式内容');
    const expressionBody = required(sentence.parentElement, '表达式灰框');

    // 外层面板禁止纵向滚动，消除大滚动条套小滚动条
    expect(getComputedStyle(body).overflowY).toBe('hidden');
    expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight + 1);

    // 筛选条件采用无外框浅底微卡（方案 B）：滚动容器无外层灰框且左右距面板边 16px 对称，标题与“+ 添加条件”固定在滚动区外
    const panelEl = required(ctx.host.querySelector<HTMLElement>('[data-data-query-panel] > div'), '查询面板');
    const firstField = required(scroll.querySelector<HTMLElement>('[data-condition-field]'), '首个条件微卡');
    const panelRect = panelEl.getBoundingClientRect();
    const firstRect = firstField.getBoundingClientRect();
    expect(getComputedStyle(scroll).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(getComputedStyle(firstField).backgroundColor).toBe('rgb(243, 246, 255)');
    expect(Math.round(firstRect.left - panelRect.left)).toBe(16);
    expect(Math.round(panelRect.right - firstRect.right)).toBe(16);
    expect(listHead.querySelector('h3')?.textContent).toBe('筛选条件');
    expect(scroll.contains(listHead)).toBe(false);
    expect(scroll.contains(addBar)).toBe(false);
    expect(scroll.contains(matchSection)).toBe(false);
    expect(scroll.contains(expression)).toBe(false);
    const headTopBefore = listHead.getBoundingClientRect().top;
    const addTopBefore = addBar.getBoundingClientRect().top;

    // 卡片列表区自适应剩余高度并内部滚动，标题与“+ 添加条件”位置不动；滚动后同步显现顶部边界线
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    await vi.waitFor(() => expect(scroll.getAttribute('data-scroll-bottom')).toBe('true'));
    expect(scroll.getAttribute('data-scroll-top')).toBeNull();
    scroll.scrollTop = 80;
    scroll.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(scroll.getAttribute('data-scroll-top')).toBe('true');
    expect(listHead.getBoundingClientRect().top).toBe(headTopBefore);
    expect(addBar.getBoundingClientRect().top).toBe(addTopBefore);
    // 滚动后卡片左右边距仍保持 16px 对称，无挤压偏移
    const scrolledRect = firstField.getBoundingClientRect();
    expect(Math.round(scrolledRect.left - panelRect.left)).toBe(16);
    expect(Math.round(panelRect.right - scrolledRect.right)).toBe(16);

    // 条件表达式展开后的灰框受 max-height 限制，内容超出时在灰框内部单独滚动
    expect(getComputedStyle(expressionBody).overflowY).toBe('auto');
    expect(expressionBody.getBoundingClientRect().height).toBeLessThanOrEqual(121);
    expect(expressionBody.scrollHeight).toBeGreaterThan(expressionBody.clientHeight);
  });

  it('资源切换条采用下划线页签且展开换行时箭头与标题栏箭头竖直对齐并与第一行页签垂直居中；条件关系位于条件表达式正上方且按钮组换行在标题下方', async () => {
    using ctx = await setup(860);
    ctx.query.layers.toggleYear('bgdc_dltb', 2022);
    ctx.query.layers.toggleYear('bgdc_xzq', 2025);
    ctx.query.layers.toggleYear('bgdc_cjdcq', 2022);
    ctx.query.layers.setConditions(
      'bgdc_cjdcq_2022',
      withField(
        withValue(withField(EMPTY_CONDITIONS, 'TBMJ'), 'TBMJ', {
          control: 'INPUT',
          items: [{ operator: 'LIKE', text: '100' }],
          join: 'OR'
        }),
        'DLMC'
      )
    );
    await nextTick();

    // 等待 ObjectTabs 测量溢出并点击展开换行
    const expandTabs = await vi.waitFor(() =>
      required(ctx.host.querySelector<HTMLButtonElement>('[data-query-step="conditions"] button[aria-label="展开全部"]'), '展开全部按钮')
    );
    expandTabs.click();
    await nextTick();

    const stepFoldBtn = required(
      ctx.host.querySelector<HTMLElement>('[data-query-step="conditions"] button[aria-label="收起属性条件"]'),
      '属性条件收起按钮'
    );
    const tabsCollapseBtn = required(
      ctx.host.querySelector<HTMLElement>('[data-query-step="conditions"] button[aria-label="收起"]'),
      '页签收起按钮'
    );
    const tabList = required(
      ctx.host.querySelector<HTMLElement>('[data-query-step="conditions"] [role="tablist"]'),
      '对象页签列表'
    );
    const firstTab = required(tabList.querySelector<HTMLElement>('[role="tab"]'), '首个页签');
    // 多行换行已发生，且右侧箭头与标题栏箭头竖直对齐、与第一行页签垂直居中；每个页签带 × 移除按钮
    expect(tabList.getBoundingClientRect().height).toBeGreaterThan(60);
    expect(tabList.querySelectorAll('button[aria-label^="移除页签："]')).toHaveLength(3);
    expect(Math.abs(centerX(stepFoldBtn) - centerX(tabsCollapseBtn))).toBeLessThanOrEqual(0.5);
    expect(Math.abs(stepFoldBtn.getBoundingClientRect().right - tabsCollapseBtn.getBoundingClientRect().right)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(centerY(firstTab) - centerY(tabsCollapseBtn))).toBeLessThanOrEqual(0.5);

    // 条件关系位于条件表达式正上方，使用蓝色竖杠标题，切换按钮组换行在标题下方
    const matchSection = required(ctx.host.querySelector<HTMLElement>('[data-condition-match]'), '条件关系区块');
    const matchTitle = required(matchSection.querySelector<HTMLElement>('h3'), '条件关系标题');
    const matchGroup = required(matchSection.querySelector<HTMLElement>('[role="radiogroup"]'), '条件关系按钮组');
    const expression = required(ctx.host.querySelector<HTMLElement>('[data-condition-expression]'), '条件表达式');
    expect(matchTitle.textContent).toBe('条件关系');
    expect(matchGroup.getBoundingClientRect().top).toBeGreaterThanOrEqual(matchTitle.getBoundingClientRect().bottom);
    expect(matchSection.getBoundingClientRect().bottom).toBeLessThanOrEqual(expression.getBoundingClientRect().top);
    // 条件表达式收起态仅标题一行，下方不残留控件
    expect(expression.querySelector('[role="radiogroup"]')).toBeNull();
    expect(expression.getBoundingClientRect().height).toBeLessThanOrEqual(30);

    // 展开态下才显示表达式 / SQL 切换及语句预览
    required(expression.querySelector<HTMLButtonElement>('button[aria-expanded]'), '展开按钮').click();
    await nextTick();
    expect(expression.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(expression.getBoundingClientRect().height).toBeGreaterThan(80);
  });

  it('筛选条件字段显示顺次序号并与重要字段星标垂直居中对齐，筛选条件与条件关系右侧收起/展开按钮与条件表达式右缘对齐且独立折叠', async () => {
    using ctx = await setup(860);
    ctx.query.layers.toggleYear('bgdc_dltb', 2022);
    let conditions = withField(EMPTY_CONDITIONS, 'TBMJ');
    conditions = withValue(conditions, 'TBMJ', {
      control: 'INPUT',
      items: [{ operator: 'LIKE', text: '100' }],
      join: 'OR'
    });
    conditions = withField(conditions, 'DLMC');
    conditions = withField(conditions, 'BSM');
    ctx.query.layers.setConditions('bgdc_dltb_2022', { ...conditions, match: 'OR' });
    await nextTick();

    const cards = [...ctx.host.querySelectorAll<HTMLElement>('[data-condition-field]')];
    expect(cards).toHaveLength(3);
    // 非滚动状态：已填值微卡为浅蓝底、未填值微卡为页面浅灰底，且均保持左右 16px 对称、上下无滚动边界线
    const panelEl = required(ctx.host.querySelector<HTMLElement>('[data-data-query-panel] > div'), '查询面板');
    const scrollEl = required(ctx.host.querySelector<HTMLElement>('[data-conditions-scroll]'), '条件滚动区');
    const panelRect = panelEl.getBoundingClientRect();
    expect(scrollEl.getAttribute('data-scroll-top')).toBeNull();
    expect(scrollEl.getAttribute('data-scroll-bottom')).toBeNull();
    expect(getComputedStyle(required(cards[0], '已填值微卡')).backgroundColor).toBe('rgb(243, 246, 255)');
    expect(getComputedStyle(required(cards[1], '未填值微卡')).backgroundColor).toBe('rgb(245, 247, 251)');
    expect(Math.round(required(cards[0], '已填值微卡').getBoundingClientRect().left - panelRect.left)).toBe(16);
    expect(Math.round(panelRect.right - required(cards[0], '已填值微卡').getBoundingClientRect().right)).toBe(16);
    const indexes = cards.map(card => required(card.querySelector<HTMLElement>('[data-condition-index]'), '序号'));
    expect(indexes.map(el => el.textContent?.trim())).toStrictEqual(['1.', '2.', '3.']);
    // 序号、重要星标与字段名垂直居中对齐，且三张卡片序号左缘对齐在同一竖线上
    const firstCard = required(cards[0], '第一张卡片');
    const firstIndex = required(indexes[0], '第一个序号');
    const firstStar = required(firstCard.querySelector<HTMLElement>('[aria-label="重要字段"]'), '星标');
    const firstName = required(firstStar.nextElementSibling, '字段名');
    expect(Math.abs(centerY(firstIndex) - centerY(firstStar))).toBeLessThanOrEqual(1);
    expect(Math.abs(centerY(firstIndex) - centerY(firstName))).toBeLessThanOrEqual(1);
    for (const indexEl of indexes) {
      expect(Math.abs(indexEl.getBoundingClientRect().left - firstIndex.getBoundingClientRect().left)).toBeLessThanOrEqual(
        0.5
      );
    }

    // 三处标题栏右侧的收起/展开按钮右边缘对齐在同一竖线上
    const listToggle = required(
      ctx.host.querySelector<HTMLButtonElement>('[data-condition-list-head] button[aria-expanded]'),
      '筛选条件折叠按钮'
    );
    const matchToggle = required(
      ctx.host.querySelector<HTMLButtonElement>('[data-condition-match] button[aria-expanded]'),
      '条件关系折叠按钮'
    );
    const exprToggle = required(
      ctx.host.querySelector<HTMLButtonElement>('[data-condition-expression] button[aria-expanded]'),
      '条件表达式折叠按钮'
    );
    expect(Math.abs(listToggle.getBoundingClientRect().right - exprToggle.getBoundingClientRect().right)).toBeLessThanOrEqual(
      0.5
    );
    expect(
      Math.abs(matchToggle.getBoundingClientRect().right - exprToggle.getBoundingClientRect().right)
    ).toBeLessThanOrEqual(0.5);

    // 分别收起筛选条件和条件关系，验证紧凑且互不影响
    listToggle.click();
    await nextTick();
    expect(ctx.host.querySelector('[data-conditions-scroll]')).toBeNull();
    expect(ctx.host.querySelector('[data-condition-add-bar]')).toBeNull();
    expect(ctx.host.querySelector('[data-condition-match] [role="radiogroup"]')).not.toBeNull();

    matchToggle.click();
    await nextTick();
    expect(ctx.host.querySelector('[data-condition-match] [role="radiogroup"]')).toBeNull();
  });

  it('标题栏外置保存方案与查询方案入口互斥展开，浮层宽 320px 贴右侧展开且方案列表限高内部滚动', async () => {
    using ctx = await setup(860);
    const saveBtn = required(ctx.host.querySelector<HTMLButtonElement>('button[aria-label="保存当前为方案"]'), '保存方案按钮');
    const presetsBtn = required(ctx.host.querySelector<HTMLButtonElement>('button[aria-label="查询方案"]'), '查询方案按钮');
    expect(saveBtn.disabled).toBe(true);

    ctx.query.layers.toggleYear('bgdc_dltb', 2025);
    for (let i = 1; i <= 8; i += 1) {
      ctx.query.presets.save(`测试方案 ${i}`, {
        objects: [
          {
            code: 'bgdc_dltb',
            year: 2025,
            name: '地类图斑',
            checked: true,
            conditions: EMPTY_CONDITIONS,
            conditionCount: i % 3
          }
        ],
        currentKey: 'bgdc_dltb_2025',
        scope: { kind: 'province' }
      });
    }
    const firstPreset = required(ctx.query.presets.saved.value[0], '第一条方案');
    ctx.query.presets.togglePin(firstPreset.id);
    await nextTick();

    expect(saveBtn.disabled).toBe(false);
    const panel = required(ctx.host.querySelector<HTMLElement>('[data-data-query-panel] > div'), '面板');
    const panelRect = panel.getBoundingClientRect();

    // 打开保存浮层：宽 320px，位于面板右侧
    saveBtn.click();
    await nextTick();
    const savePop = required(ctx.host.querySelector<HTMLElement>('[data-save-preset-popover]'), '保存方案浮层');
    expect(Math.round(savePop.getBoundingClientRect().width)).toBe(320);
    expect(savePop.getBoundingClientRect().left).toBeGreaterThanOrEqual(panelRect.right + 11);

    // 点击查询方案互斥关闭保存浮层，列表宽 320px、高度不超过 420px 且内部可滚动
    presetsBtn.click();
    await nextTick();
    expect(ctx.host.querySelector('[data-save-preset-popover]')).toBeNull();
    const listPop = required(ctx.host.querySelector<HTMLElement>('[data-query-presets-popover]'), '查询方案浮层');
    const listRect = listPop.getBoundingClientRect();
    expect(Math.round(listRect.width)).toBe(320);
    expect(listRect.height).toBeLessThanOrEqual(420.5);
    expect(listRect.left).toBeGreaterThanOrEqual(panelRect.right + 11);

    const cards = [...listPop.querySelectorAll<HTMLElement>('[data-preset-card]')];
    expect(cards).toHaveLength(8);
    const scrollBox = required(cards[0]?.parentElement, '方案滚动容器');
    expect(scrollBox.scrollHeight).toBeGreaterThan(scrollBox.clientHeight);

    // 聚焦卡片显现右侧操作图标时，卡片高度及下方相邻卡片位置零像素偏移（无抖动）
    const firstCard = required(cards[0], '第一张卡片');
    const secondCard = required(cards[1], '第二张卡片');
    const rectBefore = firstCard.getBoundingClientRect();
    const nextTopBefore = secondCard.getBoundingClientRect().top;
    firstCard.focus();
    await nextTick();
    const rectAfter = firstCard.getBoundingClientRect();
    expect(rectAfter.height).toBe(rectBefore.height);
    expect(rectAfter.top).toBe(rectBefore.top);
    expect(secondCard.getBoundingClientRect().top).toBe(nextTopBefore);
  });

  it('行尾标注入口展开 300px 浮层且不越过结果面板下界，开关默认关闭并可切换启用', async () => {
    using ctx = await setup(860, () => 520);
    ctx.query.layers.toggleYear('bgdc_dltb', 2025);
    await nextTick();

    const panel = required(ctx.host.querySelector<HTMLElement>('[data-data-query-panel] > div'), '面板');
    const row = required(ctx.host.querySelector<HTMLElement>('[data-object-row="bgdc_dltb_2025"]'), '对象行');
    const trigger = required(
      row.querySelector<HTMLButtonElement>('[data-label-trigger="bgdc_dltb_2025"]'),
      '行尾标注按钮'
    );
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);

    trigger.click();
    await nextTick();

    const popover = required(document.body.querySelector<HTMLElement>('[data-layer-popover]'), '标注浮层');
    const editor = required(popover.querySelector<HTMLElement>('[data-label-editor="bgdc_dltb_2025"]'), '标注编辑器');
    const switchInput = required(
      editor.querySelector<HTMLInputElement>('input[role="switch"][aria-label="显示地类图斑的标注"]'),
      '显示标注开关'
    );
    expect(switchInput.getAttribute('aria-checked')).toBe('false');

    await vi.waitFor(() => {
      const panelRect = panel.getBoundingClientRect();
      const popRect = popover.getBoundingClientRect();
      expect(Math.round(popRect.width)).toBe(300);
      expect(Math.round(popRect.left - panelRect.right)).toBe(10);
      expect(popRect.bottom).toBeLessThanOrEqual(520.5);
      expect(popover.scrollWidth).toBeLessThanOrEqual(popover.clientWidth + 1);
    });

    // 打开开关后状态切换为开启，浮层仍受下界限制
    switchInput.click();
    await nextTick();
    await vi.waitFor(() => {
      expect(switchInput.getAttribute('aria-checked')).toBe('true');
      expect(popover.getBoundingClientRect().bottom).toBeLessThanOrEqual(520.5);
    });
  });
});
