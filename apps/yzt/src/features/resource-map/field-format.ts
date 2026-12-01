// 详情字段的取值格式：登记在 detail-fields.ts，先只有面积一种。数值可能是数字，也可能是数字字符串（瓦片里的 '19990.0'）

/** 面积（平方米）：第一行平方米，第二行换算成公顷和亩 */
export interface AreaFormat {
  readonly kind: 'area';
  /** 0 也算没有值：只给不会是 0 的量（如占地面积）用，扣除地类面积这类 0 有意义的不能开 */
  readonly zeroIsEmpty?: boolean;
}

/** 取值的格式 */
export type FieldFormat = AreaFormat;

/** 格式化后的值 */
export interface FormattedValue {
  readonly text: string;
  /** 值下面灰色的第二行 */
  readonly secondary?: string;
}

const SQUARE_METERS_PER_HECTARE = 10000;
const SQUARE_METERS_PER_MU = 10000 / 15;

const squareMeters = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const converted = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

/** 没有登记格式的值的文字：字符串原样，其他写成 JSON */
export function plainText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

// 数字或数字字符串的数值；空串和别的值为 NaN
function numberOf(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }
  return typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
}

/** 面积：没有值（null、空串、小于 0，包括 -9999 这类占位值；开了 zeroIsEmpty 时的 0）为 null，不是数字的原样显示 */
export function formatArea(value: unknown, options: Omit<AreaFormat, 'kind'> = {}): FormattedValue | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const area = numberOf(value);
  if (!Number.isFinite(area)) {
    return { text: plainText(value) };
  }
  if (area < 0 || (options.zeroIsEmpty && area === 0)) {
    return null;
  }
  const hectares = converted.format(area / SQUARE_METERS_PER_HECTARE);
  const mu = converted.format(area / SQUARE_METERS_PER_MU);
  return { text: `${squareMeters.format(area)} 平方米`, secondary: `${hectares} 公顷 · ${mu} 亩` };
}

/** 按格式显示的值；没有值时为 null（以后有别的格式时按 kind 分开） */
export function formatFieldValue(format: FieldFormat, value: unknown): FormattedValue | null {
  return formatArea(value, format);
}
