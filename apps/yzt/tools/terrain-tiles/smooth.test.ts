// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { EnviHeader } from './envi.ts';
import { SMOOTH_DEFAULTS, smoothedDem, smoothGrid, smoothPadding } from './smooth.ts';

const SIZE = 80;

// 平地上按 (行, 列) 给高度
function field(height: (i: number, j: number) => number, size = SIZE): Float32Array {
  return Float32Array.from({ length: size * size }, (_, k) => height(Math.floor(k / size), k % size));
}

const at = (values: Float32Array, i: number, j: number, size = SIZE) => values[i * size + j];

// 圆锥形的山：中心 (40, 40)，每个像元降 slope 米
const cone = (peak: number, slope: number) => (i: number, j: number) =>
  Math.max(10, peak - slope * Math.hypot(i - 40, j - 40));

describe('smoothGrid', () => {
  it('平地不变；低于 floor 的先改成 0 再平滑', () => {
    const flat = smoothGrid(SIZE, SIZE, field(() => 20), SMOOTH_DEFAULTS);
    expect(Math.max(...flat.map(value => Math.abs(value - 20)))).toBeLessThan(1e-3);

    const noise = smoothGrid(SIZE, SIZE, field(() => -50), SMOOTH_DEFAULTS);
    expect(Math.max(...noise.map(Math.abs))).toBeLessThan(1e-3);
  });

  it('孤立的尖刺、坑去掉', () => {
    const raw = field((i, j) => (i === 30 && j === 30 ? 80 : i === 50 && j === 50 ? -15 : 20));
    const smoothed = smoothGrid(SIZE, SIZE, raw, SMOOTH_DEFAULTS);
    expect(at(smoothed, 30, 30)).toBeCloseTo(20, 3);
    expect(at(smoothed, 50, 50)).toBeCloseTo(20, 3);
  });

  it('平地上比 7 个像元窄的鼓包（楼、树）削平，宽的台地留着', () => {
    // 5 × 5 个像元、高 25 米的楼；20 × 20 个像元、高 12 米的台地
    const raw = field((i, j) => {
      if (i >= 10 && i < 15 && j >= 10 && j < 15) {
        return 45;
      }
      return i >= 40 && i < 60 && j >= 40 && j < 60 ? 32 : 20;
    });
    const smoothed = smoothGrid(SIZE, SIZE, raw, SMOOTH_DEFAULTS);
    expect(at(smoothed, 12, 12)).toBeLessThan(21);
    expect(at(smoothed, 50, 50)).toBeCloseTo(32, 0);
  });

  it('山区按只去噪的结果：山顶不削，山上的小鼓包变矮但留着', () => {
    // 高 300 米的山，山腰上一块 3 × 3、高出 15 米的鼓包
    const hill = cone(300, 8);
    const raw = field((i, j) => hill(i, j) + (i >= 44 && i < 47 && j >= 40 && j < 43 ? 15 : 0));
    const smoothed = smoothGrid(SIZE, SIZE, raw, SMOOTH_DEFAULTS);
    // 都按平地削时山顶削掉二三十米；按起伏过渡以后山顶只差中值、平滑去掉的几米
    const flattened = smoothGrid(SIZE, SIZE, raw, { ...SMOOTH_DEFAULTS, reliefFlat: 1000, reliefHilly: 2000 });
    expect(at(smoothed, 40, 40)).toBeGreaterThan(280);
    expect(at(smoothed, 40, 40) - at(flattened, 40, 40)).toBeGreaterThan(15);
    expect(at(smoothed, 45, 41) - hill(45, 41)).toBeGreaterThan(3);
  });
});

describe('smoothedDem', () => {
  const header: EnviHeader = { samples: SIZE, lines: SIZE, west: 115, north: 36, pixelWidth: 1 / 3600, pixelHeight: 1 / 3600 };

  it('分块读出来和整块平滑一样：每块多读上下 smoothPadding 行', () => {
    const raw = field((i, j) => 20 + ((i * 7 + j * 13) % 11) + (i === 33 && j === 20 ? 60 : 0));
    const source = {
      header,
      readLines: (first: number, count: number) => raw.subarray(first * SIZE, (first + count) * SIZE)
    };
    const whole = smoothGrid(SIZE, SIZE, raw, SMOOTH_DEFAULTS);
    const dem = smoothedDem(source, SMOOTH_DEFAULTS);
    const padding = smoothPadding(SMOOTH_DEFAULTS);

    expect(padding).toBe(1 + 6 + 15 + 3);
    for (const [first, count] of [
      [0, 10],
      [30, 12],
      [70, 10]
    ] as const) {
      const part = dem.readLines(first, count);
      expect(part).toHaveLength(count * SIZE);
      // 每段要么多读了 padding 行，要么到了 DEM 的边（和整块一样按最近的像元补），所以处处一致
      const expected = whole.subarray(first * SIZE, (first + count) * SIZE);
      expect(Math.max(...Array.from(part, (value, k) => Math.abs(value - expected[k])))).toBeLessThan(1e-3);
    }
  });
});
