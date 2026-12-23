import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { Feature, FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';
import type { LngLat, ViewBounds } from '@mx/map-core';
import { z } from 'zod';
import { http } from '../../http/client';
import {
  createRegionCatalog,
  type RegionCatalog,
  type RegionCityInput,
  type RegionProvince
} from './region-catalog';
import { polygonBounds, type RegionBoundary } from './region-geometry';

/** 轻量区划目录接口（无信封数组） */
export const REGION_TREE_ENDPOINT = '/api/query/region/tree';

/** 全量区划边界几何接口（无信封数组） */
export const REGION_TREE_GEOMETRY_ENDPOINT = '/api/query/region/tree/geometry';

type PolygonRings = Position[][];
type RegionPolygonGeometry = Polygon | MultiPolygon;

interface RawTreeNode {
  readonly code: string;
  readonly name: string;
  readonly children?: readonly RawTreeNode[] | null;
}

// 坐标体量较大（约 15.5 万顶点），只校验顶层数组避免主线程逐点递归开销
const coordinates = <T>() => z.custom<T>(value => Array.isArray(value));

const polygonGeometrySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Polygon'), coordinates: coordinates<PolygonRings>() }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: coordinates<PolygonRings[]>() })
]);

interface RawGeometryNode {
  readonly code: string;
  readonly name: string;
  readonly geometry?: RegionPolygonGeometry | string | null;
  readonly children?: readonly RawGeometryNode[] | null;
}

const regionTreeNodeSchema: z.ZodType<RawTreeNode> = z.lazy(() =>
  z.object({
    code: z.string().min(1),
    name: z.string().min(1),
    children: z.array(regionTreeNodeSchema).nullish()
  })
);

const regionGeometryNodeSchema: z.ZodType<RawGeometryNode> = z.lazy(() =>
  z.object({
    code: z.string().min(1),
    name: z.string().min(1),
    geometry: z.union([polygonGeometrySchema, z.string()]).nullish(),
    children: z.array(regionGeometryNodeSchema).nullish()
  })
);

export const regionTreeResponseSchema = z.array(regionTreeNodeSchema);
export const regionGeometryResponseSchema = z.array(regionGeometryNodeSchema);

export type RegionTreeNode = z.infer<typeof regionTreeNodeSchema>;
export type RegionGeometryNode = z.infer<typeof regionGeometryNodeSchema>;

export interface BoundaryFeatureProperties {
  readonly code: string;
  readonly name: string;
}

export type BoundaryFeatureCollection = FeatureCollection<RegionPolygonGeometry, BoundaryFeatureProperties>;

/** 省、市、县三级行政区边界 GeoJSON 数据集 */
export type BoundaryCollections = Readonly<Record<'province' | 'city' | 'county', BoundaryFeatureCollection>>;

/** 全量区划几何接口整理后的索引：目录、按代码查询的边界、三级图层数据与点落区判定 */
export interface RegionGeometryData {
  readonly catalog: RegionCatalog;
  readonly boundaries: ReadonlyMap<string, RegionBoundary>;
  readonly collections: BoundaryCollections;
  readonly boundaryOf: (code: string) => RegionBoundary | undefined;
  /** 点所在区划代码（优先匹配区县，其次匹配无下级的市级单元如江苏省岛屿，省外返回 null） */
  readonly districtCodeAt: (lngLat: LngLat) => string | null;
}

interface LeafEntry {
  readonly code: string;
  readonly polygons: readonly PolygonRings[];
  readonly bounds: ViewBounds;
}

const DEFAULT_PROVINCE: RegionProvince = { code: '320000', name: '江苏省' };

function parseGeometry(raw: RegionPolygonGeometry | string | null | undefined): RegionPolygonGeometry | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    return polygonGeometrySchema.parse(JSON.parse(trimmed));
  }
  return raw;
}

const polygonsOf = (geometry: RegionPolygonGeometry): readonly PolygonRings[] =>
  geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;

function contains([west, south, east, north]: ViewBounds, [lng, lat]: LngLat): boolean {
  return lng >= west && lng <= east && lat >= south && lat <= north;
}

