import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, type JsonBodyType, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, shallowRef } from 'vue';
import { ApiError } from '@/shared/http/errors';
import type { ResourceTreeCategory, ResourceTreeLayer } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import type { FeatureRecord } from '../api';
import type { DetailSpec } from '../detail-fields';
import { NO_FILTER } from '../feature-filter';
import { resourceMapKeys } from '../queries';
import type { ResourceDisplay, ResourceLayersState } from '../resource-layers';
import { type FeatureSearch, SEARCH_DELAY, useFeatureSearch } from './useFeatureSearch';

// 测试用的搜索登记，不依赖真实资源的登记：学校点按名称和代码搜，产业面只按名称搜，别的资源都没登记
const SPECS = vi.hoisted(
  (): ReadonlyMap<string, DetailSpec> =>
    new Map([
      [
        'csxhjctb_xxp',
        {
          title: ['name'],
          category: ['type'],
          fields: [
            { field: 'name', label: '名称' },
            { field: 'code', label: '代码' },
            { field: 'type', label: '办学类型' }
          ],
          search: { name: 'name', code: 'code' }
        }
      ],
      [
        'csxhjctb_cya',
        { title: ['name'], category: [], fields: [{ field: 'name', label: '地块名称' }], search: { name: 'name' } }
      ]
    ])
);
vi.mock('../detail-fields', async importOriginal => {
  const actual = await importOriginal<typeof import('../detail-fields')>();
  return { ...actual, detailSpecOf: (code: string) => SPECS.get(code) ?? null };
});

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});

afterAll(() => {
  server.close();
});

function layer(code: string, geoType: ResourceTreeLayer['geoType'], ...yearList: [number, ...number[]]) {
  return { code, name: `${code} 的名称`, geoType, yearList };
}

// 学校点能按办学类型过滤（filter-fields.ts 的登记），地类图斑没登记搜索
const tree: ResourceTreeCategory[] = [
  {
    code: null,
    name: '测试',
    children: [
      layer('bgdc_dltb', 'Polygon', 2022),
      layer('csxhjctb_xxp', 'Point', 2025),
      layer('csxhjctb_cya', 'Polygon', 2025, 2026)
    ]
  }
];

const display = (year: number): ResourceDisplay => ({
  added: true,
  checked: true,
  opacity: 1,
  year,
  labeled: false,
  filter: NO_FILTER
});

// 从上到下：地类图斑、学校点、产业面
const STATE: ResourceLayersState = {
  catalog: buildCatalog(tree),
  displays: new Map([
    ['bgdc_dltb', display(2022)],
    ['csxhjctb_xxp', display(2025)],
    ['csxhjctb_cya', display(2025)]
  ]),
  order: ['bgdc_dltb', 'csxhjctb_xxp', 'csxhjctb_cya']
};

function withDisplay(state: ResourceLayersState, code: string, change: Partial<ResourceDisplay>): ResourceLayersState {
  const current = required(state.displays.get(code), `${code} 的显示状态`);
  return { ...state, displays: new Map([...state.displays, [code, { ...current, ...change }]]) };
}

const SCHOOLS = 'csxhjctb_xxp_2025';
const PARCELS = 'csxhjctb_cya_2025';
// 只勾小学
const PRIMARY = withDisplay(STATE, 'csxhjctb_xxp', { filter: { type: ['小学'] } });

const guid = (index: number) => index.toString(16).padStart(32, '0');
const school = (index: number, type = '小学'): FeatureRecord => ({ guid: guid(index), name: `学校 ${index}`, type });
// 从 first 起 n 所学校
const schools = (first: number, n: number, type = '小学') =>
  Array.from({ length: n }, (_, offset) => school(first + offset, type));
const page = (total: number, list: readonly FeatureRecord[]) => ({ total, list });
const named = (words: string) => `"name" LIKE '%${words}%'`;
const FAILURE = { success: false, code: 500, data: null, msg: '系统异常' };

interface SearchRequest {
  readonly layerCode: string;
  readonly conditions: string;
  readonly pageNum: number;
}

