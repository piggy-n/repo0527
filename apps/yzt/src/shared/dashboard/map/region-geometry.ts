import { geoMercator } from 'd3-geo';
import { simplify } from '@turf/simplify';
import { Path, Shape, Vector2 } from 'three';
import type { Feature, FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';
import { type RegionBoundaryLoader, sharedRegionBoundaryLoader } from '../../map/region/region-geometry';
import { DASHBOARD_CITIES } from '../cities';
import type { MapRegion } from './types';

export interface RegionGeometry {
  readonly code: string;
  readonly geometry: Polygon | MultiPolygon;
}

export interface RegionProperties {
  name: string;
  code: string;
}

export interface DashboardRegions {
  readonly regions: MapRegion[];
  readonly featureCollection: FeatureCollection<MultiPolygon, RegionProperties>;
  /** 形状坐标换回经纬度 [经度, 纬度]，是 regions 里投影的反算 */
  readonly unproject: (x: number, y: number) => [number, number];
}

/** 保留同市离散面和孔洞；展示简化只操作副本 */
export function prepareRegions(entries: readonly RegionGeometry[]): DashboardRegions {
  const features = DASHBOARD_CITIES.map(city => {
    const coordinates = entries.filter(entry => entry.code === city.code).flatMap(({ geometry }) =>
      geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);
    if (!coordinates.length) {
      throw new Error(`${city.name}边界缺失`);
    }
    const feature: Feature<MultiPolygon, RegionProperties> = {
      type: 'Feature',
      properties: { name: city.name, code: city.code },
      geometry: { type: 'MultiPolygon', coordinates }
    };
    return simplify(feature, { tolerance: 0.0006, highQuality: true, mutate: false });
  });
  const projection = geoMercator().center([119.15, 32.9]).scale(1000).translate([0, 0]);

  function project(coordinate: Position): [number, number] {
    const [longitude, latitude] = coordinate;
    const point = projection([longitude, latitude]);
    if (!point || !point.every(Number.isFinite)) {
      throw new Error('市界包含无法投影的坐标');
    }
    return point;
  }

  const rings = features.flatMap(feature => feature.geometry.coordinates.flatMap(polygon => polygon));
  const points = rings.flatMap(ring => ring.map(project));
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY);
  if (!Number.isFinite(span) || span <= 0) {
    throw new Error('市界范围为空');
  }
  const factor = 270 / span;
  const centerX = (maxX + minX) / 2;
  const centerY = (maxY + minY) / 2;
  const projectCoordinate = (coordinate: Position) => {
    const [x, y] = project(coordinate);
    return new Vector2((x - centerX) * factor, -(y - centerY) * factor);
  };
  return {
    featureCollection: { type: 'FeatureCollection', features },
    unproject: (x, y) => {
      // 墨卡托对有限的平面坐标都有反算
      const coordinate = projection.invert?.([x / factor + centerX, -y / factor + centerY]);
      if (!coordinate) {
        throw new Error('形状坐标无法换回经纬度');
      }
      return coordinate;
    },
    regions: features.map((feature, index) => ({
      code: DASHBOARD_CITIES[index].code,
      name: DASHBOARD_CITIES[index].name,
      anchor: DASHBOARD_CITIES[index].anchor,
      anchorPoint: projectCoordinate([...DASHBOARD_CITIES[index].anchor]),
      shapes: feature.geometry.coordinates.map(([outerRing, ...holes]) => {
        const shape = new Shape(outerRing.map(projectCoordinate));
        shape.holes = holes.map(ring => new Path(ring.map(projectCoordinate)));
        return shape;
      })
    }))
  };
}

/** 按驾驶舱 13 市清单取市界边界：业务页走共享区划几何查询缓存，脱离插件的浏览器测试回退到本地市界 */
export async function loadDashboardRegions(
  signal: AbortSignal,
  loader: Pick<RegionBoundaryLoader, 'load'> = sharedRegionBoundaryLoader()
): Promise<DashboardRegions> {
  signal.throwIfAborted();
  const entries = await Promise.all(
    DASHBOARD_CITIES.map(city => loader.load({ code: city.code, name: city.name, level: 'city', cityCode: city.code }))
  );
  signal.throwIfAborted();
  return prepareRegions(entries);
}
