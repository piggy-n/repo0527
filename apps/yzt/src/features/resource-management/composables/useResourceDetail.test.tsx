import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { createPinia, setActivePinia } from 'pinia';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import { configureHttp } from '@/shared/http/configure';
import { resourceManagementKeys } from '../queries';
import { resourceDetailResponse, resourceRow } from '../test-data';
import { useResourceDetail } from './useResourceDetail';

const server = setupServer();
const clients: QueryClient[] = [];
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  localStorage.clear();
  configureHttp({});
});
afterAll(() => server.close());

function backend() {
  const data = resourceDetailResponse().data;
  const state: { failRead: boolean; expiredRead: boolean; returned: number; holdRead?: Promise<void> } = {
    failRead: false,
    expiredRead: false,
    returned: 0
  };
  const reads: string[] = [];
  server.use(
    mock.get('/backend/resource-management/layer/struct', async ({ request }) => {
      const id = new URL(request.url).searchParams.get('id') ?? '';
      reads.push(id);
      await state.holdRead;
      state.returned++;
      if (state.expiredRead) {
        return HttpResponse.json({ code: 401, msg: '旧请求过期' });
      }
      return HttpResponse.json(state.failRead ? { code: 500, msg: '详情读取失败' } : { code: 200, data: { ...data, id } });
    })
  );
  return { state, reads };
}

function host() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSessionStore();
  session.start({ token: createTestJwtExpiringAt(Date.now() + 3_600_000), user: { loginName: 'admin', role: Role.admin } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  let detail!: ReturnType<typeof useResourceDetail>;
  const wrapper = mount(
    defineComponent(() => {
      detail = useResourceDetail();
      return () => null;
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  return { detail, wrapper, client, session };
}

describe('资源详情（只读）', () => {
  it('打开时标题先用列表的行，详情按 ID 读取；返回清掉正在看的资源', async () => {
    const api = backend();
    const { detail } = host();
    detail.open(resourceRow({ id: 'layer-1', name: '地类图斑', year: 2025 }));
    expect(detail.target.value).toEqual({ id: 'layer-1', name: '地类图斑', year: 2025 });
    await vi.waitFor(() => expect(detail.detail.value?.id).toBe('layer-1'));
    expect(api.reads).toEqual(['layer-1']);
    detail.close();
    expect(detail.target.value).toBeNull();
    expect(detail.detail.value).toBeUndefined();
  });

  it('切换详情立即隐藏旧值，未完成读取取消；卸载取消新读取', async () => {
    const api = backend();
    const { detail, wrapper, client } = host();
    const onUnauthorized = vi.fn<() => void>();
    configureHttp({ onUnauthorized });
    detail.open(resourceRow());
    await vi.waitFor(() => expect(detail.detail.value?.id).toBe('layer-1'));
    let release!: () => void;
    api.state.holdRead = new Promise<void>(resolve => {
      release = resolve;
    });
    detail.open(resourceRow({ id: 'slow' }));
    expect(detail.detail.value).toBeUndefined();
    await vi.waitFor(() => expect(api.reads).toContain('slow'));
    detail.open(resourceRow({ id: 'latest' }));
    await vi.waitFor(() => expect(api.reads).toContain('latest'));
    expect(client.getQueryState(resourceManagementKeys.detail('slow'))?.fetchStatus).toBe('idle');
    wrapper.unmount();
    expect(client.getQueryState(resourceManagementKeys.detail('latest'))?.fetchStatus).toBe('idle');
    api.state.expiredRead = true;
    release();
    await vi.waitFor(() => expect(api.state.returned).toBe(3));
    await flushPromises();
    await flushPromises();
    expect(client.getQueryData(resourceManagementKeys.detail('slow'))).toBeUndefined();
    expect(client.getQueryData(resourceManagementKeys.detail('latest'))).toBeUndefined();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('读取失败暴露错误，重试恢复', async () => {
    const api = backend();
    const { detail } = host();
    api.state.failRead = true;
    detail.open(resourceRow());
    await vi.waitFor(() => expect(detail.query.isError.value).toBe(true));
    expect(detail.detail.value).toBeUndefined();
    api.state.failRead = false;
    await detail.query.refetch();
    expect(detail.detail.value?.id).toBe('layer-1');
  });

  it('换会话时不保留上一个会话正在看的资源', async () => {
    backend();
    const { detail, session } = host();
    detail.open(resourceRow());
    await vi.waitFor(() => expect(detail.detail.value?.id).toBe('layer-1'));
    session.start({ token: createTestJwtExpiringAt(Date.now() + 7_200_000), user: { loginName: 'new', role: Role.admin } });
    expect(detail.target.value).toBeNull();
  });
});
