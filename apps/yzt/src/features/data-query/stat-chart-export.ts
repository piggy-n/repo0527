const FONT_FAMILY = "'Alibaba PuHuiTi', 'Microsoft YaHei', sans-serif";
const BACKGROUND_COLOR = '#FFFFFF';
const ACCENT_COLOR = '#597EF7';
const TITLE_COLOR = '#1F2937';
const SUBTITLE_COLOR = '#8A94A6';
const DIVIDER_COLOR = '#EDF1F7';

const DEFAULT_PIXEL_RATIO = 2;
const PAD_X = 24;
const PAD_TOP = 20;
const PAD_BOTTOM = 20;
const HEADER_HEIGHT = 40;
const HEADER_GAP = 12;
const MIN_LOGICAL_WIDTH = 520;
const BAR_WIDTH = 3;
const BAR_HEIGHT = 16;
const BAR_GAP = 8;
const TITLE_SUBTITLE_GAP = 16;
const SUBTITLE_MAX_RATIO = 0.34;

export interface ChartPngExportOptions {
  /** 图表主标题（如「按权属性质多区划对比图斑面积」） */
  readonly title: string;
  /** 右侧浅灰对象副标题（如「地类图斑 2025」），为空时不绘制 */
  readonly subtitle?: string;
  /** 与 ECharts getDataURL 一致的像素倍比，默认 2 */
  readonly pixelRatio?: number;
}

export interface ChartPngLayout {
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly chartX: number;
  readonly chartY: number;
  readonly chartWidth: number;
  readonly chartHeight: number;
  readonly contentWidth: number;
  readonly headerCenterY: number;
  readonly dividerY: number;
}

/** 将 dataURL 转为 Blob 交由公共 saveFile 下载 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const [header = '', payload = ''] = dataUrl.split(',');
  const mime = /data:([^;]+)/.exec(header)?.[1] ?? 'image/png';
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/** 按指定像素倍比计算含左对齐蓝色竖杠标题栏的离屏导出画布几何尺寸 */
export function computeChartPngLayout(
  imagePixelWidth: number,
  imagePixelHeight: number,
  pixelRatio = DEFAULT_PIXEL_RATIO
): ChartPngLayout {
  const ratio = Math.max(1, pixelRatio);
  const chartWidth = Math.max(1, imagePixelWidth / ratio);
  const chartHeight = Math.max(1, imagePixelHeight / ratio);
  const logicalWidth = Math.max(MIN_LOGICAL_WIDTH, Math.ceil(chartWidth + PAD_X * 2));
  const logicalHeight = Math.ceil(PAD_TOP + HEADER_HEIGHT + HEADER_GAP + chartHeight + PAD_BOTTOM);
  const contentWidth = logicalWidth - PAD_X * 2;
  const chartX = PAD_X + (contentWidth - chartWidth) / 2;
  return {
    logicalWidth,
    logicalHeight,
    pixelWidth: Math.round(logicalWidth * ratio),
    pixelHeight: Math.round(logicalHeight * ratio),
    chartX,
    chartY: PAD_TOP + HEADER_HEIGHT + HEADER_GAP,
    chartWidth,
    chartHeight,
    contentWidth,
    headerCenterY: PAD_TOP + 15,
    dividerY: PAD_TOP + HEADER_HEIGHT - 1
  };
}

/** 在 Canvas 上按最大可用宽度截断文本并补充省略号，防止超长标题溢出裁边 */
export function truncateCanvasText(
  measure: (text: string) => number,
  text: string,
  maxWidth: number
): string {
  const trimmed = text.trim();
  if (trimmed === '' || maxWidth <= 0) {
    return '';
  }
  if (measure(trimmed) <= maxWidth) {
    return trimmed;
  }
  const ellipsis = '…';
  if (measure(ellipsis) > maxWidth) {
    return '';
  }
  let low = 0;
  let high = trimmed.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(`${trimmed.slice(0, mid)}${ellipsis}`) <= maxWidth) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low > 0 ? `${trimmed.slice(0, low)}${ellipsis}` : ellipsis;
}

function drawRoundedBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fill();
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener('load', () => resolve(image), { once: true });
    image.addEventListener('error', () => reject(new Error('图表图片加载失败')), { once: true });
    image.src = dataUrl;
  });
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(blob => {
        if (blob) {
          resolve(blob);
          return;
        }
        try {
          resolve(dataUrlToBlob(canvas.toDataURL('image/png')));
        } catch (error) {
          reject(error instanceof Error ? error : new Error('导出 PNG 失败'));
        }
      }, 'image/png');
      return;
    }
    try {
      resolve(dataUrlToBlob(canvas.toDataURL('image/png')));
    } catch (error) {
      reject(error instanceof Error ? error : new Error('导出 PNG 失败'));
    }
  });
}

