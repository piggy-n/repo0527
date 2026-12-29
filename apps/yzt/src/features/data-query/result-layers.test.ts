// @vitest-environment node
import type { VectorSourceSpecification } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import type { QueryRequest } from './api';
import {
  featureCollection,
  type PreviewLayer,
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
const [FIRST, SECOND] = RESULT_COLORS;
const SCHOOL_POINTS: PreviewLayer = { key: 'csxhjctb_xxp_2022', shape: 'point', color: FIRST };
const TOWN: PreviewLayer = { key: 'bgdc_czcdyd_2025', shape: 'polygon', color: SECOND };
const VILLAGES: PreviewLayer = { key: 'bgdc_cjdcq_2024', shape: 'polygon', minzoom: 8, color: FIRST };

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

  it('用对象的颜色画浅的：面是浅填充加细边线，点是半透明的小点', () => {
    const group = previewGroup([SCHOOL_POINTS, TOWN], BASE);
    expect(group.layers.map(({ id, paint }) => [id, paint])).toStrictEqual([
      [`${PREVIEW_GROUP}-bgdc_czcdyd_2025-fill`, { 'fill-color': SECOND, 'fill-opacity': 0.08 }],
      [`${PREVIEW_GROUP}-bgdc_czcdyd_2025-line`, {
          'line-color': SECOND,
          'line-width': 1,
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 8, 0.1, 13, 0.35]
        }],
      [
        `${PREVIEW_GROUP}-csxhjctb_xxp_2022-point`,
        {
          'circle-radius': 4,
          'circle-color': FIRST,
          'circle-opacity': 0.15,
          'circle-stroke-width': 1,
          'circle-stroke-color': FIRST,
          'circle-stroke-opacity': 0.5
        }
      ]
    ]);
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

  it('8 个内置对象色彼此唯一，且不包含系统蓝、边界蓝与高亮红', () => {
    expect(new Set(RESULT_COLORS).size).toBe(8);
    const upper = new Set(RESULT_COLORS.map(color => color.toUpperCase()));
    for (const reserved of ['#1677FF', '#2F54EB', '#597EF7', '#F5222D']) {
      expect(upper.has(reserved)).toBe(false);
    }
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

  it('属性类按查询的区划和条件出 MVT；面层画半透明填充与边线，填充仅匹配面几何', () => {
    const group = resultGroup([{ ...TOWN, request: attribute, color: FIRST }], [null], BASE);
    expect(group.layers.map(({ id, type }) => [id, type])).toStrictEqual([
      [`${RESULT_GROUP}-bgdc_czcdyd_2025-fill`, 'fill'],
      [`${RESULT_GROUP}-bgdc_czcdyd_2025-line`, 'line']
    ]);
    const [fill] = group.layers;
    expect(fill && 'filter' in fill ? fill.filter : null).toStrictEqual([
      'match',
      ['geometry-type'],
      ['Polygon', 'MultiPolygon'],
      true,
      false
    ]);
    const query = tilesQuery(vectorSource(group, `${RESULT_GROUP}-bgdc_czcdyd_2025`));
    expect([query.get('layerCode'), query.get('xzqdm'), query.get('conditions')]).toStrictEqual([
      'bgdc_czcdyd_2025',
      '320100',
      "CZCLX IN ('201')"
    ]);
  });

  it('空间类等命中的要素到了才出图层，点、线、面都画；没有命中时没有图层', () => {
    expect(resultGroup([{ ...SCHOOL_POINTS, request: geometry, color: FIRST }], [null], BASE).layers).toStrictEqual([]);
    const empty = resultGroup([{ ...SCHOOL_POINTS, request: geometry, color: FIRST }], [featureCollection([])], BASE);
    expect(empty).toStrictEqual({ sources: {}, layers: [] });

    const group = resultGroup([{ ...SCHOOL_POINTS, request: geometry, color: FIRST }], [points], BASE);
    expect(group.sources[`${RESULT_GROUP}-csxhjctb_xxp_2022`]).toStrictEqual({ type: 'geojson', data: points });
    expect(group.layers.map(({ id }) => id)).toStrictEqual([
      `${RESULT_GROUP}-csxhjctb_xxp_2022-fill`,
      `${RESULT_GROUP}-csxhjctb_xxp_2022-line`,
      `${RESULT_GROUP}-csxhjctb_xxp_2022-point`
    ]);
    expect(group.layers.some(layer => 'source-layer' in layer)).toBe(false);
  });

  it('几个图层各一个数据源，列表最上面的画在最上面', () => {
    const group = resultGroup(
      [
        { ...SCHOOL_POINTS, request: geometry, color: FIRST },
        { ...TOWN, request: attribute, color: FIRST }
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

  it('各用自己的颜色；当前对象画在最上面，面填充更深、线粗一些', () => {
    const second = RESULT_COLORS[1];
    const layers = [
      { ...SCHOOL_POINTS, request: geometry, color: FIRST },
      { ...TOWN, request: attribute, color: second }
    ];
    const group = resultGroup(layers, [points, null], BASE, 'bgdc_czcdyd_2025');
    expect(group.layers.map(layer => [layer.id, layer.paint])).toStrictEqual([
      [`${RESULT_GROUP}-csxhjctb_xxp_2022-fill`, { 'fill-color': FIRST, 'fill-opacity': 0.1 }],
      [`${RESULT_GROUP}-csxhjctb_xxp_2022-line`, { 'line-color': FIRST, 'line-width': 2 }],
      [
        `${RESULT_GROUP}-csxhjctb_xxp_2022-point`,
        { 'circle-radius': 5, 'circle-color': FIRST, 'circle-stroke-width': 2, 'circle-stroke-color': '#FFFFFF' }
      ],
      [`${RESULT_GROUP}-bgdc_czcdyd_2025-fill`, { 'fill-color': second, 'fill-opacity': 0.2 }],
      [`${RESULT_GROUP}-bgdc_czcdyd_2025-line`, { 'line-color': second, 'line-width': 3 }]
    ]);
  });

  it('没有查询时是空分组', () => {
    expect(resultGroup([], [], BASE)).toStrictEqual({ sources: {}, layers: [] });
  });
});
