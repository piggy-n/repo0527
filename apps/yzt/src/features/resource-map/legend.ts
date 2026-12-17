import { Color } from '@maplibre/maplibre-gl-style-spec';
import type { Resource, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import { type ClassItem, legacyItem, OTHER_ITEM } from './classification';
import { type FeatureFilter, NO_FILTER } from './feature-filter';
import { CLASS_FIELD, filterFieldsOf, registeredFieldOf } from './filter-fields';
import { LANDUSE_GROUPS, LANDUSE_LEGACY_NAME_COLORS, LANDUSE_MEANINGS, type LanduseClass } from './landuse';
import {
  drawnYears,
  noYearOverride,
  type ResourceDisplay,
  type ResourceLayersState,
  resourceYearOutline,
  shownYear,
  yearSymbolOverride,
  type YearOverrideOf
} from './resource-layers';
import {
  noSymbolOverride,
  type ResourceSymbolOverride,
  type SymbolMode,
  type SymbolOverrideOf
} from './resource-symbols';
import {
  activeTheme,
  classSymbol,
  listedClassItems,
  overlaySymbol,
  type ResourceStyle,
  resourceStyle,
  symbolModeOf,
  type ThemeChoice,
  themeChoices,
  themed,
  themeStyle,
  uniformSymbol
} from './style-registry';
import type { FillPattern } from './fill-patterns';
import type { PointShape } from './point-shapes';
import { isFillPattern, LINE_DASHES, type LineDash, type ResourceSymbol, sizePixels } from './symbols';
import {
  OVERLAY_CASING_COLOR,
  overlayCasing,
  type ValueOverlay,
  valueOverlaysOf,
  type ValueOverlaysOf
} from './value-overlays';
import type { YearOutlineLook } from './year-styles';

// 图例的推导（ADR 0043）：输入是显示状态、样式登记表和符号覆盖，不读地图；
// 预览取自分组推导用的同一份符号（uniformSymbol、classSymbol，ADR 0044 第 4 节）

/**
 * 一个符号的预览：面是填充加描边（有花纹时叠上花纹），线是一段线，点是带描边的形状。
 * 宽度和半径是参考级别下的实际像素，画的时候按预览框的高度限制（LegendSwatchIcon，ADR 0159）；
 * 线型以线宽为单位，同 MapLibre 的 line-dasharray
 */
export type LegendSwatch =
  | {
      readonly geometry: 'fill';
      readonly fill: string;
      readonly outline: string;
      /** 0 是没有描边 */
      readonly outlineWidth: number;
      readonly outlineDash: readonly number[] | null;
      readonly pattern?: { readonly name: FillPattern; readonly color: string };
      /** 描边下面的衬底颜色，比描边宽 2 像素（叠加项） */
      readonly casing?: string;
      /** 中间的徽标（叠加项） */
      readonly badge?: LegendBadge;
    }
  | {
      readonly geometry: 'line';
      readonly color: string;
      readonly width: number;
      readonly dash: readonly number[] | null;
    }
  | {
      readonly geometry: 'circle';
      readonly shape: PointShape;
      readonly fill: string;
      readonly stroke: string;
      /** 不含描边的半径；描边画在它外面，同 MapLibre 的 circle-stroke-width */
      readonly radius: number;
      readonly strokeWidth: number;
    };

/** 面的预览中间的徽标：形状、填充和描边，大小由画的组件按预览框定；徽标上的字预览里放不下，不画 */
export interface LegendBadge {
  readonly shape: PointShape;
  readonly fill: string;
  readonly stroke: string;
  readonly strokeWidth: number;
}

// 无填充的面：预览里填充透明
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/** 按属性配色的摘要最多画几个代表取值（ADR 0159）：面拼成 2 × 2 的色块，线是三段折线，点排成三角 */
export const SUMMARY_LIMITS: Readonly<Record<ResourceGeometry, number>> = { fill: 4, line: 3, circle: 3 };

// 兜底和历史地类不当代表
const isRepresentable = ({ key }: ClassItem) => key !== OTHER_ITEM && !key.startsWith(legacyItem(''));

/**
 * 摘要画的代表取值（ADR 0159）：登记了的按登记的先后，只留资源实际有的取值；没登记、或者登记的一个都没有时，
 * 取前几个取值。兜底、历史地类不算
 */
export function summaryItems(
  items: readonly ClassItem[],
  style: ResourceStyle,
  geometry: ResourceGeometry
): readonly ClassItem[] {
  const candidates = items.filter(isRepresentable);
  const registered = (style.summary ?? []).flatMap(key => candidates.filter(item => item.key === key));
  return (registered.length > 0 ? registered : candidates).slice(0, SUMMARY_LIMITS[geometry]);
}

/**
 * 按取值配色的一个取值；key 是分类样式里取值的键。excluded 是按分类过滤掉了（ADR 0173）：图例里照样列出、淡显，
 * 地图上不画（用户 2026-11-24，取代"只列勾着的类别"和名称下面写条件）
 */
export interface LegendValue {
  readonly key: string;
  readonly label: string;
  readonly swatch: LegendSwatch;
  readonly excluded: boolean;
}

/**
 * 资源下面的一个叠加项（value-overlays.ts）：面的预览是透明的面、叠加的描边和中间的徽标，点的是改过颜色的点或小标。
 * excluded 是过滤把命中的取值都滤掉了：照样列出、淡显，同类别
 */
export interface LegendOverlay {
  readonly id: string;
  readonly label: string;
  readonly swatch: LegendSwatch;
  readonly excluded: boolean;
}

/** 三种条目都有的：叠加项只在资源登记了、画得出来时才有 */
interface OverlaidEntry {
  readonly overlays?: readonly LegendOverlay[];
  /** 这一年的年份轮廓（ADR 0196）：符号上叠着画；资源行的符号、不画轮廓时没有 */
  readonly yearOutline?: YearOutlineLook;
  /**
   * 样式设置改的是这一年（ADR 0195 第 3 节）：资源画着两年以上时的年份条目才有；没有时改资源的样式，
   * 没单独改过的年份都跟着它
   */
  readonly styleYear?: number;
}

// 年份条目带上这一年的年份轮廓和要改的年份；只画一年的资源、资源行都没有
function asYearEntry(entry: LegendEntry, display: ResourceDisplay, outline: YearOutlineLook | null): LegendEntry {
  const styleYear = drawnYears(display).length > 1 ? { styleYear: entry.year } : {};
  return { ...entry, ...styleYear, ...(outline ? { yearOutline: outline } : {}) };
}

/** 按属性配色的条目都有的：专题只在资源登记了时才有 */
interface ClassifiedEntry extends OverlaidEntry {
  readonly code: string;
  readonly name: string;
  readonly year: number;
  readonly mode: SymbolMode;
  readonly swatch: LegendSwatch;
  /** 摘要：代表取值的预览，按几何画（ADR 0159） */
  readonly summary: readonly LegendSwatch[];
  /** 能切换的专题，基本专题在前；没登记专题的资源没有 */
  readonly themes?: readonly ThemeChoice[];
  /** 当前专题，类别按它列出；基本专题时没有 */
  readonly theme?: string;
}

/**
 * 图例的一条：统一符号；按取值配色；地类（按编码或按名称配色，内容是完整的地类图例）。
 * 按属性配色的条目带样式方式，swatch 是统一样式的预览，类别按当前专题；按分类过滤时列出全部类别、标出过滤掉的，
 * 摘要只用画的（ADR 0173）
 */
export type LegendEntry =
  | (OverlaidEntry & {
      readonly kind: 'symbol';
      readonly code: string;
      readonly name: string;
      readonly year: number;
      readonly swatch: LegendSwatch;
    })
  | (ClassifiedEntry & {
      readonly kind: 'values';
      readonly values: readonly LegendValue[];
    })
  | (ClassifiedEntry & {
      readonly kind: 'landuse';
      readonly match: 'code' | 'name';
      /** 各取值的预览，按取值的键 */
      readonly swatches: ReadonlyMap<string, LegendSwatch>;
      /** 按分类过滤掉的取值的键：照样列出、淡显 */
      readonly excluded: ReadonlySet<string>;
    });

const dashOf = (dash: LineDash): readonly number[] | null => LINE_DASHES[dash].dasharray;

type FillSwatch = Extract<LegendSwatch, { geometry: 'fill' }>;

function fillSwatchOf(symbol: Extract<ResourceSymbol, { geometry: 'fill' }>): FillSwatch {
  const fill = symbol.fillStyle === 'none' ? TRANSPARENT : symbol.fillColor;
  const { fillStyle, patternColor } = symbol;
  const pattern = isFillPattern(fillStyle) ? { pattern: { name: fillStyle, color: patternColor } } : {};
  return {
    geometry: 'fill',
    fill,
    outline: symbol.outlineColor,
    outlineWidth: sizePixels('outline', symbol.outlineWidth),
    outlineDash: dashOf(symbol.outlineDash),
    ...pattern
  };
}

/** 符号的预览：线宽、点的半径按参考级别（线 14 级、点 12 级）的像素，面的描边按它自己的像素；预览框放不下的由画的组件限制 */
export function swatchOf(symbol: ResourceSymbol): LegendSwatch {
  if (symbol.geometry === 'fill') {
    return fillSwatchOf(symbol);
  }
  if (symbol.geometry === 'line') {
    const width = sizePixels('line', symbol.width);
    return { geometry: 'line', color: symbol.color, width, dash: dashOf(symbol.dash) };
  }
  const { shape, fillColor: fill, strokeColor: stroke, strokeWidth } = symbol;
  return { geometry: 'circle', shape, fill, stroke, radius: sizePixels('circle', symbol.size), strokeWidth };
}

// 一个预览的填充有多不透明：只看面，花纹画在填充上面、不算
const fillAlpha = (swatch: LegendSwatch) => (swatch.geometry === 'fill' ? (Color.parse(swatch.fill)?.a ?? 0) : 0);

/** 按分类过滤到一类都不剩（ADR 0173、0175）：地图上这个资源什么也不画，统一配色时也一样 */
export function allClassesExcluded(entry: LegendEntry): boolean {
  if (entry.kind === 'symbol') {
    return false;
  }
  return entry.kind === 'values'
    ? entry.values.every(value => value.excluded)
    : entry.swatches.size > 0 && entry.excluded.size === entry.swatches.size;
}

/**
 * 面画在地图上的填充色里最大的不透明度（0～1，不含图层透明度）：统一符号看统一的填充，按属性配色看各个取值；线、点为 0。
 * 当前图层判断不透明的面会不会把模型盖住（ADR 0161）
 */
export function fillOpacityOf(entry: LegendEntry): number {
  if (allClassesExcluded(entry)) {
    return 0;
  }
  if (entry.kind === 'symbol' || entry.mode === 'uniform') {
    return fillAlpha(entry.swatch);
  }
  // 过滤掉的类别不画在地图上，不算（ADR 0173）
  const swatches =
    entry.kind === 'values'
      ? entry.values.filter(value => !value.excluded).map(value => value.swatch)
      : [...entry.swatches].filter(([key]) => !entry.excluded.has(key)).map(([, swatch]) => swatch);
  return Math.max(0, ...swatches.map(fillAlpha));
}

/**
 * 和专题的类别对应的过滤字段：基本专题是分类字段；别的专题是同一属性的单值登记字段（取值的键就是属性的取值），
 * 没有时为 null。图例按它淡显过滤掉的类别，过滤浮层按它给取值画符号；过滤的字段不随专题变
 */
export function themeFieldOf(code: string, theme: string | undefined): string | null {
  if (theme === undefined) {
    return CLASS_FIELD;
  }
  const rule = themeStyle(resourceStyle(code), theme)?.color;
  if (rule?.kind !== 'values') {
    return null;
  }
  // 多值字段按"包含"过滤，和配色的整值匹配对不上
  const field = registeredFieldOf(code, rule.property);
  return field && field.separator === undefined ? field.property : null;
}

// 不画描边时的框：透明，徽标照样画在中间
const NO_FRAME: FillSwatch = {
  geometry: 'fill',
  fill: TRANSPARENT,
  outline: TRANSPARENT,
  outlineWidth: 0,
  outlineDash: null
};

/** 叠加项的预览：透明的面、叠加的描边（登记了衬底时下面衬白色），中间是徽标（不写字）；不画的部分没有 */
export function overlaySwatch(
  outline: ResourceSymbol | null,
  badge: ResourceSymbol | null,
  cased: boolean = true
): LegendSwatch {
  const frame = outline?.geometry === 'fill' ? fillSwatchOf(outline) : NO_FRAME;
  const casing = cased && frame.outlineWidth > 0 ? { casing: OVERLAY_CASING_COLOR } : {};
  const mark =
    badge?.geometry === 'circle'
      ? {
          badge: {
            shape: badge.shape,
            fill: badge.fillColor,
            stroke: badge.strokeColor,
            strokeWidth: badge.strokeWidth
          }
        }
      : {};
  return { ...frame, ...casing, ...mark };
}

/** 点的叠加项的预览：改色的是改过颜色的点（M 档的圆），只有小标的是小标本身；都不画时为 null */
export function pointOverlaySwatch(tint: ResourceSymbol | null, badge: ResourceSymbol | null): LegendSwatch | null {
  const symbol = tint ?? badge;
  return symbol && swatchOf(symbol);
}

/**
 * 叠加项的属性对应的过滤字段：经资源能过滤的字段找，登记的字段按属性名，分类字段按基本专题配色规则的属性；
 * 都对不上时为 null（过滤看不出命中的要素还画不画，不淡显）
 */
export function overlayFieldOf(code: string, property: string): string | null {
  const rule = resourceStyle(code).color;
  const classProperty = rule?.kind === 'values' ? rule.property : null;
  const field = filterFieldsOf(code).find(({ id }) =>
    id === CLASS_FIELD ? classProperty === property : registeredFieldOf(code, id)?.property === property
  );
  return field?.id ?? null;
}

// 过滤把叠加项命中的取值都滤掉了：这个字段有条件，命中的取值一个都没勾。多值字段的取值不互斥，勾了别的取值的要素也可能命中，
// 一个都没勾时才算
function overlayExcluded(code: string, overlay: ValueOverlay, filter: FeatureFilter): boolean {
  const field = overlayFieldOf(code, overlay.property);
  const kept = field === null ? undefined : filter[field];
  if (kept === undefined) {
    return false;
  }
  if (field !== null && registeredFieldOf(code, field)?.separator !== undefined) {
    return kept.length === 0;
  }
  return !overlay.values.some(value => kept.includes(value));
}

/** 资源下面的叠加项（value-overlays.ts）：只有画得出来的：面是描边、徽标，点是改色、小标；线没有。和样式方式、专题无关 */
export function legendOverlays(
  resource: Resource,
  override: ResourceSymbolOverride | undefined,
  filter: FeatureFilter = NO_FILTER,
  overlaysOf: ValueOverlaysOf = valueOverlaysOf
): LegendOverlay[] {
  const style = resourceStyle(resource.code);
  return overlaysOf(resource.code).flatMap(overlay => {
    const outline = overlaySymbol(resource, overlay, 'outline', override, style);
    const badge = overlaySymbol(resource, overlay, 'badge', override, style);
    const tint = overlaySymbol(resource, overlay, 'tint', override, style);
    // 点：改过颜色的点，只有小标时是小标；面：透明的面、描边和中间的徽标（线三个部分都是 null）
    let swatch: LegendSwatch | null = null;
    if (resource.geometry === 'circle') {
      swatch = pointOverlaySwatch(tint, badge);
    } else if (outline || badge) {
      swatch = overlaySwatch(outline, badge, overlayCasing(overlay));
    }
    if (!swatch) {
      return [];
    }
    const { id, label } = overlay;
    const excluded = overlayExcluded(resource.code, overlay, filter);
    return [{ id, label, swatch, excluded }];
  });
}

/**
 * 一个资源的图例条目，不管是否画在地图上（当前图层的行、浮层用）；年份只用来显示（ADR 0052 第 3 节），条目的身份、名称和符号仍按 code。
 * 类别按当前专题；按分类过滤时列出全部类别、标出过滤掉的（图例里淡显），摘要只用画在地图上的（ADR 0173）。
 * 登记了叠加项的资源带上叠加项（三种条目都可能有）
 */
export function legendEntry(
  resource: Resource,
  year: number,
  baseOverride: ResourceSymbolOverride | undefined,
  filter: FeatureFilter = NO_FILTER,
  overlaysOf: ValueOverlaysOf = valueOverlaysOf
): LegendEntry {
  const { code, name } = resource;
  const baseStyle = resourceStyle(code);
  const { style, override } = themed(baseStyle, baseOverride);
  const rule = style.color;
  const swatch = swatchOf(uniformSymbol(resource, override, style));
  const overlays = legendOverlays(resource, baseOverride, filter, overlaysOf);
  const overlaid = overlays.length > 0 ? { overlays } : {};
  if (!rule) {
    return { kind: 'symbol', code, name, year, swatch, ...overlaid };
  }
  const mode = symbolModeOf(style, override);
  const theme = activeTheme(baseStyle, baseOverride);
  const choices = themeChoices(baseStyle);
  const themes = choices.length > 0 ? { themes: choices, ...(theme === undefined ? {} : { theme }) } : {};
  const field = themeFieldOf(code, theme);
  const kept = field === null ? undefined : filter[field];
  const items = listedClassItems(style, rule);
  const isKept = (item: ClassItem) => kept === undefined || kept.includes(item.key);
  const values = items.map(item => ({
    key: item.key,
    label: item.label,
    swatch: swatchOf(classSymbol(resource, item, override, style)),
    excluded: !isKept(item)
  }));
  const swatches = new Map(values.map(value => [value.key, value.swatch]));
  const summary = summaryItems(items.filter(isKept), style, resource.geometry).flatMap(
    item => swatches.get(item.key) ?? []
  );
  if (rule.kind === 'landuse-code' || rule.kind === 'landuse-name') {
    const match = rule.kind === 'landuse-code' ? 'code' : 'name';
    const excluded = new Set(values.filter(value => value.excluded).map(value => value.key));
    const common = { code, name, year, mode, swatch, summary, ...themes, ...overlaid };
    return { kind: 'landuse', ...common, match, swatches, excluded };
  }
  return { kind: 'values', code, name, year, mode, swatch, summary, ...themes, ...overlaid, values };
}

/** 按年份区分时图例的选项（ADR 0195 第 3 节）；年份轮廓不随卷帘的一侧变（ADR 0196） */
export interface YearLegendOptions {
  readonly yearOverrideOf?: YearOverrideOf;
}

/**
 * 图例的条目：勾选且配置合法的资源，按叠放顺序从上到下（ADR 0043 第 1 节）；同一资源画着几年时每年一条，按面板上的顺序，
 * 样式同地图（ADR 0195）
 */
export function legendEntries(
  state: ResourceLayersState,
  invalid: ReadonlyMap<string, unknown>,
  overrideOf: SymbolOverrideOf = noSymbolOverride,
  overlaysOf: ValueOverlaysOf = valueOverlaysOf,
  { yearOverrideOf = noYearOverride }: YearLegendOptions = {}
): LegendEntry[] {
  return state.order.flatMap(code => {
    const resource = state.catalog?.resources.get(code);
    const display = state.displays.get(code);
    if (!resource || !display || invalid.has(code)) {
      return [];
    }
    return drawnYears(display).map(year => {
      const override = yearSymbolOverride(resource, year, overrideOf, yearOverrideOf);
      const entry = legendEntry(resource, year, override, display.filter, overlaysOf);
      return asYearEntry(entry, display, resourceYearOutline(display, year, overrideOf(code)));
    });
  });
}

/**
 * 资源一个年份的图例，样式同地图（ADR 0195）：资源行、年份子行的符号和图例浮层用它；year 不传时是代表这个资源的那一年。
 * 资源不在状态里时为 null
 */
export function yearLegendEntry(
  state: ResourceLayersState,
  code: string,
  year: number | undefined,
  overrideOf: SymbolOverrideOf = noSymbolOverride,
  { yearOverrideOf = noYearOverride }: YearLegendOptions = {}
): LegendEntry | null {
  const resource = state.catalog?.resources.get(code);
  const display = state.displays.get(code);
  if (!resource || !display) {
    return null;
  }
  const shown = year ?? shownYear(display);
  const override = yearSymbolOverride(resource, shown, overrideOf, yearOverrideOf);
  const entry = legendEntry(resource, shown, override, display.filter);
  // 画着几年时资源行代表整个资源，不叠年份轮廓，改的是资源的样式；只画一年时资源行就是这一年，叠它的轮廓
  const outlined = year ?? (drawnYears(display).length === 1 ? shown : undefined);
  return outlined === undefined
    ? entry
    : asYearEntry(entry, display, resourceYearOutline(display, outlined, overrideOf(code)));
}

export interface LanduseLegendItem {
  /** 分类样式里取值的键，预览按它取 */
  readonly key: string;
  /** 历史地类和未匹配的地类没有编码 */
  readonly code: string | null;
  readonly name: string;
  readonly meaning: string;
  readonly adjustable: boolean;
}

// 搜索时分组名命中就留下整组：搜"历史地类"列出全部历史地类
interface LanduseLegendSection {
  readonly name: string;
  readonly items: readonly LanduseLegendItem[];
}

/** 地类的编码加名称，如"0101 水田"；历史地类和未匹配的地类没有编码，只写名称 */
export function landuseItemLabel({ code, name }: LanduseLegendItem): string {
  return code === null ? name : `${code} ${name}`;
}

function itemOf({ code, name, adjustable }: LanduseClass): LanduseLegendItem {
  return { key: code, code, name, meaning: LANDUSE_MEANINGS[code] ?? '', adjustable: adjustable === true };
}

// 表 A.2 之外：历史地类按名称配色（编码没命中时，或城镇村按名称），都没命中时是兜底色（ADR 0041 第 2 节）
const LEGACY_SECTION: LanduseLegendSection = {
  name: '历史地类',
  items: Object.keys(LANDUSE_LEGACY_NAME_COLORS).map(name => ({
    key: legacyItem(name),
    code: null,
    name,
    meaning: '表 A.2 之外的历史地类名称，编码没有对应的地类时按名称配色',
    adjustable: false
  }))
};

const UNMATCHED_SECTION: LanduseLegendSection = {
  name: '未匹配的地类',
  items: [
    {
      key: OTHER_ITEM,
      code: null,
      name: '未匹配的地类',
      meaning: '编码和名称都没有对应的地类',
      adjustable: false
    }
  ]
};

// 表 A.2 的 69 个地类平铺（ADR 0074 不再按现状分类、工作分类分组），后面是历史地类和未匹配的地类
const LANDUSE_SECTIONS: readonly LanduseLegendSection[] = [
  { name: '全部地类', items: LANDUSE_GROUPS.flatMap(group => group.classes.map(itemOf)) },
  LEGACY_SECTION,
  UNMATCHED_SECTION
];

/**
 * 地类图例的条目（ADR 0043 第 2 节、ADR 0074）：表 A.2 的地类、历史地类、未匹配的地类依次平铺
 * 有关键字时（不区分大小写，去掉首尾空格）留下编码或名称命中的地类；分组名命中时留下整组。
 * available 是资源实际有的取值（按键，ADR 0124），只列这些；不给时是全表
 */
export function landuseLegendItems(
  keyword = '',
  available?: ReadonlyMap<string, unknown>
): LanduseLegendItem[] {
  const needle = keyword.trim().toLowerCase();
  const matches = (text: string | null) => text !== null && text.toLowerCase().includes(needle);
  const items = LANDUSE_SECTIONS.flatMap(section => {
    if (needle === '' || matches(section.name)) {
      return section.items;
    }
    return section.items.filter(item => matches(item.code) || matches(item.name));
  });
  return available ? items.filter(item => available.has(item.key)) : items;
}
