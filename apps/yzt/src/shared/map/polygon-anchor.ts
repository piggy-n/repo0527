import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import { intersect } from '@turf/intersect';
import { union } from '@turf/union';
import type { BBox, Feature, FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';
import polylabel from 'polylabel';
import type { LngLat } from '@mx/map-core';

// 被瓦片切开的面合成一块，求一个放标记的点（如资源叠加项的徽标，见 docs/modules/shared-map.md"面的锚点"）：
// 经纬度换成墨卡托的整数格，相邻瓦片共用的顶点完全相同；合并后取最宽敞那一块的不可达极点，看不见时放在看得见的部分里

/** 面：渲染要素的几何（经纬度） */
export type PolygonShape = Polygon | MultiPolygon;

/** 同一个面被瓦片切成的几片：渲染要素的几何（经纬度），彼此在瓦片的缓冲区里重叠 */
export type PolygonPieces = readonly PolygonShape[];

/** 墨卡托格的外包框：西、北、东、南（y 向下增大） */
export type GridBounds = readonly [minX: number, minY: number, maxX: number, maxY: number];

/** 合并后的面 */
export interface MergedPolygon {
  /** 各片吸附后的签名：片没变时复用 */
  readonly signature: string;
  /** 墨卡托的整数格（世界宽 2^32），合并或选出的那一块 */
  readonly shape: PolygonShape;
  /** 各片合起来的外包框（墨卡托格）：判断还小不小 */
  readonly bounds: GridBounds;
  /** 最宽敞那一块的不可达极点；面积为 0 时为 null */
  readonly pole: LngLat | null;
  /** 没求并集、只取了最大的一片：超出这一轮的预算、求并集出错、屏幕上太小；null 是完整合并（包括只有一片） */
  readonly partial: 'budget' | 'failed' | 'small' | null;
}

/** 放锚点时的画面 */
export interface AnchorFrame {
  readonly zoom: number;
  /** 这一点看不看得见：投影在内缩后的画布里，并且在区划里 */
  readonly visible: (lngLat: LngLat) => boolean;
  /** 两点在屏幕上的距离（像素），投影不到时为 Infinity */
  readonly screenDistance: (a: LngLat, b: LngLat) => number;
  /** 看得见的范围在 near（经纬度的外包框）里的部分，只在要用时算；什么都看不见、算不出时为 null */
  readonly visibleArea: (near: BBox) => PolygonShape | null;
  /** 只因为离区划的边太近才看不见的点，往区划里挪开后的位置；挪不开时为 null。没有时不挪 */
  readonly clear?: (lngLat: LngLat) => LngLat | null;
}

/** 用到的几何计算：默认是真实的库，测试注入会抛错的实现 */
export interface AnchorGeometry {
  readonly union: (shapes: readonly PolygonShape[]) => PolygonShape | null;
  readonly intersect: (a: PolygonShape, b: PolygonShape) => PolygonShape | null;
  readonly polylabel: (rings: [number, number][][], precision: number) => [number, number] & { distance: number };
}

const collection = (shapes: readonly PolygonShape[]): FeatureCollection<PolygonShape> => ({
  type: 'FeatureCollection',
  features: shapes.map((geometry): Feature<PolygonShape> => ({ type: 'Feature', properties: {}, geometry }))
});

/** 真实的几何计算：并集、求交用 turf（底层 polyclip-ts），不可达极点用 polylabel */
export const DEFAULT_ANCHOR_GEOMETRY: AnchorGeometry = {
  union: shapes => union(collection(shapes))?.geometry ?? null,
  intersect: (a, b) => intersect(collection([a, b]))?.geometry ?? null,
  polylabel: (rings, precision) => polylabel(rings, precision)
};

// 世界的宽度（格）：矢量瓦片 15 级以下 extent 4096、GeoJSON 18 级以下 extent 8192，顶点都落在整数格上
const WORLD = 2 ** 32;
// 一级的世界宽度（像素）
const TILE_PIXELS = 512;
const MAX_LATITUDE = 85.0511287798066;

/** 屏幕上各片合起来的长边小于它（徽标直径的两倍）时不求并集，取最大的一片 */
export const SMALL_PIXELS = 32;

/** 极点离上一次的位置在这个距离（像素）以内时不动 */
export const STICKY_PIXELS = 4;

/** 一个屏幕像素是多少格 */
export function gridPerPixel(zoom: number): number {
  return WORLD / (TILE_PIXELS * 2 ** zoom);
}

// 经纬度换成墨卡托格，不取整
function toGrid([lng = 0, lat = 0]: readonly number[]): [number, number] {
  const phi = (Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat)) * Math.PI) / 180;
  const x = ((lng + 180) / 360) * WORLD;
  const y = ((1 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / Math.PI) / 2) * WORLD;
  return [x, y];
}

