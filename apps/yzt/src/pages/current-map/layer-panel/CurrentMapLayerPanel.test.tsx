import type { CameraState, SceneStatus } from '@mx/map-core';
import { type MapContext, provideMap } from '@mx/map-vue';
import { type DOMWrapper, mount, type VueWrapper } from '@vue/test-utils';
import { ElCheckbox, ElOption, ElSelect, ElTooltip } from 'element-plus';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, effectScope, nextTick, shallowRef, watchEffect } from 'vue';
import { OTHER_ITEM } from '@/features/resource-map/classification';
import { CLASS_FIELD } from '@/features/resource-map/filter-fields';
import { type ResourceLayers, useResourceLayers } from '@/features/resource-map/composables/useResourceLayers';
import { useResourcePanelLayout } from '@/features/resource-map/composables/useResourcePanelLayout';
import { type YearCompare, useYearCompare } from '@/features/resource-map/composables/useYearCompare';
import { type ResourceSymbols, useResourceSymbols } from '@/features/resource-map/composables/useResourceSymbols';
import { VACANT } from '@/features/resource-map/test-overlays';
import type { ValueOverlay } from '@/features/resource-map/value-overlays';
import { sceneManifestSchema } from '@/features/scene-models/api';
import { buildModelCatalog } from '@/features/scene-models/catalog';
import { ModelKindSelect } from '@/features/scene-models/components/ModelKindSelect';
import { type SceneModels, useSceneModels } from '@/features/scene-models/composables/useSceneModels';
import { LAYER_HINTS, type LayerHint } from '@/shared/config/layer-hints';
import { ALL_REQUEST_KINDS } from '@/shared/map/request-status/request-status';
import type { RequestStatus } from '@/shared/map/request-status/useRequestStatus';
import type { ResourceTreeCategory } from '@/shared/resource-catalog/api';
import { buildCatalog, type ResourceCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import { LayerPopover } from '@/shared/map/layer-panel/LayerPopover';
import { PanelToolbar } from '@/shared/map/layer-panel/PanelToolbar';
import { CurrentMapLayerPanel } from './CurrentMapLayerPanel';
import { type CurrentLayers, useCurrentLayers } from './useCurrentLayers';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };

// 叠加项的登记：默认没有，用到的用例自己登记（test-overlays.ts 的假登记），结束时清掉
const OVERLAYS = vi.hoisted(() => ({ registered: {} as Readonly<Record<string, readonly ValueOverlay[]>> }));
vi.mock('@/features/resource-map/value-overlays', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/resource-map/value-overlays')>();
  return { ...actual, valueOverlaysOf: (code: string) => OVERLAYS.registered[code] ?? [] };
});

function layer(code: string, name: string, geoType: 'Polygon' | 'Line' | 'Point' = 'Polygon') {
  return { code, name, geoType, yearList: [2023, 2024] as [number, ...number[]] };
}

// 只有地类图斑默认在当前地图里；公路线层的最小显示级别是 9（登记的层级）
const CATALOG = buildCatalog([
  {
    code: null,
    name: '基础库',
    children: [
      {
        code: 'tdzy',
        name: '土地资源',
        children: [layer('bgdc_dltb', '地类图斑'), layer('bgdc_cjdcq', '村级调查区'), layer('csxhjctb_hydl', '水域线层', 'Line')]
      }
    ]
  },
  { code: 'jt', name: '交通', children: [layer('csxhjctb_lrdl', '公路线层', 'Line')] }
] satisfies ResourceTreeCategory[]);

// 两个三维模型：车站能漫游，白膜能换效果
const MODELS = buildModelCatalog(
  sceneManifestSchema.parse({
    models: [
      {
        id: 'station',
        name: '苏州站地下空间',
        cityCode: '320500',
        kind: 'indoor',
        underground: true,
        tileset: 'S.json',
        routes: [{ id: 'enter', name: '进站', path: [[120.666, 31.3175, -5.1], [120.667, 31.3175, -5.1]] }]
      },
      {
        id: 'white',
        name: '苏州白膜',
        cityCode: '320500',
        kind: 'white',
        underground: false,
        effects: [{ id: 'plain', label: '无纹理', tileset: 'W/plain.json' }]
      }
    ]
  }),
  'https://maps.test/3dt/manifest.json'
);

// 页面创建地图和拥有者，渲染面板；没有画布，只看面板和拥有者的状态。模型的状态报告由用例给；
// 资源目录可以先不到（status 是页面给的查询状态，catalog 由用例在之后给）；perDimension 同页面的开关（ADR 0169）
async function mountPanel({
  modelsStatus = 'ready',
  status = 'ready',
  catalogReady = true,
  hints = new Set(LAYER_HINTS),
  perDimension = false,
  compareBlocked = shallowRef(false)
}: {
  modelsStatus?: 'ready' | 'failed';
  status?: 'ready' | 'loading' | 'failed';
  catalogReady?: boolean;
  hints?: ReadonlySet<LayerHint>;
  perDimension?: boolean;
  compareBlocked?: { readonly value: boolean };
} = {}) {
  let owner: ResourceLayers | undefined;
  let compare: YearCompare | undefined;
  let resourceSymbols: ResourceSymbols | undefined;
  let models: SceneModels | undefined;
  let current: CurrentLayers | undefined;
  let context: MapContext | undefined;
  const legendCodes: (string | null)[] = [];
  const sceneStatus = shallowRef<SceneStatus>(new Map());
  const onRetryModels = vi.fn<() => void>();
  const onRetry = vi.fn<() => void>();
  const catalog = shallowRef<ResourceCatalog | undefined>(catalogReady ? CATALOG : undefined);
  const catalogStatus = shallowRef(status);
  // 请求状态只用到行内转圈、失败的集合；页面在明细里点了一行时换一个新对象
  const loadingKeys = shallowRef<ReadonlySet<string>>(new Set());
  const failedKeys = shallowRef<ReadonlySet<string>>(new Set());
  const requests: RequestStatus = {
    items: computed(() => []),
    now: shallowRef(0),
    display: shallowRef(null),
    loadingKeys: computed(() => loadingKeys.value),
    failedKeys: computed(() => failedKeys.value),
    kinds: computed(() => ALL_REQUEST_KINDS)
  };
  const reveal = shallowRef<{ readonly key: string } | null>(null);
  const legendYield = shallowRef<string | null>(null);
  const Page = defineComponent(() => {
    const map = provideMap({ groups: ['resources'], camera: CAMERA });
    const symbols = useResourceSymbols({ catalog });
    const yearCompare = useYearCompare({ state: () => layers.state.value, blocked: () => compareBlocked.value });
    const layers = useResourceLayers(map, {
      catalog,
      symbols,
      tileBase: 'http://localhost/tiles/',
      perDimension,
      swipeSideOf: yearCompare.swipeSideOf
    });
    compare = yearCompare;
    const layout = useResourcePanelLayout();
    const sceneModels = useSceneModels({ ...map, sceneStatus }, MODELS);
    const list = useCurrentLayers(layers, sceneModels);
    owner = layers;
    resourceSymbols = symbols;
    models = sceneModels;
    current = list;
    context = map;
    return () => (
      <CurrentMapLayerPanel
        resources={layers}
        compare={yearCompare}
        current={list}
        symbols={symbols}
        layout={layout}
        models={sceneModels}
        modelsStatus={modelsStatus}
        status={catalogStatus.value}
        onRetry={onRetry}
        requests={requests}
        hints={hints}
        reveal={reveal.value}
        legendYield={legendYield.value}
        onLegendCode={(code: string | null) => legendCodes.push(code)}
        onRetryModels={onRetryModels}
      />
    );
  });
  const wrapper = mount(Page, { attachTo: document.body });
  await nextTick();
  if (!owner || !resourceSymbols || !models || !current || !context || !compare) {
    throw new Error('页面没有创建拥有者');
  }
  return {
    wrapper,
    owner,
    compare,
    symbols: resourceSymbols,
    models,
    current,
    map: context,
    sceneStatus,
    legendCodes,
    onRetryModels,
    onRetry,
    catalog,
    catalogStatus,
    loadingKeys,
    failedKeys,
    reveal,
    legendYield
  };
}

const node = (wrapper: VueWrapper, code: string) => wrapper.get(`[data-catalog-node="resource:${code}"]`);
const row = (wrapper: VueWrapper, code: string) => wrapper.get(`[data-current-row="resource:${code}"]`);
const tool = (wrapper: VueWrapper, key: string) => wrapper.get(`[data-tool="${key}"]`);
const currentOrder = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-current-row]').map(item => item.attributes('data-current-row')?.replace('resource:', ''));
function selectedRow(wrapper: VueWrapper): string | null {
  const found = wrapper.find('[data-current-row][aria-selected="true"]');
  return found.exists() ? (found.attributes('data-current-row')?.replace('resource:', '') ?? null) : null;
}
const popover = () => document.querySelector<HTMLElement>('[data-layer-popover]');
// 图例浮层：标题栏、标题上的样式设置、内容区（标题栏下面）
const layerPopover = () => required(popover(), '图例浮层');
const settingsButton = () =>
  required(layerPopover().querySelector<HTMLButtonElement>('button[aria-label="样式设置"]'), '样式设置');
const popoverBody = () => required(layerPopover().lastElementChild, '浮层的内容区');
// 标题栏从左到右：符号预览记作 svg，按钮记读屏名称，其余记文字
const legendHeader = () =>
  [...required(layerPopover().firstElementChild, '浮层的标题栏').children].map(child =>
    child.localName === 'svg' ? 'svg' : (child.getAttribute('aria-label') ?? child.textContent)
  );
// 样式设置按没按下，内容是子图例、样式设置还是空的（空的由 :empty 藏起来，只剩标题栏）。jsdom 的 :empty 把 Vue 片段
// 的空文本节点也算作内容，这里照 CSS 的规则只看元素和非空的文字
const legendShown = () => ({
  pressed: settingsButton().getAttribute('aria-pressed'),
  browsing: popoverBody().querySelector('[data-layer-legend]') !== null,
  settings: popoverBody().querySelector('[data-legend-settings]') !== null,
  empty: popoverBody().childElementCount === 0 && popoverBody().textContent === ''
});
const LEGEND_BROWSING = { pressed: 'false', browsing: true, settings: false, empty: false };
const LEGEND_SETTINGS = { pressed: 'true', browsing: false, settings: true, empty: false };
const LEGEND_EMPTY = { pressed: 'false', browsing: false, settings: false, empty: true };
// 点图例浮层子图例里的一类（值的 data-value、地类的 data-landuse）
async function editClass(selector: string) {
  required(layerPopover().querySelector<HTMLButtonElement>(`${selector} button`), selector).click();
  await nextTick();
}
// 图例浮层子图例里一类的过滤标记
const excludedOf = (selector: string) =>
  required(layerPopover().querySelector(`${selector} button`), selector).getAttribute('data-excluded');
// 样式设置里"类别"选着的一类
const pickedClass = (wrapper: VueWrapper) =>
  required(
    wrapper.findAllComponents(ElSelect).find(select => select.props('ariaLabel') === '选择要修改的类别'),
    '类别的下拉'
  ).props('modelValue');
// 右键菜单里的定位；焦点在不在右键菜单里
const locateItem = () => document.querySelector<HTMLButtonElement>('[data-menu-item="locate"]');
const menuItem = (key: string) =>
  required(document.querySelector<HTMLButtonElement>(`[data-menu-item="${key}"]`), `菜单项 ${key}`);
const menuHasFocus = () => Boolean(document.activeElement?.closest('[data-panel-menu]'));
const roamItem = () => required(document.querySelector<HTMLButtonElement>('[data-menu-item="roam"]'), '漫游');
// 目录显示的内容（用户 2026-11-15，2026-11-16 改成搜索行下面带数量的标签）：显示着的节点、选中的标签、
// 各标签的读屏名称（名称和数量）、点某个标签
const catalogKeys = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-catalog-node]').map(item => item.attributes('data-catalog-node'));
const shownView = (wrapper: VueWrapper) =>
  wrapper.get('[data-catalog-view][aria-selected="true"]').attributes('data-catalog-view');
