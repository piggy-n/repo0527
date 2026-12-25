import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, ref, shallowRef } from 'vue';
import * as fileTransfer from '@/shared/file-transfer';
import type { LayerRun } from './useQueryResults';
import {
  createStatPreferencesStore,
  type ResultDisplayMode,
  type ResultStatistics,
  useResultStatistics
} from './useResultStatistics';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const envelope = (data: unknown) => ({ success: true, code: 200, data, msg: '请求成功' });

function makeRun(
  overrides: Partial<LayerRun> & { request?: LayerRun['request'] } = {}
): LayerRun {
  return {
    key: 'bgdc_dltb_2025',
    code: 'bgdc_dltb',
    year: 2025,
    resourceName: '地类图斑',
    source: 'query',
    label: '地类图斑 2025',
    fileName: '地类图斑-2025',
    shape: 'polygon',
    color: '#1677FF',
    request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320000', conditions: '' },
    summary: { scope: { option: 'region', text: '江苏省' }, match: 'AND', clauses: [] },
    ...overrides
  };
}

function mountOwner(initialRun: LayerRun | null, initialMode: ResultDisplayMode) {
  const run = shallowRef<LayerRun | null>(initialRun);
  const mode = ref<ResultDisplayMode>(initialMode);
  const revision = ref(1);
  const store = createStatPreferencesStore();
  let owner: ResultStatistics | null = null;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Host = defineComponent({
    setup() {
      owner = useResultStatistics({
        activeRun: computed(() => run.value),
        displayMode: computed(() => mode.value),
        store,
        revision
      });
      return () => null;
    }
  });
  mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  if (!owner) {
    throw new Error('owner 未初始化');
  }
  return { owner: owner as ResultStatistics, run, mode, revision };
}

