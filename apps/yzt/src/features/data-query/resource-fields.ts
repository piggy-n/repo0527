import { isEmptyValue, plainText } from '@/shared/map/feature-detail/fields';
import type { ResultRecord, TableFieldMeta } from './api';

// 结果表的动态全量列推导（方案 A）：复用 attribute-dict 全量字段映射表头名称，名称优先、无则展示字段代码

/** 结果表的一列 */
export interface ResultColumn {
  readonly prop: string;
  readonly label: string;
}

// 系统主键、区划分区与几何字段不在结果表数据列中展示（guid 专供固定操作列“定位”使用）
const HIDDEN_RESULT_FIELDS: ReadonlySet<string> = new Set([
  'guid',
  'region_code',
  'geom',
  'geometry',
  'shape',
  'the_geom'
]);

/**
 * 推导结果表全量列：有数据时以分页记录实际键为准（按 attribute-dict 顺序优先排列重要字段及已配置字段，
 * 其余未配置字段接在后面）；无数据时回退展示 attribute-dict 配置的列；名称优先展示，没有则展示字段代码
 */
export function buildResultColumns(
  allFields: readonly TableFieldMeta[],
  sampleRow?: Readonly<ResultRecord>
): ResultColumn[] {
  const columns: ResultColumn[] = [];
  const emitted = new Set<string>();
  if (sampleRow) {
    const rowKeys = new Map<string, string>();
    for (const key of Object.keys(sampleRow)) {
      const lower = key.toLowerCase();
      if (!HIDDEN_RESULT_FIELDS.has(lower) && !rowKeys.has(lower)) {
        rowKeys.set(lower, key);
      }
    }
    for (const meta of allFields) {
      const lower = meta.code.toLowerCase();
      const prop = rowKeys.get(lower);
      if (prop !== undefined && !emitted.has(lower)) {
        emitted.add(lower);
        columns.push({ prop, label: meta.name ?? prop });
      }
    }
    for (const [lower, prop] of rowKeys) {
      if (!emitted.has(lower)) {
        emitted.add(lower);
        columns.push({ prop, label: prop });
      }
    }
    return columns;
  }
  for (const meta of allFields) {
    const lower = meta.code.toLowerCase();
    if (!HIDDEN_RESULT_FIELDS.has(lower) && !emitted.has(lower)) {
      emitted.add(lower);
      columns.push({ prop: meta.code, label: meta.name ?? meta.code });
    }
  }
  return columns;
}

/** 表格单元格展示文本：空值与 -9999 / -999 等占位值返回空串，交由全局表格空值样式统一显示 "-" */
export function formatResultCell(value: unknown): string {
  return isEmptyValue(value) ? '' : plainText(value);
}

/** 图层的表名：资源代码_年份，同瓦片集的名称；查询接口的 layerCode 就是它 */
export function layerCodeOf(code: string, year: number): string {
  return `${code}_${year}`;
}
