import { flushPromises, mount } from '@vue/test-utils';
import { ElMessage, ElMessageBox, type MessageBoxData } from 'element-plus';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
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
  document.body.innerHTML = '';
  localStorage.clear();
});

type DictionaryStore = ReturnType<typeof useDictionaryStore>;

// 建好会话和字典 store；seed 在挂载前往 store 里放数据
async function mountAt(query: Record<string, string> = {}, seed?: (store: DictionaryStore) => void) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3600000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const store = useDictionaryStore();
  seed?.(store);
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
  await flushPromises();
  return { router, store, wrapper };
}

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

// 名称是这个的树节点（含下级）
const treeNode = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('.el-tree-node')].find(
    item => item.querySelector('.el-tree-node__content')?.textContent?.trim() === name
  );

const treeNames = () => [...document.querySelectorAll('.el-tree-node__content')].map(node => node.textContent?.trim());

function rows() {
  return [...document.querySelectorAll('.el-table__body tr')].map(row =>
    [...row.querySelectorAll('td .cell')].map(cell => cell.textContent?.trim() ?? ''));
}

// 面板的标题；关闭的弹窗还留在 body 里，不算
const panelTitles = () =>
  [...document.querySelectorAll('h2')]
    .filter(title => !title.closest('.el-overlay'))
    .map(title => title.textContent?.trim());

describe('字典项管理', () => {
  it('没有字典时：树和字典项都显示空的提示，不能新增字典项；侧栏有字典项管理', async () => {
    await mountAt();

    expect(panelTitles()).toEqual(['系统管理', '字典分类', '字典项']);
    expect(document.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('字典项管理');
    expect(document.body.textContent).toContain('暂无字典分类');
    expect(document.querySelector('.el-table__empty-text')?.textContent).toBe('请选择字典');
    expect(button(document, '新增字典项')?.disabled).toBe(true);
  });

  it('新增分类，再在分类下新增字典：新字典直接选中、地址带上 dict；分类能新增下级，字典是末级不能', async () => {
    const { router, store } = await mountAt();
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });

    await click(document, '新增分类');
    type(openDialog(), '分类名称', ' 国土调查 ');
    await click(openDialog(), '保存');
    expect(treeNames()).toEqual(['国土调查']);

    await click(document, '在国土调查新增字典');
    type(openDialog(), '字典名称', '地类编码');
    await click(openDialog(), '保存');

    const id = required(store.categories[0]?.dictionaries[0], '新增的字典').id;
    expect(treeNames()).toEqual(['国土调查', '地类编码']);
    expect(router.currentRoute.value.query).toEqual({ dict: id });
    expect(panelTitles()).toEqual(['系统管理', '字典分类', '地类编码']);
    expect(button(document, '在地类编码新增字典')).toBeUndefined();
    expect(button(document, '重命名地类编码')).toBeDefined();
    expect(button(document, '删除地类编码')).toBeDefined();
  });

  it('重名的分类不保存，弹窗留着并提示', async () => {
    await mountAt({}, store => {
      store.addCategory('国土调查');
    });

    await click(document, '新增分类');
    type(openDialog(), '分类名称', '国土调查');
    await click(openDialog(), '保存');

    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('已有同名分类')
    );
    expect(treeNames()).toEqual(['国土调查']);
  });

  it('字典项按排序显示；代码重复时表单提示；修改排序后重新排列；删除要确认', async () => {
    let dictionaryId = '';
    const { router } = await mountAt({}, store => {
      const category = required(store.addCategory('国土调查'), '分类');
      dictionaryId = required(store.addDictionary(category, '地类编码'), '字典');
      store.saveItem(dictionaryId, { name: '耕地', code: '01', sort: 1, remark: '' });
    });
    await router.push({ name: RouteName.systemManagementDictionaries, query: { dict: dictionaryId } });
    await flushPromises();
    expect(panelTitles()).toEqual(['系统管理', '字典分类', '地类编码']);
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });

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
    // 新增的排序默认排在最后
    expect(rows()).toEqual([
      ['耕地', '01', '1', '', '修改删除'],
      ['水田', '0101', '2', '一级类下的二级类', '修改删除']
    ]);

    const [firstRow] = document.querySelectorAll('.el-table__body tr');
    await click(firstRow, '修改');
    type(openDialog(), '排序', '3');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(rows().map(row => row[0])).toEqual(['水田', '耕地']));

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    const [secondFirst] = document.querySelectorAll('.el-table__body tr');
    await click(secondFirst, '删除');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(rows().map(row => row[0])).toEqual(['耕地']);
  });

  it('收起的分类在增删改之后仍收起，新增的分类默认展开', async () => {
    let dictionaryId = '';
    const { store } = await mountAt({}, seed => {
      const land = required(seed.addCategory('国土调查'), '分类');
      const forest = required(seed.addCategory('林业'), '分类');
      dictionaryId = required(seed.addDictionary(land, '地类编码'), '字典');
      seed.addDictionary(forest, '林种');
    });
    const expanded = () =>
      ['国土调查', '林业', '草原'].map(name => treeNode(name)?.classList.contains('is-expanded') ?? null);

    required(treeNode('林业')?.querySelector<HTMLElement>('.el-tree-node__content'), '林业节点').click();
    await flushPromises();
    expect(expanded()).toEqual([true, false, null]);

    store.saveItem(dictionaryId, { name: '耕地', code: '01', sort: 1, remark: '' });
    store.addCategory('草原');
    await flushPromises();

    expect(expanded()).toEqual([true, false, true]);
  });

  it('地址里的字典不存在时当作没有选中；删除选中的字典后去掉 dict', async () => {
    let dictionaryId = '';
    const { router } = await mountAt({ dict: 'missing' }, store => {
      const category = required(store.addCategory('国土调查'), '分类');
      dictionaryId = required(store.addDictionary(category, '地类编码'), '字典');
    });
    expect(panelTitles()).toEqual(['系统管理', '字典分类', '字典项']);

    await router.push({ name: RouteName.systemManagementDictionaries, query: { dict: dictionaryId } });
    await flushPromises();
    expect(panelTitles()).toEqual(['系统管理', '字典分类', '地类编码']);
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });

    await click(document, '删除地类编码');

    expect(router.currentRoute.value.query).toEqual({});
    expect(treeNames()).toEqual(['国土调查']);
    expect(panelTitles()).toEqual(['系统管理', '字典分类', '字典项']);
  });
});
