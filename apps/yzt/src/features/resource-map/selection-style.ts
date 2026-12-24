import type { ExpressionSpecification, LayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { Feature } from 'geojson';
import { type StyleGroup, SWIPE_METADATA_KEY } from '@mx/map-core';
import { FLASH_COLOR, HIGHLIGHT_COLOR, SELECTION_GROUP } from '@/shared/map/feature-detail/highlight';
import type { SwipeSide } from './resource-layers';
import type { ResourceLayerStyle } from './symbols';

export { SELECTION_GROUP };

const SOURCE = SELECTION_GROUP;

// 三维里拉伸的面的顶盖厚度（米）：压在楼顶上，不和墙、屋顶共面
const CAP_THICKNESS = 1.5;

const POLYGONS: ExpressionSpecification = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
// 面的描边和线
const OUTLINES: ExpressionSpecification = ['match', ['geometry-type'], ['Point', 'MultiPoint'], false, true];
const POINTS: ExpressionSpecification = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];
const LINE_LAYOUT = { 'line-join': 'round', 'line-cap': 'round' } as const;

type SymbolStyle = Extract<ResourceLayerStyle, { type: 'symbol' }>;

/**
 * 点按资源的形状高亮（ADR 0159）：给出这个高亮色下的样式，同资源点图层的形状、大小，描边换成高亮色、加宽；
 * 推导方用 resourceHighlightStyle 得出，样式图片是资源分组里的，资源不在地图上时推导方给 null，点退回红色圆点
 */
export type PointHighlightOf = (color: string) => SymbolStyle | null;

// 点：按资源的形状画；没有资源的样式时是红色圆点
function pointLayer(
  id: string,
  color: string,
  point: PointHighlightOf | null,
  common: Pick<LayerSpecification & { type: 'circle' }, 'source' | 'source-layer' | 'minzoom' | 'filter'>,
  radius: number
): LayerSpecification {
  const style = point?.(color);
  if (style) {
    return { id: `${id}-point`, type: 'symbol', ...common, layout: style.layout, paint: style.paint };
  }
  return {
    id: `${id}-circle`,
    type: 'circle',
    ...common,
    paint: {
      'circle-color': color,
      'circle-radius': radius,
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2
    }
  };
}

// 楼顶的顶盖：从楼高到楼高加 CAP_THICKNESS 米。地面的填充、描边是二维图层，在三维图层之后不做深度测试，
// 会整块盖在楼上、在墙上画出轮廓，所以有顶盖时不画它们
function capLayer(
  id: string,
  color: string,
  height: ExpressionSpecification,
  common: Pick<LayerSpecification & { type: 'fill-extrusion' }, 'source' | 'source-layer' | 'minzoom' | 'filter'>
): LayerSpecification {
  return {
    id: `${id}-cap`,
    type: 'fill-extrusion',
    ...common,
    paint: {
      'fill-extrusion-color': color,
      'fill-extrusion-base': height,
      'fill-extrusion-height': ['+', height, CAP_THICKNESS]
    }
  };
}

function detailLayers(
  color: string,
  point: PointHighlightOf | null,
  cap: ExpressionSpecification | null
): LayerSpecification[] {
  if (cap) {
    return [capLayer(SELECTION_GROUP, color, cap, { source: SOURCE, filter: POLYGONS })];
  }
  return [
    {
      id: `${SELECTION_GROUP}-fill`,
      type: 'fill',
      source: SOURCE,
      filter: POLYGONS,
      paint: { 'fill-color': color, 'fill-opacity': 0.12 }
    },
    {
      id: `${SELECTION_GROUP}-line`,
      type: 'line',
      source: SOURCE,
      filter: OUTLINES,
      layout: LINE_LAYOUT,
      paint: { 'line-color': color, 'line-width': 3 }
    },
    pointLayer(SELECTION_GROUP, color, point, { source: SOURCE, filter: POINTS }, 8)
  ];
}

