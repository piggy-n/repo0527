import type { EnviHeader } from './envi.ts';

/** 瓦片每边的像素 */
export const TILE_SIZE = 256;

/** 经纬度范围（度） */
export interface Bounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

/** 一级里覆盖范围的瓦片号（含两端） */
export interface TileRange {
  readonly z: number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

/**
 * 一级的一行瓦片：x0 起的 columns 块拼成宽 columns × 256、高 256 的高度（米），行优先、第 0 行在北，NaN 是没有数据。
 * 第 i 个像素在瓦片的 i/256 处（左上角对齐），和 MapLibre 读 raster-dem 的方式一致
 */
export interface TileRow {
  readonly z: number;
  readonly y: number;
  readonly x0: number;
  readonly columns: number;
  readonly heights: Float32Array;
}

/** 读 DEM 的连续若干行 */
export interface DemSource {
  readonly header: EnviHeader;
  readLines(first: number, count: number): ArrayLike<number>;
}

// 墨卡托的 y（0～1，北为 0）换成纬度，反过来同理
function latitudeOf(mercatorY: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * mercatorY))) * 180) / Math.PI;
}

function mercatorYOf(latitude: number): number {
  const sin = Math.sin((latitude * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

/** 这一级里和范围相交的瓦片 */
export function tileRange(bounds: Bounds, z: number): TileRange {
  const scale = 2 ** z;
  const last = scale - 1;
  const column = (lng: number) => Math.min(Math.floor(((lng + 180) / 360) * scale), last);
  const row = (lat: number) => Math.min(Math.floor(mercatorYOf(lat) * scale), last);
  // 东、南边正好落在瓦片边上时不算下一块
  const edge = 1e-9;
  return { z, x0: column(bounds.west), x1: column(bounds.east - edge), y0: row(bounds.north), y1: row(bounds.south + edge) };
}

/** DEM 覆盖的经纬度范围 */
export function demBounds(header: EnviHeader): Bounds {
  return {
    west: header.west,
    north: header.north,
    east: header.west + header.samples * header.pixelWidth,
    south: header.north - header.lines * header.pixelHeight
  };
}

/**
 * 最细一级的一行：按每个像素的经纬度在 DEM 上双线性取值。低于 floor 的值当噪声改成 0（水面、海岸的负值）；
 * DEM 范围以外是 NaN
 */
export function sampleRow(dem: DemSource, range: TileRange, y: number, floor: number): TileRow {
  const { samples, lines, west, north, pixelWidth, pixelHeight } = dem.header;
  const { z, x0 } = range;
  const columns = range.x1 - range.x0 + 1;
  const width = columns * TILE_SIZE;
  const worldPixels = 2 ** z * TILE_SIZE;
  // 像元中心在 (c + 0.5) 个像元处，所以连续坐标要减 0.5
  const columnOf = new Float64Array(width);
  for (let j = 0; j < width; j++) {
    const lng = ((x0 * TILE_SIZE + j) / worldPixels) * 360 - 180;
    columnOf[j] = (lng - west) / pixelWidth - 0.5;
  }
  const lineOf = new Float64Array(TILE_SIZE);
  for (let i = 0; i < TILE_SIZE; i++) {
    const lat = latitudeOf((y * TILE_SIZE + i) / worldPixels);
    lineOf[i] = (north - lat) / pixelHeight - 0.5;
  }
  const heights = new Float32Array(width * TILE_SIZE).fill(Number.NaN);
  const first = Math.max(Math.floor(Math.min(...lineOf)), 0);
  const last = Math.min(Math.ceil(Math.max(...lineOf)) + 1, lines - 1);
  if (first > last) {
    return { z, y, x0, columns, heights };
  }
  const band = dem.readLines(first, last - first + 1);
  const at = (line: number, column: number) => {
    const value = band[(line - first) * samples + column];
    return value < floor ? 0 : value;
  };
  for (let i = 0; i < TILE_SIZE; i++) {
    const line = lineOf[i];
    if (line < -0.5 || line > lines - 0.5) {
      continue;
    }
    const clampedLine = Math.min(Math.max(line, 0), lines - 1);
    // 最后一行、只有一行时上下两行是同一行，读到的行可能只有这一行
    const l0 = Math.floor(clampedLine);
    const l1 = Math.min(l0 + 1, lines - 1);
    const fl = clampedLine - l0;
    for (let j = 0; j < width; j++) {
      const column = columnOf[j];
      if (column < -0.5 || column > samples - 0.5) {
        continue;
      }
      const clampedColumn = Math.min(Math.max(column, 0), samples - 1);
      const c0 = Math.floor(clampedColumn);
      const c1 = Math.min(c0 + 1, samples - 1);
      const fc = clampedColumn - c0;
      const top = at(l0, c0) * (1 - fc) + at(l0, c1) * fc;
      const bottom = at(l1, c0) * (1 - fc) + at(l1, c1) * fc;
      heights[i * width + j] = top * (1 - fl) + bottom * fl;
    }
  }
  return { z, y, x0, columns, heights };
}

// 上一级的第 k 个像素对着这一级的 2k，按 1:2:1 取 2k-1、2k、2k+1（帐篷滤波）
const WEIGHTS = [0.25, 0.5, 0.25];

/**
 * 粗一级的一行：由细一级的 2y、2y+1 两行和 2y-1 行的最后一行像素合成，每个像素取细一级对应的 3 × 3 按 1:2:1 加权的平均，
 * 跳过没有数据的；没有的行传 null
 */
export function downsampleRow(
  range: TileRange,
  y: number,
  child: { readonly above: TileRow | null; readonly top: TileRow | null; readonly bottom: TileRow | null }
): TileRow {
  const { z, x0 } = range;
  const columns = range.x1 - range.x0 + 1;
  const width = columns * TILE_SIZE;
  const heights = new Float32Array(width * TILE_SIZE);
  // 细一级的第 line 行（0～511 是 top、bottom 两行瓦片，-1 是 above 的最后一行）的第 gx 个全局像素
  const value = (line: number, gx: number): number => {
    let row: TileRow | null;
    let local: number;
    if (line < 0) {
      row = child.above;
      local = TILE_SIZE - 1;
    } else if (line < TILE_SIZE) {
      row = child.top;
      local = line;
    } else {
      row = child.bottom;
      local = line - TILE_SIZE;
    }
    if (!row) {
      return Number.NaN;
    }
    const column = gx - row.x0 * TILE_SIZE;
    const rowWidth = row.columns * TILE_SIZE;
    return column < 0 || column >= rowWidth ? Number.NaN : row.heights[local * rowWidth + column];
  };
  for (let i = 0; i < TILE_SIZE; i++) {
    for (let j = 0; j < width; j++) {
      const gx = 2 * (x0 * TILE_SIZE + j);
      let sum = 0;
      let weight = 0;
      for (let di = 0; di < 3; di++) {
        for (let dj = 0; dj < 3; dj++) {
          const v = value(2 * i + di - 1, gx + dj - 1);
          if (!Number.isNaN(v)) {
            const w = WEIGHTS[di] * WEIGHTS[dj];
            sum += v * w;
            weight += w;
          }
        }
      }
      heights[i * width + j] = weight > 0 ? sum / weight : Number.NaN;
    }
  }
  return { z, y, x0, columns, heights };
}

/** 一行里第 column 块瓦片的高度，256 × 256 */
export function tileOf(row: TileRow, column: number): Float32Array {
  const width = row.columns * TILE_SIZE;
  const out = new Float32Array(TILE_SIZE * TILE_SIZE);
  for (let i = 0; i < TILE_SIZE; i++) {
    const start = i * width + column * TILE_SIZE;
    out.set(row.heights.subarray(start, start + TILE_SIZE), i * TILE_SIZE);
  }
  return out;
}

/**
 * 高度编码成 terrarium 的 RGB：(R × 256 + G + B / 256) − 32768 米。平滑后的高度取整到 1/16 米，去掉整米的台阶，
 * B 只有 16 种值、还压缩得好（ADR 0192）；没有数据的当 0 米
 */
export function terrariumRgb(heights: Float32Array): Uint8Array {
  const rgb = new Uint8Array(heights.length * 3);
  for (let i = 0; i < heights.length; i++) {
    const height = Number.isNaN(heights[i]) ? 0 : Math.round(heights[i] * 16) / 16;
    const value = Math.min(Math.max(height + 32768, 0), 65535 + 15 / 16);
    const whole = Math.floor(value);
    rgb[i * 3] = whole >> 8;
    rgb[i * 3 + 1] = whole & 0xff;
    rgb[i * 3 + 2] = (value - whole) * 256;
  }
  return rgb;
}

/**
 * 按行产出一级的瓦片：从最细一级读 DEM，粗的级别由细一级合成；每一行只算一次，只留合成上一级要用的最近三行。
 * 拉最粗一级的每一行就会把所有级别都算一遍，每算出一行交给 onRow
 */
export class LevelRows {
  readonly range: TileRange;
  readonly #produce: (y: number) => TileRow;
  readonly #rows = new Map<number, TileRow>();
  #next: number;

  constructor(range: TileRange, produce: (y: number, level: LevelRows) => TileRow, onRow: (row: TileRow) => void) {
    this.range = range;
    this.#next = range.y0;
    this.#produce = y => {
      const row = produce(y, this);
      onRow(row);
      return row;
    };
  }

  /** 第 y 行；不在范围里的是 null。只能按顺序往后取，往回最多取到最近算出的前两行 */
  row(y: number): TileRow | null {
    if (y < this.range.y0 || y > this.range.y1) {
      return null;
    }
    while (this.#next <= y) {
      this.#rows.set(this.#next, this.#produce(this.#next));
      this.#rows.delete(this.#next - 3);
      this.#next++;
    }
    const row = this.#rows.get(y);
    if (!row) {
      throw new Error(`第 ${this.range.z} 级第 ${y} 行已经丢掉了`);
    }
    return row;
  }
}

/** 由细到粗搭好各级：返回最粗一级，逐行取它就生成全部 */
export function buildLevels(
  dem: DemSource,
  bounds: Bounds,
  zooms: { readonly min: number; readonly max: number },
  floor: number,
  onRow: (row: TileRow) => void
): LevelRows {
  let level = new LevelRows(tileRange(bounds, zooms.max), (y, self) => sampleRow(dem, self.range, y, floor), onRow);
  for (let z = zooms.max - 1; z >= zooms.min; z--) {
    const child = level;
    level = new LevelRows(
      tileRange(bounds, z),
      (y, self) => {
        // 先取 2y-1 再往后，保证它还在缓存里
        const above = child.row(2 * y - 1);
        const top = child.row(2 * y);
        const bottom = child.row(2 * y + 1);
        return downsampleRow(self.range, y, { above, top, bottom });
      },
      onRow
    );
  }
  return level;
}
