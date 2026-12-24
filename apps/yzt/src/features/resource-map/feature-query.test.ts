import { bbox } from '@turf/bbox';
import type { Geometry, LineString, Point, Polygon, Position } from 'geojson';
import type {
  LngLat,
  PickOptions,
  PickResult,
  RenderedFeature,
  RenderedQueryOptions,
  ScreenBox,
  ScreenPoint,
  ViewKind
} from '@mx/map-core';
import { isValidPolygonal, QUERY_VERTEX_LIMIT, screenBoxPolygon, vertexCount } from '@mx/map-tools';
import { describe, expect, it } from 'vitest';
import type { RegionScope } from '@/shared/map/region/region-scope';
import type { ResourceTreeCategory, ResourceTreeLayer } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import type { FeatureField } from './api';
import type { DetailSpec } from './detail-fields';
import {
  BOX_ESTIMATE_LIMIT,
  type BoxTask,
  canShowAllFields,
  clipBoxToSwipe,
  drawnTargets,
  featureAlert,
  featureBounds,
  featureLabel,
  type FeatureRow,
  featureRows,
  hasImportantFields,
  identifyGeometry,
  identifyStep,
  type IdentifyTask,
  isEmptyValue,
  pickResources,
  planBox,
  pointsInBox,
  planIdentify,
  type PickCandidate,
  type PickResource,
  queryCapabilityOf,
  renderedCandidates,
  screenDistance,
  serverCandidates,
  weightedEstimate
} from './feature-query';
import { NO_FILTER } from './feature-filter';
import { LANDUSE_FIELD_LABELS } from './landuse';
import { CLASS_FIELD } from './filter-fields';
import type { ResourceDisplay, ResourceLayersState } from './resource-layers';
import { type PointMarkOf, registeredStyleCodes, type ResourceStyle, resourceStyle } from './style-registry';
import { EXTRUDED_STYLE } from './test-extrusion';

function layer(code: string, geoType: ResourceTreeLayer['geoType'], ...yearList: [number, ...number[]]) {
  return { code, name: `${code} 的名称`, geoType, yearList };
}

const tree: ResourceTreeCategory[] = [
  {
    code: null,
    name: '测试',
    children: [
      layer('bgdc_dltb', 'Polygon', 2022),
      layer('bgdc_dltb_czc', 'Polygon', 2022),
      // 9 级起显示
      layer('csxhjctb_lrdl', 'Line', 2025),
      layer('bgdc_cjdcq', 'Polygon', 2023, 2024),
      layer('csxhjctb_hydl', 'Line', 2023, 2024, 2025),
      layer('csxhjctb_gyssp', 'Point', 2025),
      // 后端识别：乡村道路能，城市道路、村级调查区界线不能（ADR 0048 第 1 节）
      layer('csxhjctb_lvll', 'Line', 2025),
      layer('csxhjctb_lctl', 'Line', 2025),
      layer('bgdc_cjdcqjx', 'Line', 2022),
      layer('szy_kt', 'Polygon', 2025)
    ]
  }
];
const CATALOG = buildCatalog(tree);

const display = (year: number, checked = true): ResourceDisplay => ({
  added: true,
  checked,
  opacity: 1,
  years: [{ year, checked: true }],
  labeled: false,
  filter: NO_FILTER
});

// 从上到下：水域线、村级调查区、地类图斑、坑塘（没勾选）、公用设施点
const STATE: ResourceLayersState = {
  catalog: CATALOG,
  displays: new Map([
    ['csxhjctb_hydl', display(2024)],
    ['bgdc_cjdcq', display(2023)],
    ['bgdc_dltb', display(2022)],
    ['szy_kt', display(2025, false)],
    ['csxhjctb_gyssp', display(2025)]
  ]),
  order: ['csxhjctb_hydl', 'bgdc_cjdcq', 'bgdc_dltb', 'szy_kt', 'csxhjctb_gyssp']
};

function targetOf(code: string, year: number): PickResource {
  const resource = CATALOG.resources.get(code);
  if (!resource) {
    throw new Error(`测试目录里没有 ${code}`);
  }
  return { resource, year, sourceId: `resources-${code}@${year}`, layerCode: `${code}_${year}`, filter: NO_FILTER };
}

const DLTB = targetOf('bgdc_dltb', 2022);
const HYDL = targetOf('csxhjctb_hydl', 2024);

const guid = (digit: string) => digit.repeat(32);

const pickedCodes = (state: ResourceLayersState, zoom: number) =>
  pickResources(state, new Map(), zoom).map(target => target.resource.code);

// 登记了三维拉伸、又能后端识别的资源：三维里能后端识别的一律查后端，用的是楼后面的地面点，会查到别的楼；
// 拉伸的面只用渲染要素，只取最前面一个
const identifiedExtrusions = (codes: readonly string[], styleOf: (code: string) => ResourceStyle) =>
  codes.filter(code => styleOf(code).extrusion !== undefined && queryCapabilityOf(code).identify);

describe('queryCapabilityOf', () => {
  it('后端范围识别逐个数据集登记', () => {
    for (const code of ['bgdc_dltb', 'bgdc_dltb_czc', 'bgdc_czcdyd', 'csxhjctb_hydl', 'csxhjctb_lvll']) {
      expect(queryCapabilityOf(code)).toStrictEqual({ identify: true });
    }
    // 没有登记的不做后端范围识别，前缀相同、名字更长的也不算
    for (const code of ['bgdc_cjdcqjx', 'bgdc_dltbx', 'csxhjctb_lctl', 'spec_jza_wx', 'szy_kt', 'xbgdc_dltb']) {
      expect(queryCapabilityOf(code)).toStrictEqual({ identify: false });
    }
  });

  it('登记了三维拉伸的资源都不做后端范围识别（登记表里的全部资源）；自检：能后端识别的地类图斑登记了拉伸时查得出', () => {
    expect(identifiedExtrusions(registeredStyleCodes(), resourceStyle)).toStrictEqual([]);
    expect(identifiedExtrusions(['bgdc_dltb', 'szy_kt'], () => EXTRUDED_STYLE)).toStrictEqual(['bgdc_dltb']);
  });
});

describe('要素过滤（ADR 0173）', () => {
  it('识别目标带着资源当时的过滤条件', () => {
    const filter = { [CLASS_FIELD]: ['0101'] };
    const displays = new Map([...STATE.displays].map(([code, item]) => [code, code === 'bgdc_dltb' ? { ...item, filter } : item]));
    const targets = pickResources({ ...STATE, displays }, new Map(), 9);
    expect(targets.find(target => target.resource.code === 'bgdc_dltb')?.filter).toBe(filter);
    expect(targets.find(target => target.resource.code === 'csxhjctb_hydl')?.filter).toBe(NO_FILTER);
  });

  it('后端的结果只留符合条件的：记录的字段和瓦片一样（地类先按编码、再按名称查历史地类）；没有过滤时都留', () => {
    const filtered = { ...DLTB, filter: { [CLASS_FIELD]: ['0101', 'legacy:后备耕地'] } };
    const records = [
      { guid: guid('a'), bsm: '1', dlbm: '0101', dlmc: '水田' },
      { guid: guid('b'), bsm: '2', dlbm: '0102', dlmc: '水浇地' },
      { guid: guid('c'), bsm: '3', dlbm: '9999', dlmc: '后备耕地' }
    ];

    expect(serverCandidates(filtered, records).map(candidate => candidate.guid)).toStrictEqual([guid('a'), guid('c')]);
    expect(serverCandidates(DLTB, records)).toHaveLength(3);
  });

  it('过滤着照样查后端：14 级以下地类图斑的瓦片不带 guid（ADR 0050），只靠渲染要素点不到、框不到', () => {
    const filtered = { ...DLTB, filter: { [CLASS_FIELD]: ['0101'] } };
    const guidless = [rendered(DLTB.sourceId, { bsm: '1', dlbm: '0101', dlmc: '水田' }, 0)];
    const box = { from: { x: 0, y: 0 }, to: { x: 200, y: 100 } };
    const origin = { x: 0, y: 0 };

    expect(kindsOf(planIdentify([filtered], origin, 13.99, fakeView(guidless).view))).toStrictEqual([['bgdc_dltb', 'server']]);
    expect(kindsOf(planBox([filtered], box, 12, fakeView(guidless).view))).toStrictEqual([['bgdc_dltb', 'server']]);
    expect(kindsOf(planIdentify([filtered], origin, 16, fakeView([], { kind: '3d' }).view))).toStrictEqual([
      ['bgdc_dltb', 'server']
    ]);
  });
});

describe('pickResources', () => {
  it('从上到下取勾选的、当前级别显示的、没被校验拦下的；图层编码带所选的年份', () => {
    const invalid = new Map([['csxhjctb_gyssp', '图层不合法']]);

    expect(pickResources(STATE, invalid, 9)).toStrictEqual([HYDL, targetOf('bgdc_cjdcq', 2023), DLTB]);
    expect(pickResources(STATE, new Map(), 8).map(target => target.layerCode)).toStrictEqual([
      'csxhjctb_hydl_2024',
      'bgdc_cjdcq_2023',
      'bgdc_dltb_2022',
      'csxhjctb_gyssp_2025'
    ]);
  });

  it('当前级别低于资源的最小显示级别时不取；级别跟着目录走，配置里没写的都取（ADR 0137）', () => {
    const displays = new Map([...STATE.displays, ['csxhjctb_lrdl', display(2025)]]);
    const state = { ...STATE, displays, order: ['csxhjctb_lrdl', ...STATE.order] };

    expect(pickedCodes(state, 9)).toContain('csxhjctb_lrdl');
    expect(pickedCodes(state, 8.9)).not.toContain('csxhjctb_lrdl');

    const stricter = { ...state, catalog: buildCatalog(tree, { csxhjctb_lrdl: 12 }) };
    expect(pickedCodes(stricter, 11.9)).not.toContain('csxhjctb_lrdl');
    expect(pickedCodes({ ...state, catalog: buildCatalog(tree, {}) }, 5)).toContain('csxhjctb_lrdl');
  });

  it('目录还没加载、顺序里的资源不在目录或没有显示状态时跳过', () => {
    expect(pickResources({ ...STATE, catalog: null }, new Map(), 12)).toStrictEqual([]);
    const order = ['bgdc_xzq', 'bgdc_dltb_czc', ...STATE.order];
    expect(pickResources({ ...STATE, order }, new Map(), 8).map(target => target.resource.code)).toStrictEqual([
      'csxhjctb_hydl',
      'bgdc_cjdcq',
      'bgdc_dltb',
      'csxhjctb_gyssp'
    ]);
  });
});

describe('drawnTargets', () => {
  it('画在地图上的各个年份，新的在前：图层编码带年份，数据源，当前的过滤；不看级别；卷帘时只留给出的一侧', () => {
    const filter = { [CLASS_FIELD]: ['0101'] };
    const displays = new Map([...STATE.displays, ['bgdc_dltb', { ...display(2022), filter }]]);
    const state = { ...STATE, displays };

    expect(drawnTargets(state, new Map(), 'bgdc_dltb')).toStrictEqual([{ ...DLTB, filter }]);
    expect(drawnTargets(state, new Map(), 'bgdc_dltb')[0]?.filter).toBe(filter);
    expect(drawnTargets(STATE, new Map(), 'bgdc_cjdcq').map(target => target.layerCode)).toStrictEqual(['bgdc_cjdcq_2023']);
    // 9 级起显示的资源照样给出
    const lrdl = { ...STATE, displays: new Map([...STATE.displays, ['csxhjctb_lrdl', display(2025)]]) };
    expect(drawnTargets(lrdl, new Map(), 'csxhjctb_lrdl')).toStrictEqual([targetOf('csxhjctb_lrdl', 2025)]);
    // 两年：各自一个目标，隐藏的一年不算
    const years = [
      { year: 2025, checked: true },
      { year: 2024, checked: false },
      { year: 2023, checked: true }
    ];
    const hydl = { ...STATE, displays: new Map([...STATE.displays, ['csxhjctb_hydl', { ...display(2025), years }]]) };
    expect(drawnTargets(hydl, new Map(), 'csxhjctb_hydl')).toStrictEqual([
      targetOf('csxhjctb_hydl', 2025),
      targetOf('csxhjctb_hydl', 2023)
    ]);
    expect(drawnTargets(hydl, new Map(), 'csxhjctb_hydl', year => year === 2023)).toStrictEqual([
      targetOf('csxhjctb_hydl', 2023)
    ]);
  });

  it('没加入、没勾选、不在目录、被校验拦下、目录没加载时没有', () => {
    const removed = { ...display(2022), added: false };
    const displays = new Map([...STATE.displays, ['bgdc_dltb', removed], ['bgdc_xzq', display(2022)]]);
    const state = { ...STATE, displays };

    expect(
      [
        drawnTargets(state, new Map(), 'bgdc_dltb'),
        drawnTargets(STATE, new Map(), 'szy_kt'),
        drawnTargets(state, new Map(), 'bgdc_xzq'),
        drawnTargets(STATE, new Map(), 'csxhjctb_lvll'),
        drawnTargets(STATE, new Map([['bgdc_dltb', '图层不合法']]), 'bgdc_dltb'),
        drawnTargets({ ...STATE, catalog: null }, new Map(), 'bgdc_dltb')
      ]
    ).toStrictEqual([[], [], [], [], [], []]);
  });
});

