// 详情字段的取值格式：登记在 detail-fields.ts。数值可能是数字，也可能是数字字符串（瓦片里的 '19990.0'）

/** 面积（平方米）：第一行平方米，第二行换算成公顷和亩 */
export interface AreaFormat {
  readonly kind: 'area';
  /** 0 也算没有值：只给不会是 0 的量（如占地面积）用，扣除地类面积这类 0 有意义的不能开 */
  readonly zeroIsEmpty?: boolean;
}

/** 数值：千分位，空一格接单位（"3 层""12.5 米"） */
export interface NumberFormat {
  readonly kind: 'number';
  readonly unit: string;
  /** 最多几位小数，四舍五入、末尾的 0 去掉；不写时取整 */
  readonly digits?: number;
}

/** 百分比：0～1 的比值写成百分数（"48.2%"），大于 1 照写 */
export interface PercentFormat {
  readonly kind: 'percent';
  /** 最多几位小数，同数值；不写时取整 */
  readonly digits?: number;
}

/** 取值的格式 */
export type FieldFormat = AreaFormat | NumberFormat | PercentFormat;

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

// 数值和百分比的格式器，按样式和小数位缓存
const formatters = new Map<string, Intl.NumberFormat>();

function formatterOf(style: 'decimal' | 'percent', digits: number): Intl.NumberFormat {
  const key = `${style}:${digits}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat('zh-CN', { style, maximumFractionDigits: digits });
    formatters.set(key, formatter);
  }
  return formatter;
}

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

/** 能参与合计的数值：数字或数字字符串、不小于 0；没有值（null、空串、小于 0）和不是数字的为 null */
export function amountValue(value: unknown): number | null {
  const amount = numberOf(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

// 几种格式共用的口径：没有值（null、空串、小于 0；zeroIsEmpty 时的 0）为 null，不是数字的原样显示，其余交给 show
function formatAmount(
  value: unknown,
  zeroIsEmpty: boolean,
  show: (amount: number) => FormattedValue
): FormattedValue | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const amount = numberOf(value);
  if (!Number.isFinite(amount)) {
    return { text: plainText(value) };
  }
  if (amount < 0 || (zeroIsEmpty && amount === 0)) {
    return null;
  }
  return show(amount);
}

/** 面积：没有值（null、空串、小于 0，包括 -9999 这类占位值；开了 zeroIsEmpty 时的 0）为 null，不是数字的原样显示 */
export function formatArea(value: unknown, options: Omit<AreaFormat, 'kind'> = {}): FormattedValue | null {
  return formatAmount(value, options.zeroIsEmpty ?? false, area => {
    const hectares = converted.format(area / SQUARE_METERS_PER_HECTARE);
    const mu = converted.format(area / SQUARE_METERS_PER_MU);
    return { text: `${squareMeters.format(area)} 平方米`, secondary: `${hectares} 公顷 · ${mu} 亩` };
  });
}

/** 按格式显示的值；没有值时为 null，口径同面积（数值和百分比的 0 有值） */
export function formatFieldValue(format: FieldFormat, value: unknown): FormattedValue | null {
  if (format.kind === 'area') {
    return formatArea(value, format);
  }
  const digits = format.digits ?? 0;
  if (format.kind === 'number') {
    const { unit } = format;
    return formatAmount(value, false, amount => ({ text: `${formatterOf('decimal', digits).format(amount)} ${unit}` }));
  }
  return formatAmount(value, false, ratio => ({ text: formatterOf('percent', digits).format(ratio) }));
}
