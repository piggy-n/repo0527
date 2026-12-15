import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { localPath } from '../local-files/paths.ts';
import { EnviRaster, parseEnviHeader } from './envi.ts';
import { freshLines, shareText, terrainOptions } from './options.ts';
import { encodePngRgb } from './png.ts';
import { SMOOTH_DEFAULTS, smoothedDem } from './smooth.ts';
import { buildLevels, type DemSource, demBounds, TILE_SIZE, terrariumRgb, tileOf, type TileRow } from './tiles.ts';

// 由 DEM 生成三维地形的静态瓦片：在 apps/yzt 下运行 pnpm terrain:tiles，用法见 docs/commands.md

const HELP = `由 ENVI 的 DEM 生成三维地形的 terrarium 瓦片（docs/modules/industry-space.md"地形"）

用法：pnpm --filter yzt terrain:tiles --input <DEM.gd> [选项]

  --input <路径>      ENVI 原始栅格（单波段 int16 小端、经纬度），同名的 .hdr 是头文件
  --output <目录>     输出目录，默认 local/terrain/jiangsu-alos（worktree 里是它自己的 local/）
  --url <地址>        瓦片在站点上的地址，写进 tiles.json，默认 /terrain/jiangsu-alos
  --min-zoom <级>     最粗一级，默认 5
  --max-zoom <级>     最细一级，默认 12
  --floor <米>        低于它的值当噪声改成 0，默认 -20
  --raw               不平滑，按原始 DEM 生成（对比用）
  --help、-h          显示这段说明

输出 <目录>/{z}/{x}/{y}.png 和 tiles.json；已有的同名文件直接覆盖，不删目录里别的文件。
最后打印各级的块数、大小和 DEM 的负值分布（用来定 --floor）
`;

const { values } = parseArgs({
  options: {
    input: { type: 'string' },
    output: { type: 'string' },
    url: { type: 'string', default: '/terrain/jiangsu-alos' },
    'min-zoom': { type: 'string', default: '5' },
    'max-zoom': { type: 'string', default: '12' },
    floor: { type: 'string', default: '-20' },
    raw: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false }
  }
});

if (values.help || !values.input) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

const input = resolve(values.input);
const output = values.output ? resolve(values.output) : localPath('terrain', 'jiangsu-alos');
const options = terrainOptions(input, values['min-zoom'], values['max-zoom'], values.floor);
if (typeof options === 'string') {
  console.error(`[terrain-tiles] ${options}`);
  process.exit(1);
}
const { zooms, floor } = options;
const header = parseEnviHeader(readFileSync(options.headerPath, 'latin1'));
const raster = new EnviRaster(input, header);
const bounds = demBounds(header);

// DEM 的值分布：每一行只数一次（相邻的瓦片行读的 DEM 行有重叠）
const THRESHOLDS = [0, -5, -10, -20, -50, -100];
const below = new Map(THRESHOLDS.map(threshold => [threshold, 0]));
let counted = 0;
let countedThrough = -1;
let min = Number.POSITIVE_INFINITY;
let max = Number.NEGATIVE_INFINITY;
const dem: DemSource = {
  header,
  readLines(first, count) {
    const lines = raster.readLines(first, count);
    const fresh = freshLines(first, count, countedThrough);
    for (let i = lines.length - fresh * header.samples; i < lines.length; i++) {
      const value = lines[i];
      min = Math.min(min, value);
      max = Math.max(max, value);
      for (const threshold of THRESHOLDS) {
        if (value < threshold) {
          below.set(threshold, (below.get(threshold) ?? 0) + 1);
        }
      }
    }
    counted += fresh * header.samples;
    countedThrough = Math.max(countedThrough, first + count - 1);
    return lines;
  }
};

const perLevel = new Map<number, { tiles: number; bytes: number }>();
const started = Date.now();
const writeRow = (row: TileRow) => {
  const stats = perLevel.get(row.z) ?? { tiles: 0, bytes: 0 };
  for (let column = 0; column < row.columns; column++) {
    const png = encodePngRgb(TILE_SIZE, TILE_SIZE, terrariumRgb(tileOf(row, column)));
    const directory = resolve(output, String(row.z), String(row.x0 + column));
    mkdirSync(directory, { recursive: true });
    writeFileSync(resolve(directory, `${row.y}.png`), png);
    stats.tiles++;
    stats.bytes += png.length;
  }
  perLevel.set(row.z, stats);
  if (row.z === zooms.max) {
    const seconds = ((Date.now() - started) / 1000).toFixed(0);
    console.log(`[terrain-tiles] 第 ${row.z} 级第 ${row.y} 行，${stats.tiles} 块，${seconds} 秒`);
  }
};

// 先统计原始的值，再平滑：中值、平地的开运算、高斯（ADR 0192）
const source = values.raw ? dem : smoothedDem(dem, { ...SMOOTH_DEFAULTS, floor });
const top = buildLevels(source, bounds, zooms, floor, writeRow);
for (let y = top.range.y0; y <= top.range.y1; y++) {
  top.row(y);
}
raster.close();

const round = (value: number) => Math.round(value * 1e6) / 1e6;
const tileJson = {
  tilejson: '3.0.0',
  name: 'jiangsu-alos',
  description: `ALOS AW3D30 数字表面模型，低于 ${floor} 米的改成 0，${values.raw ? '不平滑' : '平滑（中值、平地的开运算、高斯）'}，高度取整到 1/16 米；由 pnpm terrain:tiles 生成`,
  attribution: '© JAXA',
  tiles: [`${values.url}/{z}/{x}/{y}.png`],
  minzoom: zooms.min,
  maxzoom: zooms.max,
  bounds: [bounds.west, bounds.south, bounds.east, bounds.north].map(round),
  encoding: 'terrarium',
  tileSize: TILE_SIZE
};
writeFileSync(resolve(output, 'tiles.json'), `${JSON.stringify(tileJson, null, 2)}\n`);

let total = 0;
for (const [z, stats] of [...perLevel].toSorted(([a], [b]) => a - b)) {
  total += stats.bytes;
  console.log(`[terrain-tiles] 第 ${z} 级：${stats.tiles} 块，${(stats.bytes / 1024 / 1024).toFixed(1)} MB`);
}
console.log(`[terrain-tiles] 共 ${(total / 1024 / 1024).toFixed(1)} MB，输出到 ${output}`);
console.log(`[terrain-tiles] DEM 读到 ${counted} 个值，${min}～${max} 米`);
for (const [threshold, count] of below) {
  console.log(`[terrain-tiles]   小于 ${threshold} 米：${count}（${shareText(count, counted)}）`);
}
