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
import type { ResourceRecord } from '../api';
import { resourceManagementKeys } from '../queries';
import { resourceConfigResponse, resourceDetailResponse } from '../test-data';
import { useQueryConfig } from './useQueryConfig';

const server = setupServer();
const clients: QueryClient[] = [];
const releases = new Set<() => void>();
const file = () => new File(['固定测试内容'], '属性规范.XLSX');
const row: ResourceRecord = {
  id: 'layer-1',
  name: '资源',
  year: 2024,
  datasetName: '数据集',
  resourceName: '土地资源',
  layerCode: 'LAYER',
  datasetCode: 'DATASET',
  hasSlice: true,
  enabled: true
};
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  releases.forEach(release => release());
  releases.clear();
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());

/** 单元测试只验证业务状态；原生 multipart 文件内容在产物浏览器测试断言 */
function backend() {
  const detail = resourceDetailResponse().data;
  const configs = resourceConfigResponse().data;
  const state = { fail: false, network: false, failRead: false, hold: false, reads: 0 };
  const writes: { release: () => void; aborted: boolean; body: string }[] = [];
  server.use(
    mock.get('/backend/resource-management/layer/config', () => {
      state.reads++;
      return HttpResponse.json(state.failRead ? { code: 500, msg: '读取失败' } : { code: 200, data: configs });
    }),
    mock.get('/backend/resource-management/layer/struct', () => HttpResponse.json({ code: 200, data: detail })),
    mock.post('/backend/resource-management/layer/create-attribute-by-excel', async ({ request }) => {
      const body = await request.text();
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const write = { release, aborted: false, body };
      writes.push(write);
      releases.add(release);
      request.signal.addEventListener('abort', () => {
        write.aborted = true;
      });
      if (state.hold) {
        await gate;
      }
      releases.delete(release);
      if (state.network) {
        return HttpResponse.error();
      }
      if (state.fail) {
        return HttpResponse.json({ success: false, code: 500, data: null, msg: '模板不符合要求' });
      }
      const first = required(configs[0], '第一个字段');
      first.name = '导入后的名称';
      return HttpResponse.json({ success: true, code: 200, data: null, msg: '请求成功' });
    })
  );
  return { state, writes };
}

