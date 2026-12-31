// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  computeDynamicSseError,
  DYNAMIC_SSE_DEADZONE_METERS,
  foveatedPriorityCallback,
  type ProgressiveTile,
  type ProgressiveTraversalHost,
  runProgressiveTraversal
} from './progressive-traversal';
import { TILE_LOADED, TILE_UNLOADED } from './tile-tracking';

interface TileOptions {
  readonly id?: string;
  readonly error?: number;
  readonly distance?: number;
  readonly inFrustum?: boolean;
  readonly geometricError?: number;
  readonly refine?: string;
  readonly hasContent?: boolean;
  readonly hasRenderableContent?: boolean;
  readonly hasUnrenderableContent?: boolean;
  readonly loadingState?: number;
  readonly depth?: number;
  readonly depthFromRenderedParent?: number;
  readonly ndcDist?: number;
  readonly wantCoarseBase?: boolean;
  readonly children?: ProgressiveTile[];
}

function makeTile(options: TileOptions = {}): ProgressiveTile {
  const hasUnrenderableContent = options.hasUnrenderableContent ?? false;
  const hasRenderableContent = options.hasRenderableContent ?? !hasUnrenderableContent;
  const hasContent = options.hasContent ?? (hasRenderableContent || hasUnrenderableContent);
  const tile: ProgressiveTile = {
    geometricError: options.geometricError ?? 10,
    refine: options.refine ?? 'REPLACE',
    parent: null,
    children: options.children ?? [],
    internal: {
      depth: options.depth ?? 0,
      depthFromRenderedParent: options.depthFromRenderedParent ?? (hasRenderableContent ? 1 : 0),
      hasContent,
      hasRenderableContent,
      hasUnrenderableContent,
      loadingState: options.loadingState ?? TILE_UNLOADED,
      virtualChildCount: 0
    },
    traversal: {
      lastFrameVisited: -1,
      wasInFrustum: false,
      wasSetActive: false,
      wasSetVisible: false,
      usedLastFrame: false,
      used: false,
      inFrustum: options.inFrustum ?? true,
      isLeaf: false,
      visible: false,
      active: false,
      error: options.error ?? 100,
      distanceFromCamera: options.distance ?? 100,
      allChildrenReady: false,
      allChildrenLoaded: false,
      kicked: false,
      allUsedChildrenProcessed: false,
      unconditionallyRefine: hasUnrenderableContent,
      ndcDist: options.ndcDist,
      wantCoarseBase: options.wantCoarseBase
    },
    engineData: {
      scene: null,
      boundingVolume: { getSphere: () => undefined }
    }
  };
  for (const child of tile.children) {
    child.parent = tile;
  }
  return tile;
}

function createHost(
  viewMap: WeakMap<ProgressiveTile, { inView: boolean; error: number; distanceFromCamera: number }>,
  options: { readonly errorTarget?: number; readonly coarseBaseDepth?: number; readonly cachePressureHigh?: boolean } = {}
) {
  const used = new Set<ProgressiveTile>();
  const queued: ProgressiveTile[] = [];
  const visibleEvents: { tile: ProgressiveTile; visible: boolean; isFallback: boolean }[] = [];
  const layerMoves: { tile: ProgressiveTile; isFallback: boolean }[] = [];
  let frameCount = 0;

  const host: ProgressiveTraversalHost & { nextFrame(): void } = {
    get frameCount() {
      return frameCount;
    },
    errorTarget: options.errorTarget ?? 8,
    maxDepth: Number.POSITIVE_INFINITY,
    displayActiveTiles: false,
    coarseBaseDepth: options.coarseBaseDepth ?? 1,
    cachePressureHigh: options.cachePressureHigh ?? false,
    stats: { used: 0, inFrustum: 0, active: 0, visible: 0 },
    ensureChildrenArePreprocessed: () => undefined,
    calculateTileViewErrorWithPlugin(tile, target) {
      const entry = viewMap.get(tile) ?? { inView: true, error: 100, distanceFromCamera: 100 };
      target.inView = entry.inView;
      target.error = entry.error;
      target.distanceFromCamera = entry.distanceFromCamera;
    },
    markTileUsed(tile) {
      used.add(tile);
    },
    queueTileForDownload(tile) {
      queued.push(tile);
    },
    setTileActiveByPlugin: () => undefined,
    setTileVisibleByPlugin(tile, visible) {
      visibleEvents.push({ tile, visible, isFallback: Boolean(tile.traversal.isFallback) });
    },
    setEmptyTileVisibleByPlugin: () => undefined,
    moveTileLayer(tile, isFallback) {
      layerMoves.push({ tile, isFallback });
    },
    nextFrame() {
      frameCount++;
      used.clear();
      queued.length = 0;
      visibleEvents.length = 0;
      layerMoves.length = 0;
      host.stats.used = 0;
      host.stats.inFrustum = 0;
      host.stats.active = 0;
      host.stats.visible = 0;
    }
  };
  return { host, used, queued, visibleEvents, layerMoves };
}

