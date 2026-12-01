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
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
  server.resetHandlers();
  localStorage.clear();
  configureHttp({});
});
afterAll(() => server.close());

// 详情样本的两个字段（BSM 没有名称）再加一个日期字段
function backend() {
  server.use(
    mock.get('/backend/resource-management/layer/struct', ({ request }) => {
      const id = new URL(request.url).searchParams.get('id') ?? '';
      const { data } = resourceDetailResponse(id);
      const updated = {
        ...required(data.attributes[1], '第二个字段'),
        attrId: 'attr-3',
        name: '更新时间',
        code: 'GXSJ',
        fieldType: 'Date'
      };
      return HttpResponse.json({ code: 200, data: { ...data, attributes: [...data.attributes, updated] } });
    })
  );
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

// 应当立即得到 false 的离开：和下一轮事件赛跑，挂起时报断言失败而不是超时
async function expectBlocked(result: Promise<boolean>) {
  expect(await Promise.race([result, new Promise(resolve => setTimeout(() => resolve('unexpected-pending'), 0))]))
    .toBe(false);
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
    expect(owner.editing.value).toBe(false);
  });

  it('下拉控件没关联字典时不保存并说明是哪些字段；关联后保存，再打开同一资源仍是保存的配置', async () => {
    backend();
    const { owner, dictionaryId } = host();
    await openLoaded(owner);

    owner.beginEdit();
    expect(owner.dirty.value).toBe(false);
    owner.setControl('TBMC', 'multiple');
    owner.setControl('BSM', 'single');
    owner.setEnabled('GXSJ', false);
    expect(owner.dirty.value).toBe(true);

    expect(owner.save()).toBe(false);
    expect(owner.error.value).toBe('下拉控件要关联字典：BSM、图斑名称');

    owner.startLink('TBMC');
    expect(owner.linkingRow.value?.code).toBe('TBMC');
    owner.finishLink(dictionaryId);
    owner.setControl('BSM', 'input');
    expect(owner.linking.value).toBeNull();
    expect(owner.save()).toBe(true);
    expect(owner.editing.value).toBe(false);

    expect(await owner.close()).toBe(true);
    await openLoaded(owner);
    expect(summary(owner)).toEqual([
      ['BSM', 'input', true, null],
      ['TBMC', 'multiple', true, '地类编码'],
      ['GXSJ', 'datetime', false, null]
    ]);
  });

  it('改回原样不算修改；关联弹窗：取消不改、null 解除关联；不在编辑时打不开', async () => {
    backend();
    const { owner, dictionaryId } = host();
    await openLoaded(owner);

    owner.startLink('TBMC');
    expect(owner.linking.value).toBeNull();

    owner.beginEdit();
    owner.setEnabled('BSM', false);
    owner.setEnabled('BSM', true);
    expect(owner.dirty.value).toBe(false);

    owner.startLink('TBMC');
    owner.finishLink(dictionaryId);
    owner.startLink('TBMC');
    owner.finishLink();
    expect(owner.rows.value[1]?.dictionary?.id).toBe(dictionaryId);
    owner.startLink('TBMC');
    owner.finishLink(null);
    expect(owner.rows.value[1]?.dictionary).toBeUndefined();
    expect(owner.dirty.value).toBe(false);
  });

  it('关联的字典被删除后按未关联显示和保存', async () => {
    backend();
    const { owner, dictionaries, dictionaryId, store } = host();
    await openLoaded(owner);
    owner.beginEdit();
    owner.startLink('BSM');
    owner.finishLink(dictionaryId);
    owner.save();

    dictionaries.removeDictionary(dictionaryId);

    expect(owner.rows.value[0]?.dictionary).toBeUndefined();
    owner.beginEdit();
    owner.setControl('BSM', 'single');
    expect(owner.save()).toBe(false);
    owner.setControl('BSM', 'input');
    owner.setEnabled('TBMC', false);
    expect(owner.save()).toBe(true);
    expect(store.fields('layer-1')?.BSM?.dictionaryId).toBeNull();
  });

  it('有未保存的修改时返回列表要确认：继续编辑留着草稿，放弃后关闭', async () => {
    backend();
    const { owner } = host();
    await openLoaded(owner);
    owner.beginEdit();
    owner.setControl('BSM', 'datetime');

    const kept = owner.close();
    expect(owner.confirming.value).toBe(true);
    owner.answerDiscard(false);
    expect(await kept).toBe(false);
    expect(owner.editing.value).toBe(true);

    const left = owner.close();
    owner.answerDiscard(true);
    expect(await left).toBe(true);
    expect(owner.target.value).toBeNull();
    expect(owner.editing.value).toBe(false);
  });

  it('同一时间只有一个确认：确认中再离开立即不允许，不共用前一次的回答', async () => {
    backend();
    const { owner } = host();
    await openLoaded(owner);
    owner.beginEdit();
    owner.setEnabled('BSM', false);

    const first = owner.close();
    expect(owner.confirming.value).toBe(true);
    await expectBlocked(owner.close());
    await expectBlocked(owner.allowLeave());
    await expectBlocked(owner.cancelEdit().then(() => !owner.editing.value));
    owner.answerDiscard(false);
    expect(await first).toBe(false);
    expect(owner.editing.value).toBe(true);
    expect(owner.target.value?.id).toBe('layer-1');
  });

  it.each(['session', 'unmount'] as const)('确认期间 %s 变化：等着的离开得到 false，之后的回答不再关闭', async kind => {
    backend();
    const { owner, session, wrapper } = host();
    await openLoaded(owner);
    owner.beginEdit();
    owner.setEnabled('BSM', false);

    const leaving = owner.close();
    expect(owner.confirming.value).toBe(true);
    if (kind === 'session') {
      session.start({ token: createTestJwtExpiringAt(Date.now() + 7_200_000), user: { loginName: 'new', role: Role.admin } });
    } else {
      wrapper.unmount();
    }
    await expectBlocked(leaving);
    expect(owner.confirming.value).toBe(false);
    const target = owner.target.value;
    owner.answerDiscard(true);
    await flushPromises();
    expect(owner.target.value).toBe(target);
  });

  it('换会话时清掉打开的资源、草稿和保存的配置', async () => {
    backend();
    const { owner, session, store } = host();
    await openLoaded(owner);
    owner.beginEdit();
    owner.setEnabled('BSM', false);
    owner.save();
    owner.beginEdit();

    session.start({
      token: createTestJwtExpiringAt(Date.now() + 7_200_000),
      user: { loginName: 'admin', role: Role.admin }
    });
    await flushPromises();

    expect(owner.target.value).toBeNull();
    expect(owner.editing.value).toBe(false);
    expect(store.fields('layer-1')).toBeUndefined();
  });
});
