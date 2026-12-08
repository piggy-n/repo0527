import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, shallowRef } from 'vue';
import type { FeatureRecord } from './api';
import { FILTER_SCAN_PAGES } from './feature-query';
import { builtInMinZooms } from './min-zooms';
import {
  type FeatureKey,
  type FeatureSearchKey,
  type RelatedKey,
  resourceMapKeys,
  SEARCH_PAGE_SIZE,
  useFeatureDetailQuery,
  useFeatureSearchQuery,
  useIndustryStatsQuery,
  useRelatedRecordsQuery,
  useResourceCatalogQuery
} from './queries';
import { byIdFields, resourceTreeData, resourceTreeResponse } from './test-data';

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

// 每次请求都返回新的响应对象，用来验证结构共享：内容相同时缓存保留原来的树
function mockTree(data: () => unknown = resourceTreeData) {
  let requests = 0;
  server.use(
    mock.get('/backend/resource-map/base/tree', () => {
      requests++;
      return HttpResponse.json(resourceTreeResponse(data()));
    }),
    mock.get('*/resource-min-zooms.json', () => HttpResponse.json(builtInMinZooms()))
  );
  return () => requests;
}

let catalog: ReturnType<typeof useResourceCatalogQuery>;

const Host = defineComponent({
  setup() {
    catalog = useResourceCatalogQuery();
    return () => null;
  }
});

function mountHost() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
}

describe('useResourceCatalogQuery', () => {
  it('得出目录：按 code 去重', async () => {
    mockTree();
    mountHost();

    await vi.waitFor(() => expect(catalog.data.value).toBeDefined());
    expect([...(catalog.data.value?.resources.keys() ?? [])]).toStrictEqual([
      'bgdc_cjdcq',
      'bgdc_cjdcqjx',
      'bgdc_dltb',
      'csxhjctb_hydl',
      'csxhjctb_gyssp',
      'csxhjctb_lrdl',
      'szy_kt',
      'gtkjgh_czkfbj'
    ]);
  });

  it('刷新后内容没变：还是同一个目录对象；内容变了才得出新目录', async () => {
    let data = resourceTreeData();
    const requests = mockTree(() => data);
    mountHost();
    await vi.waitFor(() => expect(catalog.data.value).toBeDefined());
    const first = catalog.data.value;

    await catalog.refetch();
    expect(requests()).toBe(2);
    expect(catalog.data.value).toBe(first);

    data = resourceTreeData();
    data[2]?.children.pop();
    await catalog.refetch();
    expect(catalog.data.value).not.toBe(first);
    expect(catalog.data.value?.resources.has('gtkjgh_czkfbj')).toBe(false);
  });

  it('资源的最小显示级别来自部署的配置；配置变了，刷新后是新的目录（ADR 0137）', async () => {
    mockTree();
    let minZooms: Record<string, number> = { csxhjctb_lrdl: 12 };
    server.use(mock.get('*/resource-min-zooms.json', () => HttpResponse.json(minZooms)));
    mountHost();

    await vi.waitFor(() => expect(catalog.data.value).toBeDefined());
    const first = catalog.data.value;
    expect(first?.resources.get('csxhjctb_lrdl')?.minzoom).toBe(12);
    // 配置里没写的不限制，不按构建时带上的
    expect(first?.resources.get('bgdc_cjdcq')).not.toHaveProperty('minzoom');

    await catalog.refetch();
    expect(catalog.data.value).toBe(first);

    minZooms = { csxhjctb_lrdl: 10 };
    await catalog.refetch();
    expect(catalog.data.value?.resources.get('csxhjctb_lrdl')?.minzoom).toBe(10);
  });

  it('配置读不到时目录照常，用构建时带上的层级', async () => {
    mockTree();
    server.use(mock.get('*/resource-min-zooms.json', () => new HttpResponse(null, { status: 404 })));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mountHost();

    await vi.waitFor(() => expect(catalog.data.value).toBeDefined());
    expect(catalog.data.value?.resources.get('csxhjctb_lrdl')?.minzoom).toBe(9);
    expect(warn).toHaveBeenCalledOnce();
  });
});

