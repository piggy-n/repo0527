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
  it('可选统计图层与固定指标按标准信封解析', async () => {
    let seenYear: string | null = null;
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
      mock.get('/backend/api/query-stat/indicators', () =>
        HttpResponse.json(
          envelope([
            { code: 'COUNT', name: '图斑数量', unit: '个', label: '图斑数量（COUNT）· 个' },
            { code: 'TBMJ', name: '图斑面积', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }
          ])
        )
      )
    );

    const layers = await fetchStatLayers(2025);
    const indicators = await fetchStatIndicators();
    expect(seenYear).toBe('2025');
    expect(layers).toHaveLength(1);
    expect(layers[0]?.property).toBe('BGDC_DLTB');
    expect(indicators.map(item => item.code)).toStrictEqual(['COUNT', 'TBMJ']);
  });

  it('维度字段将未命名或 "-" 的名称回退为字段代码', async () => {
    server.use(
      mock.get('/backend/api/query-stat/fields', () =>
        HttpResponse.json(
          envelope([
            { name: '耕地坡度级别', code: 'GDPDJB', fieldType: 'Char', selectable: true, dict: 'd1' },
            { name: '-', code: 'SJDB', fieldType: 'Char', selectable: true, dict: null },
            { name: null, code: 'WYBM', fieldType: 'Char', selectable: true, dict: null },
            { name: '图斑面积', code: 'TBMJ', fieldType: 'Float', selectable: false, dict: null }
          ])
        )
      )
    );

    const fields = await fetchStatFields('BGDC_DLTB', 2025);
    expect(fields.map(field => [field.code, field.name, field.selectable])).toStrictEqual([
      ['GDPDJB', '耕地坡度级别', true],
      ['SJDB', 'SJDB', true],
      ['WYBM', 'WYBM', true],
      ['TBMJ', '图斑面积', false]
    ]);
  });

  it('聚合统计支持有数据与无数据（max*/min* 为 null），无面积字段按业务错误抛出 ApiError', async () => {
    server.use(
      mock.post('/backend/api/query-stat/aggregate', async ({ request }) => {
        const body = (await request.json()) as { property: string; xzqdm: string; indicator: string };
        if (body.property === 'CSXHJCTB_FLJGP' && body.indicator === 'TBMJ') {
          return HttpResponse.json({
            success: false,
            code: 40000,
            data: null,
            msg: '当前图层没有图斑面积字段，无法按面积统计'
          });
        }
        if (body.xzqdm === '999999') {
          return HttpResponse.json(
            envelope({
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
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'GDPDJB',
      indicator: 'TBMJ',
      method: 'sum'
    });
    expect(ok.items[0]?.name).toBe('≤2°');

    const empty = await fetchStatAggregate({
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '999999',
      dimension: 'DLBM',
      indicator: 'TBMJ',
      method: 'sum'
    });
    expect(empty.maxName).toBeNull();
    expect(empty.items).toStrictEqual([]);

    await expect(
      fetchStatAggregate({
        property: 'CSXHJCTB_FLJGP',
        year: 2025,
        xzqdm: '320100',
        dimension: 'CCN',
        indicator: 'TBMJ',
        method: 'sum'
      })
    ).rejects.toMatchObject({ kind: 'business', code: 40000 });
  });

  it('导出统计结果 CSV 解析服务端文件名并返回文件流', async () => {
    let sentBody: unknown = null;
    server.use(
      mock.post('/backend/api/query-stat/export', async ({ request }) => {
        sentBody = await request.json();
        return new HttpResponse('统计维度,维度名称\n耕地坡度级别,≤2°\n', {
          headers: {
            'Content-Type': 'text/csv;charset=UTF-8',
            'Content-Disposition': 'attachment; filename="query_stat_BGDC_DLTB_2025_320000_GDPDJB_TBMJ.csv"'
          }
        });
      })
    );

    const params = {
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'GDPDJB',
      indicator: 'TBMJ',
      method: 'sum'
    } as const;
    const file = await exportStatCsv(params);
    expect(sentBody).toStrictEqual(params);
    expect(file.fileName).toBe('query_stat_BGDC_DLTB_2025_320000_GDPDJB_TBMJ.csv');
  });
});
