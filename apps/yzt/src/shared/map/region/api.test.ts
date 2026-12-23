import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  buildRegionCatalog,
  buildRegionGeometryData,
  fetchRegionTree,
  fetchRegionTreeGeometry,
  REGION_TREE_ENDPOINT,
  REGION_TREE_GEOMETRY_ENDPOINT,
  type RegionGeometryNode,
  type RegionTreeNode
} from './api';

const SQUARE_A: number[][][] = [
  [
    [120, 31],
    [121, 31],
    [121, 32],
    [120, 32],
    [120, 31]
  ]
];
const SQUARE_B: number[][][] = [
  [
    [120.5, 31.2],
    [120.9, 31.2],
    [120.9, 31.6],
    [120.5, 31.6],
    [120.5, 31.2]
  ]
];
const ISLAND: number[][][] = [
  [
    [121.4, 34.4],
    [121.6, 34.4],
    [121.6, 34.6],
    [121.4, 34.6],
    [121.4, 34.4]
  ]
];

const SAMPLE_TREE: RegionTreeNode[] = [
  {
    code: '320000',
    name: '江苏省',
    children: [
      {
        code: '320500',
        name: '苏州市',
        children: [
          { code: '320508', name: '姑苏区', children: [] },
          { code: '320513', name: '苏州工业园区', children: [] }
        ]
      },
      {
        code: '329999',
        name: '江苏省岛屿',
        children: []
      }
    ]
  }
];

const SAMPLE_GEOMETRY: RegionGeometryNode[] = [
  {
    code: '320000',
    name: '江苏省',
    geometry: { type: 'MultiPolygon', coordinates: [SQUARE_A, ISLAND] },
    children: [
      {
        code: '320500',
        name: '苏州市',
        geometry: { type: 'MultiPolygon', coordinates: [SQUARE_A] },
        children: [
          {
            code: '320508',
            name: '姑苏区',
            geometry: { type: 'Polygon', coordinates: SQUARE_A },
            children: []
          },
          {
            code: '320513',
            name: '苏州工业园区',
            // 兼容旧版接口字符串化的 GeoJSON 几何
            geometry: JSON.stringify({ type: 'MultiPolygon', coordinates: [SQUARE_B] }),
            children: []
          }
        ]
      },
      {
        code: '329999',
        name: '江苏省岛屿',
        geometry: { type: 'MultiPolygon', coordinates: [ISLAND] },
        children: []
      }
    ]
  }
];

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('buildRegionCatalog', () => {
  it('全量保留接口返回的所有节点，含江苏省岛屿和功能区；无下级节点在级联选项中省略 children', () => {
    const catalog = buildRegionCatalog(SAMPLE_TREE);

    expect(catalog.province).toStrictEqual({ code: '320000', name: '江苏省' });
    expect(catalog.cities.map(city => city.code)).toStrictEqual(['320500', '329999']);
    expect(catalog.districtsOf('320500').map(item => item.code)).toStrictEqual(['320508', '320513']);
    expect(catalog.districtsOf('329999')).toStrictEqual([]);
    expect(catalog.find('320000')).toBeUndefined();
    expect(catalog.find('329999')).toStrictEqual({
      code: '329999',
      name: '江苏省岛屿',
      level: 'city',
      cityCode: '329999'
    });

    const sip = catalog.find('320513');
    expect(sip).toStrictEqual({ code: '320513', name: '苏州工业园区', level: 'district', cityCode: '320500' });
    expect(sip ? catalog.pathOf(sip) : '').toBe('苏州市 / 苏州工业园区');
    expect(catalog.search('工业园区').map(item => item.code)).toStrictEqual(['320513']);
    expect(catalog.search('岛屿').map(item => item.code)).toStrictEqual(['329999']);

    const withProvince = catalog.cascaderOptions({ includeProvince: true });
    expect(withProvince).toStrictEqual([
      {
        value: '320000',
        label: '江苏省',
        children: [
          {
            value: '320500',
            label: '苏州市',
            children: [
              { value: '320508', label: '姑苏区' },
              { value: '320513', label: '苏州工业园区' }
            ]
          },
          { value: '329999', label: '江苏省岛屿' }
        ]
      }
    ]);
    expect('children' in (withProvince[0]?.children?.[1] ?? {})).toBe(false);
    expect(catalog.cascaderOptions({ includeProvince: false })).toStrictEqual(withProvince[0]?.children);
  });
});

describe('buildRegionGeometryData', () => {
  it('构建三级边界集合、按代码查找边界和落区判断（含功能区与无下级的江苏省岛屿）', () => {
    const data = buildRegionGeometryData(SAMPLE_GEOMETRY);

    expect(data.collections.province.features.map(f => f.properties.code)).toStrictEqual(['320000']);
    expect(data.collections.city.features.map(f => f.properties.code)).toStrictEqual(['320500', '329999']);
    expect(data.collections.county.features.map(f => f.properties.code)).toStrictEqual(['320508', '320513']);

    expect(data.boundaryOf('320513')?.geometry.type).toBe('MultiPolygon');
    expect(data.boundaryOf('320513')?.bounds).toStrictEqual([120.5, 31.2, 120.9, 31.6]);
    expect(data.boundaryOf('329999')?.bounds).toStrictEqual([121.4, 34.4, 121.6, 34.6]);

    // 落在区县内返回区县代码，落在无下级的岛屿上返回 329999，省外返回 null
    expect(data.districtCodeAt([120.2, 31.5])).toBe('320508');
    expect(data.districtCodeAt([121.5, 34.5])).toBe('329999');
    expect(data.districtCodeAt([116.4, 39.9])).toBeNull();
  });
});

describe('fetchRegionTree / fetchRegionTreeGeometry', () => {
  it('直接解析无信封数组并校验响应结构', async () => {
    server.use(
      mock.get(`/backend${REGION_TREE_ENDPOINT}`, () => HttpResponse.json(SAMPLE_TREE)),
      mock.get(`/backend${REGION_TREE_GEOMETRY_ENDPOINT}`, () => HttpResponse.json(SAMPLE_GEOMETRY))
    );

    const catalog = await fetchRegionTree();
    const geometry = await fetchRegionTreeGeometry();

    expect(catalog.cities.map(item => item.name)).toStrictEqual(['苏州市', '江苏省岛屿']);
    expect(geometry.collections.city.features).toHaveLength(2);
    expect(geometry.boundaryOf('320513')?.code).toBe('320513');
  });

  it('接口结构不符合时抛出 invalid-response 错误', async () => {
    server.use(mock.get(`/backend${REGION_TREE_ENDPOINT}`, () => HttpResponse.json({ broken: true })));

    await expect(fetchRegionTree()).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});
