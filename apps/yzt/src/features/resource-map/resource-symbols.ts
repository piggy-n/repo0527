import { z } from 'zod';
import { labelStyleOverrideShape } from '@/shared/map/label-style';
import { LABEL_PLACEMENT_NAMES, type LabelOverride } from './labels';
import { POINT_SHAPE_NAMES } from './point-shapes';
import {
  type ColorField,
  FILL_STYLE_NAMES,
  LINE_DASH_NAMES,
  normalizeColor,
  POINT_STROKE_WIDTHS,
  SIZE_LEVELS,
  SIZE_REFERENCES,
  type SizeKind,
  type SymbolOverride
} from './symbols';
import {
  DEFAULT_YEAR_OUTLINE,
  resolveYearOutline,
  YEAR_OUTLINE_WIDTH_NAMES,
  type YearOutline,
  type YearOutlineOverride
} from './year-styles';

// 符号覆盖的数据（ADR 0044 第 3、5 节）：按资源记，只记和默认不同的字段；拥有者 useResourceSymbols 持有

/** 样式方式：按属性配色的资源默认是分类样式，可以换成统一样式 */
export type SymbolMode = 'uniform' | 'classified';

/** 叠加项（value-overlays.ts）的三个部分：面的描边、徽标，点的改色；存在覆盖里的键，以后只能增加，不能改名或删除 */
export const OVERLAY_PARTS = ['outline', 'badge', 'tint'] as const;
export type OverlayPart = (typeof OVERLAY_PARTS)[number];

/** 资源的统一样式，或者分类样式里的一个取值（取值的键见 classification.ts） */
interface ClassTarget {
  readonly code: string;
  /** 改这一年的样式（ADR 0195 第 3 节）；不写是资源的样式，所有没单独改过的年份都用它 */
  readonly year?: number;
  readonly item?: string;
  /** 取值属于哪个专题；不写是基本专题（样式登记表的 color）。统一样式和专题无关，不写 */
  readonly theme?: string;
  readonly overlay?: undefined;
  readonly part?: undefined;
}

/** 叠加项的一个部分：和取值、专题无关 */
interface OverlayTarget {
  readonly code: string;
  readonly year?: number;
  readonly item?: undefined;
  readonly theme?: undefined;
  /** 叠加项的 id */
  readonly overlay: string;
  readonly part: OverlayPart;
}

/** 要编辑的符号：统一样式、分类样式里的一个取值，或者叠加项的一个部分；字段都写成平的，能逐项比较 */
export type SymbolTarget = ClassTarget | OverlayTarget;

/** 资源里的哪一个符号：目标去掉资源 */
export type SymbolPart = Omit<ClassTarget, 'code' | 'year'> | Omit<OverlayTarget, 'code' | 'year'>;

// 目标的各个字段：比较、作键时逐项看。写成映射类型，目标加了字段而这里没列上时通不过类型检查
const TARGET_FIELDS: { readonly [K in keyof SymbolTarget]-?: K } = {
  code: 'code',
  year: 'year',
  item: 'item',
  theme: 'theme',
  overlay: 'overlay',
  part: 'part'
};
const TARGET_FIELD_NAMES = Object.values(TARGET_FIELDS);

/** 两个目标是同一个符号：逐个字段相同 */
export function sameTarget(a: SymbolTarget, b: SymbolTarget): boolean {
  return TARGET_FIELD_NAMES.every(field => a[field] === b[field]);
}

/** 目标的稳定写法：按目标记界面状态时作键 */
export function symbolTargetKey(target: SymbolTarget): string {
  return JSON.stringify(TARGET_FIELD_NAMES.map(field => target[field] ?? null));
}

/** 只留有值的字段：存进预览时不带值为 undefined 的键 */
export function compactTarget(target: SymbolTarget): SymbolTarget {
  const year = target.year === undefined ? {} : { year: target.year };
  if (target.overlay !== undefined) {
    return { code: target.code, ...year, overlay: target.overlay, part: target.part };
  }
  const { code, item, theme } = target;
  return { code, ...year, ...(item === undefined ? {} : { item }), ...(theme === undefined ? {} : { theme }) };
}