/**
 * 离屏 2× Canvas 合成带标题栏的统计图 PNG（排版 A：左对齐蓝色竖杠 + 主标题 + 右侧浅灰对象名）：
 * 不改动页面在屏 ECharts 实例，零闪烁、不挤压绘图区；运行环境不支持 Canvas 时平滑退化为原图
 */
export async function composeChartPngBlob(
  chartDataUrl: string,
  options: ChartPngExportOptions
): Promise<Blob> {
  const ratio = Math.max(1, options.pixelRatio ?? DEFAULT_PIXEL_RATIO);
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return dataUrlToBlob(chartDataUrl);
  }
  try {
    const image = await loadImage(chartDataUrl);
    if (image.width <= 0 || image.height <= 0) {
      return dataUrlToBlob(chartDataUrl);
    }
    const layout = computeChartPngLayout(image.width, image.height, ratio);
    const canvas = document.createElement('canvas');
    canvas.width = layout.pixelWidth;
    canvas.height = layout.pixelHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return dataUrlToBlob(chartDataUrl);
    }

    ctx.scale(ratio, ratio);
    ctx.fillStyle = BACKGROUND_COLOR;
    ctx.fillRect(0, 0, layout.logicalWidth, layout.logicalHeight);

    // 左侧项目标志性蓝色竖杠（对齐 MxTitle 视觉风格）
    ctx.fillStyle = ACCENT_COLOR;
    drawRoundedBar(ctx, PAD_X, layout.headerCenterY - BAR_HEIGHT / 2, BAR_WIDTH, BAR_HEIGHT, 1.5);

    const measure = (text: string) => ctx.measureText(text).width;
    let subtitleWidth = 0;
    const rawSubtitle = options.subtitle?.trim() ?? '';
    if (rawSubtitle !== '') {
      ctx.font = `400 12px ${FONT_FAMILY}`;
      const fittedSub = truncateCanvasText(measure, rawSubtitle, layout.contentWidth * SUBTITLE_MAX_RATIO);
      if (fittedSub !== '') {
        subtitleWidth = measure(fittedSub);
        ctx.fillStyle = SUBTITLE_COLOR;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(fittedSub, layout.logicalWidth - PAD_X, layout.headerCenterY);
      }
    }

    ctx.font = `600 16px ${FONT_FAMILY}`;
    const titleX = PAD_X + BAR_WIDTH + BAR_GAP;
    const maxTitleWidth =
      layout.contentWidth - BAR_WIDTH - BAR_GAP - (subtitleWidth > 0 ? subtitleWidth + TITLE_SUBTITLE_GAP : 0);
    const fittedTitle = truncateCanvasText(measure, options.title, maxTitleWidth);
    if (fittedTitle !== '') {
      ctx.fillStyle = TITLE_COLOR;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(fittedTitle, titleX, layout.headerCenterY);
    }

    ctx.fillStyle = DIVIDER_COLOR;
    ctx.fillRect(PAD_X, layout.dividerY, layout.contentWidth, 1);

    ctx.drawImage(image, layout.chartX, layout.chartY, layout.chartWidth, layout.chartHeight);
    return await canvasToPngBlob(canvas);
  } catch {
    return dataUrlToBlob(chartDataUrl);
  }
}

export interface OverviewPngKpi {
  readonly title: string;
  readonly value: string;
  readonly unit: string;
}

export interface OverviewPngLegendItem {
  readonly color: string;
  readonly name: string;
  readonly ratioText: string;
}

export interface OverviewPngExportOptions {
  /** 总览图片主标题（如「江苏省 · 地类图斑 2025 · 地类统计图表」） */
  readonly title: string;
  readonly kpis: readonly OverviewPngKpi[];
  readonly donutTitle: string;
  readonly donutDataUrl: string;
  readonly donutCenterValue: string;
  readonly donutCenterSub: string;
  readonly legendItems: readonly OverviewPngLegendItem[];
  readonly barTitle: string;
  readonly barUnit: string;
  readonly barDataUrl: string;
  readonly pixelRatio?: number;
}

