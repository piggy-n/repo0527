import { bbox } from '@turf/bbox';
import { bboxClip } from '@turf/bbox-clip';
import { booleanIntersects } from '@turf/boolean-intersects';
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import { intersect } from '@turf/intersect';
import type { BBox, Feature, Geometry, MultiPolygon, Polygon, Position } from 'geojson';
import type { LngLat } from '@mx/map-core';

/** 区划裁剪的范围（ADR 0051 第 1 节）：已加载的区划边界；识别范围和它求交后也是这个类型 */
export type RegionScope = Polygon | MultiPolygon;

function asFeature(geometry: RegionScope): Feature<RegionScope> {
  return { type: 'Feature', properties: {}, geometry };
}

/** 点是否在范围里，落在边界上的也算 */
export function scopeContains(scope: RegionScope, lngLat: LngLat): boolean {
  return booleanPointInPolygon([...lngLat], scope);
}

/** 范围边界上的一段：两个端点（经纬度） */
export type ScopeEdge = readonly [Position, Position];

// 范围边界的线段按经纬度的格子分好，找一块地方附近的边只看盖住的格子
interface EdgeGrid {
  readonly edges: readonly ScopeEdge[];
  readonly bounds: BBox;
  readonly columns: number;
  readonly rows: number;
  /** 按行排的格子，每格是经过它的线段（外包框和格子相交）的序号 */
  readonly cells: readonly (readonly number[])[];
}

// 每格平均几段：格子越多，查询看的线段越少、建格子越慢
const EDGES_PER_CELL = 4;
const MAX_GRID_SIDE = 256;

const edgeGrids = new WeakMap<RegionScope, EdgeGrid>();

function edgesOf(scope: RegionScope): ScopeEdge[] {
  const edges: ScopeEdge[] = [];
  for (const rings of scope.type === 'Polygon' ? [scope.coordinates] : scope.coordinates) {
    for (const ring of rings) {
      for (let index = 1; index < ring.length; index++) {
        const [start, end] = [ring[index - 1], ring[index]];
        if (start && end) {
          edges.push([start, end]);
        }
      }
    }
  }
  return edges;
}

