import { abortReason } from '@mx/utils';
import type { LRUCache, TilesRenderer } from '3d-tiles-renderer';
import type { ProgressiveTile } from './progressive-traversal';
import type { TileUploader } from './tile-uploader';

/** 3d-tiles-renderer 运行时有、类型声明里没有的瓦片字段（与 ProgressiveTile 对齐） */
export interface TileInternals extends ProgressiveTile {
  boundingVolume?: Readonly<Record<string, unknown>>;
}

interface ParseTile {
  parseTile(buffer: unknown, tile: TileInternals, extension: string, url: string, signal: AbortSignal): Promise<void>;
}

/** 限制 CPU 侧 glTF 解析并发，与 GPU 分帧上传队列解耦：等待上传的瓦片不再占着 CPU 解析槽位 */
export class AsyncSemaphore {
  #free: number;
  readonly #waiters: (() => void)[] = [];

  constructor(max: number) {
    this.#free = max;
  }

  acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return Promise.reject(abortReason(signal));
    }
    if (this.#free > 0) {
      this.#free--;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const wake = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const index = this.#waiters.indexOf(wake);
        if (index >= 0) {
          this.#waiters.splice(index, 1);
        }
        reject(abortReason(signal));
      };
      this.#waiters.push(wake);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  release(): void {
    const next = this.#waiters.shift();
    if (next) {
      next();
    } else {
      this.#free++;
    }
  }
}

export interface TileLoadPluginOptions {
  readonly uploader: TileUploader;
  readonly cache: LRUCache;
  readonly parseSemaphore: AsyncSemaphore;
  /** 允许请求的瓦片目录前缀（ADR 0200 按需外部索引的目录越界校验）；不传时不限制 */
  readonly baseDirectory?: string;
  readonly onReady: (tile: TileInternals) => void;
}

const EMPTY_GLB_PATTERN = /(?:^|\/)empty\.glb(?:$|\?)/i;

// 包围球全 0 且没有子节点：导出工具留下的空占位（同 prepare-tileset.ts）
function isEmptyPlaceholder(tile: TileInternals): boolean {
  const sphere = tile.boundingVolume?.sphere;
  return (
    Array.isArray(sphere) &&
    sphere.length === 4 &&
    sphere.every(value => value === 0) &&
    tile.children.length === 0
  );
}

// 向上跳过外部索引包装节点与无内容空壳容器，找到最近一个真正承载几何且误差有限的祖先，用于约束单调几何误差（ADR 0148）
function nearestRealAncestor(parent: TileInternals | null): TileInternals | null {
  let current: TileInternals | null = parent;
  while (current && (!current.internal.hasRenderableContent || !Number.isFinite(current.geometricError))) {
    current = current.parent;
  }
  return current;
}

/**
 * 瓦片库的插件（同库的插件接口，由库调用）：
 * - 丢弃空占位和 CesiumLab 生成的 empty.glb 叶子，省去无效网络请求与解析
 * - 没有内容的容器节点屏幕误差当作无穷大并改为 ADD，确保一律往下遍历而不停在空壳上
 * - 按需加载外部索引时实时校验目录越界，并按 ADR 0148 规则将叶节点归零、约束单调几何误差
 * - CPU 解析经信号量限流，解析完脱离信号量再进 GPU 分帧上传队列，传完才算加载完
 */
export class TileLoadPlugin {
  readonly name = 'MX_TILE_LOAD';
  readonly #uploader: TileUploader;
  readonly #cache: LRUCache;
  readonly #parseSemaphore: AsyncSemaphore;
  readonly #baseDirectory: string | undefined;
  readonly #onReady: (tile: TileInternals) => void;
  #tiles: (TilesRenderer & ParseTile) | null = null;

  constructor({ uploader, cache, parseSemaphore, baseDirectory, onReady }: TileLoadPluginOptions) {
    this.#uploader = uploader;
    this.#cache = cache;
    this.#parseSemaphore = parseSemaphore;
    this.#baseDirectory = baseDirectory;
    this.#onReady = onReady;
  }

  init(tiles: TilesRenderer & ParseTile): void {
    this.#tiles = tiles;
  }

  preprocessNode(tile: TileInternals, _tilesetDir?: string, parentTile: TileInternals | null = null): void {
    if (
      tile.internal.hasContent &&
      (isEmptyPlaceholder(tile) || (tile.content?.uri !== undefined && EMPTY_GLB_PATTERN.test(tile.content.uri)))
    ) {
      delete tile.content;
      tile.internal.hasContent = false;
      tile.internal.hasRenderableContent = false;
      tile.internal.hasUnrenderableContent = false;
      tile.geometricError = 0;
    }

    if (!tile.internal.hasContent && tile.children.length > 0) {
      tile.geometricError = Number.POSITIVE_INFINITY;
      // 子节点没写 refine 时沿用父节点的，要在改之前传下去
      for (const child of tile.children) {
        child.refine ??= tile.refine;
      }
      tile.refine = 'ADD';
      return;
    }

    if (!tile.internal.hasUnrenderableContent) {
      if (tile.children.length === 0) {
        tile.geometricError = 0;
      } else {
        const ancestor = nearestRealAncestor(parentTile);
        if (ancestor && Number.isFinite(ancestor.geometricError)) {
          tile.geometricError = Math.min(tile.geometricError, ancestor.geometricError);
        }
      }
    }
  }

  fetchData(url: string, options: RequestInit): Promise<Response> {
    if (this.#baseDirectory !== undefined && !url.startsWith('blob:') && !url.startsWith(this.#baseDirectory)) {
      return Promise.reject(new Error(`瓦片引用超出数据目录：${url}`));
    }
    return fetch(url, options);
  }

  async parseTile(
    buffer: unknown,
    tile: TileInternals,
    extension: string,
    url: string,
    signal: AbortSignal
  ): Promise<void> {
    if (!this.#tiles) {
      throw new Error('瓦片库的插件还没有注册');
    }
    await this.#parseSemaphore.acquire(signal);
    try {
      await this.#tiles.parseTile(buffer, tile, extension, url, signal);
    } finally {
      this.#parseSemaphore.release();
    }
    const { scene } = tile.engineData;
    // 缓存满了的瓦片库马上会丢弃，不用传
    if (scene && !signal.aborted && !this.#cache.isFull()) {
      await this.#uploader.enqueue(scene, signal);
      if (!signal.aborted) {
        this.#onReady(tile);
      }
    }
  }
}
