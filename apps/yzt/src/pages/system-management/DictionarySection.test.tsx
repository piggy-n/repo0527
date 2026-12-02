import { flushPromises, mount } from '@vue/test-utils';
import { ElMessage, ElMessageBox, type MessageBoxData } from 'element-plus';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, render, type VNode } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import { useDictionaryStore } from '@/shared/dictionary/store';
import { RouteName } from '@/shared/router/route-names';
import { required } from '@/shared/testing/required';
import { SystemManagementPage } from './SystemManagementPage';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
});

type DictionaryStore = ReturnType<typeof useDictionaryStore>;

// ResizeObserver 报给 useElementSize 的一项：内容宽度
const entry = (width: number) => ({ contentRect: { width, height: 600 }, contentBoxSize: [{ inlineSize: width }] });

// jsdom 没有布局：用假的 ResizeObserver 报正文宽度，和浏览器一样在下一轮才报；resize 再报一次新宽度
function stubBodyWidth(initial: number) {
  const callbacks = new Set<(entries: unknown[]) => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: (entries: unknown[]) => void) {}
      observe() {
        callbacks.add(this.callback);
        setTimeout(() => this.callback([entry(initial)]));
      }
      unobserve() {}
      disconnect() {
        callbacks.delete(this.callback);
      }
    }
  );
  return (width: number) => callbacks.forEach(callback => callback([entry(width)]));
}

// 等宽度报上来、随之的换字典导航走完
async function settle() {
  for (let round = 0; round < 3; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- 一轮一轮推进：宽度、选中、导航各在后一轮
    await new Promise(resolve => setTimeout(resolve));
    // oxlint-disable-next-line no-await-in-loop -- 同上
    await flushPromises();
  }
}

// 建好会话和字典 store；seed 在挂载前往 store 里放数据
async function mountAt(
  query: Record<string, string> = {},
  seed?: (store: DictionaryStore) => void,
  width = 1200
) {
  const resize = stubBodyWidth(width);
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3600000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const store = useDictionaryStore();
  seed?.(store);
  vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
  // 和 app 的路由表一样：字典项管理的 props 带上查询参数 dict；侧栏的另外两个栏目只要有路由
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/system-management',
        name: RouteName.systemManagement,
        component: SystemManagementPage,
        props: { section: 'reports' }
      },
      {
        path: '/system-management/statistical-report',
        name: RouteName.systemManagementReports,
        component: SystemManagementPage,
        props: { section: 'reports' }
      },
      { path: '/login', name: RouteName.login, component: { render: () => null } },
      {
        path: '/system-management/dictionary',
        name: RouteName.systemManagementDictionaries,
        component: SystemManagementPage,
        props: route => ({
          section: 'dictionaries',
          dictionaryId: typeof route.query.dict === 'string' ? route.query.dict : null
        })
      }
    ]
  });
  await router.push({ name: RouteName.systemManagementDictionaries, query });
  const wrapper = mount(() => h(RouterView), { global: { plugins: [pinia, router] }, attachTo: document.body });
  await settle();
  return { router, store, wrapper, resize };
}

// 国土调查[地类编码（耕地 01、园地 02）、权属性质、坐落类型]、林业[林种]
function seedLand(store: DictionaryStore) {
  const land = required(store.addCategory('国土调查'), '国土调查');
  const forest = required(store.addCategory('林业'), '林业');
  const landCode = required(store.addDictionary(land, '地类编码'), '地类编码');
  store.addDictionary(land, '权属性质');
  store.addDictionary(land, '坐落类型');
  store.addDictionary(forest, '林种');
  store.addItem(landCode, { name: '耕地', code: '01', sort: 1, remark: '' });
  store.addItem(landCode, { name: '园地', code: '02', sort: 2, remark: '' });
}

const dictionaryId = (store: DictionaryStore, name: string) =>
  required(
    store.categories.flatMap(category => category.dictionaries).find(dictionary => dictionary.name === name),
    name
  ).id;

// 统计报表栏目会请求接口，这里只挂载字典项管理；侧栏的链接不点
const button = (root: ParentNode | null | undefined, name: string) =>
  [...(root?.querySelectorAll('button') ?? [])].find(
    item => item.textContent?.trim() === name || item.getAttribute('aria-label') === name
  );

