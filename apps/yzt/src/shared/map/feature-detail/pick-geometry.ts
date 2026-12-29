import type { Geometry, Position } from 'geojson';
import type { LngLat, ScreenBox, ScreenPoint } from '@mx/map-core';
import type { ResourceGeometry } from '../../resource-catalog/catalog';

// 点选几何的公共纯函数（现状底图与数据查询共用）：屏幕容差、容差框和渲染几何到点击点的屏幕距离

/** 渲染要素的查询容差（屏幕像素）：面只取包含点击位置的，线、点同旧项目 */
export const PICK_TOLERANCES: Readonly<Record<ResourceGeometry, number>> = { fill: 0, line: 8, circle: 10 };

/** 以点击位置为中心的屏幕容差框 */
export function toleranceBox({ x, y }: ScreenPoint, tolerance: number): ScreenBox {
  return { from: { x: x - tolerance, y: y - tolerance }, to: { x: x + tolerance, y: y + tolerance } };
}

// 点到线段的距离
function segmentDistance(point: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const ratio = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
  return Math.hypot(point.x - a.x - ratio * dx, point.y - a.y - ratio * dy);
}

/**
 * 渲染几何到点击位置的屏幕距离：面为 0（面只查包含点击位置的），线取到各线段的最短距离，点取到点的距离；
 * 没有几何、投影不到时为无穷大
 */
export function screenDistance(
  geometry: Geometry | undefined,
  point: ScreenPoint,
  project: (lngLat: LngLat) => ScreenPoint | null
): number {
  const projectPosition = ([lng, lat]: Position): ScreenPoint | null =>
    lng === undefined || lat === undefined ? null : project([lng, lat]);
  const toPoint = (position: Position) => {
    const projected = projectPosition(position);
    return projected ? Math.hypot(projected.x - point.x, projected.y - point.y) : Infinity;
  };
  const toLine = (line: readonly Position[]) => {
    const projected = line.map(projectPosition);
    let nearest = Infinity;
    for (let index = 1; index < projected.length; index++) {
      const a = projected[index - 1];
      const b = projected[index];
      if (a && b) {
        nearest = Math.min(nearest, segmentDistance(point, a, b));
      }
    }
    return nearest;
  };
  if (!geometry) {
    return Infinity;
  }
  switch (geometry.type) {
    case 'Polygon':
    case 'MultiPolygon':
      return 0;
    case 'Point':
      return toPoint(geometry.coordinates);
    case 'MultiPoint':
      return Math.min(Infinity, ...geometry.coordinates.map(toPoint));
    case 'LineString':
      return toLine(geometry.coordinates);
    case 'MultiLineString':
      return Math.min(Infinity, ...geometry.coordinates.map(toLine));
    case 'GeometryCollection':
      break;
  }
  return Math.min(Infinity, ...geometry.geometries.map(part => screenDistance(part, point, project)));
}