// 渲染要素：几何用一个点表示到点击位置的距离
function rendered(sourceId: string, properties: Record<string, unknown>, distance?: number): RenderedFeature {
  const geometry: Point | undefined =
    distance === undefined ? undefined : { type: 'Point', coordinates: [distance, 0] };
  return { sourceId, layerId: sourceId, properties, geometry };
}

const distanceOf = ({ geometry }: { readonly geometry?: Geometry | undefined }) =>
  geometry?.type === 'Point' ? (geometry.coordinates[0] ?? Infinity) : Infinity;

const summaryOf = (candidates: readonly PickCandidate[]) =>
  candidates.map(({ guid: id, origin, distance, properties }) => [id[0], origin, distance, properties.name]);

describe('renderedCandidates', () => {
  it('只取这个数据源有 guid 的要素，按 guid 去重留下最近的，按距离排序、同样近的保持从上到下', () => {
    const features = [
      rendered(HYDL.sourceId, { guid: guid('b'), name: 'b' }, 2),
      rendered(HYDL.sourceId, { guid: guid('a'), name: 'a 远处的一段' }, 6),
      rendered(HYDL.sourceId, { guid: guid('c'), name: 'c' }, 2),
      rendered(HYDL.sourceId, { guid: guid('a'), name: 'a 近处的一段' }, 1),
      rendered(HYDL.sourceId, { guid: guid('d'), name: 'd 没有几何' }),
      rendered(HYDL.sourceId, { guid: guid('A'), name: '大写的不是 guid' }, 0),
      rendered(HYDL.sourceId, { name: '没有 guid' }, 0),
      rendered(DLTB.sourceId, { guid: guid('e'), name: '别的数据源' }, 0)
    ];

    const candidates = renderedCandidates(HYDL, features, distanceOf);

    expect(summaryOf(candidates)).toStrictEqual([
      ['a', 'rendered', 1, 'a 近处的一段'],
      ['b', 'rendered', 2, 'b'],
      ['c', 'rendered', 2, 'c'],
      ['d', 'rendered', Infinity, 'd 没有几何']
    ]);
    expect(candidates[0]?.key).toBe(JSON.stringify([HYDL.sourceId, guid('a')]));
    expect(candidates[0]?.target).toBe(HYDL);
  });

  it('同一个 guid 一样近时留下先出现的（画在上面的）', () => {
    const features = [
      rendered(HYDL.sourceId, { guid: guid('a'), name: '上面的图层' }, 3),
      rendered(HYDL.sourceId, { guid: guid('a'), name: '下面的图层' }, 3)
    ];

    expect(summaryOf(renderedCandidates(HYDL, features, distanceOf))).toStrictEqual([
      ['a', 'rendered', 3, '上面的图层']
    ]);
  });
});

describe('serverCandidates', () => {
  it('按返回的顺序，没有 guid 的不算、重复的只留第一条，距离记为 0', () => {
    const records = [
      { guid: guid('b'), name: 'b' },
      { guid: null, name: '没有 guid' },
      { guid: guid('a'), name: 'a' },
      { guid: guid('b'), name: 'b 重复' }
    ];

    const candidates = serverCandidates(DLTB, records);

    expect(summaryOf(candidates)).toStrictEqual([
      ['b', 'server', 0, 'b'],
      ['a', 'server', 0, 'a']
    ]);
    expect(candidates[1]?.key).toBe(JSON.stringify([DLTB.sourceId, guid('a')]));
  });
});

describe('identifyStep', () => {
  const both = { identify: true, detail: true };
  const detailOnly = { identify: false, detail: true };
  const found = renderedCandidates(DLTB, [rendered(DLTB.sourceId, { guid: guid('a') }, 0)], distanceOf);

  it('二维 14 级起只用渲染要素：有就用，没有就跳过，不查后端', () => {
    expect(identifyStep(both, '2d', 14, found)).toStrictEqual({ kind: 'rendered', candidates: found });
    expect(identifyStep(both, '2d', 14, [])).toStrictEqual({ kind: 'none' });
  });

  it('二维 14 级以下能后端识别的查后端，有渲染要素也查', () => {
    expect(identifyStep(both, '2d', 13.99, found)).toStrictEqual({ kind: 'server' });
    expect(identifyStep(both, '2d', 13.99, [])).toStrictEqual({ kind: 'server' });
  });

  it('三维里不论级别、有没有渲染要素，能后端识别的都查后端', () => {
    expect(identifyStep(both, '3d', 16, found)).toStrictEqual({ kind: 'server' });
    expect(identifyStep(both, '3d', 16, [])).toStrictEqual({ kind: 'server' });
  });

  it('不能后端识别时有渲染要素就用，没有就没有结果', () => {
    expect(identifyStep(detailOnly, '2d', 10, found)).toStrictEqual({ kind: 'rendered', candidates: found });
    expect(identifyStep(detailOnly, '2d', 10, [])).toStrictEqual({ kind: 'none' });
    expect(identifyStep(detailOnly, '3d', 16, [])).toStrictEqual({ kind: 'none' });
  });
});

// 屏幕坐标的百分之一作经纬度，记下拾取过的点
function picker(miss: (point: ScreenPoint) => boolean = () => false) {
  const picked: ScreenPoint[] = [];
  const pick = (point: ScreenPoint): PickResult => {
    picked.push(point);
    return miss(point) ? { kind: 'miss' } : { kind: 'hit', surface: 'map', lngLat: [point.x / 100, point.y / 100] };
  };
  return { pick, picked };
}

describe('identifyGeometry', () => {
  it('面用点击位置的点', () => {
    const { pick, picked } = picker();

    expect(identifyGeometry('fill', { x: 300, y: 200 }, pick)).toStrictEqual({ type: 'Point', coordinates: [3, 2] });
    expect(picked).toStrictEqual([{ x: 300, y: 200 }]);
  });

  it('线、点用容差框四角拾取到的闭合多边形：线 8 像素，点 10 像素', () => {
    expect(identifyGeometry('line', { x: 300, y: 200 }, picker().pick)).toStrictEqual({
      type: 'Polygon',
      coordinates: [
        [
          [2.92, 1.92],
          [3.08, 1.92],
          [3.08, 2.08],
          [2.92, 2.08],
          [2.92, 1.92]
        ]
      ]
    });
    expect(identifyGeometry('circle', { x: 300, y: 200 }, picker().pick)).toStrictEqual({
      type: 'Polygon',
      coordinates: [
        [
          [2.9, 1.9],
          [3.1, 1.9],
          [3.1, 2.1],
          [2.9, 2.1],
          [2.9, 1.9]
        ]
      ]
    });
  });

  it('拾取不到点击位置或任何一角时为 null', () => {
    expect(identifyGeometry('fill', { x: 300, y: 200 }, picker(() => true).pick)).toBeNull();
    const missCorner = picker(({ x, y }) => x === 308 && y === 208);
    expect(identifyGeometry('line', { x: 300, y: 200 }, missCorner.pick)).toBeNull();
  });
});

// 经纬度原样当作屏幕坐标；纬度为 99 的位置投影不到
const project = ([x, y]: LngLat): ScreenPoint | null => (y === 99 ? null : { x, y });

const line = (...coordinates: [number, number][]): LineString => ({ type: 'LineString', coordinates });

describe('screenDistance', () => {
  const ORIGIN = { x: 0, y: 0 };

  it('没有几何时为无穷大，面为 0', () => {
    expect(screenDistance(undefined, ORIGIN, project)).toBe(Infinity);
    const far = { type: 'Polygon', coordinates: [[[50, 50], [60, 50], [60, 60], [50, 50]]] } satisfies Geometry;
    expect(screenDistance(far, ORIGIN, project)).toBe(0);
    expect(screenDistance({ type: 'MultiPolygon', coordinates: [far.coordinates] }, ORIGIN, project)).toBe(0);
  });

  it('点取到点的距离，多点取最近的；投影不到的点为无穷大', () => {
    expect(screenDistance({ type: 'Point', coordinates: [3, 4] }, ORIGIN, project)).toBe(5);
    const points = { type: 'MultiPoint', coordinates: [[30, 40], [0, 99], [-6, 8]] } satisfies Geometry;
    expect(screenDistance(points, ORIGIN, project)).toBe(10);
    expect(screenDistance({ type: 'Point', coordinates: [0, 99] }, ORIGIN, project)).toBe(Infinity);
  });

  it('线取到各线段的最短距离：垂足落在线段外时取到端点的距离，长度为 0 的线段取到端点的距离', () => {
    expect(screenDistance(line([-10, 3], [10, 3]), ORIGIN, project)).toBe(3);
    expect(screenDistance(line([20, 20], [5, 0], [10, 0]), ORIGIN, project)).toBe(5);
    expect(screenDistance(line([10, 0], [5, 0]), ORIGIN, project)).toBe(5);
    expect(screenDistance(line([6, 8], [6, 8]), ORIGIN, project)).toBe(10);
  });

  it('线上投影不到的点所在的线段不算；多线、几何集合取最近的部分', () => {
    expect(screenDistance(line([-10, 1], [0, 99], [10, 1], [10, 5], [-10, 5]), ORIGIN, project)).toBe(5);
    expect(screenDistance(line([-10, 1], [0, 99]), ORIGIN, project)).toBe(Infinity);
    const lines = {
      type: 'MultiLineString',
      coordinates: [
        [[-10, 7], [10, 7]],
        [[-10, -2], [10, -2]]
      ]
    } satisfies Geometry;
    expect(screenDistance(lines, ORIGIN, project)).toBe(2);
    const collection = {
      type: 'GeometryCollection',
      geometries: [{ type: 'Point', coordinates: [0, 4] }, line([-10, 3], [10, 3])]
    } satisfies Geometry;
    expect(screenDistance(collection, ORIGIN, project)).toBe(3);
  });
});

// 渲染要素的查询记下范围和选项，按数据源返回给定的要素；拾取同 picker，项目同 project
function fakeView(
  features: readonly RenderedFeature[],
  { miss = false, kind = '2d' }: { readonly miss?: boolean; readonly kind?: ViewKind } = {}
) {
  const queries: [ScreenPoint | ScreenBox, RenderedQueryOptions][] = [];
  const view = {
    kind,
    pick: picker(() => miss).pick,
    project,
    queryRendered: (area: ScreenPoint | ScreenBox, options: RenderedQueryOptions) => {
      queries.push([area, options]);
      return features.filter(({ sourceId }) => options.sources.includes(sourceId));
    }
  };
  return { view, queries };
}

// 三维里一栋楼占着屏幕上 x 在 40～60、y 在 0～50 的地方
const onModel = ({ x, y }: ScreenPoint) => x >= 40 && x <= 60 && y >= 0 && y <= 50;

// 打到楼时命中点的经纬度是楼脚下的地面 [0.5, 0.6]，投影回屏幕在 (50, 60)；只打地面时穿过楼。地面上的点和投影都按 1 度 100 像素
function sceneView(features: readonly RenderedFeature[]) {
  const queries: [ScreenPoint | ScreenBox, RenderedQueryOptions][] = [];
  const picks: (PickOptions | undefined)[] = [];
  const view = {
    kind: '3d' as const,
    pick: (point: ScreenPoint, options?: PickOptions): PickResult => {
      picks.push(options);
      return onModel(point) && !options?.ground
        ? { kind: 'hit', surface: 'model', lngLat: [0.5, 0.6], height: 30 }
        : { kind: 'hit', surface: 'map', lngLat: [point.x / 100, point.y / 100] };
    },
    project: ([lng, lat]: LngLat): ScreenPoint => ({ x: lng * 100, y: lat * 100 }),
    queryRendered: (area: ScreenPoint | ScreenBox, options: RenderedQueryOptions) => {
      queries.push([area, options]);
      return features.filter(({ sourceId }) => options.sources.includes(sourceId));
    }
  };
  return { view, queries, picks };
}

// 只打地面的拾取得到的框：同 sceneView 的地面
const groundBox = (box: ScreenBox) =>
  screenBoxPolygon(box, ({ x, y }): PickResult => ({ kind: 'hit', surface: 'map', lngLat: [x / 100, y / 100] }));

const SZY = targetOf('szy_kt', 2025);
const LVLL = targetOf('csxhjctb_lvll', 2025);
const LCTL = targetOf('csxhjctb_lctl', 2025);
const CJDCQJX = targetOf('bgdc_cjdcqjx', 2022);

const kindsOf = (tasks: readonly BoxTask[]) => tasks.map(task => [task.target.resource.code, task.kind]);

// 半径 4 像素、没有描边的圆点
const CIRCLE_MARK = () => ({ shape: 'circle' as const, iconSize: 1, strokeWidth: 0 });

// XL 的圆点在 16 级半径 14.4、描边 1；叠加项 starred 的小标半径 5、白边 1，锚点在点的右上角 [15.4, -15.4]
const STARRED_XL_MARK: PointMarkOf = (_, overlay) =>
  overlay === 'starred'
    ? { shape: 'star', iconSize: 1.25, strokeWidth: 1, offset: [15.4, -15.4] }
    : { shape: 'circle', iconSize: 3.6, strokeWidth: 1 };

