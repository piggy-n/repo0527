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

// 资源条数的请求可以挂起，用来检查删除前查条数期间的操作
function backend() {
  const deleted: string[] = [];
  let countGate: Promise<void> | undefined;
  let releaseCount: (() => void) | undefined;
  server.use(
    mock.post('/backend/resource-management/layer/page', async ({ request }) => {
      const params = await request.json() as { resource: string; pageNum: number; pageSize: number };
      await countGate;
      return HttpResponse.json(resourcePageResponse({ ...params, total: params.resource === '变更调查' ? 26 : 0 }));
    }),
    mock.post('/backend/resource-management/menu/delete', ({ request }) => {
      deleted.push(new URL(request.url).searchParams.get('id') ?? '');
      return HttpResponse.json({ code: 200, data: true });
    }),
    mock.get('/backend/resource-center/tree', () => HttpResponse.json({ code: 200, data: tree() }))
  );
  return {
    deleted,
    holdCount: () => {
      countGate = new Promise<void>(resolve => {
        releaseCount = resolve;
      });
    },
    releaseCount: () => releaseCount?.()
  };
}

/** 和页面一样：选中由外面持有，面板发出 select 后才换 */
function mountPanel(options: { maintenanceDisabled?: boolean } = {}) {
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

// 随上级勾上、锁住的复选框（节点的 class 是 is-check-locked）
const locked = (name: string) => node(name).classList.contains('is-check-locked');

const checkbox = (name: string) =>
  required(content(name).querySelector<HTMLInputElement>('input[type="checkbox"]'), `${name}的复选框`);

const button = (label: string) =>
  required(document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`), `按钮${label}`);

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
  });

  it('勾目录节点时下级跟着勾上并禁用，计数只数最上层；之前单独勾的下级并进来；清空', async () => {
    backend();
    mountPanel();
    await flushPromises();
    expect(document.body.textContent).not.toContain('已选');

    checkbox('变更调查').click();
    await flushPromises();
    expect(document.body.textContent).toContain('已选 1 项');

    checkbox('土地资源').click();
    await flushPromises();
    expect(document.body.textContent).toContain('已选 1 项');
    expect(['变更调查', '城市细化监测'].map(name => [checkbox(name).checked, locked(name)])).toEqual([
      [true, true],
      [true, true]
    ]);
    // 锁住的点了不变
    checkbox('城市细化监测').click();
    await flushPromises();
    expect(checkbox('城市细化监测').checked).toBe(true);

    // 取消上级时，随它勾上的下级一起取消
    checkbox('土地资源').click();
    await flushPromises();
    expect(['变更调查', '城市细化监测'].map(name => [checkbox(name).checked, locked(name)])).toEqual([
      [false, false],
      [false, false]
    ]);
    expect(document.body.textContent).not.toContain('已选');
    checkbox('土地资源').click();
    await flushPromises();

    checkbox('三区三线').click();
    await flushPromises();
    expect(document.body.textContent).toContain('已选 2 项');

    required([...document.querySelectorAll('button')].find(item => item.textContent?.trim() === '清空'), '清空').click();
    await flushPromises();
    expect(document.body.textContent).not.toContain('已选');
    expect(checkbox('土地资源').checked).toBe(false);
    expect(locked('变更调查')).toBe(false);
  });

  it('每个节点都有新增下级、编辑、删除；有下级的目录节点不能删，有资源的资源节点删除时提示', async () => {
    const api = backend();
    mountPanel();
    await flushPromises();
    expect(button('在变更调查新增下级').disabled).toBe(false);
    expect(button('编辑基础库').disabled).toBe(false);
    // 禁用的原因也在读屏名称里
    expect(button('删除基础库，先删除下级目录').disabled).toBe(true);
    expect(button('删除土地资源，先删除下级目录').disabled).toBe(true);

    const warning = vi.spyOn(ElMessage, 'warning').mockReturnValue({ close: () => undefined });
    button('删除变更调查').click();
    await vi.waitFor(() => expect(warning).toHaveBeenCalledWith('「变更调查」有 26 条资源，不能删除'));

    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    button('删除海洋资源').click();
    await vi.waitFor(() => expect(api.deleted).toEqual(['ocean']));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('编辑详情等维护禁用时：新增目录、行操作、复选框都不能用', async () => {
    backend();
    mountPanel({ maintenanceDisabled: true });
    await flushPromises();
    const add = required(
      [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === '新增目录'),
      '新增目录'
    );
    expect(add.disabled).toBe(true);
    expect(button('编辑海洋资源').disabled).toBe(true);
    // 复选框锁住但节点照常能用键盘到达：不用节点的 disabled
    expect(document.querySelector('.el-tree')?.classList.contains('tree-checkbox-locked')).toBe(true);
    expect(node('海洋资源').classList.contains('is-focusable')).toBe(true);
    checkbox('海洋资源').click();
    await flushPromises();
    expect(checkbox('海洋资源').checked).toBe(false);
    expect(document.body.textContent).not.toContain('已选');
  });

  it('删除前查资源条数期间：再点删除不会再开一次，其他维护入口不能用；卸载后不弹确认框', async () => {
    const api = backend();
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockReturnValue(new Promise<MessageBoxData>(() => undefined));
    const { wrapper } = mountPanel();
    await flushPromises();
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
    await flushPromises();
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
