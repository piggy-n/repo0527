// terrain:tiles 的参数检查和 DEM 值分布的计数，cli.ts 用

/** 检查过的参数 */
export interface TerrainOptions {
  readonly headerPath: string;
  readonly zooms: { readonly min: number; readonly max: number };
  readonly floor: number;
}

// 瓦片级别的上限：DEM 是 1 角秒，再细没有意义
const MAX_ZOOM = 16;

const validZoom = (zoom: number) => Number.isInteger(zoom) && zoom >= 0 && zoom <= MAX_ZOOM;

/** 检查命令行参数：级别是 0～16 的整数且最粗不比最细大，floor 是数，输入要有扩展名（头文件是同名的 .hdr）；不合法时返回原因 */
export function terrainOptions(input: string, minZoom: string, maxZoom: string, floor: string): TerrainOptions | string {
  const headerPath = input.replace(/\.[^.\\/]+$/, '.hdr');
  if (headerPath === input) {
    return `--input 要带扩展名（头文件是同名的 .hdr）：${input}`;
  }
  const zooms = { min: Number(minZoom), max: Number(maxZoom) };
  if (!validZoom(zooms.min) || !validZoom(zooms.max) || zooms.min > zooms.max) {
    return `--min-zoom、--max-zoom 要是 0～${MAX_ZOOM} 的整数，最粗不比最细大：${minZoom}、${maxZoom}`;
  }
  const floorValue = Number(floor);
  if (floor.trim() === '' || !Number.isFinite(floorValue)) {
    return `--floor 要是数：${floor}`;
  }
  return { headerPath, zooms, floor: floorValue };
}

/** 这次读的 first 起 count 行里还没数过的行数：之前数到 countedThrough 行（含），只数这次读到的 */
export function freshLines(first: number, count: number, countedThrough: number): number {
  return Math.min(Math.max(first + count - 1 - countedThrough, 0), count);
}

/** 占比的文字，没有数过时为 - */
export function shareText(count: number, counted: number): string {
  return counted > 0 ? `${((count / counted) * 100).toFixed(3)}%` : '-';
}