// 打开着的弹窗（Element 的弹窗关闭后只是隐藏）
const openDialog = () =>
  [...document.querySelectorAll<HTMLElement>('.el-overlay')].find(overlay => overlay.style.display !== 'none');

function type(root: ParentNode | null | undefined, label: string, value: string) {
  const input = [...(root?.querySelectorAll<HTMLElement>('.el-form-item') ?? [])]
    .find(item => item.querySelector('.el-form-item__label')?.textContent?.trim() === label)
    ?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  const field = required(input, `${label}输入框`);
  field.value = value;
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new Event('change'));
}

async function click(root: ParentNode | null | undefined, name: string) {
  required(button(root, name), `按钮${name}`).click();
  await flushPromises();
}

// 名称是这个的树节点（含下级）；名称在行里带 title 的元素上，不含行尾的项数
const treeNode = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('.el-tree-node')].find(
    item => item.querySelector(':scope > .el-tree-node__content [title]')?.textContent === name
  );

const treeNames = () =>
  [...document.querySelectorAll('.el-tree-node__content [title]')].map(node => node.textContent);

const current = () => document.querySelector('.el-tree-node.is-current > .el-tree-node__content [title]')?.textContent;

// 行尾的项数
const counts = () =>
  [...document.querySelectorAll('.el-tree-node__content')]
    .filter(row => row.querySelector('[class*="_count_"]'))
    .map(row => [row.querySelector('[title]')?.textContent, row.querySelector('[class*="_count_"]')?.textContent]);

// 看得见的行（Element 把收起的下级行设成 display: none）
const tableRows = () =>
  [...document.querySelectorAll<HTMLElement>('.el-table__body tr')].filter(row => row.style.display !== 'none');

// 名称是这个的表格行
const tableRow = (name: string) =>
  required(
    [...document.querySelectorAll<HTMLElement>('.el-table__body tr')].find(
      row => row.querySelectorAll('td .cell')[1]?.textContent?.trim() === name
    ),
    `字典项${name}的行`
  );

function rows() {
  return tableRows().map(row =>
    [...row.querySelectorAll('td .cell')].map(cell => cell.textContent?.trim() ?? ''));
}

// 看得见的行的字典项名称（第二列）
const itemNames = () => rows().map(row => row[1]);

// 面板（h2）和字典（h3）的标题；关闭的弹窗还留在 body 里，不算
const headings = () =>
  [...document.querySelectorAll('h2, h3')]
    .filter(title => !title.closest('.el-overlay'))
    .map(title => title.textContent?.trim());

// 导航列（单栏选了字典时藏起来，不卸载）
const navColumn = () =>
  required(document.querySelector('.el-tree')?.closest<HTMLElement>('[class*="_navColumn_"]'), '导航列');

const isExpanded = (name: string) => treeNode(name)?.classList.contains('is-expanded') ?? null;

// 点一下分类行：展开或收起
async function toggle(name: string) {
  required(treeNode(name)?.querySelector<HTMLElement>('.el-tree-node__content'), name).click();
  await flushPromises();
}

// 在树行上按键（事件从行冒泡，和真的键盘一样先经过导航的捕获）
function press(name: string, key: string, isComposing = false) {
  required(treeNode(name), name).dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true }));
}

const searchValue = () => document.querySelector<HTMLInputElement>('input[aria-label="搜索字典"]')?.value;

async function search(value: string) {
  const input = required(document.querySelector<HTMLInputElement>('input[aria-label="搜索字典"]'), '搜索框');
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await flushPromises();
}