// M 档的圆点在 16 级半径 6、描边 1；叠加项 starred 的小标同上，锚点在 [7, -7]
const STARRED_M_MARK: PointMarkOf = (_, overlay) =>
  overlay === 'starred'
    ? { shape: 'star', iconSize: 1.25, strokeWidth: 1, offset: [7, -7] }
    : { shape: 'circle', iconSize: 1.5, strokeWidth: 1 };

// 公用设施点：离点击位置 30 像素的点
const POINTS = targetOf('csxhjctb_gyssp', 2025);
const FAR: Point = { type: 'Point', coordinates: [30, 0] };

// 点资源某个图层上的渲染要素
const onPointLayer = (layerId: string, id: string, geometry: Point): RenderedFeature => ({
  sourceId: POINTS.sourceId,
  layerId,
  properties: { guid: guid(id) },
  geometry
});

// 渲染要素任务的候选：guid 的第一个字符和距离
const candidateSummary = (task: IdentifyTask | undefined) =>
  task?.kind === 'rendered' ? task.candidates.map(({ guid: id, distance }) => [id[0], distance]) : [];

describe('planIdentify', () => {
  const ORIGIN = { x: 0, y: 0 };
  const features = [
    rendered(LCTL.sourceId, { guid: guid('a') }, 5),
    rendered(LCTL.sourceId, { guid: guid('b') }, 2),
    rendered(HYDL.sourceId, { guid: guid('d') }, 1),
    rendered(CJDCQJX.sourceId, { guid: guid('e') }, 3),
    rendered(DLTB.sourceId, { guid: guid('c') }, 0)
  ];
  const parcelOnly = [rendered(DLTB.sourceId, { guid: guid('c') }, 0)];

  it('渲染要素按几何类型取：面取点击位置、不换算几何，线、点取容差框并换算几何', () => {
    const { view, queries } = fakeView([]);

    planIdentify([LCTL, DLTB, SZY], ORIGIN, 15, view);

    expect(queries).toStrictEqual([
      [{ from: { x: -8, y: -8 }, to: { x: 8, y: 8 } }, { sources: [LCTL.sourceId], withGeometry: true }],
      [ORIGIN, { sources: [DLTB.sourceId], withGeometry: false }],
      [ORIGIN, { sources: [SZY.sourceId], withGeometry: false }]
    ]);
  });

  it('点在叠加项的徽标、描边上也选中这个图斑（徽标伸出了小图斑也算），和填充按 guid 去重', () => {
    const badge = 'resources-bgdc_dltb@2022-overlay-vacant-badge';
    const badgeOnly = [{ ...rendered(DLTB.sourceId, { guid: guid('c') }, 0), layerId: badge }];
    const [task] = planIdentify([DLTB], ORIGIN, 15, fakeView(badgeOnly).view) ?? [];
    expect(candidateSummary(task).map(([id]) => id)).toStrictEqual(['c']);

    const both = [
      ...badgeOnly,
      { ...rendered(DLTB.sourceId, { guid: guid('c') }, 0), layerId: 'resources-bgdc_dltb@2022-overlay-vacant' },
      rendered(DLTB.sourceId, { guid: guid('c') }, 0)
    ];
    const [deduped] = planIdentify([DLTB], ORIGIN, 15, fakeView(both).view) ?? [];
    expect(candidateSummary(deduped).map(([id]) => id)).toStrictEqual(['c']);
  });

  it('点在点的小标上也选中这个点：和主图层同一个 guid 只出一个候选；画出的东西离得超出容差时小标也不算', () => {
    // 小标图层和点在同一个数据源上，要素带着点的几何
    const badge = 'resources-csxhjctb_gyssp@2025-overlay-starred-badge';
    const near: Point = { type: 'Point', coordinates: [6, 0] };
    const view = fakeView([
      onPointLayer(badge, 'a', near),
      onPointLayer(POINTS.sourceId, 'a', near),
      onPointLayer(badge, 'b', FAR)
    ]).view;

    const [task] = planIdentify([POINTS], ORIGIN, 15, view, null, () => CIRCLE_MARK) ?? [];

    expect(candidateSummary(task)).toStrictEqual([['a', 2]]);
  });

  it('小标图层上的要素按到小标的距离算：点改大以后小标离点远了，点在小标上照样选中这个点', () => {
    const badge = 'resources-csxhjctb_gyssp@2025-overlay-starred-badge';
    const at: Point = { type: 'Point', coordinates: [0, 0] };
    const view = fakeView([onPointLayer(badge, 'a', at), onPointLayer(POINTS.sourceId, 'a', at)]).view;
    const pick = (x: number, y: number) =>
      candidateSummary(planIdentify([POINTS], { x, y }, 16, view, null, () => STARRED_XL_MARK)?.[0]);

    // 小标的中心、上角、右上角：到点本身是 6.4、10.5、11.5，按点算时后两处超出容差
    expect(pick(15.4, -15.4)).toStrictEqual([['a', 0]]);
    expect(pick(15.4, -20.8)).toStrictEqual([['a', 0]]);
    expect(pick(20.5, -17)).toStrictEqual([['a', 0]]);
    // 小标外面 4 像素：按到小标的距离
    expect(pick(15.4, -25.4)).toStrictEqual([['a', expect.closeTo(4, 6)]]);
    // 主图层上的要素照旧按点本身算
    expect(pick(0, 0)).toStrictEqual([['a', 0]]);
  });

  it('点在标注的文字上（ADR 0160）：标注图层在点击位置查到的要素距离算 0，离点超出容差也是候选；资源图层上同样远的点照样滤掉', () => {
    const view = fakeView([
      onPointLayer('resource-labels-csxhjctb_gyssp', 'a', FAR),
      onPointLayer(POINTS.sourceId, 'b', FAR),
      onPointLayer('selection-labels-csxhjctb_gyssp', 'c', FAR)
    ]).view;

    const [task] = planIdentify([POINTS], ORIGIN, 15, view, null, () => CIRCLE_MARK, undefined, () => true) ?? [];

    expect(candidateSummary(task)).toStrictEqual([
      ['a', 0],
      ['c', 0]
    ]);
  });

  it('文字画在所有资源上面：先在点击位置查开着标注的资源，命中时是最上面那条文字的要素，面板里排在上面的资源不再先命中（ADR 0160）', () => {
    const { view, queries } = fakeView([
      rendered(DLTB.sourceId, { guid: guid('d') }, 0),
      onPointLayer('resource-labels-csxhjctb_gyssp', 'a', FAR)
    ]);

    const tasks = planIdentify(
      [DLTB, POINTS],
      ORIGIN,
      15,
      view,
      null,
      () => CIRCLE_MARK,
      undefined,
      target => target === POINTS
    );

    expect(kindsOf(tasks ?? [])).toStrictEqual([['csxhjctb_gyssp', 'rendered']]);
    expect(candidateSummary(tasks?.[0])).toStrictEqual([['a', 0]]);
    // 标注只在点击位置查，只查开着标注的资源
    expect(queries[0]).toStrictEqual([ORIGIN, { sources: [POINTS.sourceId], withGeometry: false }]);
  });

  it('点击位置不在文字上时，容差框里碰到的文字不算：直接点中的点只有它一个候选', () => {
    // 点击位置只查得到资源的点；容差框里还碰到另一个点的名称
    const near: Point = { type: 'Point', coordinates: [0, 0] };
    const onPoint = [
      onPointLayer(POINTS.sourceId, 'e', near),
      onPointLayer('resource-labels-csxhjctb_gyssp', 'f', FAR)
    ];
    const view = {
      ...fakeView([]).view,
      queryRendered: (area: ScreenPoint | ScreenBox, options: RenderedQueryOptions) =>
        onPoint.filter(({ sourceId, layerId }) => {
          const atPoint = 'from' in area || layerId === POINTS.sourceId;
          return options.sources.includes(sourceId) && atPoint;
        })
    };

    const [task] = planIdentify([POINTS], ORIGIN, 15, view, null, () => CIRCLE_MARK, undefined, () => true) ?? [];

    expect(candidateSummary(task)).toStrictEqual([['e', 0]]);
  });

  it('二维 14 级起有渲染要素的用渲染要素，能后端识别的也不查；遇到第一个就停下，下面的资源不再查询；候选按屏幕距离排序', () => {
    const { view, queries } = fakeView(features);
    const tasks = planIdentify([HYDL, LCTL, DLTB, SZY], ORIGIN, 15, view);

    expect(kindsOf(tasks)).toStrictEqual([['csxhjctb_hydl', 'rendered']]);
    expect(queries.map(([, { sources }]) => sources)).toStrictEqual([[HYDL.sourceId]]);
    const [first] = planIdentify([LCTL, DLTB], ORIGIN, 15, view);
    const order = first?.kind === 'rendered' ? first.candidates.map(({ guid: id }) => id) : [];
    expect(order).toStrictEqual([guid('b'), guid('a')]);
  });

  it('二维 14 级起上面的资源没有渲染要素时跳过、只留下面的；全部没有时没有任务', () => {
    const lower = planIdentify([HYDL, LVLL, DLTB], ORIGIN, 14, fakeView(parcelOnly).view);

    expect(kindsOf(lower)).toStrictEqual([['bgdc_dltb', 'rendered']]);
    expect(planIdentify([HYDL, LVLL, DLTB], ORIGIN, 16, fakeView([]).view)).toStrictEqual([]);
  });

  it('14 级以下登记的数据集查后端：线用容差框、面用点击位置；没有登记的有渲染要素就用，用到时停下', () => {
    const tasks = planIdentify([HYDL, LVLL, DLTB, CJDCQJX, LCTL], ORIGIN, 13.99, fakeView(features).view);

    expect(kindsOf(tasks)).toStrictEqual([
      ['csxhjctb_hydl', 'server'],
      ['csxhjctb_lvll', 'server'],
      ['bgdc_dltb', 'server'],
      ['bgdc_cjdcqjx', 'rendered']
    ]);
    expect(tasks[0]).toMatchObject({ geometry: { type: 'Polygon' } });
    expect(tasks[2]).toStrictEqual({ kind: 'server', target: DLTB, geometry: { type: 'Point', coordinates: [0, 0] } });
  });

  it('三维里查不到渲染要素时：能后端识别的资源仍查后端，其他的没有结果', () => {
    const tasks = planIdentify([LCTL, HYDL, DLTB, SZY], ORIGIN, 16, fakeView([], { kind: '3d' }).view);

    expect(kindsOf(tasks)).toStrictEqual([
      ['csxhjctb_hydl', 'server'],
      ['bgdc_dltb', 'server']
    ]);
  });

  it('拾取不到范围时退回渲染要素，没有就不在结果里', () => {
    const missed = planIdentify([DLTB], ORIGIN, 12, fakeView(parcelOnly, { miss: true }).view);

    expect(kindsOf(missed)).toStrictEqual([['bgdc_dltb', 'rendered']]);
    expect(planIdentify([DLTB], ORIGIN, 12, fakeView([], { miss: true }).view)).toStrictEqual([]);
  });

  it('三维里点到模型上查模型脚下（ADR 0157 的规则甲）：渲染要素、容差框都围着脚下投影回屏幕的点，四角只打地面', () => {
    const { view, queries, picks } = sceneView([]);

    const tasks = planIdentify([LCTL, HYDL, DLTB], { x: 50, y: 20 }, 16, view);

    const foot = { x: 50, y: 60 };
    const square = { from: { x: 42, y: 52 }, to: { x: 58, y: 68 } };
    expect(queries).toStrictEqual([
      [square, { sources: [LCTL.sourceId], withGeometry: true }],
      [{ from: { x: 42, y: 52 }, to: { x: 58, y: 68 } }, { sources: [HYDL.sourceId], withGeometry: true }],
      [foot, { sources: [DLTB.sourceId], withGeometry: false }]
    ]);
    expect(tasks).toStrictEqual([
      { kind: 'server', target: HYDL, geometry: groundBox(square) },
      { kind: 'server', target: DLTB, geometry: { type: 'Point', coordinates: [0.5, 0.6] } }
    ]);
    // 只有点击本身先打模型，其余的拾取都只打地面
    expect(picks[0]).toBeUndefined();
    expect(picks.slice(1).every(options => options?.ground === true)).toBe(true);
  });

  it('画在模型上面的资源按鼠标下的地面识别（ADR 0161），画在下面的照旧查模型脚下：同一次点选分别取锚点', () => {
    const { view, queries } = sceneView([]);
    const over = (target: PickResource) => target === LCTL || target === HYDL;

    const tasks = planIdentify([LCTL, HYDL, DLTB], { x: 50, y: 20 }, 16, view, null, () => null, over);

    // 鼠标下的容差框、模型脚下的点
    const square = { from: { x: 42, y: 12 }, to: { x: 58, y: 28 } };
    expect(queries).toStrictEqual([
      [square, { sources: [LCTL.sourceId], withGeometry: true }],
      [square, { sources: [HYDL.sourceId], withGeometry: true }],
      [{ x: 50, y: 60 }, { sources: [DLTB.sourceId], withGeometry: false }]
    ]);
    expect(tasks).toStrictEqual([
      { kind: 'server', target: HYDL, geometry: groundBox(square) },
      { kind: 'server', target: DLTB, geometry: { type: 'Point', coordinates: [0.5, 0.6] } }
    ]);
  });

  it('鼠标下的地面在区划外时点在遮罩上（遮罩一直盖在模型上面，ADR 0161）：整次不识别，模型脚下在区划里也一样', () => {
    const { view, queries } = sceneView([]);
    const over = (target: PickResource) => target === HYDL;
    // 区划里有模型脚下 (0.5, 0.6)，没有鼠标下的地面 (0.5, 0.2)
    const scope = rect(0.4, 0.5, 0.7, 0.7);

    expect(planIdentify([HYDL, DLTB], { x: 50, y: 20 }, 12, view, scope, () => null, over)).toBeNull();
    expect(planIdentify([DLTB], { x: 50, y: 20 }, 12, view, scope, () => null, over)).toBeNull();
    expect(planIdentify([], { x: 50, y: 20 }, 12, view, scope, () => null, over)).toBeNull();
    expect(queries).toStrictEqual([]);
  });

  it('鼠标下的地面在区划里、模型脚下在区划外时（区划外的楼伸进来）：只跳过画在模型下面的资源', () => {
    const { view } = sceneView([]);
    const over = (target: PickResource) => target === HYDL;
    // 区划里有鼠标下的地面 (0.5, 0.2)，没有模型脚下 (0.5, 0.6)
    const scope = rect(0.4, 0.1, 0.7, 0.3);

    expect(kindsOf(planIdentify([DLTB, HYDL], { x: 50, y: 20 }, 12, view, scope, () => null, over) ?? [])).toStrictEqual([
      ['csxhjctb_hydl', 'server']
    ]);
    expect(planIdentify([DLTB], { x: 50, y: 20 }, 12, view, scope, () => null, over)).toStrictEqual([]);
  });

  it('点到模型、鼠标下的地面在区划外时，遮罩上的标注文字也不识别（标注在遮罩下面，ADR 0160、0161）', () => {
    // 文字所属的要素在区划里，只靠"先看鼠标下的地面、再查文字"的先后挡住
    const { view, queries } = sceneView([
      onPointLayer('resource-labels-csxhjctb_gyssp', 'a', { type: 'Point', coordinates: [0.5, 0.6] })
    ]);
    const scope = rect(0.4, 0.5, 0.7, 0.7);

    expect(
      planIdentify([POINTS], { x: 50, y: 20 }, 16, view, scope, () => CIRCLE_MARK, () => false, () => true)
    ).toBeNull();
    expect(queries).toStrictEqual([]);
  });

  it('点到模型时标注文字在点击位置查，不在模型脚下查（文字画在模型上面，ADR 0160、0161）', () => {
    const { view, queries } = sceneView([
      onPointLayer('resource-labels-csxhjctb_gyssp', 'a', { type: 'Point', coordinates: [0.5, 0.2] })
    ]);

    const tasks = planIdentify([POINTS], { x: 50, y: 20 }, 16, view, null, () => CIRCLE_MARK, () => false, () => true);

    expect(queries[0]?.[0]).toStrictEqual({ x: 50, y: 20 });
    expect(kindsOf(tasks ?? [])).toStrictEqual([['csxhjctb_gyssp', 'rendered']]);
    expect(candidateSummary(tasks?.[0])).toStrictEqual([['a', 0]]);
  });

  it('三维里点在地面上照常围着点击位置；容差框的角落在模型上时取模型后面的地面', () => {
    const { view, queries } = sceneView([]);

    const tasks = planIdentify([HYDL], { x: 50, y: 55 }, 16, view);

    const square = { from: { x: 42, y: 47 }, to: { x: 58, y: 63 } };
    expect(queries.map(([area]) => area)).toStrictEqual([square]);
    expect(tasks).toStrictEqual([{ kind: 'server', target: HYDL, geometry: groundBox(square) }]);
  });

  it('三维里拉伸的面只取最前面一个：渲染要素按深度从近到远，后面被挡住的不出候选；没认可的资源照旧全列', () => {
    // 坑塘当作拉伸的面：点击位置上前面一栋 a、后面一栋 b，还有 a 被瓦片切开的另一段
    const { view } = fakeView([
      rendered(SZY.sourceId, { guid: guid('a') }),
      rendered(SZY.sourceId, { guid: guid('b') }),
      rendered(SZY.sourceId, { guid: guid('a') })
    ]);
    const front = (target: PickResource) => target === SZY;
    const plan = (frontOnly: (target: PickResource) => boolean) => {
      const [task] = planIdentify([SZY], ORIGIN, 16, view, null, () => null, () => false, () => false, frontOnly) ?? [];
      return candidateSummary(task).map(([id]) => id);
    };

    expect(plan(front)).toStrictEqual(['a']);
    expect(plan(() => false)).toStrictEqual(['a', 'b']);
  });

  it('点到模型、拉伸的面画在模型下面时，在模型脚下取足迹包含命中点的那栋，不取去脚下的视线上挡在前面的；没有时这个资源没有结果', () => {
    // 坑塘当作拉伸的面：命中点 [0.5, 0.6] 在楼 a 的足迹里，渲染要素按深度排，挡在脚下前面的楼 b 排第一
    const blocking = shaped(SZY, 'b', rect(0.4, 0.62, 0.6, 0.7));
    const standing = shaped(SZY, 'a', rect(0.45, 0.55, 0.55, 0.61));
    const plan = (buildings: readonly RenderedFeature[], overModels: boolean) => {
      const { view, queries } = sceneView(buildings);
      const [task] =
        planIdentify([SZY], { x: 50, y: 20 }, 16, view, null, () => null, () => overModels, () => false, () => true) ??
        [];
      return {
        ids: candidateSummary(task).map(([id]) => id),
        queries: queries.map(([area, { withGeometry }]) => [area, withGeometry])
      };
    };

    expect(plan([blocking, standing], false)).toStrictEqual({ ids: ['a'], queries: [[{ x: 50, y: 60 }, true]] });
    expect(plan([blocking], false).ids).toStrictEqual([]);
    // 画在模型上面时围着点击位置，照旧取最前面一个
    expect(plan([blocking, standing], true)).toStrictEqual({ ids: ['b'], queries: [[{ x: 50, y: 20 }, false]] });
  });
});

