import { AxiosHeaders, CanceledError, getAdapter } from 'axios';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  fetchFeatureDetail,
  fetchIndustryStats,
  fetchResourceTree,
  queryFeatureAttributes,
  queryFeaturesAt,
  queryRelatedRecords,
  searchCondition,
  searchFeatures
} from '@/features/resource-map/api';
import { detailSpecOf } from '@/features/resource-map/detail-fields';
import { http } from '@/shared/http/client';
import { configureHttp } from '@/shared/http/configure';
import { ApiError } from '@/shared/http/errors';
import { required } from '@/shared/testing/required';
import type { DemoBuildings } from './building-data';
import { DEMO_BUILDING_RESOURCE, DEMO_ENTERPRISE_RESOURCE, demoTileUrl } from './demo-resources';
import type { DemoEnterprise } from './enterprise-data';
import { DEMO_ENTERPRISE_CODE } from './enterprise-resource';
import type { DistrictCodeAt } from './industry-stats-mock';
import {
  createDemoAdapter,
  DEMO_BUILDING_NODE,
  DEMO_ENTERPRISE_NODE,
  pageOf,
  parseConditions,
  withDemoResources
} from './mock-backend';
import { TEST_BUILDINGS } from './test-buildings';
import { TEST_ENTERPRISES } from './test-enterprises';

const LAYER = 'csxhjctb_qyjy_2026';
const BUILDING_LAYER = 'csxhjctb_jdz_2026';
const unread = (what: string) => () => Promise.reject(new Error(`不该读${what}的数据`));
const server = setupServer();

const layer = (code: string, name: string) => ({ code, name, geoType: 'Point', yearList: [2026] });
const area = (code: string, name: string) => ({ code, name, geoType: 'Polygon', yearList: [2026] });

// 实测的结构：顶层分组、分类、图层；同一个编码按年份逐条返回
function treeWith(...layers: readonly object[]) {
  return {
    code: 200,
    msg: '操作成功',
    data: [
      { code: null, name: '基础库', children: [{ code: 'land', name: '城市细化监测', children: layers }] },
      { code: null, name: '公共库', children: [] }
    ]
  };
}

// 测试数据里这块地上的楼的属性
const propertiesOn = (parcel: string) =>
  TEST_BUILDINGS.buildings.filter(building => building.parcel === parcel).map(({ properties }) => properties);

// 经接口函数按 cya_guid 查这块地上的楼；Mock 认不出的条件回失败信封，结果是失败的信息
const recordsOn = (parcel: string) =>
  queryRelatedRecords(BUILDING_LAYER, 'cya_guid', parcel).catch((error: unknown) =>
    error instanceof ApiError ? error.message : error
  );

// 经接口函数取产业统计；失败时结果是错误，断言时看得到原因
const statsOrError = (xzqdm: string) => fetchIndustryStats(xzqdm).catch((error: unknown) => error);

const layersOf = (body: unknown) =>
  z
    .object({ data: z.array(z.object({ children: z.array(z.object({ children: z.array(z.unknown()) })) })) })
    .parse(body).data[0]?.children[0]?.children;

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  configureHttp({});
  vi.restoreAllMocks();
});

afterAll(() => {
  server.close();
});

