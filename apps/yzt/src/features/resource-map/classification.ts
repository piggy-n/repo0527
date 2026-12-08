import type { ExpressionSpecification } from '@maplibre/maplibre-gl-style-spec';
import {
  LANDUSE_CLASSES,
  LANDUSE_FALLBACK_COLOR,
  LANDUSE_LEGACY_NAME_COLORS,
  URBAN_VILLAGE_CODE_NAMES
} from './landuse';
import { matchExpression, type MatchOutput, rangeExpression } from './match-expression';
import { bandKeysOf, NO_VALUE_LABEL, type RangeBand } from './range-bands';

// 按属性配色的规则（ADR 0041 第 2 节、ADR 0123）与分类样式的取值（ADR 0044 第 2～4 节）：每条规则有一组取值，各自有键、名称和默认主色；
// 地图上按规则的匹配结构把各取值的输出组合成一个表达式。地图样式里的颜色是数据，不走 CSS 令牌

/** 字典的一项（class-dictionaries.ts）：取值就是符号覆盖的键（ADR 0044 第 3 节），名称只用于显示 */
export interface ClassEntry {
  readonly value: string;
  readonly label: string;
  readonly color: string;
}

/** 按属性的取值配色 */
export interface ValueColorRule {
  readonly kind: 'values';
  readonly property: string;
  readonly entries: readonly ClassEntry[];
  readonly fallback: string;
}

/** 按地类编码配色；only 是资源实际有的取值（键，见 ClassItem），不写时是全表（ADR 0124） */
export interface LanduseCodeRule {
  readonly kind: 'landuse-code';
  readonly only?: readonly string[];
}

/** 数值分档配色的一档：叫法、下限（同过滤的分档字段，第一档不写、从 0 起）和颜色 */
export interface RangeColorBand extends RangeBand {
  readonly color: string;
}

/**
 * 按数值分档配色：属性换成数值以后落在哪一档用哪一档的颜色；空串、null、没有这个属性、转不成数字的和小于 0 的用兜底色，
 * 口径同过滤的分档字段（match-expression.ts 的 amountOf）
 */
export interface RangeColorRule {
  readonly kind: 'ranges';
  readonly property: string;
  /** 从低到高，至少两档；第一档不写 min，其余的 min 大于 0、递增 */
  readonly bands: readonly RangeColorBand[];
  readonly fallback: string;
  /** 兜底一项的叫法，不写时是"没有值" */
  readonly otherLabel?: string;
}

/** 按属性配色；地类的两种按 landuse.ts 的编码表和历史名称表 */
export type ColorRule = ValueColorRule | RangeColorRule | LanduseCodeRule | { readonly kind: 'landuse-name' };

/** 兜底的键：按取值配色的"其他"、按数值分档的"没有值"、地类的"未匹配的地类" */
export const OTHER_ITEM = '$other';

/** 历史地类的键：历史地类按名称匹配，没有编码 */
export function legacyItem(name: string): string {
  return `legacy:${name}`;
}

/** 分类样式的一个取值 */
export interface ClassItem {
  /** 覆盖的键（ADR 0044 第 3 节）：按取值配色是取值本身，地类是编码，历史地类是 legacy:名称，兜底是 $other */
  readonly key: string;
  readonly label: string;
  /** 默认主色 */
  readonly color: string;
}

const LANDUSE_CODE_ITEMS: readonly ClassItem[] = LANDUSE_CLASSES.map(({ code, name, color }) => ({
  key: code,
  label: name,
  color
}));

const LANDUSE_LEGACY_ITEMS: readonly ClassItem[] = Object.entries(LANDUSE_LEGACY_NAME_COLORS).map(([name, color]) => ({
  key: legacyItem(name),
  label: name,
  color
}));

const LANDUSE_OTHER: ClassItem = { key: OTHER_ITEM, label: '未匹配的地类', color: LANDUSE_FALLBACK_COLOR };

const LANDUSE_ITEMS: readonly ClassItem[] = [...LANDUSE_CODE_ITEMS, ...LANDUSE_LEGACY_ITEMS, LANDUSE_OTHER];

// 瓦片里没有名称时（城镇村瓦片只有编码，5C.1b 实测）把编码换成名称
const NAME_FROM_CODE = matchExpression(
  ['get', 'dlbm'],
  [...LANDUSE_CLASSES.map(({ code, name }) => [code, name] as const), ...Object.entries(URBAN_VILLAGE_CODE_NAMES)],
  ''
);