function snap(position: readonly number[]): [number, number] {
  const [x, y] = toGrid(position);
  return [Math.round(x), Math.round(y)];
}

function fromGrid([x = 0, y = 0]: readonly number[]): LngLat {
  const lng = (x / WORLD) * 360 - 180;
  const lat = ((2 * Math.atan(Math.exp(Math.PI * (1 - (2 * y) / WORLD))) - Math.PI / 2) * 180) / Math.PI;
  return [lng, lat];
}

// 面的每一块：外环在前，洞在后
function polygonsOf(shape: PolygonShape): Position[][][] {
  return shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates;
}

// 吸附后的环：去掉连续重复的点、首尾相接；不到三个不同的点时为 null
function snapRing(ring: readonly Position[]): Position[] | null {
  const points: Position[] = [];
  for (const position of ring) {
    const point = snap(position);
    const last = points.at(-1);
    if (!last || last[0] !== point[0] || last[1] !== point[1]) {
      points.push(point);
    }
  }
  const [first] = points;
  const last = points.at(-1);
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) {
    points.push(first);
  }
  return points.length >= 4 ? points : null;
}

// 吸附后的一片；什么都不剩时为 null
function snapPiece(piece: PolygonShape): MultiPolygon | null {
  const polygons = polygonsOf(piece).flatMap(rings => {
    const [outer, ...holes] = rings.map(snapRing);
    return outer ? [[outer, ...holes.filter(hole => hole !== null)]] : [];
  });
  return polygons.length > 0 ? { type: 'MultiPolygon', coordinates: polygons } : null;
}

// 坐标的外包框
function boundsOf(positions: Iterable<Position>): GridBounds {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x = 0, y = 0] of positions) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

function* positionsOf(shape: PolygonShape): Generator<Position> {
  for (const rings of polygonsOf(shape)) {
    for (const ring of rings) {
      yield* ring;
    }
  }
}

/** 一片的签名：吸附后的顶点数和整数外包框 */
export function pieceSignature(piece: PolygonShape): string {
  const snapped = [...positionsOf(piece)].map(snap);
  return `${snapped.length}:${boundsOf(snapped).join(',')}`;
}

/** 各片的签名合成几片的签名：排好序拼起来，片的先后不影响 */
export function combineSignatures(signatures: Iterable<string>): string {
  return [...signatures].toSorted().join('|');
}

/** 几片的签名 */
export function piecesSignature(pieces: PolygonPieces): string {
  return combineSignatures(pieces.map(pieceSignature));
}

