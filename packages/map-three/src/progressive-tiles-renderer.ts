import { type LRUCache, TilesRenderer } from '3d-tiles-renderer';
import { Group, type PerspectiveCamera, Sphere, Vector3 } from 'three';
import {
  computeDynamicSseError,
  type ProgressiveTile,
  type ProgressiveTraversalHost,
  runProgressiveTraversal
} from './progressive-traversal';

// 渐进式 TilesRenderer 子类（ADR 0200）：
// - 将主清晰瓦片（group）与粗模兜底瓦片（fallbackGroup）分到两个容器，供渲染器用双区间 DepthRange 绘制
// - 计算乘性远景动态屏幕误差与屏幕中心 NDC 距离，驱动跨模型注视点优先调度
// - 将“遍历选块”与“LRU 准入提交”拆成两步，让多模型跨实例在同一帧按中心距离公平竞争缓存名额

interface ViewErrorTarget {
  inView: boolean;
  error: number;
  distanceFromCamera: number;
}

interface TilesPluginHooks {
  setTileActive?(tile: ProgressiveTile, active: boolean): unknown;
  setTileVisible?(tile: ProgressiveTile, visible: boolean): unknown;
  setEmptyTileVisible?(tile: ProgressiveTile, visible: boolean): unknown;
}

interface TilesBaseInternals {
  readonly root: ProgressiveTile | null;
  readonly lruCache: LRUCache;
  readonly usedSet: Set<ProgressiveTile>;
  readonly queuedTiles: ProgressiveTile[];
  readonly queuedTileSet: Set<ProgressiveTile>;
  readonly downloadQueue: { readonly running: boolean };
  readonly parseQueue: { readonly running: boolean };
  readonly processNodeQueue: { readonly running: boolean };
  readonly cachedSinceLoadComplete: Set<unknown>;
  readonly stats: {
    inFrustum: number;
    used: number;
    active: number;
    visible: number;
    refused: number;
    tilesProcessed: number;
    inCacheSinceLoad: number;
  };
  frameCount: number;
  isLoading: boolean;
  prepareForTraversal(): void;
  ensureChildrenArePreprocessed(tile: ProgressiveTile): void;
  calculateTileViewErrorWithPlugin(tile: ProgressiveTile, target: ViewErrorTarget): void;
  markTileUsed(tile: ProgressiveTile): void;
  queueTileForDownload(tile: ProgressiveTile): void;
  removeUnusedPendingTiles(): void;
  requestTileContents(tile: ProgressiveTile): void;
  invokeOnePlugin(fn: (plugin: TilesPluginHooks) => unknown): unknown;
  dispatchEvent(event: { type: string }): void;
}

interface TilesRendererProto {
  calculateTileViewError(tile: ProgressiveTile, target: ViewErrorTarget): void;
  disposeTile(tile: ProgressiveTile): void;
}

// 3d-tiles-renderer 类型声明未暴露受保护的原型方法，这里按窄接口调用父类实现，不引入 any
const baseProto = TilesRenderer.prototype as unknown as TilesRendererProto;

// 缓存使用率超过此线时进入高压态，遍历层不再硬锁被更粗父级替代的旧子块
const HIGH_PRESSURE_RATIO = 0.9;
// 冷启动时顺带拉取最浅 1 层粗模作为无缝底托
const COARSE_BASE_DEPTH = 1;

/** 支持渐进单块即显、双层分组、远景动态 SSE 和跨模型两段式提交的 TilesRenderer */
export class ProgressiveTilesRenderer extends TilesRenderer {
  /** 尚未被精块完全覆盖的粗模兜底容器：与 group 共享同一个局部系父节点 */
  readonly fallbackGroup = new Group();
  readonly #getDynamicSseFactor: () => number;
  readonly #tmpSphere = new Sphere();
  readonly #tmpCenter = new Vector3();
  #cachePressureHigh = false;

  constructor(url: string, getDynamicSseFactor: () => number) {
    super(url);
    this.#getDynamicSseFactor = getDynamicSseFactor;
    this.fallbackGroup.name = 'TilesFallbackGroup';
  }

  /** 是否存在正在兜底通道显示的粗模 */
  get hasFallback(): boolean {
    return this.fallbackGroup.children.length > 0;
  }

  /** 是否存在主通道显示的精块 */
  get hasPrimary(): boolean {
    return this.group.children.length > 0;
  }

