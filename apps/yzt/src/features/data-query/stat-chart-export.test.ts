import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  composeChartPngBlob,
  composeOverviewPngBlob,
  computeChartPngLayout,
  computeOverviewPngLayout,
  dataUrlToBlob,
  truncateCanvasText
} from './stat-chart-export';

// 1x1 有效 PNG（base64）
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

const fixedWidthMeasure = (text: string) => text.length * 10;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('stat-chart-export', () => {
  it('按像素倍比计算含标题栏与留白的画布尺寸，并对窄图施加最小逻辑宽度', () => {
    const regular = computeChartPngLayout(1600, 600, 2);
    expect(regular.chartWidth).toBe(800);
    expect(regular.chartHeight).toBe(300);
    expect(regular.logicalWidth).toBe(848);
    expect(regular.pixelWidth).toBe(1696);
    expect(regular.chartX).toBe(24);
    expect(regular.chartY).toBe(72);
    expect(regular.logicalHeight).toBe(392);
    expect(regular.pixelHeight).toBe(784);

    // 窄图时保证逻辑宽度不低于 520，并将图表水平居中
    const narrow = computeChartPngLayout(400, 200, 2);
    expect(narrow.logicalWidth).toBe(520);
    expect(narrow.chartX).toBe(160);
  });

  it('按宽度精确截断超长标题并补充省略号，未超限时保持原文', () => {
    expect(truncateCanvasText(fixedWidthMeasure, '按权属性质统计图斑面积', 200)).toBe('按权属性质统计图斑面积');
    expect(truncateCanvasText(fixedWidthMeasure, '按权属性质多区划对比图斑面积超长标题示例', 100)).toBe(
      '按权属性质多区划对…'
    );
    expect(truncateCanvasText(fixedWidthMeasure, '   ', 100)).toBe('');
    expect(truncateCanvasText(fixedWidthMeasure, '标题', 5)).toBe('');
  });

  it('离屏 2× Canvas 合成带蓝色竖杠、左对齐主标题与右侧浅灰对象副标题的 PNG', async () => {
    const calls: { readonly op: string; readonly args: readonly unknown[] }[] = [];
    const fillStyles: string[] = [];
    const fakeCtx = {
      set fillStyle(value: string) {
        fillStyles.push(value);
      },
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      scale: (...args: unknown[]) => calls.push({ op: 'scale', args }),
      fillRect: (...args: unknown[]) => calls.push({ op: 'fillRect', args }),
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      quadraticCurveTo: () => undefined,
      closePath: () => undefined,
      fill: () => calls.push({ op: 'fill', args: [] }),
      measureText: (text: string) => ({ width: text.length * 12 }),
      fillText: (...args: unknown[]) => calls.push({ op: 'fillText', args }),
      drawImage: (...args: unknown[]) => calls.push({ op: 'drawImage', args })
    };

    class FakeImage extends EventTarget {
      width = 1600;
      height = 600;
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event('load')));
      }
    }
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      fakeCtx as unknown as CanvasRenderingContext2D
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => {
      callback(new Blob(['composed-png'], { type: 'image/png' }));
    });

    const blob = await composeChartPngBlob(TINY_PNG_DATA_URL, {
      title: '按权属性质多区划对比图斑面积',
      subtitle: '地类图斑 2025',
      pixelRatio: 2
    });

    expect(blob.type).toBe('image/png');
    expect(await blob.text()).toBe('composed-png');
    expect(calls.find(item => item.op === 'scale')?.args).toStrictEqual([2, 2]);
    // 蓝色竖杠 #597EF7、右侧副标题 #8A94A6、主标题 #1F2937 与分隔线 #EDF1F7 均参与绘制
    expect(fillStyles).toContain('#FFFFFF');
    expect(fillStyles).toContain('#597EF7');
    expect(fillStyles).toContain('#8A94A6');
    expect(fillStyles).toContain('#1F2937');
    expect(fillStyles).toContain('#EDF1F7');
    const textCalls = calls.filter(item => item.op === 'fillText').map(item => item.args[0]);
    expect(textCalls).toContain('地类图斑 2025');
    expect(textCalls).toContain('按权属性质多区划对比图斑面积');
    expect(calls.some(item => item.op === 'drawImage')).toBe(true);
  });

  it('Canvas 不可用或图片加载异常时平滑退化为原图表 PNG Blob', async () => {
    class BrokenImage extends EventTarget {
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event('error')));
      }
    }
    vi.stubGlobal('Image', BrokenImage);

    const fallback = await composeChartPngBlob(TINY_PNG_DATA_URL, {
      title: '按地类名称统计图斑面积',
      subtitle: '地类图斑 2025'
    });
    const raw = dataUrlToBlob(TINY_PNG_DATA_URL);
    expect(fallback.type).toBe('image/png');
    expect(fallback.size).toBe(raw.size);
  });

  it('方案 B 统计图表总览合图：按图例条目动态计算高度，并在离屏 2× Canvas 合成总标题、3 项指标条、环形图含圆心总值与图例及柱状图', async () => {
    const compactLayout = computeOverviewPngLayout(4, 2);
    expect(compactLayout.legendCols).toBe(1);
    expect(compactLayout.pixelWidth).toBe(2240);
    const expandedLayout = computeOverviewPngLayout(44, 2);
    expect(expandedLayout.legendCols).toBe(2);
    expect(expandedLayout.logicalHeight).toBeGreaterThan(compactLayout.logicalHeight);

    const drawnTexts: string[] = [];
    let drawImageCount = 0;
    const fakeCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      scale: () => undefined,
      fillRect: () => undefined,
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      quadraticCurveTo: () => undefined,
      closePath: () => undefined,
      fill: () => undefined,
      stroke: () => undefined,
      measureText: (text: string) => ({ width: text.length * 10 }),
      fillText: (text: string) => drawnTexts.push(text),
      drawImage: () => {
        drawImageCount += 1;
      }
    };

    class FakeImage extends EventTarget {
      width = 400;
      height = 300;
      set src(_value: string) {
        queueMicrotask(() => this.dispatchEvent(new Event('load')));
      }
    }
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      fakeCtx as unknown as CanvasRenderingContext2D
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => {
      callback(new Blob(['overview-png'], { type: 'image/png' }));
    });

    const blob = await composeOverviewPngBlob({
      title: '江苏省 · 地类图斑 2025 · 耕地二级类统计',
      kpis: [
        { title: '图斑总数', value: '6,320,093', unit: '个' },
        { title: '图斑总面积', value: '427.43', unit: '万公顷' },
        { title: '地类层级数量', value: '3', unit: '个' }
      ],
      donutTitle: '耕地二级类面积构成',
      donutDataUrl: TINY_PNG_DATA_URL,
      donutCenterValue: '427.43',
      donutCenterSub: '万公顷 · 总面积',
      legendItems: [
        { color: '#597EF7', name: '水田', ratioText: '72.5%' },
        { color: '#36A9CE', name: '旱地', ratioText: '27.5%' }
      ],
      barTitle: '耕地图斑数量',
      barUnit: '单位：个',
      barDataUrl: TINY_PNG_DATA_URL,
      pixelRatio: 2
    });

    expect(blob.type).toBe('image/png');
    expect(await blob.text()).toBe('overview-png');
    expect(drawImageCount).toBe(2);
    expect(drawnTexts).toContain('江苏省 · 地类图斑 2025 · 耕地二级类统计');
    expect(drawnTexts).toContain('图斑总数');
    expect(drawnTexts).toContain('地类层级数量');
    expect(drawnTexts).toContain('耕地二级类面积构成');
    expect(drawnTexts).toContain('水田');
    expect(drawnTexts).toContain('耕地图斑数量');
  });
});
