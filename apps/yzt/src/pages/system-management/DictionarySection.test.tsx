import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { ElMessage, ElMessageBox, type MessageBoxData } from 'element-plus';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { createPinia, setActivePinia } from 'pinia';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { h, render, type VNode } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { Role } from '@/shared/auth/roles';
import { useResourceReturnStore } from '@/features/resource-management/store';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import { RouteName } from '@/shared/router/route-names';
import { required } from '@/shared/testing/required';
import { SystemManagementPage } from './SystemManagementPage';

const server = setupServer();
const clients: QueryClient[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
});
afterAll(() => server.close());

interface RawNode {
  id: string;
  name: string;
  parentId: string | null;
  children?: RawNode[] | null;
}

interface RawItem {
  id: string;
  categoryId: string;
  mc: string;
  dm: string | null;
  xh: number;
  bz: string;
  pdm: string | null;
}

interface MockBackend {
  categories: RawNode[];
  items: RawItem[];
  keywords: (string | null)[];
  imports: { categoryId: string | null; multipart: boolean }[];
  state: {
    failTree: boolean;
    failSearch: boolean;
    failItems: boolean;
    failWrite: boolean;
    holdSearch: Promise<void> | null;
    holdItems: Promise<void> | null;
    holdImport: Promise<void> | null;
    breakImport: boolean;
  };
  addCategory: (name: string) => string;
  addDictionary: (categoryId: string, name: string) => string;
  addItem: (categoryId: string, mc: string, dm: string | null, xh: number, bz?: string, pdm?: string | null) => string;
  dictionaryId: (name: string) => string;
}