// n 个不同的 guid 的渲染要素
const many = (target: PickResource, n: number) =>
  Array.from({ length: n }, (_, index) => rendered(target.sourceId, { guid: index.toString(16).padStart(32, '0') }, 0));

describe('planBox', () => {
  const BOX = { from: { x: 0, y: 0 }, to: { x: 200, y: 100 } };

  it('二维 14 级起用框里的渲染要素：按 guid 去重、保持查询的顺序，不换算几何；有结果的资源下面不再查询', () => {
    const features = [
      rendered(DLTB.sourceId, { guid: guid('f') }, 0),
      rendered(DLTB.sourceId, { guid: guid('c') }, 0),
      rendered(DLTB.sourceId, { guid: guid('f') }, 0),
      rendered(SZY.sourceId, { guid: guid('d') }, 0)
    ];
    const { view, queries } = fakeView(features);

    const tasks = planBox([LCTL, DLTB, SZY], BOX, 15, view);

    expect(kindsOf(tasks)).toStrictEqual([['bgdc_dltb', 'rendered']]);
    const [task] = tasks;
    const order = task?.kind === 'rendered' ? task.candidates.map(({ guid: id }) => id) : [];
    expect(order).toStrictEqual([guid('f'), guid('c')]);
    expect(queries).toStrictEqual([
      [BOX, { sources: [LCTL.sourceId], withGeometry: false }],
      [BOX, { sources: [DLTB.sourceId], withGeometry: false }]
    ]);
  });

  it('只用渲染要素时不算标注图层（ADR 0160）：框外的要素的文字伸进框里，不是候选、不算数', () => {
    const features = [
      rendered(SZY.sourceId, { guid: guid('a') }, 0),
      { ...rendered(SZY.sourceId, { guid: guid('b') }, 0), layerId: 'resource-labels-szy_kt' }
    ];

    const [task] = planBox([SZY], BOX, 15, fakeView(features).view);

    expect(task?.kind === 'rendered' ? task.candidates.map(({ guid: id }) => id) : []).toStrictEqual([guid('a')]);
  });

  it('只用渲染要素时不算叠加项的图层：框外的图斑的徽标、描边伸进框里，不是候选、不算数', () => {
    const features = [
      rendered(SZY.sourceId, { guid: guid('a') }, 0),
      { ...rendered(SZY.sourceId, { guid: guid('b') }, 0), layerId: 'resources-szy_kt@2025-overlay-vacant-badge' },
      { ...rendered(SZY.sourceId, { guid: guid('c') }, 0), layerId: 'resources-szy_kt@2025-overlay-vacant-casing' }
    ];

    const [task] = planBox([SZY], BOX, 15, fakeView(features).view);

    expect(task?.kind === 'rendered' ? task.candidates.map(({ guid: id }) => id) : []).toStrictEqual([guid('a')]);
  });

  it('点（ADR 0159）：换算几何，只留位置在框里的点；symbol 图层查到的是图标图片碰到框的点', () => {
    const gyssp = targetOf('csxhjctb_gyssp', 2025);
    const at = (id: string, coordinates: Point['coordinates']): RenderedFeature => ({
      sourceId: gyssp.sourceId,
      layerId: gyssp.sourceId,
      properties: { guid: guid(id) },
      geometry: { type: 'Point', coordinates }
    });
    const features: RenderedFeature[] = [
      at('a', [10, 10]),
      // 图标碰到了框，点在框外
      at('b', [208, 50]),
      { ...at('c', [0, 0]), geometry: { type: 'MultiPoint', coordinates: [[-5, -5], [100, 100]] } }
    ];
    const { view, queries } = fakeView(features);

    const [task] = planBox([gyssp], BOX, 15, view);

    expect(task?.kind === 'rendered' ? task.candidates.map(({ guid: id }) => id) : []).toStrictEqual([
      guid('a'),
      guid('c')
    ]);
    expect(queries).toStrictEqual([[BOX, { sources: [gyssp.sourceId], withGeometry: true }]]);
    // 反着画的框也一样
    expect(pointsInBox(features, { from: BOX.to, to: BOX.from }, project)).toHaveLength(2);
  });

  it('点的小标的图层不算：只在小标图层上查到的点不是候选', () => {
    const gyssp = targetOf('csxhjctb_gyssp', 2025);
    const at = (id: string, layerId: string): RenderedFeature => ({
      sourceId: gyssp.sourceId,
      layerId,
      properties: { guid: guid(id) },
      geometry: { type: 'Point', coordinates: [10, 10] }
    });
    const badge = `${gyssp.sourceId}-overlay-starred-badge`;

    const [task] = planBox([gyssp], BOX, 15, fakeView([at('a', gyssp.sourceId), at('a', badge), at('b', badge)]).view);

    expect(task?.kind === 'rendered' ? task.candidates.map(({ guid: id }) => id) : []).toStrictEqual([guid('a')]);
  });

  it('14 级以下登记的数据集查后端（框的四角拾取成多边形）并继续看下面的资源，遇到渲染要素的结果停下', () => {
    const features = [
      rendered(CJDCQJX.sourceId, { guid: guid('e') }, 0),
      rendered(DLTB.sourceId, { guid: guid('c') }, 0)
    ];
    const { view, queries } = fakeView(features);

    const tasks = planBox([HYDL, CJDCQJX, DLTB], BOX, 13.99, view);

    expect(kindsOf(tasks)).toStrictEqual([
      ['csxhjctb_hydl', 'server'],
      ['bgdc_cjdcqjx', 'rendered']
    ]);
    expect(tasks[0]).toMatchObject({ geometry: screenBoxPolygon(BOX, picker().pick) });
    expect(queries).toHaveLength(2);
  });

  it('三维里查不到渲染要素时：登记的数据集都查后端', () => {
    const tasks = planBox([HYDL, LCTL, DLTB], BOX, 16, fakeView([], { kind: '3d' }).view);

    expect(kindsOf(tasks)).toStrictEqual([
      ['csxhjctb_hydl', 'server'],
      ['bgdc_dltb', 'server']
    ]);
  });

  it('三维里框的四角只打地面：角落在模型上时取模型后面的地面，和渲染要素查的是同一块（ADR 0157）', () => {
    const { view, picks } = sceneView([]);
    const box = { from: { x: 40, y: 10 }, to: { x: 60, y: 90 } };

    const tasks = planBox([HYDL], box, 16, view);

    expect(tasks).toStrictEqual([{ kind: 'server', target: HYDL, geometry: groundBox(box) }]);
    expect(picks.every(options => options?.ground === true)).toBe(true);
  });

  it('框里去重后超过 5000 个时停在这个资源，不查后端；恰好 5000 个、重复的照常', () => {
    const limit = BOX_ESTIMATE_LIMIT;
    // 超限的资源下面还有资源，也不再查询
    const crowded = [...many(DLTB, limit + 1), rendered(LCTL.sourceId, { guid: guid('a') }, 0)];
    expect(planBox([HYDL, DLTB, LCTL], BOX, 12, fakeView(crowded).view)).toStrictEqual([
      { kind: 'server', target: HYDL, geometry: screenBoxPolygon(BOX, picker().pick) },
      { kind: 'too-many', target: DLTB, estimate: limit + 1 }
    ]);

    const repeated = [...many(DLTB, limit), ...many(DLTB, 10)];
    expect(kindsOf(planBox([DLTB], BOX, 12, fakeView(repeated).view))).toStrictEqual([['bgdc_dltb', 'server']]);
    const [atLimit] = planBox([DLTB], BOX, 15, fakeView(repeated).view);
    expect(atLimit?.kind === 'rendered' && atLimit.candidates).toHaveLength(limit);
    // 只用渲染要素时按能列出的候选计数，超过上限同样停下
    expect(planBox([DLTB, LCTL], BOX, 15, fakeView(crowded).view)).toStrictEqual([
      { kind: 'too-many', target: DLTB, estimate: limit + 1 }
    ]);
  });

  it('拾取不到范围时退回渲染要素，没有就看下面的资源', () => {
    const missed = fakeView([rendered(LCTL.sourceId, { guid: guid('a') }, 0)], { miss: true }).view;

    expect(kindsOf(planBox([DLTB, LCTL], BOX, 12, missed))).toStrictEqual([['csxhjctb_lctl', 'rendered']]);
  });
});

