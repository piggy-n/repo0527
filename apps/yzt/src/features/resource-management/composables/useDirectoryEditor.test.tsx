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
import type { ResourceDirectory } from '../api';
import { required } from '@/shared/testing/required';
import { findDirectory } from '../directory-tree';
import { resourceManagementKeys } from '../queries';
import { resourceDirectoryResponse, resourcePageResponse, resourceYearsResponse } from '../test-data';
import { useDirectoryEditor } from './useDirectoryEditor';
import { useResourceList } from './useResourceList';

const server = setupServer();
const clients: QueryClient[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

// 在原数组里删掉一个节点（任意层级）
function removeFrom(nodes: ResourceDirectory[], id: string) {
  const index = nodes.findIndex(node => node.id === id);
  if (index >= 0) {
    nodes.splice(index, 1);
    return;
  }
  for (const node of nodes) {
    if (node.children) {
      removeFrom(node.children, id);
    }
  }
}

interface MenuBody {
  id?: string;
  name: string;
  parentId?: string | null;
  sort?: number;
}

/** 目录写入只在 MSW 内存里执行（层级不限），可控制失败和完成时刻；资源条数按目录 ID 给，没给的是 0 */
function backend() {
  const tree: ResourceDirectory[] = resourceDirectoryResponse().data;
  // 不连续的排序：新增要排在同级最大值之后，不是只看个数
  const [base, publicLibrary, three] = tree.map(node => required(node, '顶层节点'));
  Object.assign(base, { sort: 0 });
  Object.assign(publicLibrary, { sort: 3 });
  Object.assign(three, { sort: 7 });
  const [land, water] = (base.children ?? []).map(node => required(node, '基础库的下级'));
  Object.assign(land, { sort: 1 });
  Object.assign(water, { sort: 4 });
  const totals = new Map([['land', 24]]);
  let countFailure = false;
  const writes: { action: string; body: MenuBody | null }[] = [];
  const pages: string[] = [];
  let failure = false;
  let gate: Promise<void> | undefined;
  let release: (() => void) | undefined;
  let countGate: Promise<void> | undefined;
  let releaseCount: (() => void) | undefined;
  let aborted = false;
  let nextId = 0;
  server.use(
    mock.get('/backend/resource-center/tree', () => HttpResponse.json({ code: 200, data: tree })),
    mock.get('/backend/resource-center/year/list', () => HttpResponse.json(resourceYearsResponse())),
    mock.post('/backend/resource-management/layer/page', async ({ request }) => {
      const params = await request.json() as { resource: string; pageNum: number; pageSize: number };
      pages.push(params.resource);
      // 只查一条的是资源条数的检查
      if (params.pageSize === 1) {
        await countGate;
        if (countFailure) {
          return HttpResponse.json({ code: 500, msg: '查询失败' });
        }
      }
      const resource = findDirectory(tree, params.resource)?.node.name ?? params.resource;
      return HttpResponse.json(resourcePageResponse({ ...params, resource, total: totals.get(params.resource) ?? 0 }));
    }),
    mock.post('/backend/resource-management/menu/:action', async ({ request, params }) => {
      const action = String(params.action);
      const body = action === 'delete' ? null : await request.json() as MenuBody;
      writes.push({ action, body });
      request.signal.addEventListener('abort', () => {
        aborted = true;
      });
      await gate;
      if (failure) {
        return HttpResponse.json({ code: 500, msg: '目录操作失败' });
      }
      if (action === 'delete') {
        const id = new URL(request.url).searchParams.get('id') ?? '';
        removeFrom(tree, id);
      } else if (action === 'add' && body) {
        nextId += 1;
        const node = { id: `new-${nextId}`, name: body.name, parentId: body.parentId ?? null, sort: body.sort };
        const parent = body.parentId ? findDirectory(tree, body.parentId)?.node : undefined;
        if (parent) {
          parent.children = [...(parent.children ?? []), node];
        } else {
          tree.push(node);
        }
      } else if (body?.id) {
        const node = findDirectory(tree, body.id)?.node;
        if (node) {
          node.name = body.name;
        }
      }
      return HttpResponse.json({ code: 200, data: null });
    })
  );
  return {
    tree,
    totals,
    writes,
    pages,
    fail: (value: boolean) => {
      failure = value;
    },
    hold: () => {
      gate = new Promise<void>(resolve => {
        release = resolve;
      });
    },
    release: () => release?.(),
    holdCount: () => {
      countGate = new Promise<void>(resolve => {
        releaseCount = resolve;
      });
    },
    releaseCount: () => releaseCount?.(),
    failCount: (value: boolean) => {
      countFailure = value;
    },
    aborted: () => aborted
  };
}

function host() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSessionStore();
  session.start({ token: createTestJwtExpiringAt(Date.now() + 3_600_000), user: { loginName: 'admin', role: Role.admin } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  let editor!: ReturnType<typeof useDirectoryEditor>;
  let list!: ReturnType<typeof useResourceList>;
  const wrapper = mount(
    defineComponent(() => {
      list = useResourceList();
      editor = useDirectoryEditor(() => list.directoryQuery.data.value ?? []);
      return () => null;
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  return { editor, list, wrapper, client, session };
}

async function loaded() {
  const context = host();
  await vi.waitFor(() => expect(context.list.directoryId.value).toBe('land'));
  return context;
}

describe('目录维护流程', () => {
  it('空名称、超长名称、同级重名不发请求；允许跨级和父子重名；取消后重新打开不保留草稿和错误', async () => {
    const api = backend();
    const { editor } = await loaded();
    await editor.open('add', 'base');
    editor.setName('   ');
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toBe('请输入目录名称');
    editor.setName('长'.repeat(21));
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toContain('20');
    // 同一父级（基础库）下已有「水资源」，不允许同级重名
    editor.setName(' 水资源 ');
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toBe('名称已存在');
    editor.close();
    await editor.open('add', 'base');
    expect([editor.name.value, editor.error.value]).toEqual(['', '']);

    // 顶层已有「基础库」，顶层新增「基础库」不允许
    editor.close();
    await editor.open('add', null);
    editor.setName('基础库');
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toBe('名称已存在');
    editor.close();

    // 改名时同一父级（基础库）下已有「水资源」，不允许同级重名
    await editor.open('rename', 'land');
    editor.setName('水资源');
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toBe('名称已存在');
    editor.close();
    expect(api.writes).toEqual([]);

    // 跨级重名（公共库下的「气象」加到基础库下）和父子重名（基础库下加「基础库」）均允许
    await editor.open('add', 'base');
    editor.setName('气象');
    expect(await editor.submit()).toBe(true);
    await editor.open('add', 'base');
    editor.setName('基础库');
    expect(await editor.submit()).toBe(true);
    // 改名成父级名称也允许
    await editor.open('rename', 'water');
    editor.setName('基础库');
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toBe('名称已存在');
    editor.setName('公共库');
    expect(await editor.submit()).toBe(true);
    expect(api.writes.map(write => ({ action: write.action, name: write.body?.name }))).toEqual([
      { action: 'add', name: '气象' },
      { action: 'add', name: '基础库' },
      { action: 'edit', name: '公共库' }
    ]);
  });

  it('顶层和任意层级都能新增，trim 名称，排在同级最后；上级路径含上级自己', async () => {
    const api = backend();
    const { editor, list } = await loaded();
    await editor.open('add', null);
    expect(editor.parentPath.value).toBe('顶层');
    editor.setName(' 新分组 ');
    expect(await editor.submit()).toBe(true);
    expect(api.writes.at(-1)?.body).toMatchObject({ name: '新分组', parentId: null, sort: 8 });

    // 同级是土地资源（1）、水资源（4）
    await editor.open('add', 'base');
    editor.setName('海洋资源');
    expect(await editor.submit()).toBe(true);
    expect(api.writes.at(-1)?.body).toMatchObject({ name: '海洋资源', parentId: 'base', sort: 5 });

    // 没有资源的资源节点也能加下级，加完它就成了目录节点
    await editor.open('add', 'water');
    expect(editor.parentPath.value).toBe('基础库 / 水资源');
    expect(editor.check.value).toEqual({ state: 'clear' });
    editor.setName('地下水');
    expect(await editor.submit()).toBe(true);
    expect(api.writes.at(-1)?.body).toMatchObject({ name: '地下水', parentId: 'water', sort: 0 });
    const water = findDirectory(list.directoryQuery.data.value ?? [], 'water')?.node;
    expect(water?.children?.map(node => node.name)).toEqual(['地下水']);
    expect(list.directoryId.value).toBe('land');
    expect(editor.target.value).toBeNull();
  });

  it('上级是有资源的资源节点时不能新增；有资源的不能删，有下级的目录节点不能删', async () => {
    const api = backend();
    const { editor } = await loaded();
    await editor.open('add', 'land');
    expect(editor.check.value).toEqual({ state: 'blocked', message: '「土地资源」有 24 条资源' });
    expect(editor.canSubmit.value).toBe(false);
    editor.setName('下级');
    expect(await editor.submit()).toBe(false);
    editor.close();

    await editor.open('remove', 'land');
    expect(editor.check.value).toEqual({ state: 'blocked', message: '「土地资源」有 24 条资源，不能删除' });
    expect(await editor.submit()).toBe(false);
    editor.close();

    await editor.open('remove', 'base');
    expect(editor.target.value).toBeNull();
    expect(api.writes).toEqual([]);
  });

  it('改名：名称没变不能保存；当前目录改名后同步名称且保留筛选与页码；删除当前目录重新选择有效节点', async () => {
    const api = backend();
    const { editor, list } = host();
    await vi.waitFor(() => expect(list.resources.value).toHaveLength(20));
    await editor.open('rename', 'land');
    expect(editor.canSubmit.value).toBe(false);
    list.filterForm.name = '草稿';
    list.pageNum.value = 2;
    editor.setName(' 土地调查 ');
    expect(editor.canSubmit.value).toBe(true);
    const pagesBefore = api.pages.length;
    expect(await editor.submit()).toBe(true);
    expect(list.selectedDirectory.value?.name).toBe('土地调查');
    expect(list.pageNum.value).toBe(2);
    expect(list.filterForm.name).toBe('草稿');
    expect(api.pages.slice(pagesBefore)).toContain('land');
    // 改名不影响目录 ID 对应的资源条数；清空资源后才能删除
    api.totals.set('land', 0);
    await editor.open('remove', 'land');
    expect(editor.check.value).toEqual({ state: 'clear' });
    expect(await editor.submit()).toBe(true);
    expect(list.directoryId.value).toBe('water');
    expect(list.resources.value).toEqual([]);
  });

  it('资源条数查询失败时拦下，新增要关闭重试、删除再点一次；删除确认期间节点有了下级不能提交', async () => {
    const api = backend();
    const { editor, client } = await loaded();
    api.failCount(true);
    await editor.open('add', 'water');
    expect(editor.check.value).toEqual({ state: 'blocked', message: '资源条数查询失败，请关闭后重试' });
    editor.close();
    await editor.open('remove', 'water');
    expect(editor.check.value).toEqual({ state: 'blocked', message: '资源条数查询失败，请重试' });
    editor.close();

    api.failCount(false);
    expect(await editor.open('remove', 'water')).toBe(true);
    expect(editor.check.value).toEqual({ state: 'clear' });
    client.setQueryData(resourceManagementKeys.directory(), (old: ResourceDirectory[] | undefined) => {
      const next = structuredClone(old ?? []);
      const node = required(findDirectory(next, 'water')?.node, '水资源');
      node.children = [{ id: 'underground', name: '地下水', parentId: 'water' }];
      return next;
    });
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toBe('目录已变化，请重新操作');
    expect(api.writes).toEqual([]);
  });

  it('已有进行中的维护时不开始新的一次；卸载后作废进行中的维护', async () => {
    const api = backend();
    const { editor, wrapper } = await loaded();
    api.holdCount();
    const first = editor.open('remove', 'water');
    expect(await editor.open('remove', 'three')).toBe(false);
    expect(editor.target.value?.id).toBe('water');
    wrapper.unmount();
    api.releaseCount();
    expect(await first).toBe(true);
    expect(editor.target.value).toBeNull();
    expect(editor.check.value).toEqual({ state: 'none' });
  });

  it('资源条数还在查时关闭，晚到的结果不算；检查中不能保存', async () => {
    const api = backend();
    const { editor } = await loaded();
    api.holdCount();
    const opening = editor.open('add', 'land');
    expect(editor.check.value).toEqual({ state: 'checking' });
    expect(editor.canSubmit.value).toBe(false);
    editor.close();
    await editor.open('add', 'base');
    api.releaseCount();
    await opening;
    expect(editor.target.value?.id).toBe('base');
    expect(editor.check.value).toEqual({ state: 'none' });
  });

  it('操作失败保留名称和弹窗，重试成功；期间不能重复提交、关闭或换目标', async () => {
    const api = backend();
    const { editor } = await loaded();
    await editor.open('rename', 'land');
    editor.setName('失败后重试');
    api.fail(true);
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toBe('目录操作失败');
    expect(editor.name.value).toBe('失败后重试');
    api.fail(false);
    api.hold();
    const pending = editor.submit();
    await vi.waitFor(() => expect(api.writes).toHaveLength(2));
    editor.close();
    await editor.open('remove', 'water');
    expect(editor.target.value?.id).toBe('land');
    expect(await editor.submit()).toBe(false);
    api.release();
    expect(await pending).toBe(true);
    expect(api.writes.map(write => write.action)).toEqual(['edit', 'edit']);
  });

  it.each(['session', 'unmount'] as const)('确认期间 %s 变化后不再提交', async kind => {
    const api = backend();
    const { editor, session, wrapper } = await loaded();
    await editor.open('remove', 'water');
    if (kind === 'session') {
      session.clear();
    } else {
      wrapper.unmount();
    }
    expect(await editor.submit()).toBe(false);
    expect(api.writes).toEqual([]);
  });

  it('写请求发出后卸载不取消；完成后不显示成功', async () => {
    const api = backend();
    const { editor, wrapper } = await loaded();
    await editor.open('remove', 'water');
    api.hold();
    const pending = editor.submit();
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    wrapper.unmount();
    api.release();
    expect(await pending).toBe(false);
    expect(api.aborted()).toBe(false);
  });

  it('旧会话的写入完成后不失效新会话缓存', async () => {
    const api = backend();
    const { editor, client, session, wrapper } = await loaded();
    await editor.open('remove', 'water');
    api.hold();
    const pending = editor.submit();
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    wrapper.unmount();
    session.start({ token: 'another-session', user: { loginName: 'new', role: Role.admin } });
    client.setQueryData(resourceManagementKeys.directory(), []);
    api.release();
    expect(await pending).toBe(false);
    expect(client.getQueryState(resourceManagementKeys.directory())?.isInvalidated).toBe(false);
  });

  it('原样重命名无需写入，过期目录快照不能提交', async () => {
    backend();
    const { editor, client } = await loaded();
    await editor.open('rename', 'land');
    expect(await editor.submit()).toBe(false);
    expect(editor.target.value).toBeNull();
    await editor.open('remove', 'water');
    client.setQueryData(resourceManagementKeys.directory(), []);
    expect(await editor.submit()).toBe(false);
    expect(editor.error.value).toContain('目录已变化');
  });

  it('换会话后开启新提交时，旧会话的写入晚到结束不会误清当前提交状态', async () => {
    const api = backend();
    const { editor, session } = await loaded();
    await editor.open('remove', 'water');
    api.hold();
    const first = editor.submit();
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));

    // 切换会话立即重置旧弹窗与 pending，允许新会话发起提交
    session.start({ token: createTestJwtExpiringAt(Date.now() + 7_200_000), user: { loginName: 'other', role: Role.admin } });
    expect(editor.pending.value).toBe(false);
    expect(editor.target.value).toBeNull();

    let releaseSecond!: () => void;
    const secondGate = new Promise<void>(resolve => {
      releaseSecond = resolve;
    });
    server.use(
      mock.post('/backend/resource-management/menu/delete', async () => {
        await secondGate;
        return HttpResponse.json({ code: 200, data: true });
      })
    );
    await editor.open('remove', 'water');
    const second = editor.submit();
    try {
      expect(editor.pending.value).toBe(true);

      // 放行第一次旧会话的提交：不能把新会话的 pending 误清成 false
      api.release();
      expect(await first).toBe(false);
      expect(editor.pending.value).toBe(true);
    } finally {
      releaseSecond();
    }
    expect(await second).toBe(true);
    expect(editor.pending.value).toBe(false);
  });
});
