import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, shallowRef } from 'vue';
import type { ResourceTreeCategory } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import type { FeatureRecord } from '../api';
import type { DetailSpec, DetailSpecOf } from '../detail-fields';
import { NO_FILTER } from '../feature-filter';
import type { PickCandidate, PickResource } from '../feature-query';
import type { FeatureDetailStatus, FeaturePickState } from './useFeaturePick';
import { type RelatedSummary, useRelatedSummary } from './useRelatedSummary';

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

// 父要素的资源有 2025、2026 年，子要素的资源有 2023、2026 年；孤儿挂在目录里没有的资源上
const tree: ResourceTreeCategory[] = [
  {
    code: null,
    name: '测试',
    children: [
      { code: 'test_parent', name: '父要素', geoType: 'Polygon', yearList: [2025, 2026] },
      { code: 'test_child', name: '子要素', geoType: 'Polygon', yearList: [2023, 2026] },
      { code: 'test_orphan', name: '孤儿', geoType: 'Polygon', yearList: [2026] },
      { code: 'test_plain', name: '没有挂接', geoType: 'Polygon', yearList: [2026] },
      { code: 'test_city', name: '分市', geoType: 'Polygon', yearList: [2026] },
      { code: 'test_child_a', name: '甲市子要素', geoType: 'Polygon', yearList: [2026] },
      { code: 'test_child_b', name: '乙市子要素', geoType: 'Polygon', yearList: [2026] }
    ]
  }
];
const CATALOG = buildCatalog(tree);

const relatedSpec = (code: string): DetailSpec => ({
  title: [],
  category: [],
  fields: [{ field: 'land', label: '用地' }],
  related: { code, key: 'parent_guid', after: 'land', rows: [{ kind: 'count', label: '数量', unit: '个' }] }
});
const SPECS: Readonly<Record<string, DetailSpec>> = {
  test_parent: relatedSpec('test_child'),
  test_orphan: relatedSpec('test_missing'),
  test_plain: { title: [], category: [], fields: [] },
  test_city: {
    ...relatedSpec('test_child_a'),
    related: {
      code: {
        field: 'city',
        codes: [
          { prefix: '01', code: 'test_child_a' },
          { prefix: '02', code: 'test_child_b' }
        ]
      },
      key: 'parent_guid',
      after: 'land',
      rows: [{ kind: 'count', label: '数量', unit: '个' }]
    }
  }
};
const specOf: DetailSpecOf = code => SPECS[code] ?? null;

const guid = (digit: string) => digit.repeat(32);

function candidateOf(
  code: string,
  year: number,
  digit: string,
  properties: Readonly<FeatureRecord> = {}
): PickCandidate {
  const resource = CATALOG.resources.get(code);
  if (!resource) {
    throw new Error(`测试目录里没有 ${code}`);
  }
  const target: PickResource = {
    resource,
    year,
    sourceId: `resources-${code}`,
    layerCode: `${code}_${year}`,
    filter: NO_FILTER
  };
  const id = guid(digit);
  const key = `${target.sourceId}:${id}`;
  return { key, target, guid: id, properties: { guid: id, ...properties }, origin: 'rendered', distance: 0 };
}

const detailOf = (candidate: PickCandidate): FeaturePickState => ({ kind: 'detail', candidate, back: null });

interface RelatedRequest {
  readonly layerCode: string | null;
  readonly conditions: string | null;
}

// 每个父要素挂两条记录，记录里写着父要素的 guid；held 里的父要素一直不返回，failing 里的回出错的信封
function mockRelated({ held = [], failing = [] }: { held?: string[]; failing?: string[] } = {}) {
  const requests: RelatedRequest[] = [];
  server.use(
    mock.get('/backend/api/query/attr/page', async ({ request }) => {
      const params = new URL(request.url).searchParams;
      const conditions = params.get('conditions');
      requests.push({ layerCode: params.get('layerCode'), conditions });
      const parent = (conditions ?? '').slice(-33, -1);
      if (held.includes(parent)) {
        await new Promise(() => {});
      }
      if (failing.includes(parent)) {
        return HttpResponse.json({ success: false, code: 500, data: null, msg: '系统异常' });
      }
      const list = ['1', '2'].map(digit => ({ guid: guid(digit), parent_guid: parent }));
      return HttpResponse.json({ total: list.length, list });
    })
  );
  return requests;
}

const recordsOf = (parent: string): FeatureRecord[] =>
  ['1', '2'].map(digit => ({ guid: guid(digit), parent_guid: parent }));

