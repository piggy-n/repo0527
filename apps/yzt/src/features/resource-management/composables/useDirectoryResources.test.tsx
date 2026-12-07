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
import { required } from '@/shared/testing/required';
import type { DirectoryResource } from '../api';
import { RESOURCE_SORT_DELAY, useDirectoryResources } from './useDirectoryResources';

const server = setupServer();
const clients: QueryClient[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
});
afterAll(() => server.close());

interface SortRequest {
  menuId: string | undefined;
  body: { code: string; sort: number }[];
}

/** 资源和写入都在 MSW 内存里；排序、改名可以挂起、可以失败 */
function backend() {
  let resources: DirectoryResource[] = [
    { code: 'bgdc_dltb', name: '地类图斑' },
    { code: 'bgdc_cjdcq', name: '村级调查区' },
    { code: 'bgdc_ccwjq', name: '拆除未尽区' }
  ];
  const sorts: SortRequest[] = [];
  const renames: { code: string | null; name: string | null }[] = [];
  const state = { failSort: false, failRename: false };
  let gate: Promise<void> | undefined;
  let release: (() => void) | undefined;
  server.use(
    mock.get('/backend/resource-management/resource/tree', () => HttpResponse.json({ code: 200, data: resources })),
    mock.put('/backend/resource-management/resource/sort/:menuId', async ({ params, request }) => {
      const body = await request.json() as SortRequest['body'];
      sorts.push({ menuId: typeof params.menuId === 'string' ? params.menuId : undefined, body });
      await gate;
      if (state.failSort) {
        return HttpResponse.json({ code: 500, msg: '排序失败' });
      }
      const byCode = new Map(resources.map(item => [item.code, item]));
      resources = body.flatMap(item => byCode.get(item.code) ?? []);
      return HttpResponse.json({ code: 200, data: null });
    }),
    mock.post('/backend/resource-management/resource/name/update', async ({ request }) => {
      const query = new URL(request.url).searchParams;
      renames.push({ code: query.get('code'), name: query.get('name') });
      await gate;
      if (state.failRename) {
        return HttpResponse.json({ code: 500, msg: '名称已存在' });
      }
      const renamed = resources.find(item => item.code === query.get('code'));
      if (renamed) {
        renamed.name = query.get('name') ?? '';
      }
      return HttpResponse.json({ code: 200, data: null });
    })
  );
  return {
    sorts,
    renames,
    state,
    hold: () => {
      gate = new Promise<void>(resolve => {
        release = resolve;
      });
    },
    release: () => {
      gate = undefined;
      release?.();
    }
  };
}