function otherItem(rule: ValueColorRule): ClassItem {
  return { key: OTHER_ITEM, label: '其他', color: rule.fallback };
}

function valueItems(rule: ValueColorRule): ClassItem[] {
  return rule.entries.map(({ value, label, color }) => ({ key: value, label, color }));
}

// 分档的各档和下限：键按上下限写（bandKeysOf，同过滤的分档字段），下限是匹配结构的断点
function bandItems(rule: RangeColorRule): (readonly [min: number, item: ClassItem])[] {
  return bandKeysOf(rule.bands).map(({ key, label, color, min }) => [min, { key, label, color }] as const);
}

// 分档的兜底：没有数值的
function noValueItem(rule: RangeColorRule): ClassItem {
  return { key: OTHER_ITEM, label: rule.otherLabel ?? NO_VALUE_LABEL, color: rule.fallback };
}

// 资源实际有的地类：地图和图例都只用这些，没列的归入"未匹配的地类"，两边一致（ADR 0124）
function keptItems(rule: LanduseCodeRule, items: readonly ClassItem[]): readonly ClassItem[] {
  const { only } = rule;
  return only ? items.filter(item => only.includes(item.key)) : items;
}

/**
 * 规则的全部取值，最后一项是兜底；分档是各档加"没有值"；地类默认是 69 个地类、6 个历史地类和"未匹配的地类"，
 * 写了 only 时只有列出的
 */
export function classItems(rule: ColorRule): readonly ClassItem[] {
  if (rule.kind === 'landuse-code' && rule.only) {
    return [...keptItems(rule, LANDUSE_CODE_ITEMS), ...keptItems(rule, LANDUSE_LEGACY_ITEMS), LANDUSE_OTHER];
  }
  if (rule.kind === 'landuse-code' || rule.kind === 'landuse-name') {
    return LANDUSE_ITEMS;
  }
  if (rule.kind === 'ranges') {
    return [...bandItems(rule).map(([, item]) => item), noValueItem(rule)];
  }
  return [...valueItems(rule), otherItem(rule)];
}

/** 分类样式的取值和匹配结构：combine 按配色规则把各取值的输出组合成表达式 */
export interface SymbolClasses {
  readonly items: readonly ClassItem[];
  readonly combine: <T extends MatchOutput>(
    output: (item: ClassItem) => T | ExpressionSpecification
  ) => T | ExpressionSpecification;
}

/**
 * 按规则的匹配结构把各取值的输出组合成表达式：按取值配色匹配属性；按数值分档把属性换成数值后按档取（rangeExpression）；
 * 地类图斑先按编码（`dlbm`），没命中再按名称（`dlmc`）查历史地类；城镇村按名称（没有名称时由编码换成名称）匹配编码表和历史地类
 */
export function classExpression<T extends MatchOutput>(
  rule: ColorRule,
  output: (item: ClassItem) => T | ExpressionSpecification
): T | ExpressionSpecification {
  const byLabel = (item: ClassItem) => [item.label, output(item)] as const;
  if (rule.kind === 'landuse-code') {
    const legacy = keptItems(rule, LANDUSE_LEGACY_ITEMS);
    const byLegacyName = matchExpression(['get', 'dlmc'], legacy.map(byLabel), output(LANDUSE_OTHER));
    return matchExpression(
      ['get', 'dlbm'],
      keptItems(rule, LANDUSE_CODE_ITEMS).map(item => [item.key, output(item)] as const),
      byLegacyName
    );
  }
  if (rule.kind === 'landuse-name') {
    return matchExpression(
      ['coalesce', ['get', 'dlmc'], NAME_FROM_CODE],
      [...LANDUSE_CODE_ITEMS, ...LANDUSE_LEGACY_ITEMS].map(byLabel),
      output(LANDUSE_OTHER)
    );
  }
  if (rule.kind === 'ranges') {
    const bands = bandItems(rule).map(([min, item]) => [min, output(item)] as const);
    return rangeExpression(['get', rule.property], bands, output(noValueItem(rule)));
  }
  return matchExpression(
    ['get', rule.property],
    valueItems(rule).map(item => [item.key, output(item)] as const),
    output(otherItem(rule))
  );
}

/** 规则的取值和匹配结构，交给 classifiedLayers */
export function symbolClasses(rule: ColorRule): SymbolClasses {
  return { items: classItems(rule), combine: output => classExpression(rule, output) };
}
