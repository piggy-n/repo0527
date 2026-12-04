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
import { resourceManagementKeys } from '../queries';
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
  const transfers: (string | null)[] = [];
  const totals = new Map([['change', 26]]);
  const failing = new Set<string>();
  const requested: string[] = [];
  let countGate: Promise<void> | undefined;
  let releaseCount: (() => void) | undefined;
  server.use(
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
function mountPanel(options: { maintenanceDisabled?: boolean; skipCounts?: boolean } = {}) {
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
            skipCounts: options.skipCounts ?? false,
            onSelect: (id: string) => {
              selections.push(id);
              selected.value = id;
            }
          }),
        default: () => null
      })),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] }, attachTo: document.body }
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

const node = (name: string) => required(content(name).parentElement, `节点${name}的外层`);

const button = (label: string) =>
  required(document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`), `按钮${label}`);

// 一行的行尾操作，读屏名称去掉节点名称（"在X新增下级""调入资源到X"）
const actions = (name: string) =>
  [...content(name).querySelectorAll('button[aria-label]')].map(item =>
    (item.getAttribute('aria-label') ?? '').replace(name, '').replace(/^在|到$/g, ''));

const current = () => document.querySelector('.el-tree-node.is-current > .el-tree-node__content')?.textContent?.trim();

describe('资源目录面板', () => {
  it('第三级的资源节点能选中，高亮跟着外面的选中走；点目录节点不选中，高亮留在原处', async () => {
    backend();
    const { selections } = mountPanel();
    await flushPromises();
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
    // 仅末级资源节点统一显示前置图标，有下级的目录节点不显示图标
    const rowIcon = (name: string) => content(name).querySelector('[class*="_row_"] > svg');
    expect(['基础库', '土地资源'].map(rowIcon)).toEqual([null, null]);
    const leafIcons = ['变更调查', '城市细化监测', '海洋资源', '三区三线'].map(name => required(rowIcon(name), `${name}图标`));
    expect(new Set(leafIcons.map(icon => icon.innerHTML)).size).toBe(1);
  });

  it('做不了的操作不显示：目录节点不能删、不能调入资源；有资源的资源节点不能删、不能新增下级；空的资源节点都有', async () => {
    const api = backend();
    mountPanel();
    await vi.waitFor(() => expect(actions('海洋资源')).toEqual(['新增下级', '调入资源', '编辑', '删除']));
    expect(actions('基础库')).toEqual(['新增下级', '编辑']);
    expect(actions('土地资源')).toEqual(['新增下级', '编辑']);
    // 有资源的要等条数读到再看：读的期间这两个也不显示
    const client = required(clients.at(-1), '查询客户端');
    await vi.waitFor(() => expect(client.getQueryData(resourceManagementKeys.count('change'))).toBe(26));
    await flushPromises();
    expect(api.requested).toEqual(expect.arrayContaining(['change', 'urban', 'ocean', 'three']));
    expect(actions('变更调查')).toEqual(['调入资源', '编辑']);
    expect(actions('城市细化监测')).toEqual(['新增下级', '调入资源', '编辑', '删除']);

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    button('删除海洋资源').click();
    await vi.waitFor(() => expect(api.deleted).toEqual(['ocean']));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('资源条数还在读时资源节点先不显示新增下级、删除；读失败时显示，点了以后再查，查到有资源时随即不显示', async () => {
    const api = backend();
    api.holdCount();
    api.failing.add('three');
    mountPanel();
    await flushPromises();
    expect(actions('海洋资源')).toEqual(['调入资源', '编辑']);
    expect(actions('基础库')).toEqual(['新增下级', '编辑']);
    api.releaseCount();
    await vi.waitFor(() => expect(actions('海洋资源')).toEqual(['新增下级', '调入资源', '编辑', '删除']));
    expect(actions('三区三线')).toEqual(['新增下级', '调入资源', '编辑', '删除']);
    const warning = vi.spyOn(ElMessage, 'warning').mockReturnValue({ close: () => undefined });
    button('删除三区三线').click();
    await vi.waitFor(() => expect(warning).toHaveBeenCalledWith('资源条数查询失败，请重试'));
    expect(actions('三区三线')).toEqual(['新增下级', '调入资源', '编辑', '删除']);

    // 点了以后查到有资源：条数写回缓存，删除、新增下级随即不显示，不留一个点了就报错的按钮
    api.failing.delete('three');
    api.totals.set('three', 5);
    button('删除三区三线').click();
    await vi.waitFor(() => expect(warning).toHaveBeenLastCalledWith('「三区三线」有 5 条资源，不能删除'));
    await vi.waitFor(() => expect(actions('三区三线')).toEqual(['调入资源', '编辑']));
    expect(api.deleted).toEqual([]);
  });

  it('资源节点行尾的调入资源：调到这一行，成功后选中它，行尾按新的条数变', async () => {
    const api = backend();
    const { selections } = mountPanel();
    await vi.waitFor(() => expect(actions('三区三线')).toEqual(['新增下级', '调入资源', '编辑', '删除']));
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    button('调入资源到三区三线').click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('河流'));
    expect(document.body.textContent).toContain('调入到');
    required(
      [...document.querySelectorAll<HTMLElement>('.el-dialog .el-tree-node__content')].find(
        item => item.textContent?.trim() === '河流'
      ),
      '河流这一行'
    ).click();
    await flushPromises();
    required(
      [...document.querySelectorAll<HTMLButtonElement>('.el-dialog button')].find(item => item.textContent?.trim() === '确定'),
      '确定'
    ).click();
    await vi.waitFor(() => expect(selections).toEqual(['three']));
    expect(api.transfers).toEqual(['three']);
    await vi.waitFor(() => expect(actions('三区三线')).toEqual(['调入资源', '编辑']));
  });

  it('编辑查询配置等维护禁用时：新增目录、行操作都不能用，节点照常能用键盘到达；目录树没有复选框', async () => {
    backend();
    mountPanel({ maintenanceDisabled: true });
    await flushPromises();
    const add = required(
      [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === '新增目录'),
      '新增目录'
    );
    expect(add.disabled).toBe(true);
    expect(button('编辑海洋资源').disabled).toBe(true);
    expect(node('海洋资源').classList.contains('is-focusable')).toBe(true);
    // 目录树没有复选框：后端只支持调整资源的归属目录，在资源节点行尾调入
    expect(document.querySelector('.el-tree input[type="checkbox"]')).toBeNull();
  });

  it('组件样例不读资源条数：不发请求，资源节点按没有资源显示', async () => {
    const api = backend();
    mountPanel({ skipCounts: true });
    await flushPromises();
    expect(actions('变更调查')).toEqual(['新增下级', '调入资源', '编辑', '删除']);
    expect(actions('土地资源')).toEqual(['新增下级', '编辑']);
    expect(api.requested).toEqual([]);
  });

  it('删除前查资源条数期间：再点删除不会再开一次，其他维护入口不能用；卸载后不弹确认框', async () => {
    const api = backend();
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockReturnValue(new Promise<MessageBoxData>(() => undefined));
    const { wrapper } = mountPanel();
    // 删除要等条数读到、确定没有资源才出现
    await vi.waitFor(() => expect(actions('海洋资源')).toContain('删除'));
    api.holdCount();
    button('删除海洋资源').click();
    await flushPromises();
    expect(button('删除海洋资源').disabled).toBe(true);
    expect(button('编辑三区三线').disabled).toBe(true);
    button('删除海洋资源').click();
    expect(confirm).not.toHaveBeenCalled();
    api.releaseCount();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));

    wrapper.unmount();
    const second = mountPanel();
    await vi.waitFor(() => expect(actions('三区三线')).toContain('删除'));
    api.holdCount();
    button('删除三区三线').click();
    await flushPromises();
    second.wrapper.unmount();
    api.releaseCount();
    await new Promise(resolve => setTimeout(resolve, 0));
    await flushPromises();
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
