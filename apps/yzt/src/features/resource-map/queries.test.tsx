import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, shallowRef } from 'vue';
import { byIdFields } from '@/shared/resource-catalog/test-data';
import {
  type FeatureKey,
  type RelatedKey,
  resourceMapKeys,
  useFeatureDetailQuery,
  useIndustryStatsQuery,
  useRelatedRecordsQuery
} from './queries';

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