describe('runProgressiveTraversal（渐进单块即显）', () => {
  it('单个子节点就绪后立即进入主通道显示，未齐的已加载父节点退到兜底通道而不隐藏已就绪子节点', () => {
    const childReady = makeTile({ geometricError: 2, depth: 1, depthFromRenderedParent: 2, loadingState: TILE_LOADED });
    const childLoading = makeTile({ geometricError: 2, depth: 1, depthFromRenderedParent: 2, loadingState: TILE_UNLOADED });
    const parent = makeTile({
      geometricError: 30,
      depth: 0,
      depthFromRenderedParent: 1,
      loadingState: TILE_LOADED,
      children: [childReady, childLoading]
    });
    const view = new WeakMap([
      [parent, { inView: true, error: 40, distanceFromCamera: 200 }],
      [childReady, { inView: true, error: 4, distanceFromCamera: 180 }],
      [childLoading, { inView: true, error: 4, distanceFromCamera: 220 }]
    ]);
    const { host, queued, visibleEvents } = createHost(view);

    host.nextFrame();
    runProgressiveTraversal(parent, host);

    expect(childReady.traversal.visible).toBe(true);
    expect(childReady.traversal.isFallback).toBe(false);
    expect(parent.traversal.visible).toBe(true);
    expect(parent.traversal.isFallback).toBe(true);
    expect(childLoading.traversal.visible).toBe(false);
    expect(queued).toContain(childLoading);
    expect(visibleEvents).toContainEqual({ tile: childReady, visible: true, isFallback: false });
    expect(visibleEvents).toContainEqual({ tile: parent, visible: true, isFallback: true });

    // 第二个子节点加载完毕后，父节点自动退出兜底通道，两个子节点都在主通道显示
    childLoading.internal.loadingState = TILE_LOADED;
    host.nextFrame();
    runProgressiveTraversal(parent, host);

    expect(parent.traversal.visible).toBe(false);
    expect(childReady.traversal.visible).toBe(true);
    expect(childLoading.traversal.visible).toBe(true);
    expect(childLoading.traversal.isFallback).toBe(false);
  });

  it('冷启动尚无已加载祖先时，标记轻量化粗模底托一起排队加载以消除黑屏空洞', () => {
    const child = makeTile({ geometricError: 2, depth: 1, depthFromRenderedParent: 2, loadingState: TILE_UNLOADED });
    const parent = makeTile({
      geometricError: 30,
      depth: 0,
      depthFromRenderedParent: 1,
      loadingState: TILE_UNLOADED,
      children: [child]
    });
    const view = new WeakMap([
      [parent, { inView: true, error: 40, distanceFromCamera: 200 }],
      [child, { inView: true, error: 4, distanceFromCamera: 180 }]
    ]);
    const { host, queued } = createHost(view, { coarseBaseDepth: 1 });

    host.nextFrame();
    runProgressiveTraversal(parent, host);

    expect(parent.traversal.wantCoarseBase).toBe(true);
    expect(queued).toContain(parent);
    expect(queued).toContain(child);
  });

  it('高缓存压力下不再硬锁被更粗父节点替代的旧子块，打破 loadAncestors=false 满缓存死锁', () => {
    const child = makeTile({ geometricError: 2, depth: 1, depthFromRenderedParent: 2, loadingState: TILE_LOADED });
    const parent = makeTile({
      geometricError: 30,
      depth: 0,
      depthFromRenderedParent: 1,
      loadingState: TILE_UNLOADED,
      children: [child]
    });
    const view = new WeakMap([
      [parent, { inView: true, error: 40, distanceFromCamera: 200 }],
      [child, { inView: true, error: 4, distanceFromCamera: 180 }]
    ]);
    const { host, used } = createHost(view, { cachePressureHigh: true });

    // 第一帧：子节点是活跃叶节点
    host.nextFrame();
    runProgressiveTraversal(parent, host);
    expect(child.traversal.active).toBe(true);
    expect(used.has(child)).toBe(true);

    // 第二帧：errorTarget 放大导致未加载的父节点成为叶节点，旧子节点作为过渡保留但高压力下不硬锁在 LRU
    view.set(parent, { inView: true, error: 4, distanceFromCamera: 200 });
    host.nextFrame();
    runProgressiveTraversal(parent, host);

    expect(parent.traversal.isLeaf).toBe(true);
    expect(child.traversal.visible).toBe(true);
    expect(child.traversal.isHoldover).toBe(true);
    expect(used.has(child)).toBe(false);
    expect(used.has(parent)).toBe(true);
  });

  it('高缓存压力下仍保留正常在用的非叶子 ADD 瓦片，不误判为待替代旧子块', () => {
    const child = makeTile({
      refine: 'ADD',
      geometricError: 2,
      depth: 1,
      depthFromRenderedParent: 2,
      loadingState: TILE_LOADED
    });
    const addParent = makeTile({
      refine: 'ADD',
      geometricError: 30,
      depth: 0,
      depthFromRenderedParent: 1,
      loadingState: TILE_LOADED,
      children: [child]
    });
    const view = new WeakMap([
      [addParent, { inView: true, error: 40, distanceFromCamera: 200 }],
      [child, { inView: true, error: 4, distanceFromCamera: 180 }]
    ]);
    const { host, used } = createHost(view, { cachePressureHigh: true });

    // 连跑两帧（第二帧 wasSetActive 为 true）：非叶子 ADD 瓦片始终不是 holdover，高压下仍标记在用
    host.nextFrame();
    runProgressiveTraversal(addParent, host);
    host.nextFrame();
    runProgressiveTraversal(addParent, host);

    expect(addParent.traversal.isLeaf).toBe(false);
    expect(addParent.traversal.active).toBe(true);
    expect(addParent.traversal.isHoldover).toBe(false);
    expect(used.has(addParent)).toBe(true);
    expect(used.has(child)).toBe(true);
  });
});