/** 覆盖表里的键（ADR 0195 第 3 节）：资源的覆盖是 code，单独改过的一年是 code@year；资源的 code 里没有 @ */
export function symbolKey(code: string, year?: number): string {
  return year === undefined ? code : `${code}@${year}`;
}

/** 键里的资源 */
export function codeOfKey(key: string): string {
  const at = key.indexOf('@');
  return at === -1 ? key : key.slice(0, at);
}

/** 键是不是按年份的覆盖 */
export const isYearKey = (key: string): boolean => key.includes('@');

/**
 * 第一次改某一年时的起点：资源当前的覆盖，去掉按资源记的标注和年份轮廓（各年的轮廓也记在资源上）。从这以后这一年不再跟着资源的样式变，
 * 恢复这一年的默认时删掉、回到跟着资源（用户 2026-12-16）
 */
export function yearBaseOverride(override: ResourceSymbolOverride | undefined): ResourceSymbolOverride | undefined {
  if (!override) {
    return undefined;
  }
  const { label: _label, yearOutline: _outline, yearOutlines: _outlines, ...rest } = override;
  return rest;
}

/** 一年用的年份轮廓设置（ADR 0197）：单独设过的用它自己的，没有时用资源的；year 不传时是资源的 */
export function yearOutlineOverrideOf(
  override: ResourceSymbolOverride | undefined,
  year?: number
): YearOutlineOverride | undefined {
  const own = year === undefined ? undefined : override?.yearOutlines?.[String(year)];
  return own ?? override?.yearOutline;
}

