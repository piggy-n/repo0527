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
import { useDictionaryStore } from '@/shared/dictionary/store';
import { configureHttp } from '@/shared/http/configure';
import { required } from '@/shared/testing/required';
import { useQueryConfigStore } from '../store';
import { resourceDetailResponse, resourceRow } from '../test-data';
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

// 详情样本的两个字段（BSM 没有名称）再加一个日期字段；整表保存写回后端，之后的读取拿到新名称
function backend() {
  const { data } = resourceDetailResponse('layer-1');
  const updated = {
    ...required(data.attributes[1], '第二个字段'),
    attrId: 'attr-3',
    name: '更新时间',
    code: 'GXSJ',
    fieldType: 'Date'
  };
  let attributes: Record<string, unknown>[] = [...data.attributes, updated];
  const state = { hold: false, fail: false };
  const writes: StructWrite[] = [];
  server.use(
    mock.get('/backend/resource-management/layer/struct', ({ request }) => {
      const id = new URL(request.url).searchParams.get('id') ?? '';
      return HttpResponse.json({ code: 200, data: { ...data, id, attributes } });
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
      return HttpResponse.json({ code: 200, data: null });
    })
  );
  return { state, writes };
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
  const dictionaries = useDictionaryStore();
  const category = required(dictionaries.addCategory('国土调查'), '分类');
  const dictionaryId = required(dictionaries.addDictionary(category, '地类编码'), '字典');
  return { owner, session, wrapper, dictionaries, dictionaryId, store: useQueryConfigStore() };
}

async function openLoaded(owner: ReturnType<typeof useQueryConfig>) {
  owner.open(resourceRow({ id: 'layer-1' }));
  await vi.waitFor(() => expect(owner.rows.value).toHaveLength(3));
}

const summary = (owner: ReturnType<typeof useQueryConfig>) =>
  owner.rows.value.map(({ code, config, dictionary }) => [
    code,
    config.control,
    config.enabled,
    dictionary?.name ?? null
  ]);

// 应当已经有结果的改名：和下一轮事件赛跑，没结束时报断言失败而不是超时
const settledNow = (result: Promise<string | null>) =>
  Promise.race([result, new Promise(resolve => setTimeout(() => resolve('pending'), 0))]);

const names = (owner: ReturnType<typeof useQueryConfig>) =>
  owner.rows.value.map(({ name, saving }) => [name, saving]);

