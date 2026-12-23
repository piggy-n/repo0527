import type { MultiPolygon, Polygon, Position } from 'geojson';
import cityFile from '../boundary/data/jiangsu-city.json?raw';
import countyFile from '../boundary/data/jiangsu-county.json?raw';
import provinceFile from '../boundary/data/jiangsu-province.json?raw';
import type { RegionGeometryNode, RegionTreeNode } from './api';
import { districtsOf, JIANGSU_CITIES } from './region-catalog';
import { boundaryCode } from './region-geometry';

type PolygonGeometry = Polygon | MultiPolygon;

interface RawFeature {
  readonly properties: { readonly code: string; readonly name: string };
  readonly geometry: PolygonGeometry;
}

let cachedTree: RegionTreeNode[] | undefined;
let cachedGeometry: RegionGeometryNode[] | undefined;

function mergePolygons(features: readonly RawFeature[]): Map<string, PolygonGeometry> {
  const grouped = new Map<string, Position[][][]>();
  for (const { properties, geometry } of features) {
    const code = boundaryCode(properties.code);
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    grouped.set(code, [...(grouped.get(code) ?? []), ...polygons]);
  }
  return new Map(
    [...grouped].map(([code, polygons]) => [
      code,
      polygons.length === 1
        ? { type: 'Polygon', coordinates: polygons[0] }
        : { type: 'MultiPolygon', coordinates: polygons }
    ])
  );
}

/** 构造与 /api/query/region/tree 一致的测试响应（13 市 95 区县） */
export function regionTreeResponse(): RegionTreeNode[] {
  cachedTree ??= [
    {
      code: '320000',
      name: '江苏省',
      children: JIANGSU_CITIES.map(city => ({
        code: city.code,
        name: city.name,
        children: districtsOf(city.code).map(district => ({
          code: district.code,
          name: district.name,
          children: []
        }))
      }))
    }
  ];
  return cachedTree;
}

/** 构造与 /api/query/region/tree/geometry 一致的测试响应（省、市、区县几何来自仓库静态边界） */
export function regionGeometryResponse(): RegionGeometryNode[] {
  if (!cachedGeometry) {
    const provinceJson = JSON.parse(provinceFile) as { features: RawFeature[] };
    const cityJson = JSON.parse(cityFile) as { features: RawFeature[] };
    const countyJson = JSON.parse(countyFile) as { features: RawFeature[] };
    const provincePolygons = provinceJson.features.flatMap(({ geometry }) =>
      geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
    );
    const cityMap = mergePolygons(cityJson.features);
    const countyMap = mergePolygons(countyJson.features);
    cachedGeometry = [
      {
        code: '320000',
        name: '江苏省',
        geometry: { type: 'MultiPolygon', coordinates: provincePolygons },
        children: JIANGSU_CITIES.map(city => ({
          code: city.code,
          name: city.name,
          geometry: cityMap.get(city.code) ?? null,
          children: districtsOf(city.code).map(district => ({
            code: district.code,
            name: district.name,
            geometry: countyMap.get(district.code) ?? null,
            children: []
          }))
        }))
      }
    ];
  }
  return cachedGeometry;
}