function featureOf(code: string, name: string, geometry: RegionPolygonGeometry): Feature<RegionPolygonGeometry, BoundaryFeatureProperties> {
  return { type: 'Feature', properties: { code, name }, geometry };
}

/** 按接口返回的完整区划树构建目录，不做任何节点过滤 */
export function buildRegionCatalog(roots: readonly RawTreeNode[]): RegionCatalog {
  const root = roots[0];
  if (!root) {
    return createRegionCatalog(DEFAULT_PROVINCE, []);
  }
  const province: RegionProvince = { code: root.code, name: root.name };
  const cities: RegionCityInput[] = (root.children ?? []).map(city => ({
    code: city.code,
    name: city.name,
    districts: (city.children ?? []).map(district => ({ code: district.code, name: district.name }))
  }));
  return createRegionCatalog(province, cities);
}

/** 按全量几何树构建目录、边界映射、三级边界集合与空间落区索引 */
export function buildRegionGeometryData(roots: readonly RawGeometryNode[]): RegionGeometryData {
  const catalog = buildRegionCatalog(roots);
  const boundaries = new Map<string, RegionBoundary>();
  const provinceFeatures: Feature<RegionPolygonGeometry, BoundaryFeatureProperties>[] = [];
  const cityFeatures: Feature<RegionPolygonGeometry, BoundaryFeatureProperties>[] = [];
  const countyFeatures: Feature<RegionPolygonGeometry, BoundaryFeatureProperties>[] = [];
  const districtLeaves: LeafEntry[] = [];
  const cityLeaves: LeafEntry[] = [];

  const registerBoundary = (code: string, geometry: RegionPolygonGeometry): LeafEntry => {
    const polygons = polygonsOf(geometry);
    const bounds = polygonBounds(polygons);
    boundaries.set(code, { code, geometry, bounds });
    return { code, polygons, bounds };
  };

  for (const province of roots) {
    const provinceGeometry = parseGeometry(province.geometry);
    if (provinceGeometry) {
      registerBoundary(province.code, provinceGeometry);
      provinceFeatures.push(featureOf(province.code, province.name, provinceGeometry));
    }
    for (const city of province.children ?? []) {
      const cityGeometry = parseGeometry(city.geometry);
      const children = city.children ?? [];
      if (cityGeometry) {
        const entry = registerBoundary(city.code, cityGeometry);
        cityFeatures.push(featureOf(city.code, city.name, cityGeometry));
        if (children.length === 0) {
          cityLeaves.push(entry);
        }
      }
      for (const district of children) {
        const districtGeometry = parseGeometry(district.geometry);
        if (districtGeometry) {
          const entry = registerBoundary(district.code, districtGeometry);
          countyFeatures.push(featureOf(district.code, district.name, districtGeometry));
          districtLeaves.push(entry);
        }
      }
    }
  }

  const leaves: readonly LeafEntry[] = [...districtLeaves, ...cityLeaves];
  const collections: BoundaryCollections = {
    province: { type: 'FeatureCollection', features: provinceFeatures },
    city: { type: 'FeatureCollection', features: cityFeatures },
    county: { type: 'FeatureCollection', features: countyFeatures }
  };

  return {
    catalog,
    boundaries,
    collections,
    boundaryOf: code => boundaries.get(code),
    districtCodeAt: lngLat => {
      for (const { code, polygons, bounds } of leaves) {
        const inside =
          contains(bounds, lngLat) &&
          polygons.some(rings => booleanPointInPolygon([...lngLat], { type: 'Polygon', coordinates: rings }));
        if (inside) {
          return code;
        }
      }
      return null;
    }
  };
}

/** 拉取轻量行政区划目录树 */
export function fetchRegionTree(signal?: AbortSignal): Promise<RegionCatalog> {
  return http
    .get(REGION_TREE_ENDPOINT, { schema: regionTreeResponseSchema, envelope: false, signal, silent: true })
    .then(buildRegionCatalog);
}

/** 拉取全量行政区划边界几何树 */
export function fetchRegionTreeGeometry(signal?: AbortSignal): Promise<RegionGeometryData> {
  return http
    .get(REGION_TREE_GEOMETRY_ENDPOINT, { schema: regionGeometryResponseSchema, envelope: false, signal, silent: true })
    .then(buildRegionGeometryData);
}
