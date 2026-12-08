import type { Geometry, MultiPolygon, Point, Polygon } from 'geojson';
import { z } from 'zod';
import { appConfig } from '@/shared/config/app-config';
import { http } from '@/shared/http/client';
import { geometryTextSchema } from '@/shared/map/geometry-schema';
import type { SearchSpec } from './detail-fields';
import { type IndustryStats, industryStatsSchema } from './industry-stats';
import { builtInMinZooms, type ResourceMinZooms, resourceMinZoomsSchema } from './min-zooms';

// 结构按 2026-10-09、10-11 实测的返回确定（docs/archive/migration.md）；resource（所属分类名）与分类路径重复，不声明
const resourceLayerSchema = z.object({
  code: z.string(),
  name: z.string(),
  geoType: z.enum(['Polygon', 'Line', 'Point']),
  // 升序，至少一年；后端按"图层 × 年份"逐条返回，同一个 code 会重复出现
  yearList: z.array(z.number().int()).nonempty()
});

export type ResourceTreeLayer = z.infer<typeof resourceLayerSchema>;

/** 分类节点：都带 children（可能为空），图层节点没有；有的分类 code 是 null */
export interface ResourceTreeCategory {
  readonly code: string | null;
  readonly name: string;
  readonly children: readonly ResourceTreeNode[];
}

export type ResourceTreeNode = ResourceTreeCategory | ResourceTreeLayer;

const resourceCategorySchema: z.ZodType<ResourceTreeCategory> = z.object({
  code: z.string().nullable(),
  name: z.string(),
  // 有没有 children 区分分类和图层：先按分类解析，没有 children 的才是图层
  get children() {
    return z.array(z.union([resourceCategorySchema, resourceLayerSchema]));
  }
});

// 只用来分出分类和图层，字段由上面的 schema 校验
const rawNodesSchema = z.array(z.unknown());
const rawNodeSchema = z.looseObject({ children: rawNodesSchema.optional() });

// 去掉校验不过的图层节点，记进 dropped；分类节点、不是对象的节点原样留给 schema，结构不对时整棵树仍然不合格
function dropInvalidLayers(nodes: readonly unknown[], dropped: unknown[]): unknown[] {
  return nodes.flatMap(node => {
    const raw = rawNodeSchema.safeParse(node);
    if (!raw.success) {
      return [node];
    }
    if (raw.data.children !== undefined) {
      return [{ ...raw.data, children: dropInvalidLayers(raw.data.children, dropped) }];
    }
    if (resourceLayerSchema.safeParse(node).success) {
      return [node];
    }
    dropped.push(node);
    return [];
  });
}

// 后端登记不全的图层（2026-11-18 192.168.1.180 上 bgdc_dltb_czc 的 geoType 是 null）只跳过这一个，不让整棵树失败
const resourceTreeSchema = z.preprocess((data: unknown) => {
  const nodes = rawNodesSchema.safeParse(data);
  if (!nodes.success) {
    return data;
  }
  const dropped: unknown[] = [];
  const tree = dropInvalidLayers(nodes.data, dropped);
  if (dropped.length > 0) {
    console.warn('[resource-map] 资源树里有登记不全的图层，先不显示', dropped);
  }
  return tree;
}, z.array(resourceCategorySchema));

/** 现状底图的资源树（ADR 0041）：顶层是基础库、公共库、主题库、三区三线四个分组；失败由资源列表显示并重试，不弹全局提示 */
export function fetchResourceTree(signal?: AbortSignal) {
  return http.get('/resource-map/base/tree', { schema: resourceTreeSchema, signal, silent: true });
}

/**
 * 部署的最小显示级别（ADR 0137）：文件读不到或不合法时用构建带上的层级，不让一个配置文件拦住地图；
 * 带上时间戳绕过缓存，换了文件刷新就生效，不用改 nginx
 */
export async function fetchResourceMinZooms(signal?: AbortSignal): Promise<ResourceMinZooms> {
  if (!appConfig.resourceMinZoomEnabled) {
    return {};
  }
  const url = new URL(`${import.meta.env.BASE_URL}resource-min-zooms.json`, window.location.href);
  url.searchParams.set('t', String(Date.now()));
  try {
    return await http.get(url.href, { schema: resourceMinZoomsSchema, envelope: false, signal, silent: true });
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    console.warn('[resource-map] 读不到部署的最小显示级别，用构建带上的层级', error);
    return builtInMinZooms();
  }
}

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