// 环的面积（格的平方）：相对第一个点算，整数格的坐标很大，直接相乘会丢精度
function ringArea(ring: readonly Position[]): number {
  const [x0 = 0, y0 = 0] = ring[0] ?? [];
  let sum = 0;
  for (let index = 1; index < ring.length - 1; index++) {
    const [x1 = 0, y1 = 0] = ring[index] ?? [];
    const [x2 = 0, y2 = 0] = ring[index + 1] ?? [];
    sum += (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  }
  return Math.abs(sum) / 2;
}

function areaOf(shape: PolygonShape): number {
  return polygonsOf(shape).reduce(
    (total, [outer, ...holes]) =>
      total + (outer ? ringArea(outer) : 0) - holes.reduce((sum, hole) => sum + ringArea(hole), 0),
    0
  );
}

// 屏幕上的长边小于 SMALL_PIXELS
function isSmall([minX, minY, maxX, maxY]: GridBounds, zoom: number): boolean {
  return Math.max(maxX - minX, maxY - minY) < SMALL_PIXELS * gridPerPixel(zoom);
}

/**
 * 最宽敞那一块的不可达极点（格）：每块按外环的外包框定精度，长边的 1/32、至少 1 像素，又不超过短边的 1/4
 * （polylabel 在短边不大于精度时直接返回角点、距离为 0，细长的地块会找不到）；距离不大于 0 的块不要，都不要时为 null
 */
function poleOf(shape: PolygonShape, zoom: number, geometry: AnchorGeometry): LngLat | null {
  const pixel = gridPerPixel(zoom);
  let best: { readonly at: readonly [number, number]; readonly distance: number } | null = null;
  for (const rings of polygonsOf(shape)) {
    const [outer] = rings;
    if (!outer) {
      continue;
    }
    const [minX, minY, maxX, maxY] = boundsOf(outer);
    const [long, short] = [Math.max(maxX - minX, maxY - minY), Math.min(maxX - minX, maxY - minY)];
    const precision = Math.min(Math.max(pixel, long / 32), short / 4);
    if (!(precision > 0)) {
      continue;
    }
    const found = geometry.polylabel(
      rings.map(ring => ring.map(([x = 0, y = 0]): [number, number] => [x, y])),
      precision
    );
    const [x, y] = found;
    if (Number.isFinite(x) && Number.isFinite(y) && found.distance > 0 && (!best || found.distance > best.distance)) {
      best = { at: [x, y], distance: found.distance };
    }
  }
  return best && fromGrid(best.at);
}

/** 合并结果在这一级还能不能沿用：片没变；超出预算的要再算；太小时没求并集的，放大到不小了要再算 */
export function stillValid(merged: MergedPolygon, signature: string, zoom: number): boolean {
  if (merged.signature !== signature || merged.partial === 'budget') {
    return false;
  }
  return merged.partial !== 'small' || isSmall(merged.bounds, zoom);
}

/**
 * 被瓦片切开的几片合成一块：先吸附到整数格；只有一片时直接用它；屏幕上小、不让求并集（union 为 false）、求并集出错或
 * 结果为空时取面积最大的一片。不抛错
 */
export function mergePieces(
  pieces: PolygonPieces,
  options: { readonly zoom: number; readonly union: boolean },
  geometry: AnchorGeometry = DEFAULT_ANCHOR_GEOMETRY
): MergedPolygon {
  const { zoom } = options;
  const signature = piecesSignature(pieces);
  const snapped = pieces.flatMap(piece => {
    const shape = snapPiece(piece);
    return shape ? [shape] : [];
  });
  const bounds = boundsOf(snapped.flatMap(shape => [...positionsOf(shape)]));
  const result = (shape: PolygonShape, partial: MergedPolygon['partial']): MergedPolygon => ({
    signature,
    shape,
    bounds,
    pole: poleOf(shape, zoom, geometry),
    partial
  });
  const [first] = snapped;
  if (!first) {
    return { signature, shape: { type: 'MultiPolygon', coordinates: [] }, bounds, pole: null, partial: null };
  }
  if (snapped.length === 1) {
    return result(first, null);
  }
  const largest = snapped.reduce((best, shape) => (areaOf(shape) > areaOf(best) ? shape : best), first);
  if (isSmall(bounds, zoom)) {
    return result(largest, 'small');
  }
  if (!options.union) {
    return result(largest, 'budget');
  }
  let merged: PolygonShape | null = null;
  try {
    merged = geometry.union(snapped);
  } catch {
    merged = null;
  }
  return merged && areaOf(merged) > 0 ? result(merged, null) : result(largest, 'failed');
}

// 看得见的范围换成格（不取整）和它的外包框：按范围的对象记下，同一个画面里的地块共用
const gridAreas = new WeakMap<PolygonShape, { readonly shape: MultiPolygon; readonly bounds: GridBounds }>();

function gridAreaOf(area: PolygonShape): { readonly shape: MultiPolygon; readonly bounds: GridBounds } {
  const known = gridAreas.get(area);
  if (known) {
    return known;
  }
  const shape: MultiPolygon = {
    type: 'MultiPolygon',
    coordinates: polygonsOf(area).map(rings => rings.map(ring => ring.map(position => toGrid(position))))
  };
  const converted = { shape, bounds: boundsOf(positionsOf(shape)) };
  gridAreas.set(area, converted);
  return converted;
}

// 两个外包框相交，相接也算
function boundsOverlap([west, north, east, south]: GridBounds, other: GridBounds): boolean {
  const [otherWest, otherNorth, otherEast, otherSouth] = other;
  return east >= otherWest && west <= otherEast && south >= otherNorth && north <= otherSouth;
}

// 格的外包框换成经纬度的（西、南、东、北），四边各外扩一个像素：看得见的范围先裁到这块地附近再求交
function nearOf([minX, minY, maxX, maxY]: GridBounds, zoom: number): BBox {
  const pad = gridPerPixel(zoom);
  const [west, south] = fromGrid([minX - pad, maxY + pad]);
  const [east, north] = fromGrid([maxX + pad, minY - pad]);
  return [west, south, east, north];
}

/**
 * 一块地的锚点；看不见时为 null，不放在看不见的地方。极点看得见时用它（离上一次的位置不超过 STICKY_PIXELS 时不动）；
 * 看不见时，上一次的位置还看得见、还在面里就不动（平移时不重新居中）；否则取面和这块地附近看得见的范围的交集里最宽敞
 * 那一块的极点，它也要看得见：只因为离区划的边太近看不见时往区划里挪开（frame.clear），挪开后还要在交集里。
 * 看得见的范围为空、算不出，求交出错时为 null
 */
export function placeAnchor(
  merged: MergedPolygon,
  frame: AnchorFrame,
  previous: LngLat | null,
  geometry: AnchorGeometry = DEFAULT_ANCHOR_GEOMETRY
): LngLat | null {
  const { pole, shape } = merged;
  // 上一次的位置还看得见、还在面里
  const kept =
    previous !== null && frame.visible(previous) && booleanPointInPolygon(toGrid(previous), shape) ? previous : null;
  if (pole && frame.visible(pole)) {
    return kept && frame.screenDistance(kept, pole) <= STICKY_PIXELS ? kept : pole;
  }
  if (kept) {
    return kept;
  }
  let clipped: PolygonShape | null;
  try {
    // 看得见的范围和区划求交也可能出错，同求交
    const area = frame.visibleArea(nearOf(merged.bounds, frame.zoom));
    if (area === null) {
      return null;
    }
    const grid = gridAreaOf(area);
    // 外包框不相交时不求交（如区划外、离看得见的部分远的地块）
    if (!boundsOverlap(merged.bounds, grid.bounds)) {
      return null;
    }
    clipped = geometry.intersect(shape, grid.shape);
  } catch {
    return null;
  }
  const placed = clipped && poleOf(clipped, frame.zoom, geometry);
  if (!clipped || !placed) {
    return null;
  }
  if (frame.visible(placed)) {
    return placed;
  }
  const moved = frame.clear?.(placed) ?? null;
  return moved && frame.visible(moved) && booleanPointInPolygon(toGrid(moved), clipped) ? moved : null;
}
