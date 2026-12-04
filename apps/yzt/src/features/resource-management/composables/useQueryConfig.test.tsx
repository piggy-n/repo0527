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
import { required } from '@/shared/testing/required';
import { resourceConfigResponse, resourceDetailResponse, resourceRow } from '../test-data';
import { useQueryConfig } from './useQueryConfig';

const server = setupServer();
const clients: QueryClient[] = [];
const releases = new Set<() => void>();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  releases.forEach(release => release());
  releases.clear();
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  localStorage.clear();
  configureHttp({});
});
afterAll(() => server.close());

interface StructWrite {
  query: Record<string, string>;
  body: Record<string, unknown>[];
  release: () => void;
}

interface StatusWrite {
  attrId: string | null;
  status: string | null;
  contentType: string | null;
  release: () => void;
}

interface BindWrite {
  attrId: string | null;
  dict: string | null;
  release: () => void;
}

// 模拟真实后端：layer/config 含 INPUT/DATE/AREA/SELECT，update-status 改 enable，bind-dict 同步改 control 和 dictName
function backend() {
  const { data: detailData } = resourceDetailResponse('layer-1');
  const thirdAttr = {
    ...required(detailData.attributes[1], '第二个字段'),
    attrId: 'attr-3',
    name: '更新时间',
    code: 'GXSJ',
    fieldType: 'Date'
  };
  let attributes: Record<string, unknown>[] = [...detailData.attributes, thirdAttr];
  const baseConfigs = resourceConfigResponse().data;
  const configs = [
    ...baseConfigs,
    {
      ...required(baseConfigs[1], '第二个配置'),
      attrId: 'attr-3',
      name: '更新时间',
      code: 'GXSJ',
      fieldType: 'Date',
      enable: 'true',
      dict: null,
      control: 'DATE',
      dictName: null
    }
  ];
  const dictNames = new Map([['dict-1', '地类编码']]);
  const state = { hold: false, fail: false, reorderOnStatus: false };
  const writes: StructWrite[] = [];
  const statusWrites: StatusWrite[] = [];
  const bindWrites: BindWrite[] = [];
  let configReads = 0;
  let structReads = 0;

  server.use(
    mock.get('/backend/resource-management/layer/config', () => {
      configReads += 1;
      return HttpResponse.json({ code: 200, data: configs });
    }),
    mock.get('/backend/resource-management/layer/struct', ({ request }) => {
      structReads += 1;
      const id = new URL(request.url).searchParams.get('id') ?? '';
      return HttpResponse.json({ code: 200, data: { ...detailData, id, attributes } });
    }),
    mock.post('/backend/resource-management/layer/config/update-status', async ({ request }) => {
      const form = new URLSearchParams(await request.text());
      const attrId = form.get('attrId');
      const status = form.get('status');
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      releases.add(release);
      statusWrites.push({ attrId, status, contentType: request.headers.get('content-type'), release });
      if (state.hold) {
        await gate;
      }
      if (state.fail) {
        return HttpResponse.json({ code: 500, msg: '状态修改失败' });
      }
      const index = configs.findIndex(item => item.attrId === attrId);
      const target = index >= 0 ? configs[index] : undefined;
      if (target && status !== null) {
        target.enable = status;
        if (state.reorderOnStatus) {
          configs.splice(index, 1);
          configs.push(target);
        }
      }
      return HttpResponse.json({ code: 200, data: null });
    }),
    mock.post('/backend/resource-management/layer/config/bind-dict', async ({ request }) => {
      const query = new URL(request.url).searchParams;
      const attrId = query.get('attrId');
      const dict = query.get('dict');
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      releases.add(release);
      bindWrites.push({ attrId, dict, release });
      if (state.hold) {
        await gate;
      }
      if (state.fail) {
        return HttpResponse.json({ code: 500, msg: '关联字典失败' });
      }
      const target = configs.find(item => item.attrId === attrId);
      if (target) {
        if (dict) {
          target.dict = dict;
          target.dictName = dictNames.get(dict) ?? dict;
          target.control = 'SELECT';
        } else {
          target.dict = ' ';
          target.dictName = null;
          target.control = target.fieldType === 'Date' ? 'DATE' : 'INPUT';
        }
      }
      return HttpResponse.json({ code: 200, data: null });
    }),
    mock.put('/backend/resource-management/layer/edit-struct', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>[];
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      releases.add(release);
      writes.push({ query: Object.fromEntries(new URL(request.url).searchParams), body, release });
      if (state.hold) {
        await gate;
      }
      if (state.fail) {
        return HttpResponse.json({ code: 500, msg: '名称不合法' });
      }
      attributes = body;
      for (const attr of body) {
        const matched = configs.find(item => item.code === attr.code);
        if (matched) {
          matched.name = (attr.name as string | null) ?? null;
        }
      }
      return HttpResponse.json({ code: 200, data: null });
    })
  );
  return {
    state,
    writes,
    statusWrites,
    bindWrites,
    configReads: () => configReads,
    structReads: () => structReads,
    setServerAttributes: (next: Record<string, unknown>[]) => {
      attributes = next;
    }
  };
}