// 资源某个样式图层里的渲染要素；suffix 是图层 ID 的后缀
function onLayer(target: PickResource, suffix: string | null, properties: Record<string, unknown>): RenderedFeature {
  const layerId = suffix ? `${target.sourceId}-${suffix}` : target.sourceId;
  return { sourceId: target.sourceId, layerId, properties };
}

const clusterOf = (count: unknown) => ({ bsm: '1', clustered: true, point_count: count });

describe('weightedEstimate', () => {
  it('带 guid 的去重，聚合要素按 point_count，其他不带 guid 的按个数，混在一起相加', () => {
    const features = [
      onLayer(DLTB, null, { guid: guid('a') }),
      onLayer(DLTB, null, { guid: guid('a') }),
      onLayer(DLTB, null, { guid: guid('b') }),
      onLayer(DLTB, null, clusterOf(20)),
      onLayer(DLTB, null, clusterOf(5)),
      onLayer(DLTB, null, { bsm: '2' }),
      onLayer(DLTB, null, { bsm: '3' })
    ];

    expect(weightedEstimate('bgdc_dltb', features)).toBe(2 + 25 + 2);
  });

  it('叠加项的图层不算：命中的图斑画了描边和徽标，估数不变', () => {
    const body = [onLayer(DLTB, null, { guid: guid('a') }), onLayer(DLTB, null, { bsm: '2' })];
    const overlays: RenderedFeature[] = ['casing', 'badge'].map(piece => ({
      sourceId: DLTB.sourceId,
      layerId: `resources-bgdc_dltb@2022-overlay-vacant-${piece}`,
      properties: { bsm: '9' }
    }));

    expect(weightedEstimate('bgdc_dltb', [...body, ...overlays])).toBe(weightedEstimate('bgdc_dltb', body));
  });

  it('点的小标的图层不算：画了小标的点估数不变', () => {
    const body = [onLayer(POINTS, null, { guid: guid('a') }), onLayer(POINTS, null, { bsm: '2' })];
    const badges = [
      onLayer(POINTS, 'overlay-starred-badge', { guid: guid('b') }),
      onLayer(POINTS, 'overlay-starred-badge', { bsm: '9' })
    ];

    expect(weightedEstimate('csxhjctb_gyssp', [...body, ...badges])).toBe(2);
  });

  it('标注图层（ADR 0160）不算：开着标注时估数不变', () => {
    const body = [onLayer(DLTB, null, clusterOf(20)), onLayer(DLTB, null, { guid: guid('a') })];
    const labels: RenderedFeature[] = [
      { sourceId: DLTB.sourceId, layerId: 'resource-labels-bgdc_dltb', properties: clusterOf(20) },
      { sourceId: DLTB.sourceId, layerId: 'resource-labels-bgdc_dltb', properties: { bsm: '9' } }
    ];

    expect(weightedEstimate('bgdc_dltb', [...body, ...labels])).toBe(weightedEstimate('bgdc_dltb', body));
  });

  it('point_count 不是正数时按 1；不是聚合要素时 point_count 不算', () => {
    const features = [
      onLayer(DLTB, null, clusterOf(0)),
      onLayer(DLTB, null, clusterOf('20')),
      onLayer(DLTB, null, { clustered: false, point_count: 20 })
    ];

    expect(weightedEstimate('bgdc_dltb', features)).toBe(3);
  });

  it('只数画出要素本身的图层：加上纹理、描边层估数不变，聚合要素被几层返回时不重复累加', () => {
    const body = [onLayer(DLTB, null, clusterOf(20)), onLayer(DLTB, null, { bsm: '2' })];
    const styled = [
      ...body,
      onLayer(DLTB, 'pattern', clusterOf(20)),
      onLayer(DLTB, 'pattern', { bsm: '2' }),
      onLayer(DLTB, 'outline', clusterOf(20)),
      onLayer(DLTB, 'outline-dotted', { bsm: '2' })
    ];

    expect(weightedEstimate('bgdc_dltb', styled)).toBe(weightedEstimate('bgdc_dltb', body));
    expect(weightedEstimate('bgdc_dltb', body)).toBe(21);
  });

  it('线按线型拆到几层时每层的要素都算；别的资源的图层不算', () => {
    const lines = [onLayer(HYDL, null, {}), onLayer(HYDL, 'dashed', {}), onLayer(HYDL, 'dash-dot', {})];

    expect(weightedEstimate('csxhjctb_hydl', lines)).toBe(3);
    expect(weightedEstimate('bgdc_dltb', [onLayer(targetOf('bgdc_dltb_czc', 2022), null, {})])).toBe(0);
  });
});

// n 个不带 guid 的渲染要素
const guidless = (target: PickResource, n: number, suffix: string | null = null) =>
  Array.from({ length: n }, (_, index) => onLayer(target, suffix, { bsm: String(index) }));

describe('planBox：估数（ADR 0050）', () => {
  const BOX = { from: { x: 0, y: 0 }, to: { x: 200, y: 100 } };

  it('不能后端识别的上层资源有超过 5000 条不带 guid 的渲染要素时跳过，仍查询下面的资源', () => {
    const crowded = [...guidless(LCTL, BOX_ESTIMATE_LIMIT + 1), onLayer(DLTB, null, { guid: guid('c') })];

    expect(kindsOf(planBox([LCTL, DLTB], BOX, 12, fakeView(crowded).view))).toStrictEqual([['bgdc_dltb', 'server']]);
    expect(kindsOf(planBox([LCTL, DLTB], BOX, 15, fakeView(crowded).view))).toStrictEqual([['bgdc_dltb', 'rendered']]);
  });

  it('查后端的资源按加权估数：不带 guid 的聚合要素加起来超过 5000 时提示超限，不查后端', () => {
    const clusters = Array.from({ length: 60 }, () => onLayer(DLTB, null, clusterOf(100)));

    expect(planBox([DLTB], BOX, 12, fakeView(clusters).view)).toStrictEqual([
      { kind: 'too-many', target: DLTB, estimate: 6000 }
    ]);
  });

  it('同一批要素加上纹理、描边层后，估数不变，不会因为改了符号被拦下', () => {
    const styled = [...guidless(DLTB, 2000), ...guidless(DLTB, 2000, 'pattern'), ...guidless(DLTB, 2000, 'outline')];

    expect(kindsOf(planBox([DLTB], BOX, 12, fakeView(styled).view))).toStrictEqual([['bgdc_dltb', 'server']]);
  });
});

describe('featureBounds', () => {
  it('几何的外包范围：西、南、东、北', () => {
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [119, 33],
          [119.2, 33.05],
          [119.1, 33.3],
          [119, 33]
        ]
      ]
    } satisfies Geometry;
    expect(featureBounds(polygon)).toStrictEqual([119, 33, 119.2, 33.3]);
    expect(featureBounds({ type: 'Point', coordinates: [120.5, 32.1] })).toStrictEqual([120.5, 32.1, 120.5, 32.1]);
  });
});

describe('isEmptyValue', () => {
  it('null、空字符串和 -9999、-999（数字或字符串）没有值；0、false、"-" 和其他负数有值', () => {
    const empty = [null, undefined, '', -9999, '-9999', -999, '-999'];
    const filled = [0, '0', false, '-', -1, -99999, ' '];

    expect(empty.map(isEmptyValue)).toStrictEqual(empty.map(() => true));
    expect(filled.map(isEmptyValue)).toStrictEqual(filled.map(() => false));
  });
});

describe('featureLabel', () => {
  it('地类（编码、名称配色）：名称是地类名称，分类是地类编码', () => {
    const properties = { dlmc: '旱地', dlbm: '0103', name: '不用的名称', zldwmc: '欢口镇常庄村' };

    expect(featureLabel('bgdc_dltb', properties)).toStrictEqual({ name: '旱地', category: '0103' });
    expect(featureLabel('bgdc_dltb_czc', properties)).toStrictEqual({ name: '旱地', category: '0103' });
    expect(featureLabel('bgdc_dltb', { DLMC: '水田', DLBM: '0101' })).toStrictEqual({ name: '水田', category: '0101' });
  });

  it('城市现状数据：名称取 name，没有值时取分类名称；分类取 type，没有值时取分类名称，和名称相同时不写', () => {
    const station = { name: '涵西村微型消防站', ccn: '消防站', type: '微型消防站' };
    const pond = { name: '-9999', ccn: '坑塘', type: '-9999' };
    const road = { name: -9999, type: '支路' };

    expect(featureLabel('csxhjctb_gyssp', station)).toStrictEqual({ name: '涵西村微型消防站', category: '微型消防站' });
    expect(featureLabel('csxhjctb_gyssp', { ...station, type: '' })).toStrictEqual({
      name: '涵西村微型消防站',
      category: '消防站'
    });
    expect(featureLabel('csxhjctb_hyda', pond)).toStrictEqual({ name: '坑塘', category: null });
    expect(featureLabel('csxhjctb_road', road)).toStrictEqual({ name: null, category: '支路' });
  });

  it('其他资源：名称取坐落单位名称，没有值时取 name，没有分类；数字照常显示，对象不算名称', () => {
    expect(featureLabel('bgdc_cjdcq', { zldwmc: '后坝村', name: '不用的名称' })).toStrictEqual({
      name: '后坝村',
      category: null
    });
    expect(featureLabel('szy_market', { zldwmc: '', name: 42 }).name).toBe('42');
    expect(featureLabel('szy_market', { name: { text: '某市场' } }).name).toBeNull();
    expect(featureLabel('bgdc_cjdcqjx', { bsm: '320321125000000165' })).toStrictEqual({ name: null, category: null });
  });

  it('登记了详情字段的资源按登记的标题、分类字段，不用前缀的规则；登记的字段都没有值时为 null', () => {
    const spec: DetailSpec = { title: ['type', 'ccn'], category: ['ccn'], fields: [] };
    const parcel = { name: '不用的名称', type: '医药制造业', ccn: '工业空间' };

    expect(featureLabel('csxhjctb_parcel', parcel, spec)).toStrictEqual({ name: '医药制造业', category: '工业空间' });
    expect(featureLabel('csxhjctb_parcel', { ...parcel, type: '-9999' }, spec)).toStrictEqual({
      name: '工业空间',
      category: null
    });
    expect(featureLabel('csxhjctb_parcel', { name: '某地块', ccn: '' }, spec)).toStrictEqual({
      name: null,
      category: null
    });
    // 没登记时仍按前缀
    expect(featureLabel('csxhjctb_parcel', parcel, null)).toStrictEqual({ name: '不用的名称', category: '医药制造业' });
  });
});

describe('featureAlert', () => {
  // 测试用的登记：运行状态是停用、注销时有警示条；地类名称没写叫法
  const SITE: DetailSpec = {
    title: ['name'],
    category: [],
    fields: [{ field: 'name', label: '名称' }, { field: 'state', label: '运行状态', always: true }, { field: 'dlmc' }],
    alert: { field: 'state', values: ['停用', '注销'] }
  };

  it('取值命中时是"叫法：原值"，原值照写；字段名不分大小写', () => {
    expect(featureAlert('test_site', { name: '东区泵站', state: '停用' }, SITE)).toBe('运行状态：停用');
    expect(featureAlert('test_site', { STATE: '注销' }, SITE)).toBe('运行状态：注销');
  });

  it('没命中、没有值、只是包含、不是字符串时为 null', () => {
    const missed = [{ state: '在用' }, {}, { state: null }, { state: '' }, { state: '停用/在用' }].map(properties =>
      featureAlert('test_site', properties, SITE)
    );
    expect(missed).toStrictEqual([null, null, null, null, null]);
    // 数字不和字符串的取值相等，同叠加项的 match
    const numbered: DetailSpec = { ...SITE, alert: { field: 'state', values: ['1'] } };
    expect(featureAlert('test_site', { state: 1 }, numbered)).toBeNull();
    expect(featureAlert('test_site', { state: '1' }, numbered)).toBe('运行状态：1');
  });

  it('没登记警示条、没登记详情字段时为 null；警示的字段没写叫法时查三调的字段名表', () => {
    const plain: DetailSpec = { title: ['name'], category: [], fields: SITE.fields };
    expect(featureAlert('test_site', { state: '停用' }, plain)).toBeNull();
    expect(featureAlert('bgdc_dltb', { dlmc: '水田' }, null)).toBeNull();

    const landuse: DetailSpec = { ...SITE, alert: { field: 'dlmc', values: ['水田'] } };
    expect(featureAlert('test_site', { DLMC: '水田' }, landuse)).toBe('地类名称：水田');
  });
});