describe('useResultStatistics 统计状态拥有者', () => {
  it('属性表格模式下不发统计请求；空间范围查询直接返回 unsupported-scope', async () => {
    const requested: string[] = [];
    server.use(
      mock.all('/backend/api/query-stat/*', ({ request }) => {
        requested.push(new URL(request.url).pathname);
        return HttpResponse.json(envelope([]));
      })
    );

    const { owner, mode, run } = mountOwner(makeRun(), 'table');
    await flushPromises();
    expect(requested).toStrictEqual([]);

    run.value = makeRun({
      request: {
        kind: 'geometry',
        layerCode: 'bgdc_dltb_2025',
        geometry: '{"type":"Polygon","coordinates":[]}',
        bounds: [118, 32, 119, 33],
        conditions: ''
      },
      summary: { scope: { option: 'rectangle', text: '框选区域' }, match: 'AND', clauses: [] }
    });
    mode.value = 'chart';
    await flushPromises();
    expect(owner.overviewState.value).toStrictEqual({ kind: 'unsupported-scope', scopeText: '框选区域' });
    expect(requested).toStrictEqual([]);
  });

  it('无面积字段图层首次请求 TBMJ 报 40000 时自动记住并无缝降级为 COUNT', async () => {
    const aggregateCalls: { indicator: string; dimension: string }[] = [];
    server.use(
      mock.get('/backend/api/query-stat/layers', () =>
        HttpResponse.json(
          envelope([
            {
              property: 'CSXHJCTB_FLJGP',
              year: 2025,
              layerCode: 'FLJGP',
              layerName: '福利机构点层',
              datasetCode: 'CSXHJCTB',
              tableName: 'csxhjctb_fljgp_2025'
            }
          ])
        )
      ),
      mock.get('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '变化后类型名称', code: 'CCN', fieldType: 'Char', selectable: true, dict: null }])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { indicator: string; dimension: string };
        aggregateCalls.push({ indicator: body.indicator, dimension: body.dimension });
        if (body.indicator === 'TBMJ') {
          return HttpResponse.json({
            success: false,
            code: 40000,
            data: null,
            msg: '当前图层没有图斑面积字段，无法按面积统计'
          });
        }
        return HttpResponse.json(
          envelope({
            property: 'CSXHJCTB_FLJGP',
            year: 2025,
            xzqdm: '320100',
            dimension: 'CCN',
            dimensionName: '变化后类型名称',
            indicator: 'COUNT',
            indicatorName: '图斑数量',
            unit: '个',
            categoryCount: 2,
            totalCount: 100,
            totalSum: 100,
            avgPerCategory: 50,
            maxName: '养老设施',
            maxSum: 80,
            maxRatio: 80,
            minName: '儿童福利设施',
            minSum: 20,
            minRatio: 20,
            overview: '合计 100 个。',
            items: [
              { code: '养老设施', name: '养老设施', count: 80, sum: 80, avg: 80, ratio: 80 },
              { code: '儿童福利设施', name: '儿童福利设施', count: 20, sum: 20, avg: 20, ratio: 20 }
            ]
          })
        );
      })
    );

    const { owner } = mountOwner(
      makeRun({
        key: 'csxhjctb_fljgp_2025',
        code: 'csxhjctb_fljgp',
        resourceName: '福利机构点层',
        label: '福利机构点层 2025',
        request: { kind: 'attribute', layerCode: 'csxhjctb_fljgp_2025', xzqdm: '320100', conditions: '' }
      }),
      'chart'
    );

    await vi.waitFor(() => expect(owner.overviewState.value.kind).toBe('ready'));
    expect(aggregateCalls).toStrictEqual([
      { indicator: 'TBMJ', dimension: 'CCN' },
      { indicator: 'COUNT', dimension: 'CCN' }
    ]);
    expect(owner.supportsArea.value).toBe(false);
    expect(owner.indicator.value).toBe('COUNT');
    expect(owner.methods.value).toStrictEqual(['sum']);
  });

  it('自定义统计支持导出 CSV，并按当前主计算方法传参', async () => {
    const saveSpy = vi.spyOn(fileTransfer, 'saveFile').mockImplementation(() => undefined);
    let exportedBody: unknown = null;
    server.use(
      mock.get('/backend/api/query-stat/layers', () =>
        HttpResponse.json(
          envelope([
            {
              property: 'BGDC_DLTB',
              year: 2025,
              layerCode: 'DLTB',
              layerName: '地类图斑',
              datasetCode: 'BGDC',
              tableName: 'bgdc_dltb_2025'
            }
          ])
        )
      ),
      mock.get('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([
            { code: 'COUNT', name: '图斑数量', unit: '个', label: '图斑数量（COUNT）· 个' },
            { code: 'TBMJ', name: '图斑面积', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }
          ])
        )
      ),
      mock.get('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '耕地坡度级别', code: 'GDPDJB', fieldType: 'Char', selectable: true, dict: 'd1' }])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', () =>
        HttpResponse.json(
          envelope({
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: '320000',
            dimension: 'GDPDJB',
            dimensionName: '耕地坡度级别',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 50,
            totalSum: 25,
            avgPerCategory: 25,
            maxName: '≤2°',
            maxSum: 25,
            maxRatio: 100,
            minName: '≤2°',
            minSum: 25,
            minRatio: 100,
            overview: '合计 50 个。',
            items: [{ code: '1', name: '≤2°', count: 50, sum: 25, avg: 0.5, ratio: 100 }]
          })
        )
      ),
      mock.post('/backend/api/query-stat/export', async ({ request }) => {
        exportedBody = await request.json();
        return new HttpResponse('csv', {
          headers: { 'Content-Type': 'text/csv;charset=UTF-8' }
        });
      })
    );

    const { owner } = mountOwner(makeRun(), 'custom');
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));

    const ok = await owner.exportCsv();
    expect(ok).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(exportedBody).toMatchObject({
      property: 'bgdc_dltb',
      year: 2025,
      xzqdm: '320000',
      dimension: 'GDPDJB',
      indicator: 'TBMJ',
      method: 'sum'
    });
  });

  it('同行政区再次提交查询（revision 递增）时，主动刷新当前激活的统计缓存', async () => {
    let aggregateCalls = 0;
    server.use(
      mock.get('/backend/api/query-stat/layers', () =>
        HttpResponse.json(
          envelope([
            {
              property: 'BGDC_DLTB',
              year: 2025,
              layerCode: 'DLTB',
              layerName: '地类图斑',
              datasetCode: 'BGDC',
              tableName: 'bgdc_dltb_2025'
            }
          ])
        )
      ),
      mock.get('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' }])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', () => {
        aggregateCalls += 1;
        return HttpResponse.json(
          envelope({
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: '320000',
            dimension: 'DLBM',
            dimensionName: '地类编码',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: aggregateCalls * 100,
            totalSum: aggregateCalls * 50,
            avgPerCategory: aggregateCalls * 50,
            maxName: '水田',
            maxSum: aggregateCalls * 50,
            maxRatio: 100,
            minName: '水田',
            minSum: aggregateCalls * 50,
            minRatio: 100,
            overview: '概况',
            items: [
              {
                code: '0101',
                name: '水田',
                count: aggregateCalls * 100,
                sum: aggregateCalls * 50,
                avg: 0.5,
                ratio: 100
              }
            ]
          })
        );
      })
    );

    const { owner, revision } = mountOwner(makeRun(), 'chart');
    await vi.waitFor(() =>
      expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { totalCount: 100 } })
    );
    expect(aggregateCalls).toBe(1);

    // 同一参数再次提交：绕过 5 分钟 staleTime 刷新最新聚合结果
    revision.value += 1;
    await vi.waitFor(() => expect(aggregateCalls).toBe(2));
    await vi.waitFor(() =>
      expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { totalCount: 200 } })
    );
  });
});
