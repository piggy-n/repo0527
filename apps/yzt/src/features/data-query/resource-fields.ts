import { isEmptyValue, plainText } from '@/shared/map/feature-detail/fields';
import type { ResultRecord, TableFieldMeta } from './api';

// 结果表的动态全量列推导（方案 A）：复用 attribute-dict 全量字段映射表头名称，名称优先、无则展示字段代码

/** 结果表的一列（携带重要、启用、已命名标记供表头列显示过滤使用） */
export interface ResultColumn {
  readonly prop: string;
  readonly label: string;
  readonly important: boolean;
  readonly enabled: boolean;
  readonly named: boolean;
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

const columnFromMeta = (prop: string, meta: TableFieldMeta): ResultColumn => ({
  prop,
  label: meta.name ?? prop,
  important: meta.important,
  enabled: meta.enabled,
  named: meta.name !== null
});

const unconfiguredColumn = (prop: string): ResultColumn => ({
  prop,
  label: prop,
  important: false,
  enabled: false,
  named: false
});

/**
 * 推导结果表全量列：有数据时取当页全部记录键的并集（避免首行字段为空被漏列，按 attribute-dict 顺序
 * 优先排列重要字段及已配置字段，其余未配置字段接在后面）；无数据时回退展示 attribute-dict 配置的列
 * （prop 统一转小写以和后端分页记录键保持一致）；名称优先展示，没有则展示字段代码
 */
export function buildResultColumns(
  allFields: readonly TableFieldMeta[],
  rows?: readonly Readonly<ResultRecord>[]
): ResultColumn[] {
  const columns: ResultColumn[] = [];
  const emitted = new Set<string>();
  if (rows && rows.length > 0) {
    const rowKeys = new Map<string, string>();
    for (const row of rows) {
      for (const key of Object.keys(row)) {
        const lower = key.toLowerCase();
        if (!HIDDEN_RESULT_FIELDS.has(lower) && !rowKeys.has(lower)) {
          rowKeys.set(lower, key);
        }
      }
    }
    for (const meta of allFields) {
      const lower = meta.code.toLowerCase();
      const prop = rowKeys.get(lower);
      if (prop !== undefined && !emitted.has(lower)) {
        emitted.add(lower);
        columns.push(columnFromMeta(prop, meta));
      }
    }
    for (const [lower, prop] of rowKeys) {
      if (!emitted.has(lower)) {
        emitted.add(lower);
        columns.push(unconfiguredColumn(prop));
      }
    }
    return columns;
  }
  for (const meta of allFields) {
    const lower = meta.code.toLowerCase();
    if (!HIDDEN_RESULT_FIELDS.has(lower) && !emitted.has(lower)) {
      emitted.add(lower);
      columns.push(columnFromMeta(lower, meta));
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