/** 框选结果的批量高亮：画在资源的瓦片上，按 guid 过滤（ADR 0049 第 3 节） */
export interface BatchHighlight {
  /** 资源分组里的数据源；推导方要保证它此刻在资源分组里 */
  readonly sourceId: string;
  readonly sourceLayer: string;
  /** 同资源的最小显示级别 */
  readonly minzoom: number | undefined;
  /** 不重复 */
  readonly guids: readonly string[];
  /** 点资源按它的形状高亮（ADR 0159） */
  readonly point: PointHighlightOf | null;
  /** 三维里拉伸的面：楼高的表达式（按瓦片里的属性求），在楼顶画顶盖，不画地面的填充和描边；不是时为 null 或不写 */
  readonly cap?: ExpressionSpecification | null;
  /** 卷帘时高亮所属的一侧（ADR 0195）：只在一侧画时附加分侧标记，不越过分隔条 */
  readonly side?: SwipeSide;
}

function batchLayers({ sourceId, sourceLayer, minzoom, guids, point, cap }: BatchHighlight): LayerSpecification[] {
  // match 的取值表按哈希查找，几千个 guid 也不逐个比较
  const listed: ExpressionSpecification = ['match', ['get', 'guid'], [...guids], true, false];
  const common = { source: sourceId, 'source-layer': sourceLayer, ...(minzoom === undefined ? {} : { minzoom }) };
  const id = `${SELECTION_GROUP}-batch`;
  if (cap) {
    return [capLayer(id, HIGHLIGHT_COLOR, cap, { ...common, filter: ['all', POLYGONS, listed] })];
  }
  return [
    {
      id: `${id}-fill`,
      type: 'fill',
      ...common,
      filter: ['all', POLYGONS, listed],
      paint: { 'fill-color': HIGHLIGHT_COLOR, 'fill-opacity': 0.12 }
    },
    {
      id: `${id}-line`,
      type: 'line',
      ...common,
      filter: ['all', OUTLINES, listed],
      layout: LINE_LAYOUT,
      paint: { 'line-color': HIGHLIGHT_COLOR, 'line-width': 2 }
    },
    pointLayer(id, HIGHLIGHT_COLOR, point, { ...common, filter: ['all', POINTS, listed] }, 6)
  ];
}

/** 详情里选中的要素 */
export interface SelectedHighlight {
  /**
   * 完整几何和要素的属性（点选时取自瓦片：点按资源的分类取形状、大小，和资源的点图层用同一套表达式），原样交给数据源；
   * 调用方只在选中的要素、详情变化时换新对象，拖透明度、预览颜色时数据源不重发（ADR 0022）
   */
  readonly feature: Feature;
  /** 点资源按它的形状高亮（ADR 0159） */
  readonly point: PointHighlightOf | null;
  /** 三维里拉伸的面：楼高的表达式（按要素的属性求），在楼顶画顶盖，不画地面的填充和描边；不是时为 null 或不写 */
  readonly cap?: ExpressionSpecification | null;
  /** 卷帘时高亮所属的一侧（ADR 0195）：只在一侧画时附加分侧标记，不越过分隔条 */
  readonly side?: SwipeSide;
}

function withSwipeSide(layers: readonly LayerSpecification[], side: SwipeSide | undefined): LayerSpecification[] {
  if (!side || side === 'both') {
    return [...layers];
  }
  const metadata = { [SWIPE_METADATA_KEY]: side };
  return layers.map(layer => ({ ...layer, metadata }));
}

/**
 * 推导 selection 分组：选中要素的完整几何（没选中、加载中、查不到详情时没有），框选结果的批量高亮画在它下面；
 * 都没有时是空分组。三维里拉伸的面选中、框选都只画楼顶的顶盖（fill-extrusion）
 */
export function selectionGroup(
  selected: SelectedHighlight | null,
  flashing: boolean,
  batch: BatchHighlight | null = null
): StyleGroup {
  const batched = batch && batch.guids.length > 0 ? withSwipeSide(batchLayers(batch), batch.side) : [];
  if (!selected) {
    return { sources: {}, layers: batched };
  }
  const highlight = withSwipeSide(
    detailLayers(flashing ? FLASH_COLOR : HIGHLIGHT_COLOR, selected.point, selected.cap ?? null),
    selected.side
  );
  return { sources: { [SOURCE]: { type: 'geojson', data: selected.feature } }, layers: [...batched, ...highlight] };
}
