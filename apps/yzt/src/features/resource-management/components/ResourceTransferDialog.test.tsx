import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { ElMessage } from 'element-plus';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { createPinia, setActivePinia } from 'pinia';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import { required } from '@/shared/testing/required';
import type { TransferDirectory } from '../api';
import { useResourceTransfer } from '../composables/useResourceTransfer';
import type { DirectoryLocation } from '../directory-tree';
import { ResourceTransferDialog } from './ResourceTransferDialog';

const server = setupServer();
const clients: QueryClient[] = [];
const releases = new Set<() => void>();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  releases.forEach(release => release());
  releases.clear();
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  localStorage.clear();
});
afterAll(() => server.close());

const TREE: TransferDirectory[] = [
  {
    code: null,
    name: '基础库',
    children: [
      {
        code: 'szy',
        name: '水资源',
        children: [
          { code: 'szy_hl', name: '河流', resource: '水资源' },
          { code: 'szy_hp', name: '湖泊', resource: '水资源' },
          { code: 'szy_sk', name: '水库', resource: '水资源' }
        ]
      },
      { code: 'hyzy', name: '海洋资源', children: [] }
    ]
  }
];

// 目标：基础库 / 土地资源
const TARGET: DirectoryLocation = {
  node: { id: 'land', name: '土地资源', children: null },
  ancestors: [{ id: 'base', name: '基础库' }]
};

function backend() {
  const state = { hold: false, fail: false };
  const codes: (string | null)[] = [];
  server.use(
    mock.get('/backend/resource-management/select/tree', () => HttpResponse.json({ code: 200, data: TREE })),
    mock.post('/backend/resource-management/select/resource', async ({ request }) => {
      codes.push(new URLSearchParams(await request.text()).get('codes'));
      if (state.hold) {
        await new Promise<void>(resolve => releases.add(resolve));
      }
      return HttpResponse.json(state.fail ? { code: 500, msg: '调入失败' } : { code: 200, data: {} });
    })
  );
  return { state, codes };
}

async function openDialog() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3_600_000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  let owner: ReturnType<typeof useResourceTransfer> | undefined;
  mount(
    defineComponent(() => {
      const transfer = useResourceTransfer();
      owner = transfer;
      return () => <ResourceTransferDialog owner={transfer} />;
    }),
    { attachTo: document.body, global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  const transfer = required(owner, '调入资源的拥有者');
  transfer.open(TARGET);
  await vi.waitFor(() => expect(document.querySelector('.el-dialog .el-tree-node')).not.toBeNull());
  await flushPromises();
  return transfer;
}

const dialog = () => required(document.querySelector<HTMLElement>('.el-dialog'), '调入资源弹窗');

const row = (name: string) =>
  required(
    [...dialog().querySelectorAll<HTMLElement>('.el-tree-node__content')].find(item => item.textContent?.trim() === name),
    `${name}这一行`
  );

const treeItem = (name: string) => required(row(name).parentElement, `${name}的节点`);

const button = (text: string) =>
  required(
    [...dialog().querySelectorAll('button')].find(item => item.textContent?.trim() === text),
    `「${text}」按钮`
  );

// 筛选后还显示着的节点（Element 用 display: none 藏起不匹配的）
const visible = (name: string) => treeItem(name).style.display !== 'none';

const checked = () =>
  [...dialog().querySelectorAll('.el-tree-node.is-checked > .el-tree-node__content')].map(item => item.textContent?.trim());

const count = () => dialog().querySelector('[class*="count"]')?.textContent;

describe('调入资源弹窗', () => {
  it('显示调到哪里；只有资源带复选框，没有资源的目录不显示', async () => {
    backend();
    await openDialog();
    expect(dialog().textContent).toContain('基础库 / 土地资源');
    expect(['基础库', '水资源'].map(name => treeItem(name).classList.contains('is-check-hidden'))).toEqual([true, true]);
    expect(treeItem('河流').classList.contains('is-check-hidden')).toBe(false);
    expect(dialog().textContent).not.toContain('海洋资源');
    // 目录不用节点的 disabled，照常能用键盘到达
    expect(treeItem('水资源').classList.contains('is-focusable')).toBe(true);
    expect(button('确定').disabled).toBe(true);
  });

  it('点资源行勾选，计数跟着变；键盘在目录上按空格不会勾上目录', async () => {
    backend();
    await openDialog();
    row('河流').click();
    row('水库').click();
    await flushPromises();
    expect(checked()).toEqual(['河流', '水库']);
    expect(count()).toBe('已选 2 项');
    expect(button('确定').disabled).toBe(false);

    treeItem('水资源').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    await flushPromises();
    expect(checked()).toEqual(['河流', '水库']);
    expect(count()).toBe('已选 2 项');

    row('河流').click();
    await flushPromises();
    expect(checked()).toEqual(['水库']);
  });

  it('按资源名称筛选，勾选不受影响；没有匹配时说明', async () => {
    backend();
    await openDialog();
    row('河流').click();
    const input = required(dialog().querySelector<HTMLInputElement>('input[aria-label="筛选资源"]'), '筛选框');
    input.value = '湖';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(['湖泊', '河流', '水资源'].map(visible)).toEqual([true, false, true]);
    input.value = '没有这个';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(dialog().textContent).toContain('没有匹配的资源');
    expect(count()).toBe('已选 1 项');
  });

  it('提交中锁住复选框、不能取消；成功后提示调入数量并关闭', async () => {
    const api = backend();
    const transfer = await openDialog();
    const success = vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    row('河流').click();
    row('湖泊').click();
    await flushPromises();
    api.state.hold = true;
    button('确定').click();
    await vi.waitFor(() => expect(api.codes).toEqual(['szy_hl,szy_hp']));
    await flushPromises();
    expect(dialog().querySelector('.el-tree')?.classList.contains('tree-checkbox-locked')).toBe(true);
    expect(button('取消').disabled).toBe(true);
    row('水库').click();
    await flushPromises();
    expect(checked()).toEqual(['河流', '湖泊']);

    releases.forEach(release => release());
    await vi.waitFor(() => expect(transfer.target.value).toBeNull());
    expect(success).toHaveBeenCalledWith('已调入 2 项资源');
  });

  it('失败时弹窗和勾选都留着，显示原因', async () => {
    const api = backend();
    const transfer = await openDialog();
    const success = vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    row('河流').click();
    await flushPromises();
    api.state.fail = true;
    button('确定').click();
    await vi.waitFor(() => expect(dialog().textContent).toContain('调入失败'));
    expect(transfer.target.value).not.toBeNull();
    expect(checked()).toEqual(['河流']);
    expect(success).not.toHaveBeenCalled();
  });
});
