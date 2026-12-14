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
      {
        code: 'sdzy',
        name: '湿地资源',
        children: [{ code: 'sdzy_zz', name: '沼泽', resource: '湿地资源' }]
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

const checkbox = (name: string) =>
  required(row(name).querySelector<HTMLElement>('.el-checkbox'), `${name}的复选框`);

const isIndeterminate = (name: string) =>
  row(name).querySelector('.el-checkbox__input')?.classList.contains('is-indeterminate') ?? false;

const isChecked = (name: string) => treeItem(name).classList.contains('is-checked');

const count = () => dialog().querySelector('[class*="count"]')?.textContent;

describe('调入资源弹窗', () => {
  it('显示调到哪里；含资源的父级目录与资源均带复选框，没有资源的目录不显示', async () => {
    backend();
    await openDialog();
    expect(dialog().textContent).toContain('基础库 / 土地资源');
    expect(['基础库', '水资源', '湿地资源', '河流'].map(name => checkbox(name) !== null)).toEqual([
      true,
      true,
      true,
      true
    ]);
    expect(dialog().textContent).not.toContain('海洋资源');
    // 节点不用 disabled，照常能用键盘到达
    expect(treeItem('水资源').classList.contains('is-focusable')).toBe(true);
    expect(button('确定').disabled).toBe(true);
  });

  it('父级复选框支持快捷全选/取消全选与半选联动，键盘空格可切换，提交仅传资源 code', async () => {
    const api = backend();
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    await openDialog();
    // 默认只展开第一条路径
    expect(['基础库', '水资源', '湿地资源'].map(name => treeItem(name).classList.contains('is-expanded'))).toEqual([true, true, false]);
    row('湿地资源').click();
    await flushPromises();

    // 勾选单个资源：父级与顶层进入半选态
    row('河流').click();
    await flushPromises();
    expect(count()).toBe('已选 1 项');
    expect(isChecked('河流')).toBe(true);
    expect(isIndeterminate('水资源')).toBe(true);
    expect(isIndeterminate('基础库')).toBe(true);

    // 点半选态的「水资源」复选框：全选其下全部 3 项，基础库仍半选（湿地资源未选）
    checkbox('水资源').click();
    await flushPromises();
    expect(count()).toBe('已选 3 项');
    expect(['水资源', '河流', '湖泊', '水库'].map(isChecked)).toEqual([true, true, true, true]);
    expect(isIndeterminate('水资源')).toBe(false);
    expect(isIndeterminate('基础库')).toBe(true);

    // 点「基础库」复选框：全选全部 4 项
    checkbox('基础库').click();
    await flushPromises();
    expect(count()).toBe('已选 4 项');
    expect(['基础库', '水资源', '湿地资源', '沼泽'].map(isChecked)).toEqual([true, true, true, true]);

    // 键盘在「水资源」上按空格取消全选其下 3 项，只留「沼泽」，基础库回半选
    treeItem('水资源').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
    await flushPromises();
    expect(count()).toBe('已选 1 项');
    expect(isChecked('水资源')).toBe(false);
    expect(isIndeterminate('水资源')).toBe(false);
    expect(isIndeterminate('基础库')).toBe(true);
    expect(checked()).toEqual(['湿地资源', '沼泽']);

    // 再点「水资源」复选框全选其下 3 项并提交，确认只提交资源 code，不含目录 key
    checkbox('水资源').click();
    await flushPromises();
    expect(count()).toBe('已选 4 项');
    button('确定').click();
    await vi.waitFor(() => expect(api.codes).toHaveLength(1));
    expect((api.codes[0] ?? '').split(',').toSorted()).toEqual(['sdzy_zz', 'szy_hl', 'szy_hp', 'szy_sk']);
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

  it('筛选后勾选父级目录只切换可见匹配资源，不会连带勾上被隐藏的资源', async () => {
    const api = backend();
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    await openDialog();
    const input = required(dialog().querySelector<HTMLInputElement>('input[aria-label="筛选资源"]'), '筛选框');
    input.value = '河';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(['河流', '湖泊', '水库', '水资源'].map(visible)).toEqual([true, false, false, true]);

    // 勾选父级「水资源」：只勾上可见的「河流」，不勾隐藏的「湖泊」「水库」
    checkbox('水资源').click();
    await flushPromises();
    expect(count()).toBe('已选 1 项');
    expect(isChecked('河流')).toBe(true);
    expect(isChecked('湖泊')).toBe(false);
    expect(isChecked('水库')).toBe(false);

    // 再次点击「水资源」复选框（尽管因隐藏项呈半选态）：取消可见项「河流」
    checkbox('水资源').click();
    await flushPromises();
    expect(count()).toBe('已选 0 项');
    expect(isChecked('河流')).toBe(false);

    // 再点一次勾选并提交，确认只提交可见的 szy_hl
    checkbox('水资源').click();
    await flushPromises();
    button('确定').click();
    await vi.waitFor(() => expect(api.codes).toEqual(['szy_hl']));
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
    checkbox('水资源').click();
    await flushPromises();
    expect(checked()).toEqual(['河流', '湖泊']);
    expect(isIndeterminate('水资源')).toBe(true);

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

  it('包含「未分类」（resource 为 null）时正常加载展示，支持筛选、父级全选和勾选调入', async () => {
    const api = backend();
    server.use(
      mock.get('/backend/resource-management/select/tree', () =>
        HttpResponse.json({
          code: 200,
          data: [
            {
              id: 'unknown',
              code: 'unknown',
              name: '未分类',
              children: [
                { code: 'spec_bhfw', geoType: null, resource: null, name: 'BHFW', resourceName: null, yearList: [null] },
                { code: 'spec_btqy', geoType: null, resource: null, name: 'BTQY', resourceName: null, yearList: [null] }
              ]
            },
            ...TREE
          ]
        })
      )
    );
    vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => undefined });
    await openDialog();

    expect(dialog().textContent).not.toContain('资源加载失败');
    expect(['未分类', 'BHFW', 'BTQY'].map(name => checkbox(name) !== null)).toEqual([true, true, true]);

    // 筛选小写「bhfw」时同样匹配大写「BHFW」，「未分类」和「BHFW」可见、「BTQY」隐藏，点「未分类」仅勾选可见项
    const input = required(dialog().querySelector<HTMLInputElement>('input[aria-label="筛选资源"]'), '筛选框');
    input.value = 'bhfw';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(['未分类', 'BHFW', 'BTQY'].map(visible)).toEqual([true, true, false]);
    checkbox('未分类').click();
    await flushPromises();
    expect(count()).toBe('已选 1 项');
    expect(isChecked('BHFW')).toBe(true);
    expect(isChecked('BTQY')).toBe(false);

    // 清空筛选后「未分类」呈半选态，再点「未分类」复选框全选其下全部资源并提交，仅传资源 code
    input.value = '';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(isIndeterminate('未分类')).toBe(true);
    checkbox('未分类').click();
    await flushPromises();
    expect(count()).toBe('已选 2 项');
    expect(['未分类', 'BHFW', 'BTQY'].map(isChecked)).toEqual([true, true, true]);
    button('确定').click();
    await vi.waitFor(() => expect(api.codes).toHaveLength(1));
    expect((api.codes[0] ?? '').split(',').toSorted()).toEqual(['spec_bhfw', 'spec_btqy']);
  });
});
