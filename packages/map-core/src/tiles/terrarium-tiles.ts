// 静态的 terrarium 地形瓦片（墨卡托分块的 PNG，由 apps/yzt 的 pnpm terrain:tiles 生成）：贴地取高度时自己读最细一级的瓦片，
// 和 MapLibre 读同一份文件；瓦片的级别、范围、地址模板写在 TileJSON 里
import { abortReason } from '@mx/utils';

/** TileJSON 里用得到的几项 */
export interface TerrainTileJson {
  readonly tiles: readonly string[];
  readonly maxzoom: number;
  readonly bounds: readonly [number, number, number, number];
  readonly tileSize: number;
}

/** 读一块瓦片，解成 size × size 个高度（米），行优先、第 0 行在北；signal 中止时以它的原因结束 */
export type LoadTerrainTile = (url: string, size: number, signal: AbortSignal) => Promise<Float32Array>;

/** 读 TileJSON；signal 中止时以它的原因结束 */
export type LoadTerrainTileJson = (url: string, signal: AbortSignal) => Promise<TerrainTileJson>;

// 解码后的瓦片最多留这么多块（256 × 256 的每块 256 KB）
const CACHE_TILES = 64;

/** terrarium 的 RGBA 解成高度：(R × 256 + G + B / 256) − 32768 米 */
export function decodeTerrarium(rgba: Uint8ClampedArray): Float32Array {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0; i < heights.length; i++) {
    heights[i] = rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768;
  }
  return heights;
}

function isTileJson(value: unknown): value is TerrainTileJson {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { tiles, maxzoom, bounds, tileSize } = value as Record<string, unknown>;
  return (
    Array.isArray(tiles) &&
    typeof tiles[0] === 'string' &&
    typeof maxzoom === 'number' &&
    Array.isArray(bounds) &&
    bounds.length === 4 &&
    bounds.every(item => typeof item === 'number') &&
    typeof tileSize === 'number'
  );
}

async function loadTileJson(url: string, signal: AbortSignal): Promise<TerrainTileJson> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`地形的 TileJSON 请求失败：HTTP ${response.status}，${url}`);
  }
  const json: unknown = await response.json();
  if (!isTileJson(json)) {
    throw new Error(`地形的 TileJSON 缺少 tiles、maxzoom、bounds 或 tileSize：${url}`);
  }
  return json;
}

async function loadTile(url: string, size: number, signal: AbortSignal): Promise<Float32Array> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`地形瓦片请求失败：HTTP ${response.status}，${url}`);
  }
  // 不预乘、不转色彩空间：编码在颜色里的高度要原样读回
  const bitmap = await createImageBitmap(await response.blob(), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none'
  });
  try {
    const context = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('读地形瓦片要用的 2D 画布创建不了');
    }
    context.drawImage(bitmap, 0, 0, size, size);
    return decodeTerrarium(context.getImageData(0, 0, size, size).data);
  } finally {
    bitmap.close();
  }
}

/** 读取器的选项：TileJSON 的绝对地址；读 TileJSON、读瓦片的函数（不给时用 fetch 和画布，测试时换掉） */
export interface TerrariumTileReaderOptions {
  readonly url: string;
  readonly loadTileJson?: LoadTerrainTileJson;
  readonly loadTile?: LoadTerrainTile;
}

// 墨卡托的 y（0～1，北为 0）
function mercatorYOf(latitude: number): number {
  const sin = Math.sin((latitude * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
}

/**
 * 静态地形瓦片的读取器：取一个经纬度的高度（贴地用），读 TileJSON 里最细一级的瓦片、双线性插值。
 * TileJSON 和瓦片都只读一次，同一块同时有几处要时只读一次；失败的不缓存，下次再要时重读
 */
export class TerrariumTileReader {
  readonly #url: string;
  readonly #loadTileJson: LoadTerrainTileJson;
  readonly #loadTile: LoadTerrainTile;
  #tileJson: Promise<TerrainTileJson> | null = null;
  readonly #tiles = new Map<string, Promise<Float32Array>>();

  constructor({ url, loadTileJson: jsonLoader = loadTileJson, loadTile: tileLoader = loadTile }: TerrariumTileReaderOptions) {
    this.#url = url;
    this.#loadTileJson = jsonLoader;
    this.#loadTile = tileLoader;
  }

  /**
   * 这个经纬度的高度（米），范围以外是 0。像素 i 在瓦片的 i/size 处（左上角对齐，同 MapLibre 读 raster-dem），
   * 瓦片最右一列、最下一行往外的那一格用边上的值
   */
  async heightAt(lng: number, lat: number, signal: AbortSignal): Promise<number> {
    const json = await raceAbort(this.#json(), signal);
    const [west, south, east, north] = json.bounds;
    if (lng < west || lng > east || lat < south || lat > north) {
      return 0;
    }
    const z = json.maxzoom;
    const size = json.tileSize;
    const worldPixels = 2 ** z * size;
    const gx = ((lng + 180) / 360) * worldPixels;
    const gy = mercatorYOf(lat) * worldPixels;
    const x = Math.min(Math.floor(gx / size), 2 ** z - 1);
    const y = Math.min(Math.floor(gy / size), 2 ** z - 1);
    const url = new URL(json.tiles[0].replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)), this.#url).href;
    const heights = await this.#tile(url, size, signal);
    const column = gx - x * size;
    const row = gy - y * size;
    const c0 = Math.min(Math.floor(column), size - 1);
    const r0 = Math.min(Math.floor(row), size - 1);
    const c1 = Math.min(c0 + 1, size - 1);
    const r1 = Math.min(r0 + 1, size - 1);
    const fc = column - c0;
    const fr = row - r0;
    const at = (r: number, c: number) => heights[r * size + c];
    const top = at(r0, c0) * (1 - fc) + at(r0, c1) * fc;
    const bottom = at(r1, c0) * (1 - fc) + at(r1, c1) * fc;
    return top * (1 - fr) + bottom * fr;
  }

  #json(): Promise<TerrainTileJson> {
    if (!this.#tileJson) {
      const loading = this.#loadTileJson(this.#url, new AbortController().signal);
      this.#tileJson = loading;
      void loading.catch(() => {
        if (this.#tileJson === loading) {
          this.#tileJson = null;
        }
      });
    }
    return this.#tileJson;
  }

  // 共用的读取不跟着某一个调用方中止，调用方自己的 signal 只结束它自己的等待
  #tile(url: string, size: number, signal: AbortSignal): Promise<Float32Array> {
    let tile = this.#tiles.get(url);
    if (tile) {
      // 用过的挪到最后：淘汰从最久没用的开始
      this.#tiles.delete(url);
      this.#tiles.set(url, tile);
    } else {
      const loading = this.#loadTile(url, size, new AbortController().signal);
      tile = loading;
      this.#tiles.set(url, loading);
      void loading.catch(() => {
        if (this.#tiles.get(url) === loading) {
          this.#tiles.delete(url);
        }
      });
      while (this.#tiles.size > CACHE_TILES) {
        const [oldest] = this.#tiles.keys();
        this.#tiles.delete(oldest);
      }
    }
    return raceAbort(tile, signal);
  }
}

// 等共用的读取，但自己的 signal 中止时先以中止的原因结束
async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const listening = new AbortController();
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(abortReason(signal)), { once: true, signal: listening.signal });
      })
    ]);
  } finally {
    listening.abort();
  }
}
