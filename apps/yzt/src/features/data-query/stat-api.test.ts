import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  exportStatCsv,
  fetchStatAggregate,
  fetchStatFields,
  fetchStatIndicators,
  fetchStatLayers
} from './stat-api';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const envelope = (data: unknown) => ({ success: true, code: 200, data, msg: '请求成功' });

describe('查询结果统计接口（stat-api）', () => {
  it('可选统计图层与按资源动态拉取的统计指标按标准信封解析，/indicators 入参与 /fields 一致', async () => {
    let seenYear: string | null = null;
    let seenIndicatorsBody: unknown = null;
    server.use(
      mock.get('/backend/api/query-stat/layers', ({ request }) => {
        seenYear = new URL(request.url).searchParams.get('year');
        return HttpResponse.json(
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
        );
      }),
      mock.post('/backend/api/query-stat/indicators', async ({ request }) => {
        seenIndicatorsBody = await request.json();
        return HttpResponse.json(
          envelope([
            { code: 'GDDB', name: '耕地等别', fieldType: 'Int', unit: '', label: '耕地等别（GDDB）' },
            { code: 'TBDLMJ', name: '图斑地类面积', fieldType: 'Float', unit: '公顷', label: '图斑地类面积（TBDLMJ）· 公顷' },
            { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }
          ])
        );
      })
    );

    const layers = await fetchStatLayers(2025);
    const indicators = await fetchStatIndicators({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      conditions: ''
    });
    expect(seenYear).toBe('2025');
    expect(seenIndicatorsBody).toStrictEqual({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      conditions: ''
    });
    expect(layers).toHaveLength(1);
    expect(layers[0]?.property).toBe('BGDC_DLTB');
    expect(indicators.map(item => [item.code, item.unit, item.fieldType])).toStrictEqual([
      ['GDDB', '', 'Int'],
      ['TBDLMJ', '公顷', 'Float'],
      ['TBMJ', '公顷', 'Float']
    ]);
  });

  it('维度字段以 POST 传 layerCode 与 conditions，并将未命名或 "-" 的名称回退为字段代码', async () => {
    let sentBody: unknown = null;
    server.use(
      mock.post('/backend/api/query-stat/fields', async ({ request }) => {
        sentBody = await request.json();
        return HttpResponse.json(
          envelope([
            { name: '耕地坡度级别', code: 'GDPDJB', fieldType: 'Char', selectable: true, dict: 'd1' },
            { name: '-', code: 'SJDB', fieldType: 'Char', selectable: true, dict: null },
            { name: null, code: 'WYBM', fieldType: 'Char', selectable: true, dict: null },
            { name: '图斑面积', code: 'TBMJ', fieldType: 'Float', selectable: false, dict: null }
          ])
        );
      })
    );

    const fields = await fetchStatFields({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      conditions: "GDPDJB = '1'"
    });
    expect(sentBody).toStrictEqual({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      conditions: "GDPDJB = '1'"
    });
    expect(fields.map(field => [field.code, field.name, field.selectable])).toStrictEqual([
      ['GDPDJB', '耕地坡度级别', true],
      ['SJDB', 'SJDB', true],
      ['WYBM', 'WYBM', true],
      ['TBMJ', '图斑面积', false]
    ]);
  });

  it('聚合统计支持行政区、空间几何（xzqdm 为 null）与空数据，无面积字段按业务错误抛出 ApiError', async () => {
    const seenBodies: unknown[] = [];
    server.use(
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as {
          layerCode: string;
          property: string;
          xzqdm?: string;
          geometry?: string;
          indicator: string;
        };
        seenBodies.push(body);
        if (body.property === 'CSXHJCTB_FLJGP' && body.indicator === 'TBMJ') {
          return HttpResponse.json({
            success: false,
            code: 40000,
            data: null,
            msg: '当前图层没有图斑面积字段，无法按面积统计'
          });
        }
        if (body.geometry) {
          return HttpResponse.json(
            envelope({
              layerCode: body.layerCode,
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
              overview: '当前范围内共 152 个图斑。',
              items: [{ code: '0101', name: '水田', count: 152, sum: 374.14, avg: 2.46, ratio: 100 }]
            })
          );
        }
        if (body.xzqdm === '999999') {
          return HttpResponse.json(
            envelope({
              layerCode: body.layerCode,
              property: 'BGDC_DLTB',
              year: 2025,
              xzqdm: '999999',
              dimension: 'DLBM',
              dimensionName: '地类编码',
              indicator: 'TBMJ',
              indicatorName: '图斑面积',
              unit: '公顷',
              categoryCount: 0,
              totalCount: 0,
              totalSum: 0,
              avgPerCategory: 0,
              maxName: null,
              maxSum: null,
              maxRatio: null,
              minName: null,
              minSum: null,
              minRatio: null,
              overview: '当前查询范围内没有可统计的图斑。',
              items: []
            })
          );
        }
        return HttpResponse.json(
          envelope({
            layerCode: body.layerCode,
            property: 'BGDC_DLTB',
            year: 2025,
            xzqdm: '320000',
            dimension: 'GDPDJB',
            dimensionName: '耕地坡度级别',
            indicator: 'TBMJ',
            indicatorName: '图斑面积',
            unit: '公顷',
            categoryCount: 1,
            totalCount: 100,
            totalSum: 52.5,
            avgPerCategory: 52.5,
            maxName: '≤2°',
            maxSum: 52.5,
            maxRatio: 100,
            minName: '≤2°',
            minSum: 52.5,
            minRatio: 100,
            overview: '查询图斑合计 100 个。',
            items: [{ code: '1', name: '≤2°', count: 100, sum: 52.5, avg: 0.53, ratio: 100 }]
          })
        );
      })
    );

    const ok = await fetchStatAggregate({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      conditions: "GDPDJB = '1'",
      dimension: 'GDPDJB',
      indicator: 'TBMJ',
      method: 'sum'
    });
    expect(ok.layerCode).toBe('bgdc_dltb_2025');
    expect(ok.items[0]?.name).toBe('≤2°');

    const spatial = await fetchStatAggregate({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      geometry: '{"type":"Polygon","coordinates":[[[118.7,32],[118.8,32],[118.8,32.1],[118.7,32.1],[118.7,32]]]}',
      relation: 'INTERSECTS',
      conditions: "DLBM IN ('0101')",
      dimension: 'DLBM',
      indicator: 'TBMJ',
      method: 'sum'
    });
    expect(spatial.xzqdm).toBeNull();
    expect(spatial.totalCount).toBe(152);
    expect(seenBodies[1]).toMatchObject({
      layerCode: 'bgdc_dltb_2025',
      relation: 'INTERSECTS',
      conditions: "DLBM IN ('0101')"
    });

    const empty = await fetchStatAggregate({
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '999999',
      conditions: "DLBM = '0101'",
      dimension: 'DLBM',
      indicator: 'TBMJ',
      method: 'sum'
    });
    expect(empty.maxName).toBeNull();
    expect(empty.items).toStrictEqual([]);

    await expect(
      fetchStatAggregate({
        layerCode: 'csxhjctb_fljgp_2025',
        property: 'CSXHJCTB_FLJGP',
        year: 2025,
        xzqdm: '320100',
        conditions: "CCN = '养老设施'",
        dimension: 'CCN',
        indicator: 'TBMJ',
        method: 'sum'
      })
    ).rejects.toMatchObject({ kind: 'business', code: 40000 });
  });

  it('导出统计结果 CSV 支持行政区与空间范围，缺省响应头时生成不含 undefined 的回退文件名', async () => {
    const sentBodies: unknown[] = [];
    server.use(
      mock.post('/backend/api/query-stat/export', async ({ request }) => {
        const body = (await request.json()) as { geometry?: string };
        sentBodies.push(body);
        if (body.geometry) {
          return new HttpResponse('统计维度,维度名称\n地类编码,水田\n', {
            headers: { 'Content-Type': 'text/csv;charset=UTF-8' }
          });
        }
        return new HttpResponse('统计维度,维度名称\n耕地坡度级别,≤2°\n', {
          headers: {
            'Content-Type': 'text/csv;charset=UTF-8',
            'Content-Disposition': 'attachment; filename="query_stat_bgdc_dltb_2025_320000_GDPDJB_TBMJ.csv"'
          }
        });
      })
    );

    const regionParams = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      conditions: "GDPDJB = '1'",
      dimension: 'GDPDJB',
      indicator: 'TBMJ',
      method: 'sum'
    } as const;
    const regionFile = await exportStatCsv(regionParams);
    expect(sentBodies[0]).toStrictEqual(regionParams);
    expect(regionFile.fileName).toBe('query_stat_bgdc_dltb_2025_320000_GDPDJB_TBMJ.csv');

    const spatialParams = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      geometry: '{"type":"Polygon","coordinates":[[[118.7,32],[118.8,32],[118.8,32.1],[118.7,32.1],[118.7,32]]]}',
      relation: 'INTERSECTS',
      conditions: "DLBM IN ('0101')",
      dimension: 'DLBM',
      indicator: 'TBMJ',
      method: 'sum'
    } as const;
    const spatialFile = await exportStatCsv(spatialParams);
    expect(sentBodies[1]).toStrictEqual(spatialParams);
    expect(spatialFile.fileName).toBe('query_stat_bgdc_dltb_2025_DLBM_TBMJ.csv');
  });
});