describe('字典项管理', () => {
  it('没有分类时：一张"字典项管理"面板，只有"暂无字典分类"和新增分类；侧栏当前项是字典项管理', async () => {
    await mountAt();

    expect(headings()).toEqual(['系统管理', '字典项管理']);
    expect(document.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('字典项管理');
    expect(document.body.textContent).toContain('暂无字典分类');
    expect(document.querySelector('.el-tree')).toBeNull();
    expect(button(document, '新增分类')?.classList.contains('el-button--primary')).toBe(true);
  });

  it('新增分类、再在分类下新增字典（所属分类预选这一类）：新字典直接选中、地址带上 dict；字典行没有新增按钮', async () => {
    const { router, store } = await mountAt();

    await click(document, '新增分类');
    type(openDialog(), '分类名称', ' 国土调查 ');
    await click(openDialog(), '保存');
    expect(treeNames()).toEqual(['国土调查']);
    expect(document.body.textContent).toContain('暂无字典');

    await click(document, '在国土调查新增字典');
    expect(openDialog()?.querySelector('.el-select')?.textContent).toContain('国土调查');
    type(openDialog(), '字典名称', '地类编码');
    await click(openDialog(), '保存');

    const id = dictionaryId(store, '地类编码');
    expect(router.currentRoute.value.query).toEqual({ dict: id });
    expect(treeNames()).toEqual(['国土调查', '地类编码']);
    expect(current()).toBe('地类编码');
    expect(headings()).toEqual(['系统管理', '字典项管理', '地类编码']);
    expect(document.body.textContent).toContain('国土调查 · 0 项');
    expect(counts()).toEqual([['地类编码', '0']]);
    expect(button(document, '在地类编码新增字典')).toBeUndefined();
    expect(button(document, '重命名地类编码')).toBeDefined();
    expect(button(document, '删除地类编码')).toBeDefined();
  });

  it('新增字典预选打开的那一类、可以改所属分类；重名的分类不保存，弹窗留着并提示', async () => {
    const { store } = await mountAt({}, seedLand);
    await click(document, '在林业新增字典');
    expect(openDialog()?.querySelector('.el-select')?.textContent).toContain('林业');
    await click(openDialog(), '取消');
    await click(document, '在国土调查新增字典');
    const select = required(openDialog()?.querySelector<HTMLElement>('.el-select__wrapper'), '所属分类');
    select.click();
    await flushPromises();
    required(
      [...document.querySelectorAll<HTMLElement>('.el-select-dropdown__item')].find(item => item.textContent === '林业'),
      '林业选项'
    ).click();
    type(openDialog(), '字典名称', '起源');
    await click(openDialog(), '保存');
    expect(store.findDictionary(dictionaryId(store, '起源'))?.category.name).toBe('林业');

    await click(document, '新增分类');
    type(openDialog(), '分类名称', '国土调查');
    await click(openDialog(), '保存');
    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('已有同名分类')
    );
  });

  it('没带 dict 时选第一个字典；字典项按排序显示，代码重复时表单提示，修改排序后重新排列，删除要确认', async () => {
    const { router, store } = await mountAt({}, seedLand);
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '地类编码') });
    expect(headings()).toEqual(['系统管理', '字典项管理', '地类编码']);
    expect(counts()).toEqual([
      ['地类编码', '2'],
      ['权属性质', '0'],
      ['坐落类型', '0'],
      ['林种', '0']
    ]);

    await click(document, '新增字典项');
    type(openDialog(), '名称', '水田');
    type(openDialog(), '代码', '01');
    await click(openDialog(), '保存');
    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('代码已被其他字典项使用')
    );
    type(openDialog(), '代码', '0101');
    type(openDialog(), '备注', '一级类下的二级类');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    // 标题行的"新增字典项"加的是一级
    expect(rows()).toEqual([
      ['一级', '耕地', '01', '1', '', '修改添加子项删除'],
      ['一级', '园地', '02', '2', '', '修改添加子项删除'],
      ['一级', '水田', '0101', '3', '一级类下的二级类', '修改添加子项删除']
    ]);
    expect(counts()[0]).toEqual(['地类编码', '3']);

    await click(tableRow('耕地'), '修改');
    type(openDialog(), '排序', '9');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(rows().map(row => row[1])).toEqual(['园地', '水田', '耕地']));

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    await click(tableRow('园地'), '删除');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(rows().map(row => row[1])).toEqual(['水田', '耕地']);
  });

  it('字典项最多三级：层级列是标签，展开箭头在名称列；三级的"添加子项"置灰；添加子项写明上级、排在同级最后', async () => {
    const { store } = await mountAt({}, seedLand);
    const landCode = dictionaryId(store, '地类编码');
    const farmland = required(store.findDictionary(landCode)?.dictionary.items[0], '耕地').id;
    const irrigated = required(
      store.addItem(landCode, { name: '水浇地', code: '0102', sort: 2, remark: '' }, farmland),
      '水浇地'
    );
    store.addItem(landCode, { name: '渠灌地', code: '010201', sort: 1, remark: '末级' }, irrigated);
    store.addItem(landCode, { name: '水田', code: '0101', sort: 1, remark: '' }, farmland);
    await flushPromises();

    // 默认全部展开，同级按排序
    expect(rows().map(row => row.slice(0, 2))).toEqual([
      ['一级', '耕地'],
      ['二级', '水田'],
      ['二级', '水浇地'],
      ['三级', '渠灌地'],
      ['一级', '园地']
    ]);
    // 展开箭头在名称列（层级列声明成 index 让开），不在层级列
    const expandIcon = required(tableRow('耕地').querySelector('.el-table__expand-icon'), '耕地的展开箭头');
    expect(expandIcon.closest('td')).toBe(tableRow('耕地').querySelectorAll('td')[1]);
    // 名称按级区分：一级半粗，二级是正文，三级是辅助文字色
    const nameClass = (name: string) =>
      required(tableRow(name).querySelectorAll('td .cell')[1]?.querySelector('span:last-child'), `${name}的名称`)
        .className;
    expect(['耕地', '水浇地', '渠灌地'].map(name => nameClass(name).match(/_(\w+Name)_/)?.[1] ?? '')).toEqual([
      'rootName',
      '',
      'lastLevelName'
    ]);
    const addChild = (name: string) => required(button(tableRow(name), '添加子项'), `${name}的添加子项`);
    expect(['耕地', '水浇地', '渠灌地'].map(name => addChild(name).disabled)).toEqual([false, false, true]);

    await click(tableRow('水田'), '添加子项');
    expect(openDialog()?.querySelector('.el-dialog__header')?.textContent?.trim()).toBe('添加子项');
    const parentField = [...(openDialog()?.querySelectorAll('.el-form-item') ?? [])].find(
      field => field.querySelector('.el-form-item__label')?.textContent?.trim() === '上级'
    );
    expect(parentField?.querySelector('.el-form-item__content')?.textContent?.trim()).toBe('耕地 / 水田');
    type(openDialog(), '名称', '望天田');
    type(openDialog(), '代码', '010102');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    expect(rows().map(row => row.slice(0, 4))).toEqual([
      ['一级', '耕地', '01', '1'],
      ['二级', '水田', '0101', '1'],
      ['三级', '望天田', '010102', '1'],
      ['二级', '水浇地', '0102', '2'],
      ['三级', '渠灌地', '010201', '1'],
      ['一级', '园地', '02', '2']
    ]);
    expect(addChild('望天田').disabled).toBe(true);
    // 项数含所有级
    expect(counts()[0]).toEqual(['地类编码', '6']);
  });

  it('收起的字典项在增删改之后仍收起；在收起的行下添加子项时展开它；换字典再回来全部展开', async () => {
    const { store, router } = await mountAt({}, seedLand);
    const landCode = dictionaryId(store, '地类编码');
    const farmland = required(store.findDictionary(landCode)?.dictionary.items[0], '耕地').id;
    store.addItem(landCode, { name: '水田', code: '0101', sort: 1, remark: '' }, farmland);
    await flushPromises();
    const expandIcon = (name: string) =>
      required(tableRow(name).querySelector<HTMLElement>('.el-table__expand-icon'), `${name}的展开箭头`);

    expandIcon('耕地').click();
    await flushPromises();
    expect(itemNames()).toEqual(['耕地', '园地']);

    // 别的增删改重建表格数据，收起的仍收起
    store.addItem(landCode, { name: '林地', code: '03', sort: 3, remark: '' });
    await flushPromises();
    expect(itemNames()).toEqual(['耕地', '园地', '林地']);

    await click(tableRow('耕地'), '添加子项');
    type(openDialog(), '名称', '水浇地');
    type(openDialog(), '代码', '0102');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    expect(itemNames()).toEqual(['耕地', '水田', '水浇地', '园地', '林地']);

    expandIcon('耕地').click();
    await flushPromises();
    await router.replace({ query: { dict: dictionaryId(store, '权属性质') } });
    await settle();
    await router.replace({ query: { dict: landCode } });
    await settle();
    expect(itemNames()).toEqual(['耕地', '水田', '水浇地', '园地', '林地']);
  });

  it('删除有下级的字典项：确认框写明下级个数，连同下级一起删除', async () => {
    const { store } = await mountAt({}, seedLand);
    const landCode = dictionaryId(store, '地类编码');
    const farmland = required(store.findDictionary(landCode)?.dictionary.items[0], '耕地').id;
    const irrigated = required(
      store.addItem(landCode, { name: '水浇地', code: '0102', sort: 1, remark: '' }, farmland),
      '水浇地'
    );
    store.addItem(landCode, { name: '渠灌地', code: '010201', sort: 1, remark: '' }, irrigated);
    await flushPromises();
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);

    await click(tableRow('耕地'), '删除');

    const [message] = required(confirm.mock.calls[0], '确认框');
    const container = document.createElement('div');
    render(message as VNode, container);
    expect(container.textContent?.trim()).toBe('确定删除字典项「耕地」及其 2 个下级吗？删除后不能恢复。');
    expect(rows().map(row => row[1])).toEqual(['园地']);
    expect(counts()[0]).toEqual(['地类编码', '1']);
  });

  it('收起的分类在增删改之后仍收起，新增的分类默认展开', async () => {
    const { store } = await mountAt({}, seedLand);
    const expanded = () =>
      ['国土调查', '林业', '草原'].map(name => treeNode(name)?.classList.contains('is-expanded') ?? null);

    required(treeNode('林业')?.querySelector<HTMLElement>('.el-tree-node__content'), '林业节点').click();
    await flushPromises();
    expect(expanded()).toEqual([true, false, null]);

    store.addItem(dictionaryId(store, '地类编码'), { name: '林地', code: '03', sort: 3, remark: '' });
    store.addCategory('草原');
    await flushPromises();

    expect(expanded()).toEqual([true, false, true]);
  });

  it('地址里的字典不存在时选第一个字典；删除选中的字典选同分类相邻的，删除它所在的分类后选第一个', async () => {
    const { router, store } = await mountAt({ dict: 'missing' }, seedLand);
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '地类编码') });
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    required(treeNode('权属性质')?.querySelector<HTMLElement>('.el-tree-node__content'), '权属性质').click();
    await settle();

    // 相邻的是后一个坐落类型，不是第一个地类编码
    await click(document, '删除权属性质');
    expect(confirm.mock.calls[0]?.[1]).toBe('删除字典');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '坐落类型') });
    expect(current()).toBe('坐落类型');

    // 后面没有了，选前一个
    await click(document, '删除坐落类型');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '地类编码') });

    // 删掉选中字典所在的分类：选剩下的第一个字典
    await click(document, '删除国土调查');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '林种') });
    // 分类里唯一的选中字典：没有相邻的，选第一个；一个都不剩时去掉 dict
    store.addDictionary(required(store.categories[0], '林业').id, '起源');
    await click(document, '删除林种');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '起源') });
    await click(document, '删除林业');
    await settle();
    expect(router.currentRoute.value.query).toEqual({});
    expect(document.body.textContent).toContain('暂无字典分类');
  });

  it('删除后焦点留在导航：删字典落到相邻的行，删分类落到相邻的分类', async () => {
    await mountAt({}, seedLand);
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    await click(document, '删除权属性质');
    await settle();
    expect(document.activeElement).toBe(treeNode('坐落类型'));
    await click(document, '删除国土调查');
    await settle();
    expect(document.activeElement).toBe(treeNode('林业'));
  });

  it('搜索字典名或分类名：命中分类名列出它的全部字典，没有结果写"无匹配字典"，清空后恢复', async () => {
    await mountAt({}, seedLand);
    await search('林');
    expect(treeNames()).toEqual(['林业', '林种']);
    await search('土地');
    expect(treeNames()).toEqual([]);
    expect(document.body.textContent).toContain('无匹配字典');
    await search('权属');
    expect(treeNames()).toEqual(['国土调查', '权属性质']);
    // 选中的地类编码被滤掉时不留高亮，右边仍是它
    expect(current()).toBeUndefined();
    expect(headings()).toContain('地类编码');
    await search('');
    expect(treeNames()).toEqual(['国土调查', '地类编码', '权属性质', '坐落类型', '林业', '林种']);
    expect(current()).toBe('地类编码');
  });

  it('正文放不下两栏时单栏：没选字典只有导航、不自动选；选了只有字典项、焦点到返回；返回后搜索还在、焦点落回这一行', async () => {
    const { router, store } = await mountAt({}, seedLand, 800);
    expect(router.currentRoute.value.query).toEqual({});
    expect(document.querySelector('.el-table')).toBeNull();
    expect(treeNames()).toEqual(['国土调查', '地类编码', '权属性质', '坐落类型', '林业', '林种']);

    await search('权属');
    press('权属性质', 'Enter');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '权属性质') });
    expect(navColumn().className).toMatch(/_hidden_/);
    expect(button(document, '新增字典项')?.textContent?.trim()).toBe('');
    expect(document.activeElement?.textContent?.trim()).toBe('返回');

    await click(document, '返回');
    await settle();
    expect(router.currentRoute.value.query).toEqual({});
    expect(navColumn().className).not.toMatch(/_hidden_/);
    expect(searchValue()).toBe('权属');
    expect(treeNames()).toEqual(['国土调查', '权属性质']);
    expect(document.activeElement).toBe(treeNode('权属性质'));
  });

  it('宽度变化：单栏没选字典变宽到两栏时选第一个字典，再变窄只显示字典项', async () => {
    const { router, store, resize } = await mountAt({}, seedLand, 800);
    expect(router.currentRoute.value.query).toEqual({});
    resize(1200);
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '地类编码') });
    expect(headings()).toContain('地类编码');
    resize(800);
    await settle();
    expect(document.querySelector('.el-table')).not.toBeNull();
    expect(document.querySelector('[class*="_navColumn_"]')?.className).toMatch(/_hidden_/);
  });

  it('单栏、有分类但一个字典都没有时，导航下面是"暂无字典"和新增字典（预选第一个分类）', async () => {
    await mountAt({}, store => {
      store.addCategory('国土调查');
      store.addCategory('林业');
    }, 800);
    expect(document.body.textContent).toContain('暂无字典');
    await click(document, '新增字典');
    expect(openDialog()?.querySelector('.el-select')?.textContent).toContain('国土调查');
  });

  it('会话结束时不再纠正地址，不抢去登录页的导航', async () => {
    const { router } = await mountAt({}, seedLand);
    const push = vi.spyOn(router, 'push');
    const replace = vi.spyOn(router, 'replace');
    useSessionStore().clear();
    expect(await router.push({ name: RouteName.login })).toBeUndefined();
    await settle();
    expect(router.currentRoute.value.name).toBe(RouteName.login);
    expect(push).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
  });


  it('搜索中删除选中的字典：改选相邻的，搜索词不清空；搜索中新增的字典被滤掉时清空搜索', async () => {
    const { router, store } = await mountAt({}, seedLand);
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    press('权属性质', 'Enter');
    await settle();
    await search('权属');
    await click(document, '删除权属性质');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '坐落类型') });
    expect(searchValue()).toBe('权属');
    expect(current()).toBeUndefined();

    // 搜"地类"时国土调查还在，新增的起源不匹配，保存后清空搜索才看得见
    await search('地类');
    await click(document, '在国土调查新增字典');
    type(openDialog(), '字典名称', '起源');
    await click(openDialog(), '保存');
    await settle();
    expect(searchValue()).toBe('');
    expect(current()).toBe('起源');
  });

  it('搜索时另记一份收起：搜索中照常展开；在收起的分类里新增字典会展开它；清空后恢复搜索前的展开', async () => {
    await mountAt({}, seedLand);
    await toggle('林业');
    expect(isExpanded('林业')).toBe(false);
    await search('林');
    expect(isExpanded('林业')).toBe(true);
    await toggle('林业');
    expect(isExpanded('林业')).toBe(false);
    await click(document, '在林业新增字典');
    type(openDialog(), '字典名称', '林木');
    await click(openDialog(), '保存');
    await settle();
    expect(isExpanded('林业')).toBe(true);
    expect(current()).toBe('林木');
    await search('');
    expect(isExpanded('国土调查')).toBe(true);
  });

  it('键盘：回车选字典、空格展开收起分类，输入法选字时的回车不处理；字典行上左右键不换字典，左键回到分类；树里总有一行能 Tab 进来', async () => {
    const { router, store } = await mountAt({}, seedLand);
    press('权属性质', 'Enter', true);
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '地类编码') });
    press('权属性质', 'Enter');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '权属性质') });
    press('林业', ' ');
    await flushPromises();
    expect(treeNode('林业')?.classList.contains('is-expanded')).toBe(false);

    press('坐落类型', 'ArrowRight');
    press('坐落类型', 'ArrowLeft');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: dictionaryId(store, '权属性质') });
    expect(document.activeElement).toBe(treeNode('国土调查'));

    await search('林');
    await search('');
    expect(document.querySelectorAll('.el-tree-node[tabindex="0"]')).toHaveLength(1);
  });
});