// 详情行的字段编码、叫法和值
const cells = (rows: readonly FeatureRow[]) => rows.map(({ key, label, value }) => [key, label, value]);

const keysOf = (rows: readonly FeatureRow[]) => rows.map(({ key }) => key);

describe('featureRows', () => {
  const properties = {
    guid: guid('a'),
    bsm: '320826211000006380',
    DLMC: '水田',
    tbmj: 6033.8398,
    GEOM: '{"type":"Point"}',
    geometry: null,
    bz: null,
    kcxs: '',
    sfjz: false,
    ngrade: '-9999',
    kcmj: 0,
    extra: { a: 1 }
  };

  it('不列主键和几何；没有值的不另放，都按返回的顺序', () => {
    expect(featureRows('bgdc_dltb', properties).map(row => [row.key, row.value])).toStrictEqual([
      ['bsm', '320826211000006380'],
      ['DLMC', '水田'],
      ['tbmj', '6033.8398'],
      ['bz', null],
      ['kcxs', null],
      ['sfjz', 'false'],
      ['ngrade', null],
      ['kcmj', '0'],
      ['extra', '{"a":1}']
    ]);
  });

  it('字段名按三调的字段名表（大小写不敏感），不分资源；表里没有的为 null', () => {
    expect(featureRows('bgdc_dltb', properties).map(row => row.label)).toStrictEqual([
      '标识码',
      '地类名称',
      '图斑面积',
      '备注',
      '扣除地类系数',
      null,
      null,
      '扣除地类面积',
      null
    ]);
  });

  // 测试用的登记：三个必显字段（一个是面积），一个沿用三调叫法的，一个不必显的；隐藏两个
  const PARCEL: DetailSpec = {
    title: ['kind'],
    category: [],
    fields: [
      { field: 'kind', label: '空间类型', always: true },
      { field: 'farea', label: '占地面积', always: true, format: { kind: 'area', zeroIsEmpty: true } },
      { field: 'status', label: '利用状态', always: true },
      { field: 'dlmc' },
      { field: 'note', label: '说明' }
    ],
    hidden: ['cc', 'changetype']
  };
  const parcel = {
    guid: guid('b'),
    changetype: '-',
    dlbm: '0601',
    FAREA: '12085.0',
    cc: '1001',
    bsm: '3201',
    kind: '工业空间',
    dlmc: '工业用地',
    note: '',
    ifcon: '是'
  };

  it('登记了的资源：登记的字段按登记的顺序在前，没列出的按返回的顺序在后，隐藏的不列；叫法先用登记的', () => {
    expect(cells(featureRows('csxhjctb_parcel', parcel, PARCEL))).toStrictEqual([
      ['kind', '空间类型', '工业空间'],
      ['FAREA', '占地面积', '12,085 平方米'],
      ['status', '利用状态', null],
      ['dlmc', '地类名称', '工业用地'],
      ['note', '说明', null],
      ['dlbm', '地类编码', '0601'],
      ['bsm', '标识码', '3201'],
      ['ifcon', null, '是']
    ]);
  });

  it('面积带第二行的换算；没有值（占位值、0）时值为 null', () => {
    const area = (value: unknown) =>
      featureRows('csxhjctb_parcel', { ...parcel, FAREA: value }, PARCEL).find(row => row.key === 'FAREA');

    expect(area('12085.0')).toStrictEqual({
      key: 'FAREA',
      label: '占地面积',
      value: '12,085 平方米',
      secondary: '1.21 公顷 · 18.13 亩'
    });
    expect(area(94253.8)?.secondary).toBe('9.43 公顷 · 141.38 亩');
    for (const value of [0, '0.0', -9999, '-9999.0', null]) {
      expect(area(value)).toStrictEqual({ key: 'FAREA', label: '占地面积', value: null });
    }
    // 没有格式的字段没有第二行
    const rows = featureRows('csxhjctb_parcel', parcel, PARCEL);
    expect(rows.filter(row => row.secondary !== undefined).map(row => row.key)).toStrictEqual(['FAREA']);
  });

  it('不必显的登记字段属性里没有时不列，必显的列出；登记的字段名大小写不敏感', () => {
    expect(cells(featureRows('csxhjctb_parcel', { KIND: '仓储空间', STATUS: '在用' }, PARCEL))).toStrictEqual([
      ['KIND', '空间类型', '仓储空间'],
      ['farea', '占地面积', null],
      ['STATUS', '利用状态', '在用']
    ]);
  });

  // 测试用的登记：数值（必显、取整）、数值（一位小数）、百分比
  const MEASURED: DetailSpec = {
    title: ['name'],
    category: [],
    fields: [
      { field: 'name', label: '名称', always: true },
      { field: 'floors', label: '层数', always: true, format: { kind: 'number', unit: '层' } },
      { field: 'depth', label: '深度', format: { kind: 'number', unit: '米', digits: 1 } },
      { field: 'share', label: '占比', format: { kind: 'percent', digits: 1 } }
    ]
  };
  const measured = (record: Readonly<Record<string, unknown>>) => featureRows('test_measured', record, MEASURED);

  it('数值和百分比：按登记的单位和小数位，没有第二行；0 有值', () => {
    expect(measured({ name: '甲', FLOORS: '4.0', depth: 18.44, share: '0.375' })).toStrictEqual([
      { key: 'name', label: '名称', value: '甲' },
      { key: 'FLOORS', label: '层数', value: '4 层' },
      { key: 'depth', label: '深度', value: '18.4 米' },
      { key: 'share', label: '占比', value: '37.5%' }
    ]);
    const zeros = measured({ name: '乙', floors: 0, depth: 0, share: 0 });
    expect(zeros.map(row => row.value)).toStrictEqual(['乙', '0 层', '0 米', '0%']);
  });

  it('数值和百分比没有值（占位值、空串、负数）时值为 null，照样在原来的位置', () => {
    expect(cells(measured({ name: '丙', floors: -9999, depth: '', share: -0.2 }))).toStrictEqual([
      ['name', '名称', '丙'],
      ['floors', '层数', null],
      ['depth', '深度', null],
      ['share', '占比', null]
    ]);
  });

  // 测试用的登记：建成日期带附注（前后有字、必显），启用日期的附注不加字、不必显
  const BUILDING: DetailSpec = {
    title: ['name'],
    category: [],
    fields: [
      { field: 'name', label: '名称', always: true },
      { field: 'jcrq', label: '建成日期', always: true, note: { field: 'jcnx', prefix: '建成 ', suffix: ' 年' } },
      { field: 'opened', label: '启用日期', note: { field: 'age' } }
    ],
    hidden: ['jcnx', 'age']
  };
  const building = (record: Readonly<Record<string, unknown>>) => featureRows('test_building', record, BUILDING);
  const builtRow = (record: Readonly<Record<string, unknown>>) =>
    building(record).find(({ key }) => key.toLowerCase() === 'jcrq');

  it('附注：本字段有值时附注字段的值写进第二行，前后加上登记的字；附注字段不列；字段名不分大小写', () => {
    const built = { name: '甲', jcrq: '2019-03-15', JCNX: 7 };

    expect(builtRow(built)).toStrictEqual({
      key: 'jcrq',
      label: '建成日期',
      value: '2019-03-15',
      secondary: '建成 7 年'
    });
    expect(builtRow({ JCRQ: '2019-03-15', jcnx: '7' })).toStrictEqual({
      key: 'JCRQ',
      label: '建成日期',
      value: '2019-03-15',
      secondary: '建成 7 年'
    });
    expect(building(built).map(({ key }) => key)).toStrictEqual(['name', 'jcrq']);
  });

  it('附注字段是 0 时照写；没有值（缺、null、空串、-9999）时只写本字段', () => {
    expect(builtRow({ jcrq: '2026-05-20', jcnx: 0 })?.secondary).toBe('建成 0 年');

    const missing = [{}, { jcnx: null }, { jcnx: '' }, { jcnx: -9999 }].map(note =>
      builtRow({ jcrq: '2019-03-15', ...note })
    );
    const dateOnly = { key: 'jcrq', label: '建成日期', value: '2019-03-15' };
    expect(missing).toStrictEqual([dateOnly, dateOnly, dateOnly, dateOnly]);
  });

  it('本字段没有值时整行"-"、不写附注（不推算、不借附注字段的值）；不必显的同样没有附注', () => {
    const undated = { key: 'jcrq', label: '建成日期', value: null };
    expect(builtRow({ jcrq: '', jcnx: 7 })).toStrictEqual(undated);
    // 属性里没有这个字段，必显的照样列出
    expect(builtRow({ jcnx: 7 })).toStrictEqual(undated);

    const opened = building({ opened: '', age: 3 }).find(({ key }) => key === 'opened');
    expect(opened).toStrictEqual({ key: 'opened', label: '启用日期', value: null });
  });

  it('附注没写前后的字时只写值', () => {
    const opened = building({ opened: '2020-01-01', age: 6 }).find(({ key }) => key === 'opened');

    expect(opened?.secondary).toBe('6');
  });

  // 测试用的登记：子要素挂在用地后面（用地不必显）
  const LINKED: DetailSpec = {
    title: ['name'],
    category: [],
    fields: [
      { field: 'name', label: '名称', always: true },
      { field: 'land', label: '用地', format: { kind: 'area' } },
      { field: 'remark', label: '备注', always: true }
    ],
    related: {
      code: 'test_child',
      key: 'parent_guid',
      after: 'land',
      rows: [{ kind: 'count', label: '数量', unit: '个' }]
    }
  };
  const linkedRows: FeatureRow[] = [
    { key: 'related:0', label: '数量', value: '2 个' },
    { key: 'related:1', label: '合计', value: null, pending: true }
  ];

  it('挂接的汇总紧跟在登记的字段后面；那个字段没有值时照样跟在它后面', () => {
    const rows = featureRows('test_linked', { name: '甲', land: 1200, extra: '是' }, LINKED, { related: linkedRows });
    expect(keysOf(rows)).toStrictEqual(['name', 'land', 'related:0', 'related:1', 'remark', 'extra']);
    expect(rows.slice(2, 4)).toStrictEqual(linkedRows);

    const blank = featureRows('test_linked', { name: '乙', land: -9999 }, LINKED, { related: linkedRows });
    expect(keysOf(blank)).toStrictEqual(['name', 'land', 'related:0', 'related:1', 'remark']);
  });

  it('没登记挂接时不插；不传汇总的行时同原来', () => {
    const plain: DetailSpec = { ...LINKED, related: undefined };
    const record = { name: '甲', land: 1200 };

    expect(keysOf(featureRows('test_linked', record, plain, { related: linkedRows }))).toStrictEqual([
      'name',
      'land',
      'remark'
    ]);
    expect(featureRows('test_linked', record, LINKED)).toStrictEqual(featureRows('test_linked', record, plain));
  });
});

const field = (code: string, name: string | null, important = false): FeatureField => ({ code, name, important });

