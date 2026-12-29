import type {
  ExpressionSpecification,
  LayerSpecification,
  SourceSpecification
} from '@maplibre/maplibre-gl-style-spec';
import type { Feature, FeatureCollection } from 'geojson';
import type { StyleGroup } from '@mx/map-core';
import type { QueryRequest, ResultFeatures } from './api';

/** 查询对象的预览（全省、不带条件，对象颜色的浅色，ADR 0188）；压在注记下面，同旧页面 */
export const PREVIEW_GROUP = 'query-preview';
/** 查询结果：全省、行政区是带条件的 MVT，画的范围、shp 是命中的要素 */
export const RESULT_GROUP = 'query-result';

/** 全省的行政区划代码：没选范围时用 */
export const PROVINCE_CODE = '320000';

/** 全省默认行政区划名称 */
export const PROVINCE_NAME = '江苏省';

/** 预览和结果的画法：点层画点，其余画面和线 */
export type LayerShape = 'point' | 'polygon';

/** 地图上的一个图层：表名、画法、最小显示级别（同资源目录，没有时用 MVT 的默认） */
export interface MapLayer {
  readonly key: string;
  readonly shape: LayerShape;
  readonly minzoom?: number;
}

/** 查询了的图层 */
export interface QueriedLayer extends MapLayer {
  readonly request: QueryRequest;
  /** 结果的颜色，见 RESULT_COLORS */
  readonly color: string;
}

const POINTS: ExpressionSpecification = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];
const POLYGONS: ExpressionSpecification = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];

/**
 * 查询对象的颜色（ADR 0188）：每个对象加入时按先后分一种，调顺序不变，移出后空出来给下一个；预览画浅的、结果画深的。
 * 地图样式里的颜色是数据，不走 CSS 令牌；避开系统主题/边界蓝与高亮红、品红，采用 1 青 1 绿加 6 组独立色系拉开区分度（用户 2026-12-25 确认方案 A）
 */
export const RESULT_COLORS = [
  '#13A8A8',
  '#F57C16',
  '#7E3AF2',
  '#52B81A',
  '#D4A806',
  '#8B5224',
  '#A83E98',
  '#66605B'
] as const;

/** 最多几个查询对象：一个对象一种颜色（ADR 0188） */
export const MAX_QUERY_OBJECTS = RESULT_COLORS.length;

/** 下一个对象的颜色：没用过的里排第一的；都用过时按个数轮回 */
export function nextResultColor(used: readonly string[]): string {
  const unused = RESULT_COLORS.find(color => !used.includes(color));
  return unused ?? RESULT_COLORS[used.length % RESULT_COLORS.length] ?? RESULT_COLORS[0];
}

const EMPTY_GROUP: StyleGroup = Object.freeze({ sources: Object.freeze({}), layers: Object.freeze([]) });

// MVT 的级别范围同旧页面；资源目录写了最小显示级别的（单张瓦片太大）从那一级起
const TILE_ZOOMS = { minzoom: 3, maxzoom: 18 } as const;

/** 查询瓦片的地址：同源的 /backend 换成绝对地址（MapLibre 在 Worker 里请求） */
export function queryTileBase(apiBaseUrl: string, origin: string): string {
  return new URL(`${apiBaseUrl}/api/query/mvt`, origin).href;
}

/** 带条件的 MVT 地址：条件做 URL 编码，瓦片坐标的占位符原样保留 */
export function mvtTiles(tileBase: string, layerCode: string, xzqdm: string, conditions: string): string[] {
  const query = new URLSearchParams({ layerCode, xzqdm, conditions });
  return [`${tileBase}?${query.toString()}&z={z}&x={x}&y={y}`];
}

function vectorSource(tileBase: string, layer: MapLayer, xzqdm: string, conditions: string): SourceSpecification {
  return {
    type: 'vector',
    tiles: mvtTiles(tileBase, layer.key, xzqdm, conditions),
    minzoom: Math.max(TILE_ZOOMS.minzoom, layer.minzoom ?? 0),
    maxzoom: TILE_ZOOMS.maxzoom
  };
}

// 预览的边线：全省看时图斑密，线压成一片，级别低时更淡
const PREVIEW_LINE_OPACITY: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 8, 0.1, 13, 0.35];

// 预览：对象的颜色画淡的，面是很浅的填充加细边线，点是半透明的小点，突出同色的结果（用户 2026-12-09 要更淡）（结果是同色的实线、实心点，ADR 0188）
function previewLayers(source: string, layer: PreviewLayer): LayerSpecification[] {
  const common = { source, 'source-layer': layer.key } as const;
  const { color } = layer;
  if (layer.shape === 'point') {
    return [
      {
        id: `${source}-point`,
        type: 'circle',
        ...common,
        filter: POINTS,
        paint: {
          'circle-radius': 4,
          'circle-color': color,
          'circle-opacity': 0.15,
          'circle-stroke-width': 1,
          'circle-stroke-color': color,
          'circle-stroke-opacity': 0.5
        }
      }
    ];
  }
  return [
    {
      id: `${source}-fill`,
      type: 'fill',
      ...common,
      filter: POLYGONS,
      paint: { 'fill-color': color, 'fill-opacity': 0.08 }
    },
    {
      id: `${source}-line`,
      type: 'line',
      ...common,
      filter: ['!', POINTS],
      paint: { 'line-color': color, 'line-width': 1, 'line-opacity': PREVIEW_LINE_OPACITY }
    }
  ];
}

