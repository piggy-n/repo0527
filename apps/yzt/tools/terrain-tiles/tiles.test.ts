// @vitest-environment node
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { type EnviHeader, parseEnviHeader } from './envi.ts';
import { encodePngRgb } from './png.ts';
import {
  buildLevels,
  type DemSource,
  demBounds,
  downsampleRow,
  sampleRow,
  TILE_SIZE,
  terrariumRgb,
  tileOf,
  type TileRow,
  tileRange
} from './tiles.ts';

const HEADER_TEXT = `ENVI
samples = 25200
lines   = 21600
bands   = 1
header offset = 0
data type = 2
interleave = bsq
byte order = 0
map info = {Geographic Lat/Lon, 1.0000, 1.0000, 115.00000000, 36.00000000, 2.7778000000e-004, 2.7778000000e-004, WGS-84, units=Degrees}
`;

// 2° × 2° 的小 DEM，0.1° 一个像元，高度是 line × 10 + column（米），左上角的 4 个像元是 -30
const SMALL: EnviHeader = { samples: 20, lines: 20, west: 115, north: 36, pixelWidth: 0.1, pixelHeight: 0.1 };

function smallDem(): DemSource & { reads: number[][] } {
  const values = new Int16Array(SMALL.samples * SMALL.lines);
  for (let line = 0; line < SMALL.lines; line++) {
    for (let column = 0; column < SMALL.samples; column++) {
      values[line * SMALL.samples + column] = line < 2 && column < 2 ? -30 : line * 10 + column;
    }
  }
  const reads: number[][] = [];
  return {
    header: SMALL,
    reads,
    readLines(first, count) {
      reads.push([first, count]);
      return values.slice(first * SMALL.samples, (first + count) * SMALL.samples);
    }
  };
}

// 第 z 级全局像素 (gx, gy) 的经纬度：和生成瓦片时一样，像素在 i/256 处
function lngLatOf(z: number, gx: number, gy: number): [number, number] {
  const world = 2 ** z * TILE_SIZE;
  const lng = (gx / world) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / world))) * 180) / Math.PI;
  return [lng, lat];
}

describe('parseEnviHeader', () => {
  it('读出尺寸和左上角，接近整角秒的像元大小取整角秒', () => {
    const header = parseEnviHeader(HEADER_TEXT);

    expect(header).toMatchObject({ samples: 25200, lines: 21600, west: 115, north: 36 });
    expect(header.pixelWidth).toBe(1 / 3600);
    expect(demBounds(header).east).toBeCloseTo(122, 9);
    expect(demBounds(header).south).toBeCloseTo(30, 9);
  });

  it('不是 int16 的栅格抛错', () => {
    expect(() => parseEnviHeader(HEADER_TEXT.replace('data type = 2', 'data type = 4'))).toThrow('data type');
  });
});

describe('tileRange', () => {
  it('东边正好落在瓦片边上时不算下一块', () => {
    expect(tileRange({ west: 0, south: 0, east: 90, north: 60 }, 2)).toEqual({ z: 2, x0: 2, x1: 2, y0: 1, y1: 1 });
  });
});

// 处处 50 米的 DEM
const constantDem = (header: EnviHeader): DemSource => ({
  header,
  readLines: (_first, count) => new Int16Array(count * header.samples).fill(50)
});

describe('sampleRow', () => {
  it('按像素的经纬度在 DEM 上双线性取值，DEM 以外是 NaN', () => {
    const dem = smallDem();
    const range = tileRange(demBounds(SMALL), 8);
    const row = sampleRow(dem, range, range.y0, -20);
    const width = row.columns * TILE_SIZE;

    const outside: number[] = [];
    const errors: number[] = [];
    for (let i = 0; i < TILE_SIZE; i += 37) {
      for (let j = 0; j < width; j += 41) {
        const [lng, lat] = lngLatOf(8, range.x0 * TILE_SIZE + j, range.y0 * TILE_SIZE + i);
        const column = (lng - 115) / 0.1 - 0.5;
        const line = (36 - lat) / 0.1 - 0.5;
        const value = row.heights[i * width + j];
        if (column < -0.5 || column > 19.5 || line < -0.5 || line > 19.5) {
          outside.push(value);
        } else if (column >= 2 && line >= 2 && column <= 19 && line <= 19) {
          errors.push(Math.abs(value - (line * 10 + column)));
        }
      }
    }
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.every(value => Number.isNaN(value))).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
    expect(Math.max(...errors)).toBeLessThan(1e-3);
  });

  it('只读到最后一行、只有一行或一列的 DEM 时，DEM 以内照样有值', () => {
    // 一行一列，和两行里只落在最后一行南半边的一行瓦片（第 12 级，35.1° 附近）
    const cases: [EnviHeader, number, number][] = [
      [{ samples: 1, lines: 1, west: 115, north: 36, pixelWidth: 0.5, pixelHeight: 0.5 }, 8, Number.NaN],
      [{ samples: 4, lines: 2, west: 115, north: 36, pixelWidth: 0.5, pixelHeight: 0.5 }, 12, 35.1]
    ];
    for (const [header, z, latitude] of cases) {
      const range = tileRange(demBounds(header), z);
      const y = Number.isNaN(latitude) ? range.y0 : tileRange({ ...demBounds(header), north: latitude }, z).y0;
      const row = sampleRow(constantDem(header), range, y, -20);
      const width = row.columns * TILE_SIZE;
      const inside: number[] = [];
      for (let i = 0; i < TILE_SIZE; i += 7) {
        for (let j = 0; j < width; j += 7) {
          const [lng, lat] = lngLatOf(z, range.x0 * TILE_SIZE + j, y * TILE_SIZE + i);
          const column = (lng - header.west) / header.pixelWidth - 0.5;
          const line = (header.north - lat) / header.pixelHeight - 0.5;
          if (column >= -0.5 && column <= header.samples - 0.5 && line >= -0.5 && line <= header.lines - 0.5) {
            inside.push(row.heights[i * width + j]);
          }
        }
      }
      expect(inside.length).toBeGreaterThan(0);
      expect(inside.filter(value => value !== 50)).toStrictEqual([]);
    }
  });

  it('低于 floor 的值当 0', () => {
    const range = tileRange(demBounds(SMALL), 8);
    const row = sampleRow(smallDem(), range, range.y0, -20);
    const width = row.columns * TILE_SIZE;
    // 左上角像元 (0, 0) 的中心
    const gx = Math.round(((115.05 + 180) / 360) * 2 ** 8 * TILE_SIZE) - range.x0 * TILE_SIZE;
    const lat = 35.95;
    const mercator = 0.5 - Math.log((1 + Math.sin((lat * Math.PI) / 180)) / (1 - Math.sin((lat * Math.PI) / 180))) / (4 * Math.PI);
    const gy = Math.round(mercator * 2 ** 8 * TILE_SIZE) - range.y0 * TILE_SIZE;

    expect(row.heights[gy * width + gx]).toBeCloseTo(0, 0);
  });
});