  calculateTileViewError(tile: ProgressiveTile, target: ViewErrorTarget): void {
    baseProto.calculateTileViewError.call(this, tile, target);
    target.error = computeDynamicSseError(target.error, target.distanceFromCamera, this.#getDynamicSseFactor());
    const camera = this.cameras[0] as PerspectiveCamera | undefined;
    if (camera && target.inView) {
      if (target.distanceFromCamera <= 0) {
        tile.traversal.ndcDist = 0;
      } else {
        tile.engineData.boundingVolume.getSphere(this.#tmpSphere);
        this.#tmpCenter.copy(this.#tmpSphere.center).applyMatrix4(this.group.matrixWorld).project(camera);
        const dist = Math.hypot(this.#tmpCenter.x, this.#tmpCenter.y);
        tile.traversal.ndcDist = Number.isFinite(dist) ? Math.min(2, dist) : 2;
      }
    } else {
      tile.traversal.ndcDist = 2;
    }
  }

  /** 已显示的瓦片在主通道和兜底通道之间切换时平滑迁移容器 */
  moveTileLayer(tile: ProgressiveTile, isFallback: boolean): void {
    const { scene } = tile.engineData;
    if (!scene) {
      return;
    }
    const targetGroup = isFallback ? this.fallbackGroup : this.group;
    const otherGroup = isFallback ? this.group : this.fallbackGroup;
    if (otherGroup.children.includes(scene)) {
      otherGroup.remove(scene);
    }
    if (!targetGroup.children.includes(scene)) {
      scene.parent = null;
      targetGroup.add(scene);
    }
  }

  setTileVisible(tile: ProgressiveTile, visible: boolean): void {
    const isFallback = Boolean(tile.traversal.isFallback);
    const { scene } = tile.engineData;
    if (scene) {
      if (visible) {
        const targetGroup = isFallback ? this.fallbackGroup : this.group;
        const otherGroup = isFallback ? this.group : this.fallbackGroup;
        if (otherGroup.children.includes(scene)) {
          otherGroup.remove(scene);
        }
        if (!targetGroup.children.includes(scene)) {
          // 父类 setTileActive 为了射线检测会把 scene.parent 设成 group 却不放进 children，先清空再 add 保证入组
          scene.parent = null;
          targetGroup.add(scene);
        }
      } else {
        this.group.remove(scene);
        this.fallbackGroup.remove(scene);
        if (this.activeTiles.has(tile as never)) {
          scene.parent = this.group;
        }
      }
    }
    if (visible) {
      this.visibleTiles.add(tile as never);
    } else {
      this.visibleTiles.delete(tile as never);
    }
    this.dispatchEvent({ type: 'tile-visibility-change', scene, tile, visible } as never);
  }

  disposeTile(tile: ProgressiveTile): void {
    const { scene } = tile.engineData;
    if (scene && scene.parent === this.fallbackGroup) {
      this.fallbackGroup.remove(scene);
    }
    baseProto.disposeTile.call(this, tile);
  }

  /** 第一段：执行非阻塞渐进遍历并取出本帧待下载队列，暂不向共享 LRU 提交 */
  traverseOnly(): ProgressiveTile[] {
    const self = this as unknown as TilesBaseInternals;
    if (!self.root) {
      this.update();
      return [];
    }
    self.dispatchEvent({ type: 'update-before' });
    self.stats.inFrustum = 0;
    self.stats.used = 0;
    self.stats.active = 0;
    self.stats.visible = 0;
    self.stats.refused = 0;
    self.stats.tilesProcessed = 0;
    self.frameCount++;

    for (const tile of self.usedSet) {
      self.lruCache.markUnused(tile);
    }
    self.usedSet.clear();

    self.prepareForTraversal();
    const cachedBytes = (self.lruCache as unknown as { readonly cachedBytes: number }).cachedBytes;
    this.#cachePressureHigh = cachedBytes >= self.lruCache.maxBytesSize * HIGH_PRESSURE_RATIO;
    runProgressiveTraversal(self.root, this.#traversalHost(self));
    self.removeUnusedPendingTiles();

    const deferred = self.queuedTiles.splice(0);
    self.queuedTileSet.clear();
    return deferred;
  }

  /** 第二段：全局按中心距离排好序后，逐块向共享 LRU 申请准入并入队下载 */
  commitTile(tile: ProgressiveTile): boolean {
    const self = this as unknown as TilesBaseInternals;
    if (self.lruCache.isFull()) {
      self.stats.refused++;
      return false;
    }
    self.requestTileContents(tile);
    return true;
  }

  /** 第三段：统一触发 LRU 异步淘汰并派发 update-after / tiles-load-end */
  finishUpdate(): void {
    const self = this as unknown as TilesBaseInternals;
    self.lruCache.scheduleUnload();
    const runningTasks = self.downloadQueue.running || self.parseQueue.running || self.processNodeQueue.running;
    if (!runningTasks && self.isLoading) {
      self.cachedSinceLoadComplete.clear();
      self.stats.inCacheSinceLoad = 0;
      self.dispatchEvent({ type: 'tiles-load-end' });
      self.isLoading = false;
    }
    self.dispatchEvent({ type: 'update-after' });
  }

  #traversalHost(self: TilesBaseInternals): ProgressiveTraversalHost {
    return {
      frameCount: self.frameCount,
      errorTarget: this.errorTarget,
      maxDepth: this.maxDepth,
      displayActiveTiles: this.displayActiveTiles,
      coarseBaseDepth: COARSE_BASE_DEPTH,
      cachePressureHigh: this.#cachePressureHigh,
      stats: self.stats,
      ensureChildrenArePreprocessed: tile => self.ensureChildrenArePreprocessed(tile),
      calculateTileViewErrorWithPlugin: (tile, target) => self.calculateTileViewErrorWithPlugin(tile, target),
      markTileUsed: tile => self.markTileUsed(tile),
      queueTileForDownload: tile => self.queueTileForDownload(tile),
      setTileActiveByPlugin: (tile, active) =>
        void self.invokeOnePlugin(plugin => plugin.setTileActive?.(tile, active)),
      setTileVisibleByPlugin: (tile, visible) =>
        void self.invokeOnePlugin(plugin => plugin.setTileVisible?.(tile, visible)),
      setEmptyTileVisibleByPlugin: (tile, visible) =>
        void self.invokeOnePlugin(plugin => plugin.setEmptyTileVisible?.(tile, visible)),
      moveTileLayer: (tile, isFallback) => this.moveTileLayer(tile, isFallback)
    };
  }
}
