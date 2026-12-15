import type { DemSource } from './tiles.ts';

/** 平滑的参数（ADR 0192，取值的依据见 docs/modules/industry-space.md"地形"） */
export interface SmoothOptions {
  /** 低于它的值先当噪声改成 0，再平滑 */
  readonly floor: number;
  /** 去地物鼓包的开运算的半径（像元）：比 2r + 1 个像元窄的凸起削平 */
  readonly openingRadius: number;
  /** 量地形起伏的窗口半径（像元） */
  readonly reliefRadius: number;
  /** 起伏（窗口里开运算后的高差，米）在这两个值之间从"去地物"过渡到"只去噪"：平地削鼓包，山区不削山顶 */
  readonly reliefFlat: number;
  readonly reliefHilly: number;
  /** 高斯平滑的 σ（像元） */
  readonly sigma: number;
}

export const SMOOTH_DEFAULTS: SmoothOptions = Object.freeze({
  floor: -20,
  openingRadius: 3,
  reliefRadius: 15,
  reliefFlat: 15,
  reliefHilly: 40,
  sigma: 1
});

// 一个格子（行优先，width × height）
interface Grid {
  readonly width: number;
  readonly height: number;
  readonly values: Float32Array;
}

// 3 × 3 的中值：去掉孤立的尖刺、坑；边上按最近的像元补
function median3(grid: Grid): Float32Array {
  const { width, height, values } = grid;
  const out = new Float32Array(values.length);
  const window = new Float32Array(9);
  for (let i = 0; i < height; i++) {
    for (let j = 0; j < width; j++) {
      let n = 0;
      for (let di = -1; di <= 1; di++) {
        const row = Math.min(Math.max(i + di, 0), height - 1) * width;
        for (let dj = -1; dj <= 1; dj++) {
          window[n++] = values[row + Math.min(Math.max(j + dj, 0), width - 1)];
        }
      }
      window.sort();
      out[i * width + j] = window[4];
    }
  }
  return out;
}

// 一维的滑动最小或最大（单调队列，和半径无关），读 length 个、步长 stride，从 offset 起；边上只看窗口里有的
function slide(
  source: Float32Array,
  target: Float32Array,
  offset: number,
  length: number,
  stride: number,
  radius: number,
  keep: (a: number, b: number) => boolean
): void {
  const queue = new Int32Array(length);
  let head = 0;
  let tail = 0;
  let next = 0;
  for (let k = 0; k < length; k++) {
    // 把窗口右端 k + radius 以内的放进队列
    for (; next <= Math.min(k + radius, length - 1); next++) {
      const value = source[offset + next * stride];
      while (tail > head && !keep(source[offset + queue[tail - 1] * stride], value)) {
        tail--;
      }
      queue[tail++] = next;
    }
    while (queue[head] < k - radius) {
      head++;
    }
    target[offset + k * stride] = source[offset + queue[head] * stride];
  }
}

// 方形窗口的最小或最大：先按行再按列
function morph(grid: Grid, values: Float32Array, radius: number, kind: 'min' | 'max'): Float32Array {
  const { width, height } = grid;
  const keep = kind === 'min' ? (a: number, b: number) => a < b : (a: number, b: number) => a > b;
  const rows = new Float32Array(values.length);
  for (let i = 0; i < height; i++) {
    slide(values, rows, i * width, width, 1, radius, keep);
  }
  const out = new Float32Array(values.length);
  for (let j = 0; j < width; j++) {
    slide(rows, out, j, height, width, radius, keep);
  }
  return out;
}

// 可分离的高斯平滑，3σ 截断；边上按最近的像元补
function gauss(grid: Grid, values: Float32Array, sigma: number): Float32Array {
  const { width, height } = grid;
  const radius = Math.ceil(3 * sigma);
  const kernel = Array.from({ length: 2 * radius + 1 }, (_, k) => Math.exp(-((k - radius) ** 2) / (2 * sigma * sigma)));
  const total = kernel.reduce((sum, weight) => sum + weight, 0);
  const weights = kernel.map(weight => weight / total);
  const rows = new Float32Array(values.length);
  for (let i = 0; i < height; i++) {
    for (let j = 0; j < width; j++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += weights[k + radius] * values[i * width + Math.min(Math.max(j + k, 0), width - 1)];
      }
      rows[i * width + j] = sum;
    }
  }
  const out = new Float32Array(values.length);
  for (let i = 0; i < height; i++) {
    for (let j = 0; j < width; j++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += weights[k + radius] * rows[Math.min(Math.max(i + k, 0), height - 1) * width + j];
      }
      out[i * width + j] = sum;
    }
  }
  return out;
}

/**
 * 平滑一块 DEM（ADR 0192）：低于 floor 的改成 0，3 × 3 中值去尖刺；平地上再用开运算削掉楼、树这类窄的鼓包（数字表面模型），
 * 按开运算后的起伏和只去噪的结果过渡；最后高斯平滑。返回同样大小的格子
 */
export function smoothGrid(width: number, height: number, raw: ArrayLike<number>, options: SmoothOptions): Float32Array {
  const values = new Float32Array(width * height);
  for (let k = 0; k < values.length; k++) {
    values[k] = raw[k] < options.floor ? 0 : raw[k];
  }
  const grid: Grid = { width, height, values };
  const median = median3(grid);
  const denoised = gauss(grid, median, options.sigma);
  const opened = morph(grid, morph(grid, median, options.openingRadius, 'min'), options.openingRadius, 'max');
  const flattened = gauss(grid, opened, options.sigma);
  const high = morph(grid, opened, options.reliefRadius, 'max');
  const low = morph(grid, opened, options.reliefRadius, 'min');
  const out = new Float32Array(values.length);
  const span = options.reliefHilly - options.reliefFlat;
  for (let k = 0; k < out.length; k++) {
    const hilly = Math.min(Math.max((high[k] - low[k] - options.reliefFlat) / span, 0), 1);
    out[k] = flattened[k] * (1 - hilly) + denoised[k] * hilly;
  }
  return out;
}

/** 每个像元的值要看周围多少行：中值 1，开运算 2r，量起伏 R，高斯 3σ */
export function smoothPadding(options: SmoothOptions): number {
  return 1 + 2 * options.openingRadius + options.reliefRadius + Math.ceil(3 * options.sigma);
}

/** 读出来就是平滑过的 DEM：每次多读上下 smoothPadding 行一起算，只交回要的行 */
export function smoothedDem(source: DemSource, options: SmoothOptions): DemSource {
  const { samples, lines } = source.header;
  const padding = smoothPadding(options);
  return {
    header: source.header,
    readLines(first, count) {
      const from = Math.max(first - padding, 0);
      const to = Math.min(first + count + padding, lines);
      const block = smoothGrid(samples, to - from, source.readLines(from, to - from), options);
      return block.subarray((first - from) * samples, (first - from + count) * samples);
    }
  };
}