const viewTabs = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-catalog-view]').map(item => item.attributes('aria-label'));
async function showView(wrapper: VueWrapper, view: 'all' | 'models' | 'resources') {
  await wrapper.get(`[data-catalog-view="${view}"]`).trigger('click');
}
// 图层（下段）的标签（ADR 0161）：三维里才有
const layerTabs = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-current-view]').map(item => item.attributes('aria-label'));
async function showLayers(wrapper: VueWrapper, view: 'all' | 'models' | 'resources') {
  await wrapper.get(`[data-current-view="${view}"]`).trigger('click');
}
// 图层里全部的行（资源、模型的键）
const rowKeys = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-current-row]').map(item => item.attributes('data-current-row'));
const coverOf = (wrapper: VueWrapper, code: string) => row(wrapper, code).find('[data-row-cover]').exists();
// 行内提示（ADR 0167）：同一份状态，模型加载失败、地类图斑盖住模型、这一轮有瓦片失败；看哪几样显示着
async function arrangeHints(hints?: ReadonlySet<LayerHint>) {
  const panel = await mountPanel(hints ? { hints } : {});
  panel.models.add(['white']);
  panel.map.setDimension('3d');
  panel.sceneStatus.value = new Map([['white/plain', { state: 'failed', error: new Error('404') }]]);
  await row(panel.wrapper, 'bgdc_dltb').trigger('click');
  await tool(panel.wrapper, 'move-top').trigger('click');
  panel.failedKeys.value = new Set(['resource:bgdc_dltb']);
  await nextTick();
  return panel.wrapper;
}
// 失败模型的右键菜单里有没有"重新加载"；看完按 Esc 关上
async function retryInMenu(wrapper: VueWrapper) {
  await wrapper.get('[data-current-row="model:white"]').trigger('contextmenu');
  const shown = document.querySelector('[data-menu-item="retry"]') !== null;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  return shown;
}
const hintsShown = (wrapper: VueWrapper) => [
  row(wrapper, 'bgdc_dltb').find('[data-status="tile-error"]').exists(),
  wrapper.get('[data-current-row="model:white"]').find('[aria-label="加载失败"]').exists(),
  wrapper.get('[data-current-row="model:white"]').text().includes('重试'),
  coverOf(wrapper, 'bgdc_dltb')
];
// 鼠标点一下：jsdom 按下鼠标时不移动焦点，这里照浏览器的做法，按下没被 preventDefault 时聚焦最近的可聚焦祖先
async function press(target: Pick<DOMWrapper<Element>, 'element' | 'trigger'>) {
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  target.element.dispatchEvent(down);
  if (!down.defaultPrevented) {
    target.element.closest<HTMLElement>('[tabindex]')?.focus();
  }
  await target.trigger('click');
}
// 鼠标点行里能聚焦的图标，再对有焦点的元素按 Delete：选中的行、焦点是否在这一行上、这一行是否被移除
async function pressRowIcon(wrapper: VueWrapper, key: string, icon: string) {
  const target = wrapper.get(`[data-current-row="${key}"]`);
  await press(target.get(icon));
  const selected = wrapper.get('[data-current-row][aria-selected="true"]').attributes('data-current-row');
  const focused = document.activeElement === target.element;
  required(document.activeElement, '有焦点的元素').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })
  );
  await nextTick();
  return { selected, focused, removed: !rowKeys(wrapper).includes(key) };
}

afterEach(() => {
  // Element 的提示挂在 body 下，不归组件管
  document.body.innerHTML = '';
  OVERLAYS.registered = {};
});

