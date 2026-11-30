import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { createPinia, setActivePinia } from 'pinia';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import type { ResourceDirectory } from '../api';
import { resourcePageResponse } from '../test-data';
import { useDirectoryMove } from './useDirectoryMove';

const server = setupServer();
const clients: QueryClient[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
});
afterAll(() => server.close());

// 基础库 → 土地资源 → 变更调查（26 条）、城市细化监测；基础库 → 水资源（0 条）；公共库 → 气象；顶层的三区三线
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
        { id: 'water', name: '水资源' }
      ]
    },
    { id: 'public', name: '公共库', children: [{ id: 'weather', name: '气象' }] },
    { id: 'three', name: '三区三线' }
  ];
}

// 可以让资源条数、调整的请求挂起或失败
function backend() {
  const totals = new Map([['变更调查', 26]]);
  const moves: unknown[] = [];
  let failure = false;
  let countFailure = false;
  let countGate: Promise<void> | undefined;
  let releaseCount: (() => void) | undefined;
  let moveGate: Promise<void> | undefined;
  let releaseMove: (() => void) | undefined;
  server.use(
    mock.get('/backend/resource-center/tree', () => HttpResponse.json({ code: 200, data: [] })),
    mock.post('/backend/resource-management/layer/page', async ({ request }) => {
      const params = await request.json() as { resource: string; pageNum: number; pageSize: number };
      await countGate;
      if (countFailure) {
        return HttpResponse.json({ code: 500, msg: '查询失败' });
      }
      return HttpResponse.json(resourcePageResponse({ ...params, total: totals.get(params.resource) ?? 0 }));
    }),
    mock.post('/backend/resource-management/menu/move', async ({ request }) => {
      moves.push(await request.json());
      await moveGate;
      return HttpResponse.json(failure ? { code: 500, msg: '调整失败' } : { code: 200, data: true });
    })
  );
  return {
    moves,
    fail: (value: boolean) => {
      failure = value;
    },
    failCount: (value: boolean) => {
      countFailure = value;
    },
    holdCount: () => {
      countGate = new Promise<void>(resolve => {
        releaseCount = resolve;
      });
    },
    releaseCount: () => releaseCount?.(),
    holdMove: () => {
      moveGate = new Promise<void>(resolve => {
        releaseMove = resolve;
      });
    },
    releaseMove: () => releaseMove?.()
  };
}

function host() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3_600_000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  const nodes = ref(tree());
  let move!: ReturnType<typeof useDirectoryMove>;
  const wrapper = mount(
    defineComponent(() => {
      move = useDirectoryMove(nodes);
      return () => null;
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  return { move, nodes, wrapper };
}

describe('调整所属目录', () => {
  it('不能移到自己、自己的下级，也不能选它们都已经直接在下面的节点；顶层可以', () => {
    backend();
    const { move } = host();
    move.open(['land', 'water']);
    expect(move.target.value?.names).toEqual(['土地资源', '水资源']);
    expect(['base', 'land', 'change', 'urban', 'water'].map(move.selectable)).toEqual([false, false, false, false, false]);
    expect([null, 'public', 'weather', 'three'].map(move.selectable)).toEqual([true, true, true, true]);

    move.close();
    // 两个节点的上级不同时，哪个上级都可以选
    move.open(['urban', 'weather']);
    expect(['land', 'public', 'base'].map(move.selectable)).toEqual([true, true, true]);
    expect(move.selectable('urban')).toBe(false);
  });

  it('目标是有资源的资源节点时拦下；没有资源的可以，确定后按 {ids, parentId} 提交并关闭', async () => {
    const api = backend();
    const { move } = host();
    move.open(['weather']);
    await move.choose('change');
    expect(move.check.value).toEqual({ state: 'blocked', message: '「变更调查」有 26 条资源' });
    expect(move.canSubmit.value).toBe(false);
    expect(await move.submit()).toBe(false);

    await move.choose('urban');
    expect(move.check.value).toEqual({ state: 'none' });
    expect(move.canSubmit.value).toBe(true);
    expect(await move.submit()).toBe(true);
    expect(api.moves).toEqual([{ ids: ['weather'], parentId: 'urban' }]);
    expect(move.target.value).toBeNull();

    move.open(['three']);
    await move.choose(null);
    expect(move.canSubmit.value).toBe(false);
    await move.choose('base');
    expect(await move.submit()).toBe(true);
    expect(api.moves.at(-1)).toEqual({ ids: ['three'], parentId: 'base' });
  });

  it('不能选的目标忽略；失败时保留弹窗和错误；打开后节点不在了不提交', async () => {
    const api = backend();
    const { move, nodes } = host();
    move.open(['land']);
    await move.choose('change');
    expect(move.parentId.value).toBeUndefined();

    await move.choose('public');
    api.fail(true);
    expect(await move.submit()).toBe(false);
    expect(move.error.value).toBe('调整失败');
    expect(move.target.value?.ids).toEqual(['land']);

    api.fail(false);
    nodes.value = nodes.value.filter(node => node.id !== 'base');
    expect(await move.submit()).toBe(false);
    expect(move.error.value).toContain('目录已变化');
    await vi.waitFor(() => expect(api.moves).toHaveLength(1));
  });

  it('资源条数还在查时换了目标或关闭，晚到的结果不算；查询失败时拦下', async () => {
    const api = backend();
    const { move } = host();
    move.open(['weather']);
    api.holdCount();
    const slow = move.choose('change');
    expect(move.check.value).toEqual({ state: 'checking' });
    expect(move.canSubmit.value).toBe(false);
    // 气象本来就在公共库下面，公共库不能选；换成基础库（目录节点，不查条数）
    await move.choose('base');
    api.releaseCount();
    await slow;
    expect([move.parentId.value, move.check.value.state, move.canSubmit.value]).toEqual(['base', 'none', true]);

    api.holdCount();
    const closing = move.choose('change');
    move.close();
    move.open(['weather']);
    api.releaseCount();
    await closing;
    expect([move.parentId.value, move.check.value.state]).toEqual([undefined, 'none']);

    api.failCount(true);
    await move.choose('urban');
    expect(move.check.value).toEqual({ state: 'blocked', message: '资源条数查询失败，请重新选择' });
    expect(move.canSubmit.value).toBe(false);
  });

  it('写入中不能重复提交、关闭或换目标；卸载后完成不算成功', async () => {
    const api = backend();
    const { move, wrapper } = host();
    move.open(['weather']);
    await move.choose('base');
    api.holdMove();
    const pending = move.submit();
    await vi.waitFor(() => expect(api.moves).toHaveLength(1));
    expect(await move.submit()).toBe(false);
    move.close();
    await move.choose('three');
    expect([move.target.value?.ids, move.parentId.value]).toEqual([['weather'], 'base']);
    wrapper.unmount();
    api.releaseMove();
    expect(await pending).toBe(false);
    expect(api.moves).toHaveLength(1);
  });
});