const page = (list: unknown[]) => ({ total: list.length, list });

// 条件是 "guid" = '…'，取出其中的 guid
const guidOf = (request: Request) => (new URL(request.url).searchParams.get('conditions') ?? '').slice(10, 42);

describe('useFeatureDetailQuery', () => {
  const GUID_A = 'a'.repeat(32);
  const GUID_B = 'b'.repeat(32);
  const POINT = { type: 'Point', coordinates: [119.28, 33.82] };

  // 属性和几何按 guid 返回；GUID_A 的属性请求一直不返回
  function mockDetail() {
    server.use(
      mock.get('/backend/api/query/attr/byId', async ({ request }) => {
        const guid = new URL(request.url).searchParams.get('id') ?? '';
        if (guid === GUID_A) {
          await new Promise(() => {});
        }
        return HttpResponse.json(byIdFields({ name: `要素 ${guid[0]}` }));
      }),
      mock.get('/backend/api/query/scope/geojson', ({ request }) =>
        HttpResponse.json([{ guid: guidOf(request), geom: JSON.stringify(POINT) }])
      )
    );
  }

  let detail: ReturnType<typeof useFeatureDetailQuery>;
  let queryClient: QueryClient;
  const feature = shallowRef<FeatureKey | null>(null);

  const DetailHost = defineComponent({
    setup() {
      detail = useFeatureDetailQuery(feature);
      return () => null;
    }
  });

  function mountDetail(key: FeatureKey | null) {
    feature.value = key;
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(DetailHost, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  }

  it('没有要素时不查询', async () => {
    mockDetail();
    mountDetail(null);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(detail.fetchStatus.value).toBe('idle');
    expect(detail.status.value).toBe('pending');
    expect(detail.data.value).toBeUndefined();
  });

  it('按图层编码和 guid 查属性和完整几何', async () => {
    mockDetail();
    mountDetail({ layerCode: 'bgdc_dltb_2022', guid: GUID_B });

    await vi.waitFor(() => expect(detail.data.value).toBeDefined());
    expect(detail.data.value).toStrictEqual({
      feature: { layerCode: 'bgdc_dltb_2022', guid: GUID_B },
      detail: {
        properties: { name: '要素 b' },
        fields: [{ code: 'name', name: null, important: false }],
        geometry: POINT
      }
    });
  });

  // MSW 收到的 request.signal 不随 axios 的取消而中止，所以看缓存里旧查询的状态：取消后立即回到 idle，
  // 没取消的话会一直是 fetching（模拟接口一直挂着）
  it('换了要素时取消上一个请求，显示新要素的详情', async () => {
    mockDetail();
    mountDetail({ layerCode: 'bgdc_dltb_2022', guid: GUID_A });
    await vi.waitFor(() => expect(detail.fetchStatus.value).toBe('fetching'));

    feature.value = { layerCode: 'bgdc_dltb_2022', guid: GUID_B };

    await vi.waitFor(() => expect(detail.data.value).toBeDefined());
    expect(detail.data.value?.detail.properties).toStrictEqual({ name: '要素 b' });
    const previous = queryClient.getQueryState(resourceMapKeys.featureDetail('bgdc_dltb_2022', GUID_A));
    expect(previous?.fetchStatus).toBe('idle');
  });
});

// 挂接的记录：按条件里的字段和 guid 返回一条记录，记下每次请求的条件
function mockRelated() {
  const conditions: string[] = [];
  server.use(
    mock.get('/backend/api/query/attr/page', ({ request }) => {
      const condition = new URL(request.url).searchParams.get('conditions') ?? '';
      conditions.push(condition);
      return HttpResponse.json(page([{ guid: 'd'.repeat(32), matched: condition }]));
    })
  );
  return conditions;
}

describe('useRelatedRecordsQuery', () => {
  const PARENT = 'c'.repeat(32);
  const LAYER = 'test_child_2026';

  let related: ReturnType<typeof useRelatedRecordsQuery>;
  let queryClient: QueryClient;
  const key = shallowRef<RelatedKey | null>(null);

  const RelatedHost = defineComponent({
    setup() {
      related = useRelatedRecordsQuery(key);
      return () => null;
    }
  });

  function mountRelated(initial: RelatedKey | null) {
    key.value = initial;
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(RelatedHost, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  }

  // 缓存里这次查询的状态
  const stateOf = ({ layerCode, field, guid }: RelatedKey) =>
    queryClient.getQueryState(resourceMapKeys.related(layerCode, field, guid));

  it('没有要查的时不查询', async () => {
    const conditions = mockRelated();
    mountRelated(null);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(related.fetchStatus.value).toBe('idle');
    expect(related.data.value).toBeUndefined();
    expect(conditions).toStrictEqual([]);
  });

  it('按图层编码、字段和 guid 查，结果标上它属于哪次查询', async () => {
    mockRelated();
    const first: RelatedKey = { layerCode: LAYER, field: 'parent_guid', guid: PARENT };
    mountRelated(first);

    await vi.waitFor(() => expect(related.data.value).toBeDefined());
    expect(related.data.value).toStrictEqual({
      key: first,
      records: [{ guid: 'd'.repeat(32), matched: `"parent_guid" = '${PARENT}'` }]
    });
  });

  // 两个资源按不同的字段挂在同一个资源上：同一个图层、同一个 guid，换了字段要重查，缓存不串
  it('缓存按字段分开：同一个图层、同一个 guid，换了字段另查一次', async () => {
    const conditions = mockRelated();
    mountRelated({ layerCode: LAYER, field: 'parent_guid', guid: PARENT });
    await vi.waitFor(() => expect(related.data.value).toBeDefined());

    const other: RelatedKey = { layerCode: LAYER, field: 'owner_guid', guid: PARENT };
    key.value = other;

    await vi.waitFor(() => expect(related.data.value?.key).toStrictEqual(other));
    const matched = `"owner_guid" = '${PARENT}'`;
    expect(related.data.value?.records).toStrictEqual([{ guid: 'd'.repeat(32), matched }]);
    expect(conditions).toStrictEqual([`"parent_guid" = '${PARENT}'`, `"owner_guid" = '${PARENT}'`]);
    expect(resourceMapKeys.related(LAYER, 'parent_guid', PARENT)).not.toStrictEqual(
      resourceMapKeys.related(LAYER, 'owner_guid', PARENT)
    );
  });

  // 同 useFeatureDetailQuery：看缓存里旧查询的状态，取消后立即回到 idle、不记错误；没取消的话会一直是 fetching
  // （模拟接口一直挂着）
  it('换了要素、关掉详情时取消上一个请求，被取消的不报错', async () => {
    server.use(mock.get('/backend/api/query/attr/page', () => new Promise<never>(() => {})));
    const first: RelatedKey = { layerCode: LAYER, field: 'parent_guid', guid: PARENT };
    const second: RelatedKey = { ...first, guid: 'e'.repeat(32) };
    mountRelated(first);
    await vi.waitFor(() => expect(related.fetchStatus.value).toBe('fetching'));

    key.value = second;
    await vi.waitFor(() => expect(stateOf(second)?.fetchStatus).toBe('fetching'));
    expect(stateOf(first)?.fetchStatus).toBe('idle');
    expect(stateOf(first)?.error).toBeNull();

    key.value = null;
    await vi.waitFor(() => expect(related.fetchStatus.value).toBe('idle'));
    expect(stateOf(second)?.fetchStatus).toBe('idle');
    expect(stateOf(second)?.error).toBeNull();
  });
});

// 按区划回显一份统计，记下每次查的区划；held 里的区划等到放行才返回
function mockStats(held = new Set<string>()) {
  const requested: string[] = [];
  let release: (() => void) | undefined;
  const released = new Promise<void>(resolve => {
    release = resolve;
  });
  server.use(
    mock.get('/backend/api/statistics/industry-space', async ({ request }) => {
      const xzqdm = new URL(request.url).searchParams.get('xzqdm') ?? '';
      requested.push(xzqdm);
      if (held.has(xzqdm)) {
        await released;
      }
      const data = {
        year: 2025,
        xzqdm,
        parcels: { count: 1, area: 100 },
        enterprises: null,
        buildings: null,
        industries: [],
        spaces: []
      };
      return HttpResponse.json({ code: 200, msg: '操作成功', success: true, data });
    })
  );
  return { requested, release: () => release?.() };
}

describe('useIndustryStatsQuery', () => {
  let stats: ReturnType<typeof useIndustryStatsQuery>;
  const region = shallowRef('320102');

  const StatsHost = defineComponent({
    setup() {
      stats = useIndustryStatsQuery(region);
      return () => null;
    }
  });

  let queryClient: QueryClient;

  function mountStats(initial: string) {
    region.value = initial;
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return mount(StatsHost, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  }

  // 缓存里这个区划的查询状态
  const stateOf = (code: string) => queryClient.getQueryState(resourceMapKeys.industryStats(code));

  it('挂载就按区划代码查', async () => {
    const { requested } = mockStats();
    mountStats('320102');

    await vi.waitFor(() => expect(stats.data.value?.xzqdm).toBe('320102'));
    expect(requested).toStrictEqual(['320102']);
    expect(resourceMapKeys.industryStats('320102')).toStrictEqual(['resource-map', 'industry-stats', '320102']);
  });

  it('换区划时新的回来以前，占位的是上一个区划的（回显着它的代码）；回到查过的区划直接是缓存', async () => {
    const { requested, release } = mockStats(new Set(['320100']));
    mountStats('320102');
    await vi.waitFor(() => expect(stats.data.value?.xzqdm).toBe('320102'));

    region.value = '320100';
    await vi.waitFor(() => expect(requested).toContain('320100'));
    expect(stats.isPlaceholderData.value).toBe(true);
    expect(stats.data.value?.xzqdm).toBe('320102');

    release();
    await vi.waitFor(() => expect(stats.data.value?.xzqdm).toBe('320100'));
    expect(stats.isPlaceholderData.value).toBe(false);

    region.value = '320102';
    await nextTick();
    expect(stats.data.value?.xzqdm).toBe('320102');
    expect(stats.isPlaceholderData.value).toBe(false);
  });

  it('上一个区划失败了（显示着失败）再换区划：不拿更早成功的区划占位', async () => {
    const { requested } = mockStats(new Set(['320100']));
    mountStats('320102');
    await vi.waitFor(() => expect(stats.data.value?.xzqdm).toBe('320102'));
    server.use(
      mock.get('/backend/api/statistics/industry-space', ({ request }) =>
        new URL(request.url).searchParams.get('xzqdm') === '320104'
          ? HttpResponse.json({ code: 500, msg: '系统异常', success: false, data: null })
          : undefined
      )
    );
    region.value = '320104';
    await vi.waitFor(() => expect(stats.isError.value).toBe(true));
    expect(stats.data.value).toBeUndefined();

    region.value = '320100';
    await vi.waitFor(() => expect(requested).toContain('320100'));
    expect(stats.isPlaceholderData.value).toBe(false);
    expect(stats.data.value).toBeUndefined();
  });

  // 同挂接记录的查询：看缓存里旧查询的状态，取消后立即回到 idle、不记错误；没取消的话会一直是 fetching
  // （模拟接口一直挂着）
  it('换区划、关掉统计时取消上一个请求，被取消的不报错', async () => {
    server.use(mock.get('/backend/api/statistics/industry-space', () => new Promise<never>(() => {})));
    const wrapper = mountStats('320102');
    await vi.waitFor(() => expect(stateOf('320102')?.fetchStatus).toBe('fetching'));

    region.value = '320100';
    await vi.waitFor(() => expect(stateOf('320100')?.fetchStatus).toBe('fetching'));
    expect(stateOf('320102')?.fetchStatus).toBe('idle');
    expect(stateOf('320102')?.error).toBeNull();

    wrapper.unmount();
    await vi.waitFor(() => expect(stateOf('320100')?.fetchStatus).toBe('idle'));
    expect(stateOf('320100')?.error).toBeNull();
  });
});

// 第 index 条记录的 guid
const hex = (index: number) => index.toString(16).padStart(32, '0');

describe('useFeatureSearchQuery', () => {
  const LAYER = 'csxhjctb_test_2026';
  const OTHER_LAYER = 'csxhjctb_test_2025';
  const keyOf = (words: string, layerCode = LAYER): FeatureSearchKey => ({
    layerCode,
    conditions: `"name" LIKE '%${words}%'`,
    match: words,
    text: words
  });

  interface SearchRequest {
    readonly layerCode: string;
    readonly conditions: string;
    readonly pageNum: number;
    readonly pageSize: number;
  }

  // 一共 total 条，第 n 条的 kind 由 kindOf 给出；hold 给出时等它放行再返回
  function mockSearch(
    total: number,
    kindOf: (index: number) => string = () => '甲',
    hold?: (conditions: string) => Promise<void>
  ) {
    const requests: SearchRequest[] = [];
    server.use(
      mock.get('/backend/api/query/attr/page', async ({ request }) => {
        const params = new URL(request.url).searchParams;
        const conditions = params.get('conditions') ?? '';
        const pageNum = Number(params.get('pageNum'));
        const pageSize = Number(params.get('pageSize'));
        requests.push({ layerCode: params.get('layerCode') ?? '', conditions, pageNum, pageSize });
        await hold?.(conditions);
        const first = (pageNum - 1) * pageSize;
        const length = Math.max(0, Math.min(pageSize, total - first));
        const list = Array.from({ length }, (_, offset) => first + offset).map(index => ({
          guid: hex(index),
          kind: kindOf(index)
        }));
        return HttpResponse.json({ total, list });
      })
    );
    return requests;
  }

  let search: ReturnType<typeof useFeatureSearchQuery>;
  let queryClient: QueryClient;
  const searchKey = shallowRef<FeatureSearchKey | null>(null);
  // 查询那一刻的过滤：为 null 时不过滤
  let passes: ((record: FeatureRecord) => boolean) | null = null;

  const SearchHost = defineComponent({
    setup() {
      search = useFeatureSearchQuery(searchKey, () => passes);
      return () => null;
    }
  });

  function mountSearch(key: FeatureSearchKey | null, filter: ((record: FeatureRecord) => boolean) | null = null) {
    searchKey.value = key;
    passes = filter;
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(SearchHost, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  }

  const pageNums = (requests: readonly SearchRequest[]) => requests.map(({ pageNum }) => pageNum);

  it('没有要搜的时不查询', async () => {
    const requests = mockSearch(5);
    mountSearch(null);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(search.fetchStatus.value).toBe('idle');
    expect(search.data.value).toBeUndefined();
    expect(requests).toStrictEqual([]);
  });

  it('一批 20 条，带着它属于哪次搜索；加载更多接在后面，取完后没有更多', async () => {
    const requests = mockSearch(45);
    const key = keyOf('宏达');
    mountSearch(key);

    await vi.waitFor(() => expect(search.data.value).toBeDefined());
    const [first] = search.data.value?.pages ?? [];
    expect(first?.key).toBe(key);
    expect([first?.records.length, first?.total, first?.loaded]).toStrictEqual([20, 45, 1]);
    expect(requests).toStrictEqual([
      { layerCode: LAYER, conditions: key.conditions, pageNum: 1, pageSize: SEARCH_PAGE_SIZE }
    ]);
    expect(search.hasNextPage.value).toBe(true);

    await search.fetchNextPage();
    expect(search.hasNextPage.value).toBe(true);
    await search.fetchNextPage();

    const pages = search.data.value?.pages ?? [];
    expect(pages.map(({ records, loaded }) => [records.length, loaded])).toStrictEqual([
      [20, 1],
      [20, 2],
      [5, 3]
    ]);
    expect(pages[2]?.records[0]?.guid).toBe(hex(40));
    expect(pageNums(requests)).toStrictEqual([1, 2, 3]);
    expect(search.hasNextPage.value).toBe(false);
  });

  it('过滤着时一页都不符合、后面还有页，同一次接着查，有符合的就停；连查到上限为止；不过滤时只查一页', async () => {
    const scanned = mockSearch(200, index => (index >= 20 && index < 40 ? '乙' : '甲'));
    mountSearch(keyOf('乙'), record => record.kind === '乙');
    await vi.waitFor(() => expect(search.data.value).toBeDefined());
    expect(pageNums(scanned)).toStrictEqual([1, 2]);
    expect(search.data.value?.pages.map(({ records, loaded }) => [records.length, loaded])).toStrictEqual([[40, 2]]);

    const none = mockSearch(200);
    searchKey.value = keyOf('丙');
    await vi.waitFor(() => expect(search.data.value?.pages[0]?.key.text).toBe('丙'));
    expect(pageNums(none)).toStrictEqual(Array.from({ length: FILTER_SCAN_PAGES }, (_, index) => index + 1));
    expect(search.data.value?.pages[0]?.loaded).toBe(FILTER_SCAN_PAGES);
    expect(search.hasNextPage.value).toBe(true);

    const plain = mockSearch(200);
    passes = null;
    searchKey.value = keyOf('丁');
    await vi.waitFor(() => expect(search.data.value?.pages[0]?.key.text).toBe('丁'));
    expect(pageNums(plain)).toStrictEqual([1]);
  });

  it('一页里符合过滤的都没有合格的 guid（列不出来）：不算命中，接着查', async () => {
    const pages: number[] = [];
    server.use(
      mock.get('/backend/api/query/attr/page', ({ request }) => {
        const pageNum = Number(new URL(request.url).searchParams.get('pageNum'));
        pages.push(pageNum);
        const list = Array.from({ length: SEARCH_PAGE_SIZE }, (_, offset) => ({
          guid: pageNum === 1 ? `bad-${offset}` : hex(offset),
          kind: '乙'
        }));
        return HttpResponse.json({ total: 200, list });
      })
    );
    mountSearch(keyOf('乙'), record => record.kind === '乙');
    await vi.waitFor(() => expect(search.data.value).toBeDefined());
    expect(pages).toStrictEqual([1, 2]);
  });

  it('同一个图层换条件时，新的到以前占位的是上一次的（带着上一次的 key）；换图层编码时不占位', async () => {
    const gates = new Map<string, () => void>();
    const hold = (conditions: string) =>
      conditions.includes('宏达')
        ? Promise.resolve()
        : new Promise<void>(resolve => {
            gates.set(conditions, resolve);
          });
    mockSearch(3, () => '甲', hold);
    const first = keyOf('宏达');
    mountSearch(first);
    await vi.waitFor(() => expect(search.data.value).toBeDefined());

    searchKey.value = keyOf('鼓楼');
    await vi.waitFor(() => expect(search.isFetching.value).toBe(true));
    expect(search.isPlaceholderData.value).toBe(true);
    expect(search.data.value?.pages[0]?.key).toBe(first);

    gates.get(keyOf('鼓楼').conditions)?.();
    await vi.waitFor(() => expect(search.isFetching.value).toBe(false));
    searchKey.value = keyOf('光科', OTHER_LAYER);
    await vi.waitFor(() => expect(search.isFetching.value).toBe(true));
    expect(search.data.value).toBeUndefined();
  });

  // 同 useFeatureDetailQuery：看缓存里旧查询的状态，不看 MSW 收到的 signal
  it('换条件时取消上一个请求', async () => {
    mockSearch(3, () => '甲', conditions => (conditions.includes('宏达') ? new Promise(() => {}) : Promise.resolve()));
    const first = keyOf('宏达');
    mountSearch(first);
    await vi.waitFor(() => expect(search.fetchStatus.value).toBe('fetching'));

    searchKey.value = keyOf('鼓楼');

    await vi.waitFor(() => expect(search.data.value?.pages[0]?.key.text).toBe('鼓楼'));
    expect(queryClient.getQueryState(resourceMapKeys.search(LAYER, first.conditions))?.fetchStatus).toBe('idle');
  });
});
