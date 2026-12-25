import type { FilterSpecification, LayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson';
import { CLIP_MASK_METADATA_KEY, type StyleGroup } from '@mx/map-core';
import type { RegionClipMode } from '../../config/app-config';
import type { RegionBoundary } from './region-geometry';

type Ring = Position[];
type Bounds = readonly [west: number, south: number, east: number, north: number];

// 分组名；数据源和图层的 ID 以它为前缀（ADR 0027）
const REGION_CLIP_GROUP = 'region-clip';

const SOURCE = REGION_CLIP_GROUP;

// Web 墨卡托能显示的纬度范围
const MAX_LATITUDE = 85.051129;

const WORLD: Ring = [
  [-180, -MAX_LATITUDE],
  [180, -MAX_LATITUDE],
  [180, MAX_LATITUDE],
  [-180, MAX_LATITUDE],
  [-180, -MAX_LATITUDE]
];

// business-only（ADR 0199）：掩码层只用来向主画布写入区划内的 Alpha 通道，最终由 MapLibre 适配器合成还原区划外底图；
// 不透明度限在 0.999，避免进入 MapLibre 的 opaque pass（与卷帘 ADR 0195 一致）
const CLIP_MASK_COLOR = '#FFFFFF';
const CLIP_MASK_OPACITY = 0.999;

// opaque-mask（ADR 0051）：沿用旧项目的不透明遮罩盖住区划外底图和注记；地图样式里的颜色是数据，不走 CSS 令牌
const OPAQUE_MASK_COLOR = '#F3F5F8';

const POLYGON_FILTER: FilterSpecification = [
  'match',
  ['geometry-type'],
  ['Polygon', 'MultiPolygon'],
  true,
  false
];

const BUSINESS_ONLY_LAYERS: readonly LayerSpecification[] = [
  {
    id: `${REGION_CLIP_GROUP}-mask`,
    type: 'fill',
    source: SOURCE,
    metadata: { [CLIP_MASK_METADATA_KEY]: true },
    filter: POLYGON_FILTER,
    // 大面积的面关掉抗锯齿，瓦片接缝处不出现细线
    paint: { 'fill-color': CLIP_MASK_COLOR, 'fill-opacity': CLIP_MASK_OPACITY, 'fill-antialias': false }
  }
];

const OPAQUE_MASK_LAYERS: readonly LayerSpecification[] = [
  {
    id: `${REGION_CLIP_GROUP}-mask`,
    type: 'fill',
    source: SOURCE,
    filter: POLYGON_FILTER,
    paint: { 'fill-color': OPAQUE_MASK_COLOR, 'fill-opacity': 1, 'fill-antialias': false }
  }
];

// 环的有向面积的两倍：经度向右、纬度向上时，逆时针为正
function signedArea(ring: Ring): number {
  let sum = 0;
  for (let index = 1; index < ring.length; index++) {
    const [x1 = 0, y1 = 0] = ring[index - 1] ?? [];
    const [x2 = 0, y2 = 0] = ring[index] ?? [];
    sum += x1 * y2 - x2 * y1;
  }
  return sum;
}

function oriented(ring: Ring, counterClockwise: boolean): Ring {
  return signedArea(ring) > 0 === counterClockwise ? ring : ring.toReversed();
}

function ringBounds(ring: Ring): Bounds {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lng = 0, lat = 0] of ring) {
    if (lng < west) {
      west = lng;
    }
    if (lng > east) {
      east = lng;
    }
    if (lat < south) {
      south = lat;
    }
    if (lat > north) {
      north = lat;
    }
  }
  return [west, south, east, north];
}

// a 的外包框完全落在 b 的外包框内，才可能被 b 包含
function boundsWithin(a: Bounds, b: Bounds): boolean {
  return a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
}

// 环 a 是否在环 b 里：取 a 上不落在 b 边界上的顶点判断；环之间不交叉，任取一个结果都一样
function ringInside(a: Ring, b: Ring): boolean {
  const polygon: Polygon = { type: 'Polygon', coordinates: [b] };
  for (const vertex of a) {
    const touching = booleanPointInPolygon(vertex, polygon);
    if (touching === booleanPointInPolygon(vertex, polygon, { ignoreBoundary: true })) {
      return touching;
    }
  }
  return false;
}