/** 属性查询：按图层编码、条件和页码返回；记下请求 */
function mockSearch(respond: (request: SearchRequest) => JsonBodyType | Promise<JsonBodyType>) {
  const requests: SearchRequest[] = [];
  server.use(
    mock.get('/backend/api/query/attr/page', async ({ request }) => {
      const params = new URL(request.url).searchParams;
      const received = {
        layerCode: params.get('layerCode') ?? '',
        conditions: params.get('conditions') ?? '',
        pageNum: Number(params.get('pageNum'))
      };
      requests.push(received);
      return HttpResponse.json(await respond(received));
    })
  );
  return requests;
}

/** 由测试放行的响应 */
function gate() {
  let release: (() => void) | undefined;
  const opened = new Promise<void>(resolve => {
    release = resolve;
  });
  return { opened, open: () => release?.() };
}

function setup(state = STATE) {
  // 资源的状态、校验结果可以由用例中途改变
  const errors = shallowRef<ReadonlyMap<string, readonly string[]>>(new Map());
  const resources = { state: shallowRef(state), configErrors: computed(() => errors.value) };
  let owner: FeatureSearch | undefined;
  const Host = defineComponent({
    setup() {
      owner = useFeatureSearch(resources);
      return () => null;
    }
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  return { owner: required(owner, '搜索的拥有者'), resources, errors, queryClient, wrapper };
}

// 输入后回车
function search(owner: FeatureSearch, text: string) {
  owner.input(text);
  owner.submit();
}

const kindOf = (owner: FeatureSearch) => owner.state.value.kind;
const codesOf = (owner: FeatureSearch) => owner.targets.value.map(target => target.resource.code);

// 结果的 guid；不是结果时是状态的种类
function listed(owner: FeatureSearch): readonly string[] | string {
  const state = owner.state.value;
  return state.kind === 'results' ? state.candidates.map(candidate => candidate.guid) : state.kind;
}

// 结果的统计和翻页；不是结果时是状态的种类
function summaryOf(owner: FeatureSearch) {
  const state = owner.state.value;
  if (state.kind !== 'results') {
    return state.kind;
  }
  const { key, total, scanned, filtered, stale, hasMore, more } = state;
  return { text: key.text, total, scanned, filtered, stale, hasMore, more: more.kind };
}

async function settled(owner: FeatureSearch) {
  await vi.waitFor(() => expect(kindOf(owner)).toBe('results'));
}

const fetchStatusOf = (queryClient: QueryClient, layerCode: string, conditions: string) =>
  queryClient.getQueryState(resourceMapKeys.search(layerCode, conditions))?.fetchStatus;

describe('useFeatureSearch：能搜的资源', () => {
  it('画在地图上、登记了搜索的，从上到下，默认第一个；没加入、隐藏、被拦下的不列；一个都没有时 unavailable', () => {
    const { owner, resources, errors } = setup();

    expect(codesOf(owner)).toStrictEqual(['csxhjctb_xxp', 'csxhjctb_cya']);
    expect(owner.target.value?.layerCode).toBe(SCHOOLS);
    expect(owner.labels.value).toStrictEqual({ name: '名称', code: '代码' });
    expect(kindOf(owner)).toBe('idle');

    resources.state.value = withDisplay(STATE, 'csxhjctb_xxp', { checked: false });
    expect(codesOf(owner)).toStrictEqual(['csxhjctb_cya']);
    expect(owner.labels.value).toStrictEqual({ name: '地块名称', code: null });

    resources.state.value = withDisplay(resources.state.value, 'csxhjctb_cya', { added: false });
    expect(codesOf(owner)).toStrictEqual([]);
    expect(kindOf(owner)).toBe('unavailable');

    resources.state.value = STATE;
    errors.value = new Map([['csxhjctb_xxp', ['图层不合法']]]);
    expect(codesOf(owner)).toStrictEqual(['csxhjctb_cya']);
    errors.value = new Map([['csxhjctb_cya', ['图层不合法']], ['csxhjctb_xxp', ['图层不合法']]]);
    expect([owner.target.value, owner.labels.value, kindOf(owner)]).toStrictEqual([null, null, 'unavailable']);
  });

  it('只改透明度时能搜的资源和状态都还是同一个对象，结果不重筛', async () => {
    mockSearch(() => page(2, schools(1, 2)));
    const { owner, resources } = setup();
    search(owner, '学校');
    await settled(owner);
    const targets = owner.targets.value;
    const state = owner.state.value;

    resources.state.value = withDisplay(STATE, 'csxhjctb_xxp', { opacity: 0.5 });

    expect(owner.targets.value).toBe(targets);
    expect(owner.state.value).toBe(state);
  });

  it('choose：换资源并马上按输入框的字搜；选的不能搜了先用第一个，又能搜时回到它；选不能搜的抛错', async () => {
    const requests = mockSearch(() => page(0, []));
    const { owner, resources } = setup();

    owner.input('宏');
    owner.choose('csxhjctb_cya');

    expect(owner.target.value?.layerCode).toBe(PARCELS);
    expect(kindOf(owner)).toBe('searching');
    await settled(owner);
    expect(requests).toStrictEqual([{ layerCode: PARCELS, conditions: named('宏'), pageNum: 1 }]);

    resources.state.value = withDisplay(STATE, 'csxhjctb_cya', { checked: false });
    expect(owner.target.value?.layerCode).toBe(SCHOOLS);
    resources.state.value = STATE;
    expect(owner.target.value?.layerCode).toBe(PARCELS);

    expect(() => owner.choose('bgdc_dltb')).toThrow('资源 bgdc_dltb 不能搜索');
    expect(owner.target.value?.layerCode).toBe(PARCELS);
  });
});

describe('useFeatureSearch：输入', () => {
  it('停下输入 300 毫秒才搜，再输入就重新计时', async () => {
    vi.useFakeTimers();
    const requests = mockSearch(() => page(0, []));
    const { owner } = setup();

    owner.input('宏');
    await vi.advanceTimersByTimeAsync(SEARCH_DELAY - 100);
    owner.input('宏达');
    await vi.advanceTimersByTimeAsync(SEARCH_DELAY - 1);
    expect([owner.keyword.value, kindOf(owner), requests.length]).toStrictEqual(['宏达', 'idle', 0]);

    await vi.advanceTimersByTimeAsync(1);
    await settled(owner);
    expect(requests.map(({ conditions }) => conditions)).toStrictEqual([named('宏达')]);
  });

  it('回车马上搜，等着的防抖不再多发；清空马上回到 idle，不发请求', async () => {
    vi.useFakeTimers();
    const requests = mockSearch(() => page(1, [school(1)]));
    const { owner } = setup();

    search(owner, '宏达');
    expect(kindOf(owner)).toBe('searching');
    await settled(owner);
    await vi.advanceTimersByTimeAsync(SEARCH_DELAY);
    expect(requests).toHaveLength(1);

    owner.input('华');
    owner.input(' ');
    expect(kindOf(owner)).toBe('idle');
    await vi.advanceTimersByTimeAsync(SEARCH_DELAY);
    expect([kindOf(owner), requests.length]).toStrictEqual(['idle', 1]);
  });

  it('只剩会被去掉的字符时 idle、不发请求；18 位代码按登记的代码字段精确查', async () => {
    const requests = mockSearch(() => page(0, []));
    const { owner } = setup();

    search(owner, ' %_ ');
    expect(kindOf(owner)).toBe('idle');

    search(owner, '12320000mb0000000x');
    await settled(owner);
    expect(requests.map(({ conditions }) => conditions)).toStrictEqual([`"code" = '12320000MB0000000X'`]);
    const state = owner.state.value;
    expect(state.kind === 'results' && [state.key.match, state.key.text]).toStrictEqual([null, '12320000mb0000000x']);
  });
});

describe('useFeatureSearch：结果', () => {
  it('按当前的过滤筛（同点选的后端结果），没有 guid 的不算；改过滤只重筛，不重查', async () => {
    const records = [school(1), school(2, '初级中学'), { name: '没有主键的学校', type: '小学' }];
    const requests = mockSearch(() => page(3, records));
    const { owner, resources } = setup(PRIMARY);
    search(owner, '学校');
    await settled(owner);

    expect(listed(owner)).toStrictEqual([guid(1)]);
    expect(summaryOf(owner)).toMatchObject({ total: 3, scanned: 3, filtered: true });

    resources.state.value = withDisplay(STATE, 'csxhjctb_xxp', { filter: { type: ['初级中学'] } });
    expect(listed(owner)).toStrictEqual([guid(2)]);
    resources.state.value = STATE;
    expect(listed(owner)).toStrictEqual([guid(1), guid(2)]);
    expect(summaryOf(owner)).toMatchObject({ filtered: false });

    await new Promise(resolve => setTimeout(resolve, 0));
    expect(requests).toHaveLength(1);
  });

  it('过滤着时第一页一个都不符合、后面还有页：同一次查询接着查第 2 页', async () => {
    const requests = mockSearch(({ pageNum }) =>
      page(30, pageNum === 1 ? schools(1, 20, '初级中学') : [school(21), school(22, '初级中学')])
    );
    const { owner } = setup(PRIMARY);
    search(owner, '学校');
    await settled(owner);

    expect(requests.map(({ pageNum }) => pageNum)).toStrictEqual([1, 2]);
    expect(listed(owner)).toStrictEqual([guid(21)]);
    expect(summaryOf(owner)).toMatchObject({ total: 30, scanned: 30, hasMore: false });
  });

  it('统计：后端的总数、已经查过的条数（筛之前的），还有没查的', async () => {
    mockSearch(({ pageNum }) => page(45, schools(pageNum * 20 - 19, pageNum === 3 ? 5 : 20)));
    const { owner } = setup();
    search(owner, '学校');
    await settled(owner);

    expect(summaryOf(owner)).toStrictEqual({
      text: '学校',
      total: 45,
      scanned: 20,
      filtered: false,
      stale: false,
      hasMore: true,
      more: 'idle'
    });
  });

  it('加载更多：接在后面、按 guid 去重；加载中再调不发请求；失败时 more 是 failed，retry 再请求这一页', async () => {
    const second = gate();
    let secondTries = 0;
    const requests = mockSearch(async ({ pageNum }) => {
      if (pageNum === 1) {
        return page(45, schools(1, 20));
      }
      if (pageNum === 3) {
        return page(45, schools(41, 5));
      }
      secondTries += 1;
      await second.opened;
      // 第一次失败；再查时第一条和上一页的最后一条重复
      return secondTries === 1 ? FAILURE : page(45, schools(20, 20));
    });
    const { owner } = setup();
    search(owner, '学校');
    await settled(owner);

    owner.loadMore();
    await vi.waitFor(() => expect(summaryOf(owner)).toMatchObject({ more: 'loading' }));
    owner.loadMore();
    second.open();
    await vi.waitFor(() => expect(summaryOf(owner)).toMatchObject({ more: 'failed', hasMore: true }));
    expect(listed(owner)).toHaveLength(20);
    const failed = owner.state.value;
    expect(failed.kind === 'results' && failed.more.kind === 'failed' && failed.more.error).toBeInstanceOf(ApiError);

    owner.retry();
    await vi.waitFor(() => expect(listed(owner)).toHaveLength(39));
    expect(summaryOf(owner)).toMatchObject({ scanned: 40, hasMore: true, more: 'idle' });

    owner.loadMore();
    await vi.waitFor(() => expect(listed(owner)).toHaveLength(44));
    expect(summaryOf(owner)).toMatchObject({ scanned: 45, hasMore: false });
    owner.loadMore();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(requests.map(({ pageNum }) => pageNum)).toStrictEqual([1, 2, 2, 3]);
  });

  it('第一批失败：failed；retry 期间是 searching，之后是结果；同一个关键字回车也重查', async () => {
    const retried = gate();
    let calls = 0;
    const requests = mockSearch(async () => {
      calls += 1;
      if (calls === 2) {
        await retried.opened;
      }
      return calls % 2 === 1 ? FAILURE : page(1, [school(calls)]);
    });
    const { owner } = setup();
    search(owner, '学校');
    await vi.waitFor(() => expect(kindOf(owner)).toBe('failed'));
    const failed = owner.state.value;
    expect(failed.kind === 'failed' && failed.error).toBeInstanceOf(ApiError);

    owner.retry();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(kindOf(owner)).toBe('searching');
    retried.open();
    await vi.waitFor(() => expect(listed(owner)).toStrictEqual([guid(2)]));

    search(owner, '鼓楼');
    await vi.waitFor(() => expect(kindOf(owner)).toBe('failed'));
    owner.submit();
    await vi.waitFor(() => expect(listed(owner)).toStrictEqual([guid(4)]));
    expect(requests.map(({ conditions }) => conditions)).toStrictEqual([
      named('学校'),
      named('学校'),
      named('鼓楼'),
      named('鼓楼')
    ]);
  });

  it('第一批失败后改的输入拼出同样的条件（多了会被去掉的字符、代码换了大小写）：回车也马上重查', async () => {
    let calls = 0;
    const requests = mockSearch(() => {
      calls += 1;
      return calls % 2 === 1 ? FAILURE : page(1, [school(calls)]);
    });
    const { owner } = setup();
    search(owner, '学校');
    await vi.waitFor(() => expect(kindOf(owner)).toBe('failed'));

    search(owner, '学校%');
    await vi.waitFor(() => expect(listed(owner)).toStrictEqual([guid(2)]));
    search(owner, '12320000mb0000000x');
    await vi.waitFor(() => expect(kindOf(owner)).toBe('failed'));
    search(owner, '12320000MB0000000X');
    await vi.waitFor(() => expect(listed(owner)).toStrictEqual([guid(4)]));
    // 失败后换成别的条件：查询按新的 key 自己请求，只发一次
    search(owner, '鼓楼');
    await vi.waitFor(() => expect(kindOf(owner)).toBe('failed'));
    search(owner, '宏达');
    await vi.waitFor(() => expect(listed(owner)).toStrictEqual([guid(6)]));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(requests.map(({ conditions }) => conditions)).toStrictEqual([
      named('学校'),
      named('学校'),
      `"code" = '12320000MB0000000X'`,
      `"code" = '12320000MB0000000X'`,
      named('鼓楼'),
      named('宏达')
    ]);
  });

  it('两次输入拼出同样的条件：不重查，结果的 text 是这次的输入（"没有找到"里写它）', async () => {
    const requests = mockSearch(() => page(0, []));
    const { owner } = setup();
    search(owner, '12320000mb0000000x');
    await settled(owner);
    search(owner, '12320000MB0000000X');
    expect(summaryOf(owner)).toMatchObject({ text: '12320000MB0000000X', stale: false });

    search(owner, '学校%');
    await vi.waitFor(() => expect(summaryOf(owner)).toMatchObject({ text: '学校%', stale: false }));
    search(owner, '学校');
    const state = owner.state.value;
    expect(state.kind === 'results' && [state.key.text, state.key.match, state.stale]).toStrictEqual([
      '学校',
      '学校',
      false
    ]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(requests.map(({ conditions }) => conditions)).toStrictEqual([
      `"code" = '12320000MB0000000X'`,
      named('学校')
    ]);
  });
});

describe('useFeatureSearch：换条件', () => {
  it('换关键字：新的结果到以前显示上一次的（stale），没有更多；到了以后换成新的', async () => {
    const later = gate();
    mockSearch(async ({ conditions }) => {
      if (conditions === named('宏达')) {
        return page(25, [school(1)]);
      }
      await later.opened;
      return page(1, [school(2)]);
    });
    const { owner } = setup();
    search(owner, '宏达');
    await settled(owner);

    search(owner, '鼓楼');

    expect([summaryOf(owner), listed(owner)]).toStrictEqual([
      { text: '宏达', total: 25, scanned: 20, filtered: false, stale: true, hasMore: false, more: 'idle' },
      [guid(1)]
    ]);
    later.open();
    await vi.waitFor(() => expect(summaryOf(owner)).toMatchObject({ text: '鼓楼', stale: false }));
    expect(listed(owner)).toStrictEqual([guid(2)]);
  });

  it('清空以后再搜：缓存里清空前的结果不拿来占位，是 searching', async () => {
    const later = gate();
    const { owner, queryClient } = setup();
    mockSearch(async ({ conditions }) => {
      if (conditions === named('宏达')) {
        return page(1, [school(1)]);
      }
      await later.opened;
      return page(1, [school(2)]);
    });
    search(owner, '宏达');
    await settled(owner);
    owner.input('');
    expect(kindOf(owner)).toBe('idle');

    search(owner, '鼓楼');

    expect(kindOf(owner)).toBe('searching');
    await vi.waitFor(() => expect(fetchStatusOf(queryClient, SCHOOLS, named('鼓楼'))).toBe('fetching'));
    expect(kindOf(owner)).toBe('searching');
    later.open();
    await vi.waitFor(() => expect(listed(owner)).toStrictEqual([guid(2)]));
  });

  it('换资源、换年份：不留上一个资源的结果，是 searching；旧请求取消', async () => {
    mockSearch(({ layerCode }) => {
      if (layerCode === PARCELS) {
        return new Promise(() => {});
      }
      return page(1, [school(layerCode === SCHOOLS ? 1 : 2)]);
    });
    const { owner, resources, queryClient } = setup();
    search(owner, '学校');
    await settled(owner);

    owner.choose('csxhjctb_cya');
    expect(kindOf(owner)).toBe('searching');
    await vi.waitFor(() => expect(fetchStatusOf(queryClient, PARCELS, named('学校'))).toBe('fetching'));
    expect(kindOf(owner)).toBe('searching');

    resources.state.value = withDisplay(STATE, 'csxhjctb_cya', { year: 2026 });
    expect(kindOf(owner)).toBe('searching');
    await vi.waitFor(() => expect(listed(owner)).toStrictEqual([guid(2)]));
    expect(owner.target.value?.layerCode).toBe('csxhjctb_cya_2026');
    expect(fetchStatusOf(queryClient, PARCELS, named('学校'))).toBe('idle');
  });

  it('晚到的不显示：第一次的响应晚于第二次到，状态仍是第二次的', async () => {
    const first = gate();
    mockSearch(async ({ conditions }) => {
      if (conditions === named('宏达')) {
        await first.opened;
        return page(1, [school(1)]);
      }
      return page(1, [school(2)]);
    });
    const { owner, queryClient } = setup();
    search(owner, '宏达');
    await vi.waitFor(() => expect(fetchStatusOf(queryClient, SCHOOLS, named('宏达'))).toBe('fetching'));
    search(owner, '鼓楼');
    await settled(owner);

    first.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect([summaryOf(owner), listed(owner)]).toStrictEqual([
      { text: '鼓楼', total: 1, scanned: 1, filtered: false, stale: false, hasMore: false, more: 'idle' },
      [guid(2)]
    ]);
  });

  it('资源取消勾选：unavailable，输入保留；重新勾上后按原来的输入再搜', async () => {
    const requests = mockSearch(() => page(1, [school(1)]));
    const only = withDisplay(STATE, 'csxhjctb_cya', { checked: false });
    const { owner, resources } = setup(only);
    search(owner, '学校');
    await settled(owner);

    resources.state.value = withDisplay(only, 'csxhjctb_xxp', { checked: false });
    expect([kindOf(owner), owner.keyword.value]).toStrictEqual(['unavailable', '学校']);

    resources.state.value = only;
    await settled(owner);
    expect(listed(owner)).toStrictEqual([guid(1)]);
    expect(requests.at(-1)).toStrictEqual({ layerCode: SCHOOLS, conditions: named('学校'), pageNum: 1 });
  });

  it('clear：清空关键字，回到 idle，选的资源保留', async () => {
    mockSearch(() => page(0, []));
    const { owner } = setup();
    owner.choose('csxhjctb_cya');
    search(owner, '地块');
    await settled(owner);

    owner.clear();

    expect([owner.keyword.value, kindOf(owner), owner.target.value?.layerCode]).toStrictEqual(['', 'idle', PARCELS]);
  });

  it('卸载：等着的防抖不再发请求，在途的请求取消', async () => {
    vi.useFakeTimers();
    const requests = mockSearch(({ conditions }) => (conditions === named('宏达') ? new Promise(() => {}) : page(0, [])));
    const { owner, wrapper, queryClient } = setup();
    search(owner, '宏达');
    await vi.waitFor(() => expect(fetchStatusOf(queryClient, SCHOOLS, named('宏达'))).toBe('fetching'));
    owner.input('鼓楼');

    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(SEARCH_DELAY);

    expect(requests).toHaveLength(1);
    expect(fetchStatusOf(queryClient, SCHOOLS, named('宏达'))).toBe('idle');
  });
});