function constantRow(z: number, y: number, x0: number, columns: number, value: number): TileRow {
  return { z, y, x0, columns, heights: new Float32Array(columns * TILE_SIZE * TILE_SIZE).fill(value) };
}

describe('downsampleRow', () => {
  it('取细一级 3 × 3 的加权平均，跳过没有数据的', () => {
    const range = { z: 3, x0: 1, x1: 1, y0: 1, y1: 1 };
    const top = constantRow(4, 2, 2, 2, 10);
    const bottom = constantRow(4, 3, 2, 2, 30);
    const row = downsampleRow(range, 1, { above: null, top, bottom });

    // 第一行只有 2k、2k+1 两行细像素（上面没有），按 2:1 加权
    expect(row.heights[0]).toBeCloseTo(10, 5);
    // 第 128 行对着细一级的第 256 行，上一行是 top 的最后一行
    expect(row.heights[128 * TILE_SIZE + 5]).toBeCloseTo((10 * 1 + 30 * 2 + 30 * 1) / 4, 5);
  });

  it('细一级全都没有数据时是 NaN', () => {
    const row = downsampleRow({ z: 3, x0: 1, x1: 1, y0: 1, y1: 1 }, 1, { above: null, top: null, bottom: null });

    expect(row.heights[0]).toBeNaN();
  });
});

describe('buildLevels', () => {
  it('每一级的每一行只算一次，粗一级覆盖细一级的全部行', () => {
    const rows: string[] = [];
    const top = buildLevels(smallDem(), demBounds(SMALL), { min: 6, max: 9 }, -20, row => rows.push(`${row.z}/${row.y}`));
    for (let y = top.range.y0; y <= top.range.y1; y++) {
      top.row(y);
    }

    expect(new Set(rows).size).toBe(rows.length);
    for (const z of [6, 7, 8, 9]) {
      const range = tileRange(demBounds(SMALL), z);
      expect(rows.filter(row => row.startsWith(`${z}/`))).toHaveLength(range.y1 - range.y0 + 1);
    }
  });

  it('tileOf 拼出的块和整行里的像素一致', () => {
    const range = tileRange(demBounds(SMALL), 9);
    const row = sampleRow(smallDem(), range, range.y0, -20);
    const tile = tileOf(row, row.columns - 1);

    expect(tile[3 * TILE_SIZE + 7]).toBe(row.heights[3 * row.columns * TILE_SIZE + (row.columns - 1) * TILE_SIZE + 7]);
  });
});

describe('terrariumRgb', () => {
  it('高度取整到 1/16 米编码，小数部分在 B 里；没有数据的当 0 米', () => {
    expect([...terrariumRgb(new Float32Array([0, -1, 356.4, Number.NaN, -0.53]))]).toEqual([
      128, 0, 0, 127, 255, 0, 129, 100, 96, 128, 0, 0, 127, 255, 128
    ]);
  });
});

describe('encodePngRgb', () => {
  it('写出的 PNG 按各行的过滤还原得到原来的像素', () => {
    const width = 4;
    const height = 3;
    const rgb = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 37) % 256);
    const png = encodePngRgb(width, height, rgb);

    expect([...png.subarray(1, 4)].map(code => String.fromCharCode(code)).join('')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(width);
    const dataLength = png.readUInt32BE(33);
    const raw = inflateSync(png.subarray(41, 41 + dataLength));
    const stride = width * 3;
    const restored = new Uint8Array(rgb.length);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)];
      for (let i = 0; i < stride; i++) {
        let predictor = 0;
        if (filter === 1 && i >= 3) {
          predictor = restored[y * stride + i - 3];
        } else if (filter === 2 && y > 0) {
          predictor = restored[(y - 1) * stride + i];
        }
        restored[y * stride + i] = (raw[y * (stride + 1) + 1 + i] + predictor) & 0xff;
      }
    }
    expect([...restored]).toEqual([...rgb]);
  });
});
