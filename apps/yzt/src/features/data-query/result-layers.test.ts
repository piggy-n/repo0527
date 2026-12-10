// @vitest-environment node
import type { VectorSourceSpecification } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import type { Resource } from '@/shared/resource-catalog/catalog';
import type { QueryRequest } from './api';
import {
  featureCollection,
  type PreviewLayer,
  type PreviewStyleOf,
  mvtTiles,
  PREVIEW_GROUP,
  previewGroup,
  nextResultColor,
  queryTileBase,
  RESULT_COLORS,
  RESULT_GROUP,
  resultGroup
} from './result-layers';

const BASE = queryTileBase('/backend', 'http://localhost:5173');
const RED = RESULT_COLORS[0];
const TOWN_RESOURCE: Resource = { code: 'bgdc_czcdyd', name: '城镇村等用地', geometry: 'fill', years: [2025], categoryId: 'c', index: 0 };
const SCHOOL_POINTS: PreviewLayer = { key: 'csxhjctb_xxp_2022', shape: 'point', resource: undefined, year: 2022 };
const TOWN: PreviewLayer = { key: 'bgdc_czcdyd_2025', shape: 'polygon', resource: TOWN_RESOURCE, year: 2025 };
const VILLAGES: PreviewLayer = { key: 'bgdc_cjdcq_2024', shape: 'polygon', minzoom: 8, resource: undefined, year: 2024 };

function vectorSource(group: ReturnType<typeof previewGroup>, id: string): VectorSourceSpecification {
  return group.sources[id] as VectorSourceSpecification;
}

const tilesQuery = (source: VectorSourceSpecification) => new URL(source.tiles?.[0] ?? '').searchParams;

describe('MVT 地址', () => {
  it('同源的 /backend 换成绝对地址；条件做 URL 编码，瓦片坐标的占位符原样保留', () => {
    expect(BASE).toBe('http://localhost:5173/backend/api/query/mvt');
    const [tiles] = mvtTiles(BASE, 'bgdc_czcdyd_2025', '320100', "CZCLX IN ('201','201A')");
    expect(tiles).toBe(
      'http://localhost:5173/backend/api/query/mvt?layerCode=bgdc_czcdyd_2025&xzqdm=320100' +
        '&conditions=CZCLX+IN+%28%27201%27%2C%27201A%27%29&z={z}&x={x}&y={y}'
    );
    expect(new URL(tiles ?? '').searchParams.get('conditions')).toBe("CZCLX IN ('201','201A')");
  });
});

describe('previewGroup', () => {
  it('没有图层时是空分组', () => {
    expect(previewGroup([], BASE)).toStrictEqual({ sources: {}, layers: [] });
  });

  it('每个图层一个数据源：点层只画灰点，其余画填充和边线；全省、不带条件，瓦片里的图层名就是表名', () => {
    const group = previewGroup([SCHOOL_POINTS, TOWN], BASE);
    expect(group.layers.map(({ id, type }) => [id, type])).toStrictEqual([
      [`${PREVIEW_GROUP}-bgdc_czcdyd_2025-fill`, 'fill'],
      [`${PREVIEW_GROUP}-bgdc_czcdyd_2025-line`, 'line'],
      [`${PREVIEW_GROUP}-csxhjctb_xxp_2022-point`, 'circle']
    ]);
    expect(
      group.layers.every(
        layer => 'source-layer' in layer && layer['source-layer'] === layer.source.slice(PREVIEW_GROUP.length + 1)
      )
    ).toBe(true);
    const query = tilesQuery(vectorSource(group, `${PREVIEW_GROUP}-bgdc_czcdyd_2025`));
    expect([query.get('layerCode'), query.get('xzqdm'), query.get('conditions')]).toStrictEqual([
      'bgdc_czcdyd_2025',
      '320000',
      ''
    ]);
  });

  it('列表最上面的图层画在最上面（分组里排在最后）', () => {
    const group = previewGroup([TOWN, SCHOOL_POINTS], BASE);
    expect(group.layers.at(-1)?.id).toBe(`${PREVIEW_GROUP}-bgdc_czcdyd_2025-line`);
  });

  it('页面给了默认符号的用它（ID 用预览分组的），给不出或目录里没有的画灰色', () => {
    const asked: [string, number, string][] = [];
    const styleOf: PreviewStyleOf = (resource, year, id) => {
      asked.push([resource.code, year, id]);
      return {
        source: { type: 'vector', tiles: ['http://x/{z}/{x}/{y}.pbf'] },
        layers: [{ id, type: 'fill', source: id, 'source-layer': 'bgdc_czcdyd_2025', paint: { 'fill-color': '#FF0000' } }],
        images: {}
      };
    };
    const group = previewGroup([SCHOOL_POINTS, TOWN], BASE, styleOf);
    const town = `${PREVIEW_GROUP}-bgdc_czcdyd_2025`;
    expect(asked).toStrictEqual([['bgdc_czcdyd', 2025, town]]);
    expect(group.layers.map(({ id }) => id)).toStrictEqual([town, `${PREVIEW_GROUP}-csxhjctb_xxp_2022-point`]);
    expect(vectorSource(group, town).tiles).toStrictEqual(['http://x/{z}/{x}/{y}.pbf']);
    expect(previewGroup([TOWN], BASE, () => null).layers.map(({ type }) => type)).toStrictEqual(['fill', 'line']);
  });

  it('资源目录写了最小显示级别的，数据源从那一级起；没写的从 3 级起', () => {
    const group = previewGroup([VILLAGES, TOWN], BASE);
    expect(vectorSource(group, `${PREVIEW_GROUP}-bgdc_cjdcq_2024`).minzoom).toBe(8);
    expect(vectorSource(group, `${PREVIEW_GROUP}-bgdc_czcdyd_2025`).minzoom).toBe(3);
  });
});

