import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import type { Position } from 'geojson';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, ref, shallowRef } from 'vue';
import * as fileTransfer from '@/shared/file-transfer';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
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

const DLTB_LAYER = {
  property: 'BGDC_DLTB',
  year: 2025,
  layerCode: 'DLTB',
  layerName: '地类图斑',
  datasetCode: 'BGDC',
  tableName: 'bgdc_dltb_2025'
};

function makeShpPolygonFile(name: string, ring: readonly Position[]): File {
  const view = new DataView(new ArrayBuffer(100 + 8 + 44 + 4 + 16 * ring.length));
  const total = view.byteLength;
  view.setInt32(0, 9994);
  view.setInt32(24, total / 2);
  view.setInt32(28, 1000, true);
  view.setInt32(32, 5, true);
  view.setInt32(100, 1);
  view.setInt32(104, (44 + 4 + 16 * ring.length) / 2);
  view.setInt32(108, 5, true);
  view.setInt32(108 + 36, 1, true);
  view.setInt32(108 + 40, ring.length, true);
  view.setInt32(108 + 44, 0, true);
  let offset = 108 + 48;
  for (const [x = 0, y = 0] of ring) {
    view.setFloat64(offset, x, true);
    view.setFloat64(offset + 8, y, true);
    offset += 16;
  }
  return new File([view.buffer], name);
}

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
    request: {
      kind: 'attribute',
      layerCode: 'bgdc_dltb_2025',
      xzqdm: '320000',
      conditions: "DLBM IN ('0101')"
    },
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
  it('属性表格模式下不发统计请求；统计图表无属性条件返回 no-conditions，后端无可用维度返回 no-fields', async () => {
    const requested: string[] = [];
    server.use(
      mock.get('/backend/api/query-stat/layers', ({ request }) => {
        requested.push(new URL(request.url).pathname);
        return HttpResponse.json(envelope([DLTB_LAYER]));
      }),
      mock.post('/backend/api/query-stat/fields', ({ request }) => {
        requested.push(new URL(request.url).pathname);
        return HttpResponse.json(
          envelope([{ name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: false, dict: 'd_dlbm' }])
        );
      }),
      mock.post('/backend/api/query-stat/indicators', ({ request }) => {
        requested.push(new URL(request.url).pathname);
        return HttpResponse.json(
          envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }])
        );
      })
    );

    const { owner, mode, run } = mountOwner(
      makeRun({
        request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320000', conditions: '' }
      }),
      'table'
    );
    await flushPromises();
    expect(requested).toStrictEqual([]);

    mode.value = 'chart';
    await vi.waitFor(() => expect(owner.overviewState.value).toStrictEqual({ kind: 'no-conditions' }));
    expect(requested).not.toContain('/api/query-stat/fields');

    run.value = makeRun({
      request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320000', conditions: "BSM = '1'" }
    });
    await vi.waitFor(() => expect(owner.overviewState.value).toStrictEqual({ kind: 'no-fields' }));
  });

  it('空间范围（框选/多边形）透传 layerCode、geometry、relation 与 conditions 完成统计与 CSV 导出', async () => {
    const saveSpy = vi.spyOn(fileTransfer, 'saveFile').mockImplementation(() => undefined);
    const geometry = '{"type":"Polygon","coordinates":[[[118.7,32],[118.8,32],[118.8,32.1],[118.7,32.1],[118.7,32]]]}';
    let fieldsBody: unknown = null;
    let indicatorsBody: unknown = null;
    let aggregateBody: unknown = null;
    let exportBody: unknown = null;
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', async ({ request }) => {
        indicatorsBody = await request.json();
        return HttpResponse.json(
          envelope([
            { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }
          ])
        );
      }),
      mock.post('/backend/api/query-stat/fields', async ({ request }) => {
        fieldsBody = await request.json();
        return HttpResponse.json(
          envelope([{ name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' }])
        );
      }),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        aggregateBody = await request.json();
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: null,
            dimension: 'DLBM',
            dimensionName: '地类编码',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 152,
            totalSum: 374.14,
            avgPerCategory: 374.14,
            maxName: '水田',
            maxSum: 374.14,
            maxRatio: 100,
            minName: '水田',
            minSum: 374.14,
            minRatio: 100,
            overview: '合计 152 个。',
            items: [{ code: '0101', name: '水田', count: 152, sum: 374.14, avg: 2.46, ratio: 100 }]
          })
        );
      }),
      mock.post('/backend/api/query-stat/export', async ({ request }) => {
        exportBody = await request.json();
        return new HttpResponse('csv', { headers: { 'Content-Type': 'text/csv;charset=UTF-8' } });
      })
    );

    const { owner, mode } = mountOwner(
      makeRun({
        request: {
          kind: 'geometry',
          layerCode: 'bgdc_dltb_2025',
          geometry,
          bounds: [118.7, 32, 118.8, 32.1],
          conditions: "DLBM IN ('0101','0102')"
        },
        summary: { scope: { option: 'rectangle', text: '框选区域' }, match: 'AND', clauses: [] }
      }),
      'chart'
    );

    await vi.waitFor(() => expect(owner.overviewState.value.kind).toBe('ready'));
    expect(fieldsBody).toStrictEqual({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      conditions: "DLBM IN ('0101','0102')"
    });
    expect(aggregateBody).toStrictEqual({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      geometry,
      relation: 'INTERSECTS',
      conditions: "DLBM IN ('0101','0102')",
      dimension: 'DLBM',
      indicator: 'TBMJ',
      method: 'sum'
    });

    mode.value = 'custom';
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    expect(indicatorsBody).toStrictEqual({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      conditions: ''
    });
    owner.startCustomStat();
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));
    expect(await owner.exportReport()).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(exportBody).toStrictEqual({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      geometry,
      relation: 'INTERSECTS',
      conditions: "DLBM IN ('0101','0102')",
      dimension: 'DLBM',
      indicator: 'TBMJ',
      method: 'sum'
    });
  });

  it('SHP 范围解析有效面文件为 GeoJSON 发起空间聚合；无效 SHP 返回 scope-error', async () => {
    let seenGeometry: string | undefined;
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' }])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { geometry?: string; relation?: string };
        seenGeometry = body.geometry;
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: null,
            dimension: 'DLBM',
            dimensionName: '地类编码',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 12,
            totalSum: 8.5,
            avgPerCategory: 8.5,
            maxName: '水田',
            maxSum: 8.5,
            maxRatio: 100,
            minName: '水田',
            minSum: 8.5,
            minRatio: 100,
            overview: '合计 12 个。',
            items: [{ code: '0101', name: '水田', count: 12, sum: 8.5, avg: 0.71, ratio: 100 }]
          })
        );
      })
    );

    const validFile = makeShpPolygonFile('area.shp', [
      [118.8, 32.0],
      [118.8, 32.02],
      [118.82, 32.02],
      [118.82, 32.0],
      [118.8, 32.0]
    ]);
    const { owner, run } = mountOwner(
      makeRun({
        request: {
          kind: 'shp',
          layerCode: 'bgdc_dltb_2025',
          file: validFile,
          fileId: 1,
          conditions: "DLBM IN ('0101')"
        },
        summary: { scope: { option: 'shp', text: 'area.shp' }, match: 'AND', clauses: [] }
      }),
      'chart'
    );

    await vi.waitFor(() => expect(owner.overviewState.value.kind).toBe('ready'));
    expect(seenGeometry).toBeDefined();
    expect(JSON.parse(seenGeometry ?? '{}')).toMatchObject({ type: 'Polygon' });

    run.value = makeRun({
      request: {
        kind: 'shp',
        layerCode: 'bgdc_dltb_2025',
        file: new File([], 'empty.shp'),
        fileId: 2,
        conditions: "DLBM IN ('0101')"
      },
      summary: { scope: { option: 'shp', text: 'empty.shp' }, match: 'AND', clauses: [] }
    });
    await vi.waitFor(() =>
      expect(owner.overviewState.value).toStrictEqual({ kind: 'scope-error', message: 'empty.shp 是空文件' })
    );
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
            },
            {
              property: 'EMPTY_IND',
              year: 2025,
              layerCode: 'EMPTY',
              layerName: '空指标图层',
              datasetCode: 'TEST',
              tableName: 'empty_ind_2025'
            }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '变化后类型名称', code: 'CCN', fieldType: 'Char', selectable: true, dict: null }])
        )
      ),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }])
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
            layerCode: 'csxhjctb_fljgp_2025',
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
        request: {
          kind: 'attribute',
          layerCode: 'csxhjctb_fljgp_2025',
          xzqdm: '320100',
          conditions: "CCN = '养老设施'"
        }
      }),
      'chart'
    );

    await vi.waitFor(() => expect(owner.overviewState.value.kind).toBe('ready'));
    expect(aggregateCalls).toStrictEqual([
      { indicator: 'TBMJ', dimension: 'CCN' },
      { indicator: 'COUNT', dimension: 'CCN' }
    ]);
    expect(owner.supportsArea.value).toBe(false);
    expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { indicator: 'COUNT' } });
  });

  it('自定义统计支持导出 CSV，并按当前条件与主计算方法传参', async () => {
    const saveSpy = vi.spyOn(fileTransfer, 'saveFile').mockImplementation(() => undefined);
    let exportedBody: unknown = null;
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([
            { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '耕地坡度级别', code: 'GDPDJB', fieldType: 'Char', selectable: true, dict: 'd1' }])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', () =>
        HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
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

    const { owner } = mountOwner(
      makeRun({
        request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320000', conditions: "GDPDJB = '1'" }
      }),
      'custom'
    );
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    // 未点开始统计时不可导出
    expect(await owner.exportReport()).toBe(false);

    owner.startCustomStat();
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));

    // 修改草稿计算方法但不点开始统计：导出仍按已生效的 sum 主方法传参
    owner.toggleMethod('sum');
    expect(owner.methods.value).toStrictEqual(['avg']);
    expect(owner.appliedMethods.value).toStrictEqual(['sum', 'avg']);

    const ok = await owner.exportReport();
    expect(ok).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(exportedBody).toStrictEqual({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      conditions: "GDPDJB = '1'",
      dimension: 'GDPDJB',
      indicator: 'TBMJ',
      method: 'sum'
    });
  });

  it('同参数再次提交（revision 递增）刷新统计缓存；条件变更为仅非分类条件时 /fields 返回无可用维度进入 no-fields', async () => {
    let aggregateCalls = 0;
    const seenFieldConditions: string[] = [];
    const seenAggregateConditions: string[] = [];
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }])
        )
      ),
      mock.post('/backend/api/query-stat/fields', async ({ request }) => {
        const body = (await request.json()) as { conditions: string };
        seenFieldConditions.push(body.conditions);
        const hasSelect = /\bDLBM\s+IN\s*\(/i.test(body.conditions);
        return HttpResponse.json(
          envelope([{ name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: hasSelect, dict: 'd_dlbm' }])
        );
      }),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { dimension: string; conditions: string };
        aggregateCalls += 1;
        seenAggregateConditions.push(body.conditions);
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: '320000',
            dimension: body.dimension,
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

    const { owner, revision, run } = mountOwner(makeRun(), 'chart');
    await vi.waitFor(() =>
      expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { totalCount: 100, dimension: 'DLBM' } })
    );
    expect(aggregateCalls).toBe(1);

    // 同一参数再次提交：绕过 5 分钟 staleTime 刷新最新聚合结果
    revision.value += 1;
    await vi.waitFor(() => expect(aggregateCalls).toBe(2));
    await vi.waitFor(() =>
      expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { totalCount: 200 } })
    );

    // 改为仅面积/文本等非分类条件：统计图表按实际 conditions 调 /fields，无可用分组维度进入 no-fields 不误发聚合
    run.value = makeRun({
      request: {
        kind: 'attribute',
        layerCode: 'bgdc_dltb_2025',
        xzqdm: '320000',
        conditions: "TBMJ >= 10 AND DLMC LIKE '%林%'"
      }
    });
    await vi.waitFor(() => expect(owner.overviewState.value).toStrictEqual({ kind: 'no-fields' }));
    expect(aggregateCalls).toBe(2);
    expect(seenFieldConditions).toStrictEqual(["DLBM IN ('0101')", "TBMJ >= 10 AND DLMC LIKE '%林%'"]);
    expect(seenAggregateConditions).toStrictEqual(["DLBM IN ('0101')", "DLBM IN ('0101')"]);
  });

  it('统计图表按当前条件调 /fields 并支持动态切换维度；自定义统计仍传空 conditions 拉全量维度', async () => {
    const saveSpy = vi.spyOn(fileTransfer, 'saveFile').mockImplementation(() => undefined);
    const fieldConditions: string[] = [];
    const aggregateBodies: { dimension?: string; xzqdm?: string; conditions?: string }[] = [];
    let exportedBody: unknown = null;

    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([
            { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/fields', async ({ request }) => {
        const body = (await request.json()) as { conditions: string };
        fieldConditions.push(body.conditions);
        if (body.conditions === '') {
          return HttpResponse.json(
            envelope([
              { name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' },
              { name: '权属性质', code: 'QSXZ', fieldType: 'Char', selectable: true, dict: 'd_qsxz' },
              { name: '耕地坡度级别', code: 'GDPDJB', fieldType: 'Char', selectable: true, dict: 'd_gdpdjb' }
            ])
          );
        }
        return HttpResponse.json(
          envelope([
            { name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' },
            { name: '权属性质', code: 'QSXZ', fieldType: 'Char', selectable: true, dict: 'd_qsxz' },
            { name: '耕地坡度级别', code: 'GDPDJB', fieldType: 'Char', selectable: false, dict: 'd_gdpdjb' }
          ])
        );
      }),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { dimension?: string; xzqdm?: string; conditions?: string };
        aggregateBodies.push(body);
        const dim = body.dimension ?? 'DLBM';
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: body.xzqdm ?? '320000',
            dimension: dim,
            dimensionName: dim === 'QSXZ' ? '权属性质' : '地类编码',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 100,
            totalSum: 50,
            avgPerCategory: 50,
            maxName: '水田',
            maxSum: 50,
            maxRatio: 100,
            minName: '水田',
            minSum: 50,
            minRatio: 100,
            overview: '概况',
            items: [{ code: '30', name: '集体土地所有权', count: 100, sum: 50, avg: 0.5, ratio: 100 }]
          })
        );
      }),
      mock.post('/backend/api/query-stat/export', async ({ request }) => {
        exportedBody = await request.json();
        return new HttpResponse('csv', { headers: { 'Content-Type': 'text/csv;charset=UTF-8' } });
      })
    );

    const mixedRun = makeRun({
      request: {
        kind: 'attribute',
        layerCode: 'bgdc_dltb_2025',
        xzqdm: '320000',
        conditions: "QSXZ IN ('30') AND DLBM IN ('0101')"
      },
      summary: {
        scope: { option: 'region', text: '江苏省' },
        match: 'AND',
        clauses: [
          {
            join: '',
            field: 'QSXZ',
            control: 'SELECT',
            tokens: [
              { kind: 'field', text: '权属性质', field: 'QSXZ' },
              { kind: 'operator', text: '属于' },
              { kind: 'value', text: '集体土地所有权' }
            ]
          },
          {
            join: '且',
            field: 'DLBM',
            control: 'SELECT',
            tokens: [
              { kind: 'field', text: '地类编码', field: 'DLBM' },
              { kind: 'operator', text: '属于' },
              { kind: 'value', text: '水田' }
            ]
          }
        ]
      }
    });

    const { owner, mode } = mountOwner(mixedRun, 'chart');
    await vi.waitFor(() => expect(owner.overviewState.value.kind).toBe('ready'));
    // 统计图表透传真实 conditions，按条件添加顺序排列可选维度，地类图斑默认仍先选 DLBM
    expect(owner.overviewFields.value.map(field => field.code)).toStrictEqual(['QSXZ', 'DLBM']);
    expect(owner.overviewDimension.value).toBe('DLBM');
    expect(aggregateBodies[0]).toMatchObject({
      dimension: 'DLBM',
      conditions: "QSXZ IN ('30') AND DLBM IN ('0101')"
    });

    // 切换统计图表维度至 QSXZ：保持完整 conditions 不变，仅切换 dimension 重新聚合
    owner.setOverviewDimension('QSXZ');
    await vi.waitFor(() =>
      expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { dimension: 'QSXZ' } })
    );
    expect(owner.overviewDimension.value).toBe('QSXZ');
    expect(aggregateBodies[1]).toMatchObject({
      dimension: 'QSXZ',
      conditions: "QSXZ IN ('30') AND DLBM IN ('0101')"
    });

    // 切到自定义统计：独立用 conditions: '' 拉取图层全量 3 个可选维度，默认选中下拉首项 DLBM，互不污染
    mode.value = 'custom';
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    expect(fieldConditions).toStrictEqual(["QSXZ IN ('30') AND DLBM IN ('0101')", '']);
    expect(owner.selectableFields.value.map(field => field.code)).toStrictEqual(['DLBM', 'QSXZ', 'GDPDJB']);
    expect(owner.dimension.value).toBe('DLBM');
    expect(aggregateBodies).toHaveLength(2);

    owner.startCustomStat();
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));
    expect(aggregateBodies.at(-1)).toMatchObject({
      dimension: 'DLBM',
      conditions: "QSXZ IN ('30') AND DLBM IN ('0101')"
    });

    expect(await owner.exportReport()).toBe(true);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(exportedBody).toMatchObject({
      dimension: 'DLBM',
      conditions: "QSXZ IN ('30') AND DLBM IN ('0101')"
    });
  });

  it('自定义统计禁止跨级混选、多区划自动切计算方法单选，修改配置与重置仅改草稿，点击开始统计后统一发请求', async () => {
    const requestedXzqdm: string[] = [];
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([
            { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([
            { name: '权属性质', code: 'QSXZ', fieldType: 'Char', selectable: true, dict: 'd_qsxz' },
            { name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { xzqdm?: string };
        requestedXzqdm.push(body.xzqdm ?? '');
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: body.xzqdm ?? null,
            dimension: 'QSXZ',
            dimensionName: '权属性质',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 100,
            totalSum: 50,
            avgPerCategory: 50,
            maxName: '集体',
            maxSum: 50,
            maxRatio: 100,
            minName: '集体',
            minSum: 50,
            minRatio: 100,
            overview: '概况',
            items: [{ code: '30', name: '集体', count: 100, sum: 50, avg: 0.5, ratio: 100 }]
          })
        );
      })
    );

    const { owner, run } = mountOwner(
      makeRun({
        request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320000', conditions: '' }
      }),
      'custom'
    );
    // 首次切入自定义统计处于 idle 空态，不自动发起聚合请求
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    expect(owner.customRegionScope.value).toMatchObject({ kind: 'selectable', baseCode: '320000' });
    expect(owner.canResetCustom.value).toBe(false);
    expect(owner.customRunId.value).toBe(0);
    expect(requestedXzqdm).toStrictEqual([]);

    // 混传南京市 + 玄武区 + 苏州市：自动过滤跨级的玄武区仅留同级市，且 ≥ 2 个区划时计算方法自动转为单选
    owner.setCustomRegions(['320100', '320102', '320500']);
    owner.setDimension('DLBM');
    expect(owner.customRegions.value).toStrictEqual(['320100', '320500']);
    expect(owner.isMultiRegionDraft.value).toBe(true);
    expect(owner.methods.value).toStrictEqual(['sum']);
    owner.toggleMethod('ratio');
    expect(owner.methods.value).toStrictEqual(['ratio']);
    expect(owner.canResetCustom.value).toBe(true);
    expect(requestedXzqdm).toStrictEqual([]);

    // 点击「开始统计」：直接透传同级多市 320100,320500
    owner.startCustomStat();
    expect(owner.customRunId.value).toBe(1);
    expect(owner.appliedMethods.value).toStrictEqual(['ratio']);
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));
    expect(requestedXzqdm).toStrictEqual(['320100,320500']);

    // 设置折线分类筛选后切换维度重算：自动清空旧维度的分类筛选状态（回到 null 默认前 5 项）
    owner.setSelectedSeries(['0101', '1101']);
    expect(owner.selectedSeries.value).toStrictEqual(['0101', '1101']);
    owner.setDimension('QSXZ');
    owner.startCustomStat();
    expect(owner.selectedSeries.value).toBeNull();

    // 跨市选择 12 个同级区县并点击开始统计：全部逗号拼接放行透传
    const crossTwelve = [
      ...LOCAL_REGION_CATALOG.districtsOf('320100')
        .slice(0, 6)
        .map(item => item.code),
      ...LOCAL_REGION_CATALOG.districtsOf('320200')
        .slice(0, 6)
        .map(item => item.code)
    ];
    owner.setCustomRegions(crossTwelve);
    expect(owner.customRegions.value).toStrictEqual(crossTwelve);
    owner.startCustomStat();
    await vi.waitFor(() => expect(requestedXzqdm.at(-1)).toBe(crossTwelve.join(',')));

    // 点击重置：仅还原 4 项配置草稿（单区划恢复双方法），不自动发请求，也不重置已展示的图表类型
    const countBeforeReset = requestedXzqdm.length;
    owner.setChartType('line');
    owner.resetCustom();
    expect(owner.customRegions.value).toStrictEqual([]);
    expect(owner.isMultiRegionDraft.value).toBe(false);
    expect(owner.methods.value).toStrictEqual(['sum', 'avg']);
    expect(owner.dimension.value).toBe('QSXZ');
    expect(owner.chartType.value).toBe('line');
    expect(owner.canResetCustom.value).toBe(false);
    expect(requestedXzqdm).toHaveLength(countBeforeReset);

    // 点击开始统计：按重置后的全省默认配置重新聚合；同参数再次点击仍递增 runId 并重算
    owner.startCustomStat();
    await vi.waitFor(() => expect(requestedXzqdm.at(-1)).toBe('320000'));
    const runIdBeforeRepeat = owner.customRunId.value;
    owner.startCustomStat();
    expect(owner.customRunId.value).toBe(runIdBeforeRepeat + 1);
    await vi.waitFor(() => expect(requestedXzqdm).toHaveLength(countBeforeReset + 2));

    // 主查询快照切换至南京市：旧提交失效回到 idle，选区县后再切末级区县自动锁定并清空草稿
    run.value = makeRun({
      request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320100', conditions: '' }
    });
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    expect(owner.customRegionScope.value).toMatchObject({ kind: 'selectable', baseCode: '320100' });
    owner.setCustomRegions(['320102']);
    expect(owner.customRegions.value).toStrictEqual(['320102']);

    run.value = makeRun({
      request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320102', conditions: '' }
    });
    expect(owner.customRegionScope.value).toMatchObject({
      kind: 'locked',
      reason: 'leaf',
      label: '南京市 / 玄武区'
    });
    expect(owner.customRegions.value).toStrictEqual([]);
  });

  it('聚合接口返回非缺面积业务错误（code 40000）时将后端错误信息透传到视图状态', async () => {
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }]))
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '权属性质', code: 'QSXZ', fieldType: 'Char', selectable: true, dict: 'd_qsxz' }])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', () =>
        HttpResponse.json({
          success: false,
          code: 40000,
          data: null,
          msg: '统计维度仅支持属性条件中已选中的非数值型字段：QSXZ'
        })
      )
    );

    const { owner } = mountOwner(makeRun(), 'custom');
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    owner.startCustomStat();
    await vi.waitFor(() =>
      expect(owner.customState.value).toStrictEqual({
        kind: 'error',
        message: '统计维度仅支持属性条件中已选中的非数值型字段：QSXZ'
      })
    );
  });

  it('切换查询对象与年份时按最新资源参数重新拉取 /indicators，严格透传后端返回并在空指标时展示 no-indicators', async () => {
    const indicatorRequests: unknown[] = [];
    const aggregateIndicators: string[] = [];
    let failIndicatorsOnce = false;
    server.use(
      mock.get('/backend/api/query-stat/layers', () =>
        HttpResponse.json(
          envelope([
            DLTB_LAYER,
            { ...DLTB_LAYER, year: 2024, tableName: 'bgdc_dltb_2024' },
            {
              property: 'BGDC_CJDCQ',
              year: 2022,
              layerCode: 'CJDCQ',
              layerName: '村级调查区',
              datasetCode: 'BGDC',
              tableName: 'bgdc_cjdcq_2022'
            },
            {
              property: 'CSXHJCTB_FLJGP',
              year: 2025,
              layerCode: 'FLJGP',
              layerName: '福利机构点层',
              datasetCode: 'CSXHJCTB',
              tableName: 'csxhjctb_fljgp_2025'
            },
            {
              property: 'EMPTY_IND',
              year: 2025,
              layerCode: 'EMPTY',
              layerName: '空指标图层',
              datasetCode: 'TEST',
              tableName: 'empty_ind_2025'
            }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '分类', code: 'BZ', fieldType: 'Char', selectable: true, dict: null }])
        )
      ),
      mock.post('/backend/api/query-stat/indicators', async ({ request }) => {
        const body = (await request.json()) as { layerCode: string; property: string; year: number; conditions: string };
        indicatorRequests.push(body);
        if (failIndicatorsOnce) {
          failIndicatorsOnce = false;
          return HttpResponse.json({ success: false, code: 50000, data: null, msg: '指标接口临时异常' });
        }
        if (body.layerCode === 'bgdc_dltb_2025') {
          return HttpResponse.json(
            envelope([
              { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' },
              { code: 'TBDLMJ', name: '图斑地类面积', fieldType: 'Float', unit: '公顷', label: '图斑地类面积（TBDLMJ）· 公顷' }
            ])
          );
        }
        if (body.layerCode === 'bgdc_dltb_2024') {
          return HttpResponse.json(
            envelope([
              { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' },
              { code: 'MJ', name: 'MJ', fieldType: 'Int', unit: '公顷', label: 'MJ（MJ）· 公顷' }
            ])
          );
        }
        if (body.layerCode === 'bgdc_cjdcq_2022') {
          return HttpResponse.json(
            envelope([
              { code: 'DCMJ', name: '调查面积', fieldType: 'Float', unit: '公顷', label: '调查面积（DCMJ）· 公顷' },
              { code: 'SJNF', name: 'SJNF', fieldType: 'Float', unit: '', label: 'SJNF（SJNF）' }
            ])
          );
        }
        if (body.layerCode === 'empty_ind_2025') {
          return HttpResponse.json(envelope([]));
        }
        return HttpResponse.json(
          envelope([{ code: 'SJNF', name: 'SJNF', fieldType: 'Float', unit: '', label: 'SJNF（SJNF）' }])
        );
      }),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { layerCode: string; property: string; year: number; indicator: string };
        aggregateIndicators.push(`${body.layerCode}:${body.indicator}`);
        return HttpResponse.json(
          envelope({
            layerCode: body.layerCode,
            property: body.property,
            year: body.year,
            xzqdm: '320000',
            dimension: 'BZ',
            dimensionName: '分类',
            indicator: body.indicator,
            indicatorName: body.indicator,
            unit: body.indicator === 'COUNT' ? '个' : body.indicator === 'SJNF' ? '' : '公顷',
            categoryCount: 1,
            totalCount: 10,
            totalSum: 100,
            avgPerCategory: 100,
            maxName: '甲',
            maxSum: 100,
            maxRatio: 100,
            minName: '甲',
            minSum: 100,
            minRatio: 100,
            overview: '概况',
            items: [{ code: '1', name: '甲', count: 10, sum: 100, avg: 10, ratio: 100 }]
          })
        );
      })
    );

    const { owner, run } = mountOwner(makeRun(), 'custom');
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    expect(owner.indicators.value.map(item => item.code)).toStrictEqual(['TBMJ', 'TBDLMJ']);
    expect(owner.indicator.value).toBe('TBMJ');
    owner.startCustomStat();
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));

    // 同资源切换年份（2025 → 2024）：重新请求 /indicators 并刷新为 2024 独有的 MJ，点击开始统计后聚合
    run.value = makeRun({
      key: 'bgdc_dltb_2024',
      year: 2024,
      label: '地类图斑 2024',
      request: { kind: 'attribute', layerCode: 'bgdc_dltb_2024', xzqdm: '320000', conditions: '' }
    });
    await vi.waitFor(() => expect(owner.indicators.value.map(item => item.code)).toStrictEqual(['TBMJ', 'MJ']));
    expect(owner.customState.value.kind).toBe('idle');
    owner.startCustomStat();
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));

    // 切换至无 TBMJ 的面层（村级调查区）：严格按后端返回展示并选中首项 DCMJ，不补 COUNT
    run.value = makeRun({
      key: 'bgdc_cjdcq_2022',
      code: 'bgdc_cjdcq',
      year: 2022,
      resourceName: '村级调查区',
      label: '村级调查区 2022',
      request: { kind: 'attribute', layerCode: 'bgdc_cjdcq_2022', xzqdm: '320000', conditions: '' }
    });
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    expect(owner.indicators.value.map(item => item.code)).toStrictEqual(['DCMJ', 'SJNF']);
    expect(owner.indicator.value).toBe('DCMJ');
    owner.startCustomStat();
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));

    // 切换至无面积点层且模拟 /indicators 首次失败，retry 后恢复并严格使用后端返回的 SJNF（不补 COUNT）
    failIndicatorsOnce = true;
    run.value = makeRun({
      key: 'csxhjctb_fljgp_2025',
      code: 'csxhjctb_fljgp',
      year: 2025,
      resourceName: '福利机构点层',
      label: '福利机构点层 2025',
      request: { kind: 'attribute', layerCode: 'csxhjctb_fljgp_2025', xzqdm: '320000', conditions: '' }
    });
    await vi.waitFor(() => expect(owner.customState.value).toStrictEqual({ kind: 'error' }));
    owner.retry();
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    expect(owner.indicators.value.map(item => item.code)).toStrictEqual(['SJNF']);
    expect(owner.indicator.value).toBe('SJNF');
    owner.startCustomStat();
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));

    // 后端返回空指标列表时进入 no-indicators 空态，不补 COUNT 也不卡在 loading
    run.value = makeRun({
      key: 'empty_ind_2025',
      code: 'empty_ind',
      year: 2025,
      resourceName: '空指标图层',
      label: '空指标图层 2025',
      request: { kind: 'attribute', layerCode: 'empty_ind_2025', xzqdm: '320000', conditions: '' }
    });
    await vi.waitFor(() => expect(owner.customState.value).toStrictEqual({ kind: 'no-indicators' }));
    expect(owner.indicators.value).toStrictEqual([]);
    expect(owner.indicator.value).toBeNull();

    expect(aggregateIndicators).toStrictEqual([
      'bgdc_dltb_2025:TBMJ',
      'bgdc_dltb_2024:TBMJ',
      'bgdc_cjdcq_2022:DCMJ',
      'csxhjctb_fljgp_2025:SJNF'
    ]);
    expect(indicatorRequests).toStrictEqual([
      { layerCode: 'bgdc_dltb_2025', property: 'BGDC_DLTB', year: 2025, conditions: '' },
      { layerCode: 'bgdc_dltb_2024', property: 'BGDC_DLTB', year: 2024, conditions: '' },
      { layerCode: 'bgdc_cjdcq_2022', property: 'BGDC_CJDCQ', year: 2022, conditions: '' },
      { layerCode: 'csxhjctb_fljgp_2025', property: 'CSXHJCTB_FLJGP', year: 2025, conditions: '' },
      { layerCode: 'csxhjctb_fljgp_2025', property: 'CSXHJCTB_FLJGP', year: 2025, conditions: '' },
      { layerCode: 'empty_ind_2025', property: 'EMPTY_IND', year: 2025, conditions: '' }
    ]);
  });

  it('统计图表共享 /indicators：面积字段非 TBMJ 时按真实面积指标（如 CZCMJ）聚合，无面积点层直走 COUNT 不发无效 TBMJ', async () => {
    let indicatorCalls = 0;
    const aggregateCalls: { layerCode: string; indicator: string }[] = [];
    server.use(
      mock.get('/backend/api/query-stat/layers', () =>
        HttpResponse.json(
          envelope([
            {
              property: 'BGDC_CZCDYD',
              year: 2022,
              layerCode: 'CZCDYD',
              layerName: '城镇村等用地',
              datasetCode: 'BGDC',
              tableName: 'bgdc_czcdyd_2022'
            },
            {
              property: 'CSXHJCTB_XXP',
              year: 2025,
              layerCode: 'XXP',
              layerName: '学校点层',
              datasetCode: 'CSXHJCTB',
              tableName: 'csxhjctb_xxp_2025'
            }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/fields', ({ request }) =>
        request.json().then((body: unknown) => {
          const { layerCode } = body as { layerCode: string };
          return HttpResponse.json(
            envelope([
              layerCode === 'bgdc_czcdyd_2022'
                ? { name: '城镇村类型', code: 'CZCLX', fieldType: 'Char', selectable: true, dict: 'd_czclx' }
                : { name: '类型', code: 'CC', fieldType: 'Char', selectable: true, dict: null }
            ])
          );
        })
      ),
      mock.post('/backend/api/query-stat/indicators', async ({ request }) => {
        indicatorCalls += 1;
        const { layerCode } = (await request.json()) as { layerCode: string };
        if (layerCode === 'bgdc_czcdyd_2022') {
          return HttpResponse.json(
            envelope([
              { code: 'CZCMJ', name: '城镇村面积', fieldType: 'Float', unit: '公顷', label: '城镇村面积（CZCMJ）· 公顷' },
              { code: 'SJNF', name: 'SJNF', fieldType: 'Float', unit: '', label: 'SJNF（SJNF）' }
            ])
          );
        }
        return HttpResponse.json(
          envelope([{ code: 'SJNF', name: 'SJNF', fieldType: 'Float', unit: '', label: 'SJNF（SJNF）' }])
        );
      }),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { layerCode: string; property: string; year: number; indicator: string };
        aggregateCalls.push({ layerCode: body.layerCode, indicator: body.indicator });
        const isCz = body.layerCode === 'bgdc_czcdyd_2022';
        return HttpResponse.json(
          envelope({
            layerCode: body.layerCode,
            property: body.property,
            year: body.year,
            xzqdm: '320102',
            dimension: isCz ? 'CZCLX' : 'CC',
            dimensionName: isCz ? '城镇村类型' : '类型',
            indicator: body.indicator,
            indicatorName: isCz ? '城镇村面积' : '图斑数量',
            unit: isCz ? '公顷' : '个',
            categoryCount: 1,
            totalCount: isCz ? 193 : 8,
            totalSum: isCz ? 4947.46 : 8,
            avgPerCategory: isCz ? 4947.46 : 8,
            maxName: isCz ? '城市' : '小学',
            maxSum: isCz ? 4803.34 : 8,
            maxRatio: 100,
            minName: isCz ? '城市' : '小学',
            minSum: isCz ? 4803.34 : 8,
            minRatio: 100,
            overview: '概况',
            items: [
              {
                code: '201',
                name: isCz ? '城市' : '小学',
                count: isCz ? 193 : 8,
                sum: isCz ? 4947.46 : 8,
                avg: 25,
                ratio: 100
              }
            ]
          })
        );
      })
    );

    const { owner, mode, run } = mountOwner(
      makeRun({
        key: 'bgdc_czcdyd_2022',
        code: 'bgdc_czcdyd',
        year: 2022,
        resourceName: '城镇村等用地',
        label: '城镇村等用地 2022',
        request: { kind: 'attribute', layerCode: 'bgdc_czcdyd_2022', xzqdm: '320102', conditions: "CZCLX IN ('201')" }
      }),
      'chart'
    );

    await vi.waitFor(() => expect(owner.overviewState.value.kind).toBe('ready'));
    expect(aggregateCalls).toStrictEqual([{ layerCode: 'bgdc_czcdyd_2022', indicator: 'CZCMJ' }]);

    // 切到自定义统计直接复用同一份 /indicators 缓存，不再重复拉取，且停留在 idle 等待手动开始统计
    mode.value = 'custom';
    await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
    expect(indicatorCalls).toBe(1);

    // 切回统计图表并切换到无面积点层：根据 /indicators 无公顷指标直接请求 COUNT，零无效 TBMJ 请求
    mode.value = 'chart';
    run.value = makeRun({
      key: 'csxhjctb_xxp_2025',
      code: 'csxhjctb_xxp',
      year: 2025,
      resourceName: '学校点层',
      label: '学校点层 2025',
      shape: 'point',
      request: { kind: 'attribute', layerCode: 'csxhjctb_xxp_2025', xzqdm: '320102', conditions: "CC IN ('小学')" }
    });
    await vi.waitFor(() =>
      expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { indicator: 'COUNT', totalCount: 8 } })
    );
    expect(aggregateCalls.at(-1)).toStrictEqual({ layerCode: 'csxhjctb_xxp_2025', indicator: 'COUNT' });
  });

  it('自定义统计支持取消：首次取消中止请求并回到 idle 保留草稿；重算取消无缝恢复上一份图表结果与筛选态', async () => {
    const abortSpy = vi.spyOn(XMLHttpRequest.prototype, 'abort');
    let aggregateCalls = 0;
    const pendingReleases: (() => void)[] = [];
    let holdAggregate = true;
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([
            { name: '权属性质', code: 'QSXZ', fieldType: 'Char', selectable: true, dict: 'd_qsxz' },
            { name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        aggregateCalls += 1;
        const body = (await request.json()) as { dimension: string; xzqdm?: string };
        if (holdAggregate) {
          await new Promise<void>(resolve => {
            pendingReleases.push(resolve);
          });
        }
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: body.xzqdm ?? '320000',
            dimension: body.dimension,
            dimensionName: body.dimension === 'DLBM' ? '地类编码' : '权属性质',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 100,
            totalSum: 500,
            avgPerCategory: 500,
            maxName: '水田',
            maxSum: 500,
            maxRatio: 100,
            minName: '水田',
            minSum: 500,
            minRatio: 100,
            overview: '概况',
            items: [{ code: '0101', name: '水田', count: 100, sum: 500, avg: 5, ratio: 100 }]
          })
        );
      })
    );

    try {
      const { owner } = mountOwner(
        makeRun({
          request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320000', conditions: '' }
        }),
        'custom'
      );
      await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));

      // 首次统计中途取消：真正触发 XHR abort 中止请求，回到 idle 紧凑态，保留已选草稿，不进入 error
      owner.setCustomRegions(['320100', '320500']);
      owner.setDimension('DLBM');
      owner.startCustomStat();
      await vi.waitFor(() => expect(aggregateCalls).toBe(1));
      expect(owner.customState.value.kind).toBe('loading');

      const abortsBeforeFirst = abortSpy.mock.calls.length;
      owner.cancelCustomStat();
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBeforeFirst);
      expect(owner.customState.value.kind).toBe('idle');
      expect(owner.customRegions.value).toStrictEqual(['320100', '320500']);
      expect(owner.dimension.value).toBe('DLBM');

      // 再次开始统计并正常完成
      holdAggregate = false;
      owner.startCustomStat();
      await vi.waitFor(() =>
        expect(owner.customState.value).toMatchObject({ kind: 'ready', data: { dimension: 'DLBM' } })
      );
      owner.setSelectedSeries(['0101']);

      // 改维度再次统计时中途取消：中止第二次请求，无缝恢复第一次 DLBM 结果与 selectedSeries，同时保留新草稿 QSXZ
      holdAggregate = true;
      owner.setDimension('QSXZ');
      owner.startCustomStat();
      await vi.waitFor(() => expect(aggregateCalls).toBe(3));
      expect(owner.customState.value.kind).toBe('loading');

      const abortsBeforeSecond = abortSpy.mock.calls.length;
      owner.cancelCustomStat();
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBeforeSecond);
      await vi.waitFor(() =>
        expect(owner.customState.value).toMatchObject({ kind: 'ready', data: { dimension: 'DLBM' } })
      );
      expect(owner.selectedSeries.value).toStrictEqual(['0101']);
      expect(owner.dimension.value).toBe('QSXZ');
    } finally {
      for (const release of pendingReleases) {
        release();
      }
      abortSpy.mockRestore();
    }
  });

  it('统计图表支持取消：首次无缓存取消中止请求并返回切回表格标志，重进可重新拉取；有缓存刷新取消保留旧图不切走', async () => {
    const abortSpy = vi.spyOn(XMLHttpRequest.prototype, 'abort');
    let aggregateCalls = 0;
    const pendingReleases: (() => void)[] = [];
    let holdAggregate = true;
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([{ name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' }])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', async () => {
        aggregateCalls += 1;
        if (holdAggregate) {
          await new Promise<void>(resolve => {
            pendingReleases.push(resolve);
          });
        }
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: '320000',
            dimension: 'DLBM',
            dimensionName: '地类编码',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 50,
            totalSum: 200,
            avgPerCategory: 200,
            maxName: '水田',
            maxSum: 200,
            maxRatio: 100,
            minName: '水田',
            minSum: 200,
            minRatio: 100,
            overview: '概况',
            items: [{ code: '0101', name: '水田', count: 50, sum: 200, avg: 4, ratio: 100 }]
          })
        );
      })
    );

    try {
      const { owner, mode, run } = mountOwner(makeRun(), 'chart');
      await vi.waitFor(() => expect(aggregateCalls).toBe(1));

      // 首次加载无缓存：取消中止请求并返回 true（由视图切回属性表格）
      const abortsBeforeFirst = abortSpy.mock.calls.length;
      expect(owner.cancelOverviewStat()).toBe(true);
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBeforeFirst);
      mode.value = 'table';
      await nextTick();

      // 放行后再次切回统计图表：正常发起新请求并渲染就绪
      holdAggregate = false;
      mode.value = 'chart';
      await vi.waitFor(() => expect(owner.overviewState.value.kind).toBe('ready'));
      expect(aggregateCalls).toBe(2);

      // 已有缓存图表时触发刷新并取消：中止刷新请求且返回 false，保持展示已有图表不切走
      holdAggregate = true;
      owner.retry();
      await vi.waitFor(() => expect(aggregateCalls).toBe(3));
      const abortsBeforeRefresh = abortSpy.mock.calls.length;
      expect(owner.cancelOverviewStat()).toBe(false);
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBeforeRefresh);
      await vi.waitFor(() => expect(owner.overviewFetching.value).toBe(false));
      expect(owner.overviewState.value.kind).toBe('ready');
      // 切维度加载中途取消：中止新维度请求并无缝回滚至上一稳定维度（DLBM），返回 false 不切回属性表格
      server.use(
        mock.post('/backend/api/query-stat/fields', () =>
          HttpResponse.json(
            envelope([
              { name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' },
              { name: '权属性质', code: 'QSXZ', fieldType: 'Char', selectable: true, dict: 'd_qsxz' }
            ])
          )
        )
      );
      run.value = makeRun({
        request: {
          kind: 'attribute',
          layerCode: 'bgdc_dltb_2025',
          xzqdm: '320000',
          conditions: "DLBM IN ('0101') AND QSXZ IN ('30')"
        }
      });
      holdAggregate = false;
      await vi.waitFor(() =>
        expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { dimension: 'DLBM' } })
      );

      holdAggregate = true;
      owner.setOverviewDimension('QSXZ');
      expect(owner.overviewDimension.value).toBe('QSXZ');
      await vi.waitFor(() => expect(owner.overviewState.value.kind).toBe('loading'));

      const abortsBeforeSwitchCancel = abortSpy.mock.calls.length;
      expect(owner.cancelOverviewStat()).toBe(false);
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBeforeSwitchCancel);
      expect(owner.overviewDimension.value).toBe('DLBM');
      await vi.waitFor(() =>
        expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { dimension: 'DLBM' } })
      );
    } finally {
      for (const release of pendingReleases) {
        release();
      }
      abortSpy.mockRestore();
    }
  });

  it('自定义统计：失败快照不污染取消回滚点，且同帧立即取消不向旧快照误发 refetch', async () => {
    let aggregateCalls = 0;
    let failDimension: string | null = null;
    const pendingReleases: (() => void)[] = [];
    let holdDimension: string | null = null;
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([
            { name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' },
            { name: '权属性质', code: 'QSXZ', fieldType: 'Char', selectable: true, dict: 'd_qsxz' },
            { name: '坡度级别', code: 'PDJB', fieldType: 'Char', selectable: true, dict: 'd_pdjb' }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { dimension: string };
        aggregateCalls += 1;
        if (holdDimension === body.dimension) {
          await new Promise<void>(resolve => {
            pendingReleases.push(resolve);
          });
        }
        if (failDimension === body.dimension) {
          return HttpResponse.json({ success: false, code: 500, data: null, msg: '服务端临时失败' });
        }
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: '320000',
            dimension: body.dimension,
            dimensionName: body.dimension,
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 50,
            totalSum: 200,
            avgPerCategory: 200,
            maxName: '水田',
            maxSum: 200,
            maxRatio: 100,
            minName: '水田',
            minSum: 200,
            minRatio: 100,
            overview: '概况',
            items: [{ code: '0101', name: '水田', count: 50, sum: 200, avg: 4, ratio: 100 }]
          })
        );
      })
    );

    try {
      const { owner } = mountOwner(makeRun(), 'custom');
      await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));

      // S1（DLBM）成功
      owner.startCustomStat();
      await vi.waitFor(() =>
        expect(owner.customState.value).toMatchObject({ kind: 'ready', data: { dimension: 'DLBM' } })
      );

      // S2（QSXZ）失败：保留 S1 作为有效回滚点
      failDimension = 'QSXZ';
      owner.setDimension('QSXZ');
      owner.startCustomStat();
      await vi.waitFor(() => expect(owner.customState.value.kind).toBe('error'));

      // S3（PDJB）挂起并中途取消：回滚到最近成功态 S1（DLBM），而非失败的 S2
      failDimension = null;
      holdDimension = 'PDJB';
      owner.setDimension('PDJB');
      owner.startCustomStat();
      await vi.waitFor(() => expect(owner.customState.value.kind).toBe('loading'));

      owner.cancelCustomStat();
      await vi.waitFor(() =>
        expect(owner.customState.value).toMatchObject({ kind: 'ready', data: { dimension: 'DLBM' } })
      );

      // 同帧立即发起 S4 并在 nextTick 前取消回滚到已缓存的 S1：不应向 S1 补发多余 refetch
      const callsBeforeSameTick = aggregateCalls;
      owner.setDimension('QSXZ');
      owner.startCustomStat();
      owner.cancelCustomStat();
      await nextTick();
      await nextTick();
      expect(aggregateCalls).toBe(callsBeforeSameTick);
      expect(owner.customState.value).toMatchObject({ kind: 'ready', data: { dimension: 'DLBM' } });
    } finally {
      for (const release of pendingReleases) {
        release();
      }
    }
  });

  it('连续查询且前一次统计尚未返回时：统计图表与自定义统计均递增运行序号驱动计时归零，且自定义统计序号严格单调不回退', async () => {
    const pendingReleases: (() => void)[] = [];
    let holdAggregate = true;
    server.use(
      mock.get('/backend/api/query-stat/layers', () => HttpResponse.json(envelope([DLTB_LAYER]))),
      mock.post('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([{ code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积' }])
        )
      ),
      mock.post('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([
            { name: '地类编码', code: 'DLBM', fieldType: 'Char', selectable: true, dict: 'd_dlbm' },
            { name: '权属性质', code: 'QSXZ', fieldType: 'Char', selectable: true, dict: 'd_qsxz' }
          ])
        )
      ),
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { dimension: string };
        if (holdAggregate) {
          await new Promise<void>(resolve => {
            pendingReleases.push(resolve);
          });
        }
        return HttpResponse.json(
          envelope({
            layerCode: 'bgdc_dltb_2025',
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: '320000',
            dimension: body.dimension,
            dimensionName: body.dimension === 'QSXZ' ? '权属性质' : '地类编码',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 50,
            totalSum: 200,
            avgPerCategory: 200,
            maxName: '水田',
            maxSum: 200,
            maxRatio: 100,
            minName: '水田',
            minSum: 200,
            minRatio: 100,
            overview: '概况',
            items: [{ code: '0101', name: '水田', count: 50, sum: 200, avg: 4, ratio: 100 }]
          })
        );
      })
    );

    try {
      const { owner, mode, run, revision } = mountOwner(
        makeRun({
          request: {
            kind: 'attribute',
            layerCode: 'bgdc_dltb_2025',
            xzqdm: '320000',
            conditions: "DLBM IN ('0101')"
          }
        }),
        'chart'
      );
      await vi.waitFor(() => expect(owner.overviewFetching.value).toBe(true));
      const seq1 = owner.overviewRunId.value;

      // 场景 1：统计图表前一次聚合尚未返回，修改条件后再次查询 -> overviewRunId 立即递增驱动计时归零
      run.value = makeRun({
        request: {
          kind: 'attribute',
          layerCode: 'bgdc_dltb_2025',
          xzqdm: '320000',
          conditions: "DLBM IN ('0101','0103') AND QSXZ IN ('30')"
        }
      });
      revision.value += 1;
      await vi.waitFor(() => expect(owner.overviewRunId.value).toBeGreaterThan(seq1));
      const seq2 = owner.overviewRunId.value;

      // 场景 2：同条件仍在途时再次重查 -> overviewRunId 同样立即递增
      revision.value += 1;
      await vi.waitFor(() => expect(owner.overviewRunId.value).toBeGreaterThan(seq2));
      const seq3 = owner.overviewRunId.value;

      // 放行并落定 DLBM，随后切到未缓存的 QSXZ -> overviewRunId 递增；再切回已缓存 DLBM -> 不递增
      holdAggregate = false;
      for (const release of pendingReleases.splice(0)) {
        release();
      }
      await vi.waitFor(() =>
        expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { dimension: 'DLBM' } })
      );
      holdAggregate = true;
      owner.setOverviewDimension('QSXZ');
      expect(owner.overviewRunId.value).toBeGreaterThan(seq3);
      const seq4 = owner.overviewRunId.value;
      holdAggregate = false;
      for (const release of pendingReleases.splice(0)) {
        release();
      }
      await vi.waitFor(() =>
        expect(owner.overviewState.value).toMatchObject({ kind: 'ready', data: { dimension: 'QSXZ' } })
      );
      owner.setOverviewDimension('DLBM');
      expect(owner.overviewRunId.value).toBe(seq4);

      // 场景 3：自定义统计聚合尚未返回时修改左侧属性条件重查 -> customRunId 立即递增；之后再手动开始统计仍严格递增
      mode.value = 'custom';
      await vi.waitFor(() => expect(owner.customState.value.kind).toBe('idle'));
      holdAggregate = true;
      owner.startCustomStat();
      await vi.waitFor(() => expect(owner.customFetching.value).toBe(true));
      const customSeq1 = owner.customRunId.value;

      run.value = makeRun({
        request: {
          kind: 'attribute',
          layerCode: 'bgdc_dltb_2025',
          xzqdm: '320000',
          conditions: "DLBM IN ('0103')"
        }
      });
      revision.value += 1;
      await vi.waitFor(() => expect(owner.customRunId.value).toBeGreaterThan(customSeq1));
      const customSeq2 = owner.customRunId.value;

      holdAggregate = false;
      for (const release of pendingReleases.splice(0)) {
        release();
      }
      await vi.waitFor(() => expect(owner.customState.value.kind).toBe('ready'));

      // 再次点击开始统计：序号严格大于 customSeq2（不因 nextCustomRunId 未同步而回退）
      owner.startCustomStat();
      expect(owner.customRunId.value).toBeGreaterThan(customSeq2);
    } finally {
      for (const release of pendingReleases) {
        release();
      }
    }
  });
});
