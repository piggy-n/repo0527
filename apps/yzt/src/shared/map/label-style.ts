import { Color, type SymbolLayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import { z } from 'zod';
import { MAP_FONT_STACKS } from './map-fonts';

// 地图标注的外观（ADR 0160）：资源的标注和三维模型的名称（ADR 0194）共用的取值、存储的校验和图层的写法

/** 字体只有页面已经加载的普惠体两个字重（用户 2026-11-16），不下载字体或字形，写法见 MAP_FONT_STACKS（ADR 0160） */
export const LABEL_FONTS = {
  regular: { name: '普惠体 常规', stack: MAP_FONT_STACKS.regular },
  semibold: { name: '普惠体 中粗', stack: MAP_FONT_STACKS.semibold }
} as const satisfies Readonly<Record<string, { readonly name: string; readonly stack: readonly string[] }>>;

export type LabelFont = keyof typeof LABEL_FONTS;

/** 存进偏好的是键，以后只能增加，不能改名或删除（同点的形状，ADR 0159） */
export const LABEL_FONT_NAMES = Object.keys(LABEL_FONTS) as [LabelFont, ...LabelFont[]];

/** 字号（像素），只用双数 */
export const LABEL_SIZES = [10, 12, 14, 16, 18, 20] as const;

export type LabelSize = (typeof LABEL_SIZES)[number];

/** 描边宽度（像素） */
export const LABEL_HALO_WIDTHS = [0, 1, 1.5, 2, 3] as const;

export type LabelHaloWidth = (typeof LABEL_HALO_WIDTHS)[number];

/** 显示级别的范围：滑块的两头，最大级别拉到头时不限制（三维最大 20 级） */
export const LABEL_ZOOM_RANGE = { min: 8, max: 20 } as const;

/** 默认从 15 级起显示（用户 2026-11-16；模型的名称同样，用户 2026-12-15） */
export const DEFAULT_LABEL_MINZOOM = 15;

/** 标注的外观：字段、放置这些按标注的对象另加 */
export interface LabelStyle {
  readonly font: LabelFont;
  readonly size: LabelSize;
  readonly color: string;
  readonly haloColor: string;
  readonly haloWidth: LabelHaloWidth;
  /** 显示级别，整数，含两头 */
  readonly minzoom: number;
  readonly maxzoom: number;
  /** 压盖：文字之间允许重叠 */
  readonly overlap: boolean;
}

/** 取色器能拖动预览的两个颜色 */
export const LABEL_COLOR_FIELDS = ['color', 'haloColor'] as const;

export type LabelColorField = (typeof LABEL_COLOR_FIELDS)[number];

const channel = (component: number) => Math.round(component * 255);

/**
 * 取色器的预设色（两行各 10 个，正好排满 Element 的预设区）：列按色相从红到玫红，最后一列是黑白；
 * 上行是深色，下行是同一列和白色 1 : 1 混合的浅色
 */
export const COLOR_PRESETS: readonly string[] = [
  '#D9433F', '#E07B39', '#C79212', '#77A82E', '#2FA663', '#16B3B3', '#2278BE', '#7A4FC0', '#B03A6B', '#000000',
  '#ECA19F', '#F0BD9C', '#E3C989', '#BBD497', '#97D3B1', '#8BD9D9', '#91BCDF', '#BDA7E0', '#D89DB5', '#FFFFFF'
];

// SDF 符号的着色器（symbol_sdf.vertex.glsl）在不透明度低于 0.1 时整个不画：点的图标和标注的文字不低于 10%，0 仍是 0
const MIN_SDF_OPACITY = 0.1;

/** SDF 符号（点的图标、标注的文字）用的不透明度 */
export function sdfOpacity(opacity: number): number {
  return opacity === 0 ? 0 : Math.max(opacity, MIN_SDF_OPACITY);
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

/** 颜色规范化成 rgba(r, g, b, a)：r、g、b 是 0～255 的整数，a 保留两位小数；解析不了时为 null */
export function normalizeColor(value: string): string | null {
  const parsed = Color.parse(value);
  if (!parsed) {
    return null;
  }
  const [r, g, b, a] = parsed.rgb;
  return `rgba(${channel(r)}, ${channel(g)}, ${channel(b)}, ${Math.round(a * 100) / 100})`;
}

const LABEL_SIZE_VALUES: readonly number[] = LABEL_SIZES;
const LABEL_HALO_VALUES: readonly number[] = LABEL_HALO_WIDTHS;

const isLabelZoom = (value: number) =>
  Number.isInteger(value) && value >= LABEL_ZOOM_RANGE.min && value <= LABEL_ZOOM_RANGE.max;

/** 校验标注外观的改动（字体、字号、描边、颜色、级别顺序）；不合法时抛错 */
export function checkLabelStylePatch(
  current: Pick<LabelStyle, 'minzoom' | 'maxzoom'>,
  patch: Partial<LabelStyle>
): void {
  const { font, size, color, haloColor, haloWidth, minzoom, maxzoom } = patch;
  if (font !== undefined && !LABEL_FONT_NAMES.includes(font)) {
    throw new Error(`没有字体 ${font}`);
  }
  if (size !== undefined && !LABEL_SIZE_VALUES.includes(size)) {
    throw new RangeError(`字号只能是 ${LABEL_SIZES.join('、')}，收到 ${size}`);
  }
  if (haloWidth !== undefined && !LABEL_HALO_VALUES.includes(haloWidth)) {
    throw new RangeError(`描边宽度只能是 ${LABEL_HALO_WIDTHS.join('、')}，收到 ${haloWidth}`);
  }
  for (const value of [color, haloColor]) {
    if (value !== undefined && normalizeColor(value) === null) {
      throw new Error(`不是颜色：${value}`);
    }
  }
  const from = minzoom ?? current.minzoom;
  const to = maxzoom ?? current.maxzoom;
  if (!isLabelZoom(from) || !isLabelZoom(to) || from > to) {
    const { min, max } = LABEL_ZOOM_RANGE;
    throw new RangeError(`显示级别应是 ${min}～${max} 之间的整数、从小到大，收到 ${from}～${to}`);
  }
}

const labelZoomSchema = z.number().int().min(LABEL_ZOOM_RANGE.min).max(LABEL_ZOOM_RANGE.max);

const labelColorSchema = z.string().refine(value => Boolean(Color.parse(value)), '颜色解析不了');

/** 存储里外观的覆盖：每一项可选，取值只能是上面这些 */
export const labelStyleOverrideShape = {
  font: z.enum(LABEL_FONT_NAMES).optional(),
  size: z.literal(LABEL_SIZES).optional(),
  color: labelColorSchema.optional(),
  haloColor: labelColorSchema.optional(),
  haloWidth: z.literal(LABEL_HALO_WIDTHS).optional(),
  minzoom: labelZoomSchema.optional(),
  maxzoom: labelZoomSchema.optional(),
  overlap: z.boolean().optional()
};

/** 显示级别：不低于 floor（数据的最小显示级别）；最大级别含这一级，拉到头时不限制 */
export function labelZoomLimits(
  { minzoom, maxzoom }: Pick<LabelStyle, 'minzoom' | 'maxzoom'>,
  floor = 0
): Pick<SymbolLayerSpecification, 'minzoom' | 'maxzoom'> {
  const lowest = Math.max(minzoom, floor);
  return maxzoom >= LABEL_ZOOM_RANGE.max ? { minzoom: lowest } : { minzoom: lowest, maxzoom: maxzoom + 1 };
}

/** 编辑器里的一个可选字段：名称、属性名 */
export interface LabelEditField {
  readonly field: string;
  readonly name: string;
}

/** 编辑器改的一项或几项：外观，加上资源的字段和放置（放置的键由标注的对象自己校验） */
export type LabelEditPatch = Partial<LabelStyle> & { readonly field?: string; readonly placement?: string };

/**
 * 标注编辑器编辑的对象（ADR 0160、0194）：资源的标注、三维模型的名称各自的拥有者给出。
 * 字段、放置为空时编辑器没有这两行；label 为 null 时没有可标注的内容
 */
export interface LabelEditTarget {
  /** 对象的键：换了对象时丢弃上一个的颜色预览 */
  readonly key: string;
  readonly name: string;
  readonly labeled: boolean;
  readonly label: (LabelStyle & { readonly field?: string; readonly placement?: string }) | null;
  readonly fields: readonly LabelEditField[];
  /** 能用的放置方式：键和名称，按编辑器里的先后 */
  readonly placements: readonly { readonly key: string; readonly name: string }[];
  /** 和默认不同：能不能"恢复默认标注" */
  readonly customized: boolean;
  readonly setLabeled: (labeled: boolean) => void;
  readonly set: (patch: LabelEditPatch) => void;
  /** 取色器拖动时的预览，确认时用 set 写入（ADR 0044） */
  readonly preview: (field: LabelColorField, color: string) => void;
  /** 丢弃 key 这个对象没确认的预览 */
  readonly clearPreview: (key: string) => void;
  readonly reset: () => void;
}