function edgeBounds([[x1 = 0, y1 = 0], [x2 = 0, y2 = 0]]: ScopeEdge): BBox {
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

// 外包框盖住的格子的行列范围，裁到格子里
function cellRange(grid: Pick<EdgeGrid, 'bounds' | 'columns' | 'rows'>, [west, south, east, north]: BBox) {
  const [minX, minY, maxX, maxY] = grid.bounds;
  const column = (x: number) =>
    Math.min(grid.columns - 1, Math.max(0, Math.floor(((x - minX) / (maxX - minX || 1)) * grid.columns)));
  const row = (y: number) =>
    Math.min(grid.rows - 1, Math.max(0, Math.floor(((y - minY) / (maxY - minY || 1)) * grid.rows)));
  return { columns: [column(west), column(east)], rows: [row(south), row(north)] } as const;
}

function edgeGridOf(scope: RegionScope): EdgeGrid {
  const known = edgeGrids.get(scope);
  if (known) {
    return known;
  }
  const edges = edgesOf(scope);
  const side = Math.min(MAX_GRID_SIDE, Math.max(1, Math.ceil(Math.sqrt(edges.length / EDGES_PER_CELL))));
  const shape = { bounds: bbox(scope), columns: side, rows: side };
  const cells = Array.from({ length: side * side }, (): number[] => []);
  edges.forEach((edge, index) => {
    const { columns, rows } = cellRange(shape, edgeBounds(edge));
    for (let row = rows[0]; row <= rows[1]; row++) {
      for (let column = columns[0]; column <= columns[1]; column++) {
        cells[row * side + column]?.push(index);
      }
    }
  });
  const grid: EdgeGrid = { ...shape, edges, cells };
  edgeGrids.set(scope, grid);
  return grid;
}

/**
 * 范围边界上外包框和矩形相交的线段（含洞的边）：第一次按范围的对象把线段分进格子，之后只看矩形盖住的格子。
 * 判断一点离边界有多远时用，不用遍历上万个坐标
 */
export function scopeEdgesNear(scope: RegionScope, box: BBox): ScopeEdge[] {
  const grid = edgeGridOf(scope);
  const [west, south, east, north] = box;
  const [minX, minY, maxX, maxY] = grid.bounds;
  if (east < minX || west > maxX || north < minY || south > maxY) {
    return [];
  }
  const { columns, rows } = cellRange(grid, box);
  const seen = new Set<number>();
  const near: ScopeEdge[] = [];
  for (let row = rows[0]; row <= rows[1]; row++) {
    for (let column = columns[0]; column <= columns[1]; column++) {
      for (const index of grid.cells[row * grid.columns + column] ?? []) {
        const edge = grid.edges[index];
        if (!edge || seen.has(index)) {
          continue;
        }
        seen.add(index);
        const [edgeWest, edgeSouth, edgeEast, edgeNorth] = edgeBounds(edge);
        if (edgeEast >= west && edgeWest <= east && edgeNorth >= south && edgeSouth <= north) {
          near.push(edge);
        }
      }
    }
  }
  return near;
}

// 区划在矩形附近的部分：按矩形裁剪（Sutherland–Hodgman）。矩形边上留下的退化边由精确求交处理
// （全部市、区县上随机 400 个框，结果和直接求交相同）。整个在矩形外的部分裁剪后是空数组，去掉；都不剩时为 null
function nearby(scope: RegionScope, box: BBox): MultiPolygon | null {
  const { geometry } = bboxClip(scope, box);
  if (geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon') {
    return null;
  }
  const polygons = (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates).filter(
    rings => rings.length > 0
  );
  return polygons.length > 0 ? { type: 'MultiPolygon', coordinates: polygons } : null;
}

/**
 * 识别范围和区划的交集；没有共同的面积（不相交或只相接）时为 null。先裁掉区划远处的边再精确求交：
 * 南京市界约 1 万个坐标，直接求交要 140 ms 左右，先裁剪后 1～20 ms，结果相同
 */
export function clipToScope(area: Polygon, scope: RegionScope): RegionScope | null {
  const near = nearby(scope, bbox(area));
  if (!near) {
    return null;
  }
  return intersect({ type: 'FeatureCollection', features: [asFeature(area), asFeature(near)] })?.geometry ?? null;
}

// 几何的第一个坐标
function firstPosition(geometry: Geometry): Position | undefined {
  switch (geometry.type) {
    case 'Point':
      return geometry.coordinates;
    case 'MultiPoint':
    case 'LineString':
      return geometry.coordinates[0];
    case 'MultiLineString':
    case 'Polygon':
      return geometry.coordinates[0]?.[0];
    case 'MultiPolygon':
      return geometry.coordinates[0]?.[0]?.[0];
    case 'GeometryCollection':
      break;
  }
  const [part] = geometry.geometries;
  return part && firstPosition(part);
}

// 要素的外包矩形四边各外扩 1%（点外扩一个极小值），要素碰不到裁剪在矩形边上留下的退化边
function paddedBox(geometry: Geometry): BBox {
  const [west, south, east, north] = bbox(geometry);
  const pad = Math.max(east - west, north - south) * 0.01 || 1e-9;
  return [west - pad, south - pad, east + pad, north + pad];
}

/**
 * 要素的几何是否和范围相交，相接也算。跨过边界或在范围外的，先把范围裁到要素附近再逐段求交：南京市界约 1 万个坐标，
 * 直接求交每个范围外的要素要 5～8 毫秒，裁过后约 0.1 毫秒，结果相同（ADR 0174 审查）
 */
export function intersectsScope(geometry: Geometry, scope: RegionScope): boolean {
  // 大多数要素在范围里面：先看一个顶点，在范围里就是相交
  const first = firstPosition(geometry);
  if (first !== undefined && booleanPointInPolygon(first, scope)) {
    return true;
  }
  const near = nearby(scope, paddedBox(geometry));
  return near !== null && booleanIntersects(geometry, near);
}
