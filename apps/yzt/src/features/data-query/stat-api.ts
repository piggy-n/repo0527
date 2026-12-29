import { z } from 'zod';
import { fetchFile } from '@/shared/file-transfer';
import { http } from '@/shared/http/client';

// 统计接口均返回标准 { success, code, data, msg } 信封；结构按 2026-12-24、12-25、12-28 实测确定

/** 统计指标代码：内置 COUNT（图斑数量）或按图层动态返回的数值字段代码（如 TBMJ、TBDLMJ、DCMJ 等） */
export const statIndicatorCodeSchema = z.string().min(1);

export type StatIndicatorCode = z.infer<typeof statIndicatorCodeSchema>;

/** 统计计算方法：求和、均值、占比 */
export const statMethodSchema = z.enum(['sum', 'avg', 'ratio']);

export type StatMethod = z.infer<typeof statMethodSchema>;

/** 空间统计关系：相交（默认）、包含、被包含 */
export const statRelationSchema = z.enum(['INTERSECTS', 'WITHIN', 'CONTAINS']);

export type StatRelation = z.infer<typeof statRelationSchema>;

const statLayerSchema = z.object({
  property: z.string(),
  year: z.number(),
  layerCode: z.string(),
  layerName: z.string(),
  datasetCode: z.string(),
  tableName: z.string()
});

export type StatLayer = z.infer<typeof statLayerSchema>;

const rawStatFieldSchema = z.object({
  name: z.string().nullable(),
  code: z.string(),
  fieldType: z.string(),
  selectable: z.boolean(),
  dict: z.string().nullable()
});

export interface StatField {
  readonly code: string;
  /** 后端未配置名称或为 "-" 时回退展示字段代码 */
  readonly name: string;
  readonly fieldType: string;
  readonly selectable: boolean;
  readonly dict: string | null;
}

const statFieldsSchema = z.array(rawStatFieldSchema).transform(rows =>
  rows.map((row): StatField => {
    const trimmed = row.name?.trim();
    const name = trimmed && trimmed !== '-' ? trimmed : row.code;
    return {
      code: row.code,
      name,
      fieldType: row.fieldType,
      selectable: row.selectable,
      dict: row.dict
    };
  })
);

const statIndicatorSchema = z.object({
  code: statIndicatorCodeSchema,
  name: z.string(),
  unit: z.string(),
  label: z.string(),
  fieldType: z.string().optional()
});

export type StatIndicator = z.infer<typeof statIndicatorSchema>;

const statAggregateItemSchema = z.object({
  code: z.string(),
  name: z.string(),
  count: z.number(),
  sum: z.number(),
  avg: z.number(),
  ratio: z.number()
});

export type StatAggregateItem = z.infer<typeof statAggregateItemSchema>;

// 空间几何统计时 xzqdm 为 null；无命中图斑时 max* / min* 为 null，items 为空数组
const statAggregateSchema = z.object({
  layerCode: z.string(),
  property: z.string(),
  year: z.number(),
  xzqdm: z.string().nullable(),
  dimension: z.string(),
  dimensionName: z.string(),
  indicator: statIndicatorCodeSchema,
  indicatorName: z.string(),
  unit: z.string(),
  categoryCount: z.number(),
  totalCount: z.number(),
  totalSum: z.number(),
  avgPerCategory: z.number(),
  maxName: z.string().nullable(),
  maxSum: z.number().nullable(),
  maxRatio: z.number().nullable(),
  minName: z.string().nullable(),
  minSum: z.number().nullable(),
  minRatio: z.number().nullable(),
  overview: z.string(),
  items: z.array(statAggregateItemSchema)
});

export type StatAggregateResult = z.infer<typeof statAggregateSchema>;

/** 获取统计维度字段的请求参数（POST /api/query-stat/fields） */
export interface StatFieldsParams {
  readonly layerCode: string;
  readonly property: string;
  readonly year: number;
  readonly conditions: string;
}

/** 获取统计指标列表的请求参数（POST /api/query-stat/indicators，与 /fields 入参一致） */
export type StatIndicatorsParams = StatFieldsParams;

/** 统计空间范围参数：行政区划传 xzqdm，空间范围（框选/多边形/SHP）传 GeoJSON 字符串与空间关系 */
export type StatScopeParams =
  | { readonly xzqdm: string }
  | { readonly geometry: string; readonly relation: StatRelation };

/** 按维度聚合统计 / 导出 CSV 的请求参数（对应后端 QueryStatParam） */
export type StatAggregateParams = StatScopeParams & {
  readonly layerCode: string;
  readonly property: string;
  readonly year: number;
  readonly conditions: string;
  readonly dimension: string;
  readonly indicator: StatIndicatorCode;
  readonly method: StatMethod;
};

/** 可选统计图层列表；静默失败由视图统一处理 */
export function fetchStatLayers(year?: number, signal?: AbortSignal) {
  return http.get('/api/query-stat/layers', {
    ...(year === undefined ? {} : { query: { year } }),
    schema: z.array(statLayerSchema),
    signal,
    silent: true
  });
}

/** 图层在当前属性条件下的统计维度字段列表（仅 conditions 涉及的字段 selectable 为 true） */
export function fetchStatFields(params: StatFieldsParams, signal?: AbortSignal) {
  return http.post('/api/query-stat/fields', params, {
    schema: statFieldsSchema,
    signal,
    silent: true
  });
}

/** 图层的统计指标列表（POST /api/query-stat/indicators，透传当前资源/查询参数，与 /fields 保持一致） */
export function fetchStatIndicators(params: StatIndicatorsParams, signal?: AbortSignal) {
  return http.post('/api/query-stat/indicators', params, {
    schema: z.array(statIndicatorSchema),
    signal,
    silent: true
  });
}

/** 按维度聚合统计；静默失败供视图执行无面积降级或展示重试 */
export function fetchStatAggregate(params: StatAggregateParams, signal?: AbortSignal) {
  return http.post('/api/query-stat/aggregate', params, {
    schema: statAggregateSchema,
    signal,
    silent: true
  });
}

/** 导出统计结果 CSV 文件流 */
export function exportStatCsv(params: StatAggregateParams, signal?: AbortSignal) {
  const scopePart = 'xzqdm' in params ? `${params.layerCode}_${params.xzqdm}` : params.layerCode;
  const fallbackName = `query_stat_${scopePart}_${params.dimension}_${params.indicator}.csv`;
  return fetchFile('/api/query-stat/export', {
    method: 'post',
    body: params,
    fallbackName,
    fallbackType: 'text/csv;charset=utf-8',
    signal
  });
}
