import { Color } from '@maplibre/maplibre-gl-style-spec';
import type { ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { LegendSwatch } from './legend';
import { LINE_DASHES, withAlpha } from './symbols';
import type { YearOutlineLook } from './year-styles';

// 图例符号的几何（ADR 0159）：页面上的 SVG（LegendSwatchIcon）和导出图片里的 canvas（legend-canvas，ADR 0174）按同一套数值画

/** 三种尺寸：摘要 28 × 20（图例浮层的标题），子图例 22 × 16（也用在导出的图例里），图层列表的行首和右侧图例的行 20 × 14 */
export type SwatchSize = 'summary' | 'item' | 'small';

export const SWATCH_SIZES: Readonly<Record<SwatchSize, readonly [width: number, height: number]>> = {
  summary: [28, 20],
  item: [22, 16],
  small: [20, 14]
};

export type Point = readonly [x: number, y: number];
export type FillSwatch = Extract<LegendSwatch, { geometry: 'fill' }>;
export type LineSwatch = Extract<LegendSwatch, { geometry: 'line' }>;
export type CircleSwatch = Extract<LegendSwatch, { geometry: 'circle' }>;

export const round = (value: number) => Number(value.toFixed(2));

/** 线宽按预览框的高度限制，太细看不见 */
export function lineWidthOf(swatch: LineSwatch, height: number): number {
  const max = height <= 14 ? 2.4 : height <= 16 ? 2.6 : 3;
  return Math.max(1.2, Math.min(swatch.width, max));
}

/** 面的描边宽度按预览框的高度限制（28 × 20 里最多 4） */
export function outlineWidthOf(swatch: FillSwatch, height: number): number {
  return Math.min(swatch.outlineWidth, height / 5);
}

/** 描边下面的衬底（叠加项）比描边宽 2 像素，同地图；没有衬底、没有描边时为 0 */
export function casingWidthOf(swatch: FillSwatch, height: number): number {
  const outline = outlineWidthOf(swatch, height);
  return swatch.casing !== undefined && outline > 0 ? outline + 2 : 0;
}

/** 面的预览框：描边（有衬底时是衬底）画在矩形边上，往里收半个线宽才不被裁掉 */
export function fillBox(swatch: FillSwatch, width: number, height: number) {
  const inset = Math.max(outlineWidthOf(swatch, height), casingWidthOf(swatch, height)) / 2;
  return { x: inset, y: inset, width: width - inset * 2, height: height - inset * 2 };
}

/**
 * 有线型的框分成四条边画（中线的两端）：一整圈的虚线从一个角起算，四个角长短不一；分开以后每条边按自己的长度缩放线型、
 * 两端落在实的部分（fittedDashPixels），对边一样长，四个角对称。上下两条各伸出半个线宽盖住拐角，左右两条夹在中间，
 * 四条互不重叠，半透明时拐角不叠深
 */
export function dashedBoxSides(
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  lineWidth: number
): [Point, Point][] {
  const half = lineWidth / 2;
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  return [
    [
      [box.x - half, box.y],
      [right + half, box.y]
    ],
    [
      [right, box.y + half],
      [right, bottom - half]
    ],
    [
      [right + half, bottom],
      [box.x - half, bottom]
    ],
    [
      [box.x, bottom - half],
      [box.x, box.y + half]
    ]
  ];
}

/**
 * 面中间徽标的半径：按预览框的高度，子图例 22 × 16 里是 4，四周露出虚线框。预览框里放不下徽标上的字（1 倍屏上 8 号的字
 * 糊成一团，2026-11-30 截图比较），只画形状，名称写在旁边
 */
export function badgeRadiusOf(height: number): number {
  return round(height * 0.25);
}

/** 线型以线宽为单位（同 MapLibre 的 line-dasharray），换成像素 */
export function dashPixels(dash: readonly number[] | null, width: number): number[] | undefined {
  return dash?.map(value => round(value * width));
}

/**
 * 折线一段上的线型（像素）：两端都落在实的部分（整数个周期再加第一段），折线的拐角不断开；
 * 单位不超过线宽（同地图上的比例），短的线段里线型按比例缩小，至少一个周期；线宽或周期不是正数时没有线型
 */
export function fittedDashPixels(dash: readonly number[] | null, width: number, length: number): number[] | undefined {
  const period = dash?.reduce((sum, value) => sum + value, 0) ?? 0;
  if (!dash || width <= 0 || period <= 0) {
    return undefined;
  }
  const first = dash[0] ?? 0;
  let count = 1;
  let unit = length / (period + first);
  while (unit > width) {
    count += 1;
    unit = length / (count * period + first);
  }
  return dashPixels(dash, unit);
}

/** 三段的折线（∧∨），两端留出线帽的位置 */
export function zigzag(width: number, height: number): Point[] {
  const margin = 2.5;
  return [
    [margin, height * 0.72],
    [width * 0.37, height * 0.3],
    [width * 0.63, height * 0.7],
    [width - margin, height * 0.28]
  ];
}

/** 颜色拆成不透明的颜色和透明度：半透明的线整组设透明度，线段、拐角和圆头重叠的地方不会叠出更深的斑点 */
export function splitAlpha(color: string): readonly [opaque: string, alpha: number] {
  const alpha = Color.parse(color)?.a ?? 1;
  return alpha < 1 ? [withAlpha(color, 1), round(alpha)] : [color, 1];
}

/** 形状离中心最远 1.2 个半径（定位针、五角星），加上描边和浅灰的一圈要放得进预览框 */
const SHAPE_EXTENT = 1.2;

/** 单个点的半径：按符号的半径换算到预览框（28 × 20 时不变），不小于 2.5 */
export function singleRadius(swatch: CircleSwatch, height: number): number {
  const fits = (height / 2 - swatch.strokeWidth - 0.75) / SHAPE_EXTENT;
  return Math.max(2.5, Math.min((swatch.radius * height) / 20, fits));
}

/** 点最外一圈浅灰的线宽：描边两侧加 1.5，白色描边在浅色底上也看得出边界 */
export function haloWidthOf(strokeWidth: number): number {
  return round(strokeWidth * 2 + 1.5);
}

/** 叠在符号上的年份轮廓（ADR 0196）：面是往里收半个线宽的框，线是同一条折线，点是贴着预览框的圈；线型的像素已经乘上线宽 */
export type YearOutlineMark =
  | { readonly kind: 'box'; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | { readonly kind: 'polyline'; readonly points: readonly Point[] }
  | { readonly kind: 'ring'; readonly cx: number; readonly cy: number; readonly r: number };

/** 年份轮廓在预览框里的画法：线宽最多 2，太粗会盖住符号 */
export function yearOutlineMark(
  geometry: ResourceGeometry,
  look: YearOutlineLook,
  width: number,
  height: number
): { readonly mark: YearOutlineMark; readonly lineWidth: number; readonly dash: readonly number[] | null } {
  const lineWidth = Math.min(look.pixels, 2);
  const pattern = LINE_DASHES[look.dash].dasharray;
  const dash = pattern ? pattern.map(value => round(value * Math.max(lineWidth, 1.5))) : null;
  const half = lineWidth / 2;
  if (geometry === 'fill') {
    return { mark: { kind: 'box', x: half, y: half, width: width - lineWidth, height: height - lineWidth }, lineWidth, dash };
  }
  if (geometry === 'line') {
    return { mark: { kind: 'polyline', points: zigzag(width, height) }, lineWidth, dash };
  }
  return { mark: { kind: 'ring', cx: width / 2, cy: height / 2, r: round(height / 2 - half) }, lineWidth, dash };
}
