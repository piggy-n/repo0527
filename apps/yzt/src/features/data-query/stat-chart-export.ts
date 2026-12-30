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
