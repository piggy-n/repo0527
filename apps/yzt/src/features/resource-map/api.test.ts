import type { Point } from 'geojson';
import { HttpResponse, type JsonBodyType, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureHttp } from '@/shared/http/configure';
import { ApiError } from '@/shared/http/errors';
import { required } from '@/shared/testing/required';
import {
  fetchFeatureDetail,
  fetchIndustryStats,
  fetchResourceMinZooms,
  fetchResourceTree,
  guidCondition,
  guidEquals,
  queryFeaturesAt,
  queryRelatedRecords,
  RELATED_PAGE_SIZE,
  searchCondition,
  searchFeatures
} from './api';
import { builtInMinZooms } from './min-zooms';
import { byIdFields, resourceTreeData, resourceTreeResponse } from './test-data';

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  configureHttp({});
});

afterAll(() => {
  server.close();
});

function mockTree(body: JsonBodyType = resourceTreeResponse()) {
  server.use(mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(body)));
}

describe('fetchResourceMinZooms', () => {
  const MIN_ZOOMS_URL = '*/resource-min-zooms.json';

  it('读部署的配置，不经过 /backend；空表就是都不限制（ADR 0137）', async () => {
    const urls: string[] = [];
    let body: JsonBodyType = { csxhjctb_lrdl: 12 };
    server.use(
      mock.get(MIN_ZOOMS_URL, ({ request }) => {
        urls.push(new URL(request.url).pathname);
        return HttpResponse.json(body);
      })
    );

    await expect(fetchResourceMinZooms()).resolves.toStrictEqual({ csxhjctb_lrdl: 12 });
    expect(urls).toStrictEqual(['/resource-min-zooms.json']);

    body = {};
    await expect(fetchResourceMinZooms()).resolves.toStrictEqual({});
  });

  it.each([
    ['文件缺失', () => new HttpResponse(null, { status: 404 })],
    ['nginx 回退成 index.html', () => HttpResponse.html('<!doctype html><title>现状图</title>')],
    ['级别超过数据源的最大级别', () => HttpResponse.json({ csxhjctb_lrdl: 16 })],
    ['不是对象', () => HttpResponse.json([8])],
    ['网络失败', () => HttpResponse.error()]
  ])('%s：用构建时带上的层级，不抛错，不退回到不限制', async (_, respond) => {
    server.use(mock.get(MIN_ZOOMS_URL, respond));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(fetchResourceMinZooms()).resolves.toStrictEqual(builtInMinZooms());
    expect(warn).toHaveBeenCalledOnce();
  });

  it('请求被取消时照样抛出，不当成读取失败', async () => {
    server.use(mock.get(MIN_ZOOMS_URL, () => HttpResponse.json({})));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const controller = new AbortController();
    controller.abort();

    await expect(fetchResourceMinZooms(controller.signal)).rejects.toBeInstanceOf(ApiError);
    expect(warn).not.toHaveBeenCalled();
  });

  it('关闭开关时不请求，都不限制（ADR 0132）', async () => {
    let requests = 0;
    server.use(
      mock.get(MIN_ZOOMS_URL, () => {
        requests += 1;
        return HttpResponse.json({ csxhjctb_lrdl: 12 });
      })
    );
    vi.resetModules();
    vi.stubEnv('VITE_RESOURCE_MIN_ZOOM_ENABLED', 'false');
    const disabled = await import('./api');

    await expect(disabled.fetchResourceMinZooms()).resolves.toStrictEqual({});
    expect(requests).toBe(0);
  });
});