export interface OverviewPngLayout {
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly contentWidth: number;
  readonly headerCenterY: number;
  readonly dividerY: number;
  readonly kpiY: number;
  readonly kpiHeight: number;
  readonly chartsY: number;
  readonly chartsHeight: number;
  readonly donutCardWidth: number;
  readonly barCardX: number;
  readonly barCardWidth: number;
  readonly legendCols: 1 | 2;
  readonly legendRowHeight: number;
}

const OVERVIEW_LOGICAL_WIDTH = 1120;
const OVERVIEW_KPI_HEIGHT = 64;
const OVERVIEW_KPI_GAP = 12;
const OVERVIEW_SECTION_GAP = 14;
const OVERVIEW_CARD_GAP = 14;
const OVERVIEW_CARD_PAD = 14;
const OVERVIEW_CARD_HEADER_H = 26;
const OVERVIEW_MIN_CHART_H = 268;
const OVERVIEW_LEGEND_ROW_H = 22;
const OVERVIEW_DONUT_SIZE = 184;
const CARD_BG = '#F8FAFC';
const CARD_BORDER = '#E6EBF3';
const LABEL_COLOR = '#4B5563';

/** 计算统计图表整张总览 PNG（总标题 + 3 项指标条 + 左环形图与图例 + 右柱状图）的离屏画布布局 */
export function computeOverviewPngLayout(
  legendCount: number,
  pixelRatio = DEFAULT_PIXEL_RATIO
): OverviewPngLayout {
  const ratio = Math.max(1, pixelRatio);
  const logicalWidth = OVERVIEW_LOGICAL_WIDTH;
  const contentWidth = logicalWidth - PAD_X * 2;
  const legendCols: 1 | 2 = legendCount <= 6 ? 1 : 2;
  const rows = Math.max(1, Math.ceil(legendCount / legendCols));
  const legendNeeded = rows * OVERVIEW_LEGEND_ROW_H + OVERVIEW_CARD_HEADER_H + OVERVIEW_CARD_PAD * 2 + 12;
  const chartsHeight = Math.max(OVERVIEW_MIN_CHART_H, Math.min(720, legendNeeded));
  const headerCenterY = PAD_TOP + 15;
  const dividerY = PAD_TOP + HEADER_HEIGHT - 1;
  const kpiY = PAD_TOP + HEADER_HEIGHT + HEADER_GAP;
  const chartsY = kpiY + OVERVIEW_KPI_HEIGHT + OVERVIEW_SECTION_GAP;
  const logicalHeight = chartsY + chartsHeight + PAD_BOTTOM;
  const donutCardWidth = Math.round((contentWidth - OVERVIEW_CARD_GAP) * 0.56);
  const barCardX = PAD_X + donutCardWidth + OVERVIEW_CARD_GAP;
  const barCardWidth = contentWidth - donutCardWidth - OVERVIEW_CARD_GAP;
  return {
    logicalWidth,
    logicalHeight,
    pixelWidth: Math.round(logicalWidth * ratio),
    pixelHeight: Math.round(logicalHeight * ratio),
    contentWidth,
    headerCenterY,
    dividerY,
    kpiY,
    kpiHeight: OVERVIEW_KPI_HEIGHT,
    chartsY,
    chartsHeight,
    donutCardWidth,
    barCardX,
    barCardWidth,
    legendCols,
    legendRowHeight: OVERVIEW_LEGEND_ROW_H
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawCardFrame(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string
): void {
  drawRoundedRectPath(ctx, x, y, width, height, 6);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = CARD_BORDER;
  ctx.lineWidth = 1;
  ctx.stroke();
}

/**
 * 方案 B：将统计图表（总标题 + 3 项指标条 + 左环形图含圆心总值与图例 + 右柱状图）
 * 在离屏 2× Canvas 上合成为一张高清总览 PNG；运行环境不支持 Canvas 时退化为柱状图原图
 */
export async function composeOverviewPngBlob(options: OverviewPngExportOptions): Promise<Blob> {
  const ratio = Math.max(1, options.pixelRatio ?? DEFAULT_PIXEL_RATIO);
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return dataUrlToBlob(options.barDataUrl);
  }
  try {
    const [donutImg, barImg] = await Promise.all([loadImage(options.donutDataUrl), loadImage(options.barDataUrl)]);
    const layout = computeOverviewPngLayout(options.legendItems.length, ratio);
    const canvas = document.createElement('canvas');
    canvas.width = layout.pixelWidth;
    canvas.height = layout.pixelHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return dataUrlToBlob(options.barDataUrl);
    }
    const measure = (text: string) => ctx.measureText(text).width;

    ctx.scale(ratio, ratio);
    ctx.fillStyle = BACKGROUND_COLOR;
    ctx.fillRect(0, 0, layout.logicalWidth, layout.logicalHeight);

    // 1. 顶部总标题栏（蓝色竖杠 + 简洁主标题 + 分隔线）
    ctx.fillStyle = ACCENT_COLOR;
    drawRoundedBar(ctx, PAD_X, layout.headerCenterY - BAR_HEIGHT / 2, BAR_WIDTH, BAR_HEIGHT, 1.5);
    ctx.font = `600 16px ${FONT_FAMILY}`;
    ctx.fillStyle = TITLE_COLOR;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const fittedTitle = truncateCanvasText(measure, options.title, layout.contentWidth - BAR_WIDTH - BAR_GAP);
    ctx.fillText(fittedTitle, PAD_X + BAR_WIDTH + BAR_GAP, layout.headerCenterY);
    ctx.fillStyle = DIVIDER_COLOR;
    ctx.fillRect(PAD_X, layout.dividerY, layout.contentWidth, 1);

    // 2. 顶部 3 项指标条
    const kpiCount = Math.max(1, options.kpis.length);
    const kpiWidth = (layout.contentWidth - OVERVIEW_KPI_GAP * (kpiCount - 1)) / kpiCount;
    options.kpis.forEach((kpi, index) => {
      const cardX = PAD_X + index * (kpiWidth + OVERVIEW_KPI_GAP);
      drawCardFrame(ctx, cardX, layout.kpiY, kpiWidth, layout.kpiHeight, CARD_BG);
      ctx.fillStyle = ACCENT_COLOR;
      drawRoundedBar(ctx, cardX + 12, layout.kpiY + 13, 3, 12, 1.5);
      ctx.font = `600 12px ${FONT_FAMILY}`;
      ctx.fillStyle = TITLE_COLOR;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncateCanvasText(measure, kpi.title, kpiWidth - 32), cardX + 21, layout.kpiY + 19);

      ctx.font = `600 20px ${FONT_FAMILY}`;
      ctx.fillStyle = ACCENT_COLOR;
      ctx.textBaseline = 'alphabetic';
      const valText = kpi.value;
      ctx.fillText(valText, cardX + 21, layout.kpiY + 51);
      const valWidth = measure(valText);
      if (kpi.unit.trim() !== '') {
        ctx.font = `400 12px ${FONT_FAMILY}`;
        ctx.fillStyle = SUBTITLE_COLOR;
        const unitMax = Math.max(24, kpiWidth - 34 - valWidth);
        ctx.fillText(truncateCanvasText(measure, kpi.unit, unitMax), cardX + 27 + valWidth, layout.kpiY + 50);
      }
    });

    // 3. 左卡：构成环形图 + 圆心总值 + 多列图例
    drawCardFrame(ctx, PAD_X, layout.chartsY, layout.donutCardWidth, layout.chartsHeight, BACKGROUND_COLOR);
    const leftTitleY = layout.chartsY + OVERVIEW_CARD_PAD + 8;
    ctx.fillStyle = ACCENT_COLOR;
    drawRoundedBar(ctx, PAD_X + OVERVIEW_CARD_PAD, leftTitleY - 6, 3, 12, 1.5);
    ctx.font = `600 14px ${FONT_FAMILY}`;
    ctx.fillStyle = TITLE_COLOR;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      truncateCanvasText(measure, options.donutTitle, layout.donutCardWidth - OVERVIEW_CARD_PAD * 2 - 14),
      PAD_X + OVERVIEW_CARD_PAD + 9,
      leftTitleY
    );

    const bodyTop = layout.chartsY + OVERVIEW_CARD_PAD + OVERVIEW_CARD_HEADER_H;
    const bodyHeight = layout.chartsHeight - OVERVIEW_CARD_PAD * 2 - OVERVIEW_CARD_HEADER_H;
    const donutSize = Math.min(OVERVIEW_DONUT_SIZE, bodyHeight - 8);
    const donutX = PAD_X + OVERVIEW_CARD_PAD + 4;
    const donutY = bodyTop + (bodyHeight - donutSize) / 2;
    if (donutImg.width > 0 && donutImg.height > 0) {
      const scale = Math.min(donutSize / donutImg.width, donutSize / donutImg.height);
      const drawW = donutImg.width * scale;
      const drawH = donutImg.height * scale;
      ctx.drawImage(donutImg, donutX + (donutSize - drawW) / 2, donutY + (donutSize - drawH) / 2, drawW, drawH);
    }
    const ringCenterX = donutX + donutSize / 2;
    const ringCenterY = donutY + donutSize / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 15px ${FONT_FAMILY}`;
    ctx.fillStyle = TITLE_COLOR;
    ctx.fillText(truncateCanvasText(measure, options.donutCenterValue, donutSize * 0.54), ringCenterX, ringCenterY - 8);
    ctx.font = `400 11px ${FONT_FAMILY}`;
    ctx.fillStyle = SUBTITLE_COLOR;
    ctx.fillText(truncateCanvasText(measure, options.donutCenterSub, donutSize * 0.58), ringCenterX, ringCenterY + 10);

    const legendX = donutX + donutSize + 18;
    const legendWidth = PAD_X + layout.donutCardWidth - OVERVIEW_CARD_PAD - legendX;
    const colGap = 14;
    const colWidth = layout.legendCols === 2 ? (legendWidth - colGap) / 2 : legendWidth;
    const maxVisibleRows = Math.max(1, Math.floor(bodyHeight / layout.legendRowHeight));
    const maxItems = maxVisibleRows * layout.legendCols;
    const drawnItems = options.legendItems.slice(0, maxItems);
    const actualRows = Math.ceil(drawnItems.length / layout.legendCols);
    const legendStartY = bodyTop + Math.max(0, (bodyHeight - actualRows * layout.legendRowHeight) / 2);

    drawnItems.forEach((item, index) => {
      const row = Math.floor(index / layout.legendCols);
      const col = index % layout.legendCols;
      const cellX = legendX + col * (colWidth + colGap);
      const cellCenterY = legendStartY + row * layout.legendRowHeight + layout.legendRowHeight / 2;
      ctx.fillStyle = item.color;
      drawRoundedBar(ctx, cellX, cellCenterY - 4, 8, 8, 2);

      ctx.font = `400 12px ${FONT_FAMILY}`;
      const ratioWidth = measure(item.ratioText);
      ctx.fillStyle = TITLE_COLOR;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.ratioText, cellX + colWidth, cellCenterY);

      ctx.fillStyle = LABEL_COLOR;
      ctx.textAlign = 'left';
      const nameMax = Math.max(24, colWidth - 14 - ratioWidth - 8);
      ctx.fillText(truncateCanvasText(measure, item.name, nameMax), cellX + 14, cellCenterY);
    });

    // 4. 右卡：图斑数量柱状图
    drawCardFrame(ctx, layout.barCardX, layout.chartsY, layout.barCardWidth, layout.chartsHeight, BACKGROUND_COLOR);
    const rightTitleY = layout.chartsY + OVERVIEW_CARD_PAD + 8;
    ctx.fillStyle = ACCENT_COLOR;
    drawRoundedBar(ctx, layout.barCardX + OVERVIEW_CARD_PAD, rightTitleY - 6, 3, 12, 1.5);
    ctx.font = `600 14px ${FONT_FAMILY}`;
    ctx.fillStyle = TITLE_COLOR;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      truncateCanvasText(measure, options.barTitle, layout.barCardWidth - OVERVIEW_CARD_PAD * 2 - 72),
      layout.barCardX + OVERVIEW_CARD_PAD + 9,
      rightTitleY
    );
    if (options.barUnit.trim() !== '') {
      ctx.font = `400 12px ${FONT_FAMILY}`;
      ctx.fillStyle = SUBTITLE_COLOR;
      ctx.textAlign = 'right';
      ctx.fillText(options.barUnit, layout.barCardX + layout.barCardWidth - OVERVIEW_CARD_PAD, rightTitleY);
    }

    const barAreaX = layout.barCardX + OVERVIEW_CARD_PAD;
    const barAreaW = layout.barCardWidth - OVERVIEW_CARD_PAD * 2;
    if (barImg.width > 0 && barImg.height > 0) {
      // 上限按 1.08/ratio 约束，防止窄卡导出的 2× 柱图在宽卡内过度放大导致坐标轴字号偏粗
      const scale = Math.min(barAreaW / barImg.width, bodyHeight / barImg.height, 1.08 / ratio);
      const drawW = barImg.width * scale;
      const drawH = barImg.height * scale;
      ctx.drawImage(barImg, barAreaX + (barAreaW - drawW) / 2, bodyTop + (bodyHeight - drawH) / 2, drawW, drawH);
    }

    return await canvasToPngBlob(canvas);
  } catch {
    return dataUrlToBlob(options.barDataUrl);
  }
}