/** 预览的一个图层：画法和对象的颜色 */
export interface PreviewLayer extends MapLayer {
  readonly color: string;
}

/**
 * 预览：每个查询对象一个数据源（全省、不带条件），用对象的颜色画浅的。layers 从上到下，
 * 分组里的图层从下往上排（后面的画在上面）；没有图层时为空分组
 */
export function previewGroup(layers: readonly PreviewLayer[], tileBase: string): StyleGroup {
  if (layers.length === 0) {
    return EMPTY_GROUP;
  }
  const sources: Record<string, SourceSpecification> = {};
  const styleLayers: LayerSpecification[] = [];
  for (const layer of layers.toReversed()) {
    const source = `${PREVIEW_GROUP}-${layer.key}`;
    sources[source] = vectorSource(tileBase, layer, PROVINCE_CODE, '');
    styleLayers.push(...previewLayers(source, layer));
  }
  return { sources, layers: styleLayers };
}

// 结果的面填充透明度：当前对象略深以突出焦点，非当前对象偏淡避免多资源叠加发脏或压盖底图地名
const RESULT_FILL_OPACITY = 0.1;
const RESULT_CURRENT_FILL_OPACITY = 0.2;

// 结果的样式：面画半透明填充加实线边，线画实线，点画带白边的实心点，颜色是对象的；
// 当前对象的填充更深、线粗一些、点大一些；空间类的要素可能是点、线、面，都画
function resultLayers(
  source: string,
  sourceLayer: string | null,
  shape: LayerShape | 'mixed',
  color: string,
  current: boolean
): LayerSpecification[] {
  const common = { source, ...(sourceLayer !== null && { 'source-layer': sourceLayer }) };
  const fill: LayerSpecification = {
    id: `${source}-fill`,
    type: 'fill',
    ...common,
    filter: POLYGONS,
    paint: { 'fill-color': color, 'fill-opacity': current ? RESULT_CURRENT_FILL_OPACITY : RESULT_FILL_OPACITY }
  };
  const line: LayerSpecification = {
    id: `${source}-line`,
    type: 'line',
    ...common,
    filter: ['!', POINTS],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': color, 'line-width': current ? 3 : 2 }
  };
  const point: LayerSpecification = {
    id: `${source}-point`,
    type: 'circle',
    ...common,
    filter: POINTS,
    paint: {
      'circle-radius': current ? 6 : 5,
      'circle-color': color,
      'circle-stroke-width': 2,
      'circle-stroke-color': '#FFFFFF'
    }
  };
  if (shape === 'mixed') {
    return [fill, line, point];
  }
  return shape === 'point' ? [point] : [fill, line];
}

/** 空间查询命中的要素转成 GeoJSON；属性放主键，用不到别的 */
export function featureCollection(features: ResultFeatures): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: features.map(({ guid, geom }): Feature => ({ type: 'Feature', properties: { guid }, geometry: geom }))
  };
}

/**
 * 结果分组：每个图层一个数据源，属性类按查询的条件出 MVT，空间类等命中的要素（features，顺序同 layers）到了才出图层。
 * layers 从上到下，分组里的图层从下往上排，当前对象（current）放到最上面；没有结果时为空分组
 */
export function resultGroup(
  layers: readonly QueriedLayer[],
  features: readonly (FeatureCollection | null)[],
  tileBase: string,
  current: string | null = null
): StyleGroup {
  const sources: Record<string, SourceSpecification> = {};
  const styleLayers: LayerSpecification[] = [];
  const bottomUp = [...layers.entries()].toReversed();
  const ordered = [
    ...bottomUp.filter(([, layer]) => layer.key !== current),
    ...bottomUp.filter(([, layer]) => layer.key === current)
  ];
  for (const [index, layer] of ordered) {
    const isCurrent = layer.key === current;
    const source = `${RESULT_GROUP}-${layer.key}`;
    const { request } = layer;
    const found = features[index] ?? null;
    if (request.kind === 'attribute') {
      sources[source] = vectorSource(tileBase, layer, request.xzqdm, request.conditions);
      styleLayers.push(...resultLayers(source, layer.key, layer.shape, layer.color, isCurrent));
    } else if (found !== null && found.features.length > 0) {
      sources[source] = { type: 'geojson', data: found };
      styleLayers.push(...resultLayers(source, null, 'mixed', layer.color, isCurrent));
    }
  }
  return styleLayers.length === 0 ? EMPTY_GROUP : { sources, layers: styleLayers };
}
