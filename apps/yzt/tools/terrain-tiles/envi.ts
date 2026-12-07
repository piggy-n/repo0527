import { closeSync, openSync, readSync } from 'node:fs';

/** ENVI 头文件里用得到的几项：单波段 int16 小端的经纬度栅格，左上角和像元大小（度） */
export interface EnviHeader {
  readonly samples: number;
  readonly lines: number;
  readonly west: number;
  readonly north: number;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
}

// 头文件里的像元大小只写到 2.7778e-4，按它算 25,200 列会多出约 5 米；离整角秒很近时取整角秒
function snapArcseconds(degrees: number): number {
  const arcseconds = degrees * 3600;
  const whole = Math.round(arcseconds * 1000) / 1000;
  return Math.abs(arcseconds - whole) < 1e-3 ? whole / 3600 : degrees;
}

function field(text: string, name: string): string {
  const match = new RegExp(`^${name}\\s*=\\s*(.+)$`, 'm').exec(text);
  if (!match) {
    throw new Error(`ENVI 头文件缺少 ${name}`);
  }
  return match[1].trim();
}

/** 读 ENVI 头文件：只认单波段、int16、小端、bsq、无头偏移、经纬度坐标，别的格式抛错 */
export function parseEnviHeader(text: string): EnviHeader {
  const expect = (name: string, value: string) => {
    if (field(text, name) !== value) {
      throw new Error(`ENVI 头文件的 ${name} 是 ${field(text, name)}，只支持 ${value}`);
    }
  };
  expect('bands', '1');
  expect('data type', '2');
  expect('byte order', '0');
  expect('interleave', 'bsq');
  expect('header offset', '0');
  const mapInfo = /^map info\s*=\s*\{([^}]*)\}/m.exec(text);
  if (!mapInfo) {
    throw new Error('ENVI 头文件缺少 map info');
  }
  const parts = mapInfo[1].split(',').map(part => part.trim());
  if (parts[0] !== 'Geographic Lat/Lon') {
    throw new Error(`ENVI 头文件的坐标是 ${parts[0]}，只支持 Geographic Lat/Lon`);
  }
  const [referenceX, referenceY, west, north, pixelWidth, pixelHeight] = parts.slice(1, 7).map(Number);
  // 参考像元是 (1, 1) 时，给的坐标就是第一个像元的左上角
  if (referenceX !== 1 || referenceY !== 1) {
    throw new Error(`ENVI 头文件的参考像元是 (${referenceX}, ${referenceY})，只支持 (1, 1)`);
  }
  return {
    samples: Number(field(text, 'samples')),
    lines: Number(field(text, 'lines')),
    west,
    north,
    pixelWidth: snapArcseconds(pixelWidth),
    pixelHeight: snapArcseconds(pixelHeight)
  };
}

/** 按行读 ENVI 的原始 int16：一次读连续的若干行，不把整个文件读进内存 */
export class EnviRaster {
  readonly header: EnviHeader;
  readonly #fd: number;

  constructor(path: string, header: EnviHeader) {
    this.header = header;
    this.#fd = openSync(path, 'r');
  }

  /** 第 first 行起的 count 行，行优先 */
  readLines(first: number, count: number): Int16Array {
    const { samples } = this.header;
    const bytes = Buffer.alloc(samples * count * 2);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(this.#fd, bytes, offset, bytes.length - offset, first * samples * 2 + offset);
      if (read === 0) {
        throw new Error(`栅格文件在第 ${first} 行起的 ${count} 行处提前结束`);
      }
      offset += read;
    }
    // 机器是小端（x86、ARM 都是），直接当 int16 看
    return new Int16Array(bytes.buffer, bytes.byteOffset, samples * count);
  }

  close(): void {
    closeSync(this.#fd);
  }
}
