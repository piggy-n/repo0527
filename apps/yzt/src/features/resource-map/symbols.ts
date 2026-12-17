import {
  Color,
  type ExpressionSpecification,
  type CircleLayerSpecification,
  type FillExtrusionLayerSpecification,
  type FillLayerSpecification,
  type LineLayerSpecification,
  type SymbolLayerSpecification
} from '@maplibre/maplibre-gl-style-spec';
import type { StyleImages } from '@mx/map-core';
import type { ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { ClassItem, SymbolClasses } from './classification';
import {
  BLANK_PATTERN_IMAGE_ID,
  FILL_PATTERNS,
  type FillPattern,
  PATTERN_ZOOM_STOPS,
  patternImageId,
  patternImages
} from './fill-patterns';
import type { MatchOutput } from './match-expression';
import {
  maxHaloWidth,
  type PointShape,
  SHAPE_BASE_RADIUS,
  shapeImageId,
  shapeImages,
  shapeOffset
} from './point-shapes';

// 符号模型（ADR 0044 第 1 节、ADR 0045 第 1 节）：点、线、面各自能调整的字段，以及符号到图层的转换；
// 数值沿用旧项目的 layerSymbolModel.js

/** 大小的四档，作用于整条随缩放插值的曲线（面的描边不随缩放） */
export const SIZE_LEVELS = ['S', 'M', 'L', 'XL'] as const;
export type SizeLevel = (typeof SIZE_LEVELS)[number];

const SIZE_FACTORS: Readonly<Record<SizeLevel, number>> = { S: 0.6, M: 1, L: 1.6, XL: 2.4 };

/** 四档之一，或参考级别下的自定义像素 */
export type SymbolSize = SizeLevel | number;

/** 有大小的三种东西：点的半径、线宽、面的描边宽度 */
export type SizeKind = 'circle' | 'line' | 'outline';

export interface SizeReference {
  /** 自定义像素以这一级为准；面的描边不随缩放，没有参考级别 */
  readonly zoom?: number;
  /** M 档在参考级别的像素 */
  readonly basePx: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** 点的半径看市级视角（12 级），线宽看区县视角（14 级）；面的描边是固定像素，0 表示无描边 */
export const SIZE_REFERENCES: Readonly<Record<SizeKind, SizeReference>> = {
  circle: { zoom: 12, basePx: 4, min: 1, max: 20, step: 0.5 },
  line: { zoom: 14, basePx: 1.8, min: 0.5, max: 12, step: 0.1 },
  outline: { basePx: 1, min: 0, max: 8, step: 0.1 }
};

/** 随缩放插值的断点：缩放级别和像素 */
export type SizeStops = readonly (readonly [zoom: number, pixels: number])[];

/** M 档的曲线 */
const BASE_STOPS: Readonly<Record<'circle' | 'line', SizeStops>> = {
  circle: [
    [6, 2],
    [12, 4],
    [16, 6]
  ],
  line: [
    [6, 0.6],
    [10, 1],
    [14, 1.8],
    [17, 3]
  ]
};

// SDF 符号的着色器（symbol_sdf.vertex.glsl）在不透明度低于 0.1 时整个不画，面、线和改版前的圆点还淡淡可见：
// 点的图标和标注的文字不低于 10%，0 仍是 0（ADR 0159 第 2 节、ADR 0160）
const MIN_SDF_OPACITY = 0.1;

/** SDF 符号（点的图标、标注的文字）用的不透明度 */
export function sdfOpacity(opacity: number): number {
  return opacity === 0 ? 0 : Math.max(opacity, MIN_SDF_OPACITY);
}

/** 点的描边宽度（像素，不随缩放） */
export const POINT_STROKE_WIDTHS = [0, 1, 2, 3] as const;

/** 线型；实线不设 line-dasharray */
export const LINE_DASHES = {
  solid: { label: '实线', dasharray: null },
  dashed: { label: '虚线', dasharray: [3, 2] },
  dotted: { label: '点线', dasharray: [1, 2] },
  dashDot: { label: '点划线', dasharray: [4, 2, 1, 2] }
} as const satisfies Record<string, { readonly label: string; readonly dasharray: readonly number[] | null }>;

export type LineDash = keyof typeof LINE_DASHES;

export const LINE_DASH_NAMES = Object.keys(LINE_DASHES) as [LineDash, ...LineDash[]];

/** 面的填充方式：无填充只有描边，均匀填充只有填充色，花纹叠在填充色上（ADR 0045 第 1 节） */
export const FILL_STYLES = {
  none: '无填充',
  solid: '均匀填充',
  horizontal: '水平',
  vertical: '垂直',
  cross: '十字',
  diagonal: '斜线',
  backDiagonal: '反斜线',
  xCross: 'X 斜线',
  dense: '紧凑',
  dot: '点阵'
} as const satisfies Record<'none' | 'solid' | FillPattern, string>;

export type FillStyle = keyof typeof FILL_STYLES;

export const FILL_STYLE_NAMES = Object.keys(FILL_STYLES) as [FillStyle, ...FillStyle[]];

const fillPatterns: readonly string[] = FILL_PATTERNS;

/** 填充方式是不是一种花纹 */
export function isFillPattern(style: FillStyle): style is FillPattern {
  return fillPatterns.includes(style);
}

export interface PointFields {
  /** 形状（ADR 0159）；以前存下的覆盖没有这个字段，是默认的圆 */
  readonly shape: PointShape;
  readonly size: SymbolSize;
  readonly fillColor: string;
  readonly strokeColor: string;
  readonly strokeWidth: number;
}

export interface LineFields {
  readonly color: string;
  readonly width: SymbolSize;
  readonly dash: LineDash;
}

export interface FillFields {
  readonly fillColor: string;
  readonly fillStyle: FillStyle;
  /** 花纹的颜色 */
  readonly patternColor: string;
  readonly outlineColor: string;
  readonly outlineWidth: SymbolSize;
  readonly outlineDash: LineDash;
}

export type ResourceSymbol =
  | ({ readonly geometry: 'circle' } & PointFields)
  | ({ readonly geometry: 'line' } & LineFields)
  | ({ readonly geometry: 'fill' } & FillFields);

type FillSymbol = Extract<ResourceSymbol, { geometry: 'fill' }>;

/** 符号的覆盖：只记和默认不同的字段（ADR 0044 第 3 节）；不属于资源几何的字段不参与推导 */
export type SymbolOverride = Partial<PointFields & LineFields & FillFields>;

export type SymbolField = keyof SymbolOverride;

/** 各几何能调整的字段 */
export const SYMBOL_FIELDS: Readonly<Record<ResourceGeometry, readonly SymbolField[]>> = {
  circle: ['shape', 'size', 'fillColor', 'strokeColor', 'strokeWidth'],
  line: ['color', 'width', 'dash'],
  fill: ['fillColor', 'fillStyle', 'patternColor', 'outlineColor', 'outlineWidth', 'outlineDash']
};

/** 颜色字段：比较差异、保存都用规范化后的值，拖动取色时可以预览 */
export const COLOR_FIELDS = [
  'fillColor',
  'strokeColor',
  'color',
  'outlineColor',
  'patternColor'
] as const satisfies readonly SymbolField[];
export type ColorField = (typeof COLOR_FIELDS)[number];

const colorFields: readonly SymbolField[] = COLOR_FIELDS;

export function isColorField(field: SymbolField): field is ColorField {
  return colorFields.includes(field);
}

// 0～1 的颜色分量换成 0～255 的整数
const channel = (component: number) => Math.round(component * 255);

/** 颜色规范化成 rgba(r, g, b, a)：r、g、b 是 0～255 的整数，a 保留两位小数；解析不了时为 null */
export function normalizeColor(value: string): string | null {
  const parsed = Color.parse(value);
  if (!parsed) {
    return null;
  }
  const [r, g, b, a] = parsed.rgb;
  return `rgba(${channel(r)}, ${channel(g)}, ${channel(b)}, ${Math.round(a * 100) / 100})`;
}

/** 编辑器里写出的色值：#RRGGBB，半透明时后面加百分比，如"#C74F98 35%"；解析不了时原样返回 */
export function colorLabel(value: string): string {
  const parsed = Color.parse(value);
  if (!parsed) {
    return value;
  }
  const [r, g, b, a] = parsed.rgb;
  const hex = `#${[r, g, b].map(component => channel(component).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  return a < 1 ? `${hex} ${Math.round(a * 100)}%` : hex;
}

/** 颜色改成给定的透明度 */
export function withAlpha(color: string, alpha: number): string {
  const [r, g, b] = (Color.parse(color) ?? Color.black).rgb;
  return new Color(r, g, b, alpha, false).toString();
}

/** 颜色在 Lab 空间往黑色插值 amount（0～1）：感知上均匀，各种色相加深的程度一致；透明度不变 */
export function darkenColor(color: string, amount: number): string {
  const parsed = Color.parse(color) ?? Color.black;
  // 插值连透明度一起插：终点用同透明度的黑色
  return Color.interpolate(parsed, new Color(0, 0, 0, parsed.a), amount, 'lab').toString();
}

/** 自定义大小按步长取整；越界、不是有限数时为 null */
export function normalizeSize(kind: SizeKind, size: SymbolSize): SymbolSize | null {
  if (typeof size === 'string') {
    return size;
  }
  const { min, max, step } = SIZE_REFERENCES[kind];
  if (!Number.isFinite(size)) {
    return null;
  }
  const rounded = Number((Math.round(size / step) * step).toFixed(1));
  return rounded >= min && rounded <= max ? rounded : null;
}

/** 输入框里的自定义大小：按步长取整；空、不是数、越界时为 null */
export function parseSize(kind: SizeKind, text: string): number | null {
  // 空字符串转成数是 0，面的描边会被当成"无描边"
  if (text.trim() === '') {
    return null;
  }
  // Number 会去掉首尾空格
  const size = normalizeSize(kind, Number(text));
  return typeof size === 'number' ? size : null;
}

/** 某档在参考级别下的像素，给自定义输入做初始值；面的描边就是它的宽度 */
export function sizePixels(kind: SizeKind, size: SymbolSize): number {
  const { basePx } = SIZE_REFERENCES[kind];
  return typeof size === 'number' ? size : Number((basePx * SIZE_FACTORS[size]).toFixed(2));
}

/** 按大小缩放 M 档曲线的像素，缩放断点不动 */
export function sizeStops(geometry: 'circle' | 'line', size: SymbolSize): SizeStops {
  const factor = typeof size === 'number' ? size / SIZE_REFERENCES[geometry].basePx : SIZE_FACTORS[size];
  return BASE_STOPS[geometry].map(([zoom, pixels]) => [zoom, Number((pixels * factor).toFixed(3))]);
}

// 断点的输出可以是数、颜色，也可以是按取值的 match（分类样式）
function interpolateZoom(
  stops: readonly (readonly [number, number | string | ExpressionSpecification])[]
): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], ...stops.flat()];
}

/** 随缩放插值的大小 */
export function sizeCurve(geometry: 'circle' | 'line', size: SymbolSize): ExpressionSpecification {
  return interpolateZoom(sizeStops(geometry, size));
}

// 同一字段的两个值是否相同：颜色比较规范化后的值
function sameValue(field: SymbolField, a: unknown, b: unknown): boolean {
  if (isColorField(field) && typeof a === 'string' && typeof b === 'string') {
    return normalizeColor(a) === normalizeColor(b);
  }
  return a === b;
}

/** 符号某个颜色字段的值；这个几何没有该字段时为 undefined */
export function colorOf(symbol: ResourceSymbol, field: ColorField): string | undefined {
  const fields: Partial<Record<SymbolField, unknown>> = symbol;
  const value = fields[field];
  return typeof value === 'string' ? value : undefined;
}

/** 叠加后的符号：默认符号加上属于这个几何的覆盖字段 */
export function resolveSymbol(defaults: ResourceSymbol, override: SymbolOverride | undefined): ResourceSymbol {
  if (!override) {
    return defaults;
  }
  if (defaults.geometry === 'circle') {
    return {
      geometry: 'circle',
      shape: override.shape ?? defaults.shape,
      size: override.size ?? defaults.size,
      fillColor: override.fillColor ?? defaults.fillColor,
      strokeColor: override.strokeColor ?? defaults.strokeColor,
      strokeWidth: override.strokeWidth ?? defaults.strokeWidth
    };
  }
  if (defaults.geometry === 'line') {
    return {
      geometry: 'line',
      color: override.color ?? defaults.color,
      width: override.width ?? defaults.width,
      dash: override.dash ?? defaults.dash
    };
  }
  return {
    geometry: 'fill',
    fillColor: override.fillColor ?? defaults.fillColor,
    fillStyle: override.fillStyle ?? defaults.fillStyle,
    patternColor: override.patternColor ?? defaults.patternColor,
    outlineColor: override.outlineColor ?? defaults.outlineColor,
    outlineWidth: override.outlineWidth ?? defaults.outlineWidth,
    outlineDash: override.outlineDash ?? defaults.outlineDash
  };
}

/** 新的覆盖：在原有覆盖上改动这些字段（值为 undefined 的不算改动），规范化后和默认相同的字段不记（ADR 0044 第 1、3 节） */
export function nextOverride(
  defaults: ResourceSymbol,
  override: SymbolOverride | undefined,
  patch: SymbolOverride
): SymbolOverride {
  const base: Partial<Record<SymbolField, unknown>> = defaults;
  const entries = SYMBOL_FIELDS[defaults.geometry].flatMap(field => {
    const value = patch[field] ?? override?.[field];
    if (value === undefined || sameValue(field, value, base[field])) {
      return [];
    }
    return [[field, isColorField(field) && typeof value === 'string' ? normalizeColor(value) : value]];
  });
  // 字段和值都来自 SymbolOverride 自己，只是经过了 entries 的往返
  return Object.fromEntries(entries) as SymbolOverride;
}

/** 资源一个图层的类型和样式，不含透明度：透明度是显示状态，推导时再乘上 */
export type ResourceLayerStyle =
  | { readonly type: 'fill'; readonly paint: NonNullable<FillLayerSpecification['paint']> }
  | {
      readonly type: 'line';
      readonly layout: NonNullable<LineLayerSpecification['layout']>;
      readonly paint: NonNullable<LineLayerSpecification['paint']>;
    }
  | {
      readonly type: 'symbol';
      readonly layout: NonNullable<SymbolLayerSpecification['layout']>;
      readonly paint: NonNullable<SymbolLayerSpecification['paint']>;
    }
  | { readonly type: 'fill-extrusion'; readonly paint: NonNullable<FillExtrusionLayerSpecification['paint']> }
  | { readonly type: 'circle'; readonly paint: NonNullable<CircleLayerSpecification['paint']> };

// 其他线型的图层后缀（ADR 0046 第 2 节）；实线如果用到，总在主图层
const DASH_SUFFIXES = { dashed: 'dashed', dotted: 'dotted', dashDot: 'dash-dot' } as const;
type DashSuffix = (typeof DASH_SUFFIXES)[keyof typeof DASH_SUFFIXES];

/** 画出要素本身的图层后缀：线按线型拆出的图层只加线型，每个要素只在其中一层；纹理、描边图层的后缀不算（ADR 0050 第 2 节） */
export function isBodyLayerSuffix(suffix: string): boolean {
  return Object.values<string>(DASH_SUFFIXES).includes(suffix);
}

/**
 * 资源的一个图层：主图层没有后缀，纹理图层、描边图层（ADR 0045 第 2 节）和其他线型的图层（ADR 0046 第 2 节）的 ID 加上后缀；
 * 按线型拆开时带上按要素线型的过滤，和几何类型的过滤一起用。叠加项（value-overlays.ts）的图层后缀以 overlay- 开头，过滤是命中的条件；
 * 年份轮廓（year-styles.ts，ADR 0196）的后缀是 year-outline，点的圈是 circle 图层
 */
export type ResourceLayerPart = ResourceLayerStyle & {
  readonly suffix?:
    | 'pattern'
    | 'outline'
    | DashSuffix
    | `outline-${DashSuffix}`
    | `overlay-${string}`
    | 'year-outline';
  readonly filter?: ExpressionSpecification;
};

/** 资源的图层（从下到上）和它们用到的样式图片 */
export interface ResourceStyleLayers {
  readonly parts: readonly ResourceLayerPart[];
  readonly images: StyleImages;
}

export const LINE_LAYOUT: NonNullable<LineLayerSpecification['layout']> = { 'line-join': 'round', 'line-cap': 'round' };

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/** 面的描边宽度（像素） */
export function outlinePixels(symbol: FillSymbol): number {
  return sizePixels('outline', symbol.outlineWidth);
}

/** 复杂描边：宽度不为 0，又不是 1 像素实线，要描边图层来画（ADR 0045 第 2 节） */
export function isComplexOutline(symbol: FillSymbol): boolean {
  const pixels = outlinePixels(symbol);
  return pixels !== 0 && (pixels !== 1 || symbol.outlineDash !== 'solid');
}

// 描边颜色随缩放的两个级别（同旧项目）
const OUTLINE_FADE_ZOOMS = [10, 14] as const;

const rgbOf = (color: Color) => color.rgb.slice(0, 3).map(channel).join(',');

// 描边颜色在两个级别的值：描边和填充的 RGB 不同时，10 级用填充色的 RGB 配描边的透明度，概览时小图斑看到的是主色；
// 无填充时没有主色可看
function outlineColorStops(symbol: FillSymbol): readonly [string, string] {
  const fill = Color.parse(symbol.fillColor);
  const outline = Color.parse(symbol.outlineColor);
  if (symbol.fillStyle === 'none' || !fill || !outline || rgbOf(fill) === rgbOf(outline)) {
    return [symbol.outlineColor, symbol.outlineColor];
  }
  return [withAlpha(symbol.fillColor, outline.a), symbol.outlineColor];
}

function hasGeometry<G extends ResourceGeometry>(
  symbol: ResourceSymbol,
  geometry: G
): symbol is Extract<ResourceSymbol, { geometry: G }> {
  return symbol.geometry === geometry;
}

const same = (values: readonly unknown[]) => values.every(value => JSON.stringify(value) === JSON.stringify(values[0]));

const NO_IMAGES: StyleImages = {};

type LineLayout = NonNullable<LineLayerSpecification['layout']>;
type LinePaint = NonNullable<LineLayerSpecification['paint']>;

// 一种线型的图层后缀：主图层（用到的线型里最靠前的一种）同基础后缀，其余加上线型
function dashSuffix(base: 'outline' | undefined, dash: LineDash, isMain: boolean): ResourceLayerPart['suffix'] {
  if (isMain || dash === 'solid') {
    return base;
  }
  return base ? `${base}-${DASH_SUFFIXES[dash]}` : DASH_SUFFIXES[dash];
}

// 一种线型的图层：线型是常量，实线不设；多种线型时带上按要素线型的过滤
function dashLayer(
  dash: LineDash,
  suffix: ResourceLayerPart['suffix'],
  filter: ExpressionSpecification | null,
  layout: LineLayout,
  paint: LinePaint
): ResourceLayerPart {
  const { dasharray } = LINE_DASHES[dash];
  return {
    type: 'line',
    layout,
    paint: dasharray ? { ...paint, 'line-dasharray': [...dasharray] } : paint,
    ...(suffix ? { suffix } : {}),
    ...(filter ? { filter } : {})
  };
}

/** 选中高亮的描边比符号自己的描边宽 2 像素（ADR 0159） */
export const HIGHLIGHT_HALO_EXTRA = 2;

/** 点的改色（叠加项）：命中条件的点只把填充换成这个颜色，形状、大小、描边不变 */
export interface PointTint {
  readonly condition: ExpressionSpecification;
  readonly color: string;
}

/**
 * 点的填充套上改色：按给出的先后，命中前面一项的用它的颜色，都不命中的是原来的颜色；没有改色时原样返回。
 * 点的 icon-color 只按取值组合、不随级别插值，case 才能包在最外层；以后改成随级别变时 MapLibre 的校验会报出来
 */
export function tintedColor(
  color: string | ExpressionSpecification,
  tints: readonly PointTint[]
): string | ExpressionSpecification {
  const [first, ...rest] = tints;
  if (!first) {
    return color;
  }
  const others = rest.flatMap(({ condition, color: tint }) => [condition, tint]);
  return ['case', first.condition, first.color, ...others, color];
}

/**
 * 资源的图层（ADR 0044 第 4 节、ADR 0045 第 2 节、ADR 0046 第 2 节）：每个取值一个符号，按属性组合成 match，
 * 所有取值相同的属性直接用这个值；随缩放的大小、描边颜色保留外层的缩放插值，在各断点的输出里做 match；
 * 线型不同的取值按线型拆成多个图层。面按需拆成主图层、纹理图层（有取值用了花纹）、描边图层（有取值是复杂描边）。
 * 点是一个 symbol 图层（ADR 0159）；给了 highlight 时是点的选中高亮：同样的形状和大小，描边换成这个颜色、加宽。
 * 给了 tints 时点的填充按条件换色（叠加项的改色），面、线不用
 */
export function classifiedLayers(
  classes: SymbolClasses,
  symbolOf: (item: ClassItem) => ResourceSymbol,
  highlight?: string,
  tints: readonly PointTint[] = []
): ResourceStyleLayers {
  const { items, combine } = classes;
  // 按键找符号：combine 交回来的取值不一定是同一个对象
  const symbols = new Map(items.map(item => [item.key, symbolOf(item)]));
  const [first] = items;
  const firstSymbol = first && symbols.get(first.key);
  if (!firstSymbol) {
    throw new Error('分类样式至少要有一个取值');
  }
  // 一个属性：各取值相同时直接用这个值，否则按匹配结构组合
  const value = <T extends MatchOutput>(output: (item: ClassItem) => T): T | ExpressionSpecification => {
    const values = items.map(output);
    return same(values) ? values[0] : combine(output);
  };
  // 随缩放的大小：各取值的断点相同（sizeStops 只缩放像素），外层是缩放插值，逐个断点组合像素
  const curve = (stopsOf: (item: ClassItem) => SizeStops): ExpressionSpecification =>
    interpolateZoom(stopsOf(first).map(([zoom], index) => [zoom, value(item => stopsOf(item)[index][1])]));
  // 按线型拆层：每种用到的线型一个图层，line-dasharray 是常量（实线不设），不在常量和按要素取值之间切换（MapLibre 6.12
  // 的缺陷会报错）；多种线型时每层按要素的线型过滤，要素的线型和颜色共用一套匹配规则，每个要素恰好进一层
  const dashParts: DashParts = (dashOf, base, layout, paint) => {
    const used = LINE_DASH_NAMES.filter(dash => items.some(item => dashOf(item) === dash));
    const featureDash = used.length > 1 ? combine(dashOf) : null;
    return used.map((dash, index) => {
      const filter: ExpressionSpecification | null = featureDash === null ? null : ['==', featureDash, dash];
      return dashLayer(dash, dashSuffix(base, dash, index === 0), filter, layout, paint);
    });
  };
  const symbolAt =
    <G extends ResourceGeometry>(geometry: G) =>
    (item: ClassItem) => {
      const symbol = symbols.get(item.key);
      if (!symbol || !hasGeometry(symbol, geometry)) {
        throw new Error(`取值 ${item.key} 的符号不是 ${geometry}`);
      }
      return symbol;
    };

  if (firstSymbol.geometry === 'fill') {
    return fillLayers(items, symbolAt('fill'), value, dashParts);
  }
  if (firstSymbol.geometry === 'line') {
    const line = symbolAt('line');
    const paint = {
      'line-color': value(item => line(item).color),
      'line-width': curve(item => sizeStops('line', line(item).width))
    };
    return { parts: dashParts(item => line(item).dash, undefined, LINE_LAYOUT, paint), images: NO_IMAGES };
  }
  return pointLayers(items, symbolAt('circle'), value, highlight, tints);
}

type ValueOf = <T extends MatchOutput>(output: (item: ClassItem) => T) => T | ExpressionSpecification;

type PointSymbol = Extract<ResourceSymbol, { geometry: 'circle' }>;

// 点的 icon-size：半径除以图片里形状的半径；按 M 档曲线的断点，和原来 circle-radius 的曲线相同
const iconSizes = (symbol: PointSymbol): number[] =>
  sizeStops('circle', symbol.size).map(([, pixels]) => Number((pixels / SHAPE_BASE_RADIUS).toFixed(4)));

/** 点在某一级的 icon-size：同图层的曲线，断点之间线性插值，两头取端点的值（点选按它算画出的大小） */
export function pointIconSize(size: SymbolSize, zoom: number): number {
  const stops = sizeStops('circle', size);
  const index = stops.findIndex(([stopZoom]) => stopZoom >= zoom);
  const after = stops[index === -1 ? stops.length - 1 : index];
  const before = stops[Math.max(0, index - 1)];
  if (!after || !before || index <= 0) {
    return (after?.[1] ?? 0) / SHAPE_BASE_RADIUS;
  }
  const ratio = (zoom - before[0]) / (after[0] - before[0]);
  return (before[1] + (after[1] - before[1]) * ratio) / SHAPE_BASE_RADIUS;
}

const POINT_ZOOMS = sizeStops('circle', 'M').map(([zoom]) => zoom);

// 数值写成按要素求值的表达式（每个要素都一样）；本来就按要素的表达式原样
const perFeature = (output: number | ExpressionSpecification): number | ExpressionSpecification =>
  typeof output === 'number' ? ['case', ['has', '$'], output, output] : output;

/**
 * 点的 symbol 图层（ADR 0159）：SDF 形状图片按取值 match，填充是 icon-color，描边是 icon-halo；
 * 描边宽度在每个断点按 icon-size 限制，超出距离场的范围会露出图片的方框（实测）；描边为 0 时描边色透明，免得边缘有一圈抗锯齿的描边色。
 * 点不参与碰撞，全部画出、都能查到。命中改色的点只换填充（高亮时也是，描边换成高亮色）
 */
function pointLayers(
  items: readonly ClassItem[],
  point: (item: ClassItem) => PointSymbol,
  value: ValueOf,
  highlight: string | undefined,
  tints: readonly PointTint[]
): ResourceStyleLayers {
  const shapeOf = (item: ClassItem) => point(item).shape;
  // 各断点的值相同时直接用这个值，否则外层按缩放插值
  const zoomCurve = (at: (item: ClassItem, index: number) => number) => {
    const outputs = POINT_ZOOMS.map((_, index) => value(item => at(item, index)));
    const [first] = outputs;
    if (first !== undefined && same(outputs)) {
      return first;
    }
    return interpolateZoom(POINT_ZOOMS.map((zoom, index) => [zoom, outputs[index] ?? 0]));
  };
  // 描边宽度随级别变化时写成按要素求值的表达式（每个要素的值都一样）：MapLibre 只随级别变化的 paint 属性按地图的级别求值，
  // icon-size 却按瓦片覆盖的级别求值，倾斜时远处是低级别的瓦片、图标小，描边按地图的级别算就超出距离场、露出方框（实测 85°）；
  // 按要素求值的 paint 属性也按瓦片的级别求值，和 icon-size 对得上（ADR 0159 第 2 节）
  const haloCurve = (at: (item: ClassItem, index: number) => number) => {
    const outputs = POINT_ZOOMS.map((_, index) => value(item => at(item, index)));
    const [first] = outputs;
    if (first !== undefined && same(outputs)) {
      return first;
    }
    return interpolateZoom(POINT_ZOOMS.map((zoom, index) => [zoom, perFeature(outputs[index] ?? 0)]));
  };
  const extra = highlight === undefined ? 0 : HIGHLIGHT_HALO_EXTRA;
  const haloWidth = (item: ClassItem, index: number) => {
    const size = iconSizes(point(item))[index] ?? 0;
    return Number(Math.min(point(item).strokeWidth + extra, maxHaloWidth(size)).toFixed(2));
  };
  const haloColor = (item: ClassItem) => {
    if (highlight !== undefined) {
      return highlight;
    }
    return point(item).strokeWidth === 0 ? TRANSPARENT : point(item).strokeColor;
  };
  const layout: NonNullable<SymbolLayerSpecification['layout']> = {
    'icon-image': value(item => shapeImageId(shapeOf(item))),
    'icon-size': zoomCurve((item, index) => iconSizes(point(item))[index] ?? 0),
    // 不是定位针的也写上 [0, 0]：写了 icon-offset 的图层，MapLibre 6.12 倾斜时不按透视缩小图标（draw_symbol 的 isOffset），
    // 描边按平视算的上限在任何倾斜下都成立，远处的点和近处一样大（ADR 0159 第 2 节）
    'icon-offset': value((item): ExpressionSpecification => ['literal', [...shapeOffset(shapeOf(item))]]),
    'icon-allow-overlap': true,
    'icon-ignore-placement': true
  };
  const paint = {
    'icon-color': tintedColor(value(item => point(item).fillColor), tints),
    'icon-halo-color': value(haloColor),
    'icon-halo-width': haloCurve(haloWidth)
  };
  return { parts: [{ type: 'symbol', layout, paint }], images: shapeImages(items.map(shapeOf)) };
}

// 按线型拆出的图层：base 是主图层的后缀，paint 是各线型共用的部分
type DashParts = (
  dashOf: (item: ClassItem) => LineDash,
  base: 'outline' | undefined,
  layout: LineLayout,
  paint: LinePaint
) => ResourceLayerPart[];

// 面的主图层、纹理图层、描边图层（ADR 0045 第 2 节），描边按线型拆层（ADR 0046 第 2 节）
function fillLayers(
  items: readonly ClassItem[],
  fill: (item: ClassItem) => FillSymbol,
  value: ValueOf,
  dashParts: DashParts
): ResourceStyleLayers {
  const fillColorOf = (item: ClassItem) => (fill(item).fillStyle === 'none' ? TRANSPARENT : fill(item).fillColor);
  const complex = items.some(item => isComplexOutline(fill(item)));
  // 描边颜色：每个取值两个级别的值都相同时是一个值，否则外层按缩放插值
  const outlineColor = (stopsOf: (item: ClassItem) => readonly [string, string]) => {
    if (items.every(item => stopsOf(item)[0] === stopsOf(item)[1])) {
      return value(item => stopsOf(item)[1]);
    }
    return interpolateZoom(OUTLINE_FADE_ZOOMS.map((zoom, index) => [zoom, value(item => stopsOf(item)[index])]));
  };
  // 主图层的描边：有描边图层时都交给它；0 像素透明，1 像素实线用描边色
  const mainOutline = (item: ClassItem): readonly [string, string] =>
    complex || outlinePixels(fill(item)) === 0 ? [TRANSPARENT, TRANSPARENT] : outlineColorStops(fill(item));
  // MapLibre 不设 fill-outline-color 时用填充色描边：都是和填充同色的 1 像素实线时省掉（和原来一样）
  const sameAsFill = (item: ClassItem) =>
    outlinePixels(fill(item)) === 1 && normalizeColor(fill(item).outlineColor) === normalizeColor(fillColorOf(item));
  const outlineIsFill = !complex && items.every(sameAsFill);
  const parts: ResourceLayerPart[] = [
    {
      type: 'fill',
      paint: {
        'fill-color': value(fillColorOf),
        ...(outlineIsFill ? {} : { 'fill-outline-color': outlineColor(mainOutline) })
      }
    }
  ];

  const patternOf = (item: ClassItem): FillPattern | null => {
    const style = fill(item).fillStyle;
    return isFillPattern(style) ? style : null;
  };
  const used = new Set(items.flatMap(item => patternOf(item) ?? []));
  let images = NO_IMAGES;
  if (used.size > 0) {
    // 没有花纹的取值用透明图片：同一图层不能混用 SDF 和普通图片
    const imageAt = (band: 0 | 1 | 2) => (item: ClassItem) => {
      const pattern = patternOf(item);
      return pattern ? patternImageId(pattern, band) : BLANK_PATTERN_IMAGE_ID;
    };
    const [medium, high] = PATTERN_ZOOM_STOPS;
    parts.push({
      suffix: 'pattern',
      type: 'fill',
      paint: {
        'fill-pattern': ['step', ['zoom'], value(imageAt(0)), medium, value(imageAt(1)), high, value(imageAt(2))],
        // 花纹不过渡：过渡期间 MapLibre 仍按旧图片取图集位置，重新加载的瓦片里没有旧图片，会画错约 300 毫秒
        // （docs/archive/migration.md"切换填充方式的闪烁"）
        'fill-pattern-transition': { duration: 0, delay: 0 },
        'fill-color': value(item => (patternOf(item) ? fill(item).patternColor : TRANSPARENT)),
        // 纹理图层不画边线：默认的边线会盖住主图层的 1 像素描边（ADR 0045 审阅时实测）
        'fill-antialias': false
      }
    });
    images = patternImages(used, items.some(item => !patternOf(item)));
  }

  if (complex) {
    // 线宽是固定像素，内收半个线宽，描边只画在图斑里面（MVT 的外环顺时针，正偏移朝内）
    const paint = {
      'line-color': outlineColor(item => outlineColorStops(fill(item))),
      'line-width': value(item => outlinePixels(fill(item))),
      'line-offset': value(item => outlinePixels(fill(item)) / 2)
    };
    // 无描边（0 像素）的取值什么也不画，线型不算数：归到画出来的取值用的线型里，不为它多拆一层
    const drawn = items.find(item => outlinePixels(fill(item)) > 0);
    const fallback = drawn ? fill(drawn).outlineDash : 'solid';
    const dashOf = (item: ClassItem) => (outlinePixels(fill(item)) > 0 ? fill(item).outlineDash : fallback);
    parts.push(...dashParts(dashOf, 'outline', {}, paint));
  }
  return { parts, images };
}

// 统一样式只有一个符号，所有属性都直接用它的值
const UNIFORM: SymbolClasses = {
  items: [{ key: '$uniform', label: '', color: '' }],
  combine: () => {
    throw new Error('统一样式只有一个符号，不按取值组合');
  }
};

/** 统一样式的图层：同分类样式的规则，只有一个取值；highlight、tints 同 classifiedLayers */
export function symbolLayers(
  symbol: ResourceSymbol,
  highlight?: string,
  tints: readonly PointTint[] = []
): ResourceStyleLayers {
  return classifiedLayers(UNIFORM, () => symbol, highlight, tints);
}

/**
 * 三维里拉伸的面：只有一个没有后缀的 fill-extrusion 图层，高度是给出的表达式、从地面起；颜色是各取值的填充色去掉透明度
 * （MapLibre 的颜色预乘透明度，拉伸的着色器不除回来，半透明画成暗色、透明画成黑色），无填充的取值同样用它；
 * 花纹、描边不画，不带图片
 */
export function extrudedLayers(
  classes: SymbolClasses,
  symbolOf: (item: ClassItem) => ResourceSymbol,
  height: ExpressionSpecification
): ResourceStyleLayers {
  const { items, combine } = classes;
  // 按键找符号：combine 交回来的取值不一定是同一个对象
  const symbols = new Map(items.map(item => [item.key, symbolOf(item)]));
  const opaqueFill = (item: ClassItem) => {
    const symbol = symbols.get(item.key);
    if (!symbol || !hasGeometry(symbol, 'fill')) {
      throw new Error(`取值 ${item.key} 的符号不是面`);
    }
    return withAlpha(symbol.fillColor, 1);
  };
  const colors = items.map(opaqueFill);
  const [first] = colors;
  if (first === undefined) {
    throw new Error('分类样式至少要有一个取值');
  }
  const paint = {
    'fill-extrusion-color': same(colors) ? first : combine(opaqueFill),
    'fill-extrusion-height': height,
    'fill-extrusion-base': 0
  };
  return { parts: [{ type: 'fill-extrusion', paint }], images: NO_IMAGES };
}

/** 统一样式拉伸的面：同 extrudedLayers，只有一个取值 */
export function extrudedSymbolLayers(symbol: ResourceSymbol, height: ExpressionSpecification): ResourceStyleLayers {
  return extrudedLayers(UNIFORM, () => symbol, height);
}
