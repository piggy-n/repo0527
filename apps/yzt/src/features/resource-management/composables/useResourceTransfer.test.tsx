import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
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
import { findDirectory } from '../directory-tree';
import { resourceManagementKeys } from '../queries';
import { resourceDirectoryResponse, resourcePageResponse, resourceYearsResponse } from '../test-data';
import { useResourceList } from './useResourceList';
import { useResourceTransfer } from './useResourceTransfer';

const server = setupServer();
const clients: QueryClient[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

// 按 2026-11-30 实测的形状：目标（土地资源）已由后端去掉；气象没有资源
function transferTree(): TransferDirectory[] {
  return [
    {
      code: null,
      name: '基础库',
      children: [
        {
          code: 'szy',
          name: '水资源',
          children: [
            { code: 'szy_hl', name: '河流', resource: '水资源' },
            { code: 'szy_hp', name: '湖泊', resource: '水资源' }
          ]
        }
      ]
    },
    { code: null, name: '公共库', children: [{ code: null, name: '气象', children: [] }] }
  ];
}

interface Transfer {
  contentType: string | null;
  id: string | null;
  codes: string | null;
}

/** 可选树和调入都在 MSW 内存里，可控制失败和完成时刻 */
function backend() {
  const trees: (string | null)[] = [];
  const transfers: Transfer[] = [];
  const pages: string[] = [];
  let tree = transferTree();
  let failure = false;
  let gate: Promise<void> | undefined;
  let release: (() => void) | undefined;
  const directoryTree = resourceDirectoryResponse();
  server.use(
    mock.get('/backend/resource-center/tree', () => HttpResponse.json(directoryTree)),
    mock.get('/backend/resource-center/year/list', () => HttpResponse.json(resourceYearsResponse())),
    mock.post('/backend/resource-management/layer/page', async ({ request }) => {
      const params = await request.json() as { resource: string; pageNum: number; pageSize: number };
      pages.push(params.resource);
      const resource = findDirectory(directoryTree.data, params.resource)?.node.name ?? params.resource;
      return HttpResponse.json(resourcePageResponse({ ...params, resource }));
    }),
    mock.get('/backend/resource-management/select/tree', ({ request }) => {
      trees.push(new URL(request.url).searchParams.get('id'));
      return HttpResponse.json({ code: 200, data: tree });
    }),
    mock.post('/backend/resource-management/select/resource', async ({ request }) => {
      const contentType = request.headers.get('content-type');
      const form = new URLSearchParams(await request.text());
      transfers.push({ contentType, id: form.get('id'), codes: form.get('codes') });
      await gate;
      return HttpResponse.json(failure ? { code: 500, msg: '调入失败：资源已被占用' } : { code: 200, data: {} });
    })
  );
  return {
    trees,
    transfers,
    pages,
    setTree: (next: TransferDirectory[]) => {
      tree = next;
    },
    fail: (value: boolean) => {
      failure = value;
    },
    hold: () => {
      gate = new Promise<void>(resolve => {
        release = resolve;
      });
    },
    release: () => release?.()
  };
}

function host() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSessionStore();
  session.start({ token: createTestJwtExpiringAt(Date.now() + 3_600_000), user: { loginName: 'admin', role: Role.admin } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  let transfer!: ReturnType<typeof useResourceTransfer>;
  let list!: ReturnType<typeof useResourceList>;
  const wrapper = mount(
    defineComponent(() => {
      list = useResourceList();
      transfer = useResourceTransfer();
      return () => null;
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  return { transfer, list, wrapper, session, client };
}

async function loaded() {
  const context = host();
  await vi.waitFor(() => expect(context.list.directoryId.value).toBe('land'));
  const location = (id: string) =>
    required(findDirectory(context.list.directoryQuery.data.value ?? [], id), `目录节点${id}`);
  return { ...context, location };
}

describe('调入资源', () => {
  it('只有资源节点能作为目标；读到的树按目标核对，去掉没有资源的目录，路径从顶层到目标', async () => {
    const api = backend();
    const { transfer, location } = await loaded();
    transfer.open(location('base'));
    expect(transfer.target.value).toBeNull();

    transfer.open(location('land'));
    expect(transfer.target.value?.path).toBe('基础库 / 土地资源');
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    expect(api.trees).toEqual(['land']);
    expect(transfer.tree.value?.map(node => node.name)).toEqual(['基础库']);
    expect(transfer.tree.value?.[0]?.children?.[0]?.children?.map(node => node.key)).toEqual(['szy_hl', 'szy_hp']);
    expect(transfer.canSubmit.value).toBe(false);
  });

  it('勾选后按表单提交 id 和逗号连接的 code，成功后关闭并刷新列表', async () => {
    const api = backend();
    const { transfer, location } = await loaded();
    transfer.open(location('land'));
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    transfer.setManyChecked(['szy_hl', 'szy_hp', 'dir.0'], true);
    expect(transfer.selected.value).toEqual(['szy_hl', 'szy_hp']);
    transfer.setManyChecked(['szy_hl'], false);
    expect(transfer.selected.value).toEqual(['szy_hp']);
    transfer.setChecked('szy_hl', true);
    // 不在树上的 code（目录的 key、被调走的资源）不算
    transfer.setChecked('dir.0', true);
    expect(transfer.selected.value.toSorted()).toEqual(['szy_hl', 'szy_hp']);
    const pagesBefore = api.pages.length;

    expect(await transfer.submit()).toBe(2);
    expect(api.transfers).toEqual([
      { contentType: 'application/x-www-form-urlencoded;charset=utf-8', id: 'land', codes: 'szy_hp,szy_hl' }
    ]);
    expect(transfer.target.value).toBeNull();
    expect(transfer.selected.value).toEqual([]);
    // 当前列表（目标）重新读取
    expect(api.pages.slice(pagesBefore)).toContain('land');
  });

  it('失败保留弹窗和勾选，显示后端原因；提交中不能改勾选、关闭或再提交', async () => {
    const api = backend();
    const { transfer, location } = await loaded();
    transfer.open(location('land'));
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    transfer.setChecked('szy_hl', true);
    api.fail(true);
    api.hold();
    const submitting = transfer.submit();
    await vi.waitFor(() => expect(api.transfers).toHaveLength(1));
    expect(transfer.pending.value).toBe(true);
    transfer.setChecked('szy_hp', true);
    transfer.close();
    expect(await transfer.submit()).toBe(0);
    expect(transfer.selected.value).toEqual(['szy_hl']);
    expect(transfer.target.value).not.toBeNull();
    api.release();

    expect(await submitting).toBe(0);
    expect(transfer.error.value).toBe('调入失败：资源已被占用');
    expect(transfer.target.value?.path).toBe('基础库 / 土地资源');
    expect(transfer.selected.value).toEqual(['szy_hl']);
    // 改勾选时去掉上次的错误
    transfer.setChecked('szy_hp', true);
    expect(transfer.error.value).toBe('');
    expect(api.transfers).toHaveLength(1);
  });

  it('重新读到的树里没有了的资源不再算勾选', async () => {
    const api = backend();
    const { transfer, location } = await loaded();
    transfer.open(location('land'));
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    transfer.setChecked('szy_hl', true);
    transfer.setChecked('szy_hp', true);
    const next = transferTree();
    const water = required(next[0]?.children?.[0], '水资源');
    if ('children' in water) {
      water.children = water.children.slice(1);
    }
    api.setTree(next);
    await transfer.query.refetch();
    expect(transfer.selected.value).toEqual(['szy_hp']);
  });

  it('关闭后不留缓存，再打开重新读取，勾选清空', async () => {
    const api = backend();
    const { transfer, location, client } = await loaded();
    transfer.open(location('land'));
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    transfer.setChecked('szy_hl', true);
    transfer.close();
    expect(transfer.target.value).toBeNull();
    await vi.waitFor(() => expect(client.getQueryData(resourceManagementKeys.transferTree('land'))).toBeUndefined());
    transfer.open(location('land'));
    expect(transfer.selected.value).toEqual([]);
    await vi.waitFor(() => expect(api.trees).toEqual(['land', 'land']));
  });

  it.each([
    { kind: 'session', closed: true },
    { kind: 'unmount', closed: false }
  ] as const)('提交等待中 $kind 变化后不报告成功，换会话时关闭弹窗', async ({ kind, closed }) => {
    const api = backend();
    const { transfer, location, session, wrapper } = await loaded();
    transfer.open(location('land'));
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    transfer.setChecked('szy_hl', true);
    api.hold();
    const submitting = transfer.submit();
    await vi.waitFor(() => expect(api.transfers).toHaveLength(1));
    if (kind === 'session') {
      session.start({ token: createTestJwtExpiringAt(Date.now() + 7_200_000), user: { loginName: 'other', role: Role.admin } });
    } else {
      wrapper.unmount();
    }
    api.release();
    expect(await submitting).toBe(0);
    expect(transfer.error.value).toBe('');
    expect(transfer.target.value === null).toBe(closed);
  });

  it('打开后换了会话：不发调入请求，关闭弹窗', async () => {
    const api = backend();
    const { transfer, location, session } = await loaded();
    transfer.open(location('land'));
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    transfer.setChecked('szy_hl', true);
    session.start({ token: createTestJwtExpiringAt(Date.now() + 7_200_000), user: { loginName: 'other', role: Role.admin } });
    expect(await transfer.submit()).toBe(0);
    expect(api.transfers).toEqual([]);
    expect(transfer.target.value).toBeNull();
  });

  it('换会话后开启新调入提交时，旧会话提交晚到结束不会误清当前提交状态或关闭新弹窗', async () => {
    const api = backend();
    const { transfer, location, session } = await loaded();
    transfer.open(location('land'));
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    transfer.setChecked('szy_hl', true);
    api.hold();
    const first = transfer.submit();
    await vi.waitFor(() => expect(api.transfers).toHaveLength(1));

    // 切换会话后旧弹窗关闭、pending 复位，新会话可开启并提交
    session.start({ token: createTestJwtExpiringAt(Date.now() + 7_200_000), user: { loginName: 'other', role: Role.admin } });
    expect(transfer.pending.value).toBe(false);
    expect(transfer.target.value).toBeNull();

    let releaseSecond!: () => void;
    const secondGate = new Promise<void>(resolve => {
      releaseSecond = resolve;
    });
    server.use(
      mock.post('/backend/resource-management/select/resource', async () => {
        await secondGate;
        return HttpResponse.json({ code: 200, data: {} });
      })
    );
    transfer.open(location('land'));
    await vi.waitFor(() => expect(transfer.tree.value).toBeDefined());
    transfer.setChecked('szy_hp', true);
    const second = transfer.submit();
    try {
      expect(transfer.pending.value).toBe(true);

      // 旧会话提交晚到结束：不能误清当前 pending，也不能关闭新会话弹窗
      api.release();
      expect(await first).toBe(0);
      expect(transfer.pending.value).toBe(true);
      expect(transfer.target.value).not.toBeNull();
    } finally {
      releaseSecond();
    }
    expect(await second).toBe(1);
    expect(transfer.pending.value).toBe(false);
    expect(transfer.target.value).toBeNull();
  });
});
