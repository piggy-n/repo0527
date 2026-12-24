import { z } from 'zod';
import { fetchFile } from '@/shared/file-transfer';
import { http } from '@/shared/http/client';

// 统计接口均返回标准 { success, code, data, msg } 信封；结构按 2026-12-24 实测确定

/** 统计指标代码：图斑数量、图斑面积 */
export const statIndicatorCodeSchema = z.enum(['COUNT', 'TBMJ']);

export type StatIndicatorCode = z.infer<typeof statIndicatorCodeSchema>;

/** 统计计算方法：求和、均值、占比 */
export const statMethodSchema = z.enum(['sum', 'avg', 'ratio']);

export type StatMethod = z.infer<typeof statMethodSchema>;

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
  label: z.string()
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

// 无命中图斑时 max* / min* 返回 null，items 为空数组
const statAggregateSchema = z.object({
  property: z.string(),
  year: z.number(),
  xzqdm: z.string(),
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

/** 按维度聚合统计 / 导出 CSV 的请求参数 */
export interface StatAggregateParams {
  readonly property: string;
  readonly year: number;
  readonly xzqdm: string;
  readonly dimension: string;
  readonly indicator: StatIndicatorCode;
  readonly method: StatMethod;
}

/** 可选统计图层列表；静默失败由视图统一处理 */
export function fetchStatLayers(year?: number, signal?: AbortSignal) {
  return http.get('/api/query-stat/layers', {
    ...(year === undefined ? {} : { query: { year } }),
    schema: z.array(statLayerSchema),
    signal,
    silent: true
  });
}

/** 图层某年份的可选统计维度字段列表 */
export function fetchStatFields(property: string, year: number, signal?: AbortSignal) {
  return http.get('/api/query-stat/fields', {
    query: { property, year },
    schema: statFieldsSchema,
    signal,
    silent: true
  });
}

/** 固定统计指标列表（图斑数量、图斑面积） */
export function fetchStatIndicators(signal?: AbortSignal) {
  return http.get('/api/query-stat/indicators', {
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
  const fallbackName = `query_stat_${params.property}_${params.year}_${params.xzqdm}_${params.dimension}_${params.indicator}.csv`;
  return fetchFile('/api/query-stat/export', {
    method: 'post',
    body: params,
    fallbackName,
    fallbackType: 'text/csv;charset=utf-8',
    signal
  });
}
