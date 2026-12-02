import type { ExpressionInputType, ExpressionSpecification } from '@maplibre/maplibre-gl-style-spec';

/** `match` 各分支的输出：颜色、数值，或者表达式（数组要用 literal 包起来） */
export type MatchOutput = ExpressionInputType | ExpressionSpecification;

/** 按取值对照的 `match` 表达式；没有取值时直接用兜底值（`match` 至少要一组取值） */
export function matchExpression<T extends MatchOutput>(
  input: ExpressionSpecification,
  cases: readonly (readonly [label: string, output: T | ExpressionSpecification])[],
  fallback: T | ExpressionSpecification
): T | ExpressionSpecification {
  const [first, ...rest] = cases;
  if (!first) {
    return fallback;
  }
  return ['match', input, ...first, ...rest.flat(), fallback];
}

// 多值属性两头包上分隔符以后的字符串，每个要素只拼一次
const ITEMS = 'items';

// 几个条件有一个成立
function anyOf([first, ...rest]: readonly ExpressionSpecification[]): ExpressionSpecification | false {
  if (!first) {
    return false;
  }
  return rest.length === 0 ? first : ['any', first, ...rest];
}

/**
 * 多值属性按"包含"判断：属性的几项用 separator 连起来，含一项为真的取值就为真；fallback 为真时，一项列出的取值都不含的
 * （新的取值、空值、没有这个属性）也为真。属性和取值两头都包上分隔符再比，"制造业"不会命中"汽车制造业"；
 * 恒假、恒真时直接给出 false、true
 */
export function containsCondition(
  input: ExpressionSpecification,
  separator: string,
  cases: readonly (readonly [value: string, output: boolean])[],
  fallback: boolean
): ExpressionSpecification | boolean {
  const contains = (value: string): ExpressionSpecification => ['in', `${separator}${value}${separator}`, ['var', ITEMS]];
  const listed = anyOf(cases.map(([value]) => contains(value)));
  // 没有列出的取值时只看兜底
  if (listed === false) {
    return fallback;
  }
  const kept = cases.filter(([, output]) => output).map(([value]) => contains(value));
  if (fallback && kept.length === cases.length) {
    return true;
  }
  const unlisted: ExpressionSpecification = ['!', listed];
  const condition = anyOf(fallback ? [...kept, unlisted] : kept);
  if (condition === false) {
    return false;
  }
  return ['let', ITEMS, ['concat', separator, ['to-string', input], separator], condition];
}

// 分档时属性换成的数值，每个要素只算一次
const AMOUNT = 'amount';

/**
 * 属性的数值：数字、能转成数字的非空字符串（瓦片里的数值常是字符串）照数值；空串、null、没有这个属性、转不成数字的是 -1。
 * 不能直接用 to-number：它把 null 和空串当成 0；数字也经 to-number，NaN 变成 -1
 */
export function amountOf(input: ExpressionSpecification): ExpressionSpecification {
  const parsed: ExpressionSpecification = ['case', ['==', input, ''], -1, ['to-number', input, -1]];
  return ['match', ['typeof', input], ['number', 'string'], parsed, -1];
}

/**
 * 数值分档：属性的数值落在哪一档就取那一档的结果；bands 是各档的下限（从小到大，第一个是 0）和结果，
 * 小于 0 的（没有数值、-9999）取 fallback。各档的结果都是 fallback 时（包括没有档）直接给出 fallback（step 至少要一档）
 */
export function rangeExpression<T extends MatchOutput>(
  input: ExpressionSpecification,
  bands: readonly (readonly [min: number, output: T | ExpressionSpecification])[],
  fallback: T | ExpressionSpecification
): T | ExpressionSpecification {
  if (bands.every(([, output]) => output === fallback)) {
    return fallback;
  }
  return ['let', AMOUNT, amountOf(input), ['step', ['var', AMOUNT], fallback, ...bands.flat()]];
}

/** 过滤的数值分档：勾着的档为真；恒真、恒假时直接给出 true、false */
export function rangeCondition(
  input: ExpressionSpecification,
  bands: readonly (readonly [min: number, output: boolean])[],
  fallback: boolean
): ExpressionSpecification | boolean {
  return rangeExpression<boolean>(input, bands, fallback);
}
