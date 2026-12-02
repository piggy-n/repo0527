import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { MultiPolygon, Polygon, Position } from 'geojson';
import polylabel from 'polylabel';
import { type BuildingFile, type BuildingShape, COORDINATE_SCALE } from '../../src/app/demo/building-data.ts';

// 演示的单体建筑（docs/demo/industry-space.md）：180 的城区内房屋建筑面按不可达极点挂到产业面上，补地上层数；
// 纯函数，同样的输入得到同样的结果，和输入的先后无关

/** 一块产业面：属性取自 attr/page，几何取自 scope/geojson */
export interface Parcel {
  readonly guid: string;
  /** 空间类型的代码 */
  readonly cc: string;
  /** 产业类型，几项用"/"连 */
  readonly type: string;
  /** 占地面积（平方米），0 是没有 */
  readonly farea: number;
  readonly geometry: Polygon | MultiPolygon;
}

/** 一栋楼：180 的原值，没有值是 null；不大于 0 的（如 -9999）也按没有值 */
export interface Building {
  readonly guid: string;
  /** 高度（米） */
  readonly height: number | null;
  /** 建筑总面积（平方米） */
  readonly gbarea: number | null;
  /** 基底占地面积（平方米） */
  readonly farea: number | null;
  readonly geometry: Polygon | MultiPolygon;
}

/** 区县的边界（shared/map/boundary/data/jiangsu-county.json） */
export interface County {
  /** 6 位区划代码 */
  readonly code: string;
  readonly geometry: Polygon | MultiPolygon;
}

/** 推算的层数乘上它超过高度时，按它当层高收回（米） */
export const MIN_STOREY = 2.4;

// 不可达极点的精度：1e-6 度（约 0.1 米）
const POLE_PRECISION = 1e-6;

const amountOf = (value: number | null) => (value !== null && value > 0 ? value : null);

/** 按面积推算的层数：建筑总面积 ÷ 基底占地面积，四舍五入，至少 1 层；缺一项就没有 */
export function areaFloors(gbarea: number | null, farea: number | null): number | null {
  const total = amountOf(gbarea);
  const base = amountOf(farea);
  return total === null || base === null ? null : Math.max(1, Math.round(total / base));
}

/** 地上层数：按面积推算，层数 × 2.4 米超过高度时收回成高度 ÷ 2.4 米取整（至少 1 层） */
export function floorsOf({ height, gbarea, farea }: Pick<Building, 'height' | 'gbarea' | 'farea'>): number | null {
  const floors = areaFloors(gbarea, farea);
  const limit = amountOf(height);
  if (floors === null || limit === null || floors * MIN_STOREY <= limit) {
    return floors;
  }
  return Math.max(1, Math.floor(limit / MIN_STOREY));
}

const polygonsOf = (geometry: Polygon | MultiPolygon) =>
  geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;

// 环的面积（平方度，取绝对值）：先减去第一个点再叉乘，免得经纬度的大数相减丢精度
function ringArea(ring: readonly Position[]): number {
  const [origin] = ring;
  if (!origin) {
    return 0;
  }
  const [ox = 0, oy = 0] = origin;
  let sum = 0;
  for (const [index, [x0 = 0, y0 = 0]] of ring.entries()) {
    const [x1 = ox, y1 = oy] = ring[index + 1] ?? origin;
    sum += (x0 - ox) * (y1 - oy) - (x1 - ox) * (y0 - oy);
  }
  return Math.abs(sum) / 2;
}

interface Bounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

function boundsOf(rings: readonly (readonly Position[])[]): Bounds {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (const [x = 0, y = 0] of ring) {
      west = Math.min(west, x);
      east = Math.max(east, x);
      south = Math.min(south, y);
      north = Math.max(north, y);
    }
  }
  return { west, south, east, north };
}

/** 不可达极点：外环面积最大的那个面里离边最远的点；精度 1e-6 度，短边不到它的 4 倍时取短边的 1/4 */
export function poleOf(geometry: Polygon | MultiPolygon): Position {
  let largest: Position[][] = [];
  let largestArea = -1;
  for (const rings of polygonsOf(geometry)) {
    const area = ringArea(rings[0] ?? []);
    if (area > largestArea) {
      [largest, largestArea] = [rings, area];
    }
  }
  const [outer] = largest;
  if (!outer) {
    throw new Error('面没有外环');
  }
  const { west, south, east, north } = boundsOf([outer]);
  const precision = Math.min(POLE_PRECISION, Math.min(east - west, north - south) / 4);
  const [x, y] = polylabel(
    largest.map(ring => ring.map(([lng = 0, lat = 0]): [number, number] => [lng, lat])),
    precision > 0 ? precision : POLE_PRECISION
  );
  return [x, y];
}

interface Shape {
  readonly geometry: Polygon | MultiPolygon;
  readonly bounds: Bounds;
}

