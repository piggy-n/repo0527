import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { MxSplitLayout } from '@mx/ui';
import { ElMessage, ElMessageBox, type MessageBoxData } from 'element-plus';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { createPinia, setActivePinia } from 'pinia';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import { required } from '@/shared/testing/required';
import type { ResourceDirectory } from '../api';
import { resourcePageResponse } from '../test-data';
import { ResourceDirectoryPanel } from './ResourceDirectoryPanel';

const server = setupServer();
const clients: QueryClient[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});
afterAll(() => server.close());

// 基础库 → 土地资源 → 变更调查（26 条）、城市细化监测；基础库 → 海洋资源；顶层的三区三线
function tree(): ResourceDirectory[] {
  return [
    {
      id: 'base',
      name: '基础库',
      children: [
        {
          id: 'land',
          name: '土地资源',
          children: [
            { id: 'change', name: '变更调查' },
            { id: 'urban', name: '城市细化监测' }
          ]
        },
        { id: 'ocean', name: '海洋资源' }
      ]
    },
    { id: 'three', name: '三区三线' }
  ];
}

// 资源条数按目录 ID（change 26 条，其余没有），请求可以挂起、可以按目录 ID 失败；调入资源后目标有了资源
function backend() {
  const deleted: string[] = [];
  const renamed: unknown[] = [];
  const transfers: (string | null)[] = [];
  const totals = new Map([['change', 26]]);
  const failing = new Set<string>();
  const requested: string[] = [];
  let countGate: Promise<void> | undefined;
  let releaseCount: (() => void) | undefined;
  server.use(
    mock.get('/backend/resource-management/resource/tree', ({ request }) => {
      const id = new URL(request.url).searchParams.get('id') ?? '';
      requested.push(`resources:${id}`);
      const data = id === 'change' ? [{ code: 'bgdc_dltb', name: '地类图斑' }, { code: 'bgdc_cjdcq', name: '村级调查区' }] : [];
      return HttpResponse.json({ code: 200, data });
    }),
    mock.post('/backend/resource-management/menu/edit', async ({ request }) => {
      renamed.push(await request.json());
      return HttpResponse.json({ code: 200, data: true });
    }),
    mock.post('/backend/resource-management/layer/page', async ({ request }) => {
      const params = await request.json() as { resource: string; pageNum: number; pageSize: number };
      requested.push(params.resource);
      await countGate;
      if (failing.has(params.resource)) {
        return HttpResponse.json({ code: 500, msg: '查询失败' });
      }
      return HttpResponse.json(resourcePageResponse({ ...params, total: totals.get(params.resource) ?? 0 }));
    }),
    mock.post('/backend/resource-management/menu/delete', ({ request }) => {
      deleted.push(new URL(request.url).searchParams.get('id') ?? '');
      return HttpResponse.json({ code: 200, data: true });
    }),
    mock.get('/backend/resource-center/tree', () => HttpResponse.json({ code: 200, data: tree() })),
    mock.get('/backend/resource-management/select/tree', () =>
      HttpResponse.json({
        code: 200,
        data: [{ code: 'szy', name: '水资源', children: [{ code: 'szy_hl', name: '河流', resource: '水资源' }] }]
      })),
    mock.post('/backend/resource-management/select/resource', async ({ request }) => {
      const id = new URLSearchParams(await request.text()).get('id');
      transfers.push(id);
      if (id) {
        totals.set(id, 1);
      }
      return HttpResponse.json({ code: 200, data: {} });
    })
  );
  return {
    deleted,
    renamed,
    transfers,
    totals,
    requested,
    failing,
    holdCount: () => {
      countGate = new Promise<void>(resolve => {
        releaseCount = resolve;
      });
    },
    releaseCount: () => releaseCount?.()
  };
}

