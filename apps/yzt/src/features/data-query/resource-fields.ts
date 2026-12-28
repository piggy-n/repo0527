import { isEmptyValue, plainText } from '@/shared/map/feature-detail/fields';
import type { ResultRecord, TableFieldMeta } from './api';

// 结果表的动态全量列推导（方案 A）：复用 attribute-dict 全量字段映射表头名称，名称优先、无则展示字段代码

/** 结果表的一列（携带重要、启用、已命名与数值列标记供列显示过滤及数值轻格式化使用） */
export interface ResultColumn {
  readonly prop: string;
  readonly label: string;
  readonly important: boolean;
  readonly enabled: boolean;
  readonly named: boolean;
  /** 仅当样本值均为有限数值且不属于编码/年份/标识类字段时为 true */
  readonly numeric?: boolean;
}

/** 单元格轻格式化结果：仅当数值经千分位或小数截断与原始文本不同时附带完整原值提示 */
export interface FormattedResultCell {
  readonly text: string;
  readonly rawTooltip?: string;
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

// 标识、编码、年份与序号类字段即便后端以 number 返回也不做千分位/小数格式化
const NON_NUMERIC_EXACT_FIELDS: ReadonlySet<string> = new Set([
  'sjnf',
  'year',
  'nf',
  'bsm',
  'wybm',
  'ysdm',
  'tbbh',
  'tbybh',
  'dlbm',
  'kcdlbm',
  'qsdwdm',
  'zldwdm',
  'tbxhdm',
  'zzsxdm',
  'czcsxm',
  'xzqdm',
  'cc',
  'id',
  'fid',
  'objectid',
  'gid',
  'xh',
  'code',
  'bm',
  'dm'
]);

const NON_NUMERIC_SUFFIXES = ['_dm', '_bm', '_bh', '_id', '_nf', '_code', '_year', '_xh', 'dm', 'bm', 'bh', 'nf'];
const NON_NUMERIC_LABEL_RE = /(编码|代码|编号|标识码|年份|序号|电话|邮编)/;

function isIdentifierColumn(prop: string, label: string): boolean {
  const lower = prop.toLowerCase();
  if (NON_NUMERIC_EXACT_FIELDS.has(lower)) {
    return true;
  }
  if (NON_NUMERIC_SUFFIXES.some(suffix => lower.endsWith(suffix))) {
    return true;
  }
  return NON_NUMERIC_LABEL_RE.test(label);
}

function isNumericColumn(prop: string, label: string, rows: readonly Readonly<ResultRecord>[]): boolean {
  if (isIdentifierColumn(prop, label)) {
    return false;
  }
  let hasNumber = false;
  for (const row of rows) {
    const value = row[prop];
    if (isEmptyValue(value)) {
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return false;
    }
    hasNumber = true;
  }
  return hasNumber;
}

const columnFromMeta = (prop: string, meta: TableFieldMeta, numeric: boolean): ResultColumn => ({
  prop,
  label: meta.name ?? prop,
  important: meta.important,
  enabled: meta.enabled,
  named: meta.name !== null,
  ...(numeric ? { numeric: true } : {})
});

const unconfiguredColumn = (prop: string, numeric: boolean): ResultColumn => ({
  prop,
  label: prop,
  important: false,
  enabled: false,
  named: false,
  ...(numeric ? { numeric: true } : {})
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
        const label = meta.name ?? prop;
        columns.push(columnFromMeta(prop, meta, isNumericColumn(prop, label, rows)));
      }
    }
    for (const [lower, prop] of rowKeys) {
      if (!emitted.has(lower)) {
        emitted.add(lower);
        columns.push(unconfiguredColumn(prop, isNumericColumn(prop, prop, rows)));
      }
    }
    return columns;
  }
  for (const meta of allFields) {
    const lower = meta.code.toLowerCase();
    if (!HIDDEN_RESULT_FIELDS.has(lower) && !emitted.has(lower)) {
      emitted.add(lower);
      columns.push(columnFromMeta(lower, meta, false));
    }
  }
  return columns;
}

/**
 * 表格单元格展示文本与原值提示：空值与 -9999 / -999 等占位值返回空串（交由全局表格空值样式显示 "-"）；
 * 数值列对有限数字做千分位与最多 4 位小数整理（极小非零数保留有效精度不抹零），仅整理后文本与原值不同时返回 rawTooltip
 */
export function formatResultCellDetail(value: unknown, numeric = false): FormattedResultCell {
  if (isEmptyValue(value)) {
    return { text: '' };
  }
  if (!numeric || typeof value !== 'number' || !Number.isFinite(value)) {
    return { text: plainText(value) };
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  const raw = String(normalized);
  if (normalized === 0) {
    return { text: '0' };
  }
  if (Math.abs(normalized) < 0.0001) {
    return { text: raw };
  }
  const formatted = normalized.toLocaleString('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4
  });
  return formatted === raw ? { text: formatted } : { text: formatted, rawTooltip: raw };
}

/** 表格单元格展示文本：空值与 -9999 / -999 等占位值返回空串，交由全局表格空值样式统一显示 "-" */
export function formatResultCell(value: unknown, numeric = false): string {
  return formatResultCellDetail(value, numeric).text;
}

/** 结果表列排序状态 */
export interface ResultSortState {
  readonly prop: string;
  readonly order: 'ascending' | 'descending';
}

/**
 * 按指定列对当页记录做稳定客户端排序：空值与 -9999 / -999 占位值始终排在末尾；
 * 数值比较优先，文本按中文序自然排序（供 ElTable 渲染与详情连续翻页共用同一展示顺序）
 */
export function sortResultRows(
  rows: readonly ResultRecord[],
  sort: ResultSortState | null
): readonly ResultRecord[] {
  if (!sort || rows.length <= 1) {
    return rows;
  }
  const { prop, order } = sort;
  const direction = order === 'ascending' ? 1 : -1;
  return rows.toSorted((rowA, rowB) => {
    const rawA = rowA[prop];
    const rawB = rowB[prop];
    const emptyA = isEmptyValue(rawA);
    const emptyB = isEmptyValue(rawB);
    if (emptyA && emptyB) {
      return 0;
    }
    if (emptyA) {
      return 1;
    }
    if (emptyB) {
      return -1;
    }
    if (typeof rawA === 'number' && typeof rawB === 'number' && Number.isFinite(rawA) && Number.isFinite(rawB)) {
      return (rawA - rawB) * direction;
    }
    return plainText(rawA).localeCompare(plainText(rawB), 'zh-CN', { numeric: true }) * direction;
  });
}

/** 图层的表名：资源代码_年份，同瓦片集的名称；查询接口的 layerCode 就是它 */
export function layerCodeOf(code: string, year: number): string {
  return `${code}_${year}`;
}