describe('CurrentMapLayerPanel', () => {
  it('目录多选后批量添加（用户 2026-11-22：标题的添加、移除只在多选时出现）：只加还没加的，整批放在最上面、保持目录的先后，选中第一个（ADR 0157）', async () => {
    const { wrapper, owner } = await mountPanel();
    await tool(wrapper, 'expand-all').trigger('click');
    expect(wrapper.find('[data-tool="add"]').exists()).toBe(false);

    await node(wrapper, 'csxhjctb_hydl').trigger('click', { ctrlKey: true });
    expect(wrapper.find('[data-tool="add"]').exists()).toBe(false);
    await node(wrapper, 'bgdc_dltb').trigger('click', { ctrlKey: true });
    await node(wrapper, 'bgdc_cjdcq').trigger('click', { ctrlKey: true });
    // 批量按钮在展开、收起的左边
    const tools = wrapper.findAll('[data-tool]').map(item => item.attributes('data-tool'));
    expect(tools.slice(0, 4)).toStrictEqual(['add', 'remove', 'expand-all', 'collapse-all']);
    await tool(wrapper, 'add').trigger('click');

    expect(currentOrder(wrapper)).toStrictEqual(['bgdc_cjdcq', 'csxhjctb_hydl', 'bgdc_dltb']);
    expect(selectedRow(wrapper)).toBe('bgdc_cjdcq');
    expect(owner.state.value.displays.get('csxhjctb_hydl')).toMatchObject({ added: true, checked: true });
    // 都加过了：添加不可用，移除可用
    expect(tool(wrapper, 'add').attributes('aria-disabled')).toBe('true');
    expect(tool(wrapper, 'remove').attributes('aria-disabled')).toBe('false');

    // 单击一项是添加或移除，多选随之清空，批量按钮收起
    await node(wrapper, 'csxhjctb_hydl').trigger('click');
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.added).toBe(false);
    expect(wrapper.find('[data-tool="add"]').exists()).toBe(false);
    await node(wrapper, 'csxhjctb_hydl').trigger('pointerleave', { pointerType: 'mouse' });
    await node(wrapper, 'csxhjctb_hydl').trigger('click');
    await nextTick();
    expect(currentOrder(wrapper)).toStrictEqual(['csxhjctb_hydl', 'bgdc_cjdcq', 'bgdc_dltb']);
  });

  it('多选时右键选中里的项：菜单作用于整个选中，标题的批量按钮写出能做几项、做不了的原因；右键选中以外的项清空多选、只作用于它；定位的说明是回车（用户 2026-11-22）', async () => {
    const { wrapper, owner } = await mountPanel();
    await tool(wrapper, 'expand-all').trigger('click');
    await node(wrapper, 'bgdc_dltb').trigger('click', { ctrlKey: true });
    await node(wrapper, 'bgdc_cjdcq').trigger('click', { ctrlKey: true });
    await node(wrapper, 'csxhjctb_hydl').trigger('click', { ctrlKey: true });
    const catalogTools = () => required(wrapper.findAllComponents(PanelToolbar)[0], '资源的工具栏').props('items');
    expect(catalogTools()).toContainEqual(expect.objectContaining({ key: 'add', tip: '添加 2 项', disabled: false }));
    expect(catalogTools()).toContainEqual(expect.objectContaining({ key: 'remove', tip: '移除 1 项', disabled: false }));

    await node(wrapper, 'bgdc_cjdcq').trigger('contextmenu');
    expect(menuItem('add').textContent).toContain('添加 2 项');
    expect(menuItem('remove').textContent).not.toContain('项');
    expect(locateItem()?.textContent).toContain('回车');
    menuItem('add').click();
    await nextTick();
    expect(owner.state.value.displays.get('bgdc_cjdcq')?.added).toBe(true);
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.added).toBe(true);
    expect(catalogTools()).toContainEqual(
      expect.objectContaining({ key: 'add', tip: '选中的都已添加', disabled: true })
    );

    await node(wrapper, 'csxhjctb_lrdl').trigger('contextmenu');
    expect(menuItem('add').textContent).not.toContain('项');
    expect(wrapper.find('[data-tool="add"]').exists()).toBe(false);
    menuItem('add').click();
    await nextTick();
    expect(owner.state.value.displays.get('csxhjctb_lrdl')?.added).toBe(true);
    expect(currentOrder(wrapper)[0]).toBe('csxhjctb_lrdl');
  });

  it('移除选中的行：选中相邻的，目录里的资源仍在；全部移除后是空状态，工具栏不可用', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['bgdc_cjdcq', 'csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('click');

    await row(wrapper, 'csxhjctb_hydl').get('button[aria-label="移除：水域线层"]').trigger('click');
    expect(currentOrder(wrapper)).toStrictEqual(['bgdc_cjdcq', 'bgdc_dltb']);
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.added).toBe(false);

    await row(wrapper, 'bgdc_dltb').trigger('keydown', { key: 'Delete' });
    await row(wrapper, 'bgdc_cjdcq').trigger('keydown', { key: 'Delete' });
    expect(wrapper.text()).toContain('当前地图还没有图层');
    expect(tool(wrapper, 'move-up').attributes('aria-disabled')).toBe('true');
    expect(tool(wrapper, 'opacity').attributes('aria-disabled')).toBe('true');
  });

  it('工具栏移动选中的一行：上移、置顶、置底，到头时不可用', async () => {
    const { wrapper } = await mountPanel();
    await tool(wrapper, 'expand-all').trigger('click');
    await node(wrapper, 'bgdc_cjdcq').trigger('click', { ctrlKey: true });
    await node(wrapper, 'csxhjctb_hydl').trigger('click', { ctrlKey: true });
    await tool(wrapper, 'add').trigger('click');
    await row(wrapper, 'bgdc_dltb').trigger('click');

    await tool(wrapper, 'move-top').trigger('click');
    expect(currentOrder(wrapper)).toStrictEqual(['bgdc_dltb', 'bgdc_cjdcq', 'csxhjctb_hydl']);
    expect(tool(wrapper, 'move-up').attributes('aria-disabled')).toBe('true');
    await tool(wrapper, 'move-bottom').trigger('click');
    expect(currentOrder(wrapper)).toStrictEqual(['bgdc_cjdcq', 'csxhjctb_hydl', 'bgdc_dltb']);
    await tool(wrapper, 'move-up').trigger('click');
    expect(currentOrder(wrapper)).toStrictEqual(['bgdc_cjdcq', 'bgdc_dltb', 'csxhjctb_hydl']);
  });

  it('透明度和图例是两个浮层：再点入口、关闭按钮、Esc 关闭；点行首的符号选中并打开图例', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('click');

    await tool(wrapper, 'opacity').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('地类图斑的透明度');
    expect(tool(wrapper, 'opacity').attributes('aria-pressed')).toBe('true');
    await tool(wrapper, 'opacity').trigger('click');
    expect(popover()).toBeNull();

    await row(wrapper, 'csxhjctb_hydl').get('[data-row-symbol]').trigger('click');
    expect(selectedRow(wrapper)).toBe('csxhjctb_hydl');
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的图例');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(popover()).toBeNull();
  });

  it('标注（ADR 0160）：工具栏第 8 个按钮、右键菜单的"标注"打开第三种浮层；菜单直接显示、隐藏标注', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('click');

    await tool(wrapper, 'label').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的标注');
    expect(tool(wrapper, 'label').attributes('aria-pressed')).toBe('true');
    expect(popover()?.querySelector('[data-label-editor="csxhjctb_hydl"]')).not.toBeNull();
    await tool(wrapper, 'label').trigger('click');
    expect(popover()).toBeNull();

    await row(wrapper, 'csxhjctb_hydl').trigger('contextmenu');
    expect(menuItem('label-visible').textContent).toContain('显示标注');
    menuItem('label-visible').click();
    await nextTick();
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.labeled).toBe(true);
    expect(popover()).toBeNull();

    await row(wrapper, 'bgdc_dltb').trigger('contextmenu');
    expect(menuItem('label-visible').textContent).toContain('显示标注');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('contextmenu');
    expect(menuItem('label-visible').textContent).toContain('隐藏标注');
    menuItem('label').click();
    await nextTick();
    expect(selectedRow(wrapper)).toBe('csxhjctb_hydl');
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的标注');
  });

  it('三维模型（ADR 0194）：图例只有标题栏（符号、名称、种类），标注是名称的编辑器；菜单直接开关名称，没有透明度和过滤', async () => {
    const { wrapper, models, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    models.add(['station']);
    await nextTick();
    const station = () => wrapper.get('[data-current-row="model:station"]');
    await station().trigger('click');

    await tool(wrapper, 'legend').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('苏州站地下空间的图例');
    expect(legendHeader()).toStrictEqual(['svg', '苏州站地下空间', '室内', '关闭']);
    expect(popoverBody().childElementCount).toBe(0);

    // 换到资源时浮层跟着换，再换回模型
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的图例');
    await station().trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('苏州站地下空间的图例');

    await tool(wrapper, 'label').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('苏州站地下空间的标注');
    const editor = required(popover()?.querySelector('[data-label-editor="station"]'), '名称的编辑器');
    expect(editor.textContent).toContain('显示标注');
    expect(editor.textContent).not.toContain('字段');
    expect(editor.textContent).not.toContain('放置');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    await station().trigger('contextmenu');
    expect(document.querySelector('[data-menu-item="opacity"]')).toBeNull();
    expect(document.querySelector('[data-menu-item="filter"]')).toBeNull();
    expect(menuItem('label-visible').textContent).toContain('隐藏标注');
    menuItem('label-visible').click();
    await nextTick();
    expect(models.labeledOf('station')).toBe(false);
  });

  it('过滤（ADR 0173）：工具栏的过滤打开第四种浮层，勾选立即生效；过滤着的行名称后面一个漏斗，点了也打开', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    expect(row(wrapper, 'csxhjctb_hydl').find('[data-row-filtered]').exists()).toBe(false);

    await tool(wrapper, 'filter').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的过滤');
    expect(tool(wrapper, 'filter').attributes('aria-pressed')).toBe('true');
    const canal = required(
      popover()?.querySelector<HTMLInputElement>('[data-feature-filter="csxhjctb_hydl"] [data-filter-value="水渠"] input'),
      '水渠的复选框'
    );
    canal.click();
    await nextTick();
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.filter).toStrictEqual({ [CLASS_FIELD]: ['河流', OTHER_ITEM] });
    expect(row(wrapper, 'csxhjctb_hydl').find('[data-row-filtered]').attributes('aria-label')).toContain(
      '已过滤：分类：河流、其他'
    );

    await tool(wrapper, 'filter').trigger('click');
    expect(popover()).toBeNull();
    await row(wrapper, 'csxhjctb_hydl').get('[data-row-filtered]').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的过滤');
    await row(wrapper, 'csxhjctb_hydl').get('[data-row-filtered]').trigger('click');
    expect(popover()).toBeNull();
  });

  it('过滤：右键菜单的"过滤"打开；没有可过滤字段的资源、三维模型不能过滤，选中它们时过滤浮层关闭', async () => {
    const { wrapper, owner, current } = await mountPanel();
    owner.add(['csxhjctb_hydl', 'bgdc_cjdcq']);
    current.add(['model:white']);
    await nextTick();

    await row(wrapper, 'csxhjctb_hydl').trigger('contextmenu');
    menuItem('filter').click();
    await nextTick();
    expect(selectedRow(wrapper)).toBe('csxhjctb_hydl');
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的过滤');

    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    expect(popover()).toBeNull();
    expect(tool(wrapper, 'filter').attributes('aria-disabled')).toBe('true');
    await row(wrapper, 'bgdc_cjdcq').trigger('contextmenu');
    expect(menuItem('filter').disabled).toBe(true);
    expect(menuItem('filter').textContent).toContain('没有可过滤的字段');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();

    await wrapper.get('[data-current-row="model:white"]').trigger('click');
    expect(tool(wrapper, 'filter').attributes('aria-disabled')).toBe('true');
  });

  it('换选中的行时浮层跟着换；隐藏的行仍在图层里，复选框不改选中', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'opacity').trigger('click');

    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的透明度');

    await row(wrapper, 'bgdc_dltb').get('input[type="checkbox"]').setValue(false);
    expect(owner.state.value.displays.get('bgdc_dltb')).toMatchObject({ added: true, checked: false });
    expect(selectedRow(wrapper)).toBe('csxhjctb_hydl');
  });

  it('在目录里按回车定位已添加的资源：在图层里选中并闪一下；没添加的不动；双击不再定位（用户 2026-11-22）', async () => {
    const { wrapper } = await mountPanel();
    await tool(wrapper, 'expand-all').trigger('click');

    await node(wrapper, 'bgdc_dltb').trigger('dblclick');
    await node(wrapper, 'bgdc_cjdcq').trigger('keydown', { key: 'Enter' });
    expect(selectedRow(wrapper)).toBeNull();
    await node(wrapper, 'bgdc_dltb').trigger('keydown', { key: 'Enter' });
    await nextTick();
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
    expect(row(wrapper, 'bgdc_dltb').classes().some(name => name.includes('flash'))).toBe(true);
  });

  it('定位在右键菜单和双击里：二维图层没到最小显示级别时放大到那一级，到了就不可用（后端给不出范围）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_lrdl']);
    await nextTick();

    await row(wrapper, 'csxhjctb_lrdl').trigger('contextmenu');
    expect(locateItem()?.disabled).toBe(false);
    expect(locateItem()?.textContent).toContain('放大到第 9 级');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('contextmenu');
    expect(locateItem()?.disabled).toBe(true);
  });

  it('工具栏没有移除，过滤紧跟图例（用户 2026-11-24，ADR 0173）；移除选中的一行用 Delete，选中相邻的', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_lrdl']);
    await nextTick();
    const keys = wrapper.findAll('[aria-label="图层的操作"] [data-tool]').map(item => item.attributes('data-tool'));
    expect(keys).toStrictEqual(['move-up', 'move-down', 'move-top', 'move-bottom', 'opacity', 'legend', 'filter', 'label']);

    await row(wrapper, 'csxhjctb_lrdl').trigger('click');
    await row(wrapper, 'csxhjctb_lrdl').trigger('keydown', { key: 'Delete' });
    expect(currentOrder(wrapper)).toStrictEqual(['bgdc_dltb']);
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
  });

  it('右键图层的一行：先选中它，菜单里能隐藏、移动和移除', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();

    await row(wrapper, 'bgdc_dltb').trigger('contextmenu');
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
    const labels = [...document.querySelectorAll('[data-menu-item]')].map(item => item.getAttribute('data-menu-item'));
    expect(labels).toStrictEqual([
      'visible',
      'opacity',
      'legend',
      'filter',
      'label-visible',
      'label',
      'locate',
      'move-up',
      'move-down',
      'move-top',
      'move-bottom',
      'remove'
    ]);

    document.querySelector<HTMLElement>('[data-menu-item="visible"]')?.click();
    await nextTick();
    expect(owner.state.value.displays.get('bgdc_dltb')?.checked).toBe(false);
    expect(document.querySelector('[data-panel-menu]')).toBeNull();
  });

  it('二维、三维各一套时（ADR 0169）：二维的资源只列资源、没有标签，清单读不到也不提示；三维照旧有标签、默认"三维模型"', async () => {
    const { wrapper, map } = await mountPanel({ perDimension: true, modelsStatus: 'failed' });
    await tool(wrapper, 'expand-all').trigger('click');
    expect(viewTabs(wrapper)).toStrictEqual([]);
    expect(wrapper.find('[role="tablist"]').exists()).toBe(false);
    expect(catalogKeys(wrapper).some(key => key?.startsWith('model'))).toBe(false);
    expect(catalogKeys(wrapper)).toContain('resource:bgdc_dltb');
    expect(wrapper.find('input[placeholder="搜索资源"]').exists()).toBe(true);
    expect(wrapper.find('[data-models-failed]').exists()).toBe(false);

    map.setDimension('3d');
    await nextTick();
    expect(viewTabs(wrapper)).toStrictEqual(['全部', '二维资源 4 项', '三维模型']);
    expect(shownView(wrapper)).toBe('models');
    expect(wrapper.find('[data-models-failed]').exists()).toBe(true);

    map.setDimension('2d');
    await nextTick();
    expect(viewTabs(wrapper)).toStrictEqual([]);
    expect(catalogKeys(wrapper).some(key => key?.startsWith('model'))).toBe(false);
  });

  it('二维、三维各一套时二维里资源目录还没到：资源段整段说明（同"二维资源"）', async () => {
    const { wrapper } = await mountPanel({ perDimension: true, status: 'loading', catalogReady: false });
    expect(wrapper.text()).toContain('正在加载资源…');
    expect(wrapper.find('[data-resources-status]').exists()).toBe(false);
  });

  it('三维模型在目录最后、按市分组；加入后和资源平铺：后加入的整批在最上面、批内按目录的先后，选中最上面的新行（ADR 0167）', async () => {
    const { wrapper, models, owner } = await mountPanel();
    await tool(wrapper, 'expand-all').trigger('click');
    const keys = wrapper.findAll('[data-catalog-node]').map(item => item.attributes('data-catalog-node'));
    expect(keys.slice(-4)).toStrictEqual(['model-root', 'model-city:320500', 'model:station', 'model:white']);
    expect(wrapper.get('[data-catalog-node="model:white"]').text()).toContain('白膜');

    await node(wrapper, 'csxhjctb_lrdl').trigger('click', { ctrlKey: true });
    await wrapper.get('[data-catalog-node="model:white"]').trigger('click', { ctrlKey: true });
    await tool(wrapper, 'add').trigger('click');
    expect(models.added.value).toStrictEqual(['white']);
    // 没有组，一个列表
    expect(wrapper.findAll('[role="listbox"]')).toHaveLength(1);
    expect(rowKeys(wrapper)).toStrictEqual(['resource:csxhjctb_lrdl', 'model:white', 'resource:bgdc_dltb']);
    expect(selectedRow(wrapper)).toBe('csxhjctb_lrdl');

    // 地类图斑置顶以后再加资源：新加的在最上面（用户 2026-11-17）
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'move-top').trigger('click');
    await node(wrapper, 'bgdc_cjdcq').trigger('click');
    expect(rowKeys(wrapper)).toStrictEqual([
      'resource:bgdc_cjdcq',
      'resource:bgdc_dltb',
      'resource:csxhjctb_lrdl',
      'model:white'
    ]);
    // 资源的拥有者里也是这个先后，地图按它画
    expect(owner.state.value.order.slice(0, 3)).toStrictEqual(['bgdc_cjdcq', 'bgdc_dltb', 'csxhjctb_lrdl']);
    expect(selectedRow(wrapper)).toBe('bgdc_cjdcq');
  });

  it('二维里模型行留在原位、变淡，悬停说明"切换到三维后显示"，不写"仅三维"：不能定位、不能漫游，没有透明度；图例、名称（ADR 0194）、勾选、移动、移除照常', async () => {
    const { wrapper, models, current } = await mountPanel();
    current.add(['model:white', 'model:station']);
    await nextTick();
    expect(rowKeys(wrapper)).toStrictEqual(['model:white', 'model:station', 'resource:bgdc_dltb']);
    const station = () => wrapper.get('[data-current-row="model:station"]');
    expect(station().classes().join(' ')).toMatch(/dimmed/);
    expect(row(wrapper, 'bgdc_dltb').classes().join(' ')).not.toMatch(/dimmed/);
    expect(station().get('[data-row-text]').attributes('data-row-hint')).toBe('切换到三维后显示');
    expect(wrapper.text()).not.toContain('仅三维');

    const locate = vi.spyOn(models, 'locate');
    await station().trigger('click');
    await station().trigger('dblclick');
    expect(station().attributes('aria-selected')).toBe('true');
    expect(locate).not.toHaveBeenCalled();
    expect(tool(wrapper, 'opacity').attributes('aria-disabled')).toBe('true');
    expect(tool(wrapper, 'legend').attributes('aria-disabled')).toBe('false');
    expect(tool(wrapper, 'label').attributes('aria-disabled')).toBe('false');
    expect(wrapper.get('[data-roam="station"]').attributes('aria-disabled')).toBe('true');

    await tool(wrapper, 'move-up').trigger('click');
    expect(models.added.value).toStrictEqual(['station', 'white']);
    await station().trigger('keydown', { key: ' ' });
    expect(models.hidden.value).toStrictEqual(new Set(['station']));
    await station().trigger('keydown', { key: 'Delete' });
    expect(models.added.value).toStrictEqual(['white']);
    expect(selectedRow(wrapper)).toBe('model:white');
  });

  it('资源目录读不到时三维模型照常：三维里"模型"能搜索、筛选、加入；"全部"在资源的位置说明失败、能重试；"资源"整段说明（2026-11-15 审查发现）；读不到的期间"全部""二维资源"不写数量', async () => {
    const { wrapper, map, models, onRetry, catalog, catalogStatus } = await mountPanel({
      status: 'failed',
      catalogReady: false
    });
    map.setDimension('3d');
    await nextTick();
    expect(wrapper.text()).not.toContain('资源加载失败');
    expect(viewTabs(wrapper)).toStrictEqual(['全部', '二维资源', '三维模型 2 项']);
    expect(wrapper.find('input[placeholder="搜索模型或城市"]').exists()).toBe(true);
    expect(wrapper.findComponent(ModelKindSelect).exists()).toBe(true);
    await wrapper.get('[data-catalog-node="model:white"]').trigger('click');
    expect(models.added.value).toStrictEqual(['white']);
    expect(wrapper.find('[data-current-row="model:white"]').exists()).toBe(true);

    // "全部"：模型照常列出，资源的失败在模型后面一行，可以重试
    await showView(wrapper, 'all');
    expect(catalogKeys(wrapper)[0]).toBe('model-root');
    expect(wrapper.find('[data-resources-status]').exists()).toBe(true);
    const notice = wrapper.get('[data-resources-status]');
    expect(notice.text()).toContain('资源加载失败');
    await notice.get('button').trigger('click');
    expect(onRetry).toHaveBeenCalledOnce();

    // "资源"：整段是失败和重试，搜索框还在
    await showView(wrapper, 'resources');
    expect(wrapper.get('[data-panel-section="catalog"]').text()).toContain('资源加载失败');
    expect(wrapper.find('input[placeholder="搜索资源"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('资源目录');

    // 目录到了：照常列出资源，没有说明，三项都有数量
    catalogStatus.value = 'ready';
    catalog.value = CATALOG;
    await nextTick();
    expect(catalogKeys(wrapper)).toContain('resource:bgdc_dltb');
    expect(viewTabs(wrapper)).toStrictEqual(['全部 6 项', '二维资源 4 项', '三维模型 2 项']);
    await showView(wrapper, 'all');
    expect(wrapper.find('[data-resources-status]').exists()).toBe(false);
  });

  it('二维里资源目录还没到时，"全部"先说明正在加载，后面照常列出三维模型；"全部""二维资源"不写数量', async () => {
    const { wrapper } = await mountPanel({ status: 'loading', catalogReady: false });
    expect(wrapper.find('[data-resources-status]').exists()).toBe(true);
    expect(wrapper.get('[data-resources-status]').text()).toBe('正在加载资源…');
    expect(viewTabs(wrapper)).toStrictEqual(['全部', '二维资源', '三维模型 2 项']);
    expect(catalogKeys(wrapper)).toStrictEqual(['model-root']);
    const section = wrapper.get('[data-panel-section="catalog"]').element;
    const status = wrapper.get('[data-resources-status]').element;
    const root = wrapper.get('[data-catalog-node="model-root"]').element;
    expect(section.contains(status) && status.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('展开不被整份换掉：资源目录晚于模型清单到时各市仍展开；在一种显示内容里全部展开、全部收起不动别的（2026-11-15 审查发现）', async () => {
    const { wrapper, map, catalog, catalogStatus } = await mountPanel({ status: 'loading', catalogReady: false });
    map.setDimension('3d');
    await nextTick();
    expect(catalogKeys(wrapper)).toStrictEqual(['model-city:320500', 'model:station', 'model:white']);
    catalogStatus.value = 'ready';
    catalog.value = CATALOG;
    await nextTick();
    expect(catalogKeys(wrapper)).toStrictEqual(['model-city:320500', 'model:station', 'model:white']);

    // 资源里地类图斑所在的分类默认展开；在"模型"里全部收起，回到"资源"它还展开着
    await showView(wrapper, 'resources');
    expect(catalogKeys(wrapper)).toContain('resource:bgdc_dltb');
    await showView(wrapper, 'models');
    await tool(wrapper, 'collapse-all').trigger('click');
    expect(catalogKeys(wrapper)).toStrictEqual(['model-city:320500']);
    await showView(wrapper, 'resources');
    expect(catalogKeys(wrapper)).toContain('resource:bgdc_dltb');

    // 在"资源"里全部展开，"模型"里收起的市不跟着展开
    await tool(wrapper, 'expand-all').trigger('click');
    await showView(wrapper, 'models');
    expect(catalogKeys(wrapper)).toStrictEqual(['model-city:320500']);
  });

  it('在"模型"里全部展开，"资源"里原来展开的分类仍然展开（2026-11-15 核对发现）', async () => {
    const { wrapper, map } = await mountPanel();
    map.setDimension('3d');
    await nextTick();
    await showView(wrapper, 'resources');
    expect(catalogKeys(wrapper)).toContain('resource:bgdc_dltb');

    await showView(wrapper, 'models');
    await tool(wrapper, 'expand-all').trigger('click');
    await showView(wrapper, 'resources');
    expect(catalogKeys(wrapper)).toContain('resource:bgdc_dltb');
  });

  it('三维里模型行照常：不变淡，选中模型时定位能用，交给拥有者飞过去（还没加载完的等加载完）', async () => {
    const { wrapper, models, map } = await mountPanel();
    models.add(['station']);
    map.setDimension('3d');
    await nextTick();
    const station = wrapper.get('[data-current-row="model:station"]');
    expect(station.classes().join(' ')).not.toMatch(/dimmed/);
    expect(station.find('[data-row-hint]').exists()).toBe(false);
    const locate = vi.spyOn(models, 'locate');

    await wrapper.get('[data-current-row="model:station"]').trigger('click');
    await wrapper.get('[data-current-row="model:station"]').trigger('dblclick');
    expect(locate).toHaveBeenCalledExactlyOnceWith('station');
  });

  it('上下方向键在资源和模型之间换选中：一个列表，到头时不动', async () => {
    const { wrapper, models } = await mountPanel();
    models.add(['white']);
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await row(wrapper, 'bgdc_dltb').trigger('keydown', { key: 'ArrowUp' });
    expect(selectedRow(wrapper)).toBe('model:white');
    await wrapper.get('[data-current-row="model:white"]').trigger('keydown', { key: 'ArrowUp' });
    expect(selectedRow(wrapper)).toBe('model:white');
    await wrapper.get('[data-current-row="model:white"]').trigger('keydown', { key: 'ArrowDown' });
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
  });

  it('模型清单读不到时目录最后提示，可以重试', async () => {
    const { wrapper, onRetryModels } = await mountPanel({ modelsStatus: 'failed' });
    const failed = wrapper.get('[data-models-failed]');
    expect(failed.text()).toContain('三维模型清单加载失败');
    await failed.get('button').trigger('click');
    expect(onRetryModels).toHaveBeenCalledOnce();
  });

  it('请求状态（ADR 0158）：加载超过 0.4 秒的二维图层行内转圈；明细里点了一行，在图层里选中它', async () => {
    const { wrapper, models, loadingKeys, reveal } = await mountPanel();
    models.add(['white']);
    await nextTick();
    expect(row(wrapper, 'bgdc_dltb').find('[aria-label="加载中"]').exists()).toBe(false);

    loadingKeys.value = new Set(['resource:bgdc_dltb']);
    await nextTick();
    expect(row(wrapper, 'bgdc_dltb').find('[aria-label="加载中"]').exists()).toBe(true);

    reveal.value = { key: 'model:white' };
    await nextTick();
    expect(selectedRow(wrapper)).toBe('model:white');
    await row(wrapper, 'bgdc_dltb').trigger('click');
    reveal.value = { key: 'model:white' };
    await nextTick();
    expect(selectedRow(wrapper)).toBe('model:white');
  });

  it('请求状态（ADR 0162）：三维里模型行按 loadingKeys 转圈，集合里的键和行的键一样带 model: 前缀', async () => {
    const { wrapper, models, map, loadingKeys } = await mountPanel();
    models.add(['white']);
    map.setDimension('3d');
    await nextTick();
    const spinning = () => wrapper.get('[data-current-row="model:white"]').find('[aria-label="加载中"]').exists();
    // 模型还在读索引，请求状态还没说加载中（不到 0.4 秒）：不转圈
    expect(spinning()).toBe(false);

    loadingKeys.value = new Set(['model:white']);
    await nextTick();
    expect(spinning()).toBe(true);
    loadingKeys.value = new Set(['white']);
    await nextTick();
    expect(spinning()).toBe(false);
  });

  it('行尾的年份（ADR 0195）：多年份的是不带箭头的多选小下拉，新的在前，只改这一个资源；选了两年时写"已选2年"、悬停列出各年，下面每年一个子行', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    const select = row(wrapper, 'csxhjctb_hydl').getComponent(ElSelect);
    const subRows = () => wrapper.findAll('[data-sub-row]').map(item => item.attributes('data-sub-row'));

    expect(select.classes()).toEqual(expect.arrayContaining(['select-no-arrow', 'select-compact']));
    expect(select.props('multiple')).toBe(true);
    expect(select.props('modelValue')).toStrictEqual([2024]);
    expect(select.findAllComponents(ElOption).map(option => option.props('value'))).toStrictEqual([2024, 2023]);
    expect(subRows()).toStrictEqual([]);

    select.vm.$emit('update:modelValue', [2024, 2023]);
    await nextTick();
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.years).toStrictEqual([
      { year: 2024, checked: true },
      { year: 2023, checked: true }
    ]);
    expect(owner.state.value.displays.get('bgdc_dltb')?.years).toStrictEqual([{ year: 2024, checked: true }]);
    expect(row(wrapper, 'csxhjctb_hydl').get('[data-row-years]').text()).toBe('已选2年');
    const tips = wrapper.findAllComponents(ElTooltip).map(item => item.props('content'));
    expect(tips).toContain('2024、2023');
    expect(subRows()).toStrictEqual(['resource:csxhjctb_hydl@2024', 'resource:csxhjctb_hydl@2023']);

    // 子行的复选框只管这一年；最后一年在下拉里去不掉
    wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2024"]').getComponent(ElCheckbox).vm.$emit('update:modelValue', false);
    await nextTick();
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.years[0]).toStrictEqual({ year: 2024, checked: false });
    await wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2023"]').get('button[aria-label="移除：水域线层 2023"]').trigger('click');
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.years).toStrictEqual([{ year: 2024, checked: false }]);
    expect(subRows()).toStrictEqual([]);
    select.vm.$emit('update:modelValue', []);
    await nextTick();
    expect(owner.state.value.displays.get('csxhjctb_hydl')?.years).toHaveLength(1);
  });

  it('年份的下拉（用户 2026-12-15）：选项是复选框，顶上的全选选上全部，全选了再点只留最上面的一年', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    const select = row(wrapper, 'csxhjctb_hydl').getComponent(ElSelect);
    const years = () => owner.state.value.displays.get('csxhjctb_hydl')?.years.map(({ year }) => year);
    const all = () => required(select.findAllComponents(ElCheckbox).find(item => item.attributes('data-years-all') !== undefined), '全选');

    expect(select.props('popperClass')).toBe('select-dropdown-checkbox');
    expect(select.findAllComponents(ElOption).map(option => option.findComponent(ElCheckbox).props('modelValue'))).toStrictEqual([true, false]);
    expect(all().props('indeterminate')).toBe(true);
    // 只剩的一年灰着，悬停说明至少保留一个年份（用户 2026-12-17）
    // 提示包住整个选项：选项里的复选框不接鼠标
    const tips = () => select.findAllComponents(ElTooltip).filter(tip => tip.props('content') === '至少保留一个年份');
    const lastYear = () =>
      select.findAllComponents(ElOption).map((option, index) => [option.props('disabled'), tips()[index]?.props('disabled')]);
    expect(lastYear()).toStrictEqual([
      [true, false],
      [false, true]
    ]);

    all().vm.$emit('update:modelValue', true);
    await nextTick();
    expect(years()).toStrictEqual([2024, 2023]);
    expect(all().props('modelValue')).toBe(true);
    expect(lastYear()).toStrictEqual([
      [false, true],
      [false, true]
    ]);

    owner.moveYear('csxhjctb_hydl', 2023, 0);
    await nextTick();
    all().vm.$emit('update:modelValue', false);
    await nextTick();
    expect(years()).toStrictEqual([2023]);
  });

  it('选中年份子行时上移下移、置顶置底只在这个资源的年份之间挪，别的图层不动（用户 2026-12-15）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl', 'bgdc_cjdcq']);
    owner.addYear('csxhjctb_hydl', 2023);
    await nextTick();
    const order = () => [...owner.state.value.order].filter(code => owner.state.value.displays.get(code)?.added);
    const before = order();
    const years = () => owner.state.value.displays.get('csxhjctb_hydl')?.years.map(({ year }) => year);

    await wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2023"]').trigger('click');
    await tool(wrapper, 'move-up').trigger('click');
    expect(years()).toStrictEqual([2023, 2024]);
    expect(tool(wrapper, 'move-up').attributes('aria-disabled')).toBe('true');
    expect(tool(wrapper, 'move-top').attributes('aria-disabled')).toBe('true');
    await tool(wrapper, 'move-bottom').trigger('click');
    expect(years()).toStrictEqual([2024, 2023]);
    expect(tool(wrapper, 'move-down').attributes('aria-disabled')).toBe('true');
    expect(order()).toStrictEqual(before);
    expect(wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2023"]').attributes('aria-selected')).toBe('true');

    // 子行的手柄：方向键同样只在年份之间挪
    await wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2023"]').get('[data-sub-handle]').trigger('keydown', { key: 'ArrowUp' });
    expect(years()).toStrictEqual([2023, 2024]);
    expect(order()).toStrictEqual(before);
  });

  it('点年份子行选中这一年：图例浮层是这一年的', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    owner.addYear('csxhjctb_hydl', 2023);
    await nextTick();

    await wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2023"]').get('[data-row-symbol]').trigger('click');
    await nextTick();

    expect(wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2023"]').attributes('aria-selected')).toBe('true');
    expect(document.body.querySelector('[data-layer-popover]')?.textContent).toContain('2023');
  });

  it('图层列表顶部的批量操作（用户 2026-12-11，取代"筛选年份"；ADR 0195 去掉批量年份）：全部显示或隐藏、清空', async () => {
    const { wrapper, owner } = await mountPanel();
    expect(wrapper.find('[aria-label="筛选年份"]').exists()).toBe(false);
    owner.add(['bgdc_cjdcq', 'csxhjctb_hydl']);
    await nextTick();
    const bar = wrapper.get('[data-layer-batch]');
    // 左边只有一个图标按钮：全部显示着时是全部隐藏，否则是全部显示（用户 2026-12-13）
    const toggle = () => bar.get('button[aria-label^="全部"]');
    expect(toggle().attributes('aria-label')).toBe('全部隐藏');

    owner.setVisible('bgdc_cjdcq', false);
    await nextTick();
    expect(toggle().attributes('aria-label')).toBe('全部显示');
    await toggle().trigger('click');
    expect(['bgdc_dltb', 'bgdc_cjdcq', 'csxhjctb_hydl'].map(code => owner.state.value.displays.get(code)?.checked)).toStrictEqual([true, true, true]);
    await toggle().trigger('click');
    expect(['bgdc_dltb', 'bgdc_cjdcq', 'csxhjctb_hydl'].map(code => owner.state.value.displays.get(code)?.checked)).toStrictEqual([false, false, false]);

    expect(bar.findComponent(ElSelect).exists()).toBe(false);

    await bar.get('button[aria-label="清空图层"]').trigger('click');
    expect(wrapper.text()).toContain('当前地图还没有图层');
    expect(['bgdc_dltb', 'bgdc_cjdcq', 'csxhjctb_hydl'].map(code => owner.state.value.displays.get(code)?.added)).toStrictEqual([false, false, false]);
  });

  it('批量栏的叠加、卷帘（ADR 0195）：卷帘时年份子行有一侧，点一下换到下一侧；三维开着地形时卷帘灰着、按叠加', async () => {
    const compareBlocked = shallowRef(false);
    const { wrapper, owner, compare } = await mountPanel({ compareBlocked });
    owner.add(['csxhjctb_hydl']);
    owner.addYear('csxhjctb_hydl', 2023);
    await nextTick();
    const mode = (name: string) => wrapper.get(`[data-compare-mode="${name}"]`);
    const sides = () => wrapper.findAll('[data-row-side]').map(item => item.attributes('data-row-side'));
    expect(mode('overlay').attributes('aria-checked')).toBe('true');
    expect(sides()).toStrictEqual([]);

    await mode('swipe').trigger('click');
    expect(compare.mode.value).toBe('swipe');
    expect(mode('swipe').attributes('aria-checked')).toBe('true');
    expect(sides()).toStrictEqual(['right', 'left']);
    await wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2023"]').get('[data-row-side]').trigger('click');
    expect(sides()).toStrictEqual(['right', 'right']);

    compareBlocked.value = true;
    await nextTick();
    expect(mode('swipe').attributes('aria-disabled')).toBe('true');
    expect(mode('swipe').attributes('disabled')).toBeUndefined();
    expect(mode('overlay').attributes('aria-checked')).toBe('true');
    expect(sides()).toStrictEqual([]);
    // 禁用态仍由 ElTooltip 包裹并说明原因，点击不触发切换
    const swipeTip = wrapper
      .findAllComponents(ElTooltip)
      .find(tip => tip.props('content') === '三维开启地形时不能卷帘');
    expect(swipeTip).toBeDefined();
    compare.setMode('overlay');
    await mode('swipe').trigger('click');
    expect(compare.mode.value).toBe('overlay');
  });

  it('键盘的 Delete 移除以后焦点到新选中的行；选中的行被筛掉时没有选中，Tab 落到看得见的第一行（2026-11-14 审查发现）', async () => {
    const { wrapper, owner, models, map } = await mountPanel();
    owner.add(['bgdc_cjdcq']);
    models.add(['white']);
    await nextTick();
    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    wrapper.get<HTMLElement>('[data-current-row="resource:bgdc_cjdcq"]').element.focus();
    await row(wrapper, 'bgdc_cjdcq').trigger('keydown', { key: 'Delete' });
    await nextTick();
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
    expect(document.activeElement).toBe(row(wrapper, 'bgdc_dltb').element);

    // 选中的模型被筛掉：没有选中，二维资源的第一行能用 Tab 进入
    map.setDimension('3d');
    await nextTick();
    await wrapper.get('[data-current-row="model:white"]').trigger('click');
    await showLayers(wrapper, 'resources');
    expect(wrapper.find('[data-current-row="model:white"]').exists()).toBe(false);
    expect(selectedRow(wrapper)).toBeNull();
    expect(row(wrapper, 'bgdc_dltb').attributes('tabindex')).toBe('0');
  });

  it('右侧图例开始设置图例浮层正在设置的同一个资源时，图例浮层回到看图例、不关闭，后打开设置的一方为准（2026-11-14 审查发现，用户 2026-11-24 改成不关闭）', async () => {
    const { wrapper, owner, legendYield, legendCodes } = await mountPanel();
    owner.add(['bgdc_cjdcq']);
    await nextTick();
    await row(wrapper, 'bgdc_dltb').get('[data-row-symbol]').trigger('click');
    await editClass('[data-landuse]');
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);

    // 右侧设置的是别的资源：不让
    legendYield.value = 'bgdc_cjdcq';
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    legendYield.value = 'bgdc_dltb';
    await nextTick();
    expect(popover()?.getAttribute('aria-label')).toBe('地类图斑的图例');
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);
    expect(legendCodes.at(-1)).toBeNull();

    // 单一符号让出以后没有内容，只剩标题栏
    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    legendYield.value = 'bgdc_cjdcq';
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_EMPTY);
    expect(legendCodes.at(-1)).toBeNull();
  });

  it('三维里图层标题下面有"全部、二维资源、三维模型"的标签，带数量，默认"全部"；二维里没有，切换维度回到"全部"（ADR 0161）', async () => {
    const { wrapper, models, map } = await mountPanel();
    models.add(['white']);
    await nextTick();
    expect(layerTabs(wrapper)).toStrictEqual([]);

    map.setDimension('3d');
    await nextTick();
    expect(layerTabs(wrapper)).toStrictEqual(['全部 2 项', '二维资源 1 项', '三维模型 1 项']);
    expect(wrapper.get('[data-current-view][aria-selected="true"]').attributes('data-current-view')).toBe('all');
    expect(wrapper.get('[data-panel-section="current"] [role="tablist"]').attributes('aria-label')).toBe('图层显示的内容');

    await showLayers(wrapper, 'models');
    expect(rowKeys(wrapper)).toStrictEqual(['model:white']);
    await showLayers(wrapper, 'resources');
    expect(rowKeys(wrapper)).toStrictEqual(['resource:bgdc_dltb']);

    // 筛掉了全部的行：说明这一类没有
    models.remove(['white']);
    await showLayers(wrapper, 'models');
    expect(wrapper.get('[data-panel-section="current"]').text()).toContain('图层里没有三维模型');

    map.setDimension('2d');
    await nextTick();
    expect(layerTabs(wrapper)).toStrictEqual([]);
    map.setDimension('3d');
    await nextTick();
    expect(wrapper.get('[data-current-view][aria-selected="true"]').attributes('data-current-view')).toBe('all');
  });

  it('筛选时也能排序：按看得见的行算，上移放到越过的那一行正上方，被筛掉的行原地不动（ADR 0161）', async () => {
    const { wrapper, owner, current, map } = await mountPanel();
    owner.add(['bgdc_cjdcq', 'csxhjctb_hydl']);
    current.add(['model:white']);
    map.setDimension('3d');
    await nextTick();
    // 地类图斑挪到最上面：[地类图斑, 白膜, 村级调查区, 水域线层]
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'move-top').trigger('click');
    expect(rowKeys(wrapper)).toStrictEqual([
      'resource:bgdc_dltb',
      'model:white',
      'resource:bgdc_cjdcq',
      'resource:csxhjctb_hydl'
    ]);

    // 只看二维资源：水域线层上移一行，放到村级调查区的正上方，模型不动（按全部的行算会越过模型）
    await showLayers(wrapper, 'resources');
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    expect(tool(wrapper, 'move-down').attributes('aria-disabled')).toBe('true');
    await tool(wrapper, 'move-up').trigger('click');
    expect(rowKeys(wrapper)).toStrictEqual(['resource:bgdc_dltb', 'resource:csxhjctb_hydl', 'resource:bgdc_cjdcq']);
    await showLayers(wrapper, 'all');
    expect(rowKeys(wrapper)).toStrictEqual([
      'resource:bgdc_dltb',
      'model:white',
      'resource:csxhjctb_hydl',
      'resource:bgdc_cjdcq'
    ]);

    // Alt 加下移同样按看得见的行：地类图斑下移一行，放到水域线层的正下方，越过了模型
    await showLayers(wrapper, 'resources');
    await row(wrapper, 'bgdc_dltb').trigger('keydown', { key: 'ArrowDown', altKey: true });
    await showLayers(wrapper, 'all');
    expect(rowKeys(wrapper)).toStrictEqual([
      'model:white',
      'resource:csxhjctb_hydl',
      'resource:bgdc_dltb',
      'resource:bgdc_cjdcq'
    ]);
    // 资源的拥有者里也是这个先后
    expect(owner.state.value.order.slice(0, 3)).toStrictEqual(['csxhjctb_hydl', 'bgdc_dltb', 'bgdc_cjdcq']);
  });

  it('筛选着加入会被筛掉的行、在目录里定位筛掉的行：回到"全部"再选中（ADR 0161）', async () => {
    const { wrapper, models, map } = await mountPanel();
    map.setDimension('3d');
    await nextTick();
    await showLayers(wrapper, 'models');
    await showView(wrapper, 'resources');
    await tool(wrapper, 'expand-all').trigger('click');
    await node(wrapper, 'bgdc_cjdcq').trigger('click');
    expect(wrapper.get('[data-current-view][aria-selected="true"]').attributes('data-current-view')).toBe('all');
    expect(selectedRow(wrapper)).toBe('bgdc_cjdcq');

    models.add(['white']);
    await showLayers(wrapper, 'models');
    await node(wrapper, 'bgdc_dltb').trigger('keydown', { key: 'Enter' });
    expect(wrapper.get('[data-current-view][aria-selected="true"]').attributes('data-current-view')).toBe('all');
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
  });

  it('行内提示按部署的开关（.env）显示：关掉的一类在行内不显示；瓦片失败和数据加载用同一份（用户 2026-11-17，ADR 0167）', async () => {
    const all = await arrangeHints();
    expect(hintsShown(all)).toStrictEqual([true, true, true, true]);
    expect(await retryInMenu(all)).toBe(true);
    // 关掉加载失败、盖住模型：资源的失败图标、模型的失败和重试（行内和右键菜单）、盖住模型都不显示
    const off = new Set(LAYER_HINTS.filter(hint => hint !== 'failed' && hint !== 'covering'));
    const wrapper = await arrangeHints(off);
    expect(hintsShown(wrapper)).toStrictEqual([false, false, false, false]);
    expect(await retryInMenu(wrapper)).toBe(false);
  });

  it('三维里画在模型上面、接近不透明的面，名称后面一个"盖住模型"的图标，说明调低透明度（S4，ADR 0161）', async () => {
    const { wrapper, owner, models, map } = await mountPanel();
    owner.add(['bgdc_cjdcq', 'csxhjctb_hydl']);
    models.add(['white']);
    await nextTick();
    // [白膜, 村级调查区, 水域线层, 地类图斑]：都在模型下面
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'move-top').trigger('click');
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    await tool(wrapper, 'move-top').trigger('click');
    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    await tool(wrapper, 'move-top').trigger('click');
    expect(rowKeys(wrapper)).toStrictEqual([
      'resource:bgdc_cjdcq',
      'resource:csxhjctb_hydl',
      'resource:bgdc_dltb',
      'model:white'
    ]);
    // 二维里不提示
    expect(coverOf(wrapper, 'bgdc_dltb')).toBe(false);

    map.setDimension('3d');
    await nextTick();
    // 地类图斑不透明：提示；线不算；村级调查区还没到最小显示级别（8 级）
    expect(coverOf(wrapper, 'bgdc_dltb')).toBe(true);
    // 只有图标（用户 2026-11-16），说明是它的读屏名称和提示
    const cover = row(wrapper, 'bgdc_dltb').get('[data-row-cover]');
    expect(cover.text()).toBe('');
    expect(cover.attributes('role')).toBe('img');
    expect(cover.attributes('aria-label')).toBe('盖住模型：调低透明度可以透出模型');
    expect(coverOf(wrapper, 'csxhjctb_hydl')).toBe(false);
    expect(coverOf(wrapper, 'bgdc_cjdcq')).toBe(false);

    // 有效不透明度低于 0.8、隐藏、模型都隐藏着、挪到模型下面时不提示
    owner.setOpacity('bgdc_dltb', 0.7);
    await nextTick();
    expect(coverOf(wrapper, 'bgdc_dltb')).toBe(false);
    owner.setOpacity('bgdc_dltb', 0.8);
    await nextTick();
    expect(coverOf(wrapper, 'bgdc_dltb')).toBe(true);
    models.setVisible('white', false);
    await nextTick();
    expect(coverOf(wrapper, 'bgdc_dltb')).toBe(false);
    models.setVisible('white', true);
    owner.setVisible('bgdc_dltb', false);
    await nextTick();
    expect(coverOf(wrapper, 'bgdc_dltb')).toBe(false);
    owner.setVisible('bgdc_dltb', true);
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'move-bottom').trigger('click');
    expect(coverOf(wrapper, 'bgdc_dltb')).toBe(false);
  });

  it('"盖住模型"的图标：键盘能聚焦，聚焦时显示说明（用户 2026-11-16）', async () => {
    const { wrapper, models, map } = await mountPanel();
    models.add(['white']);
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'move-top').trigger('click');
    map.setDimension('3d');
    await nextTick();
    expect(document.body.textContent).not.toContain('调低透明度可以透出模型');

    const cover = row(wrapper, 'bgdc_dltb').get('[data-row-cover]');
    expect(cover.attributes('tabindex')).toBe('0');
    await cover.trigger('focus');

    await vi.waitFor(() => expect(document.body.textContent).toContain('盖住模型：调低透明度可以透出模型'));
  });

  // 行里能聚焦的图标只在 Tab 进来时得到焦点：鼠标点了以后这一行被选中、焦点在行上，行的键盘操作照常（按 Delete 移除）
  describe('鼠标点行里能聚焦的图标，焦点落在这一行', () => {
    it('"盖住模型"的图标', async () => {
      const { wrapper, models, map } = await mountPanel();
      models.add(['white']);
      await nextTick();
      await row(wrapper, 'bgdc_dltb').trigger('click');
      await tool(wrapper, 'move-top').trigger('click');
      map.setDimension('3d');
      await nextTick();
      await wrapper.get('[data-current-row="model:white"]').trigger('click');

      expect(await pressRowIcon(wrapper, 'resource:bgdc_dltb', '[data-row-cover]')).toStrictEqual({
        selected: 'resource:bgdc_dltb',
        focused: true,
        removed: true
      });
    });

    it('状态图标（没到最小显示级别的放大镜）', async () => {
      const { wrapper, owner } = await mountPanel();
      // 村级调查区 8 级起，面板在 7 级
      owner.add(['bgdc_cjdcq']);
      await nextTick();
      await row(wrapper, 'bgdc_dltb').trigger('click');

      expect(await pressRowIcon(wrapper, 'resource:bgdc_cjdcq', '[data-status="minzoom"]')).toStrictEqual({
        selected: 'resource:bgdc_cjdcq',
        focused: true,
        removed: true
      });
    });

    it('模型加载失败的图标', async () => {
      const { wrapper, models, map, sceneStatus } = await mountPanel();
      models.add(['white']);
      map.setDimension('3d');
      sceneStatus.value = new Map([['white/plain', { state: 'failed', error: new Error('404') }]]);
      await nextTick();
      await row(wrapper, 'bgdc_dltb').trigger('click');

      expect(await pressRowIcon(wrapper, 'model:white', 'span[aria-label="加载失败"]')).toStrictEqual({
        selected: 'model:white',
        focused: true,
        removed: true
      });
    });
  });

  it('目录里右键分类：菜单作用于它下面的项，没有定位；分类不能选中（用户 2026-11-15）', async () => {
    const { wrapper, owner } = await mountPanel();
    await tool(wrapper, 'expand-all').trigger('click');
    // 土地资源这个分类的行
    const land = () =>
      required(
        wrapper.findAll('[data-catalog-node]').find(item => item.text().startsWith('土地资源')),
        '土地资源'
      );
    await land().trigger('contextmenu');
    const items = [...document.querySelectorAll<HTMLButtonElement>('[data-menu-item]')];
    expect(items.map(item => item.getAttribute('data-menu-item'))).toStrictEqual(['add', 'remove']);
    expect(items[0]?.textContent).toContain('添加 2 项');

    items[0]?.click();
    await nextTick();
    expect(currentOrder(wrapper)).toEqual(expect.arrayContaining(['bgdc_cjdcq', 'csxhjctb_hydl', 'bgdc_dltb']));
    expect(land().attributes('aria-selected')).toBeUndefined();
    expect(owner.state.value.displays.get('bgdc_cjdcq')?.added).toBe(true);
  });

  it('二维里图层只剩三维模型时，列表上面一行说明；有二维资源、三维里没有这一行（2026-11-15 审查发现，2026-11-16 改成平铺）', async () => {
    const { wrapper, owner, models, map } = await mountPanel();
    models.add(['white']);
    await nextTick();
    expect(wrapper.find('[data-list-note]').exists()).toBe(false);
    owner.remove(['bgdc_dltb']);
    await nextTick();
    expect(wrapper.get('[data-list-note]').text()).toBe('三维模型切换到三维模式后显示');

    map.setDimension('3d');
    await nextTick();
    expect(wrapper.find('[data-list-note]').exists()).toBe(false);
  });

  it('右键菜单里不能用的定位写出原因：二维里的模型"切换到三维后可用"，到了可见级别的二维图层"已在可见级别"（2026-11-15 审查发现）', async () => {
    const { wrapper, models } = await mountPanel();
    models.add(['white']);
    await nextTick();
    await wrapper.get('[data-current-row="model:white"]').trigger('contextmenu');
    expect(required(locateItem(), '定位').disabled).toBe(true);
    expect(locateItem()?.textContent).toContain('切换到三维后可用');
    expect(locateItem()?.textContent).not.toContain('双击');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('contextmenu');
    expect(locateItem()?.textContent).toContain('已在可见级别');
  });

  it('键盘打开的右键菜单关闭、执行以后焦点回到行上；移除了这一行时到新选中的行（2026-11-15 审查发现）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['bgdc_cjdcq']);
    await nextTick();
    const element = (code: string) => row(wrapper, code).element;
    const openMenu = async (code: string) => {
      await row(wrapper, code).trigger('click');
      wrapper.get<HTMLElement>(`[data-current-row="resource:${code}"]`).element.focus();
      await row(wrapper, code).trigger('keydown', { key: 'F10', shiftKey: true });
      await nextTick();
      await nextTick();
    };

    await openMenu('bgdc_cjdcq');
    expect(menuHasFocus()).toBe(true);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(element('bgdc_cjdcq'));

    await openMenu('bgdc_cjdcq');
    const remove = required(document.querySelector<HTMLButtonElement>('[data-menu-item="remove"]'), '移除');
    remove.focus();
    remove.click();
    await nextTick();
    await nextTick();
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
    expect(document.activeElement).toBe(element('bgdc_dltb'));
  });

  it('没有选中时用键盘在一行上开菜单再关，焦点回到这一行；目录里同样回到打开菜单的那一项（2026-11-15 核对发现）', async () => {
    const { wrapper } = await mountPanel();
    const first = wrapper.get<HTMLElement>('[data-current-row="resource:bgdc_dltb"]');
    expect(selectedRow(wrapper)).toBeNull();
    first.element.focus();
    await first.trigger('keydown', { key: 'F10', shiftKey: true });
    await nextTick();
    await nextTick();
    expect(menuHasFocus()).toBe(true);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(first.element);

    await tool(wrapper, 'expand-all').trigger('click');
    const leaf = wrapper.get<HTMLElement>('[data-catalog-node="resource:bgdc_cjdcq"]');
    leaf.element.focus();
    await leaf.trigger('keydown', { key: 'F10', shiftKey: true });
    await nextTick();
    await nextTick();
    expect(menuHasFocus()).toBe(true);
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(leaf.element);
  });

  it('页面里的浮层卸载时焦点在里面（点了浮层的关闭），还给选中的行（2026-11-15 核对发现）', async () => {
    const { wrapper } = await mountPanel();
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    const close = required(popover()?.querySelector<HTMLButtonElement>('button[aria-label="关闭"]'), '浮层的关闭');
    close.focus();
    close.click();
    await nextTick();
    await nextTick();
    expect(popover()).toBeNull();
    expect(document.activeElement).toBe(row(wrapper, 'bgdc_dltb').element);
  });

  it('右键菜单里不能用的漫游写出原因：二维里、隐藏着、还没加载完（2026-11-15 核对发现）', async () => {
    const { wrapper, models, map } = await mountPanel();
    models.add(['station']);
    await nextTick();
    const openMenu = async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await nextTick();
      await wrapper.get('[data-current-row="model:station"]').trigger('contextmenu');
    };

    await openMenu();
    expect([roamItem().disabled, roamItem().textContent]).toStrictEqual([true, '漫游切换到三维后可用']);

    map.setDimension('3d');
    await nextTick();
    await openMenu();
    expect(roamItem().textContent).toBe('漫游加载完成后可用');

    models.setVisible('station', false);
    await nextTick();
    await openMenu();
    expect(roamItem().textContent).toBe('漫游显示后可用');
  });

  it('浮层的箭头对着选中的行；选中的行被筛掉时没有选中，浮层关闭', async () => {
    const { wrapper, models, map } = await mountPanel();
    models.add(['white']);
    map.setDimension('3d');
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    const anchor = () => wrapper.getComponent(LayerPopover).props('anchor')();
    expect(anchor()).toBe(row(wrapper, 'bgdc_dltb').element);

    await showLayers(wrapper, 'models');
    expect(selectedRow(wrapper)).toBeNull();
    expect(popover()).toBeNull();
  });

  it('按类别配色的图例先看子图例：点一类进样式设置、类别选好这一类，标题上的样式设置按下；再点样式设置回到子图例（用户 2026-11-24）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);

    // 水渠是第二类：不是没选时的第一类
    await editClass('[data-value="水渠"]');
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    expect(pickedClass(wrapper)).toBe('水渠');

    settingsButton().click();
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);

    // 直接按样式设置进去，类别还是这个资源上次选的
    settingsButton().click();
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    expect(pickedClass(wrapper)).toBe('水渠');
  });

  it('图例浮层的样式设置没有标题和"返回图例"那一行：第一行就是显示方式，回到图例用标题栏的样式设置（用户 2026-11-25）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl', 'bgdc_cjdcq']);
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    settingsButton().click();
    await nextTick();

    const settings = required(popoverBody().querySelector('[data-legend-settings]'), '样式设置');
    expect(settings.querySelector('[data-settings-heading]')).toBeNull();
    expect([...settings.querySelectorAll('button')].some(button => button.textContent?.includes('返回图例'))).toBe(false);
    expect(settings.firstElementChild?.textContent).toContain('显示方式');
    expect(settings.getAttribute('aria-label')).toBe('水域线层的样式设置');

    // 单一符号：第一行是编辑器
    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    const symbol = required(popoverBody().querySelector('[data-legend-settings]'), '单一符号的样式设置');
    expect(symbol.querySelector('[data-settings-heading]')).toBeNull();
    expect(symbol.firstElementChild?.hasAttribute('data-symbol-editor')).toBe(true);
  });

  it('有叠加项的统一符号：图例浮层先看图例，列出叠加项；点叠加项进样式设置，焦点给这一项的浅灰框', async () => {
    OVERLAYS.registered = { bgdc_cjdcq: [VACANT] };
    const { wrapper, owner } = await mountPanel();
    owner.add(['bgdc_cjdcq']);
    await nextTick();
    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    await tool(wrapper, 'legend').trigger('click');

    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);
    const overlay = required(layerPopover().querySelector<HTMLButtonElement>('[data-overlay="vacant"] button'), '空置');
    expect(overlay.title).toBe('空置');
    overlay.focus();
    await editClass('[data-overlay="vacant"]');
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    expect(document.activeElement).toBe(layerPopover().querySelector('[data-overlay-settings="vacant"]'));

    // 回到图例再按标题栏的样式设置：不再聚焦叠加项
    settingsButton().click();
    await nextTick();
    settingsButton().click();
    await nextTick();
    expect(layerPopover().querySelector('[data-settings-focus]')).toBeNull();
  });

  it('图例浮层里点一类进设置时焦点到样式设置这一整块；按标题栏的样式设置回到图例后按 Esc，焦点回到图层行（2026-11-24 审查）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    await tool(wrapper, 'legend').trigger('click');

    const water = required(layerPopover().querySelector<HTMLButtonElement>('[data-value="水渠"] button'), '水渠');
    water.focus();
    await editClass('[data-value="水渠"]');
    await nextTick();
    expect(document.activeElement).toBe(layerPopover().querySelector('[data-legend-settings]'));

    // 点标题栏的样式设置回到图例：真实浏览器里按下时焦点到它上面，jsdom 的 click 不移焦点，这里手动给
    settingsButton().focus();
    settingsButton().click();
    await nextTick();
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);
    expect(document.activeElement).toBe(settingsButton());

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    await nextTick();
    expect(popover()).toBeNull();
    expect(document.activeElement).toBe(row(wrapper, 'csxhjctb_hydl').element);
  });

  it('图例浮层里焦点不在浮层时进出设置不移动焦点', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    const outside = document.body.appendChild(document.createElement('input'));
    outside.focus();

    await editClass('[data-value="水渠"]');
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('图例浮层的子图例按分类过滤时照样列出全部类别，过滤掉的淡显（ADR 0175）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    owner.setFilter('csxhjctb_hydl', { [CLASS_FIELD]: ['河流'] });
    owner.setFilter('bgdc_dltb', { [CLASS_FIELD]: ['0101'] });
    await nextTick();

    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);
    expect(excludedOf('[data-value="河流"]')).toBeNull();
    expect(excludedOf('[data-value="水渠"]')).toBe('true');

    await row(wrapper, 'bgdc_dltb').trigger('click');
    expect(excludedOf('[data-landuse="0101"]')).toBeNull();
    expect(excludedOf('[data-landuse="0103"]')).toBe('true');
  });

  it('图例浮层的标题栏是符号、名称、年份、样式设置、关闭：三种图例都有样式设置，没有显示方式的快捷切换（用户 2026-11-24）', async () => {
    const { wrapper, owner, symbols } = await mountPanel();
    owner.add(['bgdc_cjdcq', 'csxhjctb_hydl']);
    await nextTick();
    symbols.setMode('csxhjctb_hydl', 'uniform');
    // 按类别配色、单一符号、统一配色
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    expect(legendHeader()).toStrictEqual(['svg', '地类图斑', '2024', '样式设置', '关闭']);
    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    expect(legendHeader()).toStrictEqual(['svg', '村级调查区', '2024', '样式设置', '关闭']);
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    expect(legendHeader()).toStrictEqual(['svg', '水域线层', '2024', '样式设置', '关闭']);
  });

  it('单一符号、统一配色的图例一打开就是样式设置、按钮按下（工具栏、右键菜单、行首的符号都是）；松开以后没有内容，只剩标题栏（用户 2026-11-24）', async () => {
    const { wrapper, owner, symbols } = await mountPanel();
    owner.add(['bgdc_cjdcq', 'csxhjctb_hydl']);
    await nextTick();
    symbols.setMode('csxhjctb_hydl', 'uniform');

    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    settingsButton().click();
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_EMPTY);
    settingsButton().click();
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    await tool(wrapper, 'legend').trigger('click');
    expect(popover()).toBeNull();

    await row(wrapper, 'csxhjctb_hydl').trigger('contextmenu');
    menuItem('legend').click();
    await nextTick();
    expect(popover()?.getAttribute('aria-label')).toBe('水域线层的图例');
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    settingsButton().click();
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_EMPTY);

    // 行首的符号：点一下关上，再点打开又是样式设置
    await row(wrapper, 'csxhjctb_hydl').get('[data-row-symbol]').trigger('click');
    expect(popover()).toBeNull();
    await row(wrapper, 'csxhjctb_hydl').get('[data-row-symbol]').trigger('click');
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
  });

  it('图例浮层开着时换选中的行：浮层跟着换，按新资源的图例种类重新决定看子图例还是样式设置（用户 2026-11-24）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['bgdc_cjdcq', 'csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);

    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('村级调查区的图例');
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);

    // 单一符号松开了样式设置，换到按类别配色的照样先看子图例
    settingsButton().click();
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').trigger('click');
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);

    // 在一类的样式设置里换到地类图斑：样式设置不带过去
    await editClass('[data-value="水渠"]');
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    await row(wrapper, 'bgdc_dltb').trigger('click');
    expect(popover()?.getAttribute('aria-label')).toBe('地类图斑的图例');
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);
  });

  it('图例浮层只在样式设置里告诉页面是哪个资源：看子图例、松开样式设置、关闭时是 null（2026-11-24 审查）', async () => {
    const { wrapper, owner, legendCodes } = await mountPanel();
    owner.add(['bgdc_cjdcq', 'csxhjctb_hydl']);
    await nextTick();
    await row(wrapper, 'csxhjctb_hydl').get('[data-row-symbol]').trigger('click');
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);
    expect(legendCodes).toStrictEqual([null]);

    await editClass('[data-value="水渠"]');
    expect(legendCodes.at(-1)).toBe('csxhjctb_hydl');
    settingsButton().click();
    await nextTick();
    expect(legendCodes.at(-1)).toBeNull();

    // 单一符号一打开就在样式设置里
    await row(wrapper, 'bgdc_cjdcq').trigger('click');
    expect(legendCodes.at(-1)).toBe('bgdc_cjdcq');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(popover()).toBeNull();
    expect(legendCodes).toStrictEqual([null, 'csxhjctb_hydl', null, 'bgdc_cjdcq', null]);
  });

  it('选中的行上移、下移以后浮层重新放：箭头对着的元素读图层的顺序，元素不变也重新量（2026-11-14 审查发现）', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.add(['bgdc_cjdcq']);
    await nextTick();
    await row(wrapper, 'bgdc_dltb').trigger('click');
    await tool(wrapper, 'legend').trigger('click');
    // 浮层按 anchor() 读到的响应式状态重新放，这里看同样的依赖
    const anchor = wrapper.getComponent(LayerPopover).props('anchor');
    const scope = effectScope();
    let reads = 0;
    scope.run(() => watchEffect(() => {
      anchor();
      reads++;
    }));
    reads = 0;

    await tool(wrapper, 'move-up').trigger('click');
    expect(currentOrder(wrapper)).toStrictEqual(['bgdc_dltb', 'bgdc_cjdcq']);
    expect(reads).toBeGreaterThan(0);
    expect(anchor()).toBe(row(wrapper, 'bgdc_dltb').element);
    scope.stop();
  });

  it('多年份资源在明细中点年份条目时选中并定位对应年份子行；单年份回退定位到父行', async () => {
    const { wrapper, owner, reveal } = await mountPanel();
    owner.addYear('bgdc_dltb', 2023);
    await nextTick();

    reveal.value = { key: 'resource:bgdc_dltb@2023' };
    await nextTick();
    await nextTick();

    const subRow = wrapper.get('[data-sub-row="resource:bgdc_dltb@2023"]');
    expect(subRow.attributes('aria-selected')).toBe('true');
    await vi.waitFor(() => expect(subRow.element.className).toContain('flash'));

    // 移除 2023 只剩单年份后，点带年份的键回退选中父行
    owner.removeYear('bgdc_dltb', 2023);
    await nextTick();
    reveal.value = { key: 'resource:bgdc_dltb@2024' };
    await nextTick();
    await nextTick();
    expect(selectedRow(wrapper)).toBe('bgdc_dltb');
  });

  it('多年份主行图例按资源级打开、不与顶层年份覆盖错位；子行开着图例时点主行符号切回主行，子行选中时浮层箭头对着子行', async () => {
    const { wrapper, owner, symbols } = await mountPanel();
    owner.add(['csxhjctb_hydl']);
    owner.addYear('csxhjctb_hydl', 2023);
    // 资源级改为统一配色，顶层 2024 年单独改为按类别配色
    symbols.setMode('csxhjctb_hydl', 'uniform');
    symbols.setMode('csxhjctb_hydl', 'classified', 2024);
    await nextTick();

    // 点主行符号：主行编辑资源级统一配色，标题与内容一致进入样式设置
    await row(wrapper, 'csxhjctb_hydl').get('[data-row-symbol]').trigger('click');
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    expect(legendHeader()).toStrictEqual(['svg', '水域线层', '2 年', '样式设置', '关闭']);

    // 点 2024 子行符号切到 2024（分类配色浏览态），再点 2023 子行空白切换选中刷新为 2023（继承资源级统一配色）
    const sub2024 = () => wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2024"]');
    const sub2023 = () => wrapper.get('[data-sub-row="resource:csxhjctb_hydl@2023"]');
    await sub2024().get('[data-row-symbol]').trigger('click');
    await nextTick();
    expect(legendShown()).toStrictEqual(LEGEND_BROWSING);
    expect(legendHeader()).toStrictEqual(['svg', '水域线层', '2024', '样式设置', '关闭']);

    // 选中子行时浮层箭头对着该子行，且子行改序时重新读取
    const anchor = wrapper.getComponent(LayerPopover).props('anchor');
    expect(anchor()).toBe(sub2024().element);
    const scope = effectScope();
    let reads = 0;
    scope.run(() =>
      watchEffect(() => {
        anchor();
        reads++;
      })
    );
    reads = 0;
    owner.moveYear('csxhjctb_hydl', 2023, 0);
    await nextTick();
    expect(reads).toBeGreaterThan(0);
    scope.stop();

    // 切到 2023 子行：随 selectedYear 更新浮层（2023 继承资源级统一配色，进入样式设置）
    await sub2023().trigger('click');
    await nextTick();
    expect(legendHeader()).toStrictEqual(['svg', '水域线层', '2023', '样式设置', '关闭']);
    expect(legendShown()).toStrictEqual(LEGEND_SETTINGS);
    expect(anchor()).toBe(sub2023().element);

    // 子行图例开着时点击主行符号：切回主行图例而不是直接关闭
    await row(wrapper, 'csxhjctb_hydl').get('[data-row-symbol]').trigger('click');
    await nextTick();
    expect(popover()).not.toBeNull();
    expect(selectedRow(wrapper)).toBe('csxhjctb_hydl');
    expect(anchor()).toBe(row(wrapper, 'csxhjctb_hydl').element);
  });

  it('左侧图例浮层的地类搜索词按年份隔离，切换同年资源的年份子行不互相覆盖', async () => {
    const { wrapper, owner } = await mountPanel();
    owner.addYear('bgdc_dltb', 2023);
    await nextTick();

    await wrapper.get('[data-sub-row="resource:bgdc_dltb@2024"] [data-row-symbol]').trigger('click');
    await nextTick();
    const input = () =>
      required(layerPopover().querySelector<HTMLInputElement>('input[aria-label="搜索地类编码或名称"]'), '地类搜索框');
    input().value = '水田';
    input().dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(layerPopover().querySelectorAll('[data-landuse]')).toHaveLength(1);

    // 切到 2023 子行：搜索词独立，不受 2024 搜索词影响
    await wrapper.get('[data-sub-row="resource:bgdc_dltb@2023"]').trigger('click');
    await nextTick();
    expect(input().value).toBe('');
    expect(layerPopover().querySelectorAll('[data-landuse]').length).toBeGreaterThan(1);

    // 切回 2024 子行：2024 的搜索词仍保留
    await wrapper.get('[data-sub-row="resource:bgdc_dltb@2024"]').trigger('click');
    await nextTick();
    expect(input().value).toBe('水田');
    expect(layerPopover().querySelectorAll('[data-landuse]')).toHaveLength(1);
  });

  describe('三维里先体现三维模型（用户 2026-11-15 选的方案乙；2026-11-16 选的丁：搜索行下面带数量的标签）', () => {
    it('标签依次是全部、二维资源、三维模型，带各自显示的项数（用户 2026-11-16）；二维默认"全部"、模型在最后；进入三维是"三维模型"，各市展开、能按类型筛选；三维里的"全部"模型在最上面；回到二维又是"全部"', async () => {
      const { wrapper, map } = await mountPanel();
      // 数量是叶子（资源、模型），不算分类
      expect(viewTabs(wrapper)).toStrictEqual(['全部 6 项', '二维资源 4 项', '三维模型 2 项']);
      expect(shownView(wrapper)).toBe('all');
      expect(catalogKeys(wrapper).at(-1)).toBe('model-root');
      expect(wrapper.find('input[placeholder="搜索资源"]').exists()).toBe(true);

      map.setDimension('3d');
      await nextTick();
      expect(shownView(wrapper)).toBe('models');
      expect(catalogKeys(wrapper)).toStrictEqual(['model-city:320500', 'model:station', 'model:white']);
      expect(wrapper.find('input[placeholder="搜索模型或城市"]').exists()).toBe(true);
      // 类型只列清单里有的，在搜索框后面
      const kinds = wrapper.getComponent(ModelKindSelect).getComponent(ElSelect);
      expect(kinds.findAllComponents(ElOption).map(option => option.props('label'))).toStrictEqual([
        '全部类型',
        '白膜',
        '室内'
      ]);
      kinds.vm.$emit('update:modelValue', 'white');
      await nextTick();
      expect(catalogKeys(wrapper)).toStrictEqual(['model-city:320500', 'model:white']);
      // 类型筛选只在"三维模型"里起作用，数量跟着显示的项
      expect(viewTabs(wrapper)).toStrictEqual(['全部 6 项', '二维资源 4 项', '三维模型 1 项']);

      // 三维里的"全部"：三维模型分类在最上面，下面是二维的分类
      await showView(wrapper, 'all');
      expect(catalogKeys(wrapper)[0]).toBe('model-root');
      expect(catalogKeys(wrapper)).toContain('resource:bgdc_dltb');
      expect(wrapper.find('input[placeholder="搜索资源"]').exists()).toBe(true);

      // 只看资源：只有二维的分类，搜索框照旧
      await showView(wrapper, 'resources');
      expect(catalogKeys(wrapper).some(key => key?.startsWith('model'))).toBe(false);
      expect(catalogKeys(wrapper)).toContain('resource:bgdc_dltb');
      expect(wrapper.find('input[placeholder="搜索资源"]').exists()).toBe(true);
      expect(wrapper.findComponent(ModelKindSelect).exists()).toBe(false);

      // 回到二维又是"全部"，不管三维里看的是什么；再进三维又是"三维模型"
      map.setDimension('2d');
      await nextTick();
      expect(shownView(wrapper)).toBe('all');
      expect(catalogKeys(wrapper).at(-1)).toBe('model-root');

      await showView(wrapper, 'resources');
      map.setDimension('3d');
      await nextTick();
      expect(shownView(wrapper)).toBe('models');
    });

    it('搜索时数量变成各项匹配的项数，列表下面不再有"还有 N 项匹配"的提示（用户 2026-11-16）；只看模型或资源时只搜这一项；换了以后看不见的项不再算选中', async () => {
      const { wrapper, map } = await mountPanel();
      map.setDimension('3d');
      await nextTick();
      await wrapper.get('[data-catalog-node="model:white"]').trigger('click', { ctrlKey: true });
      await wrapper.get('[data-catalog-node="model:station"]').trigger('click', { ctrlKey: true });
      expect(tool(wrapper, 'add').attributes('aria-disabled')).toBe('false');
      await showView(wrapper, 'resources');
      expect(wrapper.find('[data-tool="add"]').exists()).toBe(false);

      // 二维资源里没有"苏州"：标签上看得到三维模型里有 2 项
      await wrapper.get('input[placeholder="搜索资源"]').setValue('苏州');
      expect(catalogKeys(wrapper)).toStrictEqual([]);
      expect(wrapper.text()).toContain('没有找到资源');
      expect(viewTabs(wrapper)).toStrictEqual(['全部 2 项', '二维资源 0 项', '三维模型 2 项']);
      expect(wrapper.text()).not.toContain('项匹配');
      await showView(wrapper, 'models');
      expect(catalogKeys(wrapper)).toStrictEqual(['model-city:320500', 'model:station', 'model:white']);

      await wrapper.get('input[placeholder="搜索模型或城市"]').setValue('地类');
      expect(wrapper.text()).toContain('没有找到模型');
      expect(viewTabs(wrapper)).toStrictEqual(['全部 1 项', '二维资源 1 项', '三维模型 0 项']);
      expect(wrapper.text()).not.toContain('项匹配');

      // "全部"搜全部：搜"苏州"时模型就在列表里
      await showView(wrapper, 'all');
      await wrapper.get('input[placeholder="搜索资源"]').setValue('苏州');
      expect(catalogKeys(wrapper)).toContain('model:white');
      expect(viewTabs(wrapper)).toStrictEqual(['全部 2 项', '二维资源 0 项', '三维模型 2 项']);
    });

    it('两段叫"资源""图层"（用户 2026-11-16）：工具栏、目录树、右键菜单的读屏名称跟着改', async () => {
      const { wrapper } = await mountPanel();
      expect(wrapper.findAll('[role="toolbar"]').map(item => item.attributes('aria-label'))).toStrictEqual([
        '资源的操作',
        '图层的操作'
      ]);
      expect(wrapper.get('[role="tree"]').attributes('aria-label')).toBe('资源');
      expect(wrapper.get('[role="tablist"]').attributes('aria-label')).toBe('资源显示的内容');

      await node(wrapper, 'bgdc_dltb').trigger('contextmenu');
      expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('资源的菜单');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await nextTick();
      await row(wrapper, 'bgdc_dltb').trigger('contextmenu');
      expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('图层的菜单');
    });

    it('图层的顺序就是叠放，不随维度变：二维、三维里一样（ADR 0161 取代方案乙的"模型组在上"）', async () => {
      const { wrapper, models, map } = await mountPanel();
      models.add(['white']);
      await nextTick();
      expect(rowKeys(wrapper)).toStrictEqual(['model:white', 'resource:bgdc_dltb']);
      map.setDimension('3d');
      await nextTick();
      expect(rowKeys(wrapper)).toStrictEqual(['model:white', 'resource:bgdc_dltb']);
    });

    it('模型清单读不到时，"三维模型""全部"里提示失败，只看资源时不提示；"全部""三维模型"不写数量', async () => {
      const { wrapper, map } = await mountPanel({ modelsStatus: 'failed' });
      map.setDimension('3d');
      await nextTick();
      expect(wrapper.find('[data-models-failed]').exists()).toBe(true);
      expect(viewTabs(wrapper)).toStrictEqual(['全部', '二维资源 4 项', '三维模型']);
      await showView(wrapper, 'resources');
      expect(wrapper.find('[data-models-failed]').exists()).toBe(false);
      await showView(wrapper, 'all');
      expect(wrapper.find('[data-models-failed]').exists()).toBe(true);
    });
  });
});
