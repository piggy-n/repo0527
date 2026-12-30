import type { Object3D } from 'three';
import { TILE_FAILED, TILE_LOADED } from './tile-tracking';

// 渐进式单块即显遍历与注视点优先调度（ADR 0200）：
// 取消 3d-tiles-renderer 默认的同级兄弟串行屏障（kickActiveChildren），就绪精块立即进入主通道，
// 尚未被精块完全覆盖的粗模留在兜底通道由双区间 DepthRange 无缝托底；同时按屏幕中心与物理距离跨模型公平排序

/** 远景动态屏幕误差衰减的近景死区（米）：近于此距离保持 100% 原始清晰度 */
export const DYNAMIC_SSE_DEADZONE_METERS = 300;
/** 远景动态屏幕误差衰减密度系数（1/米）：与死区共同控制从近景到远景的平滑过渡 */
export const DYNAMIC_SSE_DENSITY = 4e-4;

/** 渐进遍历读写的瓦片内部状态（与 3d-tiles-renderer 运行时结构对齐） */
export interface ProgressiveTile {
  geometricError: number;
  refine?: string;
  parent: ProgressiveTile | null;
  children: ProgressiveTile[];
  content?: { uri?: string };
  readonly internal: {
    depth: number;
    depthFromRenderedParent: number;
    hasContent: boolean;
    hasRenderableContent: boolean;
    hasUnrenderableContent: boolean;
    loadingState: number;
    virtualChildCount: number;
  };
  readonly traversal: {
    lastFrameVisited: number;
    wasInFrustum: boolean;
    wasSetActive: boolean;
    wasSetVisible: boolean;
    usedLastFrame: boolean;
    used: boolean;
    inFrustum: boolean;
    isLeaf: boolean;
    visible: boolean;
    active: boolean;
    error: number;
    distanceFromCamera: number;
    allChildrenReady: boolean;
    allChildrenLoaded: boolean;
    kicked: boolean;
    allUsedChildrenProcessed: boolean;
    unconditionallyRefine: boolean;
    /** 渐进模式扩展：当前是否画在粗模兜底通道、上一帧是否在兜底通道、屏幕中心 NDC 距离、是否冷启动粗底托 */
    isFallback?: boolean;
    wasFallback?: boolean;
    ndcDist?: number;
    wantCoarseBase?: boolean;
  };
  readonly engineData: {
    readonly scene: Object3D | null;
    readonly boundingVolume: { getSphere(target: { center: { x: number; y: number; z: number }; radius: number }): void };
  };
}

/** 遍历依赖的宿主能力（由 ProgressiveTilesRenderer 满足，单元测试注入假对象） */
export interface ProgressiveTraversalHost {
  readonly frameCount: number;
  readonly errorTarget: number;
  readonly maxDepth: number;
  readonly displayActiveTiles: boolean;
  /** 冷启动无任何已加载祖先时，顺带拉取多少层轻量化粗模做底托（通常 1 层） */
  readonly coarseBaseDepth: number;
  /** 缓存接近上限（>=90%）：不再在 LRU 中硬锁将被更粗父节点替代的旧子块，防止 loadAncestors=false 死锁 */
  readonly cachePressureHigh: boolean;
  readonly stats: {
    used: number;
    inFrustum: number;
    active: number;
    visible: number;
  };
  ensureChildrenArePreprocessed(tile: ProgressiveTile): void;
  calculateTileViewErrorWithPlugin(
    tile: ProgressiveTile,
    target: { inView: boolean; error: number; distanceFromCamera: number }
  ): void;
  markTileUsed(tile: ProgressiveTile): void;
  queueTileForDownload(tile: ProgressiveTile): void;
  setTileActiveByPlugin(tile: ProgressiveTile, active: boolean): void;
  setTileVisibleByPlugin(tile: ProgressiveTile, visible: boolean): void;
  setEmptyTileVisibleByPlugin(tile: ProgressiveTile, visible: boolean): void;
  moveTileLayer(tile: ProgressiveTile, isFallback: boolean): void;
}