/** 和页面一样：选中由外面持有，面板发出 select 后才换 */
function mountPanel(options: { maintenanceDisabled?: boolean; sample?: boolean } = {}) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3_600_000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  const selected = ref('ocean');
  const nodes = ref(tree());
  const selections: string[] = [];
  const wrapper = mount(
    defineComponent(() => () =>
      h(MxSplitLayout, { asideLabel: '资源目录' }, {
        aside: () =>
          h(ResourceDirectoryPanel, {
            nodes: nodes.value,
            selected: selected.value,
            maintenanceDisabled: options.maintenanceDisabled ?? false,
            sample: options.sample ?? false,
            onSelect: (id: string) => {
              selections.push(id);
              selected.value = id;
            }
          }),
        default: () => null
      })),
    {
      global: {
        plugins: [pinia, [VueQueryPlugin, { queryClient: client }]],
        // 弹窗互斥要等 ElDialog 的 closed（离场动画结束），默认的 transition 存根不发
        stubs: { transition: false }
      },
      attachTo: document.body
    }
  );
  return { wrapper, selected, selections, nodes };
}

const content = (name: string) =>
  required(
    [...document.querySelectorAll<HTMLElement>('.el-tree-node__content')].find(
      item => item.textContent?.trim() === name
    ),
    `节点${name}`
  );

async function toggle(name: string) {
  content(name).click();
  await flushPromises();
}

const node = (name: string) => required(content(name).parentElement, `节点${name}的外层`);

const expanded = () => ['基础库', '土地资源'].map(name => node(name).classList.contains('is-expanded'));