async function host() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSessionStore();
  session.start({ token: createTestJwtExpiringAt(Date.now() + 3_600_000), user: { loginName: 'admin', role: Role.admin } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  // 导入在查询配置里：改名、离开和导入互斥由它负责
  let owner!: ReturnType<typeof useQueryConfig>;
  const wrapper = mount(
    defineComponent(() => {
      owner = useQueryConfig();
      return () => null;
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  owner.open(row);
  await vi.waitFor(() => expect(owner.fields.value).toHaveLength(2));
  return { owner, importer: owner.importer, client, session, wrapper };
}

async function expectBlocked(result: Promise<boolean>) {
  expect(await Promise.race([result, new Promise(resolve => setTimeout(() => resolve('unexpected-pending'), 0))]))
    .toBe(false);
}

describe('Excel 导入业务', () => {
  it('非法文件不发请求；成功携带 layerId 和 year、不发 datasetCode，重读当前配置并仅失效当前图层缓存', async () => {
    const api = backend();
    const { importer, owner, client } = await host();
    const keys = [
      resourceManagementKeys.detail(row.id),
      [...resourceManagementKeys.pages(), 'cached'],
      resourceManagementKeys.detail('other'),
      resourceManagementKeys.config('other'),
      resourceManagementKeys.years(),
      ['other-feature']
    ];
    keys.forEach(key => client.setQueryData(key, []));
    expect(await importer.upload(new File([], '空.xlsx'))).toBe(false);
    expect(importer.message.value).toContain('为空');
    expect(api.writes).toHaveLength(0);
    expect(await importer.upload(file())).toBe(true);
    expect(api.writes[0]?.body).toContain(`name="layerId"\r\n\r\n${row.id}`);
    expect(api.writes[0]?.body).toContain('name="year"\r\n\r\n2024');
    expect(api.writes[0]?.body).not.toContain('name="datasetCode"');
    expect(importer.stage.value).toBe('success');
    expect(importer.message.value).toBe('导入成功');
    expect(owner.fields.value?.[0]?.name).toBe('导入后的名称');
    expect(keys.map(key => client.getQueryState(key)?.isInvalidated)).toEqual([true, false, false, false, false, false]);
  });

  it('立即防重复，导入中不能改配置、改名、返回或换资源；改名保存中不能导入', async () => {
    const api = backend();
    const { importer, owner } = await host();
    let renames = 0;
    let releaseRename: (() => void) | undefined;
    server.use(
      mock.post('/backend/resource-management/layer/edit/field', async () => {
        renames++;
        await new Promise<void>(resolve => {
          releaseRename = resolve;
          releases.add(resolve);
        });
        return HttpResponse.json({ success: true, code: 200, data: null, msg: '操作成功' });
      })
    );
    const renamed = owner.renameField('attr-1', '标识码');
    await vi.waitFor(() => expect(releaseRename).toBeDefined());
    await expectBlocked(importer.upload(file()));
    required(releaseRename, '改名的提交')();
    expect(await renamed).toBeNull();

    api.state.hold = true;
    const pending = importer.upload(file());
    expect(importer.pending.value).toBe(true);
    await expectBlocked(importer.upload(file()));
    expect(owner.close()).toBe(false);
    expect(owner.allowLeave()).toBe(false);
    expect(await owner.toggleEnabled('attr-1')).toBeNull();
    expect(owner.rows.value[0]?.enabled).toBe(true);
    expect(await owner.renameField('attr-2', '别的名称')).toBeNull();
    expect(renames).toBe(1);
    owner.open({ ...row, id: 'other' });
    expect(owner.target.value?.id).toBe(row.id);
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    api.writes[0].release();
    expect(await pending).toBe(true);
    expect(importer.pending.value).toBe(false);
  });

  it('业务失败显示原因，不自动重试；重新选择后可再次上传', async () => {
    const api = backend();
    const { importer } = await host();
    api.state.fail = true;
    expect(await importer.upload(file())).toBe(false);
    expect(importer.message.value).toBe('模板不符合要求');
    expect(api.writes).toHaveLength(1);
    api.state.fail = false;
    expect(await importer.upload(file())).toBe(true);
    expect(api.writes).toHaveLength(2);
  });

  it('网络异常不宣称导入已撤销或失败回滚', async () => {
    const api = backend();
    const { importer } = await host();
    api.state.network = true;
    expect(await importer.upload(file())).toBe(false);
    expect(importer.message.value).toBe('导入结果未确认，请核对属性后重试');
    expect(api.writes).toHaveLength(1);
  });

  it('写入成功但刷新失败仍表示导入成功，字段独立暴露读取错误', async () => {
    const api = backend();
    const { importer, owner } = await host();
    api.state.failRead = true;
    expect(await importer.upload(file())).toBe(true);
    expect(importer.stage.value).toBe('success');
    expect(owner.query.isError.value).toBe(true);
    await expectBlocked(importer.upload(file()));
    expect(api.writes).toHaveLength(1);
  });

  it('卸载不取消写入，不显示晚到结果', async () => {
    const api = backend();
    const { importer, wrapper } = await host();
    api.state.hold = true;
    const pending = importer.upload(file());
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    wrapper.unmount();
    api.writes[0].release();
    expect(await pending).toBe(false);
    expect(api.writes[0].aborted).toBe(false);
    expect(importer.message.value).toBe('');
  });

  it('会话切换后旧响应不失效新缓存或显示结果；普通用户与过期会话不能上传', async () => {
    const api = backend();
    const { importer, owner, session, client } = await host();
    api.state.hold = true;
    const pending = importer.upload(file());
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    session.start({ token: createTestJwtExpiringAt(Date.now() + 7_200_000), user: { loginName: 'new', role: Role.user } });
    client.setQueryData(resourceManagementKeys.detail(row.id), []);
    client.setQueryData(resourceManagementKeys.config(row.id), []);
    api.writes[0].release();
    expect(await pending).toBe(false);
    expect(client.getQueryState(resourceManagementKeys.detail(row.id))?.isInvalidated).toBe(false);
    expect(client.getQueryState(resourceManagementKeys.config(row.id))?.isInvalidated).toBe(false);
    expect(importer.stage.value).toBe('idle');
    owner.open(row);
    await expectBlocked(importer.upload(file()));
    session.start({ token: createTestJwtExpiringAt(Date.now() - 1000), user: { loginName: 'old', role: Role.admin } });
    await expectBlocked(importer.upload(file()));
    expect(api.writes).toHaveLength(1);
  });
});
