import type { Geometry, MultiPolygon, Point, Polygon } from 'geojson';
import { z } from 'zod';
import { http } from '@/shared/http/client';
import { geometryTextSchema } from '@/shared/map/geometry-schema';

// 要素查询接口（ADR 0047 第 8 节）：成功时没有信封，失败时返回信封；结构按 2026-10-14 实测确定（docs/archive/migration.md）

/** 查询接口返回的一条记录：字段按资源不同，由调用方按需读取 */
const featureRecordSchema = z.record(z.string(), z.unknown());

export type FeatureRecord = z.infer<typeof featureRecordSchema>;

// 分页插件的返回还有 pageNum、pages 等字段，用不到
const featurePageSchema = z.object({ total: z.number(), list: z.array(featureRecordSchema) });

export type FeaturePage = z.infer<typeof featurePageSchema>;

// 几何接口的 geom 是 GeoJSON 字符串
const featureGeometriesSchema = z.array(z.object({ guid: z.string(), geom: geometryTextSchema }));

// 取完整几何：范围查询返回的几何会被裁到查询范围内，用"全世界"加条件
const WORLD = JSON.stringify({
  type: 'Polygon',
  coordinates: [
    [
      [-180, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85]
    ]
  ]
});

// 属性查询要带行政区，查全省
const PROVINCE_CODE = '320000';

const GUID_PATTERN = /^[0-9a-f]{32}$/;

/** 要素主键 guid：32 位十六进制（瓦片和查询接口里都是） */
export function isFeatureGuid(value: unknown): value is string {
  return typeof value === 'string' && GUID_PATTERN.test(value);
}

/** guid 拼成查询条件；格式不对时抛错，不发请求 */
export function guidCondition(guid: string): string {
  if (!GUID_PATTERN.test(guid)) {
    throw new Error(`要素主键格式不对：${guid}`);
  }
  return `"guid" = '${guid}'`;
}

/** 和这个点或范围相交的要素（只有属性），分页；图层编码是"资源编码_年份" */
export function queryFeaturesAt(
  layerCode: string,
  geometry: Point | Polygon | MultiPolygon,
  { pageNum, pageSize }: { readonly pageNum: number; readonly pageSize: number },
  signal?: AbortSignal
) {
  const query = { layerCode, geometry: JSON.stringify(geometry), relation: 'INTERSECTS', pageNum, pageSize };
  return http.get('/api/query/scope/geojson/page', {
    schema: featurePageSchema,
    envelope: false,
    silent: true,
    query,
    signal
  });
}

/** 按 guid 查属性 */
export function queryFeatureAttributes(layerCode: string, guid: string, signal?: AbortSignal) {
  const query = { layerCode, xzqdm: PROVINCE_CODE, conditions: guidCondition(guid), pageNum: 1, pageSize: 2 };
  return http.get('/api/query/attr/page', { schema: featurePageSchema, envelope: false, silent: true, query, signal });
}

/** 按 guid 查完整几何 */
export function queryFeatureGeometries(layerCode: string, guid: string, signal?: AbortSignal) {
  const query = { layerCode, geometry: WORLD, relation: 'INTERSECTS', conditions: guidCondition(guid) };
  return http.get('/api/query/scope/geojson', {
    schema: featureGeometriesSchema,
    envelope: false,
    silent: true,
    query,
    signal
  });
}

/** 要素的详情：属性和完整几何 */
export interface FeatureDetail {
  readonly properties: FeatureRecord;
  readonly geometry: Geometry;
}

/** 并行查属性和完整几何；不是恰好一条时抛错（ADR 0047 第 3 节） */
export async function fetchFeatureDetail(
  layerCode: string,
  guid: string,
  signal?: AbortSignal
): Promise<FeatureDetail> {
  const [attributes, geometries] = await Promise.all([
    queryFeatureAttributes(layerCode, guid, signal),
    queryFeatureGeometries(layerCode, guid, signal)
  ]);
  const [properties] = attributes.list;
  const [shape] = geometries;
  if (attributes.list.length === 0 || geometries.length === 0) {
    throw new Error('没有找到这个要素的完整信息');
  }
  if (attributes.list.length > 1 || geometries.length > 1 || !properties || !shape) {
    throw new Error('主键对应多条记录，无法确定要素');
  }
  return { properties, geometry: shape.geom };
}