const button = (label: string) =>
  required(document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`), `按钮${label}`);

const current = () => document.querySelector('.el-tree-node.is-current > .el-tree-node__content')?.textContent?.trim();

// 显示着的弹窗（关着的 ElDialog 留在 DOM 里、外层 display: none）
const shownDialog = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('.el-dialog')].find(
    dialog =>
      dialog.querySelector('.el-dialog__header')?.textContent?.includes(title) &&
      dialog.closest<HTMLElement>('.el-overlay')?.style.display !== 'none'
  );

const settings = () => required(shownDialog('目录设置'), '目录设置弹窗');

const dialogButton = (dialog: HTMLElement, text: string) =>
  required(
    [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text),
    `按钮${text}`
  );

// 目录卡片的三个按钮能不能点
const settingsActions = () =>
  Object.fromEntries(['调入资源', '新增下级', '删除'].map(text => [text, !dialogButton(settings(), text).disabled]));

async function openSettings(name: string) {
  button(`设置${name}`).click();
  await vi.waitFor(() => expect(settings().textContent).toContain(name));
}

async function closeSettings() {
  required(settings().querySelector<HTMLButtonElement>('.el-dialog__headerbtn'), '关闭').click();
  await vi.waitFor(() => expect(shownDialog('目录设置')).toBeUndefined());
}

const rowIcon = (name: string) => content(name).querySelector('[class*="_row_"] > svg');

describe('资源目录面板', () => {
  it('默认只展开选中节点所在的路径；换选中时展开它的上级，用户收起的在换数据后照旧', async () => {
    backend();
    const { selected, nodes } = mountPanel();
    await flushPromises();
    expect(expanded()).toEqual([true, false]);

    selected.value = 'change';
    await flushPromises();
    expect(expanded()).toEqual([true, true]);

    await toggle('土地资源');
    nodes.value = tree();
    await flushPromises();
    expect(expanded()).toEqual([true, false]);
    expect(current()).toBe('变更调查');
  });

  it('第三级的资源节点能选中，高亮跟着外面的选中走；点目录节点不选中，高亮留在原处', async () => {
    backend();
    const { selections } = mountPanel();
    await flushPromises();
    await toggle('土地资源');
    expect(current()).toBe('海洋资源');

    content('城市细化监测').click();
    await flushPromises();
    expect(selections).toEqual(['urban']);
    expect(current()).toBe('城市细化监测');

    content('土地资源').click();
    await flushPromises();
    expect(selections).toEqual(['urban']);
    expect(current()).toBe('城市细化监测');
    expect(node('土地资源').classList.contains('is-expanded')).toBe(false);

    // 收起上级时，下面展开着的目录节点不会把它又撑开
    content('土地资源').click();
    await flushPromises();
    content('基础库').click();
    await flushPromises();
    expect(['基础库', '土地资源'].map(name => node(name).classList.contains('is-expanded'))).toEqual([false, true]);
    expect(selections).toEqual(['urban']);
  });

  it('搜索目录（用户 2026-12-11）：实时过滤，名称匹配的节点连同上级、下级留下并展开；清空后回到搜索前的展开', async () => {
    backend();
    mountPanel();
    await flushPromises();
    const input = required(document.querySelector<HTMLInputElement>('input[aria-label="搜索目录"]'), '搜索框');
    const shown = (name: string) => node(name).style.display !== 'none';
    expect(node('土地资源').classList.contains('is-expanded')).toBe(false);

    input.value = '城市';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(['基础库', '土地资源', '城市细化监测'].map(shown)).toEqual([true, true, true]);
    expect(['变更调查', '海洋资源', '三区三线'].map(shown)).toEqual([false, false, false]);
    expect(node('土地资源').classList.contains('is-expanded')).toBe(true);

    // 匹配的目录下面的都留下
    input.value = '土地';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(['土地资源', '变更调查', '城市细化监测'].map(shown)).toEqual([true, true, true]);
    expect(shown('海洋资源')).toBe(false);

    input.value = '没有这个';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(document.querySelector('.el-tree__empty-text')?.textContent).toBe('没有匹配的目录');

    input.value = '';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(['基础库', '海洋资源', '三区三线'].map(shown)).toEqual([true, true, true]);
    expect(node('土地资源').classList.contains('is-expanded')).toBe(false);
  });

  it('搜索态下新增不命中当前搜索词的目录时自动清空搜索，避免新目录立即被隐藏', async () => {
    backend();
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    const { nodes } = mountPanel();
    await flushPromises();
    server.use(
      mock.post('/backend/resource-management/menu/add', async ({ request }) => {
        const body = (await request.json()) as { name: string };
        nodes.value = [...nodes.value, { id: 'added-1', name: body.name }];
        return HttpResponse.json({ code: 200, data: true });
      })
    );

    const search = required(document.querySelector<HTMLInputElement>('input[aria-label="搜索目录"]'), '搜索框');
    search.value = '城市';
    search.dispatchEvent(new Event('input'));
    await flushPromises();

    // 点击“新增目录”，输入不命中“城市”的名称并保存
    const addBtn = required(
      [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === '新增目录'),
      '新增目录按钮'
    );
    addBtn.click();
    await flushPromises();
    const nameInput = required(document.querySelector<HTMLInputElement>('input[placeholder="请输入目录名称"]'), '目录名称输入框');
    nameInput.value = '测试新目录';
    nameInput.dispatchEvent(new Event('input'));
    await flushPromises();
    const saveBtn = required(
      [...document.querySelectorAll<HTMLButtonElement>('.el-dialog button')].find(item => item.textContent?.trim() === '保存'),
      '保存按钮'
    );
    saveBtn.click();
    await vi.waitFor(() => expect(search.value).toBe(''));
    await flushPromises();
    expect(node('测试新目录').style.display).not.toBe('none');
  });

  it('节点名称前都没有图标；每行行尾只有一个设置', async () => {
    backend();
    mountPanel();
    await flushPromises();
    await toggle('土地资源');
    const names = ['基础库', '土地资源', '变更调查', '城市细化监测', '海洋资源', '三区三线'];
    expect(names.map(rowIcon)).toEqual(names.map(() => null));
    for (const name of ['基础库', '变更调查', '三区三线']) {
      expect([...content(name).querySelectorAll('button[aria-label]')].map(item => item.getAttribute('aria-label')))
        .toEqual([`设置${name}`]);
    }
  });

  it('设置里做不了的置灰：目录节点不能调入、不能删；有资源的不能删，列出资源；新增下级总能点', async () => {
    const api = backend();
    api.totals.set('three', 5);
    mountPanel();
    await flushPromises();
    await toggle('土地资源');

    await openSettings('基础库');
    expect(settingsActions()).toEqual({ 调入资源: false, 新增下级: true, 删除: false });
    expect(settings().querySelector('[aria-label="资源"]')).toBeNull();
    expect(settings().textContent).toContain('顶层目录');
    await closeSettings();

    await openSettings('变更调查');
    // 条数读到之前删除先置灰，读到有资源仍置灰；新增下级一直能点
    expect(settingsActions()).toEqual({ 调入资源: true, 新增下级: true, 删除: false });
    await vi.waitFor(() => expect(settings().textContent).toContain('村级调查区'));
    await vi.waitFor(() => expect(api.requested).toContain('change'));
    await flushPromises();
    expect(settingsActions()).toEqual({ 调入资源: true, 新增下级: true, 删除: false });
    expect(settings().textContent).toContain('基础库 / 土地资源');
    await closeSettings();

    await openSettings('海洋资源');
    await vi.waitFor(() => expect(settingsActions()).toEqual({ 调入资源: true, 新增下级: true, 删除: true }));
    await closeSettings();

    await openSettings('三区三线');
    await vi.waitFor(() => expect(api.requested).toContain('three'));
    await flushPromises();
    expect(settingsActions()).toEqual({ 调入资源: true, 新增下级: true, 删除: false });
  });

  it('设置里删除：先关设置再确认；取消后回到设置，删除成功后不回', async () => {
    const api = backend();
    // 弹确认框时设置已经关了（不叠两层）
    const settingsAtConfirm: boolean[] = [];
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockImplementationOnce(() => {
      settingsAtConfirm.push(shownDialog('目录设置') !== undefined);
      return Promise.reject(new Error('cancel'));
    });
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    mountPanel();
    await flushPromises();
    await openSettings('海洋资源');
    await vi.waitFor(() => expect(settingsActions().删除).toBe(true));

    dialogButton(settings(), '删除').click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(settingsAtConfirm).toEqual([false]);
    await vi.waitFor(() => expect(settings().textContent).toContain('海洋资源'));
    expect(api.deleted).toEqual([]);

    confirm.mockResolvedValueOnce('confirm' as MessageBoxData);
    dialogButton(settings(), '删除').click();
    await vi.waitFor(() => expect(api.deleted).toEqual(['ocean']));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(shownDialog('目录设置')).toBeUndefined();
  });

  it('设置里新增下级：先关设置再开新增弹窗，取消后回到设置', async () => {
    backend();
    mountPanel();
    await flushPromises();
    await openSettings('基础库');
    dialogButton(settings(), '新增下级').click();
    const add = await vi.waitFor(() => required(shownDialog('新增下级目录'), '新增下级目录弹窗'));
    expect(shownDialog('目录设置')).toBeUndefined();
    expect(add.textContent).toContain('基础库');
    dialogButton(add, '取消').click();
    await vi.waitFor(() => expect(settings().textContent).toContain('基础库'));
    expect(shownDialog('新增下级目录')).toBeUndefined();
  });

  it('有资源的资源节点也能新增下级：新增弹窗不再查条数、不拦下', async () => {
    const api = backend();
    mountPanel();
    await flushPromises();
    await toggle('土地资源');
    await openSettings('变更调查');
    await vi.waitFor(() => expect(api.requested).toContain('change'));
    const counted = api.requested.length;
    dialogButton(settings(), '新增下级').click();
    const add = await vi.waitFor(() => required(shownDialog('新增下级目录'), '新增下级目录弹窗'));
    await flushPromises();
    expect(add.textContent).not.toContain('条资源');
    expect(api.requested).toHaveLength(counted);
  });

  it('设置里调入资源：先关设置再开调入，调入后选中这个节点、回到设置', async () => {
    const api = backend();
    const { selections } = mountPanel();
    await flushPromises();
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    await openSettings('三区三线');
    dialogButton(settings(), '调入资源').click();
    const transfer = await vi.waitFor(() => required(shownDialog('调入资源'), '调入资源弹窗'));
    await vi.waitFor(() => expect(transfer.textContent).toContain('河流'));
    required(
      [...transfer.querySelectorAll<HTMLElement>('.el-tree-node__content')].find(
        item => item.textContent?.trim() === '河流'
      ),
      '河流这一行'
    ).click();
    await flushPromises();
    dialogButton(transfer, '确定').click();
    await vi.waitFor(() => expect(selections).toEqual(['three']));
    expect(api.transfers).toEqual(['three']);
    await vi.waitFor(() => expect(settings().textContent).toContain('三区三线'));
  });

  it('设置里就地改目录名称：回车提交，Esc 放弃', async () => {
    const api = backend();
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    mountPanel();
    await flushPromises();
    await openSettings('海洋资源');
    button('编辑海洋资源的名称').click();
    const input = await vi.waitFor(() =>
      required(settings().querySelector<HTMLInputElement>('input[aria-label="目录名称"]'), '名称输入框'));
    input.value = '海洋';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() => expect(api.renamed).toEqual([{ id: 'ocean', name: '海洋' }]));

    await vi.waitFor(() => expect(settings().querySelector('input[aria-label="目录名称"]')).toBeNull());
    button('编辑海洋资源的名称').click();
    const again = await vi.waitFor(() =>
      required(settings().querySelector<HTMLInputElement>('input[aria-label="目录名称"]'), '名称输入框'));
    again.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(settings().querySelector('input[aria-label="目录名称"]')).toBeNull());
    expect(api.renamed).toHaveLength(1);
    expect(shownDialog('目录设置')).toBeDefined();
  });

  it('就地改名保存中不能关设置（没有叉、Esc 不关）；失败后留在输入框里，关掉以后新增目录照常能用', async () => {
    backend();
    // 第一次写入挂起，由用例决定什么时候失败；之后的写入直接失败
    let fail: (() => void) | undefined;
    let edits = 0;
    server.use(
      mock.post('/backend/resource-management/menu/edit', async () => {
        edits++;
        if (edits === 1) {
          await new Promise<void>(resolve => (fail = resolve));
        }
        return HttpResponse.json({ code: 500, msg: '系统异常', success: false, data: null });
      })
    );
    mountPanel();
    await flushPromises();
    await openSettings('海洋资源');
    button('编辑海洋资源的名称').click();
    const input = await vi.waitFor(() =>
      required(settings().querySelector<HTMLInputElement>('input[aria-label="目录名称"]'), '名称输入框'));
    input.value = '海洋';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() => expect(fail).toBeDefined());

    expect(settings().querySelector('.el-dialog__headerbtn')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    await flushPromises();
    expect(shownDialog('目录设置')).toBeDefined();

    fail?.();
    await vi.waitFor(() => expect(settings().textContent).toContain('系统异常'));
    await closeSettings();
    await vi.waitFor(() => expect(button('设置海洋资源').disabled).toBe(false));
  });

  it('编辑查询配置等维护禁用时：新增目录、设置都不能用，节点照常能用键盘到达；目录树没有复选框', async () => {
    backend();
    mountPanel({ maintenanceDisabled: true });
    await flushPromises();
    const add = required(
      [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === '新增目录'),
      '新增目录'
    );
    expect(add.disabled).toBe(true);
    expect(button('设置海洋资源').disabled).toBe(true);
    expect(node('海洋资源').classList.contains('is-focusable')).toBe(true);
    expect(document.querySelector('.el-tree input[type="checkbox"]')).toBeNull();
  });

  it('组件样例：打开设置不读条数和资源（不发请求），资源节点按没有资源算', async () => {
    const api = backend();
    mountPanel({ sample: true });
    await flushPromises();
    await toggle('土地资源');
    await openSettings('变更调查');
    await flushPromises();
    expect(settingsActions()).toEqual({ 调入资源: true, 新增下级: true, 删除: true });
    expect(api.requested).toEqual([]);
  });

  it('删除前查资源条数期间卸载：不再弹确认框', async () => {
    const api = backend();
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockReturnValue(new Promise<MessageBoxData>(() => undefined));
    const { wrapper } = mountPanel();
    await flushPromises();
    await openSettings('海洋资源');
    await vi.waitFor(() => expect(settingsActions().删除).toBe(true));
    api.holdCount();
    dialogButton(settings(), '删除').click();
    await vi.waitFor(() => expect(shownDialog('目录设置')).toBeUndefined());
    await flushPromises();
    wrapper.unmount();
    api.releaseCount();
    await new Promise(resolve => setTimeout(resolve, 0));
    await flushPromises();
    expect(confirm).not.toHaveBeenCalled();
  });
});