const viewErrorTarget = {
  inView: false,
  error: Number.POSITIVE_INFINITY,
  distanceFromCamera: Number.POSITIVE_INFINITY
};

const isDownloadFinished = (state: number): boolean => state === TILE_LOADED || state === TILE_FAILED;

const isProcessed = (tile: ProgressiveTile): boolean => Boolean(tile.traversal);

const isUsedThisFrame = (tile: ProgressiveTile, frameCount: number): boolean =>
  isProcessed(tile) && tile.traversal.lastFrameVisited === frameCount && tile.traversal.used;

function areChildrenProcessed(tile: ProgressiveTile): boolean {
  const lastChild = tile.children.at(-1);
  const childrenReady = lastChild === undefined || isProcessed(lastChild);
  const contentReady = !tile.internal.hasUnrenderableContent || isDownloadFinished(tile.internal.loadingState);
  return childrenReady && contentReady;
}

const canUnconditionallyRefine = (tile: ProgressiveTile): boolean => tile.traversal.unconditionallyRefine;

function resetFrameState(tile: ProgressiveTile, host: ProgressiveTraversalHost, computeViewError = true): void {
  if (!isProcessed(tile)) {
    return;
  }
  host.ensureChildrenArePreprocessed(tile);
  if (tile.traversal.lastFrameVisited === host.frameCount) {
    return;
  }
  tile.traversal.wasInFrustum = tile.traversal.inFrustum;
  tile.traversal.wasSetActive = tile.traversal.active;
  tile.traversal.wasSetVisible = tile.traversal.visible;
  tile.traversal.wasFallback = Boolean(tile.traversal.isFallback);
  tile.traversal.usedLastFrame = tile.traversal.used;
  tile.traversal.lastFrameVisited = host.frameCount;
  tile.traversal.used = false;
  tile.traversal.inFrustum = false;
  tile.traversal.isLeaf = false;
  tile.traversal.visible = false;
  tile.traversal.active = false;
  tile.traversal.isFallback = false;
  tile.traversal.wantCoarseBase = false;
  tile.traversal.error = Number.POSITIVE_INFINITY;
  tile.traversal.distanceFromCamera = Number.POSITIVE_INFINITY;
  tile.traversal.allChildrenReady = false;
  tile.traversal.allChildrenLoaded = false;
  tile.traversal.kicked = false;
  tile.traversal.allUsedChildrenProcessed = false;

  if (computeViewError) {
    host.calculateTileViewErrorWithPlugin(tile, viewErrorTarget);
    tile.traversal.inFrustum = viewErrorTarget.inView;
    tile.traversal.error = viewErrorTarget.error;
    tile.traversal.distanceFromCamera = viewErrorTarget.distanceFromCamera;
  }

  tile.traversal.unconditionallyRefine = tile.internal.hasUnrenderableContent;
  if (!tile.traversal.unconditionallyRefine) {
    let nearestConditionalParent = tile.parent;
    while (nearestConditionalParent && nearestConditionalParent.traversal.unconditionallyRefine) {
      nearestConditionalParent = nearestConditionalParent.parent;
    }
    if (nearestConditionalParent && nearestConditionalParent.geometricError <= tile.geometricError) {
      tile.traversal.unconditionallyRefine = true;
    }
  }
}

function recursivelyMarkUsed(tile: ProgressiveTile, host: ProgressiveTraversalHost, cacheOnly = false): void {
  resetFrameState(tile, host);
  if (cacheOnly) {
    host.markTileUsed(tile);
  } else {
    tile.traversal.used = true;
  }
  if (canUnconditionallyRefine(tile) && areChildrenProcessed(tile)) {
    for (const child of tile.children) {
      recursivelyMarkUsed(child, host, cacheOnly);
    }
  }
}

// 拉远到尚未加载的更粗父级时，暂时保留上一帧已显示的精块作为过渡，避免突然变空
function recursivelyMarkPreviouslyUsed(tile: ProgressiveTile, host: ProgressiveTraversalHost): void {
  resetFrameState(tile, host);
  if (!tile.traversal.usedLastFrame) {
    return;
  }
  tile.traversal.used = true;
  if (tile.traversal.wasSetActive) {
    tile.traversal.active = true;
    tile.traversal.isFallback = false;
  }
  if ((!tile.traversal.active || canUnconditionallyRefine(tile)) && areChildrenProcessed(tile)) {
    for (const child of tile.children) {
      recursivelyMarkPreviouslyUsed(child, host);
    }
  }
}

