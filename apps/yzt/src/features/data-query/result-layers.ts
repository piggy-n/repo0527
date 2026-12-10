import type {
  ExpressionSpecification,
  LayerSpecification,
  SourceSpecification
} from '@maplibre/maplibre-gl-style-spec';
import type { Feature, FeatureCollection } from 'geojson';
import type { StyleGroup, StyleImage, StyleImages } from '@mx/map-core';
import type { Resource } from '@/shared/resource-catalog/catalog';
import type { QueryRequest, ResultFeatures } from './api';

/** 查询对象的预览（全省、不带条件，现状底图的默认符号，ADR 0187）；压在注记下面，同旧页面 */
export const PREVIEW_GROUP = 'query-preview';
/** 查询结果：全省、行政区是带条件的 MVT，画的范围、shp 是命中的要素 */
export const RESULT_GROUP = 'query-result';

/** 全省的行政区划代码：没选范围时用 */
export const PROVINCE_CODE = '320000';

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

// 地图样式里的颜色是数据，不走 CSS 令牌；预览沿用旧页面的灰色，结果用现状底图点选的高亮色
const PREVIEW_COLOR = '#808080';
const PREVIEW_STROKE = '#C8C8C8';

/**
 * 结果的颜色：每个查询对象加入时按先后分一种，调顺序不变，移出后空出来给下一个；
 * 第一种是现状底图点选的高亮色，其余色相拉开，和预览的默认符号也分得开（用户 2026-12-09）
 */
export const RESULT_COLORS = [
  '#F5222D',
  '#1677FF',
  '#FA8C16',
  '#13A8A8',
  '#722ED1',
  '#52C41A',
  '#EB2F96',
  '#8B5A2B'
] as const;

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

function previewLayers(source: string, layer: MapLayer): LayerSpecification[] {
  const common = { source, 'source-layer': layer.key } as const;
  if (layer.shape === 'point') {
    return [
      {
        id: `${source}-point`,
        type: 'circle',
        ...common,
        filter: POINTS,
        paint: {
          'circle-radius': 4,
          'circle-color': PREVIEW_COLOR,
          'circle-opacity': 0.55,
          'circle-stroke-width': 1,
          'circle-stroke-color': PREVIEW_STROKE,
          'circle-stroke-opacity': 0.8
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
      paint: { 'fill-color': PREVIEW_COLOR, 'fill-opacity': 0.25 }
    },
    {
      id: `${source}-line`,
      type: 'line',
      ...common,
      filter: ['!', POINTS],
      paint: { 'line-color': PREVIEW_STROKE, 'line-width': 1, 'line-opacity': 0.45 }
    }
  ];
}

/** 预览的一个图层：资源和年份用来取现状底图的默认样子；目录里没有的资源为 undefined */
export interface PreviewLayer extends MapLayer {
  readonly resource: Resource | undefined;
  readonly year: number;
}

/** 一个图层的预览样子：数据源和从下到上的图层，ID 用给的 id */
export interface PreviewStyle {
  readonly source: SourceSpecification;
  readonly layers: readonly LayerSpecification[];
  readonly images: StyleImages;
}

/** 预览的样子由页面给出（现状底图的默认符号，ADR 0187）；为 null 时画灰色 */
export type PreviewStyleOf = (resource: Resource, year: number, id: string) => PreviewStyle | null;

/**
 * 预览：每个查询对象一个数据源，有默认符号的画默认符号，没有的点层画灰点、其余画灰色的填充和边线。layers 从上到下，
 * 分组里的图层从下往上排（后面的画在上面）；没有图层时为空分组
 */
export function previewGroup(
  layers: readonly PreviewLayer[],
  tileBase: string,
  styleOf: PreviewStyleOf = () => null
): StyleGroup {
  if (layers.length === 0) {
    return EMPTY_GROUP;
  }
  const sources: Record<string, SourceSpecification> = {};
  const styleLayers: LayerSpecification[] = [];
  const images: Record<string, StyleImage> = {};
  for (const layer of layers.toReversed()) {
    const source = `${PREVIEW_GROUP}-${layer.key}`;
    const styled = layer.resource ? styleOf(layer.resource, layer.year, source) : null;
    if (styled) {
      sources[source] = styled.source;
      styleLayers.push(...styled.layers);
      // 几个图层用到同一张图片时是同一个对象
      Object.assign(images, styled.images);
    } else {
      sources[source] = vectorSource(tileBase, layer, PROVINCE_CODE, '');
      styleLayers.push(...previewLayers(source, layer));
    }
  }
  return Object.keys(images).length > 0 ? { sources, layers: styleLayers, images } : { sources, layers: styleLayers };
}

// 结果的样式：面和线画边线，点画带白边的点，颜色是对象的；当前对象的线粗一些、点大一些；空间类的要素可能是点、线、面，都画
function resultLayers(
  source: string,
  sourceLayer: string | null,
  shape: LayerShape | 'mixed',
  color: string,
  current: boolean
): LayerSpecification[] {
  const common = { source, ...(sourceLayer !== null && { 'source-layer': sourceLayer }) };
  const line: LayerSpecification = {
    id: `${source}-line`,
    type: 'line',
    ...common,
    filter: ['!', POINTS],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': color, 'line-width': current ? 3 : 2, 'line-opacity': 0.85 }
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
    return [line, point];
  }
  return shape === 'point' ? [point] : [line];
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