describe('useQueryConfig', () => {
  it('没配置过的字段：日期类型用日期控件，其余用输入框；默认启用、未关联', async () => {
    backend();
    const { owner } = host();

    await openLoaded(owner);

    expect(summary(owner)).toEqual([
      ['BSM', 'input', true, null],
      ['TBMC', 'input', true, null],
      ['GXSJ', 'datetime', true, null]
    ]);
  });

  it('控件类型、启用改了立即写进 store，再打开同一资源仍在', async () => {
    backend();
    const { owner, store } = host();
    await openLoaded(owner);

    owner.setEnabled('GXSJ', false);
    owner.setControl('BSM', 'datetime');

    expect(store.fields('layer-1')).toMatchObject({ GXSJ: { enabled: false }, BSM: { control: 'datetime' } });
    expect(owner.close()).toBe(true);
    await openLoaded(owner);
    expect(summary(owner)).toEqual([
      ['BSM', 'datetime', true, null],
      ['TBMC', 'input', true, null],
      ['GXSJ', 'datetime', false, null]
    ]);
  });

  it('改成下拉而没有字典时先关联：取消不变，选定后控件和字典一起生效；有字典后再换下拉直接生效', async () => {
    backend();
    const { owner, dictionaryId } = host();
    await openLoaded(owner);

    owner.setControl('TBMC', 'multiple');
    expect(owner.linking.value).toEqual({ code: 'TBMC', control: 'multiple' });
    expect(owner.canUnlink.value).toBe(false);
    owner.finishLink();
    expect(summary(owner)[1]).toEqual(['TBMC', 'input', true, null]);

    owner.setControl('TBMC', 'multiple');
    owner.finishLink(dictionaryId);
    expect(summary(owner)[1]).toEqual(['TBMC', 'multiple', true, '地类编码']);

    owner.setControl('TBMC', 'single');
    expect(owner.linking.value).toBeNull();
    expect(summary(owner)[1]).toEqual(['TBMC', 'single', true, '地类编码']);
  });

  it('解除关联只给非下拉的行：下拉的点了不变；输入框的可以；取消不改', async () => {
    backend();
    const { owner, dictionaryId } = host();
    await openLoaded(owner);
    owner.startLink('BSM');
    owner.finishLink(dictionaryId);
    owner.setControl('TBMC', 'single');
    owner.finishLink(dictionaryId);

    owner.startLink('TBMC');
    expect(owner.canUnlink.value).toBe(false);
    owner.finishLink(null);
    expect(owner.rows.value[1]?.dictionary?.id).toBe(dictionaryId);

    owner.startLink('BSM');
    expect(owner.canUnlink.value).toBe(true);
    owner.finishLink();
    expect(owner.rows.value[0]?.dictionary?.id).toBe(dictionaryId);
    owner.startLink('BSM');
    owner.finishLink(null);
    expect(owner.rows.value[0]?.dictionary).toBeUndefined();
  });

  it('关联的字典被删除后按未关联显示；下拉行再换下拉要先选字典', async () => {
    backend();
    const { owner, dictionaries, dictionaryId } = host();
    await openLoaded(owner);
    owner.setControl('BSM', 'single');
    owner.finishLink(dictionaryId);

    dictionaries.removeDictionary(dictionaryId);

    expect(summary(owner)[0]).toEqual(['BSM', 'single', true, null]);
    owner.setControl('BSM', 'multiple');
    expect(owner.linking.value).toEqual({ code: 'BSM', control: 'multiple' });
  });

  it('改名：马上显示、整表提交（只换这个名称，其余字段和扩展字段原样带回），成功后不闪回旧名称', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);

    const result = owner.renameField('BSM', '  标识码 ');
    expect(names(owner)[0]).toEqual(['标识码', true]);
    expect(owner.savingNames.value).toBe(true);

    expect(await result).toBeNull();
    // 保存成功的这一刻详情还没换上来，名称也不回到旧的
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

  it('同一资源一次只发一个：发送期间改的名字等它结束后一起发，带上前一次的结果', async () => {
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

  it('失败时恢复原来的名称，返回带原因的提示；之后还能再改', async () => {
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

  it('改名发送中照样能离开；结果记在原来的资源上，回来时是新名称', async () => {
    const api = backend();
    const { owner } = host();
    await openLoaded(owner);
    api.state.hold = true;

    const result = owner.renameField('BSM', '标识码');
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    expect(owner.close()).toBe(true);
    required(api.writes[0], '提交').release();
    expect(await result).toBeNull();

    await openLoaded(owner);
    expect(names(owner)[0]).toEqual(['标识码', false]);
  });

  it('页面销毁：发送中的照样发完，不报告结果；等着的不再发', async () => {
    const api = backend();
    const { owner, wrapper } = host();
    await openLoaded(owner);
    api.state.hold = true;
    const first = owner.renameField('BSM', '标识码');
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    const second = owner.renameField('TBMC', '图斑');

    wrapper.unmount();
    api.state.fail = true;
    required(api.writes[0], '提交').release();

    expect(await first).toBeNull();
    expect(await settledNow(second)).toBeNull();
    expect(api.writes).toHaveLength(1);
  });

  it('换会话：发送中的改名不报告结果、不再发等着的；清掉打开的资源和保存的配置', async () => {
    const api = backend();
    const { owner, session, store } = host();
    await openLoaded(owner);
    owner.setEnabled('BSM', false);
    api.state.hold = true;
    api.state.fail = true;
    const first = owner.renameField('BSM', '标识码');
    await vi.waitFor(() => expect(api.writes).toHaveLength(1));
    const second = owner.renameField('TBMC', '图斑');

    session.start({
      token: createTestJwtExpiringAt(Date.now() + 7_200_000),
      user: { loginName: 'admin', role: Role.admin }
    });
    // 等着的在换会话时就结束了，不等发送中的
    expect(await settledNow(second)).toBeNull();
    required(api.writes[0], '提交').release();

    expect(await first).toBeNull();
    expect(api.writes).toHaveLength(1);
    expect(owner.target.value).toBeNull();
    expect(owner.savingNames.value).toBe(false);
    expect(store.fields('layer-1')).toBeUndefined();
  });
});
