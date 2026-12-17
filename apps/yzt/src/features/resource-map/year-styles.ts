import type { ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { PointReachStop } from './labels';
import { LINE_DASHES, type LineDash, type ResourceLayerPart } from './symbols';

// 同一资源几个年份同时显示时怎样区分（ADR 0195 第 3 节、ADR 0196 第 1 节）：本体用资源的样式，每一年可以叠一层轮廓，
// 默认关、颜色默认是年份色（ADR 0197）

/** 年份色：同一年在各资源、各次打开都是同一种颜色 */
export const YEAR_COLORS: Readonly<Record<number, string>> = {
  2019: '#4d7c0f',
  2020: '#8c6d3f',
  2021: '#3b82f6',
  2022: '#d6457f',
  2023: '#12a3a3',
  2024: '#7b5cf0',
  2025: '#f08c2e',
  2026: '#e64b4b'
};

// 表里没有的年份按年份轮流取这几种
const SPARE_COLORS = ['#0f766e', '#b45309', '#6d28d9', '#be123c', '#0369a1', '#4d7c0f'] as const;

/** 一年的年份色 */
export function yearColor(year: number): string {
  return YEAR_COLORS[year] ?? SPARE_COLORS[Math.abs(year) % SPARE_COLORS.length];
}

/** 年份轮廓的线宽：三档，存在覆盖里的键以后只能增加，不能改名或删除 */
export const YEAR_OUTLINE_WIDTHS = {
  S: { label: '细', pixels: 1 },
  M: { label: '中', pixels: 2 },
  L: { label: '粗', pixels: 3 }
} as const satisfies Record<string, { readonly label: string; readonly pixels: number }>;

export type YearOutlineWidth = keyof typeof YEAR_OUTLINE_WIDTHS;

export const YEAR_OUTLINE_WIDTH_NAMES = Object.keys(YEAR_OUTLINE_WIDTHS) as [YearOutlineWidth, ...YearOutlineWidth[]];

/** 年份轮廓的设置，只记和默认不同的项（符号覆盖的 yearOutline、yearOutlines）；颜色是规范化的，不写时用年份色 */
export interface YearOutlineOverride {
  readonly visible?: boolean;
  readonly dash?: LineDash;
  readonly width?: YearOutlineWidth;
  readonly color?: string;
}

/** 叠加默认后的设置：颜色没选时仍是 undefined（用年份色） */
export type YearOutline = Required<Omit<YearOutlineOverride, 'color'>> & Pick<YearOutlineOverride, 'color'>;

/** 默认：不画（ADR 0197，用户 2026-12-16）；打开时虚线、细，年份色 */
export const DEFAULT_YEAR_OUTLINE: YearOutline = { visible: false, dash: 'dashed', width: 'S' };

/** 叠加覆盖后的设置 */
export function resolveYearOutline(override: YearOutlineOverride | undefined): YearOutline {
  return { ...DEFAULT_YEAR_OUTLINE, ...override };
}

/** 一年的轮廓画成什么样：颜色、线型和像素宽 */
export interface YearOutlineLook {
  readonly color: string;
  readonly dash: LineDash;
  readonly pixels: number;
}

/**
 * 一年要不要画轮廓、画成什么样：这一年画着（drawn 是画着的年份，只画一年也算）、轮廓打开时画；不画为 null
 */
export function yearOutlineLook(
  drawn: readonly number[],
  year: number,
  override: YearOutlineOverride | undefined
): YearOutlineLook | null {
  const outline = resolveYearOutline(override);
  if (!outline.visible || !drawn.includes(year)) {
    return null;
  }
  return { color: outline.color ?? yearColor(year), dash: outline.dash, pixels: YEAR_OUTLINE_WIDTHS[outline.width].pixels };
}

/** 年份轮廓图层的后缀：不是本体图层，也不是叠加项 */
export const YEAR_OUTLINE_SUFFIX = 'year-outline';

// 点外面的圈离画出的点留的空隙
const RING_GAP = 2;

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/**
 * 年份轮廓的图层，接在这一年的图层后面：面沿边往里画线（同叠加项的描边），线上叠一条线，点外面套圈（圈的半径按画出的点在各级
 * 伸出多远，reach 是 pointReach 的结果）。圈不能画线型
 */
export function yearOutlineParts(
  geometry: ResourceGeometry,
  look: YearOutlineLook,
  reach: readonly PointReachStop[] = []
): ResourceLayerPart[] {
  const { dasharray } = LINE_DASHES[look.dash];
  const dash = dasharray ? { 'line-dasharray': [...dasharray] } : {};
  if (geometry === 'fill') {
    const paint = { 'line-color': look.color, 'line-width': look.pixels, 'line-offset': look.pixels / 2, ...dash };
    return [{ suffix: YEAR_OUTLINE_SUFFIX, type: 'line', layout: {}, paint }];
  }
  if (geometry === 'line') {
    const paint = { 'line-color': look.color, 'line-width': look.pixels, ...dash };
    return [{ suffix: YEAR_OUTLINE_SUFFIX, type: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint }];
  }
  const radius = (stop: PointReachStop) =>
    Number((Math.max(stop.up, stop.down, stop.side) + RING_GAP + look.pixels / 2).toFixed(2));
  const stops = reach.flatMap(stop => [stop.zoom, radius(stop)]);
  return [
    {
      suffix: YEAR_OUTLINE_SUFFIX,
      type: 'circle',
      paint: {
        'circle-radius': stops.length >= 4 ? ['interpolate', ['linear'], ['zoom'], ...stops] : 6,
        'circle-color': TRANSPARENT,
        'circle-stroke-color': look.color,
        'circle-stroke-width': look.pixels
      }
    }
  ];
}