describe('withDemoResources', () => {
  it('企业点插在产业点后面、单体建筑插在企业点后面；产业点有几条时插在最后一条后面', () => {
    const cya = area('csxhjctb_cya', '产业面');
    const cyp = layer('csxhjctb_cyp', '产业点');
    const cypOld = { ...cyp, yearList: [2025] };
    const other = area('csxhjctb_xxa', '学校面');

    const body = withDemoResources(treeWith(cya, cyp, cypOld, other));

    expect(layersOf(body)).toStrictEqual([cya, cyp, cypOld, DEMO_ENTERPRISE_NODE, DEMO_BUILDING_NODE, other]);
    expect(DEMO_ENTERPRISE_NODE).toStrictEqual({
      code: 'csxhjctb_qyjy',
      name: '企业点',
      geoType: 'Point',
      yearList: [2026]
    });
    expect(DEMO_BUILDING_NODE).toStrictEqual({
      code: 'csxhjctb_jdz',
      name: '单体建筑',
      geoType: 'Polygon',
      yearList: [2026]
    });
  });

  it('没有产业点时插在产业面后面', () => {
    const cya = area('csxhjctb_cya', '产业面');
    const other = area('csxhjctb_xxa', '学校面');

    expect(layersOf(withDemoResources(treeWith(cya, other)))).toStrictEqual([
      cya,
      DEMO_ENTERPRISE_NODE,
      DEMO_BUILDING_NODE,
      other
    ]);
  });

  it('都没有时、不是成功的返回体时原样返回', () => {
    const tree = treeWith(area('csxhjctb_xxa', '学校面'));
    const failed = { code: 500, msg: '系统异常' };

    expect(withDemoResources(tree)).toBe(tree);
    expect(withDemoResources(failed)).toBe(failed);
    expect(withDemoResources({ code: 200, data: [] })).toStrictEqual({ code: 200, data: [] });
  });

  it('树里已经有企业点时不插企业点、在控制台警告，单体建筑照样插在它后面', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const cyp = layer('csxhjctb_cyp', '产业点');
    const qyjy = layer('csxhjctb_qyjy', '企业点');
    const other = area('csxhjctb_xxa', '学校面');

    expect(layersOf(withDemoResources(treeWith(cyp, qyjy, other)))).toStrictEqual([
      cyp,
      qyjy,
      DEMO_BUILDING_NODE,
      other
    ]);
    expect(warn).toHaveBeenCalledExactlyOnceWith('[demo] 资源树里已经有 csxhjctb_qyjy，不再插入演示的企业点');
  });

  it('两个都有时原样返回，各警告一次', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tree = treeWith(layer('csxhjctb_cyp', '产业点'), layer('csxhjctb_qyjy', '企业点'), area('csxhjctb_jdz', '楼'));

    expect(withDemoResources(tree)).toBe(tree);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

const parseEnterprise = (conditions: string) => parseConditions(conditions, DEMO_ENTERPRISE_RESOURCE);
const parseBuilding = (conditions: string) => parseConditions(conditions, DEMO_BUILDING_RESOURCE);

describe('parseConditions', () => {
  it('企业点认得前端会发的三种条件和 AND；单引号写两次', () => {
    expect(parseEnterprise(`"guid" = '${'a'.repeat(32)}'`)).toStrictEqual([{ field: 'guid', equals: 'a'.repeat(32) }]);
    expect(parseEnterprise(`"qymc" like '%华科%' AND "uscc" = '91320214MA1111111A'`)).toStrictEqual([
      { field: 'qymc', contains: '华科' },
      { field: 'uscc', equals: '91320214MA1111111A' }
    ]);
    expect(parseEnterprise(`"qymc" LIKE '%奥''利 AND 新%'`)).toStrictEqual([{ field: 'qymc', contains: "奥'利 AND 新" }]);
    expect(parseEnterprise('')).toStrictEqual([]);
  });

  it.each([
    `"qymc" = '华科'`,
    `"guid" LIKE '%a%'`,
    `"qymc" LIKE '华科%'`,
    `"qymc" LIKE '%华_科%'`,
    `"hylb" = '汽车制造业'`,
    `"GUID" = 'a'`,
    `"guid" = 'a' OR "guid" = 'b'`,
    `"guid" LIKE '%'`,
    `"cya_guid" = '${'c'.repeat(32)}'`
  ])('企业点认不出的条件：%s', conditions => {
    expect(parseEnterprise(conditions)).toBeNull();
  });

  it('单体建筑认 guid 和所在产业面的 cya_guid', () => {
    expect(parseBuilding(`"guid" = '${'b'.repeat(32)}'`)).toStrictEqual([{ field: 'guid', equals: 'b'.repeat(32) }]);
    expect(parseBuilding(`"cya_guid" = '${'a'.repeat(32)}'`)).toStrictEqual([
      { field: 'cya_guid', equals: 'a'.repeat(32) }
    ]);
    expect(parseBuilding('')).toStrictEqual([]);
  });

  it.each([
    `"uscc" = '91320214MA1111111A'`,
    `"qymc" LIKE '%华科%'`,
    `"dscs" = '3'`,
    `"guid" LIKE '%b%'`,
    `"cya_guid" LIKE '%a%'`
  ])(
    '单体建筑认不出的条件：%s',
    conditions => {
      expect(parseBuilding(conditions)).toBeNull();
    }
  );
});

describe('pageOf', () => {
  it('同 PageHelper 的分页结构', () => {
    const items = Array.from({ length: 25 }, (_, index) => index);

    expect(pageOf(items, 2, 10)).toStrictEqual({
      total: 25,
      list: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
      pageNum: 2,
      pageSize: 10,
      size: 10,
      startRow: 11,
      endRow: 20,
      pages: 3,
      prePage: 1,
      nextPage: 3,
      isFirstPage: false,
      isLastPage: false,
      hasPreviousPage: true,
      hasNextPage: true,
      navigatePages: 8,
      navigatepageNums: [1, 2, 3],
      navigateFirstPage: 1,
      navigateLastPage: 3
    });
    expect(pageOf([], 1, 10)).toMatchObject({ total: 0, list: [], size: 0, startRow: 0, endRow: 0, pages: 0 });
  });
});

describe('createDemoAdapter（经 shared/http 和资源图层的接口函数）', () => {
  let enterprises: () => Promise<readonly DemoEnterprise[]>;
  let buildings: () => Promise<DemoBuildings>;
  let districtCodeAt: DistrictCodeAt;

  beforeEach(() => {
    enterprises = () => Promise.resolve(TEST_ENTERPRISES);
    buildings = () => Promise.resolve(TEST_BUILDINGS);
    // 测试数据里东经 119 度以东的是新吴区，以西的是宿豫区
    districtCodeAt = vi.fn<DistrictCodeAt>(([lng]) => Promise.resolve(lng > 119 ? '320214' : '321311'));
    const adapter = createDemoAdapter({
      enterprises: () => enterprises(),
      buildings: () => buildings(),
      districtCodeAt: lngLat => districtCodeAt(lngLat),
      fallback: getAdapter(['xhr', 'fetch'])
    });
    configureHttp({ mock: { adapter, mapUrl: demoTileUrl } });
  });

  const guid = TEST_ENTERPRISES[0]?.guid ?? '';

  it('资源树先取真实的，再插入企业点、单体建筑', async () => {
    const cyp = layer('csxhjctb_cyp', '产业点');
    server.use(mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(treeWith(cyp))));

    const tree = await fetchResourceTree();

    expect(layersOf({ data: tree })).toStrictEqual([cyp, DEMO_ENTERPRISE_NODE, DEMO_BUILDING_NODE]);
  });

  it('按 guid 查单体建筑的详情：属性和面几何各一条', async () => {
    const [, second] = TEST_BUILDINGS.buildings;
    const building = required(second, '第二栋楼');

    const detail = await fetchFeatureDetail(BUILDING_LAYER, building.guid);

    expect(detail).toStrictEqual({ properties: building.properties, geometry: building.geometry });
    expect(detail.properties).toMatchObject({ dscs: 8, cya_guid: building.parcel });
  });

  it('按所在产业面的 cya_guid 查挂接的楼（产业面详情的汇总）：只回这块地上的楼，条数对得上', async () => {
    const parcels = [...TEST_BUILDINGS.parcels.map(parcel => parcel.guid), 'f'.repeat(32)];

    const found = await Promise.all(parcels.map(recordsOn));

    expect(found).toStrictEqual(parcels.map(propertiesOn));
    expect(parcels.map(parcel => propertiesOn(parcel).length)).toStrictEqual([2, 1, 0]);
  });

  it('各资源的数据只在查它时才读：查企业点不读单体建筑的，查单体建筑不读企业点的', async () => {
    const building = required(TEST_BUILDINGS.buildings[0], '第一栋楼');
    buildings = unread('单体建筑');

    await fetchFeatureDetail(LAYER, guid);
    buildings = () => Promise.resolve(TEST_BUILDINGS);
    enterprises = unread('企业点');
    const detail = await fetchFeatureDetail(BUILDING_LAYER, building.guid);

    expect(detail.properties).toStrictEqual(building.properties);
  });

  it('单体建筑：按企业点的字段查、范围查询回失败信封', async () => {
    const byName = http.get('/api/query/attr/page', {
      schema: z.unknown(),
      envelope: false,
      silent: true,
      query: { layerCode: BUILDING_LAYER, conditions: `"qymc" LIKE '%华科%'` }
    });
    const scope = queryFeaturesAt(BUILDING_LAYER, { type: 'Point', coordinates: [120.36, 31.51] }, {
      pageNum: 1,
      pageSize: 10
    });
    const reasons = (await Promise.allSettled([byName, scope])).map(
      (result): unknown => (result.status === 'rejected' ? result.reason : null)
    );
    const failed = reasons.map(reason => (reason instanceof ApiError ? [reason.kind, reason.message] : []));

    expect(failed).toStrictEqual([
      ['business', `Mock 不认识的查询条件："qymc" LIKE '%华科%'`],
      ['business', 'Mock 没有实现单体建筑的范围查询']
    ]);
  });

  it('按 guid 查详情：属性和点几何各一条', async () => {
    const detail = await fetchFeatureDetail(LAYER, guid);

    expect(detail).toStrictEqual({
      properties: TEST_ENTERPRISES[0]?.properties,
      geometry: { type: 'Point', coordinates: [120.35, 31.5] }
    });
  });

  it('按名称模糊查、分页；单引号写两次的名称也查得到', async () => {
    const pageSchema = z.object({ total: z.number(), list: z.array(z.object({ qymc: z.string() })) });
    const search = (conditions: string, pageNum: number, pageSize: number) =>
      http.get('/api/query/attr/page', {
        schema: pageSchema,
        envelope: false,
        query: { layerCode: LAYER, xzqdm: '320000', conditions, pageNum, pageSize }
      });

    const first = await search(`"qymc" LIKE '%华科%'`, 1, 1);
    const second = await search(`"qymc" LIKE '%华科%'`, 2, 1);
    const quoted = await search(`"qymc" LIKE '%奥''利%'`, 1, 10);

    expect(first).toStrictEqual({ total: 2, list: [{ qymc: '无锡华科机械有限公司' }] });
    expect(second).toStrictEqual({ total: 2, list: [{ qymc: '无锡华科电子有限公司' }] });
    expect(quoted.list.map(({ qymc }) => qymc)).toStrictEqual(["无锡奥'利新材料有限公司"]);
  });

  it('要素搜索按登记拼的条件 Mock 都认得：名称包含、单引号、去掉通配符、18 位信用代码（小写也行）', async () => {
    const spec = required(detailSpecOf(DEMO_ENTERPRISE_CODE)?.search, '企业点的搜索字段');
    // Mock 认不出的条件回失败信封：结果里写失败的信息，断言时看得到是哪一条
    const namesOf = (keyword: string) => {
      const { conditions } = required(searchCondition(spec, keyword), `${keyword} 的搜索条件`);
      return searchFeatures(LAYER, conditions, { pageNum: 1, pageSize: 20 }).then(
        page => page.list.map(({ qymc }) => qymc),
        (error: unknown) => (error instanceof ApiError ? error.message : error)
      );
    };

    const found = await Promise.all(['华科', "奥'利", '华_科%', '91320214ma1111111a'].map(namesOf));

    expect(found).toStrictEqual([
      ['无锡华科机械有限公司', '无锡华科电子有限公司'],
      ["无锡奥'利新材料有限公司"],
      ['无锡华科机械有限公司', '无锡华科电子有限公司'],
      ['无锡华科机械有限公司']
    ]);
  });

  it('认不出的条件、范围查询回失败信封：按业务错误处理', async () => {
    const wrongCondition = http.get('/api/query/attr/page', {
      schema: z.unknown(),
      envelope: false,
      silent: true,
      query: { layerCode: LAYER, conditions: `"hylb" = '汽车制造业'` }
    });
    const scope = queryFeaturesAt(LAYER, { type: 'Point', coordinates: [120, 31] }, { pageNum: 1, pageSize: 10 });
    const reasons = (await Promise.allSettled([wrongCondition, scope])).map(
      (result): unknown => (result.status === 'rejected' ? result.reason : null)
    );
    const failed = reasons.map(reason => (reason instanceof ApiError ? [reason.kind, reason.message] : []));

    expect(failed).toStrictEqual([
      ['business', `Mock 不认识的查询条件："hylb" = '汽车制造业'`],
      ['business', 'Mock 没有实现企业点的范围查询']
    ]);
  });

  it('产业统计经接口函数按区划汇总、回显区划代码：区县、市（按区县代码的前四位）、全省、没有产业用地的市', async () => {
    const [district, city, province, empty] = await Promise.all(
      ['320214', '320200', '320000', '320100'].map(statsOrError)
    );

    const wuxi = {
      year: 2026,
      parcels: { count: 1, area: 20_000 },
      enterprises: 3,
      buildings: { count: 2, floorArea: 22_000 },
      industries: [{ name: '通用设备制造业', parcels: 1, area: 20_000, enterprises: 3 }],
      spaces: [{ code: '060101', parcels: 1, area: 20_000, buildings: 2, floorArea: 22_000, footprint: 4000 }]
    };

    expect(district).toStrictEqual({ ...wuxi, xzqdm: '320214' });
    expect(city).toStrictEqual({ ...wuxi, xzqdm: '320200' });
    expect(province).toMatchObject({
      xzqdm: '320000',
      parcels: { count: 2, area: 40_000 },
      enterprises: 4,
      buildings: { count: 3, floorArea: 24_000 }
    });
    expect(empty).toStrictEqual({
      year: 2026,
      xzqdm: '320100',
      parcels: { count: 0, area: 0 },
      enterprises: 0,
      buildings: { count: 0, floorArea: 0 },
      industries: [],
      spaces: []
    });
  });

  it('企业所在的区县第一次统计时判断一次，之后共用', async () => {
    const found = [await statsOrError('320214'), await statsOrError('321311')];

    expect(found.map(stats => (stats instanceof Error ? stats.message : 'ok'))).toStrictEqual(['ok', 'ok']);
    expect(districtCodeAt).toHaveBeenCalledTimes(TEST_ENTERPRISES.length);
  });

  it('区划目录里没有的代码回失败信封，不读数据', async () => {
    enterprises = unread('企业点');
    buildings = unread('单体建筑');

    const failed = await Promise.all(
      ['329999', '32021', ''].map(xzqdm =>
        fetchIndustryStats(xzqdm).catch((error: unknown) =>
          error instanceof ApiError ? [error.kind, error.message] : error
        )
      )
    );

    expect(failed).toStrictEqual([
      ['business', 'Mock 不认识的区划代码：329999'],
      ['business', 'Mock 不认识的区划代码：32021'],
      ['business', 'Mock 不认识的区划代码：']
    ]);
  });

  it('别的资源、别的接口交给默认的适配器，照常请求后端', async () => {
    const seen: string[] = [];
    server.use(
      mock.get('/backend/api/query/attr/page', ({ request }) => {
        seen.push(new URL(request.url).searchParams.get('layerCode') ?? '');
        return HttpResponse.json({ total: 0, list: [] });
      })
    );

    await queryFeatureAttributes('csxhjctb_cyp_2026', guid);

    expect(seen).toStrictEqual(['csxhjctb_cyp_2026']);
  });

  it('数据还没读到时取消：经 shared/http 按取消结束', async () => {
    let markCalled: (() => void) | undefined;
    const called = new Promise<void>(resolve => {
      markCalled = resolve;
    });
    let release: (() => void) | undefined;
    enterprises = () => {
      markCalled?.();
      return new Promise(resolve => {
        release = () => resolve(TEST_ENTERPRISES);
      });
    };
    const controller = new AbortController();

    const pending = queryFeatureAttributes(LAYER, guid, controller.signal).catch((error: unknown) => error);
    await called;
    controller.abort();
    release?.();

    expect(await pending).toMatchObject({ kind: 'canceled' } satisfies Partial<ApiError>);
  });
});

describe('createDemoAdapter 的取消', () => {
  it('数据读到时请求已经取消：以 CanceledError 结束，不再回答', async () => {
    const controller = new AbortController();
    const adapter = createDemoAdapter({
      enterprises: () => {
        controller.abort();
        return Promise.resolve(TEST_ENTERPRISES);
      },
      buildings: unread('单体建筑'),
      districtCodeAt: unread('区县'),
      fallback: () => Promise.reject(new Error('不该交给默认的适配器'))
    });
    const config = {
      url: '/api/query/attr/page',
      method: 'get',
      params: { layerCode: LAYER },
      signal: controller.signal,
      headers: new AxiosHeaders()
    };

    await expect(adapter(config)).rejects.toBeInstanceOf(CanceledError);
  });

  it('产业统计算完时请求已经取消：同样以 CanceledError 结束', async () => {
    const controller = new AbortController();
    const adapter = createDemoAdapter({
      enterprises: () => {
        controller.abort();
        return Promise.resolve(TEST_ENTERPRISES);
      },
      buildings: () => Promise.resolve(TEST_BUILDINGS),
      districtCodeAt: () => Promise.resolve('320214'),
      fallback: () => Promise.reject(new Error('不该交给默认的适配器'))
    });
    const config = {
      url: '/api/statistics/industry-space',
      method: 'get',
      params: { xzqdm: '320214' },
      signal: controller.signal,
      headers: new AxiosHeaders()
    };

    await expect(adapter(config)).rejects.toBeInstanceOf(CanceledError);
  });
});