const shapeOf = (geometry: Polygon | MultiPolygon): Shape => ({
  geometry,
  bounds: boundsOf(polygonsOf(geometry).flatMap(([outer]) => (outer ? [outer] : [])))
});

function contains({ geometry, bounds }: Shape, point: Position): boolean {
  const [x = NaN, y = NaN] = point;
  const inBounds = x >= bounds.west && x <= bounds.east && y >= bounds.south && y <= bounds.north;
  return inBounds && booleanPointInPolygon(point, geometry);
}

function encodeRing(ring: readonly Position[]): number[] {
  const values: number[] = [];
  let [px, py] = [0, 0];
  for (const [x = 0, y = 0] of ring) {
    const ix = Math.round(x * COORDINATE_SCALE);
    const iy = Math.round(y * COORDINATE_SCALE);
    // 取整后和前一个点重合的点不存（第一个点总存）
    if (values.length === 0 || ix !== px || iy !== py) {
      values.push(ix - px, iy - py);
      [px, py] = [ix, iy];
    }
  }
  const [firstX = 0, firstY = 0] = values;
  // 首尾重合的点（GeoJSON 的环首尾相同）不存，还原时补上
  if (values.length > 2 && px === firstX && py === firstY) {
    values.splice(-2);
  }
  if (values.length < 6) {
    throw new Error('环取整后不到三个点');
  }
  return values;
}

/** 楼的几何按 1e-6 度取整，每个环存第一个点和之后各点的差（building-data.ts 的 decodeShape 还原） */
export function encodeShape(geometry: Polygon | MultiPolygon): BuildingShape {
  return polygonsOf(geometry).map(rings => rings.map(encodeRing));
}

const byGuid = <T extends { readonly guid: string }>(a: T, b: T) => (a.guid < b.guid ? -1 : a.guid > b.guid ? 1 : 0);

/**
 * 挂上产业面的楼：每栋楼的不可达极点落在哪块产业面就挂哪块，哪块都不在的不要；产业面全部列出，带上地块的不可达极点
 * 所在的区县；两张表都按 guid 排。极点按 180 的原几何算：长方形的楼极点不唯一，取整后会沿长边挪几米
 */
export function generateBuildings(
  buildings: readonly Building[],
  parcels: readonly Parcel[],
  counties: readonly County[],
  source: BuildingFile['source']
): BuildingFile {
  const sortedParcels = parcels.toSorted(byGuid);
  const parcelShapes = sortedParcels.map(parcel => shapeOf(parcel.geometry));
  const countyShapes = counties.map(county => ({ code: county.code, shape: shapeOf(county.geometry) }));
  const countyAt = (point: Position) => countyShapes.find(({ shape }) => contains(shape, point))?.code ?? null;
  const table: BuildingFile['parcels'] = { guid: [], cc: [], type: [], farea: [], county: [] };
  for (const parcel of sortedParcels) {
    table.guid.push(parcel.guid);
    table.cc.push(parcel.cc);
    table.type.push(parcel.type);
    table.farea.push(parcel.farea);
    table.county.push(countyAt(poleOf(parcel.geometry)));
  }

  const columns: BuildingFile['buildings'] = {
    guid: [],
    parcel: [],
    dscs: [],
    height: [],
    gbarea: [],
    farea: [],
    shape: []
  };
  const seen = new Set<string>();
  for (const building of buildings.toSorted(byGuid)) {
    if (seen.has(building.guid)) {
      throw new Error(`楼 ${building.guid} 重复`);
    }
    seen.add(building.guid);
    const pole = poleOf(building.geometry);
    const slot = parcelShapes.findIndex(parcelShape => contains(parcelShape, pole));
    if (slot < 0) {
      continue;
    }
    columns.guid.push(building.guid);
    columns.parcel.push(slot);
    columns.dscs.push(floorsOf(building));
    columns.height.push(amountOf(building.height));
    columns.gbarea.push(amountOf(building.gbarea));
    columns.farea.push(amountOf(building.farea));
    columns.shape.push(encodeShape(building.geometry));
  }
  return { source, parcels: table, buildings: columns };
}

const entries = (value: object, indent: string) =>
  Object.entries(value).map(([key, item]) => `${indent}${JSON.stringify(key)}: ${JSON.stringify(item)}`);

/** 写成文件：各列一行，数组写在一行里；楼的几何一栋一行 */
export function serializeBuildings(file: BuildingFile): string {
  const { shape, ...columns } = file.buildings;
  const shapes = shape.map(item => `      ${JSON.stringify(item)}`).join(',\n');
  return [
    '{',
    `  "source": ${JSON.stringify(file.source)},`,
    '  "parcels": {',
    entries(file.parcels, '    ').join(',\n'),
    '  },',
    '  "buildings": {',
    [...entries(columns, '    '), `    "shape": [\n${shapes}\n    ]`].join(',\n'),
    '  }',
    '}',
    ''
  ].join('\n');
}