/** 区划所有的环，不分外环和洞 */
export function regionRings(geometry: Polygon | MultiPolygon): Ring[] {
  return (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates).flat();
}

interface RingNesting {
  readonly rings: readonly Ring[];
  readonly depthOf: (index: number) => number;
  readonly holesOf: (parent: number | undefined) => Ring[];
}

// 按环的嵌套深度建立父子关系（奇偶规则），先用外包框排除不相交的环，不依赖数据原来的外环/洞标记和方向
function ringNesting(geometry: Polygon | MultiPolygon): RingNesting {
  const rings = regionRings(geometry);
  const bounds = rings.map(ringBounds);
  const containers = rings.map((ring, index) =>
    rings.flatMap((other, otherIndex) =>
      otherIndex !== index && boundsWithin(bounds[index], bounds[otherIndex]) && ringInside(ring, other)
        ? [otherIndex]
        : []
    )
  );
  // 深度：被几个环包含就是几加 1，整个世界是 0；直接包含它的环深度小 1
  const depthOf = (index: number) => (containers[index]?.length ?? 0) + 1;
  const parentOf = (index: number) => containers[index]?.find(other => depthOf(other) === depthOf(index) - 1);
  const holesOf = (parent: number | undefined) =>
    rings.flatMap((ring, index) => (parentOf(index) === parent ? [oriented(ring, false)] : []));
  return { rings, depthOf, holesOf };
}

/**
 * 反向遮罩的几何：整个世界去掉区划（ADR 0051 第 2 节；供指标推演等纯色外部遮罩使用）。
 * 按环的嵌套深度构造（奇偶规则），不看数据标的外环、洞和方向；前提是环之间不交叉、各部分不重叠
 */
export function clipMask(geometry: Polygon | MultiPolygon): MultiPolygon {
  const { rings, depthOf, holesOf } = ringNesting(geometry);
  // 深度为偶数的环是遮罩的外环（世界用 undefined 表示），直接在它里面的环是它的洞
  const masks: Ring[][] = [[WORLD, ...holesOf(undefined)]];
  for (const [index, ring] of rings.entries()) {
    if (depthOf(index) % 2 === 0) {
      masks.push([oriented(ring, true), ...holesOf(index)]);
    }
  }
  return { type: 'MultiPolygon', coordinates: masks };
}

/**
 * 区划本体的标准化掩码几何（ADR 0199）：奇数深度的环作为外环（逆时针）、直接在其内部的偶数深度环作为洞（顺时针），
 * 任意层级的洞与洞中岛都按奇偶规则准确还原，供 MapLibre 原生掩码层写入区划内 Alpha 通道
 */
export function regionMaskGeometry(geometry: Polygon | MultiPolygon): MultiPolygon {
  const { rings, depthOf, holesOf } = ringNesting(geometry);
  const parts: Ring[][] = [];
  for (const [index, ring] of rings.entries()) {
    if (depthOf(index) % 2 === 1) {
      parts.push([oriented(ring, true), ...holesOf(index)]);
    }
  }
  return { type: 'MultiPolygon', coordinates: parts };
}

/**
 * 推导 region-clip 分组：没有边界时是空分组；
 * business-only 输出区划本体掩码由 MapLibre 适配器仅裁切业务图层（ADR 0199）；
 * opaque-mask 输出区划外不透明遮罩遮盖底图和注记（ADR 0051）
 */
export function regionClipGroup(
  boundary: RegionBoundary | null,
  mode: RegionClipMode = 'business-only'
): StyleGroup {
  if (!boundary) {
    return { sources: {}, layers: [] };
  }
  const opaque = mode === 'opaque-mask';
  // 交给会话的 GeoJSON 每次换新对象（ADR 0022）
  const data: Feature = {
    type: 'Feature',
    properties: {},
    geometry: opaque ? clipMask(boundary.geometry) : regionMaskGeometry(boundary.geometry)
  };
  return { sources: { [SOURCE]: { type: 'geojson', data } }, layers: opaque ? OPAQUE_MASK_LAYERS : BUSINESS_ONLY_LAYERS };
}