describe('详情接口的字段配置：重要字段、后端的名称（用户 2026-12-08）', () => {
  const SPEC: DetailSpec = {
    title: ['name'],
    category: [],
    fields: [
      { field: 'land', label: '用地', format: { kind: 'area' } },
      { field: 'name', label: '名称', always: true }
    ],
    hidden: ['cc'],
    related: { code: 'test_child', key: 'parent_guid', after: 'land', rows: [{ kind: 'count', label: '数量', unit: '个' }] }
  };
  // 属性和字段都是接口的顺序：重要字段在前
  const properties = { dlbm: '城镇住宅用地', land: 1200, cc: '0601', bsm: '32', name: '甲', tbmj: 10 };
  const fields = [
    field('dlbm', '地类编码', true),
    field('land', '占地', true),
    field('cc', null),
    field('bsm', null),
    field('name', null),
    field('tbmj', null)
  ];
  const related: FeatureRow[] = [{ key: 'related:0', label: '数量', value: '2 个' }];

  it('有重要字段时只列重要字段，按接口的顺序；名称后端配了的用后端的，登记的格式照用，挂接的汇总跟在 after 后面', () => {
    const rows = featureRows('test_config', properties, SPEC, { fields, related });

    expect(keysOf(rows)).toStrictEqual(['dlbm', 'land', 'related:0']);
    expect(rows.map(row => row.label)).toStrictEqual(['地类编码', '占地', '数量']);
    expect(rows[1]?.value).toBe(featureRows('test_config', properties, SPEC)[0]?.value);
    expect(hasImportantFields(fields)).toBe(true);
  });

  it('显示全部：登记的字段在前，其余按接口的顺序，登记为隐藏的也列出；后端没配名称时用登记的、再用三调的字段名表', () => {
    const rows = featureRows('test_config', properties, SPEC, { fields, related, all: true });

    expect(cells(rows)).toStrictEqual([
      ['land', '占地', expect.any(String)],
      ['related:0', '数量', '2 个'],
      ['name', '名称', '甲'],
      ['dlbm', '地类编码', '城镇住宅用地'],
      ['cc', null, '0601'],
      ['bsm', LANDUSE_FIELD_LABELS.BSM, '32'],
      ['tbmj', LANDUSE_FIELD_LABELS.TBMJ, '10']
    ]);
  });

  it('没有重要字段时列出全部、不列隐藏的，同没有字段配置时；后端的名称照用', () => {
    const plain = fields.map(({ code, name }) => field(code, name));
    const rows = featureRows('test_config', properties, SPEC, { fields: plain, related });

    expect(hasImportantFields(plain)).toBe(false);
    expect(keysOf(rows)).toStrictEqual(['land', 'related:0', 'name', 'dlbm', 'bsm', 'tbmj']);
    expect(rows[0]?.label).toBe('占地');
    expect(keysOf(featureRows('test_config', properties, SPEC, { related }))).toStrictEqual(keysOf(rows));
    expect(featureRows('test_config', properties, SPEC)[0]?.label).toBe('用地');
  });

  it('没有重要字段、没有字段配置时"显示全部"不起作用，隐藏的照样不列（换要素后显示全部留着）', () => {
    const plain = fields.map(({ code, name }) => field(code, name));

    expect(canShowAllFields(plain)).toBe(false);
    expect(featureRows('test_config', properties, SPEC, { fields: plain, related, all: true })).toStrictEqual(
      featureRows('test_config', properties, SPEC, { fields: plain, related })
    );
    expect(featureRows('test_config', properties, SPEC, { related, all: true })).toStrictEqual(
      featureRows('test_config', properties, SPEC, { related })
    );
  });

  it('字段全是重要字段时没有"显示全部"，只列重要字段', () => {
    const important = fields.map(({ code, name }) => field(code, name, true));
    const rows = featureRows('test_config', properties, SPEC, { fields: important, related });

    expect(hasImportantFields(important)).toBe(true);
    expect(canShowAllFields(important)).toBe(false);
    expect(canShowAllFields(fields)).toBe(true);
    expect(keysOf(rows)).toStrictEqual(['dlbm', 'land', 'related:0', 'cc', 'bsm', 'name', 'tbmj']);
    expect(featureRows('test_config', properties, SPEC, { fields: important, related, all: true })).toStrictEqual(rows);
  });
});

describe('产业面、产业点的详情字段', () => {
  // 属性按接口返回的顺序（2026-11 探查）
  const industry = {
    cc: '060101',
    dlmc: '工业用地',
    ifcon: '是',
    stage: '传统产业',
    changetype: '-',
    farea: 12085,
    guid: guid('c'),
    sjnf: 2026,
    type: '医药制造业',
    dlbm: '0601',
    ccn: '工业空间',
    status: '在用'
  };

  it('产业面：业务字段和占地面积在前，地类和年份在后，ifcon 接在最后；cc、changetype 不列', () => {
    const rows = featureRows('csxhjctb_cya', industry);

    expect(cells(rows)).toStrictEqual([
      ['ccn', '空间类型', '工业空间'],
      ['status', '利用状态', '在用'],
      ['stage', '产业阶段', '传统产业'],
      ['type', '产业类型', '医药制造业'],
      ['farea', '占地面积', '12,085 平方米'],
      ['dlmc', '地类名称', '工业用地'],
      ['dlbm', '地类编码', '0601'],
      ['sjnf', '数据年份', '2026'],
      ['ifcon', null, '是']
    ]);
    expect(rows[4]?.secondary).toBe('1.21 公顷 · 18.13 亩');
    // 占地面积为 0 时没有值，仍在原来的位置
    expect(featureRows('csxhjctb_cya', { ...industry, farea: 0 })[4]).toStrictEqual({
      key: 'farea',
      label: '占地面积',
      value: null
    });
    expect(featureLabel('csxhjctb_cya', industry)).toStrictEqual({ name: '医药制造业', category: '工业空间' });
  });

  it('产业点：占地面积不登记，和 ifcon 的 -9999 一起按接口顺序接在后面；业务字段没有值时仍列出', () => {
    const point = { ...industry, ifcon: -9999, farea: -9999, status: '', ccn: '研发设计空间' };

    expect(cells(featureRows('csxhjctb_cyp', point))).toStrictEqual([
      ['ccn', '空间类型', '研发设计空间'],
      ['status', '利用状态', null],
      ['stage', '产业阶段', '传统产业'],
      ['type', '产业类型', '医药制造业'],
      ['dlmc', '地类名称', '工业用地'],
      ['dlbm', '地类编码', '0601'],
      ['sjnf', '数据年份', '2026'],
      ['ifcon', null, null],
      ['farea', null, null]
    ]);
    expect(featureLabel('csxhjctb_cyp', point)).toStrictEqual({ name: '医药制造业', category: '研发设计空间' });
  });
});

// 经纬度的矩形
function rect(west: number, south: number, east: number, north: number): Polygon {
  const ring: Position[] = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
  ];
  return { type: 'Polygon', coordinates: [ring] };
}

// 拾取和投影互逆：经纬度是屏幕坐标的百分之一；渲染要素按数据源返回，没要几何时去掉几何
function scopedView(features: readonly RenderedFeature[], kind: ViewKind = '2d') {
  const queries: [ScreenPoint | ScreenBox, RenderedQueryOptions][] = [];
  const view = {
    kind,
    pick: ({ x, y }: ScreenPoint): PickResult => ({ kind: 'hit', surface: 'map', lngLat: [x / 100, y / 100] }),
    project: ([lng, lat]: LngLat): ScreenPoint => ({ x: lng * 100, y: lat * 100 }),
    queryRendered: (area: ScreenPoint | ScreenBox, options: RenderedQueryOptions): RenderedFeature[] => {
      queries.push([area, options]);
      return features
        .filter(({ sourceId }) => options.sources.includes(sourceId))
        .map(({ sourceId, layerId, properties, geometry }) =>
          options.withGeometry && geometry
            ? { sourceId, layerId, properties, geometry }
            : { sourceId, layerId, properties }
        );
    }
  };
  return { view, queries };
}

function shaped(target: PickResource, id: string, geometry: Geometry): RenderedFeature {
  return { sourceId: target.sourceId, layerId: target.sourceId, properties: { guid: guid(id) }, geometry };
}

const vertical = (lng: number): LineString => line([lng, 0.4], [lng, 0.6]);

// 区划：经纬度 0～1 的正方形，屏幕上是 0～100 像素
const SCOPE: RegionScope = rect(0, 0, 1, 1);

// 区划里挖了 40 个小洞：和它求交的范围坐标太多，简化也压不下来
const HOLED: RegionScope = {
  type: 'Polygon',
  coordinates: [
    rect(0, 0, 1, 1).coordinates[0] ?? [],
    ...Array.from({ length: 40 }, (_, index) => {
      const [x, y] = [0.905 + (index % 8) * 0.01, 0.42 + Math.floor(index / 8) * 0.02];
      return (rect(x, y, x + 0.002, y + 0.002).coordinates[0] ?? []).toReversed();
    })
  ]
};

