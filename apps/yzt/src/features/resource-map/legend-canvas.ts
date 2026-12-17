import type { ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { SwatchBox } from '@/shared/map/print/print-legend';
import { patternPreviewTile, PREVIEW_STROKE } from './fill-patterns';
import type { LegendBadge, LegendSwatch } from './legend';
import {
  badgeRadiusOf,
  casingWidthOf,
  type CircleSwatch,
  dashedBoxSides,
  fillBox,
  type FillSwatch,
  fittedDashPixels,
  haloWidthOf,
  type LineSwatch,
  lineWidthOf,
  outlineWidthOf,
  type Point,
  singleRadius,
  splitAlpha,
  yearOutlineMark,
  zigzag
} from './legend-swatch-geometry';
import { shapeSvgPath } from './point-shapes';
import type { YearOutlineLook } from './year-styles';

// 导出图片里的图例符号（ADR 0174）：画法和数值同页面上的 LegendSwatchIcon（ADR 0159），几何来自 legend-swatch-geometry；
// 点最外一圈的颜色同它的 halo（--color-border），图片是导出的数据，用固定的颜色
const HALO = '#e6ebf3';

// 面的预览框：描边（有衬底时连衬底）画在矩形边上，往里收半个线宽才不被裁掉；圆角 2 同 SVG
function fillPath(context: CanvasRenderingContext2D, swatch: FillSwatch, width: number, height: number): void {
  const box = fillBox(swatch, width, height);
  context.beginPath();
  context.roundRect(box.x, box.y, box.width, box.height, 2);
}

// 面中间的徽标（叠加项）：形状带描边，不写字（预览框里放不下，同 LegendSwatchIcon）；描边色先填满形状，定位针的孔露出描边色
function drawBadge(context: CanvasRenderingContext2D, badge: LegendBadge, width: number, height: number): void {
  const radius = badgeRadiusOf(height);
  const path = new Path2D(shapeSvgPath(badge.shape, width / 2, height / 2, radius));
  const stroke = Math.min(badge.strokeWidth, 1);
  context.setLineDash([]);
  context.lineJoin = 'round';
  if (stroke > 0) {
    context.fillStyle = badge.stroke;
    context.strokeStyle = badge.stroke;
    context.lineWidth = stroke * 2;
    // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- 这是 canvas 按路径填充，不是数组的 fill
    context.fill(path);
    context.stroke(path);
  }
  context.fillStyle = badge.fill;
  // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- 这是 canvas 按路径填充，不是数组的 fill
  context.fill(path, 'evenodd');
}

// 花纹：同 patternPreviewSvg 的图块，从左上角平铺，裁在面的范围里
function drawPattern(context: CanvasRenderingContext2D, swatch: FillSwatch, width: number, height: number): void {
  if (!swatch.pattern) {
    return;
  }
  const { size, path, dots } = patternPreviewTile(swatch.pattern.name);
  const lines = path === '' ? null : new Path2D(path);
  context.save();
  context.clip();
  context.strokeStyle = swatch.pattern.color;
  context.fillStyle = swatch.pattern.color;
  context.lineWidth = PREVIEW_STROKE;
  for (let x = 0; x < width; x += size) {
    for (let y = 0; y < height; y += size) {
      context.save();
      context.translate(x, y);
      if (lines) {
        context.stroke(lines);
      }
      for (const [cx, cy] of dots) {
        context.beginPath();
        context.arc(cx, cy, PREVIEW_STROKE, 0, Math.PI * 2);
        context.fill();
      }
      context.restore();
    }
  }
  context.restore();
}

// 面的描边：实线是圆角矩形；有线型时四条边分开画，同 LegendSwatchIcon（dashedBoxSides），四条互不重叠，半透明时不叠深
function drawOutline(
  context: CanvasRenderingContext2D,
  swatch: FillSwatch,
  outline: number,
  box: ReturnType<typeof fillBox>
): void {
  context.strokeStyle = swatch.outline;
  context.lineWidth = outline;
  if (!swatch.outlineDash) {
    context.beginPath();
    context.roundRect(box.x, box.y, box.width, box.height, 2);
    context.setLineDash([]);
    context.stroke();
    return;
  }
  context.lineCap = 'butt';
  for (const [from, to] of dashedBoxSides(box, outline)) {
    context.beginPath();
    context.moveTo(from[0], from[1]);
    context.lineTo(to[0], to[1]);
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    context.setLineDash(fittedDashPixels(swatch.outlineDash, outline, length) ?? []);
    context.stroke();
  }
  context.setLineDash([]);
}

function drawFill(context: CanvasRenderingContext2D, swatch: FillSwatch, width: number, height: number): void {
  const outline = outlineWidthOf(swatch, height);
  const casing = casingWidthOf(swatch, height);
  fillPath(context, swatch, width, height);
  context.fillStyle = swatch.fill;
  context.fill();
  drawPattern(context, swatch, width, height);
  if (casing > 0 && swatch.casing !== undefined) {
    fillPath(context, swatch, width, height);
    context.strokeStyle = swatch.casing;
    context.lineWidth = casing;
    context.stroke();
  }
  if (outline > 0) {
    drawOutline(context, swatch, outline, fillBox(swatch, width, height));
  }
  if (swatch.badge) {
    drawBadge(context, swatch.badge, width, height);
  }
}

// 半透明的线整组设透明度：先在不透明的一层上画完，再按透明度叠上去，线段、拐角和圆头重叠的地方不会叠出更深的斑点
function inLayer(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  alpha: number,
  draw: (target: CanvasRenderingContext2D) => void
): void {
  if (alpha >= 1) {
    draw(context);
    return;
  }
  const scale = Math.max(1, context.getTransform().a);
  const layer = context.canvas.ownerDocument.createElement('canvas');
  layer.width = Math.ceil(width * scale);
  layer.height = Math.ceil(height * scale);
  const target = layer.getContext('2d');
  if (!target) {
    return;
  }
  target.scale(scale, scale);
  draw(target);
  context.globalAlpha *= alpha;
  context.drawImage(layer, 0, 0, width, height);
}

// 一种线：实线是一条折线（圆线帽、圆拐角，同地图）；有线型时每段各自缩放线型，两端补上圆头
function drawLine(context: CanvasRenderingContext2D, swatch: LineSwatch, width: number, height: number): void {
  const points = zigzag(width, height);
  const [color, alpha] = splitAlpha(swatch.color);
  const lineWidth = lineWidthOf(swatch, height);
  inLayer(context, width, height, alpha, target => {
    target.strokeStyle = color;
    target.fillStyle = color;
    target.lineWidth = lineWidth;
    target.lineJoin = 'round';
    if (!swatch.dash) {
      target.lineCap = 'round';
      target.beginPath();
      points.forEach(([x, y], index) => (index === 0 ? target.moveTo(x, y) : target.lineTo(x, y)));
      target.stroke();
      return;
    }
    target.lineCap = 'butt';
    points.slice(1).forEach((to, index) => {
      const from = points[index] ?? to;
      drawSegment(target, from, to, swatch.dash, lineWidth);
    });
  });
}

function drawSegment(
  context: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  dash: readonly number[] | null,
  width: number
): void {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  context.setLineDash(fittedDashPixels(dash, width, length) ?? []);
  context.beginPath();
  context.moveTo(...from);
  context.lineTo(...to);
  context.stroke();
  for (const [x, y] of [from, to]) {
    context.beginPath();
    context.arc(x, y, width / 2, 0, Math.PI * 2);
    context.fill();
  }
}

// 点：最外一圈浅灰，再画描边、填充；描边在形状外面（同地图的 icon-halo）
function drawPoint(context: CanvasRenderingContext2D, swatch: CircleSwatch, width: number, height: number): void {
  const radius = singleRadius(swatch, height);
  const path = new Path2D(shapeSvgPath(swatch.shape, width / 2, height / 2, radius));
  context.lineJoin = 'round';
  context.strokeStyle = HALO;
  context.lineWidth = haloWidthOf(swatch.strokeWidth);
  context.stroke(path);
  if (swatch.strokeWidth > 0) {
    context.fillStyle = swatch.stroke;
    context.strokeStyle = swatch.stroke;
    context.lineWidth = swatch.strokeWidth * 2;
    // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- 这是 canvas 按路径填充，不是数组的 fill
    context.fill(path);
    context.stroke(path);
  }
  context.fillStyle = swatch.fill;
  // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- 这是 canvas 按路径填充，不是数组的 fill
  context.fill(path, 'evenodd');
}

/** 在 canvas 上画一个图例符号（ADR 0174）：box 一般是子图例的 22 × 16；opacity 是图层的透明度，同右侧图例变淡 */
export function drawLegendSwatch(
  context: CanvasRenderingContext2D,
  swatch: LegendSwatch,
  box: SwatchBox,
  opacity = 1
): void {
  context.save();
  context.translate(box.x, box.y);
  context.globalAlpha *= opacity;
  if (swatch.geometry === 'fill') {
    drawFill(context, swatch, box.width, box.height);
  } else if (swatch.geometry === 'line') {
    drawLine(context, swatch, box.width, box.height);
  } else {
    drawPoint(context, swatch, box.width, box.height);
  }
  context.restore();
}

/** 在 canvas 上画叠在符号上的年份轮廓（ADR 0196），画法同 LegendSwatchIcon；box、opacity 同 drawLegendSwatch */
export function drawYearOutline(
  context: CanvasRenderingContext2D,
  geometry: ResourceGeometry,
  look: YearOutlineLook,
  box: SwatchBox,
  opacity = 1
): void {
  const { mark, lineWidth, dash } = yearOutlineMark(geometry, look, box.width, box.height);
  context.save();
  context.translate(box.x, box.y);
  context.globalAlpha *= opacity;
  context.strokeStyle = look.color;
  context.lineWidth = lineWidth;
  context.lineJoin = 'round';
  context.setLineDash(dash ? [...dash] : []);
  context.beginPath();
  if (mark.kind === 'box') {
    context.roundRect(mark.x, mark.y, mark.width, mark.height, 2);
  } else if (mark.kind === 'polyline') {
    mark.points.forEach(([x, y], index) => (index === 0 ? context.moveTo(x, y) : context.lineTo(x, y)));
  } else {
    context.arc(mark.cx, mark.cy, mark.r, 0, Math.PI * 2);
  }
  context.stroke();
  context.restore();
}