function host() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSessionStore();
  session.start({
    token: createTestJwtExpiringAt(Date.now() + 3_600_000),
    user: { loginName: 'admin', role: Role.admin }
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  let owner!: ReturnType<typeof useQueryConfig>;
  const wrapper = mount(
    defineComponent(() => {
      owner = useQueryConfig();
      return () => null;
    }),
    { global: { plugins: [pinia, [VueQueryPlugin, { queryClient: client }]] } }
  );
  return { owner, session, wrapper, client };
}

async function openLoaded(owner: ReturnType<typeof useQueryConfig>) {
  owner.open(resourceRow({ id: 'layer-1' }));
  await vi.waitFor(() => expect(owner.rows.value).toHaveLength(3));
}

const summary = (owner: ReturnType<typeof useQueryConfig>) =>
  owner.rows.value.map(({ code, control, enabled, dictionaryId, dictionaryName }) => [
    code,
    control,
    enabled,
    dictionaryId,
    dictionaryName
  ]);

const settledNow = (result: Promise<unknown>) =>
  Promise.race([result, new Promise(resolve => setTimeout(() => resolve('pending'), 0))]);

const names = (owner: ReturnType<typeof useQueryConfig>) =>
  owner.rows.value.map(({ name, savingName }) => [name, savingName]);

describe('useQueryConfig', () => {
  it('打开只读 /layer/config，不预请求 /layer/struct；空白 dict 规范化为 null', async () => {
    const api = backend();
    const { owner } = host();

    await openLoaded(owner);

    expect(api.structReads()).toBe(0);
    expect(summary(owner)).toEqual([
      ['BSM', 'INPUT', true, null, null],
      ['TBMC', 'INPUT', false, null, null],
      ['GXSJ', 'DATE', true, null, null]
    ]);
  });

  it('启停走表单参数 update-status：同 attrId 防重复、不同字段并发且可逆序完成，失败返回原因并保持原状态', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);
    api.state.hold = true;

    const first = owner.toggleEnabled('attr-1');
    const second = owner.toggleEnabled('attr-2');
    expect(owner.rows.value[0]?.savingStatus).toBe(true);
    expect(await settledNow(owner.toggleEnabled('attr-1'))).toBeNull();
    await vi.waitFor(() => expect(api.statusWrites).toHaveLength(2));
    expect(api.statusWrites.map(({ attrId, status, contentType }) => ({ attrId, status, contentType }))).toEqual([
      { attrId: 'attr-1', status: 'false', contentType: 'application/x-www-form-urlencoded;charset=utf-8' },
      { attrId: 'attr-2', status: 'true', contentType: 'application/x-www-form-urlencoded;charset=utf-8' }
    ]);

    required(api.statusWrites[1], '第二次写入').release();
    expect(await second).toBeNull();
    expect(owner.rows.value[1]?.enabled).toBe(true);
    expect(owner.rows.value[0]?.savingStatus).toBe(true);

    required(api.statusWrites[0], '第一次写入').release();
    expect(await first).toBeNull();
    expect(owner.rows.value[0]?.enabled).toBe(false);
    expect(owner.rows.value[0]?.savingStatus).toBe(false);

    api.state.hold = false;
    api.state.fail = true;
    expect(await owner.toggleEnabled('attr-2')).toBe('「图斑名称」状态修改失败：状态修改失败');
    expect(owner.rows.value[1]?.enabled).toBe(true);
  });

  it('启停成功后原地更新当前行状态、不重拉整表，后端下次读取改变顺序时行不跳动', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);
    api.state.reorderOnStatus = true;

    expect(api.configReads()).toBe(1);
    expect(await owner.toggleEnabled('attr-1')).toBeNull();

    expect(api.configReads()).toBe(1);
    expect(owner.rows.value.map(row => row.code)).toEqual(['BSM', 'TBMC', 'GXSJ']);
    expect(owner.rows.value[0]?.enabled).toBe(false);
  });

  it('关联字典后后端更新为 SELECT；所有已关联字段（含 SELECT）均可解除关联，失败保留弹窗并显示原因', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);

    owner.startLink('attr-2');
    expect(owner.canUnlink.value).toBe(false);
    expect(await owner.finishLink('dict-1')).toBe(true);
    expect(owner.linking.value).toBeNull();
    expect(api.bindWrites.at(-1)).toMatchObject({ attrId: 'attr-2', dict: 'dict-1' });
    expect(summary(owner)[1]).toEqual(['TBMC', 'SELECT', false, 'dict-1', '地类编码']);

    // 已关联（即使控件为 SELECT）也允许解除关联
    owner.startLink('attr-2');
    expect(owner.canUnlink.value).toBe(true);
    api.state.fail = true;
    expect(await owner.finishLink(null)).toBe(false);
    expect(owner.linking.value).toBe('attr-2');
    expect(owner.linkError.value).toBe('关联字典失败');

    api.state.fail = false;
    expect(await owner.finishLink(null)).toBe(true);
    expect(owner.linking.value).toBeNull();
    expect(api.bindWrites.at(-1)).toMatchObject({ attrId: 'attr-2', dict: '' });
    expect(summary(owner)[1]).toEqual(['TBMC', 'INPUT', false, null, null]);
  });

  it('关联字典提交中不能取消关闭或重复提交', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);
    api.state.hold = true;

    owner.startLink('attr-1');
    const saving = owner.finishLink('dict-1');
    await vi.waitFor(() => expect(api.bindWrites).toHaveLength(1));
    expect(owner.linkPending.value).toBe(true);
    expect(owner.close()).toBe(false);
    owner.cancelLink();
    expect(owner.linking.value).toBe('attr-1');
    expect(await settledNow(owner.finishLink('dict-1'))).toBe(false);

    required(api.bindWrites[0], '关联写入').release();
    expect(await saving).toBe(true);
    expect(owner.linkPending.value).toBe(false);
    expect(owner.linking.value).toBeNull();
  });

  it('改名：首次按需读取 /layer/struct 并整表提交（保留扩展字段），成功后同步更新配置列表且不闪回旧名称', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);

    const result = owner.renameField('BSM', '  标识码 ');
    expect(names(owner)[0]).toEqual(['标识码', true]);
    expect(owner.savingNames.value).toBe(true);

    expect(await result).toBeNull();
    expect(api.structReads()).toBe(1);
    expect(names(owner)[0]).toEqual(['标识码', false]);
    expect(owner.savingNames.value).toBe(false);
    const [write] = api.writes;
    expect(write?.query).toEqual({ id: 'layer-1', resourceName: '土地资源' });
    expect(write?.body.map(attribute => [attribute.code, attribute.name])).toEqual([
      ['BSM', '标识码'],
      ['TBMC', '图斑名称'],
      ['GXSJ', '更新时间']
    ]);
    expect(write?.body[0]).toMatchObject({ attrId: null, extension: { keep: true } });
    await flushPromises();
    expect(names(owner)[0]).toEqual(['标识码', false]);
  });

  it('和现在显示的一样不提交；清空提交成 null', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);

    expect(await owner.renameField('TBMC', ' 图斑名称 ')).toBeNull();
    expect(await owner.renameField('BSM', '  ')).toBeNull();
    expect(api.writes).toHaveLength(0);

    expect(await owner.renameField('TBMC', '')).toBeNull();
    expect(api.writes[0]?.body[1]).toMatchObject({ code: 'TBMC', name: null });
    expect(names(owner)[1]).toEqual([null, false]);
  });

  it('同一资源一次只发一个改名：发送期间改的名字等它结束后一起发，带上前一次的结果', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);
    api.state.hold = true;

    const first = owner.renameField('BSM', '标识码');
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    const second = owner.renameField('TBMC', '图斑');
    const third = owner.renameField('GXSJ', '时间');
    await flushPromises();
    expect(api.writes).toHaveLength(1);
    expect(names(owner)).toEqual([
      ['标识码', true],
      ['图斑', true],
      ['时间', true]
    ]);

    api.state.hold = false;
    required(api.writes[0], '第一次提交').release();
    expect(await first).toBeNull();
    expect(await Promise.all([second, third])).toEqual([null, null]);
    expect(api.writes).toHaveLength(2);
    expect(api.writes[1]?.body.map(attribute => attribute.name)).toEqual(['标识码', '图斑', '时间']);
  });

  it('改名失败时恢复原来的名称，返回带原因的提示；之后还能再改', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);
    api.state.fail = true;

    expect(await owner.renameField('TBMC', '新名称')).toBe('「图斑名称」的名称保存失败：名称不合法');
    expect(names(owner)[1]).toEqual(['图斑名称', false]);
    expect(owner.savingNames.value).toBe(false);

    api.state.fail = false;
    expect(await owner.renameField('TBMC', '新名称')).toBeNull();
    expect(names(owner)[1]).toEqual(['新名称', false]);
  });

  it('改名每次读取最新详情整表提交，不会用过期缓存覆盖导入后的属性；找不到字段代码时报错不静默成功', async () => {
    const api = backend();
    const { owner, client } = host();
    await openLoaded(owner);

    // 第一次改名写入了 detail 缓存
    expect(await owner.renameField('BSM', '标识码')).toBeNull();
    expect(api.writes).toHaveLength(1);

    // 模拟导入 Excel 后后端属性表新增字段并更新已有字段，且查询配置页无 detail 观察者，invalidate 只标过期不重拉
    const { data: detailData } = resourceDetailResponse('layer-1');
    api.setServerAttributes([
      ...detailData.attributes.map(item => (item.code === 'BSM' ? { ...item, name: '标识码' } : item)),
      {
        ...required(detailData.attributes[1], '第二个字段'),
        attrId: 'attr-3',
        name: '更新时间',
        code: 'GXSJ',
        fieldType: 'Date'
      },
      {
        ...required(detailData.attributes[1], '第二个字段'),
        attrId: 'attr-imported',
        name: '导入新增字段',
        code: 'IMPORTED',
        fieldType: 'String'
      }
    ]);
    await client.invalidateQueries({ queryKey: ['resource-management', 'detail'] });

    // 第二次改名必须以最新详情为底提交，保留导入新增的 IMPORTED
    expect(await owner.renameField('TBMC', '新图斑名')).toBeNull();
    expect(api.writes).toHaveLength(2);
    expect(api.writes[1]?.body.map(item => [item.code, item.name])).toEqual([
      ['BSM', '标识码'],
      ['TBMC', '新图斑名'],
      ['GXSJ', '更新时间'],
      ['IMPORTED', '导入新增字段']
    ]);

    // 后端最新详情里找不到该字段代码时明确报错，不发 PUT 也不静默成功
    api.setServerAttributes(detailData.attributes.filter(item => item.code !== 'GXSJ'));
    const error = await owner.renameField('GXSJ', '时间');
    expect(error).toContain('「更新时间」的名称保存失败');
    expect(api.writes).toHaveLength(2);
    expect(names(owner)[2]).toEqual(['更新时间', false]);
  });

  it('换会话：清掉打开的资源、弹窗、启停状态和改名队列，旧响应不报告结果', async () => {
    const api = backend();
    const { owner, session } = host();
    await openLoaded(owner);
    api.state.hold = true;
    api.state.fail = true;

    const statusOp = owner.toggleEnabled('attr-1');
    const first = owner.renameField('BSM', '标识码');
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    await vi.waitFor(() => expect(api.statusWrites).toHaveLength(1));
    const second = owner.renameField('TBMC', '图斑');

    session.start({
      token: createTestJwtExpiringAt(Date.now() + 7_200_000),
      user: { loginName: 'admin', role: Role.admin }
    });
    expect(await settledNow(second)).toBeNull();
    required(api.writes[0], '改名提交').release();
    required(api.statusWrites[0], '启停提交').release();

    expect(await first).toBeNull();
    expect(await statusOp).toBeNull();
    expect(api.writes).toHaveLength(1);
    expect(owner.target.value).toBeNull();
    expect(owner.savingNames.value).toBe(false);
  });
});