describe('fetchResourceTree', () => {
  it('按实测结构解析：分类带 children（可能为空），图层没有；丢弃未声明的 resource 字段', async () => {
    mockTree();

    const tree = await fetchResourceTree();

    expect(tree.map(({ code, name }) => [code, name])).toStrictEqual([
      [null, '基础库'],
      [null, '公共库'],
      ['sqsx', '三区三线']
    ]);
    const [land] = tree[0]?.children ?? [];
    expect(land && 'children' in land ? land.children[2] : undefined).toStrictEqual({
      code: 'bgdc_dltb',
      name: '地类图斑',
      geoType: 'Polygon',
      yearList: [2022]
    });
    expect(tree[0]?.children[1]).toStrictEqual({ code: null, name: '海洋资源', children: [] });
  });

  it.each([
    ['几何类型是 null（2026-11-18 192.168.1.180 的 bgdc_dltb_czc）', { geoType: null }],
    ['几何类型不在 Polygon、Line、Point 之内', { geoType: 'MultiPolygon' }],
    ['年份列表为空', { yearList: [] }]
  ])('%s：只跳过这个图层，打一条警告，别的资源照常', async (_, broken) => {
    mockTree();
    const expected = await fetchResourceTree();
    const data = resourceTreeData();
    const land = required(data[0]?.children[0], '基础库下的土地资源');
    if (!('children' in land)) {
      throw new Error('土地资源应当是分类');
    }
    const layer = { code: 'bgdc_dltb_czc', name: 'DLTB_CZC', geoType: 'Polygon', resource: '土地资源', yearList: [2021] };
    const invalid = { ...layer, ...broken };
    land.children.splice(1, 0, invalid);
    mockTree(resourceTreeResponse(data));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(fetchResourceTree()).resolves.toStrictEqual(expected);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('资源树'), [invalid]);
  });

  it.each([
    ['分类的 children 不是数组', [{ code: null, name: '基础库', children: null }]],
    ['分类里有不是对象的节点', [{ code: null, name: '基础库', children: ['bgdc_dltb'] }]],
    ['不是数组', { code: null, name: '基础库', children: [] }]
  ])('%s：结构不对，整棵树格式不符', async (_, data) => {
    mockTree(resourceTreeResponse(data));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(fetchResourceTree()).rejects.toMatchObject({ kind: 'invalid-response' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('业务码不是 200：抛出 ApiError，不弹全局提示（失败由资源列表显示并重试）', async () => {
    const onError = vi.fn<(error: ApiError) => void>();
    configureHttp({ onError });
    mockTree({ code: 500, msg: '系统异常', success: false, data: null });

    await expect(fetchResourceTree()).rejects.toBeInstanceOf(ApiError);
    expect(onError).not.toHaveBeenCalled();
  });
});

// 实测的记录（2026-10-14，地类图斑），只留几个字段
const GUID = '1e6325bc5c544dc4b845cdd328d2599c';
const RECORD = { guid: GUID, bsm: '320826211000006380', dlbm: '0101', dlmc: '水田', tbmj: 6033.8398 };
const SQUARE = { type: 'Polygon', coordinates: [[[119, 33], [119.1, 33], [119.1, 33.1], [119, 33]]] };

// 分页插件的返回（没有信封）
const page = (list: unknown[]) => ({ total: list.length, list, pageNum: 1, pageSize: 2, pages: 1 });

// 记下请求的查询参数，返回给定的响应
function mockQuery(path: string, body: JsonBodyType, received: URLSearchParams[] = []) {
  server.use(
    mock.get(`/backend${path}`, ({ request }) => {
      received.push(new URL(request.url).searchParams);
      return HttpResponse.json(body);
    })
  );
  return received;
}

describe('要素查询（ADR 0047）', () => {
  it('范围查询：图层编码、几何（JSON）、相交、分页都放在查询参数里；返回没有信封', async () => {
    const received = mockQuery('/api/query/scope/geojson/page', page([RECORD]));
    const point: Point = { type: 'Point', coordinates: [119.28, 33.82] };

    const result = await queryFeaturesAt('bgdc_dltb_2022', point, { pageNum: 2, pageSize: 30 });

    expect(result).toStrictEqual({ total: 1, list: [RECORD] });
    expect(Object.fromEntries(received[0] ?? [])).toStrictEqual({
      layerCode: 'bgdc_dltb_2022',
      geometry: JSON.stringify(point),
      relation: 'INTERSECTS',
      pageNum: '2',
      pageSize: '30'
    });
  });

  it('详情：按 guid 并行查属性（attr/byId）和完整几何（全世界范围），几何字符串解析成 GeoJSON', async () => {
    // 2026-12-08 实测的样子：重要字段在前，没配名称的是"-"或字段编码本身，字典字段的值已换成名称
    const attributes = mockQuery('/api/query/attr/byId', [
      { code: 'dlbm', name: '地类编码', value: '城镇住宅用地', important: 'true' },
      { code: 'bsm', name: '标识码', value: '321084211000135613', important: null },
      { code: 'tbmj', name: '-', value: 43954.648, important: 'false' },
      { code: 'cbrs', name: 'cbrs', value: '', important: null }
    ]);
    const geometries = mockQuery('/api/query/scope/geojson', [{ guid: GUID, geom: JSON.stringify(SQUARE) }]);

    const detail = await fetchFeatureDetail('bgdc_dltb_2022', GUID);

    expect(detail).toStrictEqual({
      properties: { dlbm: '城镇住宅用地', bsm: '321084211000135613', tbmj: 43954.648, cbrs: '' },
      fields: [
        { code: 'dlbm', name: '地类编码', important: true },
        { code: 'bsm', name: '标识码', important: false },
        { code: 'tbmj', name: null, important: false },
        { code: 'cbrs', name: null, important: false }
      ],
      geometry: SQUARE
    });
    expect(Object.fromEntries(attributes[0] ?? [])).toStrictEqual({ layerCode: 'bgdc_dltb_2022', id: GUID });
    const geometryQuery = Object.fromEntries(geometries[0] ?? []);
    expect(geometryQuery).toMatchObject({ layerCode: 'bgdc_dltb_2022', conditions: `"guid" = '${GUID}'` });
    expect(JSON.parse(geometryQuery.geometry ?? '')).toStrictEqual({
      type: 'Polygon',
      coordinates: [
        [
          [-180, -85],
          [180, -85],
          [180, 85],
          [-180, 85],
          [-180, -85]
        ]
      ]
    });
  });

  it('详情：后端的名称去掉首尾空格；空的、"-"、和字段编码只差大小写的算没配', async () => {
    mockQuery('/api/query/attr/byId', [
      { code: 'dlbm', name: ' 地类编码 ', value: '0101', important: null },
      { code: 'bsm', name: '', value: '1', important: null },
      { code: 'tbmj', name: '  ', value: 2, important: null },
      { code: 'zldwmc', name: ' - ', value: '', important: null },
      { code: 'cbrs', name: 'CBRS', value: '', important: null }
    ]);
    mockQuery('/api/query/scope/geojson', [{ guid: GUID, geom: JSON.stringify(SQUARE) }]);

    const { fields } = await fetchFeatureDetail('bgdc_dltb_2022', GUID);

    expect(fields.map(({ name }) => name)).toStrictEqual(['地类编码', null, null, null, null]);
  });

  it('详情：属性是空数组、几何多于一条时抛错', async () => {
    mockQuery('/api/query/attr/byId', []);
    mockQuery('/api/query/scope/geojson', [{ guid: GUID, geom: JSON.stringify(SQUARE) }]);
    await expect(fetchFeatureDetail('bgdc_dltb_2022', GUID)).rejects.toThrow('没有找到这个要素的完整信息');

    mockQuery('/api/query/attr/byId', byIdFields(RECORD));
    mockQuery('/api/query/scope/geojson', [
      { guid: GUID, geom: JSON.stringify(SQUARE) },
      { guid: GUID, geom: JSON.stringify(SQUARE) }
    ]);
    await expect(fetchFeatureDetail('bgdc_dltb_2022', GUID)).rejects.toThrow('主键对应多条记录');
  });

  it('几何不是合法的 JSON、坐标不是数时 invalid-response；接口返回出错的信封时 business', async () => {
    mockQuery('/api/query/attr/byId', byIdFields(RECORD));
    mockQuery('/api/query/scope/geojson', [{ guid: GUID, geom: '{"type":' }]);
    const broken = await fetchFeatureDetail('bgdc_dltb_2022', GUID).catch((error: unknown) => error);
    expect(broken instanceof ApiError && broken.kind).toBe('invalid-response');

    const textPoint = JSON.stringify({ type: 'Point', coordinates: ['a', 1] });
    mockQuery('/api/query/scope/geojson', [{ guid: GUID, geom: textPoint }]);
    const invalid = await fetchFeatureDetail('bgdc_dltb_2022', GUID).catch((error: unknown) => error);
    expect(invalid instanceof ApiError && invalid.kind).toBe('invalid-response');

    mockQuery('/api/query/attr/byId', { success: false, code: 500, data: null, msg: '系统异常' });
    const failed = await fetchFeatureDetail('szy_kt_2025', GUID).catch((error: unknown) => error);
    expect(failed instanceof ApiError && [failed.kind, failed.message]).toStrictEqual(['business', '系统异常']);
  });

  it('guid 格式不对时不发请求，直接抛错', async () => {
    expect(() => guidCondition("a' OR '1'='1")).toThrow('要素主键格式不对');
    await expect(fetchFeatureDetail('bgdc_dltb_2022', 'ABC')).rejects.toThrow('要素主键格式不对');
  });
});

describe('挂接的记录（详情里按编号汇总）', () => {
  const LAYER = 'test_child_2026';
  const children = [
    { guid: 'a'.repeat(32), parent_guid: GUID, size: 120 },
    { guid: 'b'.repeat(32), parent_guid: GUID, size: 80 }
  ];

  it('按字段等于 guid 查属性：全省、一页取 1000 条，返回没有信封', async () => {
    const received = mockQuery('/api/query/attr/page', page(children));

    const records = await queryRelatedRecords(LAYER, 'parent_guid', GUID);

    expect(records).toStrictEqual(children);
    expect(Object.fromEntries(received[0] ?? [])).toStrictEqual({
      layerCode: LAYER,
      xzqdm: '320000',
      conditions: `"parent_guid" = '${GUID}'`,
      pageNum: '1',
      pageSize: String(RELATED_PAGE_SIZE)
    });
  });

  it('总数比取到的多时抛错，不算半份；正好取全时照常', async () => {
    mockQuery('/api/query/attr/page', { total: 1001, list: children });
    await expect(queryRelatedRecords(LAYER, 'parent_guid', GUID)).rejects.toThrow('共 1001 条，只取到 2 条');

    // 后端一页给得比要的少：总数不到一页的条数，也不算半份
    mockQuery('/api/query/attr/page', { total: 3, list: children });
    await expect(queryRelatedRecords(LAYER, 'parent_guid', GUID)).rejects.toThrow('共 3 条，只取到 2 条');

    mockQuery('/api/query/attr/page', { total: 2, list: children });
    await expect(queryRelatedRecords(LAYER, 'parent_guid', GUID)).resolves.toHaveLength(2);
  });

  it('字段不是小写的属性名、guid 格式不对时不发请求，直接抛错', async () => {
    const received = mockQuery('/api/query/attr/page', page(children));

    expect(guidEquals('parent_guid', GUID)).toBe(`"parent_guid" = '${GUID}'`);
    for (const field of ['Parent_guid', 'parent guid', 'a" OR "1', '']) {
      expect(() => guidEquals(field, GUID)).toThrow(`字段名不对：${field}`);
    }
    await expect(queryRelatedRecords(LAYER, 'Parent_guid', GUID)).rejects.toThrow('字段名不对');
    await expect(queryRelatedRecords(LAYER, 'parent_guid', "a' OR '1'='1")).rejects.toThrow('要素主键格式不对');
    expect(received).toStrictEqual([]);
  });

  it('接口返回出错的信封时抛 business 的 ApiError，不弹全局提示', async () => {
    const onError = vi.fn<(error: ApiError) => void>();
    configureHttp({ onError });
    mockQuery('/api/query/attr/page', { success: false, code: 500, data: null, msg: '系统异常' });

    const failed = await queryRelatedRecords(LAYER, 'parent_guid', GUID).catch((error: unknown) => error);

    expect(failed instanceof ApiError && [failed.kind, failed.message]).toStrictEqual(['business', '系统异常']);
    expect(onError).not.toHaveBeenCalled();
  });
});

const STATS_PATH = '/api/statistics/industry-space';

// 一个区划的统计；没有企业数据
const stats = (xzqdm: string) => ({
  year: 2025,
  xzqdm,
  parcels: { count: 3, area: 12_000 },
  enterprises: null,
  buildings: { count: 5, floorArea: 20_000 },
  industries: [{ name: '纺织业', parcels: 3, area: 12_000, enterprises: 0 }],
  spaces: [{ code: '060101', parcels: 3, area: 12_000, buildings: 5, floorArea: 20_000, footprint: 4_800 }]
});

const envelope = (data: unknown) => ({ code: 200, msg: '操作成功', success: true, data });

describe('产业统计', () => {
  it('按区划代码查，返回带信封；没有企业数据时为 null', async () => {
    const received = mockQuery(STATS_PATH, envelope(stats('320102')));

    await expect(fetchIndustryStats('320102')).resolves.toStrictEqual(stats('320102'));
    expect(Object.fromEntries(received[0] ?? [])).toStrictEqual({ xzqdm: '320102' });
  });

  it('回显的区划和查的不一样时抛错', async () => {
    mockQuery(STATS_PATH, envelope(stats('320000')));

    await expect(fetchIndustryStats('320102')).rejects.toThrow('返回的是 320000 的统计，不是 320102 的');
  });

  it('结构不符时是 invalid-response；出错的信封抛 business 的 ApiError；都不弹全局提示（失败由面板显示）', async () => {
    const onError = vi.fn<(error: ApiError) => void>();
    configureHttp({ onError });
    mockQuery(STATS_PATH, envelope({ ...stats('320102'), parcels: { count: -1, area: 0 } }));
    await expect(fetchIndustryStats('320102')).rejects.toMatchObject({ kind: 'invalid-response' });

    mockQuery(STATS_PATH, { success: false, code: 500, data: null, msg: '系统异常' });
    const failed = await fetchIndustryStats('320102').catch((error: unknown) => error);

    expect(failed instanceof ApiError && [failed.kind, failed.message]).toStrictEqual(['business', '系统异常']);
    expect(onError).not.toHaveBeenCalled();
  });
});

// 按名称包含查的条件
const byName = (words: string) => ({ conditions: `"qymc" LIKE '%${words}%'`, match: words });

describe('要素搜索', () => {
  const FIRM = { name: 'qymc', code: 'uscc' };

  it('按名称包含查：去掉首尾空白，去掉 % _ \\（按字面查），单引号写两次；关键字是整理过的', () => {
    expect(searchCondition(FIRM, ' 无锡 ')).toStrictEqual(byName('无锡'));
    expect(searchCondition(FIRM, "百'合")).toStrictEqual({ conditions: `"qymc" LIKE '%百''合%'`, match: "百'合" });
    expect(searchCondition(FIRM, '100%_无\\锡')).toStrictEqual(byName('100无锡'));
    expect(searchCondition(FIRM, ' 鼓楼 % ')).toStrictEqual(byName('鼓楼'));
  });

  it('整理后没有字时为 null，不查', () => {
    expect(['%_', '   ', '', '\\', ' % _ '].map(keyword => searchCondition(FIRM, keyword))).toStrictEqual([
      null,
      null,
      null,
      null,
      null
    ]);
  });

  it('18 位统一社会信用代码（不分大小写）按代码精确查；字符集不对、位数不对、没登记代码字段时按名称', () => {
    const exact = { conditions: `"uscc" = '12320000MB0000000A'`, match: null };
    expect(searchCondition(FIRM, '12320000mb0000000a')).toStrictEqual(exact);
    expect(searchCondition(FIRM, ' 12320000MB0000000A ')).toStrictEqual(exact);

    const named = [
      ...['I', 'O', 'S', 'V', 'Z'].map(letter => `12320000MB0000000${letter}`),
      '12320000MB0000000',
      '12320000MB0000000AB',
      '12320000MB00000无锡'
    ];
    expect(named.map(keyword => searchCondition(FIRM, keyword))).toStrictEqual(named.map(byName));
    expect(searchCondition({ name: 'qymc' }, '12320000MB0000000A')).toStrictEqual(byName('12320000MB0000000A'));
  });

  it('按条件查属性：全省、分页，返回没有信封', async () => {
    const record = { guid: GUID, qymc: '无锡宏达电子有限公司' };
    const body = { total: 41, list: [record], pageNum: 3, pageSize: 20, pages: 3 };
    const received = mockQuery('/api/query/attr/page', body);
    const conditions = `"qymc" LIKE '%宏达%'`;

    const result = await searchFeatures('csxhjctb_test_2026', conditions, { pageNum: 3, pageSize: 20 });

    expect(result).toStrictEqual({ total: 41, list: [record] });
    expect(Object.fromEntries(received[0] ?? [])).toStrictEqual({
      layerCode: 'csxhjctb_test_2026',
      xzqdm: '320000',
      conditions,
      pageNum: '3',
      pageSize: '20'
    });
  });

  it('接口返回出错的信封时抛 business 的 ApiError，不弹全局提示', async () => {
    const onError = vi.fn<(error: ApiError) => void>();
    configureHttp({ onError });
    mockQuery('/api/query/attr/page', { success: false, code: 500, data: null, msg: '系统异常' });

    const failed = await searchFeatures('csxhjctb_test_2026', `"qymc" LIKE '%宏达%'`, { pageNum: 1, pageSize: 20 }).catch(
      (error: unknown) => error
    );

    expect(failed instanceof ApiError && [failed.kind, failed.message]).toStrictEqual(['business', '系统异常']);
    expect(onError).not.toHaveBeenCalled();
  });
});
