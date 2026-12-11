import type { Geometry } from 'geojson';
import { z } from 'zod';
import { http } from '../../http/client';
import { geometryTextSchema } from '../geometry-schema';

// 要素详情与几何查询接口（ADR 0047 第 8 节、ADR 0185）：成功时没有信封，失败时返回信封

/** 查询接口返回的一条记录：字段按资源不同，由调用方按需读取 */
export const featureRecordSchema = z.record(z.string(), z.unknown());

export type FeatureRecord = z.infer<typeof featureRecordSchema>;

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

const GUID_PATTERN = /^[0-9a-f]{32}$/;

/** 要素主键 guid：32 位十六进制（瓦片和查询接口里都是） */
export function isFeatureGuid(value: unknown): value is string {
  return typeof value === 'string' && GUID_PATTERN.test(value);
}

// 写进条件双引号里的字段：小写的属性名
const FIELD_PATTERN = /^[a-z][a-z0-9_]*$/;

/** 这个字段等于 guid 的查询条件；guid 格式不对、字段不是小写的属性名时抛错，不发请求 */
export function guidEquals(field: string, guid: string): string {
  if (!GUID_PATTERN.test(guid)) {
    throw new Error(`要素主键格式不对：${guid}`);
  }
  if (!FIELD_PATTERN.test(field)) {
    throw new Error(`字段名不对：${field}`);
  }
  return `"${field}" = '${guid}'`;
}

/** guid 拼成查询条件；格式不对时抛错，不发请求 */
export function guidCondition(guid: string): string {
  return guidEquals('guid', guid);
}

/** 后端没配名称时给"-"或字段编码本身，空的、只差大小写的同样算没配 */
export function configuredFieldName(code: string, name: string | null | undefined): string | null {
  const trimmed = name?.trim() ?? '';
  return trimmed === '' || trimmed === '-' || trimmed.toLowerCase() === code.toLowerCase() ? null : trimmed;
}

// 详情的属性（attr/byId，2026-12-08 实测）：成功时没有信封，按资源管理的属性结构描述表列出字段，重要字段在前；
// 没配名称的字段 name 是"-"，有的资源是字段编码本身；绑了字典的字段值已换成名称；不含 guid 和几何，查不到时是空数组
const featureFieldsSchema = z
  .array(
    z.object({
      code: z.string(),
      name: z.string(),
      value: z.unknown(),
      important: z.enum(['true', 'false']).nullable()
    })
  )
  .transform(rows => ({
    fields: rows.map(({ code, name, important }) => ({
      code,
      name: configuredFieldName(code, name),
      important: important === 'true'
    })),
    properties: Object.fromEntries(rows.map(({ code, value }) => [code, value]))
  }));

/** 详情的一个字段：后端配的名称（没配时为 null）和是否重要字段，值在 FeatureDetail 的 properties 里 */
export type FeatureField = z.output<typeof featureFieldsSchema>['fields'][number];

/** 按 guid 查详情的属性：字段的配置，和按字段编码取值的属性；guid 格式不对时同步抛错，不发请求 */
export function queryFeatureAttributes(layerCode: string, guid: string, signal?: AbortSignal) {
  if (!GUID_PATTERN.test(guid)) {
    throw new Error(`要素主键格式不对：${guid}`);
  }
  const query = { layerCode, id: guid };
  return http.get('/api/query/attr/byId', { schema: featureFieldsSchema, envelope: false, silent: true, query, signal });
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

/** 要素的详情：属性、字段的配置（顺序同接口）和完整几何 */
export interface FeatureDetail {
  readonly properties: FeatureRecord;
  readonly fields: readonly FeatureField[];
  readonly geometry: Geometry;
}

/** 并行查属性和完整几何；属性查不到、几何不是恰好一条时抛错（ADR 0047 第 3 节） */
export async function fetchFeatureDetail(
  layerCode: string,
  guid: string,
  signal?: AbortSignal
): Promise<FeatureDetail> {
  const [{ fields, properties }, geometries] = await Promise.all([
    queryFeatureAttributes(layerCode, guid, signal),
    queryFeatureGeometries(layerCode, guid, signal)
  ]);
  const [shape] = geometries;
  if (fields.length === 0 || geometries.length === 0) {
    throw new Error('没有找到这个要素的完整信息');
  }
  if (geometries.length > 1 || !shape) {
    throw new Error('主键对应多条记录，无法确定要素');
  }
  return { properties, fields, geometry: shape.geom };
}