function canTraverse(tile: ProgressiveTile, host: ProgressiveTraversalHost): boolean {
  if (tile.traversal.error <= host.errorTarget && !canUnconditionallyRefine(tile)) {
    return false;
  }
  if (host.maxDepth > 0 && tile.internal.depth + 1 >= host.maxDepth) {
    return false;
  }
  return areChildrenProcessed(tile);
}

function markUsedTiles(tile: ProgressiveTile, host: ProgressiveTraversalHost): void {
  resetFrameState(tile, host);
  if (!tile.traversal.inFrustum) {
    return;
  }
  const { parent } = tile;
  if (
    parent &&
    parent.refine === 'ADD' &&
    !parent.internal.hasUnrenderableContent &&
    tile.geometricError > 0 &&
    tile.traversal.error * (parent.geometricError / tile.geometricError) <= host.errorTarget
  ) {
    return;
  }
  if (!canTraverse(tile, host)) {
    tile.traversal.used = true;
    return;
  }
  let anyChildrenInFrustum = false;
  for (const child of tile.children) {
    markUsedTiles(child, host);
    anyChildrenInFrustum = anyChildrenInFrustum || child.traversal.inFrustum;
  }
  if (tile.refine === 'REPLACE' && !anyChildrenInFrustum && tile.children.length !== 0) {
    tile.traversal.inFrustum = false;
    host.markTileUsed(tile);
    for (const child of tile.children) {
      recursivelyMarkUsed(child, host, true);
    }
    return;
  }
  tile.traversal.used = true;
}

function markUsedSetLeaves(tile: ProgressiveTile, host: ProgressiveTraversalHost): void {
  const { frameCount } = host;
  if (!isUsedThisFrame(tile, frameCount)) {
    return;
  }
  let anyChildrenUsed = false;
  for (const child of tile.children) {
    anyChildrenUsed = anyChildrenUsed || isUsedThisFrame(child, frameCount);
  }
  if (!anyChildrenUsed) {
    tile.traversal.isLeaf = true;
  } else {
    for (const child of tile.children) {
      markUsedSetLeaves(child, host);
    }
  }
  let allUsedChildrenProcessed = true;
  for (const child of tile.children) {
    if (isUsedThisFrame(child, frameCount) && !child.traversal.allUsedChildrenProcessed) {
      allUsedChildrenProcessed = false;
    }
  }
  tile.traversal.allUsedChildrenProcessed = allUsedChildrenProcessed && areChildrenProcessed(tile);
}

