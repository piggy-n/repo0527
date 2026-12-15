import type { FeatureRecord } from './api';
import type { RelatedRow, RelatedSpec } from './detail-fields';
import type { FeatureRow } from './feature-query';
import { amountValue, type FieldFormat, formatFieldValue, type FormattedValue } from './field-format';

// 详情里按编号汇总挂接的资源（docs/config/resource-registry.md"挂接汇总怎么登记"）：取哪一年、各行的值、详情的行

/** 挂接的记录的加载状态；name 是挂接资源的名称（失败时写进提示） */
export type RelatedStatus =
  | { readonly kind: 'loading'; readonly name: string }
  | { readonly kind: 'ready'; readonly name: string; readonly records: readonly FeatureRecord[] }
  | { readonly kind: 'failed'; readonly name: string; readonly error: unknown };

/** 挂接资源取哪一年：不晚于本要素年份的最近一年（years 升序）；都比它晚时为 null */
export function relatedYear(years: readonly number[], year: number): number | null {
  return years.findLast(item => item <= year) ?? null;
}

// 字段的值：先按原样的字段名，没有时不分大小写找
function valueOf(record: Readonly<FeatureRecord>, field: string): unknown {
  if (Object.hasOwn(record, field)) {
    return record[field];
  }
  return Object.entries(record).find(([key]) => key.toLowerCase() === field)?.[1];
}

// 挂接记录这个字段的合计：只加有值的（amountValue）；有记录、但都没有值时为 null，没有记录时是 0
function totalOf(records: readonly FeatureRecord[], field: string): number | null {
  let total = 0;
  let known = 0;
  for (const record of records) {
    const amount = amountValue(valueOf(record, field));
    if (amount !== null) {
      total += amount;
      known++;
    }
  }
  return records.length > 0 && known === 0 ? null : total;
}

/**
 * 汇总的一行的值，没有值时为 null：条数照写（0 条写"0 栋"）；合计按登记的格式（没有记录时是 0，交给格式，
 * 面积开了 zeroIsEmpty 时就是没有值）；比例是合计除以本要素的 of，of 没有值或是 0 时没有值
 */
export function relatedValue(
  row: RelatedRow,
  properties: Readonly<FeatureRecord>,
  records: readonly FeatureRecord[]
): FormattedValue | null {
  if (row.kind === 'count') {
    return formatFieldValue({ kind: 'number', unit: row.unit }, records.length);
  }
  const total = totalOf(records, row.field);
  if (row.kind === 'sum') {
    return total === null ? null : formatFieldValue(row.format, total);
  }
  const base = amountValue(valueOf(properties, row.of));
  if (total === null || base === null || base === 0) {
    return null;
  }
  const format: FieldFormat = row.digits === undefined ? { kind: 'percent' } : { kind: 'percent', digits: row.digits };
  return formatFieldValue(format, total / base);
}

/**
 * 这个要素挂接哪个资源：登记的是一个资源时就是它；按字段选时取字段的值（去掉首尾空格）按顺序对前缀，
 * 字段没有值、都对不上时为 null
 */
export function relatedCodeOf(spec: RelatedSpec, properties: Readonly<FeatureRecord>): string | null {
  const { code } = spec;
  if (typeof code === 'string') {
    return code;
  }
  const value = valueOf(properties, code.field);
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  return text === '' ? null : (code.codes.find(({ prefix }) => text.startsWith(prefix))?.code ?? null);
}

/** 汇总的第 index 行在详情里的键：和属性名分得开 */
export const relatedRowKey = (index: number) => `related:${index}`;

/** 详情里汇总的几行：加载中值的位置转圈（pending），失败时没有值（"-"），到了按各行算 */
export function relatedRows(
  spec: RelatedSpec,
  properties: Readonly<FeatureRecord>,
  status: RelatedStatus
): FeatureRow[] {
  return spec.rows.map((row, index): FeatureRow => {
    const key = relatedRowKey(index);
    const { label } = row;
    if (status.kind === 'loading') {
      return { key, label, value: null, pending: true };
    }
    const value = status.kind === 'ready' ? relatedValue(row, properties, status.records) : null;
    if (!value) {
      return { key, label, value: null };
    }
    return value.secondary === undefined
      ? { key, label, value: value.text }
      : { key, label, value: value.text, secondary: value.secondary };
  });
}