function setup() {
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({
    token: createTestJwtExpiringAt(Date.now() + 3_600_000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  const id = ref<string | null>('change');
  const errors: string[] = [];
  let owner: ReturnType<typeof useDirectoryResources> | undefined;
  mount(
    defineComponent(() => {
      owner = useDirectoryResources(id, message => errors.push(message));
      return () => null;
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  const resources = required(owner, '资源的拥有者');
  const names = () => resources.items.value?.map(item => item.name);
  return { resources, names, errors, id };
}

const sortOf = (request: SortRequest | undefined) => request?.body.map(item => `${item.sort}:${item.code}`);

describe('目录设置里的资源', () => {
  it('连着移动只在停下后提交一次整份顺序，sort 从 1 开始；列表马上换位置', async () => {
    const api = backend();
    const { resources, names } = setup();
    await vi.waitFor(() => expect(names()).toEqual(['地类图斑', '村级调查区', '拆除未尽区']));

    resources.move('bgdc_dltb', 'move-down');
    resources.move('bgdc_dltb', 'move-bottom');
    expect(names()).toEqual(['村级调查区', '拆除未尽区', '地类图斑']);
    expect(resources.sorting.value).toBe(true);
    expect(resources.canMove('bgdc_dltb', 'move-down')).toBe(false);
    expect(api.sorts).toEqual([]);

    await vi.waitFor(() => expect(api.sorts).toHaveLength(1), { timeout: RESOURCE_SORT_DELAY * 4 });
    expect(api.sorts[0]?.menuId).toBe('change');
    expect(sortOf(api.sorts[0])).toEqual(['1:bgdc_cjdcq', '2:bgdc_ccwjq', '3:bgdc_dltb']);
    await vi.waitFor(() => expect(resources.sorting.value).toBe(false));
    expect(names()).toEqual(['村级调查区', '拆除未尽区', '地类图斑']);
  });

  it('提交中又改了：等这次结束再提交最新的顺序', async () => {
    const api = backend();
    const { resources, names } = setup();
    await vi.waitFor(() => expect(names()).toHaveLength(3));
    api.hold();
    resources.move('bgdc_ccwjq', 'move-top');
    await vi.waitFor(() => expect(api.sorts).toHaveLength(1), { timeout: RESOURCE_SORT_DELAY * 4 });

    resources.drop(1, 2);
    expect(names()).toEqual(['拆除未尽区', '村级调查区', '地类图斑']);
    await new Promise(resolve => setTimeout(resolve, RESOURCE_SORT_DELAY * 2));
    expect(api.sorts).toHaveLength(1);

    api.release();
    await vi.waitFor(() => expect(api.sorts).toHaveLength(2));
    expect(sortOf(api.sorts[1])).toEqual(['1:bgdc_ccwjq', '2:bgdc_cjdcq', '3:bgdc_dltb']);
    await vi.waitFor(() => expect(resources.sorting.value).toBe(false));
    expect(names()).toEqual(['拆除未尽区', '村级调查区', '地类图斑']);
  });

  it('排序保存失败：回到后端的顺序，交出原因', async () => {
    const api = backend();
    api.state.failSort = true;
    const { resources, names, errors } = setup();
    await vi.waitFor(() => expect(names()).toHaveLength(3));
    resources.move('bgdc_dltb', 'move-bottom');
    expect(names()).toEqual(['村级调查区', '拆除未尽区', '地类图斑']);
    await vi.waitFor(() => expect(errors).toEqual(['排序保存失败：排序失败']), { timeout: RESOURCE_SORT_DELAY * 4 });
    expect(names()).toEqual(['地类图斑', '村级调查区', '拆除未尽区']);
    expect(resources.sorting.value).toBe(false);
  });

  it('改名马上显示，提交编码和去掉空白的名称；失败时恢复并交出原因；空的、没变的不提交', async () => {
    const api = backend();
    const { resources, names, errors } = setup();
    await vi.waitFor(() => expect(names()).toHaveLength(3));

    api.hold();
    const saving = resources.rename('bgdc_dltb', '  地类图斑（新）  ');
    expect(names()?.[0]).toBe('地类图斑（新）');
    expect(resources.renaming.value.has('bgdc_dltb')).toBe(true);
    api.release();
    await saving;
    expect(api.renames).toEqual([{ code: 'bgdc_dltb', name: '地类图斑（新）' }]);
    expect(names()?.[0]).toBe('地类图斑（新）');
    expect(resources.renaming.value.size).toBe(0);

    await resources.rename('bgdc_cjdcq', '   ');
    await resources.rename('bgdc_cjdcq', '村级调查区');
    expect(api.renames).toHaveLength(1);

    api.state.failRename = true;
    await resources.rename('bgdc_cjdcq', '村界');
    expect(names()?.[1]).toBe('村级调查区');
    expect(errors).toEqual(['「村级调查区」的名称保存失败：名称已存在']);
  });

  it('换会话时丢掉还没提交的顺序', async () => {
    const api = backend();
    const { resources, names } = setup();
    await vi.waitFor(() => expect(names()).toHaveLength(3));
    resources.move('bgdc_dltb', 'move-down');
    useSessionStore().start({
      token: createTestJwtExpiringAt(Date.now() + 7_200_000),
      user: { loginName: 'other', role: Role.admin }
    });
    await new Promise(resolve => setTimeout(resolve, RESOURCE_SORT_DELAY * 2));
    expect(api.sorts).toEqual([]);
    expect(resources.sorting.value).toBe(false);
  });
});