// 渐进可见性选择：从不 kick 已就绪的子节点；子树尚有未加载块时，最近的已加载祖先进入兜底通道托底，
// 没有任何已加载祖先的冷启动阶段顺带拉取最浅的轻量化粗模层（coarseBaseDepth），杜绝黑屏空洞
function markProgressiveVisible(
  tile: ProgressiveTile,
  host: ProgressiveTraversalHost,
  hasLoadedAncestorAbove: boolean
): { readonly sharpCovered: boolean; readonly anyCovered: boolean } {
  const { frameCount } = host;
  if (!isUsedThisFrame(tile, frameCount)) {
    return { sharpCovered: true, anyCovered: true };
  }

  const renderableLoaded =
    tile.internal.hasRenderableContent &&
    tile.internal.loadingState === TILE_LOADED &&
    !canUnconditionallyRefine(tile);
  const renderableFinished =
    !canUnconditionallyRefine(tile) &&
    (!tile.internal.hasContent || isDownloadFinished(tile.internal.loadingState));

  if (tile.traversal.isLeaf) {
    if (!canUnconditionallyRefine(tile)) {
      tile.traversal.active = true;
      tile.traversal.isFallback = false;
      if (areChildrenProcessed(tile) && tile.internal.hasContent && !isDownloadFinished(tile.internal.loadingState)) {
        for (const child of tile.children) {
          recursivelyMarkPreviouslyUsed(child, host);
        }
      }
    }
    return { sharpCovered: renderableFinished, anyCovered: renderableFinished };
  }

  const nextHasLoadedAncestor = hasLoadedAncestorAbove || renderableLoaded;
  let allChildrenSharp = tile.children.length > 0;
  let allChildrenCovered = tile.children.length > 0;

  for (const child of tile.children) {
    if (isUsedThisFrame(child, frameCount)) {
      const childRes = markProgressiveVisible(child, host, nextHasLoadedAncestor);
      if (!childRes.sharpCovered) {
        allChildrenSharp = false;
      }
      if (!childRes.anyCovered) {
        allChildrenCovered = false;
      }
    }
  }

  tile.traversal.allChildrenReady = allChildrenSharp;

  if (tile.refine === 'REPLACE' && !allChildrenCovered && !canUnconditionallyRefine(tile)) {
    if (renderableLoaded) {
      tile.traversal.active = true;
      tile.traversal.isFallback = true;
      return { sharpCovered: false, anyCovered: true };
    }
    if (
      !hasLoadedAncestorAbove &&
      tile.internal.hasRenderableContent &&
      tile.internal.depthFromRenderedParent <= host.coarseBaseDepth
    ) {
      tile.traversal.wantCoarseBase = true;
    }
  }

  return { sharpCovered: allChildrenSharp, anyCovered: allChildrenCovered };
}

function toggleProgressiveTiles(tile: ProgressiveTile, host: ProgressiveTraversalHost): void {
  resetFrameState(tile, host, false);
  const isUsed = isUsedThisFrame(tile, host.frameCount);

  if (isUsed) {
    if (tile.internal.hasUnrenderableContent) {
      host.markTileUsed(tile);
      host.queueTileForDownload(tile);
    }

    if (tile.refine === 'ADD') {
      tile.traversal.active = true;
      tile.traversal.isFallback = false;
    }

    if ((tile.traversal.active || tile.traversal.kicked || tile.traversal.wantCoarseBase) && tile.internal.hasContent) {
      // 缓存压力高时不再强锁将被替代的旧子块，让 LRU 腾出空位接纳更粗的父节点，避免 loadAncestors=false 死锁
      const isHoldoverChild =
        !tile.traversal.isLeaf && tile.traversal.active && !tile.traversal.isFallback && tile.traversal.wasSetActive;
      if (!(host.cachePressureHigh && isHoldoverChild)) {
        host.markTileUsed(tile);
      }
      if (tile.traversal.allUsedChildrenProcessed || tile.traversal.wantCoarseBase) {
        host.queueTileForDownload(tile);
      }
      if (tile.internal.loadingState !== TILE_LOADED) {
        tile.traversal.active = false;
      }
    }

    if (tile.internal.virtualChildCount > 0 && tile.internal.hasContent) {
      host.markTileUsed(tile);
    }

    tile.traversal.visible =
      tile.internal.hasRenderableContent &&
      tile.traversal.active &&
      tile.traversal.inFrustum &&
      tile.internal.loadingState === TILE_LOADED;

    host.stats.used++;
    if (tile.traversal.inFrustum) {
      host.stats.inFrustum++;
    }
  }

  if (isUsed || (isProcessed(tile) && tile.traversal.usedLastFrame)) {
    let setActive = false;
    let setVisible = false;
    const isFallback = isUsed && Boolean(tile.traversal.isFallback);

    if (isUsed) {
      setActive = tile.traversal.active;
      setVisible = host.displayActiveTiles ? tile.traversal.active || tile.traversal.visible : tile.traversal.visible;
    } else {
      resetFrameState(tile, host, false);
    }

    if (tile.internal.hasRenderableContent && tile.internal.loadingState === TILE_LOADED) {
      if (setActive) {
        host.stats.active++;
      }
      if (setVisible) {
        host.stats.visible++;
      }
      if (tile.traversal.wasSetActive !== setActive) {
        host.setTileActiveByPlugin(tile, setActive);
      }
      if (tile.traversal.wasSetVisible !== setVisible) {
        tile.traversal.isFallback = setVisible && isFallback;
        host.setTileVisibleByPlugin(tile, setVisible);
      } else if (setVisible && tile.traversal.wasFallback !== isFallback) {
        tile.traversal.isFallback = isFallback;
        host.moveTileLayer(tile, isFallback);
      }
    } else if (!tile.internal.hasRenderableContent) {
      setVisible = tile.traversal.active && tile.traversal.inFrustum;
      if (tile.traversal.wasSetVisible !== setVisible) {
        host.setEmptyTileVisibleByPlugin(tile, setVisible);
      }
    }

    tile.traversal.visible = setVisible;
    tile.traversal.active = setActive;
    tile.traversal.isFallback = setVisible && isFallback;

    for (const child of tile.children) {
      toggleProgressiveTiles(child, host);
    }
  }
}