/** 仅在本地 MSW 内存中模拟字典接口，覆盖分类/字典树、keyword 搜索及字典项按 pdm 的增删改查 */
function createBackend(): MockBackend {
  const categories: RawNode[] = [];
  const items: RawItem[] = [];
  const keywords: (string | null)[] = [];
  const imports: MockBackend['imports'] = [];
  const state = {
    failTree: false,
    failSearch: false,
    failItems: false,
    failWrite: false,
    holdSearch: null as Promise<void> | null,
    holdItems: null as Promise<void> | null,
    holdImport: null as Promise<void> | null,
    breakImport: false
  };
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${++seq}`;

  function addCategory(name: string) {
    const id = nextId('cat');
    categories.push({ id, name, parentId: null, children: [] });
    return id;
  }

  function addDictionary(categoryId: string, name: string) {
    const id = nextId('dict');
    const parent = required(categories.find(item => item.id === categoryId), `分类${categoryId}`);
    parent.children = [...(parent.children ?? []), { id, name, parentId: categoryId, children: null }];
    return id;
  }

  function addItem(categoryId: string, mc: string, dm: string | null, xh: number, bz = '', pdm: string | null = null) {
    const id = nextId('item');
    items.push({ id, categoryId, mc, dm, xh, bz, pdm });
    return id;
  }

  function dictionaryId(name: string) {
    return required(
      categories.flatMap(category => category.children ?? []).find(dictionary => dictionary.name === name),
      name
    ).id;
  }

  function filterTree(word: string | null): RawNode[] {
    if (!word) {
      return structuredClone(categories);
    }
    const lower = word.toLowerCase();
    return categories.flatMap(category => {
      const hitCategory = category.name.toLowerCase().includes(lower);
      const matched = (category.children ?? []).filter(
        dictionary => hitCategory || dictionary.name.toLowerCase().includes(lower)
      );
      if (!hitCategory && matched.length === 0) {
        return [];
      }
      return [{ ...category, children: structuredClone(matched) }];
    });
  }

  server.use(
    mock.get('/backend/zd-category/tree', async ({ request }) => {
      const word = new URL(request.url).searchParams.get('keyword');
      keywords.push(word);
      if (word && state.holdSearch) {
        await state.holdSearch;
      }
      if (state.failTree || (word && state.failSearch)) {
        return HttpResponse.json({ code: 500, msg: '系统异常' });
      }
      return HttpResponse.json({ code: 200, data: filterTree(word) });
    }),
    mock.post('/backend/zd-category/add', async ({ request }) => {
      if (state.failWrite) {
        return HttpResponse.json({ code: 500, msg: '新增失败' });
      }
      const body = (await request.json()) as { name: string; parentId: string | null };
      if (body.parentId === null) {
        addCategory(body.name);
      } else {
        addDictionary(body.parentId, body.name);
      }
      return HttpResponse.json({ code: 200, data: true });
    }),
    mock.post('/backend/zd-category/edit', async ({ request }) => {
      if (state.failWrite) {
        return HttpResponse.json({ code: 500, msg: '编辑失败' });
      }
      const body = (await request.json()) as { id: string; name: string; parentId: string | null };
      const category = categories.find(item => item.id === body.id);
      if (category) {
        category.name = body.name;
      } else {
        for (const group of categories) {
          const dictionary = group.children?.find(item => item.id === body.id);
          if (dictionary) {
            dictionary.name = body.name;
          }
        }
      }
      return HttpResponse.json({ code: 200, data: true });
    }),
    // 真实后端不级联删除：有子分类报「请先删除子分类」，有字典项报「该分类下存在字典项，无法删除」
    mock.post('/backend/zd-category/delete', ({ request }) => {
      if (state.failWrite) {
        return HttpResponse.json({ code: 500, msg: '删除失败' });
      }
      const id = new URL(request.url).searchParams.get('id') ?? '';
      const categoryIndex = categories.findIndex(item => item.id === id);
      if (categoryIndex >= 0) {
        const category = categories[categoryIndex];
        if ((category?.children?.length ?? 0) > 0) {
          return HttpResponse.json({ code: 40000, msg: '请先删除子分类' });
        }
        categories.splice(categoryIndex, 1);
      } else {
        if (items.some(item => item.categoryId === id)) {
          return HttpResponse.json({ code: 40000, msg: '该分类下存在字典项，无法删除' });
        }
        for (const group of categories) {
          group.children = (group.children ?? []).filter(child => child.id !== id);
        }
      }
      return HttpResponse.json({ code: 200, data: true });
    }),
    mock.get('/backend/type/item/list', async ({ request }) => {
      if (state.holdItems) {
        await state.holdItems;
      }
      if (state.failItems) {
        return HttpResponse.json({ code: 500, msg: '字典项加载失败' });
      }
      const categoryId = new URL(request.url).searchParams.get('categoryId') ?? '';
      return HttpResponse.json({
        code: 200,
        data: structuredClone(items.filter(item => item.categoryId === categoryId))
      });
    }),
    // 真实后端对非 null 的 dm 按同分类判重（空字符串 "" 也会碰撞并报「同一分类下代码已存在：」）
    mock.post('/backend/type/item/add', async ({ request }) => {
      if (state.failWrite) {
        return HttpResponse.json({ code: 500, msg: '新增字典项失败' });
      }
      const body = (await request.json()) as Omit<RawItem, 'id'>;
      if (body.dm !== null && items.some(item => item.categoryId === body.categoryId && item.dm === body.dm)) {
        return HttpResponse.json({ code: 40000, msg: `同一分类下代码已存在：${body.dm}` });
      }
      addItem(body.categoryId, body.mc, body.dm, body.xh, body.bz, body.pdm);
      return HttpResponse.json({ code: 200, data: true });
    }),
    mock.post('/backend/type/item/edit', async ({ request }) => {
      if (state.failWrite) {
        return HttpResponse.json({ code: 500, msg: '编辑字典项失败' });
      }
      const body = (await request.json()) as RawItem;
      if (body.dm !== null && body.pdm !== null && body.dm === body.pdm) {
        return HttpResponse.json({ code: 40000, msg: '父级代码不能与自身代码相同' });
      }
      if (
        body.dm !== null &&
        items.some(item => item.categoryId === body.categoryId && item.id !== body.id && item.dm === body.dm)
      ) {
        return HttpResponse.json({ code: 40000, msg: `同一分类下代码已存在：${body.dm}` });
      }
      const target = items.find(item => item.id === body.id);
      if (target) {
        Object.assign(target, body);
      }
      return HttpResponse.json({ code: 200, data: true });
    }),
    // 真实后端不级联删除字典项：存在子项时返回 40000「请先删除子项」
    mock.post('/backend/type/item/delete', ({ request }) => {
      if (state.failWrite) {
        return HttpResponse.json({ code: 500, msg: '删除字典项失败' });
      }
      const id = new URL(request.url).searchParams.get('id') ?? '';
      const targetIndex = items.findIndex(item => item.id === id);
      const target = items[targetIndex];
      if (target?.dm && items.some(item => item.categoryId === target.categoryId && item.pdm === target.dm)) {
        return HttpResponse.json({ code: 40000, msg: '请先删除子项' });
      }
      if (targetIndex >= 0) {
        items.splice(targetIndex, 1);
      }
      return HttpResponse.json({ code: 200, data: true });
    }),
    // 导入：模拟后端往分类的第一个字典加一条"已有字典的导入项"，再建一个"导入字典"放一条字典项
    mock.post('/backend/type/item/import', async ({ request }) => {
      const categoryId = new URL(request.url).searchParams.get('categoryId');
      // jsdom 里解析不了 multipart 正文，只核对类型；正文由生产冒烟检查
      const multipart = request.headers.get('Content-Type')?.startsWith('multipart/form-data') ?? false;
      imports.push({ categoryId, multipart });
      if (state.holdImport) {
        await state.holdImport;
      }
      if (state.failWrite) {
        return HttpResponse.json({ code: 500, msg: '表头不正确' });
      }
      if (state.breakImport) {
        return HttpResponse.error();
      }
      const existing = categories.find(category => category.id === categoryId)?.children?.[0];
      if (existing) {
        addItem(existing.id, '已有字典的导入项', '98', 9);
      }
      const dictionary = addDictionary(categoryId ?? '', '导入字典');
      addItem(dictionary, '导入项', '99', 1);
      return HttpResponse.json({ code: 200, data: null });
    })
  );

  return { categories, items, keywords, imports, state, addCategory, addDictionary, addItem, dictionaryId };
}

const entry = (width: number) => ({ contentRect: { width, height: 600 }, contentBoxSize: [{ inlineSize: width }] });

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

async function settle() {
  for (let round = 0; round < 4; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- 宽度、接口查询与路由纠正依次发生在不同轮
    await new Promise(resolve => setTimeout(resolve));
    // oxlint-disable-next-line no-await-in-loop -- 同上
    await flushPromises();
  }
}

async function mountAt(
  query: Record<string, string> = {},
  seed?: (backend: MockBackend) => void,
  width = 1200,
  beforeMount?: () => void
) {
  const resize = stubBodyWidth(width);
  const backend = createBackend();
  seed?.(backend);
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3600000),
    user: { loginName: 'admin', role: Role.admin }
  });
  beforeMount?.();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/resource-management',
        name: RouteName.resourceManagement,
        component: { render: () => null }
      },
      {
        path: '/file-management',
        name: RouteName.fileManagement,
        component: { render: () => null }
      },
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
  const wrapper = mount(() => h(RouterView), {
    global: { plugins: [pinia, router, [VueQueryPlugin, { queryClient: client }]] },
    attachTo: document.body
  });
  await settle();
  return { router, backend, wrapper, resize, client };
}

// 国土调查[地类编码（耕地 01、园地 02）、权属性质、坐落类型]、林业[林种]
function seedLand(backend: MockBackend) {
  const land = backend.addCategory('国土调查');
  const forest = backend.addCategory('林业');
  const landCode = backend.addDictionary(land, '地类编码');
  backend.addDictionary(land, '权属性质');
  backend.addDictionary(land, '坐落类型');
  backend.addDictionary(forest, '林种');
  backend.addItem(landCode, '耕地', '01', 1);
  backend.addItem(landCode, '园地', '02', 2);
}

const button = (root: ParentNode | null | undefined, name: string) =>
  [...(root?.querySelectorAll('button') ?? [])].find(
    item => item.textContent?.trim() === name || item.getAttribute('aria-label') === name
  );

const openDialog = () =>
  [...document.querySelectorAll<HTMLElement>('.el-overlay')].find(overlay => overlay.style.display !== 'none');

function fieldInput(root: ParentNode | null | undefined, label: string) {
  return [...(root?.querySelectorAll<HTMLElement>('.el-form-item') ?? [])]
    .find(item => item.querySelector('.el-form-item__label')?.textContent?.trim() === label)
    ?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
}

function type(root: ParentNode | null | undefined, label: string, value: string) {
  const field = required(fieldInput(root, label), `${label}输入框`);
  field.value = value;
  field.dispatchEvent(new Event('input'));
  field.dispatchEvent(new Event('change'));
}

async function click(root: ParentNode | null | undefined, name: string) {
  required(button(root, name), `按钮${name}`).click();
  await flushPromises();
}

const treeNode = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('.el-tree-node')].find(
    item => item.querySelector(':scope > .el-tree-node__content [title]')?.textContent === name
  );

const treeNames = () =>
  [...document.querySelectorAll('.el-tree-node__content [title]')].map(node => node.textContent);

const current = () => document.querySelector('.el-tree-node.is-current > .el-tree-node__content [title]')?.textContent;

const tableRows = () =>
  [...document.querySelectorAll<HTMLElement>('.el-table__body tr')].filter(row => row.style.display !== 'none');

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

const itemNames = () => rows().map(row => row[1]);

const headings = () =>
  [...document.querySelectorAll('h2, h3')]
    .filter(title => !title.closest('.el-overlay'))
    .map(title => title.textContent?.trim());

const navColumn = () =>
  required(document.querySelector('.el-tree')?.closest<HTMLElement>('[class*="_navColumn_"]'), '导航列');

const isExpanded = (name: string) => treeNode(name)?.classList.contains('is-expanded') ?? null;

function press(name: string, key: string, isComposing = false) {
  required(treeNode(name), name).dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true }));
}

const searchValue = () => document.querySelector<HTMLInputElement>('input[aria-label="搜索字典"]')?.value;

async function search(value: string) {
  const input = required(document.querySelector<HTMLInputElement>('input[aria-label="搜索字典"]'), '搜索框');
  input.value = value;
  input.dispatchEvent(new Event('input'));
  if (value.trim() !== '') {
    await new Promise(resolve => setTimeout(resolve, 340));
  }
  await settle();
}

// 选文件：给隐藏的文件输入框放上文件再发 change
function chooseFile(name: string, content = '表格') {
  const input = required(
    document.querySelector<HTMLInputElement>('input[type="file"][aria-label="导入字典的 Excel 文件"]'),
    '导入的文件输入框'
  );
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([content], name)] });
  input.dispatchEvent(new Event('change'));
}

describe('字典项管理', () => {
  it('分类行尾的导入：选文件后按分类 ID 上传，导入中转圈、不能再点；成功提示并刷新树和字典项', async () => {
    const { backend } = await mountAt({}, seedLand);
    const success = vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    const picker = required(
      document.querySelector<HTMLInputElement>('input[type="file"][aria-label="导入字典的 Excel 文件"]'),
      '导入的文件输入框'
    );
    expect(picker.accept).toBe('.xlsx,.xls');
    const pick = vi.spyOn(picker, 'click').mockImplementation(() => undefined);
    let release: (() => void) | undefined;
    backend.state.holdImport = new Promise(resolve => {
      release = resolve;
    });

    // 右边看着林业的"林种"
    required(treeNode('林种')?.querySelector<HTMLElement>('.el-tree-node__content'), '林种').click();
    await settle();
    expect(itemNames()).toEqual([]);

    await click(document, '导入到林业');
    expect(pick).toHaveBeenCalledTimes(1);
    // 点导入不会展开收起分类
    expect(isExpanded('林业')).toBe(true);
    chooseFile('林种.xlsx');
    await vi.waitFor(() => expect(backend.imports).toHaveLength(1));
    const forest = required(backend.categories.find(category => category.name === '林业'), '林业').id;
    expect(backend.imports).toEqual([{ categoryId: forest, multipart: true }]);
    expect(button(document, '导入到林业')?.getAttribute('aria-disabled')).toBe('true');
    // 导入中操作一直显示：鼠标在选择文件窗口里已经离开这一行
    expect(required(treeNode('林业'), '林业').querySelector('[class*="_open_"]')).not.toBeNull();
    await click(document, '导入到林业');
    expect(pick).toHaveBeenCalledTimes(1);

    release?.();
    await settle();
    expect(success).toHaveBeenCalledWith('导入成功');
    expect(treeNames()).toContain('导入字典');
    expect(itemNames()).toEqual(['已有字典的导入项']);
    expect(button(document, '导入到林业')?.getAttribute('aria-disabled')).toBeNull();
    expect(required(treeNode('林业'), '林业').querySelector('[class*="_open_"]')).toBeNull();
  });

  it('往空分类导入期间不能删除这个分类', async () => {
    const { backend } = await mountAt({}, seeded => {
      seedLand(seeded);
      seeded.addCategory('水利');
    });
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
    const confirm = vi.spyOn(ElMessageBox, 'confirm');
    let release: (() => void) | undefined;
    backend.state.holdImport = new Promise(resolve => {
      release = resolve;
    });
    expect(button(document, '删除水利')?.disabled).toBe(false);

    await click(document, '导入到水利');
    chooseFile('水利.xlsx');
    await vi.waitFor(() => expect(backend.imports).toHaveLength(1));
    expect(button(document, '删除水利')?.disabled).toBe(true);
    await click(document, '删除水利');
    expect(confirm).not.toHaveBeenCalled();

    release?.();
    await settle();
    // 导入了字典，不再是空分类，删除按钮不显示
    expect(button(document, '删除水利')).toBeUndefined();
  });

  it('导入到收起的分类：成功后展开它；结果不明（网络中断）时提示刷新核对', async () => {
    const { backend } = await mountAt({}, seedLand);
    const error = vi.spyOn(ElMessage, 'error').mockReturnValue({ close: () => undefined });
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
    required(treeNode('林业')?.querySelector<HTMLElement>('.el-tree-node__content'), '林业').click();
    await settle();
    expect(isExpanded('林业')).toBe(false);

    backend.state.breakImport = true;
    await click(document, '导入到林业');
    chooseFile('林种.xlsx');
    await settle();
    expect(error).toHaveBeenLastCalledWith('导入结果未确认，请刷新后核对');
    expect(isExpanded('林业')).toBe(false);

    backend.state.breakImport = false;
    await click(document, '导入到林业');
    chooseFile('林种.xlsx');
    await settle();
    expect(isExpanded('林业')).toBe(true);
    expect(treeNames()).toContain('导入字典');
  });

  it('导入：不是 Excel 的文件不上传；后端失败时提示原因', async () => {
    const { backend } = await mountAt({}, seedLand);
    const error = vi.spyOn(ElMessage, 'error').mockReturnValue({ close: () => undefined });
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);

    await click(document, '导入到国土调查');
    chooseFile('地类.csv');
    await settle();
    expect(backend.imports).toEqual([]);
    expect(error).toHaveBeenLastCalledWith('请选择 .xlsx 或 .xls 文件');

    backend.state.failWrite = true;
    await click(document, '导入到国土调查');
    chooseFile('地类.xls');
    await settle();
    expect(backend.imports).toHaveLength(1);
    expect(error).toHaveBeenLastCalledWith('表头不正确');
  });

  it('没有分类时：一张"字典项管理"面板，只有"暂无字典分类"和新增分类；侧栏当前项是字典项管理', async () => {
    await mountAt();

    expect(headings()).toEqual(['系统管理', '字典项管理']);
    expect(document.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('字典项管理');
    expect(document.body.textContent).toContain('暂无字典分类');
    expect(document.querySelector('.el-tree')).toBeNull();
    expect(button(document, '新增分类')?.classList.contains('el-button--primary')).toBe(true);
  });

  it('分类树加载失败时错误提示放在顶部（不居中、不冒充空状态）；重试成功后正常加载', async () => {
    const { backend } = await mountAt({}, api => {
      seedLand(api);
      api.state.failTree = true;
    });

    const alert = required(document.querySelector<HTMLElement>('.el-alert'), '错误提示');
    expect(alert.textContent).toContain('字典分类加载失败');
    expect(alert.closest('[class*="_state_"]')).toBeNull();
    const notice = required(alert.closest<HTMLElement>('[class*="_notice_"]'), '顶部错误区');
    expect(notice.parentElement?.className).toMatch(/_panelBody_/);
    expect(notice.previousElementSibling).toBeNull();
    expect(document.body.textContent).not.toContain('暂无字典分类');

    backend.state.failTree = false;
    await click(document, '重试');
    await settle();
    expect(treeNames()).toEqual(['国土调查', '地类编码', '权属性质', '坐落类型', '林业', '林种']);
  });

  it('新增分类、再在分类下新增字典：新字典直接选中、地址带上 dict；字典行没有新增按钮', async () => {
    const { router, backend } = await mountAt();

    await click(document, '新增分类');
    type(openDialog(), '分类名称', ' 国土调查 ');
    await click(openDialog(), '保存');
    await settle();
    expect(treeNames()).toEqual(['国土调查']);
    expect(document.body.textContent).toContain('暂无字典');

    await click(document, '在国土调查新增字典');
    expect(openDialog()?.querySelector('.el-select')?.textContent).toContain('国土调查');
    type(openDialog(), '字典名称', '地类编码');
    await click(openDialog(), '保存');
    await settle();

    const id = backend.dictionaryId('地类编码');
    expect(router.currentRoute.value.query).toEqual({ dict: id });
    expect(treeNames()).toEqual(['国土调查', '地类编码']);
    expect(current()).toBe('地类编码');
    expect(headings()).toEqual(['系统管理', '字典项管理', '地类编码']);
    expect(document.body.textContent).toContain('国土调查 · 0 项');
    expect(button(document, '在地类编码新增字典')).toBeUndefined();
    expect(button(document, '重命名地类编码')).toBeDefined();
    expect(button(document, '删除地类编码')).toBeDefined();
  });

  it('新增字典可以改所属分类；仅同级判重（允许跨分类与父子重名且准确选中新节点）；写接口失败保留弹窗并显示原因', async () => {
    const { router, backend } = await mountAt({}, seedLand);
    await click(document, '在国土调查新增字典');
    // 同级（国土调查下）已有「地类编码」，同级重名拦下
    type(openDialog(), '字典名称', '地类编码');
    await click(openDialog(), '保存');
    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('已有同名字典')
    );

    // 切换到另一个分类「林业」：允许跨分类重名（与国土调查下的「地类编码」同名），并且选中新创建的林业字典
    const select = required(openDialog()?.querySelector<HTMLElement>('.el-select__wrapper'), '所属分类');
    select.click();
    await flushPromises();
    required(
      [...document.querySelectorAll<HTMLElement>('.el-select-dropdown__item')].find(item => item.textContent === '林业'),
      '林业选项'
    ).click();
    backend.state.failWrite = true;
    await click(openDialog(), '保存');
    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('新增失败')
    );

    backend.state.failWrite = false;
    await click(openDialog(), '保存');
    await settle();
    const forest = required(backend.categories.find(item => item.name === '林业'), '林业');
    const addedInForest = required(forest.children?.find(item => item.name === '地类编码'), '林业下的地类编码');
    expect(router.currentRoute.value.query).toEqual({ dict: addedInForest.id });
    expect(document.body.textContent).toContain('林业 · 0 项');

    // 允许父子重名：在「林业」下新增同名子字典「林业」
    await click(document, '在林业新增字典');
    type(openDialog(), '字典名称', '林业');
    await click(openDialog(), '保存');
    await settle();
    expect(forest.children?.map(item => item.name)).toContain('林业');

    // 顶层同级重名分类仍不允许
    await click(document, '新增分类');
    type(openDialog(), '分类名称', '国土调查');
    await click(openDialog(), '保存');
    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('已有同名分类')
    );
  });

  it('没带 dict 时选第一个字典；字典项按排序显示，代码重复拦截，修改排序后重新排列，删除要确认', async () => {
    const { router, backend } = await mountAt({}, seedLand);
    expect(router.currentRoute.value.query).toEqual({ dict: backend.dictionaryId('地类编码') });
    expect(headings()).toEqual(['系统管理', '字典项管理', '地类编码']);
    expect(document.body.textContent).toContain('国土调查 · 2 项');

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
    await settle();
    expect(rows()).toEqual([
      ['一级', '耕地', '01', '1', '', '修改添加子项删除'],
      ['一级', '园地', '02', '2', '', '修改添加子项删除'],
      ['一级', '水田', '0101', '3', '一级类下的二级类', '修改添加子项删除']
    ]);
    expect(document.body.textContent).toContain('国土调查 · 3 项');

    await click(tableRow('耕地'), '修改');
    type(openDialog(), '排序', '9');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(rows().map(row => row[1])).toEqual(['园地', '水田', '耕地']));

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    await click(tableRow('园地'), '删除');
    await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(rows().map(row => row[1])).toEqual(['水田', '耕地']);
  });

  it('字典项代码非必填：无必填星号、留空以 dm: null 多次保存不触发后端判重；空代码行禁用「添加子项」，补填与清空正常', async () => {
    const { backend } = await mountAt({}, seedLand);

    await click(document, '新增字典项');
    const dialog = required(openDialog(), '新增字典项弹窗');
    const formItem = (label: string) =>
      required(
        [...dialog.querySelectorAll<HTMLElement>('.el-form-item')].find(
          item => item.querySelector('.el-form-item__label')?.textContent?.trim() === label
        ),
        `${label}表单项`
      );
    expect(formItem('名称').classList.contains('is-required')).toBe(true);
    expect(formItem('代码').classList.contains('is-required')).toBe(false);
    expect(formItem('排序').classList.contains('is-required')).toBe(true);

    // 留空代码可直接保存，且向后端提交 dm: null
    type(dialog, '名称', 'PD');
    await click(dialog, '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await settle();
    expect(backend.items.find(item => item.mc === 'PD')?.dm).toBeNull();

    // 再次新增并留空（含纯空白）同样提交 dm: null，不会触发后端「同一分类下代码已存在：」
    await click(document, '新增字典项');
    type(openDialog(), '名称', 'PD2');
    type(openDialog(), '代码', '   ');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await settle();
    expect(backend.items.find(item => item.mc === 'PD2')?.dm).toBeNull();

    expect(rows().slice(-2)).toEqual([
      ['一级', 'PD', '', '3', '', '修改添加子项删除'],
      ['一级', 'PD2', '', '4', '', '修改添加子项删除']
    ]);
    expect(required(button(tableRow('PD'), '添加子项'), 'PD 的添加子项').disabled).toBe(true);
    expect(required(button(tableRow('PD2'), '添加子项'), 'PD2 的添加子项').disabled).toBe(true);

    // 修改补填非空代码后，重码仍拦截，填新代码保存后恢复可添加子项
    await click(tableRow('PD'), '修改');
    type(openDialog(), '代码', '01');
    await click(openDialog(), '保存');
    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('代码已被其他字典项使用')
    );
    type(openDialog(), '代码', 'PD_CODE');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await settle();
    expect(required(button(tableRow('PD'), '添加子项'), 'PD 的添加子项').disabled).toBe(false);

    // 修改时把代码清空回空白也提交 dm: null，与另一条空代码项 PD2 不冲突
    await click(tableRow('PD'), '修改');
    type(openDialog(), '代码', '   ');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await settle();
    expect(backend.items.find(item => item.mc === 'PD')?.dm).toBeNull();
    expect(required(button(tableRow('PD'), '添加子项'), 'PD 的添加子项').disabled).toBe(true);
  });

  it('字典项按 pdm 组成最多三级树：层级标签、展开箭头在名称列、三级置灰；添加子项传上级代码 pdm', async () => {
    const { backend } = await mountAt({}, api => {
      seedLand(api);
      const landCode = api.dictionaryId('地类编码');
      api.addItem(landCode, '水浇地', '0102', 2, '', '01');
      api.addItem(landCode, '渠灌地', '010201', 1, '末级', '0102');
      api.addItem(landCode, '水田', '0101', 1, '', '01');
    });

    expect(rows().map(row => row.slice(0, 2))).toEqual([
      ['一级', '耕地'],
      ['二级', '水田'],
      ['二级', '水浇地'],
      ['三级', '渠灌地'],
      ['一级', '园地']
    ]);
    const expandIcon = required(tableRow('耕地').querySelector('.el-table__expand-icon'), '耕地的展开箭头');
    expect(expandIcon.closest('td')).toBe(tableRow('耕地').querySelectorAll('td')[1]);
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
    await settle();
    expect(backend.items.find(item => item.dm === '010102')?.pdm).toBe('0101');
    expect(rows().map(row => row.slice(0, 4))).toEqual([
      ['一级', '耕地', '01', '1'],
      ['二级', '水田', '0101', '1'],
      ['三级', '望天田', '010102', '1'],
      ['二级', '水浇地', '0102', '2'],
      ['三级', '渠灌地', '010201', '1'],
      ['一级', '园地', '02', '2']
    ]);
    expect(addChild('望天田').disabled).toBe(true);
  });

  it('在收起的字典项下添加子项时展开它；换字典再回来全部展开', async () => {
    const { backend, router } = await mountAt({}, api => {
      seedLand(api);
      api.addItem(api.dictionaryId('地类编码'), '水田', '0101', 1, '', '01');
    });
    const landCode = backend.dictionaryId('地类编码');
    const expandIcon = (name: string) =>
      required(tableRow(name).querySelector<HTMLElement>('.el-table__expand-icon'), `${name}的展开箭头`);

    expandIcon('耕地').click();
    await flushPromises();
    expect(itemNames()).toEqual(['耕地', '园地']);

    await click(tableRow('耕地'), '添加子项');
    type(openDialog(), '名称', '水浇地');
    type(openDialog(), '代码', '0102');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await settle();
    expect(itemNames()).toEqual(['耕地', '水田', '水浇地', '园地']);

    expandIcon('耕地').click();
    await flushPromises();
    await router.replace({ query: { dict: backend.dictionaryId('权属性质') } });
    await settle();
    await router.replace({ query: { dict: landCode } });
    await settle();
    expect(itemNames()).toEqual(['耕地', '水田', '水浇地', '园地']);
  });

  it('有下级的字典项禁止删除，修改时允许编辑代码但不可清空；孤立项不可改成与上级代码相同；逐级删子项后可删父项', async () => {
    const { backend } = await mountAt({}, api => {
      seedLand(api);
      const landCode = api.dictionaryId('地类编码');
      api.addItem(landCode, '水浇地', '0102', 1, '', '01');
      api.addItem(landCode, '渠灌地', '010201', 1, '', '0102');
      api.addItem(landCode, '孤立项', '9901', 3, '', '99');
    });
    const removeButton = (name: string) => required(button(tableRow(name), '删除'), `${name}的删除按钮`);
    expect(['耕地', '水浇地', '渠灌地', '园地'].map(name => removeButton(name).disabled)).toEqual([
      true,
      true,
      false,
      false
    ]);

    const codeFormItem = () =>
      required(
        [...(openDialog()?.querySelectorAll<HTMLElement>('.el-form-item') ?? [])].find(
          item => item.querySelector('.el-form-item__label')?.textContent?.trim() === '代码'
        ),
        '代码表单项'
      );

    // 有子项的行编辑时名称与代码均可修改，但代码不可清空（避免破坏子项 pdm 关联）
    await click(tableRow('耕地'), '修改');
    expect(required(fieldInput(openDialog(), '名称'), '名称输入').disabled).toBe(false);
    expect(required(fieldInput(openDialog(), '代码'), '代码输入').disabled).toBe(false);
    expect(codeFormItem().classList.contains('is-required')).toBe(true);
    type(openDialog(), '代码', '   ');
    await click(openDialog(), '保存');
    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('存在子项时代码不能为空')
    );
    expect(backend.items.find(item => item.mc === '耕地')?.dm).toBe('01');
    await click(openDialog(), '取消');

    // 无子项的行编辑时代码仍为非必填
    await click(tableRow('园地'), '修改');
    expect(required(fieldInput(openDialog(), '代码'), '代码输入').disabled).toBe(false);
    expect(codeFormItem().classList.contains('is-required')).toBe(false);
    await click(openDialog(), '取消');

    // 上级不存在的孤立项也不能把自身代码改成与上级代码 pdm 相同
    await click(tableRow('孤立项'), '修改');
    type(openDialog(), '代码', '99');
    await click(openDialog(), '保存');
    await vi.waitFor(() =>
      expect(openDialog()?.querySelector('.el-form-item__error')?.textContent?.trim()).toBe('代码不能与上级代码相同')
    );
    expect(backend.items.find(item => item.mc === '孤立项')?.dm).toBe('9901');
    await click(openDialog(), '取消');

    // 叶子父项下可添加留空代码的子项（dm: null, pdm: '01'），二级空代码行禁用「添加子项」且可直接删除
    await click(tableRow('耕地'), '添加子项');
    type(openDialog(), '名称', '无码子项');
    await click(openDialog(), '保存');
    await vi.waitFor(() => expect(openDialog()).toBeUndefined());
    await settle();
    expect(backend.items.find(item => item.mc === '无码子项')).toMatchObject({ dm: null, pdm: '01' });
    expect(required(button(tableRow('无码子项'), '添加子项'), '无码子项的添加子项').disabled).toBe(true);

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    await click(tableRow('无码子项'), '删除');
    await settle();
    await click(tableRow('渠灌地'), '删除');
    await settle();
    const [message] = required(confirm.mock.calls[1], '确认框');
    const container = document.createElement('div');
    render(message as VNode, container);
    expect(container.textContent?.trim()).toBe('确定删除字典项「渠灌地」吗？删除后不能恢复。');
    expect(removeButton('水浇地').disabled).toBe(false);

    await click(tableRow('水浇地'), '删除');
    await settle();
    expect(removeButton('耕地').disabled).toBe(false);

    await click(tableRow('耕地'), '删除');
    await settle();
    expect(rows().map(row => row[1])).toEqual(['园地', '孤立项']);
  });

  it('地址里的字典不存在时选第一个字典；有下级分类隐藏删除，有字典项的字典展示后端拒删原因，删空后可删分类', async () => {
    const { router, backend } = await mountAt({ dict: 'missing' }, seedLand);
    expect(router.currentRoute.value.query).toEqual({ dict: backend.dictionaryId('地类编码') });
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    const errorToast = vi.spyOn(ElMessage, 'error');

    // 有下级字典的分类不显示删除按钮
    expect(button(document, '删除国土调查')).toBeUndefined();
    expect(button(document, '删除林业')).toBeUndefined();

    // 地类编码下有字典项：删除被后端拒绝并提示原因
    await click(document, '删除地类编码');
    await settle();
    expect(errorToast).toHaveBeenCalledWith('该分类下存在字典项，无法删除');
    expect(treeNames()).toContain('地类编码');

    // 切到空字典权属性质并删除，选中同分类相邻的坐落类型
    required(treeNode('权属性质')?.querySelector<HTMLElement>('.el-tree-node__content'), '权属性质').click();
    await settle();
    await click(document, '删除权属性质');
    expect(confirm.mock.calls.at(-1)?.[1]).toBe('删除字典');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: backend.dictionaryId('坐落类型') });
    expect(current()).toBe('坐落类型');

    await click(document, '删除坐落类型');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: backend.dictionaryId('地类编码') });

    // 删除地类编码的两个字典项后再删字典，此时国土调查变空出现删除按钮
    await click(tableRow('耕地'), '删除');
    await settle();
    await click(tableRow('园地'), '删除');
    await settle();
    await click(document, '删除地类编码');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: backend.dictionaryId('林种') });
    expect(button(document, '删除国土调查')).toBeDefined();

    await click(document, '删除国土调查');
    await settle();
    await click(document, '删除林种');
    await settle();
    await click(document, '删除林业');
    await settle();
    expect(router.currentRoute.value.query).toEqual({});
    expect(document.body.textContent).toContain('暂无字典分类');
  });

  it('字典项尚未加载完成或加载失败时禁用「新增字典项」，加载成功后恢复可点', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { backend } = await mountAt({}, api => {
      seedLand(api);
      api.state.holdItems = gate;
    });

    const addButton = required(button(document, '新增字典项'), '新增字典项按钮');
    expect(addButton.disabled).toBe(true);
    addButton.click();
    await flushPromises();
    expect(openDialog()).toBeUndefined();

    backend.state.failItems = true;
    release();
    await vi.waitFor(() => expect(document.body.textContent).toContain('字典项加载失败'));
    expect(addButton.disabled).toBe(true);

    backend.state.holdItems = null;
    backend.state.failItems = false;
    await click(document, '重试');
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(addButton.disabled).toBe(false);
  });

  it('搜索防抖合并连续输入且首次加载中不闪现"无匹配字典"，搜索失败也不误标为"无匹配字典"', async () => {
    const { backend } = await mountAt({}, seedLand);
    backend.keywords.length = 0;

    let release!: () => void;
    backend.state.holdSearch = new Promise<void>(resolve => {
      release = resolve;
    });

    const input = required(document.querySelector<HTMLInputElement>('input[aria-label="搜索字典"]'), '搜索框');
    for (const prefix of ['土', '土地', '土地资', '土地资源']) {
      input.value = prefix;
      input.dispatchEvent(new Event('input'));
    }
    await flushPromises();
    // 连续输入期间尚未触发后端搜索，且不闪现"无匹配字典"
    expect(backend.keywords).toEqual([]);
    expect(document.body.textContent).not.toContain('无匹配字典');

    // 防抖窗口到期后只发送最后一次关键词，请求未返回前仍用全量树占位、不显示"无匹配字典"
    await vi.waitFor(() => expect(backend.keywords).toEqual(['土地资源']), { timeout: 1000 });
    expect(document.body.textContent).not.toContain('无匹配字典');
    expect(treeNames()).toEqual(['国土调查', '地类编码', '权属性质', '坐落类型', '林业', '林种']);

    // 首次请求返回空结果后才显示"无匹配字典"
    release();
    await vi.waitFor(() => expect(document.body.textContent).toContain('无匹配字典'));

    // 搜索失败时展示顶部错误提示，不显示"无匹配字典"
    backend.state.holdSearch = null;
    backend.state.failSearch = true;
    input.value = '失败词';
    input.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('搜索失败'), { timeout: 1000 });
    expect(document.body.textContent).not.toContain('无匹配字典');

    // 清空搜索词立即恢复全量树，不需要等防抖
    backend.state.failSearch = false;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(treeNames()).toEqual(['国土调查', '地类编码', '权属性质', '坐落类型', '林业', '林种']);
  });

  it('搜索直连后端 /zd-category/tree?keyword=：命中结果展示，无结果写"无匹配字典"，清空恢复全量', async () => {
    const { backend } = await mountAt({}, seedLand);
    await search('林');
    expect(backend.keywords).toContain('林');
    expect(treeNames()).toEqual(['林业', '林种']);
    await search('土地');
    expect(treeNames()).toEqual([]);
    expect(document.body.textContent).toContain('无匹配字典');
    await search('权属');
    expect(treeNames()).toEqual(['国土调查', '权属性质']);
    expect(current()).toBeUndefined();
    expect(headings()).toContain('地类编码');
    await search('');
    expect(treeNames()).toEqual(['国土调查', '地类编码', '权属性质', '坐落类型', '林业', '林种']);
    expect(current()).toBe('地类编码');
  });

  it('单栏：没选字典不自动选；选了只有字典项、焦点到返回；返回后搜索还在、焦点落回这一行', async () => {
    const { router, backend } = await mountAt({}, seedLand, 800);
    expect(router.currentRoute.value.query).toEqual({});
    expect(document.querySelector('.el-table')).toBeNull();

    await search('权属');
    press('权属性质', 'Enter');
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: backend.dictionaryId('权属性质') });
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

  it('宽度变化与键盘交互：变宽自动选第一个；回车选字典、空格折叠分类、左键回分类', async () => {
    const { router, backend, resize } = await mountAt({}, seedLand, 800);
    expect(router.currentRoute.value.query).toEqual({});
    resize(1200);
    await settle();
    expect(router.currentRoute.value.query).toEqual({ dict: backend.dictionaryId('地类编码') });

    press('林业', ' ');
    await flushPromises();
    expect(isExpanded('林业')).toBe(false);
    press('坐落类型', 'ArrowLeft');
    await settle();
    expect(document.activeElement).toBe(treeNode('国土调查'));
    expect(document.querySelectorAll('.el-tree-node[tabindex="0"]')).toHaveLength(1);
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

  it('从资源管理跳入时在标题右侧显示「返回查询配置」，切字典保留、点击返回带恢复标记；直接进入或切到他页不显示', async () => {
    const sampleContext = {
      list: {
        directoryId: 'topic-1-1',
        filterForm: { name: '记录', year: '2024' },
        appliedFilters: { name: '记录', year: '2024' },
        pageNum: 2,
        pageSize: 10,
        total: 11
      },
      target: { id: 'row-21', name: '耕地后备资源记录21', year: 2024 }
    };

    // 直接进入：不展示返回查询配置
    const direct = await mountAt({}, seedLand);
    expect(button(document, '返回查询配置')).toBeUndefined();
    direct.wrapper.unmount();

    // 从查询配置跳入：展示返回查询配置，切换字典仍保留，点击返回跳转资源管理并保留 pendingRestore
    const fromConfig = await mountAt({}, seedLand, 1200, () => {
      useResourceReturnStore().save(sampleContext);
    });
    const returnStore = useResourceReturnStore();
    expect(button(document, '返回查询配置')).toBeDefined();
    required(treeNode('权属性质')?.querySelector<HTMLElement>('.el-tree-node__content'), '权属性质').click();
    await settle();
    expect(button(document, '返回查询配置')).toBeDefined();

    await click(document, '返回查询配置');
    await settle();
    expect(fromConfig.router.currentRoute.value.name).toBe(RouteName.resourceManagement);
    expect(returnStore.pendingRestore).toBe(true);
    expect(returnStore.consumeRestore()).toEqual(sampleContext);
    expect(returnStore.context).toBeNull();
    fromConfig.wrapper.unmount();

    // 未点返回而切到其他页面：清空来源上下文，避免再次进入残留按钮
    const abandoned = await mountAt({}, seedLand, 1200, () => {
      useResourceReturnStore().save(sampleContext);
    });
    const abandonedStore = useResourceReturnStore();
    await abandoned.router.push({ name: RouteName.fileManagement });
    await settle();
    expect(abandonedStore.context).toBeNull();
    expect(abandonedStore.pendingRestore).toBe(false);
    await abandoned.router.push({ name: RouteName.systemManagementDictionaries });
    await settle();
    expect(button(document, '返回查询配置')).toBeUndefined();
  });
});