describe('nextResultColor', () => {
  it('取没用过的里排第一的；都用过时按个数轮回', () => {
    expect(nextResultColor([])).toBe(RESULT_COLORS[0]);
    expect(nextResultColor([RESULT_COLORS[0], RESULT_COLORS[2]])).toBe(RESULT_COLORS[1]);
    expect(nextResultColor([...RESULT_COLORS])).toBe(RESULT_COLORS[0]);
    expect(nextResultColor([...RESULT_COLORS, RESULT_COLORS[0]])).toBe(RESULT_COLORS[1]);
  });
});

describe('resultGroup', () => {
  const attribute: QueryRequest = {
    kind: 'attribute',
    layerCode: 'bgdc_czcdyd_2025',
    xzqdm: '320100',
    conditions: "CZCLX IN ('201')"
  };
  const geometry: QueryRequest = {
    kind: 'geometry',
    layerCode: 'csxhjctb_xxp_2022',
    geometry: '{}',
    bounds: [0, 0, 1, 1],
    conditions: ''
  };
  const points = featureCollection([{ guid: 'a', geom: { type: 'Point', coordinates: [118, 32] } }]);

  it('属性类按查询的区划和条件出 MVT；面层画边线', () => {
    const group = resultGroup([{ ...TOWN, request: attribute, color: RED }], [null], BASE);
    expect(group.layers.map(({ id }) => id)).toStrictEqual([`${RESULT_GROUP}-bgdc_czcdyd_2025-line`]);
    const query = tilesQuery(vectorSource(group, `${RESULT_GROUP}-bgdc_czcdyd_2025`));
    expect([query.get('layerCode'), query.get('xzqdm'), query.get('conditions')]).toStrictEqual([
      'bgdc_czcdyd_2025',
      '320100',
      "CZCLX IN ('201')"
    ]);
  });

  it('空间类等命中的要素到了才出图层，点、线、面都画；没有命中时没有图层', () => {
    expect(resultGroup([{ ...SCHOOL_POINTS, request: geometry, color: RED }], [null], BASE).layers).toStrictEqual([]);
    const empty = resultGroup([{ ...SCHOOL_POINTS, request: geometry, color: RED }], [featureCollection([])], BASE);
    expect(empty).toStrictEqual({ sources: {}, layers: [] });

    const group = resultGroup([{ ...SCHOOL_POINTS, request: geometry, color: RED }], [points], BASE);
    expect(group.sources[`${RESULT_GROUP}-csxhjctb_xxp_2022`]).toStrictEqual({ type: 'geojson', data: points });
    expect(group.layers.map(({ id }) => id)).toStrictEqual([
      `${RESULT_GROUP}-csxhjctb_xxp_2022-line`,
      `${RESULT_GROUP}-csxhjctb_xxp_2022-point`
    ]);
    expect(group.layers.some(layer => 'source-layer' in layer)).toBe(false);
  });

  it('几个图层各一个数据源，列表最上面的画在最上面', () => {
    const group = resultGroup(
      [
        { ...SCHOOL_POINTS, request: geometry, color: RED },
        { ...TOWN, request: attribute, color: RED }
      ],
      [points, null],
      BASE
    );
    expect(Object.keys(group.sources)).toStrictEqual([
      `${RESULT_GROUP}-bgdc_czcdyd_2025`,
      `${RESULT_GROUP}-csxhjctb_xxp_2022`
    ]);
    expect(group.layers.at(-1)?.id).toBe(`${RESULT_GROUP}-csxhjctb_xxp_2022-point`);
  });

  it('各用自己的颜色；当前对象画在最上面，线粗一些', () => {
    const blue = RESULT_COLORS[1];
    const layers = [
      { ...SCHOOL_POINTS, request: geometry, color: RED },
      { ...TOWN, request: attribute, color: blue }
    ];
    const group = resultGroup(layers, [points, null], BASE, 'bgdc_czcdyd_2025');
    expect(group.layers.map(layer => [layer.id, layer.paint])).toStrictEqual([
      [`${RESULT_GROUP}-csxhjctb_xxp_2022-line`, { 'line-color': RED, 'line-width': 2, 'line-opacity': 0.85 }],
      [
        `${RESULT_GROUP}-csxhjctb_xxp_2022-point`,
        { 'circle-radius': 5, 'circle-color': RED, 'circle-stroke-width': 2, 'circle-stroke-color': '#FFFFFF' }
      ],
      [`${RESULT_GROUP}-bgdc_czcdyd_2025-line`, { 'line-color': blue, 'line-width': 3, 'line-opacity': 0.85 }]
    ]);
  });

  it('没有查询时是空分组', () => {
    expect(resultGroup([], [], BASE)).toStrictEqual({ sources: {}, layers: [] });
  });
});