/** 执行渐进式非阻塞瓦片遍历：已就绪精块立即显示，未覆盖祖先在兜底通道托底 */
export function runProgressiveTraversal(root: ProgressiveTile, host: ProgressiveTraversalHost): void {
  markUsedTiles(root, host);
  markUsedSetLeaves(root, host);
  markProgressiveVisible(root, host, false);
  toggleProgressiveTiles(root, host);
}

/** 乘性远景动态屏幕误差衰减：近景死区内不衰减，超出死区后按距离平滑压低屏幕误差 */
export function computeDynamicSseError(
  error: number,
  distance: number,
  factor: number,
  density = DYNAMIC_SSE_DENSITY,
  deadzone = DYNAMIC_SSE_DEADZONE_METERS
): number {
  if (factor <= 0 || density <= 0 || !Number.isFinite(distance) || !Number.isFinite(error)) {
    return error;
  }
  const farDistance = distance - deadzone;
  if (farDistance <= 0) {
    return error;
  }
  const scaled = farDistance * density;
  return error / (1 + factor * (1 - Math.exp(-scaled * scaled)));
}

/**
 * 跨模型注视点（foveated）+ 物理距离优先比较器：
 * 供 PriorityQueue / DownloadPriorityQueue 使用（队尾优先弹出，返回 +1 表示 a 优先于 b）
 */
export function foveatedPriorityCallback(a: ProgressiveTile, b: ProgressiveTile): number {
  if (!a.traversal || !b.traversal) {
    return 0;
  }
  if (a.traversal.used !== b.traversal.used) {
    return a.traversal.used ? 1 : -1;
  }
  if (a.traversal.inFrustum !== b.traversal.inFrustum) {
    return a.traversal.inFrustum ? 1 : -1;
  }
  // 外部子索引优先拉取，尽快展开可见子树
  if (a.internal.hasUnrenderableContent !== b.internal.hasUnrenderableContent) {
    return a.internal.hasUnrenderableContent ? 1 : -1;
  }
  // 冷启动轻量化粗模底托次之，尽快消除空白
  const aCoarse = Boolean(a.traversal.wantCoarseBase);
  const bCoarse = Boolean(b.traversal.wantCoarseBase);
  if (aCoarse !== bCoarse) {
    return aCoarse ? 1 : -1;
  }
  const aNdc = a.traversal.ndcDist ?? 1;
  const bNdc = b.traversal.ndcDist ?? 1;
  const aDist = Number.isFinite(a.traversal.distanceFromCamera) ? a.traversal.distanceFromCamera : 1e7;
  const bDist = Number.isFinite(b.traversal.distanceFromCamera) ? b.traversal.distanceFromCamera : 1e7;
  const aScore = (aDist + 20) * (1 + 2.5 * aNdc * aNdc);
  const bScore = (bDist + 20) * (1 + 2.5 * bNdc * bNdc);
  if (aScore !== bScore) {
    return aScore < bScore ? 1 : -1;
  }
  if (a.internal.depthFromRenderedParent !== b.internal.depthFromRenderedParent) {
    return a.internal.depthFromRenderedParent < b.internal.depthFromRenderedParent ? 1 : -1;
  }
  return 0;
}