describe('区划范围（ADR 0051 第 3、4 节）', () => {
  it('单击在区划外（遮罩上）时为 null，不查询；区划里的面也取几何，和区划不相交的去掉', () => {
    const outside = scopedView([shaped(DLTB, 'a', rect(1.2, 0.2, 1.4, 0.4))]);
    expect(planIdentify([DLTB], { x: 150, y: 50 }, 15, outside.view, SCOPE)).toBeNull();
    expect(outside.queries).toStrictEqual([]);

    const { view, queries } = scopedView([
      shaped(DLTB, 'a', rect(0.4, 0.4, 0.6, 0.6)),
      shaped(DLTB, 'b', rect(1.2, 0.2, 1.4, 0.4))
    ]);
    const [task] = planIdentify([DLTB], { x: 50, y: 50 }, 15, view, SCOPE) ?? [];
    expect(task?.kind === 'rendered' && task.candidates.map(({ guid: id }) => id)).toStrictEqual([guid('a')]);
    expect(queries[0]?.[1]).toStrictEqual({ sources: [DLTB.sourceId], withGeometry: true });
  });

  it('线的容差框和区划求交：同一个 guid 有一段在里面就保留，距离只按里面的算；都在外面的去掉', () => {
    const { view } = scopedView([
      shaped(LCTL, 'a', vertical(0.94)),
      shaped(LCTL, 'a', vertical(1.005)),
      shaped(LCTL, 'b', vertical(1.04))
    ]);

    const [task] = planIdentify([LCTL], { x: 98, y: 50 }, 15, view, SCOPE) ?? [];

    expect(task?.kind === 'rendered' && task.candidates.map(({ guid: id, distance }) => [id, distance])).toStrictEqual([
      [guid('a'), 4]
    ]);
  });

  it('点只看点本身在不在区划里：画出的点、小标伸出了容差框照样选中；点在区划外时，点在伸进区划的部分上不算', () => {
    const badge = 'resources-csxhjctb_gyssp@2025-overlay-starred-badge';
    const at: Point = { type: 'Point', coordinates: [0.5, 0.5] };
    const { view } = scopedView([onPointLayer(badge, 'a', at), onPointLayer(POINTS.sourceId, 'a', at)]);
    const pick = (mark: PointMarkOf, x: number, y: number) =>
      candidateSummary(planIdentify([POINTS], { x, y }, 16, view, SCOPE, () => mark)?.[0]);

    // 点在 (50, 50)：XL 小标的中心、XL 点离中心 12 像素的边、M 档小标的上尖，横向或竖向都离点超过 10 像素
    expect(pick(STARRED_XL_MARK, 65.4, 34.6)).toStrictEqual([['a', 0]]);
    expect(pick(STARRED_XL_MARK, 62, 50)).toStrictEqual([['a', 0]]);
    expect(pick(STARRED_M_MARK, 57, 39)).toStrictEqual([['a', 0]]);

    // 点在区划外的 (105, 50)，XL 的点伸进区划 9 像素
    const outside: Point = { type: 'Point', coordinates: [1.05, 0.5] };
    const beyond = scopedView([onPointLayer(POINTS.sourceId, 'b', outside)]).view;
    expect(planIdentify([POINTS], { x: 95, y: 50 }, 16, beyond, SCOPE, () => STARRED_XL_MARK)).toStrictEqual([]);
    expect(candidateSummary(planIdentify([POINTS], { x: 95, y: 50 }, 16, beyond, null, () => STARRED_XL_MARK)?.[0]))
      .toStrictEqual([['b', 0]]);
  });

  it('查后端时：线用容差框和区划的交集（整理过的几何），面仍用点击位置', () => {
    const { view } = scopedView([]);

    const [lineTask, parcelTask] = planIdentify([HYDL, DLTB], { x: 98, y: 50 }, 12, view, SCOPE) ?? [];

    if (lineTask?.kind !== 'server' || lineTask.geometry.type === 'Point') {
      throw new Error('线应当用求交范围查后端');
    }
    expect(bbox(lineTask.geometry).map(value => Number(value.toFixed(6)))).toStrictEqual([0.9, 0.42, 1, 0.58]);
    expect(isValidPolygonal(lineTask.geometry)).toBe(true);
    expect(parcelTask).toStrictEqual({
      kind: 'server',
      target: DLTB,
      geometry: { type: 'Point', coordinates: [0.98, 0.5] }
    });
  });

  it('求交范围整理不成能发给后端的几何时是"范围太复杂"，停下，下面的资源不再查询', () => {
    const { view, queries } = scopedView([]);

    expect(planIdentify([HYDL, DLTB], { x: 98, y: 50 }, 12, view, HOLED)).toStrictEqual([
      { kind: 'too-complex', target: HYDL }
    ]);
    expect(queries.map(([, { sources }]) => sources)).toStrictEqual([[HYDL.sourceId]]);
  });

  it('三维里拉伸的面先取最前面一个再看区划：区划外的高楼挡住区划里的矮楼时这个资源没有结果，接着看下面的资源', () => {
    // 坑塘当作拉伸的面：点在区划边上 (98, 50)，前面是区划外的高楼 a，被它挡住的是区划里的矮楼 b；下面的地类图斑在区划里
    const { view } = scopedView([
      shaped(SZY, 'a', rect(1.02, 0.4, 1.2, 0.6)),
      shaped(SZY, 'b', rect(0.9, 0.4, 0.99, 0.6)),
      shaped(DLTB, 'c', rect(0.9, 0.4, 0.99, 0.6))
    ]);
    const plan = (targets: readonly PickResource[], frontOnly: (target: PickResource) => boolean) =>
      planIdentify(targets, { x: 98, y: 50 }, 16, view, SCOPE, () => null, () => false, () => false, frontOnly) ?? [];
    const front = (target: PickResource) => target === SZY;

    expect(plan([SZY], front)).toStrictEqual([]);
    const [task] = plan([SZY, DLTB], front);
    expect(task?.target).toBe(DLTB);
    expect(candidateSummary(task)).toStrictEqual([['c', 0]]);
    // 不按拉伸取时，被挡住的矮楼留在区划里
    expect(candidateSummary(plan([SZY, DLTB], () => false)[0])).toStrictEqual([['b', 0]]);
  });

  it('三维里拉伸的面跨瓦片时按同一个 guid 的全部片段看区划：最前面的片段在区划外、同一栋的另一片在区划里时照样选中', () => {
    // 楼 a 横跨区划边界，被瓦片切成区划外的一片（排在前面）和区划里的一片
    const { view } = scopedView([
      shaped(SZY, 'a', rect(1.01, 0.4, 1.1, 0.6)),
      shaped(SZY, 'a', rect(0.95, 0.4, 1.01, 0.6)),
      shaped(SZY, 'b', rect(0.9, 0.4, 0.99, 0.6))
    ]);
    const front = (target: PickResource) => target === SZY;

    const [task] =
      planIdentify([SZY], { x: 98, y: 50 }, 16, view, SCOPE, () => null, () => false, () => false, front) ?? [];

    expect(candidateSummary(task)).toStrictEqual([['a', 0]]);
  });

  it('有地形时贴地的面、线让到楼后面：点在楼上先取楼，没有楼时照旧取排在上面的面；点不贴地，照旧按面板的先后', () => {
    // 坑塘当作拉伸的面，排在地类图斑、河道线、点的下面；点击位置 (95, 50) 有楼 b，后面是地类图斑 c
    const parcel = shaped(DLTB, 'c', rect(0.7, 0.4, 0.99, 0.6));
    const building = shaped(SZY, 'b', rect(0.9, 0.4, 0.99, 0.6));
    const river = shaped(HYDL, 'd', vertical(0.95));
    const dot = onPointLayer(POINTS.sourceId, 'e', { type: 'Point', coordinates: [0.95, 0.5] });
    const front = (target: PickResource) => target === SZY;
    const plan = (features: readonly RenderedFeature[], targets: readonly PickResource[], terrain: boolean) =>
      planIdentify(
        targets,
        { x: 95, y: 50 },
        16,
        scopedView(features).view,
        SCOPE,
        () => null,
        () => false,
        () => false,
        front,
        terrain
      ) ?? [];

    expect(plan([parcel, building], [DLTB, SZY], false)[0]?.target).toBe(DLTB);
    const [task] = plan([parcel, building], [DLTB, SZY], true);
    expect(task?.target).toBe(SZY);
    expect(candidateSummary(task)).toStrictEqual([['b', 0]]);
    expect(plan([river, building], [HYDL, SZY], true)[0]?.target).toBe(SZY);
    expect(plan([parcel], [DLTB, SZY], true)[0]?.target).toBe(DLTB);
    expect(plan([dot, parcel, building], [POINTS, DLTB, SZY], true)[0]?.target).toBe(POINTS);
  });

  it('同一几何类型的资源共用容差框、求交范围和整理过的几何：一次点选里只拾取、求交一次', () => {
    const { view } = scopedView([]);
    let picks = 0;
    const counted = {
      ...view,
      pick: (point: ScreenPoint) => {
        picks += 1;
        return view.pick(point);
      }
    };
    const plan = (targets: readonly PickResource[]) => {
      picks = 0;
      const tasks = planIdentify(targets, { x: 98, y: 50 }, 12, counted, SCOPE) ?? [];
      return { tasks, picks };
    };

    const single = plan([HYDL]);
    const shared = plan([HYDL, LVLL, LCTL]);

    expect(kindsOf(shared.tasks)).toStrictEqual([
      ['csxhjctb_hydl', 'server'],
      ['csxhjctb_lvll', 'server']
    ]);
    expect(shared.picks).toBe(single.picks);
    const [hydl, lvll] = shared.tasks;
    expect(hydl?.kind === 'server' && lvll?.kind === 'server' && hydl.geometry === lvll.geometry).toBe(true);
  });

  it('框整个在区划外时为 null，不查询', () => {
    const { view, queries } = scopedView([shaped(DLTB, 'a', rect(1.2, 0.2, 1.4, 0.4))]);

    expect(planBox([DLTB], { from: { x: 120, y: 0 }, to: { x: 200, y: 100 } }, 15, view, SCOPE)).toBeNull();
    expect(queries).toStrictEqual([]);
  });

  it('框选的渲染要素先按求交范围过滤再去重、计数：跨过边界的留下，同一个 guid 只要有一段在里面', () => {
    const { view, queries } = scopedView([
      shaped(DLTB, 'a', rect(0.6, 0.2, 0.7, 0.3)),
      shaped(DLTB, 'b', rect(1.2, 0.2, 1.3, 0.3)),
      shaped(DLTB, 'c', rect(0.9, 0.5, 1.1, 0.6)),
      shaped(DLTB, 'd', rect(1.1, 0.7, 1.2, 0.8)),
      shaped(DLTB, 'd', rect(0.8, 0.7, 0.9, 0.8)),
      // 判断不了在不在范围里的不算
      rendered(DLTB.sourceId, { guid: guid('e') })
    ]);
    const box = { from: { x: 50, y: 0 }, to: { x: 150, y: 100 } };

    const [task] = planBox([DLTB], box, 15, view, SCOPE) ?? [];

    expect(task?.kind === 'rendered' && task.candidates.map(({ guid: id }) => id)).toStrictEqual([
      guid('a'),
      guid('c'),
      guid('d')
    ]);
    expect(queries).toStrictEqual([[box, { sources: [DLTB.sourceId], withGeometry: true }]]);
  });

  it('框里只有区划外的渲染要素时这个资源没有候选，看下面的资源', () => {
    const { view } = scopedView([shaped(DLTB, 'b', rect(1.2, 0.2, 1.3, 0.3)), shaped(LCTL, 'a', vertical(0.7))]);

    const tasks = planBox([DLTB, LCTL], { from: { x: 50, y: 0 }, to: { x: 150, y: 100 } }, 15, view, SCOPE);

    expect(tasks && kindsOf(tasks)).toStrictEqual([['csxhjctb_lctl', 'rendered']]);
  });

  it('查后端时估数只数求交范围在屏幕上的外包框里的，后端用整理过的求交范围', () => {
    const { view, queries } = scopedView([]);

    const tasks = planBox([DLTB], { from: { x: 50, y: 0 }, to: { x: 150, y: 100 } }, 12, view, SCOPE);

    expect(queries).toStrictEqual([[{ from: { x: 50, y: 0 }, to: { x: 100, y: 100 } }, { sources: [DLTB.sourceId] }]]);
    const [task] = tasks ?? [];
    if (task?.kind !== 'server' || task.geometry.type === 'Point') {
      throw new Error('应当用求交范围查后端');
    }
    expect(bbox(task.geometry)).toStrictEqual([0.5, 0, 1, 1]);
    expect(vertexCount(task.geometry)).toBeLessThanOrEqual(QUERY_VERTEX_LIMIT);
  });

  it('范围太复杂时停在这个资源，不再看下面的资源', () => {
    const { view, queries } = scopedView([shaped(LCTL, 'a', vertical(0.7))]);

    const tasks = planBox([DLTB, LCTL], { from: { x: 50, y: 0 }, to: { x: 150, y: 100 } }, 12, view, HOLED);

    expect(tasks).toStrictEqual([{ kind: 'too-complex', target: DLTB }]);
    expect(queries).toHaveLength(1);
  });

  it('三维大俯角时容差框、框选的角点落在天空上：照样用渲染要素，按整个区划过滤，不当成点在遮罩上', () => {
    // 屏幕上 y 小于 10 的地方是天空，只打地面的拾取打不中
    const { view } = scopedView(
      [
        shaped(LCTL, 'a', line([0.3, 0.1], [0.7, 0.1])),
        shaped(DLTB, 'b', rect(0.4, 0.4, 0.6, 0.6)),
        shaped(DLTB, 'c', rect(1.2, 0.4, 1.4, 0.6))
      ],
      '3d'
    );
    const sky = {
      ...view,
      pick: (point: ScreenPoint): PickResult => (point.y < 10 ? { kind: 'miss' } : view.pick(point))
    };

    const [lineTask] = planIdentify([LCTL], { x: 50, y: 12 }, 16, sky, SCOPE) ?? [];
    expect(candidateSummary(lineTask)).toStrictEqual([['a', 2]]);

    const tasks = planBox([DLTB], { from: { x: 20, y: 0 }, to: { x: 160, y: 60 } }, 16, sky, SCOPE);
    expect(tasks?.[0]?.kind === 'rendered' && tasks[0].candidates.map(({ guid: id }) => id)).toStrictEqual([
      guid('b')
    ]);
    // 角点都打得中、框整个在区划外时照旧不识别
    expect(planBox([DLTB], { from: { x: 120, y: 20 }, to: { x: 160, y: 60 } }, 16, sky, SCOPE)).toBeNull();
  });
});

describe('planBox 卷帘分侧裁剪', () => {
  const DLTB_2025 = targetOf('bgdc_dltb', 2025);
  const DLTB_2023 = targetOf('bgdc_dltb', 2023);
  const swipe = {
    dividerX: 100,
    sideOf: (_code: string, year: number) => (year === 2025 ? ('right' as const) : ('left' as const))
  };

  it('clipBoxToSwipe 按所属一侧裁剪屏幕框，完全落在另一侧时返回 null', () => {
    const straddle: ScreenBox = { from: { x: 150, y: 80 }, to: { x: 50, y: 20 } };
    expect(clipBoxToSwipe(straddle, 'both', 100)).toBe(straddle);
    expect(clipBoxToSwipe(straddle, 'left', 100)).toStrictEqual({ from: { x: 50, y: 20 }, to: { x: 100, y: 80 } });
    expect(clipBoxToSwipe(straddle, 'right', 100)).toStrictEqual({ from: { x: 100, y: 20 }, to: { x: 150, y: 80 } });
    expect(clipBoxToSwipe({ from: { x: 10, y: 10 }, to: { x: 80, y: 50 } }, 'right', 100)).toBeNull();
    expect(clipBoxToSwipe({ from: { x: 120, y: 10 }, to: { x: 180, y: 50 } }, 'left', 100)).toBeNull();
  });

  it('左半屏拉框跳过只画在右侧的顶层年份，命中左侧年份；跨分隔条时各侧只查各自半框', () => {
    const features = [
      rendered(DLTB_2025.sourceId, { guid: guid('a') }, 0),
      rendered(DLTB_2023.sourceId, { guid: guid('b') }, 0)
    ];
    const leftOnly = { from: { x: 20, y: 10 }, to: { x: 80, y: 60 } };
    const { view: leftView, queries: leftQueries } = fakeView(features);
    const leftTasks = planBox([DLTB_2025, DLTB_2023], leftOnly, 15, leftView, null, undefined, swipe);

    expect(leftTasks).toHaveLength(1);
    expect(leftTasks?.[0]?.target.year).toBe(2023);
    expect(leftQueries).toStrictEqual([[leftOnly, { sources: [DLTB_2023.sourceId], withGeometry: false }]]);

    // 跨分隔条拉框且右侧无命中时：先只查右侧半框，再只查左侧半框
    const straddle = { from: { x: 60, y: 10 }, to: { x: 140, y: 60 } };
    const { view: crossView, queries: crossQueries } = fakeView([rendered(DLTB_2023.sourceId, { guid: guid('b') }, 0)]);
    const crossTasks = planBox([DLTB_2025, DLTB_2023], straddle, 15, crossView, null, undefined, swipe);

    expect(crossTasks?.[0]?.target.year).toBe(2023);
    expect(crossQueries).toStrictEqual([
      [{ from: { x: 100, y: 10 }, to: { x: 140, y: 60 } }, { sources: [DLTB_2025.sourceId], withGeometry: false }],
      [{ from: { x: 60, y: 10 }, to: { x: 100, y: 60 } }, { sources: [DLTB_2023.sourceId], withGeometry: false }]
    ]);
  });

  it('planIdentify 在分隔条附近单击时，线/点容差框与后端查询范围均按所属半屏裁剪，不越过分隔条命中另一侧', () => {
    const hydl2025 = targetOf('csxhjctb_hydl', 2025);
    const clickRight = { x: 103, y: 50 };
    const { view, queries } = fakeView([]);
    // 12 级走后端识别，容差为 8px，原本 x 为 [95, 111]，卷帘右半屏应裁剪到 [100, 111]
    const tasks = planIdentify(
      [hydl2025],
      clickRight,
      12,
      view,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      swipe
    );

    const clippedBox = { from: { x: 100, y: 42 }, to: { x: 111, y: 58 } };
    expect(queries).toStrictEqual([[clippedBox, { sources: [hydl2025.sourceId], withGeometry: true }]]);
    expect(tasks).toStrictEqual([
      { kind: 'server', target: hydl2025, geometry: screenBoxPolygon(clippedBox, picker().pick) }
    ]);
  });
});