describe('computeDynamicSseError 与 foveatedPriorityCallback', () => {
  it('近景死区内不衰减屏幕误差，超过死区后随距离单调平滑衰减', () => {
    expect(computeDynamicSseError(16, 150, 3.5)).toBe(16);
    expect(computeDynamicSseError(16, DYNAMIC_SSE_DEADZONE_METERS, 3.5)).toBe(16);
    const mid = computeDynamicSseError(16, 1500, 3.5);
    const far = computeDynamicSseError(16, 4000, 3.5);
    expect(mid).toBeLessThan(16);
    expect(far).toBeLessThan(mid);
    expect(far).toBeGreaterThan(16 / 4.5);
  });

  it('优先级顺序：视内 > 外部索引 > 冷启动粗底托 > 屏幕中心近距离精块', () => {
    const ext = makeTile({ hasUnrenderableContent: true, hasRenderableContent: false, distance: 1000, ndcDist: 0.9 });
    const coarse = makeTile({ wantCoarseBase: true, distance: 1000, ndcDist: 0.9 });
    const centerNear = makeTile({ distance: 300, ndcDist: 0.1 });
    const edgeNear = makeTile({ distance: 300, ndcDist: 0.9 });
    const centerFar = makeTile({ distance: 1200, ndcDist: 0.1 });
    const outOfView = makeTile({ inFrustum: false, distance: 100, ndcDist: 0 });
    for (const tile of [ext, coarse, centerNear, edgeNear, centerFar, outOfView]) {
      tile.traversal.used = true;
    }

    const sorted = [outOfView, centerFar, edgeNear, centerNear, coarse, ext].toSorted(
      (a, b) => -foveatedPriorityCallback(a, b)
    );
    expect(sorted).toStrictEqual([ext, coarse, centerNear, edgeNear, centerFar, outOfView]);
  });
});