// 详情的属性（attr/byId，2026-12-08 实测）：成功时没有信封，按资源管理的属性结构描述表列出字段，重要字段在前；
// 没配名称的字段 name 是"-"，有的资源是字段编码本身；绑了字典的字段值已换成名称；不含 guid 和几何，查不到时是空数组
// 后端没配名称时给"-"或字段编码本身，空的、只差大小写的同样算没配
function configuredName(code: string, name: string): string | null {
  const trimmed = name.trim();
  return trimmed === '' || trimmed === '-' || trimmed.toLowerCase() === code.toLowerCase() ? null : trimmed;
}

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
      name: configuredName(code, name),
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

/** 挂接汇总一次取的条数：挂接的记录比它多时不汇总，不算半份 */
export const RELATED_PAGE_SIZE = 1000;

/**
 * 挂接在要素上的记录（详情里按编号汇总）：field 等于这个 guid 的全部记录，查全省；
 * 总数比取到的多时抛错（后端一页给得比 RELATED_PAGE_SIZE 少时也是），字段名、guid 不对时抛错、不发请求
 */
export async function queryRelatedRecords(
  layerCode: string,
  field: string,
  guid: string,
  signal?: AbortSignal
): Promise<FeatureRecord[]> {
  const conditions = guidEquals(field, guid);
  const query = { layerCode, xzqdm: PROVINCE_CODE, conditions, pageNum: 1, pageSize: RELATED_PAGE_SIZE };
  const page = await http.get('/api/query/attr/page', {
    schema: featurePageSchema,
    envelope: false,
    silent: true,
    query,
    signal
  });
  if (page.total > page.list.length) {
    throw new Error(`共 ${page.total} 条，只取到 ${page.list.length} 条`);
  }
  return page.list;
}

// 统一社会信用代码（GB 32100）：18 位，数字和除 I、O、S、V、Z 以外的大写字母；不验校验位
const USCC_PATTERN = /^[0-9A-HJ-NP-RTUWXY]{18}$/;
// LIKE 的通配符和转义符：从输入里去掉，按字面包含查
const LIKE_SPECIALS = /[%_\\]/g;

/** 搜索的条件 */
export interface SearchCondition {
  /** attr/page 的 conditions */
  readonly conditions: string;
  /** 按名称包含查时是整理过的关键字（结果里标出来）；按代码精确查时为 null */
  readonly match: string | null;
}

/**
 * 搜索框的输入拼成属性查询的条件：登记了代码字段、输入是 18 位统一社会信用代码（不分大小写）时按代码精确查，
 * 否则按名称包含查（去掉 % _ \，单引号写两次）；整理后没有字时为 null，不查。
 * 不抛错：拥有者在 computed 里调用（AGENTS.md），字段名由 detail-fields.test.ts 的登记检查保证
 */
export function searchCondition({ name, code }: SearchSpec, keyword: string): SearchCondition | null {
  const text = keyword.trim();
  const upper = text.toUpperCase();
  if (code && USCC_PATTERN.test(upper)) {
    return { conditions: `"${code}" = '${upper}'`, match: null };
  }
  const words = text.replaceAll(LIKE_SPECIALS, '').trim();
  return words === '' ? null : { conditions: `"${name}" LIKE '%${words.replaceAll("'", "''")}%'`, match: words };
}

/** 按条件查属性（全省，不按区划，用户 2026-12-01），分页；条件由 searchCondition 给出，图层编码是"资源编码_年份" */
export function searchFeatures(
  layerCode: string,
  conditions: string,
  { pageNum, pageSize }: { readonly pageNum: number; readonly pageSize: number },
  signal?: AbortSignal
) {
  const query = { layerCode, xzqdm: PROVINCE_CODE, conditions, pageNum, pageSize };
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

/**
 * 产业统计（契约见 docs/modules/industry-stats.md）：xzqdm 是 6 位区划代码，全省是 320000；
 * 回显的区划和查的不一样时抛错（面板按它认数据是哪个区划的）。失败由统计面板显示并重试，不弹全局提示
 */
export async function fetchIndustryStats(xzqdm: string, signal?: AbortSignal): Promise<IndustryStats> {
  const stats = await http.get('/api/statistics/industry-space', {
    schema: industryStatsSchema,
    silent: true,
    query: { xzqdm },
    signal
  });
  if (stats.xzqdm !== xzqdm) {
    throw new Error(`返回的是 ${stats.xzqdm} 的统计，不是 ${xzqdm} 的`);
  }
  return stats;
}
