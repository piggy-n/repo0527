import { crc32, deflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/**
 * 8 位 RGB 的 PNG：每行在不过滤、Sub、Up 里挑差值绝对值之和最小的（PNG 规范推荐的做法），zlib 最高压缩
 */
export function encodePngRgb(width: number, height: number, rgb: Uint8Array): Buffer {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  const candidates = [0, 1, 2].map(() => new Uint8Array(stride));
  for (let y = 0; y < height; y++) {
    const line = rgb.subarray(y * stride, (y + 1) * stride);
    const previous = y > 0 ? rgb.subarray((y - 1) * stride, y * stride) : null;
    let best = 0;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let filter = 0; filter < 3; filter++) {
      const out = candidates[filter];
      let cost = 0;
      for (let i = 0; i < stride; i++) {
        let predictor = 0;
        if (filter === 1 && i >= 3) {
          predictor = line[i - 3];
        } else if (filter === 2 && previous) {
          predictor = previous[i];
        }
        const value = (line[i] - predictor) & 0xff;
        out[i] = value;
        cost += value < 128 ? value : 256 - value;
      }
      if (cost < bestCost) {
        best = filter;
        bestCost = cost;
      }
    }
    raw[y * (stride + 1)] = best;
    raw.set(candidates[best], y * (stride + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 位深 8、颜色类型 2（RGB）、压缩 0、过滤 0、不隔行
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
