import type { LayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import { type CameraState, MapLibreView, MapSession, type StyleGroup } from '@mx/map-core';
import { drawGroup, polygonOf } from '@mx/map-tools';
import type { FeatureCollection } from 'geojson';
import { Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import type { QueryRequest, ResultFeatures } from '@/features/data-query/api';
import {
  QUERY_LABELS_GROUP,
  type QueryLabelEntry,
  queryLabelsGroup,
  queryLabelTargets,
  querySelectionLabelsGroup,
  SELECTION_LABELS_GROUP
} from '@/features/data-query/query-labels';
import { newEntry } from '@/features/data-query/query-layers';
import { pickQueryResults, queryPickTargets } from '@/features/data-query/query-pick';
import {
  featureCollection,
  type MapLayer,
  RESULT_COLORS,
  RESULT_GROUP,
  resultGroup
} from '@/features/data-query/result-layers';
import type { Resource } from '@/shared/resource-catalog/catalog';

// 数据查询的空间结果和画的范围放在真实 MapLibre 上：分组推导出来的图层能画出要素、没有报错。
// 放在 app 里：要用原生地图等渲染完成、查画出的要素，只有 app 和 MapLibre 适配器能导入 maplibre-gl

const WAIT_TIMEOUT = 10_000;
const CAMERA: CameraState = { center: [118.8, 32.05], zoom: 10, bearing: 0, pitch: 0 };
const SCHOOL_POINTS: MapLayer = { key: 'csxhjctb_xxp_2022', shape: 'point' };
const PARCELS: MapLayer = { key: 'bgdc_dltb_2022', shape: 'polygon' };

const RECTANGLE = polygonOf([
  [118.7, 32.1],
  [118.9, 32.1],
  [118.9, 31.98],
  [118.7, 31.98]
]);

const geometryRequest = (layerCode: string): QueryRequest => ({
  kind: 'geometry',
  layerCode,
  geometry: JSON.stringify(RECTANGLE),
  bounds: [118.7, 31.98, 118.9, 32.1],
  conditions: ''
});

const withoutSourceLayer = (group: StyleGroup): StyleGroup => ({
  sources: group.sources,
  layers: group.layers.map(
    layer => Object.fromEntries(Object.entries(layer).filter(([key]) => key !== 'source-layer')) as LayerSpecification
  )
});

// 接口返回的形状：点层是点，地类图斑是面
const POINTS: ResultFeatures = [
  { guid: 'a', geom: { type: 'Point', coordinates: [118.75, 32.05] } },
  { guid: 'b', geom: { type: 'Point', coordinates: [118.85, 32.02] } }
];

const LINES: ResultFeatures = [
  {
    guid: 'd',
    geom: {
      type: 'LineString',
      coordinates: [
        [118.74, 32.04],
        [118.82, 32.04],
        [118.82, 32.08]
      ]
    }
  }
];

const AREAS: ResultFeatures = [
  {
    guid: 'c',
    geom: {
      type: 'Polygon',
      coordinates: [
        [
          [118.76, 32.03],
          [118.8, 32.03],
          [118.8, 32.06],
          [118.76, 32.06],
          [118.76, 32.03]
        ]
      ]
    }
  }
];

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${WAIT_TIMEOUT} ms 内没有等到${label}`)), WAIT_TIMEOUT);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// 下一次渲染完成；在触发变化之前调用
function nextRender(map: MapLibreMap, label: string): Promise<void> {
  let settle: (() => void) | undefined;
  const settled = new Promise<void>(resolve => {
    settle = () => resolve();
    map.once('idle', settle);
  });
  return withTimeout(settled, label).finally(() => {
    if (settle) {
      map.off('idle', settle);
    }
  });
}

function setup(camera: CameraState = CAMERA, groups: readonly string[] = [RESULT_GROUP, 'draw']) {
  const container = document.body.appendChild(document.createElement('div'));
  container.style.width = '800px';
  container.style.height = '600px';
  const session = new MapSession({ groups, camera });
  const errors: unknown[] = [];
  let created: MapLibreMap | undefined;
  const view = new MapLibreView({
    session,
    container,
    createMap: options => (created = new MapLibreMap(options)),
    onError: error => errors.push(error)
  });
  if (!created) {
    throw new Error('地图没有创建');
  }
  const map = created;
  return {
    session,
    view,
    map,
    errors,
    [Symbol.dispose]() {
      view[Symbol.dispose]();
      session[Symbol.dispose]();
      container.remove();
    }
  };
}

const renderedCount = (map: MapLibreMap, layer: string) => map.queryRenderedFeatures({ layers: [layer] }).length;

describe('数据查询的结果与画的范围', () => {
  it('空间查询命中的点画成红点，画的矩形画出填充和边线', async () => {
    using ctx = setup();
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');

    const rendered = nextRender(map, '结果渲染完成');
    session.style.setGroups({
      [RESULT_GROUP]: resultGroup(
        [{ ...SCHOOL_POINTS, request: geometryRequest(SCHOOL_POINTS.key), color: RESULT_COLORS[0] }],
        [featureCollection(POINTS)],
        ''
      ),
      draw: drawGroup({ kind: 'rectangle', polygon: RECTANGLE, pixelSize: 0.001 }, null)
    });
    await rendered;

    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.view.state).toBe('ready');
    expect(renderedCount(map, `${RESULT_GROUP}-${SCHOOL_POINTS.key}-point`)).toBe(2);
    expect(renderedCount(map, `${RESULT_GROUP}-${SCHOOL_POINTS.key}-fill`)).toBe(0);
    expect(renderedCount(map, `${RESULT_GROUP}-${SCHOOL_POINTS.key}-line`)).toBe(0);
    expect(renderedCount(map, 'draw-fill')).toBeGreaterThan(0);
    expect(renderedCount(map, 'draw-line-completed')).toBeGreaterThan(0);
  });

  it('命中的面画出半透明填充和边线，不画成点', async () => {
    using ctx = setup();
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');

    const rendered = nextRender(map, '结果渲染完成');
    session.style.setGroup(
      RESULT_GROUP,
      resultGroup(
        [{ ...PARCELS, request: geometryRequest(PARCELS.key), color: RESULT_COLORS[0] }],
        [featureCollection(AREAS)],
        ''
      )
    );
    await rendered;

    expect(ctx.errors).toStrictEqual([]);
    expect(renderedCount(map, `${RESULT_GROUP}-${PARCELS.key}-fill`)).toBeGreaterThan(0);
    expect(renderedCount(map, `${RESULT_GROUP}-${PARCELS.key}-line`)).toBeGreaterThan(0);
    expect(renderedCount(map, `${RESULT_GROUP}-${PARCELS.key}-point`)).toBe(0);
  });

  it('命中的线只画边线，不被面填充图层误填充', async () => {
    using ctx = setup();
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');

    const rendered = nextRender(map, '结果渲染完成');
    session.style.setGroup(
      RESULT_GROUP,
      resultGroup(
        [{ ...PARCELS, request: geometryRequest(PARCELS.key), color: RESULT_COLORS[0] }],
        [featureCollection(LINES)],
        ''
      )
    );
    await rendered;

    expect(ctx.errors).toStrictEqual([]);
    expect(renderedCount(map, `${RESULT_GROUP}-${PARCELS.key}-line`)).toBeGreaterThan(0);
    expect(renderedCount(map, `${RESULT_GROUP}-${PARCELS.key}-fill`)).toBe(0);
    expect(renderedCount(map, `${RESULT_GROUP}-${PARCELS.key}-point`)).toBe(0);
  });

  it('属性查询结果开启标注与定位加强标注：MapLibre 正常渲染文字并过滤 -9999，加强标注替换原标注', async () => {
    const center: [number, number] = [118.8, 32.05];
    using ctx = setup(
      { center, zoom: 16, bearing: 0, pitch: 0 },
      [RESULT_GROUP, QUERY_LABELS_GROUP, SELECTION_LABELS_GROUP]
    );
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');

    const schoolResource: Resource = {
      code: 'csxhjctb_xxp',
      name: '学校点层',
      geometry: 'circle',
      years: [2022],
      categoryId: '测试',
      index: 0
    };
    const entry = { ...newEntry('csxhjctb_xxp', 2022), color: RESULT_COLORS[0] };
    const guidA = '1'.repeat(32);
    const guidB = '2'.repeat(32);
    const guidPlaceholder = '3'.repeat(32);
    const sourceId = `${RESULT_GROUP}-${entry.key}`;
    const data: FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { guid: guidA, name: '琅琊路小学' }, geometry: { type: 'Point', coordinates: [118.797, 32.05] } },
        { type: 'Feature', properties: { guid: guidB, name: '拉萨路小学' }, geometry: { type: 'Point', coordinates: [118.803, 32.05] } },
        { type: 'Feature', properties: { guid: guidPlaceholder, name: '-9999' }, geometry: { type: 'Point', coordinates: [118.8, 32.052] } }
      ]
    };
    const run = {
      key: entry.key,
      code: entry.code,
      year: entry.year,
      resourceName: schoolResource.name,
      source: 'query' as const,
      label: '学校点层 2022',
      fileName: '学校点层-2022',
      shape: 'point' as const,
      request: { kind: 'attribute' as const, layerCode: entry.key, xzqdm: '320100', conditions: '' },
      color: entry.color,
      summary: { scope: { option: 'region' as const, text: '南京市' }, match: 'AND' as const, clauses: [] }
    };
    const labels = new Map<string, QueryLabelEntry>([[entry.key, { labeled: true, override: {} }]]);
    const targets = queryLabelTargets({
      entries: [entry],
      runs: [run],
      currentKey: entry.key,
      resourceOf: code => (code === schoolResource.code ? schoolResource : undefined),
      labels
    });
    const emphasis = { key: entry.key, guid: guidA };
    const resultDerived = resultGroup([run], [null], 'http://localhost/backend/api/query/mvt', entry.key);
    const resultWithGeoJson: StyleGroup = {
      sources: { [sourceId]: { type: 'geojson', data } },
      layers: withoutSourceLayer(resultDerived).layers
    };

    const rendered = nextRender(map, '标注渲染完成');
    session.style.setGroups({
      [RESULT_GROUP]: resultWithGeoJson,
      [QUERY_LABELS_GROUP]: withoutSourceLayer(queryLabelsGroup(targets, emphasis)),
      [SELECTION_LABELS_GROUP]: withoutSourceLayer(querySelectionLabelsGroup(targets, emphasis))
    });
    await rendered;

    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.view.state).toBe('ready');
    // 普通标注层含拉萨路小学与过滤为空的占位点，不含已加强的琅琊路小学；加强层只画琅琊路小学
    const normalGuids = map
      .queryRenderedFeatures({ layers: [`${QUERY_LABELS_GROUP}-${entry.key}`] })
      .map(feature => String(feature.properties?.guid));
    const emphasisGuids = map
      .queryRenderedFeatures({ layers: [`${SELECTION_LABELS_GROUP}-${entry.key}`] })
      .map(feature => String(feature.properties?.guid));
    expect(normalGuids).toContain(guidB);
    expect(normalGuids).not.toContain(guidA);
    expect(emphasisGuids).toContain(guidA);
    expect(emphasisGuids).not.toContain(guidB);
  });

  it('真实 MapLibre 上点选查询结果层：多图层重叠按优先级返回候选列表，点击空白无命中', async () => {
    using ctx = setup(CAMERA, [RESULT_GROUP]);
    const { session, map, view } = ctx;
    await nextRender(map, '首次渲染完成');
    const guidPolygon = '4'.repeat(32);
    const guidPoint = '5'.repeat(32);
    const parcelResource: Resource = {
      code: 'bgdc_dltb',
      name: '地类图斑',
      geometry: 'fill',
      years: [2022],
      categoryId: '测试',
      index: 0
    };
    const schoolResource: Resource = {
      code: 'csxhjctb_xxp',
      name: '学校点层',
      geometry: 'circle',
      years: [2022],
      categoryId: '测试',
      index: 1
    };
    const parcelRun = {
      key: PARCELS.key,
      code: parcelResource.code,
      year: 2022,
      resourceName: parcelResource.name,
      source: 'query' as const,
      label: '地类图斑 2022',
      fileName: '地类图斑-2022',
      shape: 'polygon' as const,
      request: geometryRequest(PARCELS.key),
      color: RESULT_COLORS[0],
      summary: { scope: { option: 'rectangle' as const, text: '框选区域' }, match: 'AND' as const, clauses: [] }
    };
    const schoolRun = {
      key: SCHOOL_POINTS.key,
      code: schoolResource.code,
      year: 2022,
      resourceName: schoolResource.name,
      source: 'query' as const,
      label: '学校点层 2022',
      fileName: '学校点层-2022',
      shape: 'point' as const,
      request: geometryRequest(SCHOOL_POINTS.key),
      color: RESULT_COLORS[1],
      summary: { scope: { option: 'rectangle' as const, text: '框选区域' }, match: 'AND' as const, clauses: [] }
    };
    const parcelFeatures: ResultFeatures = [
      {
        guid: guidPolygon,
        geom: {
          type: 'Polygon',
          coordinates: [
            [
              [118.78, 32.03],
              [118.82, 32.03],
              [118.82, 32.07],
              [118.78, 32.07],
              [118.78, 32.03]
            ]
          ]
        }
      }
    ];
    const schoolFeatures: ResultFeatures = [
      { guid: guidPoint, geom: { type: 'Point', coordinates: [118.8, 32.05] } }
    ];

    const rendered = nextRender(map, '重叠结果层渲染完成');
    session.style.setGroups({
      [RESULT_GROUP]: resultGroup(
        [parcelRun, schoolRun],
        [featureCollection(parcelFeatures), featureCollection(schoolFeatures)],
        'http://localhost/backend/api/query/mvt',
        schoolRun.key
      )
    });
    await rendered;

    const targets = queryPickTargets([parcelRun, schoolRun], schoolRun.key, code =>
      code === parcelResource.code ? parcelResource : code === schoolResource.code ? schoolResource : undefined
    );
    const center = map.project([118.8, 32.05]);
    const hits = pickQueryResults({ x: center.x, y: center.y }, view, targets);
    expect(hits.map(item => ({ layerCode: item.layerCode, guid: item.guid }))).toStrictEqual([
      { layerCode: schoolRun.key, guid: guidPoint },
      { layerCode: parcelRun.key, guid: guidPolygon }
    ]);

    const blank = map.project([118.6, 31.8]);
    expect(pickQueryResults({ x: blank.x, y: blank.y }, view, targets)).toStrictEqual([]);
  });
});