// 只留和默认不同的项
function yearOutlineDiff(outline: YearOutline): YearOutlineOverride | undefined {
  const kept = Object.entries(outline).filter(
    ([key, value]) => value !== undefined && DEFAULT_YEAR_OUTLINE[key as keyof YearOutline] !== value
  );
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/**
 * 改年份轮廓（ADR 0197）：year 不传时改资源的（没单独设过的年份都跟着）；传了时改这一年，第一次改时从这一年当前的样子起步，
 * 之后不再跟着资源，改回全部默认时留一个空对象。reset 为 true 时恢复默认，不叠 patch
 */
export function withYearOutlinePatch(
  override: ResourceSymbolOverride | undefined,
  year: number | undefined,
  patch: YearOutlineOverride,
  reset = false
): ResourceSymbolOverride {
  const base = reset ? DEFAULT_YEAR_OUTLINE : resolveYearOutline(yearOutlineOverrideOf(override, year));
  const next = yearOutlineDiff({ ...base, ...patch });
  if (year === undefined) {
    return { ...override, yearOutline: next };
  }
  return { ...override, yearOutlines: { ...override?.yearOutlines, [String(year)]: next ?? {} } };
}

/** 去掉一年单独的年份轮廓，回到跟着资源 */
export function withoutYearOutline(override: ResourceSymbolOverride, year: number): ResourceSymbolOverride {
  const { [String(year)]: _removed, ...rest } = override.yearOutlines ?? {};
  return { ...override, yearOutlines: rest };
}

/** 基本专题以外的一个专题的覆盖：各取值按取值的键 */
export interface ThemeSymbolOverride {
  readonly items?: Readonly<Record<string, SymbolOverride>>;
}

/** 一个叠加项的覆盖：描边记面的描边字段，徽标、改色记点的填充色 */
export type OverlayOverride = Readonly<Partial<Record<OverlayPart, SymbolOverride>>>;

/** 一个资源的覆盖 */
export interface ResourceSymbolOverride {
  readonly uniform?: SymbolOverride;
  /** 用户选的样式方式（ADR 0123 第 3 节）；分类样式只在同时有统一样式的覆盖时才记，其他时候它就是默认 */
  readonly mode?: SymbolMode;
  /** 分类样式各取值的覆盖，按取值的键 */
  readonly items?: Readonly<Record<string, SymbolOverride>>;
  /** 标注的样式（ADR 0160），和样式方式无关；显隐是资源的显示状态，不在这里 */
  readonly label?: LabelOverride;
  /**
   * 选的专题（资源另登记的一套按属性配色）：按类别配色时用它的规则，二三维共用、按账号记住；不写是基本专题。
   * 登记里已经没有的专题保留、不生效
   */
  readonly theme?: string;
  /** 基本专题以外各专题的取值覆盖，按专题；基本专题的取值仍在 items */
  readonly themes?: Readonly<Record<string, ThemeSymbolOverride>>;
  /** 叠加项的覆盖，按叠加项的 id；和样式方式、专题无关，登记里已经没有的保留、不生效 */
  readonly overlays?: Readonly<Record<string, OverlayOverride>>;
  /** 年份轮廓（ADR 0196、0197）：显示、线型、线宽、颜色，和样式方式、专题无关；没单独设过的年份用它 */
  readonly yearOutline?: YearOutlineOverride;
  /**
   * 单独设过年份轮廓的年份（ADR 0197），按年份；有这一项的年份不再跟着 yearOutline，空对象是改回了全部默认。
   * 记在资源上而不是按年份的覆盖里：只改轮廓时这一年的本体仍跟着资源
   */
  readonly yearOutlines?: Readonly<Record<string, YearOutlineOverride>>;
}

export type SymbolOverrides = ReadonlyMap<string, ResourceSymbolOverride>;

/** 推导时按资源取覆盖（含临时预览）；返回 undefined 表示都用默认符号 */
export type SymbolOverrideOf = (code: string) => ResourceSymbolOverride | undefined;

export const noSymbolOverride: SymbolOverrideOf = () => undefined;

/** 拖动取色时的临时预览：某个目标的一个颜色字段；参与推导，不写入覆盖、不保存（ADR 0044 第 6 节） */
export type SymbolPreview = SymbolTarget & {
  readonly field: ColorField;
  readonly color: string;
};

/** 偏好的名称和存储格式的版本：页面保存、symbols:import 读导出的数据都按它（ADR 0044、0154） */
export const RESOURCE_SYMBOLS_PREFERENCE = 'resource-symbols';
export const RESOURCE_SYMBOLS_VERSION = 1;
/** 按年份的覆盖（ADR 0195 第 3 节）：单独一项偏好，格式同资源的覆盖，键是 code@year */
export const RESOURCE_YEAR_SYMBOLS_PREFERENCE = 'resource-year-symbols';
export const RESOURCE_YEAR_SYMBOLS_VERSION = 1;

/** 代码给出的样式方式：按属性配色的资源默认是分类样式 */
export const CODE_DEFAULT_MODE: SymbolMode = 'classified';

const isEmpty = (override: object | undefined) => !override || Object.keys(override).length === 0;

/**
 * 一层覆盖决定的样式方式（ADR 0123 第 3 节、ADR 0154）：选过的方式；没选过时调过统一样式的是统一样式，
 * 只调过取值的是分类样式；都没调过时由下面一层决定
 */
export function layerMode(override: ResourceSymbolOverride | undefined, below: SymbolMode): SymbolMode {
  if (override?.mode) {
    return override.mode;
  }
  if (override?.uniform) {
    return 'uniform';
  }
  return override?.items ? 'classified' : below;
}

type ItemOverrides = Readonly<Record<string, SymbolOverride>>;

// 去掉空的取值，一项都不剩时为 undefined
function prunedItems(items: ItemOverrides | undefined): ItemOverrides | undefined {
  const kept = Object.entries(items ?? {}).filter(([, item]) => !isEmpty(item));
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

// 各专题去掉空的取值，什么都不剩的专题不留
function prunedThemes(themes: ResourceSymbolOverride['themes']): ResourceSymbolOverride['themes'] {
  const kept = Object.entries(themes ?? {}).flatMap(([id, theme]) => {
    const items = prunedItems(theme.items);
    return items ? [[id, { items }] as const] : [];
  });
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

// 各叠加项去掉空的部分，部分的先后固定；什么都不剩的叠加项不留
function prunedOverlays(overlays: ResourceSymbolOverride['overlays']): ResourceSymbolOverride['overlays'] {
  const kept = Object.entries(overlays ?? {}).flatMap(([id, overlay]) => {
    const parts = OVERLAY_PARTS.flatMap(part => {
      const value = overlay[part];
      return isEmpty(value) ? [] : [[part, value] as const];
    });
    return parts.length > 0 ? [[id, Object.fromEntries(parts)] as const] : [];
  });
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/**
 * 去掉空的统一样式、取值和标注，什么都不剩时为 undefined；样式方式和下面一层的默认方式相同、
 * 由调过的内容也推得出时不记（ADR 0154）。标注、专题、各专题的取值、叠加项和年份轮廓不参与推断样式方式；基本专题不记
 */
export function pruneOverride(
  override: ResourceSymbolOverride,
  defaultMode: SymbolMode = CODE_DEFAULT_MODE
): ResourceSymbolOverride | undefined {
  const items = prunedItems(override.items);
  const content: ResourceSymbolOverride = {
    ...(isEmpty(override.uniform) ? {} : { uniform: override.uniform }),
    ...(items ? { items } : {})
  };
  const { mode, theme } = override;
  const keepsMode = mode !== undefined && (mode !== defaultMode || mode !== layerMode(content, defaultMode));
  const themes = prunedThemes(override.themes);
  const overlays = prunedOverlays(override.overlays);
  const pruned: ResourceSymbolOverride = {
    ...(content.uniform ? { uniform: content.uniform } : {}),
    ...(keepsMode ? { mode } : {}),
    ...(content.items ? { items: content.items } : {}),
    ...(isEmpty(override.label) ? {} : { label: override.label }),
    ...(theme === undefined ? {} : { theme }),
    ...(themes ? { themes } : {}),
    ...(overlays ? { overlays } : {}),
    ...(isEmpty(override.yearOutline) ? {} : { yearOutline: override.yearOutline }),
    // 各年的空对象要留着：这一年仍是单独设过的
    ...(isEmpty(override.yearOutlines) ? {} : { yearOutlines: override.yearOutlines })
  };
  return Object.keys(pruned).length > 0 ? pruned : undefined;
}

/** 目标（统一样式、某个专题里的一个取值，或者叠加项的一个部分）的覆盖 */
export function targetOverride(
  override: ResourceSymbolOverride | undefined,
  target: SymbolPart
): SymbolOverride | undefined {
  if (target.overlay !== undefined) {
    return override?.overlays?.[target.overlay]?.[target.part];
  }
  const { item, theme } = target;
  if (item === undefined) {
    return override?.uniform;
  }
  return theme === undefined ? override?.items?.[item] : override?.themes?.[theme]?.items?.[item];
}

/** 换掉目标的覆盖，去掉空的部分；defaultMode 是资源的默认样式方式 */
export function withTargetOverride(
  override: ResourceSymbolOverride | undefined,
  target: SymbolPart,
  next: SymbolOverride,
  defaultMode: SymbolMode = CODE_DEFAULT_MODE
): ResourceSymbolOverride | undefined {
  if (target.overlay !== undefined) {
    const { overlay, part } = target;
    const overlays = { ...override?.overlays, [overlay]: { ...override?.overlays?.[overlay], [part]: next } };
    return pruneOverride({ ...override, overlays }, defaultMode);
  }
  const { item, theme } = target;
  if (item === undefined) {
    return pruneOverride({ ...override, uniform: next }, defaultMode);
  }
  if (theme === undefined) {
    return pruneOverride({ ...override, items: { ...override?.items, [item]: next } }, defaultMode);
  }
  const current = override?.themes?.[theme];
  const themes = { ...override?.themes, [theme]: { ...current, items: { ...current?.items, [item]: next } } };
  return pruneOverride({ ...override, themes }, defaultMode);
}

/**
 * 推导用的覆盖：确认的覆盖再叠加临时预览。key 是覆盖表的键（symbolKey）；override 是这个键确认过的覆盖，
 * 按年份还没改过时传起点（yearBaseOverride）
 */
export function effectiveOverride(
  overrides: SymbolOverrides,
  preview: SymbolPreview | null,
  key: string,
  defaultMode: SymbolMode = CODE_DEFAULT_MODE,
  override: ResourceSymbolOverride | undefined = overrides.get(key)
): ResourceSymbolOverride | undefined {
  if (!preview || symbolKey(preview.code, preview.year) !== key) {
    return override;
  }
  const color: Partial<Record<ColorField, string>> = { [preview.field]: preview.color };
  const next = { ...targetOverride(override, preview), ...color };
  return withTargetOverride(override, preview, next, defaultMode);
}

const colorSchema = z.string().refine(value => normalizeColor(value) !== null, '颜色解析不了');

const sizeSchema = (kind: SizeKind) => {
  const { min, max } = SIZE_REFERENCES[kind];
  return z.union([z.enum(SIZE_LEVELS), z.number().min(min).max(max)]);
};

const strokeWidths: readonly number[] = POINT_STROKE_WIDTHS;

// 存储时不知道资源的几何，各字段按自己的范围校验；不属于资源几何的字段在推导时不使用。
// 形状是后加的可选字段，版本号不变；形状的取值以后只能增加，不能改名或删除（ADR 0159）
const overrideSchema = z.object({
  shape: z.enum(POINT_SHAPE_NAMES).optional(),
  size: sizeSchema('circle').optional(),
  fillColor: colorSchema.optional(),
  strokeColor: colorSchema.optional(),
  strokeWidth: z
    .number()
    .refine(value => strokeWidths.includes(value), '描边宽度只能是 0～3')
    .optional(),
  color: colorSchema.optional(),
  width: sizeSchema('line').optional(),
  dash: z.enum(LINE_DASH_NAMES).optional(),
  outlineColor: colorSchema.optional(),
  fillStyle: z.enum(FILL_STYLE_NAMES).optional(),
  patternColor: colorSchema.optional(),
  outlineWidth: sizeSchema('outline').optional(),
  outlineDash: z.enum(LINE_DASH_NAMES).optional()
});

// 标注（ADR 0160）是后加的可选字段，版本号不变；字体、放置方式的取值以后只能增加，不能改名或删除。
// 字段名不在这里校验：登记改了时推导退回默认字段（labels.ts 的 resolveLabel）
const labelSchema = z.object({
  ...labelStyleOverrideShape,
  field: z.string().optional(),
  placement: z.enum(LABEL_PLACEMENT_NAMES).optional()
});

// 专题是后加的可选字段，版本号不变；专题的 id 不在这里校验，登记里没有了的专题保留、不生效
const themeSchema = z.object({ items: z.record(z.string(), overrideSchema).optional() });

// 叠加项是后加的可选字段，版本号不变；叠加项的 id 不在这里校验，登记里没有了的保留、不生效。
// 部分的字段同样按自己的范围校验，不属于这个部分的字段在推导时不使用；改色是后加的部分，版本号同样不变
const overlaySchema = z.object({
  outline: overrideSchema.optional(),
  badge: overrideSchema.optional(),
  tint: overrideSchema.optional()
} satisfies Record<OverlayPart, unknown>);

// 年份轮廓（ADR 0196）是后加的可选字段，版本号不变；线宽的档以后只能增加，不能改名或删除；颜色、各年单独的设置
// 比它晚加（ADR 0197），同样可选
const yearOutlineSchema = z.object({
  visible: z.boolean().optional(),
  dash: z.enum(LINE_DASH_NAMES).optional(),
  width: z.enum(YEAR_OUTLINE_WIDTH_NAMES).optional(),
  color: colorSchema.optional()
});

/** 存下的符号覆盖：按资源的普通对象 */
export const storedSymbolsSchema = z.record(
  z.string(),
  z.object({
    uniform: overrideSchema.optional(),
    mode: z.enum(['uniform', 'classified']).optional(),
    items: z.record(z.string(), overrideSchema).optional(),
    label: labelSchema.optional(),
    theme: z.string().optional(),
    themes: z.record(z.string(), themeSchema).optional(),
    overlays: z.record(z.string(), overlaySchema).optional(),
    yearOutline: yearOutlineSchema.optional(),
    yearOutlines: z.record(z.string(), yearOutlineSchema).optional()
  })
);

export type StoredSymbols = z.infer<typeof storedSymbolsSchema>;

/** 当前的覆盖转成存储格式 */
export function toStoredSymbols(overrides: SymbolOverrides): StoredSymbols {
  return Object.fromEntries(overrides);
}

/** 存下的覆盖还原；空的部分去掉，什么都不剩的资源不留；defaultModeOf 给出各资源的默认样式方式 */
export function fromStoredSymbols(
  stored: StoredSymbols,
  defaultModeOf: (code: string) => SymbolMode = () => CODE_DEFAULT_MODE
): SymbolOverrides {
  return new Map(
    Object.entries(stored).flatMap(([code, override]) => {
      const pruned = pruneOverride(override, defaultModeOf(code));
      return pruned ? [[code, pruned] as const] : [];
    })
  );
}
