import type { MultiPolygon, Point, Polygon } from 'geojson';
import type { DemoBuildings } from './building-data';
import { DEMO_BUILDING_RESOURCE, DEMO_ENTERPRISE_RESOURCE } from './demo-resources';
import type { DemoEnterprise } from './enterprise-data';

// 演示资源的要素（docs/demo/industry-space.md）：Mock 的接口和瓦片按瓦片集取，各资源的数据第一次用到时才读

/** 一个要素：guid、几何和瓦片里的属性 */
export interface DemoFeature {
  readonly guid: string;
  readonly geometry: Point | Polygon | MultiPolygon;
  readonly properties: Readonly<Record<string, string | number>>;
}

/** Mock 的数据：各自第一次用到时读，之后共用 */
export interface DemoData {
  readonly enterprises: () => Promise<readonly DemoEnterprise[]>;
  readonly buildings: () => Promise<DemoBuildings>;
}

/** 按瓦片集取要素 */
export type DemoFeatureSources = ReadonlyMap<string, () => Promise<readonly DemoFeature[]>>;

// 同一份企业点数据只换一次（搜索的测试一次查几千遍）
const POINTS = new WeakMap<readonly DemoEnterprise[], readonly DemoFeature[]>();

function pointsOf(enterprises: readonly DemoEnterprise[]): readonly DemoFeature[] {
  const cached = POINTS.get(enterprises);
  if (cached) {
    return cached;
  }
  const points = enterprises.map(
    ({ guid, lngLat: [lng, lat], properties }): DemoFeature => ({
      guid,
      geometry: { type: 'Point', coordinates: [lng, lat] },
      properties
    })
  );
  POINTS.set(enterprises, points);
  return points;
}

/** 演示资源表里每个资源的瓦片集和它的要素 */
export function demoFeatureSources({ enterprises, buildings }: DemoData): DemoFeatureSources {
  return new Map([
    [DEMO_ENTERPRISE_RESOURCE.tileset, () => enterprises().then(pointsOf)],
    [DEMO_BUILDING_RESOURCE.tileset, () => buildings().then(data => data.buildings)]
  ]);
}
