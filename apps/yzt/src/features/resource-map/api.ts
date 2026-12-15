import type { MultiPolygon, Point, Polygon } from 'geojson';
import { z } from 'zod';
import { http } from '@/shared/http/client';
import {
  type FeatureRecord,
  featureRecordSchema,
  guidEquals
} from '@/shared/map/feature-detail/api';
import { type IndustryStats, industryStatsSchema } from './industry-stats';

export {
  type FeatureDetail,
  type FeatureField,
  type FeatureRecord,
  fetchFeatureDetail,
  guidCondition,
  guidEquals,
  isFeatureGuid,
  queryFeatureAttributes,
  queryFeatureGeometries
} from '@/shared/map/feature-detail/api';

// 要素查询接口（ADR 0047 第 8 节）：成功时没有信封，失败时返回信封；结构按 2026-10-14 实测确定（docs/archive/migration.md）

// 分页插件的返回还有 pageNum、pages 等字段，用不到
const featurePageSchema = z.object({ total: z.number(), list: z.array(featureRecordSchema) });

export type FeaturePage = z.infer<typeof featurePageSchema>;

// 属性查询要带行政区，查全省
const PROVINCE_CODE = '320000';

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