function setup(initial: FeaturePickState, initialDetail: FeatureDetailStatus | null = null) {
  const state = shallowRef(initial);
  const detail = shallowRef(initialDetail);
  let summary: RelatedSummary | undefined;
  const Host = defineComponent({
    setup() {
      summary = useRelatedSummary({ state, detail: computed(() => detail.value) }, () => CATALOG, specOf);
      return () => null;
    }
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  if (!summary) {
    throw new Error('没有创建拥有者');
  }
  return { state, detail, summary };
}

// 详情到了，属性里只有分市的字段
const ready = (city: string): FeatureDetailStatus => ({
  kind: 'ready',
  detail: { properties: { city }, fields: [], geometry: { type: 'Point', coordinates: [0, 0] } }
});

// 让请求有机会发出去
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('useRelatedSummary', () => {
  it('看详情时查挂接的记录：先加载，到了是记录；年份取挂接资源里不晚于要素的最近一年，条件是登记的字段等于要素的 guid', async () => {
    const requests = mockRelated();
    const { summary } = setup(detailOf(candidateOf('test_parent', 2025, 'a')));

    expect(summary.status.value).toStrictEqual({ kind: 'loading', name: '子要素' });
    await vi.waitFor(() => expect(summary.status.value?.kind).toBe('ready'));
    expect(summary.status.value).toStrictEqual({ kind: 'ready', name: '子要素', records: recordsOf(guid('a')) });
    expect(requests).toStrictEqual([{ layerCode: 'test_child_2023', conditions: `"parent_guid" = '${guid('a')}'` }]);
  });

  it('不在看详情、没登记挂接、挂接的资源不在目录里、没有不晚于要素的年份时为 null，不查', async () => {
    const requests = mockRelated();
    const { state, summary } = setup({ kind: 'idle' });

    const cases: FeaturePickState[] = [
      { kind: 'identifying' },
      detailOf(candidateOf('test_plain', 2026, 'b')),
      detailOf(candidateOf('test_orphan', 2026, 'c')),
      detailOf(candidateOf('test_parent', 2022, 'd'))
    ];
    for (const next of [{ kind: 'idle' } as const, ...cases]) {
      state.value = next;
      // oxlint-disable-next-line no-await-in-loop -- 一个一个切换，每次都等请求有机会发出去
      await settle();
      expect(summary.status.value).toBeNull();
    }
    expect(requests).toStrictEqual([]);
  });

  it('按字段选挂接的资源：先看详情的属性，详情没到时看点选时的；详情加载中、字段没有值时等详情，对不上前缀时为 null', async () => {
    const requests = mockRelated();
    const { state, detail, summary } = setup(detailOf(candidateOf('test_city', 2026, 'a')), { kind: 'loading' });

    expect(summary.status.value).toStrictEqual({ kind: 'loading', name: '' });
    await settle();
    expect(requests).toStrictEqual([]);

    detail.value = ready(' 020101 ');
    await vi.waitFor(() => expect(summary.status.value).toMatchObject({ kind: 'ready', name: '乙市子要素' }));
    expect(requests).toStrictEqual([{ layerCode: 'test_child_b_2026', conditions: `"parent_guid" = '${guid('a')}'` }]);

    state.value = detailOf(candidateOf('test_city', 2026, 'b', { city: '010101' }));
    detail.value = { kind: 'loading' };
    await vi.waitFor(() => expect(summary.status.value).toMatchObject({ kind: 'ready', name: '甲市子要素' }));

    detail.value = ready('990101');
    expect(summary.status.value).toBeNull();
    detail.value = { kind: 'fallback' };
    state.value = detailOf(candidateOf('test_city', 2026, 'c'));
    expect(summary.status.value).toBeNull();
  });

  it('换了要素以后，上一个要素的记录不当作这个要素的', async () => {
    mockRelated({ held: [guid('b')] });
    const { state, summary } = setup(detailOf(candidateOf('test_parent', 2026, 'a')));
    await vi.waitFor(() => expect(summary.status.value?.kind).toBe('ready'));

    state.value = detailOf(candidateOf('test_parent', 2026, 'b'));

    expect(summary.status.value).toStrictEqual({ kind: 'loading', name: '子要素' });
    await nextTick();
    await settle();
    expect(summary.status.value).toStrictEqual({ kind: 'loading', name: '子要素' });
  });

  it('失败时给出原因，重试重新查询；没失败时重试什么也不做', async () => {
    const failed = mockRelated({ failing: [guid('e')] });
    const { state, summary } = setup(detailOf(candidateOf('test_parent', 2026, 'e')));

    await vi.waitFor(() => expect(summary.status.value?.kind).toBe('failed'));
    const status = summary.status.value;
    const reason = status?.kind === 'failed' && status.error instanceof Error ? status.error.message : null;
    expect([status?.name, reason]).toStrictEqual(['子要素', '系统异常']);
    expect(failed).toHaveLength(1);

    const requests = mockRelated();
    summary.retry();
    await vi.waitFor(() => expect(summary.status.value?.kind).toBe('ready'));
    expect(requests).toHaveLength(1);

    state.value = detailOf(candidateOf('test_parent', 2026, 'f'));
    await vi.waitFor(() => expect(summary.status.value).toMatchObject({ records: recordsOf(guid('f')) }));
    summary.retry();
    await settle();
    expect(requests).toHaveLength(2);
  });
});
