import type {
  LngLat,
  PickOptions,
  PreparedTileset,
  SceneActivities,
  SceneBudget,
  SceneBudgetSource,
  SceneFrame,
  SceneLift,
  SceneMarker,
  ScenePick,
  SceneRenderer,
  SceneRendererEvents,
  SceneSurface,
  ScreenPoint,
  SplatOptions,
  SplatSource,
  TilesetOptions,
  TilesetSphere,
  Unsubscribe
} from '@mx/map-core';
import { DEFAULT_LRU_CACHE, DownloadPriorityQueue, LRUCache, PriorityQueue } from '3d-tiles-renderer';
import { createNanoEvents } from 'nanoevents';
import { Color, Matrix4, Raycaster, WebGLRenderer } from 'three';
import { AnimatedModel, type ModelPlacement } from './animated-model';
import { defaultDynamicSseFactor, DistanceBudget } from './distance-budget';
import { type BudgetPose, ErrorScale } from './error-scale';
import { FrameMath, toNdc, withDeeperFar } from './frame';
import type { FogUniform } from './lighting';
import { foveatedPriorityCallback, type ProgressiveTile } from './progressive-traversal';
import type { CullWindow } from './request-cull';
import { SceneActivityTracker } from './scene-activity-tracker';
import { SplatEntry, type SplatEntryInspection, type SplatLibrary } from './splat-entry';
import { splatShares } from './splat-share';
import { AsyncSemaphore } from './tile-load-plugin';
import { watchCacheRemovals } from './tile-tracking';
import { TileUploader } from './tile-uploader';
import { type ClipBox, TilesetEntry, type TilesetEntryInspection } from './tileset-entry';
import { WalkMarker } from './walk-marker';

// 缓存预算 1 GB + 1 GB（ADR 0147 第 5 节，沿用当时 Cesium 每个瓦片集的数值），所有瓦片集共用一份。
// 放不下时先由距离优先衰减远景，仍超载再放宽全局屏幕误差（ADR 0200），见 docs/modules/map-three.md"缓存"
const MEGABYTE = 1024 * 1024;
const CACHE_BYTES = 1024 * MEGABYTE;
const CACHE_OVERFLOW_BYTES = 1024 * MEGABYTE;
// 每帧上传的字节（ADR 0147 第 5 节）：GPU 耗时每 MB 约 0.5 毫秒，这么多放得进 60 帧的一帧。实测见 docs/modules/map-three.md"上传"
const UPLOAD_BYTES_PER_FRAME = 16 * MEGABYTE;
// 相机在一块瓦片加载完之前走的路达到瓦片直径就不请求，加载时间按实测（request-cull.ts）。实测见 docs/modules/map-three.md"动着的时候不请求"
const REQUEST_CULL_WINDOW: CullWindow = 'auto';
// 匹配浏览器 HTTP/1.1 单源 6 连接上限，防止多余请求卡在浏览器套接字队列里无法被动态重排与取消（ADR 0200）
const MAX_DOWNLOADS_PER_ORIGIN = 6;
// 解析队列槽位放大至 12，CPU glTF 解析并发由 AsyncSemaphore 单独限制为 5，避免等待 GPU 上传阻塞后续 CPU 解析
const MAX_PARSE_QUEUE_JOBS = 12;
const MAX_CPU_PARSE_CONCURRENCY = 5;
// loadAncestors=false 下预留 12% 软水位余量：pinnedBytes 达到 88% 且需求仍超上限时提前触发放宽，留空位给父级替换块
const SOFT_HEADROOM_RATIO = 0.88;
const FRAME_MS = 1000 / 60;
// 高斯泼溅的总预算（高斯个数，ADR 0149 第 5 节）：加了几份就平分，隐藏的、还在读索引的也算（隐藏的调度器仍占着数据）；
// 不是内存上限，默认值等显卡机器实测后再定（L.3）
const SPLAT_BUDGET = 3_000_000;

/** 构造参数都有默认值，性能测量时换着比较 */
export interface ThreeSceneRendererOptions {
  /** 缓存淘汰到的大小（字节） */
  readonly cacheBytes?: number;
  /** 到它不再加载（字节） */
  readonly cacheLimitBytes?: number;
  /** 每帧提前上传的字节；null 时不提前上传，第一次绘制时才上传 */
  readonly uploadBytesPerFrame?: number | null;
  /** 相机在这个窗口里走的路达到瓦片直径就不请求：秒数，'auto' 按实测的加载时间；null 时动着也请求 */
  readonly requestCullWindow?: CullWindow | null;
  /** 高斯泼溅的总预算（高斯个数），加了几份就平分 */
  readonly splatBudget?: number;
  /** 远景动态屏幕误差衰减基础系数（ADR 0200）；不传按缓存上限默认（2 GB 及以下 3.5，以上 2） */
  readonly dynamicSseFactor?: number;
  /**
   * 瓦片记完字节以后释放内存里的贴图（ADR 0155 第 5 节，默认释放）：渲染进程省下约一个缓存大小；
   * 代价是上下文丢了以后瓦片要重新下载。测量工具用 false 作对照
   */
  readonly releaseImages?: boolean;
  /**
   * app 给的预算来源（ADR 0155 第 6 节）：第一次挂上时按显卡定预算，之后降档、恢复时改；
   * 不给时一直用上面这几项（不写的用标准档）
   */
  readonly budgetSource?: SceneBudgetSource;
}

/** 读数（只读快照）：给性能测量和测试，业务代码不用 */
export interface ThreeSceneInspection {
  /** 累计：画过的帧数 */
  readonly frames: number;
  /** 最近一帧：画瓦片、模型的绘制调用数和三角形数 */
  readonly drawCalls: number;
  readonly triangles: number;
  /** Three 跟踪的 GPU 资源数 */
  readonly geometries: number;
  readonly textures: number;
  readonly cachedBytes: number;
  readonly pinnedBytes: number;
  /** 瓦片库的 LRU 现在淘汰到的大小：读库本身的设置，不是渲染器记的预算 */
  readonly cacheBytes: number;
  /** 瓦片库的 LRU 现在到多少不再加载 */
  readonly cacheLimitBytes: number;
  /** 每帧提前上传的字节；null 不提前上传 */
  readonly uploadBytesPerFrame: number | null;
  /** 屏幕误差放宽的倍数 */
  readonly errorScale: number;
  /** 当前远景动态屏幕误差衰减系数（基础值 + 自适应保护加码） */
  readonly dynamicSseFactor: number;
  /** 锁在这个姿态上：相机不离开就不再收紧 */
  readonly locked: boolean;
  /** 最粗一层也放不下，再放宽也没有用 */
  readonly saturated: boolean;
  /** 最近一帧因为缓存满没能排队的瓦片数 */
  readonly refused: number;
  /** 最近一帧的需求（在用的加上还要加载的估计），其中还要加载的，再其中没请求的（字节） */
  readonly demandBytes: number;
  readonly pendingBytes: number;
  readonly culledBytes: number;
  /** 累计：因为缓存满、因为停着估计放不下而放宽的帧数 */
  readonly raisedFull: number;
  readonly raisedPredicted: number;
  /** 下载、解析、等待上传的瓦片数 */
  readonly loading: number;
  /** 等待上传的瓦片数 */
  readonly uploadPending: number;
  /** 累计提前上传的字节 */
  readonly uploadedBytes: number;
  /** 累计释放了内存里那一份的贴图字节 */
  readonly releasedBytes: number;
  /** 瓦片都到了，放宽的倍数也不再变 */
  readonly settled: boolean;
  readonly tilesets: Readonly<Record<string, TilesetEntryInspection>>;
  /** 高斯泼溅的总预算和各份的读数（ADR 0149 第 5 节：和瓦片集分开管，一起报） */
  readonly splatBudget: number;
  readonly splats: Readonly<Record<string, SplatEntryInspection>>;
}

// WebGL 报的显卡名字（ANGLE 的写法）：读不到真实名字时用 RENDERER
function rendererName(gl: WebGL2RenderingContext): string {
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

// MapLibre 每帧给的矩阵可能复用同一个数组：留到拾取、投影时用的要复制一份
function copyFrame({ mainMatrix, fallbackMatrix, projectionMatrix, transition, clippingPlane }: SceneFrame): SceneFrame {
  return {
    mainMatrix: Float64Array.from(mainMatrix),
    fallbackMatrix: Float64Array.from(fallbackMatrix),
    projectionMatrix: Float64Array.from(projectionMatrix),
    transition,
    clippingPlane: [...clippingPlane]
  };
}

/**
 * MapLibre 引擎的三维渲染器（ADR 0147 第 2、5 节）：一个 WebGLRenderer 和 MapLibre 共用 GL 上下文，
 * 每个瓦片集、模型各自的局部系和相机；撤下层时保留 GPU 资源，上下文丢失时丢掉渲染器，恢复后重新上传
 * （瓦片的贴图上传后释放了内存里的那份，要重新下载）
 */
export class ThreeSceneRenderer implements SceneRenderer {
  readonly #emitter = createNanoEvents<SceneRendererEvents>();
  // 这一轮的加载（ADR 0162）：瓦片集的块请求时记下，每画完一帧看一眼，缓存移除、块失败时在微任务里也看一眼；泼溅每帧报一次
  readonly #activity = new SceneActivityTracker(() => this.#emitter.emit('activitychange'));
  readonly #tilesets = new Map<string, TilesetEntry>();
  readonly #splats = new Map<string, SplatEntry>();
  // 还在读索引的泼溅和这次加载的信号：同一个 ID 先中止、紧接着重新加时（同步换摆放、重试），上一份还没走到 catch 里移除
  readonly #loadingSplats = new WeakMap<SplatEntry, AbortSignal>();
  readonly #models = new Map<string, AnimatedModel>();
  readonly #math = new FrameMath();
  readonly #cache = new LRUCache();
  readonly #downloadQueue = new DownloadPriorityQueue();
  readonly #parseQueue = new PriorityQueue();
  readonly #parseSemaphore = new AsyncSemaphore(MAX_CPU_PARSE_CONCURRENCY);
  readonly #raycaster = new Raycaster();
  readonly #scratch = new Matrix4();
  readonly #fog: FogUniform = { value: 0 };
  readonly #marker = new WalkMarker(this.#math);
  readonly #pointer = new WalkMarker(this.#math, 'pointer');
  readonly #backdrop = new Color();
  readonly #scale: ErrorScale;
  readonly #distanceBudget: DistanceBudget;
  readonly #uploader: TileUploader;
  #cacheBytes: number;
  #cacheLimitBytes: number;
  #dynamicSseBaseFactor: number;
  readonly #requestCullWindow: CullWindow | null;
  #splatBudget: number;
  #uploadBytesPerFrame: number | null;
  readonly #releaseImages: boolean;
  readonly #budgetSource: SceneBudgetSource | null;
  readonly #unsubscribeBudget: Unsubscribe | null;
  // 预算来源已经按显卡定过预算：只在第一次挂上时问
  #budgetResolved = false;
  // gaussian-splat-lite 单独分块，第一次加泼溅时才下载；失败后下次重新下载
  #splatLibrary: Promise<SplatLibrary> | null = null;
  #surface: SceneSurface | null = null;
  #webgl: WebGLRenderer | null = null;
  #attached = false;
  // 最近一帧的投影：拾取、投影按它算
  #frame: SceneFrame | null = null;
  // 抬高（ADR 0147 第 4 节）：只在这个瓦片集还在时生效
  #lift: SceneLift | null = null;
  // 隔离一份泼溅从什么时候开始（performance.now()）：等别的放掉数据有上限
  #isolatedSince: number | null = null;
  #disposed = false;
  // 读数：累计帧数、最近一帧的时刻和这一帧的结果
  #frames = 0;
  #lastFrameAt = 0;
  #pinnedBytes = 0;
  #pendingBytes = 0;
  #culledBytes = 0;
  #refused = 0;
  #steady = true;
  // 新瓦片到了、还没有画过的一帧：这时读数还是旧的
  #framePending = false;
  // 已经排了一次画帧之外的结算（ADR 0162）
  #settleQueued = false;

  constructor({
    cacheBytes = CACHE_BYTES,
    cacheLimitBytes = CACHE_BYTES + CACHE_OVERFLOW_BYTES,
    uploadBytesPerFrame = UPLOAD_BYTES_PER_FRAME,
    requestCullWindow = REQUEST_CULL_WINDOW,
    splatBudget = SPLAT_BUDGET,
    dynamicSseFactor,
    releaseImages = true,
    budgetSource
  }: ThreeSceneRendererOptions = {}) {
    this.#splatBudget = splatBudget;
    this.#uploadBytesPerFrame = uploadBytesPerFrame;
    this.#releaseImages = releaseImages;
    this.#budgetSource = budgetSource ?? null;
    this.#unsubscribeBudget = budgetSource?.subscribe(budget => this.setBudget(budget)) ?? null;
    this.#cacheBytes = cacheBytes;
    this.#cacheLimitBytes = cacheLimitBytes;
    this.#dynamicSseBaseFactor = dynamicSseFactor ?? defaultDynamicSseFactor(cacheLimitBytes);
    this.#requestCullWindow = requestCullWindow;
    this.#cache.unloadPriorityCallback = DEFAULT_LRU_CACHE.unloadPriorityCallback;
    // 缓存移除一块（淘汰、满了不留）时库不发事件，淘汰还在画完以后的微任务、动画帧里：在等的块这时不结算就一直是加载中
    watchCacheRemovals(this.#cache, () => this.#settleLater());
    this.#cache.minBytesSize = cacheBytes;
    this.#cache.maxBytesSize = cacheLimitBytes;
    this.#downloadQueue.maxJobsPerOrigin = MAX_DOWNLOADS_PER_ORIGIN;
    this.#downloadQueue.priorityCallback = foveatedPriorityCallback as never;
    this.#parseQueue.maxJobs = MAX_PARSE_QUEUE_JOBS;
    this.#parseQueue.priorityCallback = foveatedPriorityCallback as never;
    this.#scale = new ErrorScale({ hardBytes: cacheLimitBytes });
    this.#distanceBudget = new DistanceBudget(cacheLimitBytes, this.#dynamicSseBaseFactor);
    this.#uploader = new TileUploader(uploadBytesPerFrame, () => this.#requestFrame());
  }

  get activity(): SceneActivities {
    return this.#activity.activities;
  }

  attach(surface: SceneSurface): void {
    this.#assertAlive();
    // 换了上下文（不同的地图）时旧的渲染器不能再用，释放过贴图的瓦片也要重新下载
    if (this.#webgl && this.#surface?.gl !== surface.gl) {
      this.#dropRenderer();
      this.#discardReleasedTiles();
    }
    this.#surface = surface;
    if (!this.#webgl) {
      const webgl = new WebGLRenderer({ canvas: surface.canvas, context: surface.gl });
      webgl.autoClear = false;
      // 一帧有多次 render：读数要整帧的
      webgl.info.autoReset = false;
      // 视口每帧按画布的实际像素设，不跟着设备像素比再放大
      webgl.setPixelRatio(1);
      // 倾斜模型在泼溅的范围里裁掉（ADR 0149）：材质上的平面要它打开；在着色器里 discard，不改 MapLibre 的 GL 状态
      webgl.localClippingEnabled = true;
      this.#webgl = webgl;
      for (const entry of this.#splats.values()) {
        entry.setRenderer(webgl);
      }
    }
    // 显卡的名字只有拿到 MapLibre 的上下文才知道：第一次挂上时按它定预算，瓦片这时还没开始加载
    if (this.#budgetSource && !this.#budgetResolved) {
      this.#budgetResolved = true;
      this.setBudget(this.#budgetSource.resolve(rendererName(surface.gl)));
    }
    this.#attached = true;
    this.#uploader.setActive(true);
    this.#budgetSource?.shown(true);
    surface.requestRepaint();
  }

  detach(): void {
    this.#attached = false;
    this.#uploader.setActive(false);
    this.#budgetSource?.shown(false);
  }

  /**
   * 改预算（ADR 0155 第 4 节：丢上下文降档、用户恢复画质）：缓存的上限调小以后，库在下一次更新时淘汰到新的大小，
   * 淘汰不掉的按放宽的规则放宽；放宽的判断重新来
   */
  setBudget({ cacheBytes, cacheLimitBytes, uploadBytesPerFrame, splatBudget, dynamicSseFactor }: SceneBudget): void {
    const nextDynamicSse = dynamicSseFactor ?? defaultDynamicSseFactor(cacheLimitBytes);
    if (
      cacheBytes === this.#cacheBytes &&
      cacheLimitBytes === this.#cacheLimitBytes &&
      uploadBytesPerFrame === this.#uploadBytesPerFrame &&
      splatBudget === this.#splatBudget &&
      nextDynamicSse === this.#dynamicSseBaseFactor
    ) {
      return;
    }
    this.#cacheBytes = cacheBytes;
    this.#cacheLimitBytes = cacheLimitBytes;
    this.#uploadBytesPerFrame = uploadBytesPerFrame;
    this.#splatBudget = splatBudget;
    this.#dynamicSseBaseFactor = nextDynamicSse;
    this.#cache.minBytesSize = cacheBytes;
    this.#cache.maxBytesSize = cacheLimitBytes;
    this.#scale.setBudget({ hardBytes: cacheLimitBytes });
    this.#distanceBudget.setBudget(cacheLimitBytes, nextDynamicSse);
    this.#uploader.setBytesPerFrame(uploadBytesPerFrame);
    this.#shareSplatBudget();
    this.#requestFrame();
  }

  loseContext(): void {
    this.#uploader.setActive(false);
    this.#dropRenderer();
    this.#frame = null;
    this.#discardReleasedTiles();
    // 降一档（ADR 0155 第 4 节）：预算来源经 subscribe 改预算，恢复后按新的预算加载
    this.#budgetSource?.contextLost();
  }

  // 释放过内存里贴图的瓦片不能再上传：卸载，恢复后重新下载。内容变了，放宽的判断重新来
  #discardReleasedTiles(): void {
    if (this.#releaseImages) {
      for (const entry of this.#tilesets.values()) {
        entry.discardContent();
      }
      this.#releaseBudgetLock();
    }
  }

  // 什么也不画：有它时 MapLibre 在画图层之前作废自己的 GL 状态缓存
  prerender(): void {}

  render(mapFrame: SceneFrame): void {
    const webgl = this.#webgl;
    const surface = this.#surface;
    if (!this.#attached || !webgl || !surface) {
      return;
    }
    const frame = withDeeperFar(mapFrame);
    this.#frame = copyFrame(frame);
    this.#framePending = false;
    const { canvas } = surface;
    const lifted = this.#activeLift();
    // 先作废 Three 的状态缓存：MapLibre 改过 GL 状态，之后的上传和绘制都从真实的状态开始
    webgl.resetState();
    webgl.setViewport(0, 0, canvas.width, canvas.height);
    this.#uploader.run(webgl);
    webgl.info.reset();
    if (lifted) {
      // 抬高期间二维、天空都不该看到：先用底色盖住（模板缓冲是 MapLibre 的，不清）
      webgl.setClearColor(this.#backdrop.set(lifted.backdrop), 1);
      webgl.clear(true, true, false);
    } else {
      webgl.clearDepth();
    }
    // 第一段：遍历全部可见瓦片集并汇总待下载块，跨模型按屏幕中心与物理距离公平提交至共享 LRU（ADR 0200）
    const drawn: TilesetEntry[] = [];
    const pooled: { readonly entry: TilesetEntry; readonly tile: ProgressiveTile }[] = [];
    for (const [id, entry] of this.#tilesets) {
      if (lifted && id !== lifted.modelId) {
        entry.skipFrame();
      } else {
        const deferred = entry.prepareTraversal(frame, surface, canvas.width, canvas.height);
        if (deferred !== null) {
          drawn.push(entry);
          for (const tile of deferred) {
            pooled.push({ entry, tile });
          }
        }
      }
    }
    if (pooled.length > 0) {
      pooled.sort((a, b) => -foveatedPriorityCallback(a.tile, b.tile));
      for (const { entry, tile } of pooled) {
        entry.commitTile(tile);
      }
    }
    for (const entry of drawn) {
      entry.finishTraversal();
    }

    // 第二段：存在粗模兜底时启用双区间 DepthRange（主精块 [0, 0.5]，粗模兜底 [0.5, 1]），靠硬件 Early-Z 零重影覆写；
    // 稳态无兜底时直接走标准 [0, 1] 单遍绘制，与高斯泼溅和叠加模型深度完全对齐
    const hasAnyFallback = drawn.some(entry => entry.hasFallback);
    if (hasAnyFallback) {
      const { gl } = surface;
      try {
        gl.depthRange(0, 0.5);
        for (const entry of drawn) {
          entry.setRenderPass('primary');
          if (entry.hasPrimary) {
            webgl.render(entry.scene, entry.camera);
          }
        }
        gl.depthRange(0.5, 1);
        for (const entry of drawn) {
          entry.setRenderPass('fallback');
          if (entry.hasFallback) {
            webgl.render(entry.scene, entry.camera);
          }
        }
      } finally {
        gl.depthRange(0, 1);
        for (const entry of drawn) {
          entry.setRenderPass('all');
        }
      }
    } else {
      for (const entry of drawn) {
        entry.setRenderPass('all');
        webgl.render(entry.scene, entry.camera);
      }
    }
    this.#adjustErrorScale(drawn, surface);
    let animating = false;
    if (!lifted) {
      for (const model of this.#models.values()) {
        if (model.prepare(frame, surface)) {
          webgl.render(model.scene, model.camera);
        }
        animating ||= model.animating;
      }
    }
    // 泼溅是半透明的、不写深度：在不透明的瓦片、模型之后画，用它们的深度做遮挡
    // 隔离一份泼溅时，别的每帧按看不见更新、放掉数据；还在等它们放掉的时候接着画帧（splatShares，等待有上限）
    const isolating = lifted !== null && this.#splats.has(lifted.modelId);
    for (const [id, entry] of this.#splats) {
      if (lifted && id !== lifted.modelId) {
        entry.skipFrame(isolating);
      } else if (entry.prepare(frame, surface)) {
        webgl.render(entry.scene, entry.camera);
      }
      // 这一轮的加载按这一帧画没画、库的统计（ADR 0162）
      const { loading, progress } = entry.detailLoad();
      this.#activity.detail(id, loading, progress);
    }
    // 瓦片集请求过的块：到了、失败、被淘汰的这时结算；淘汰在选瓦片之后的微任务、动画帧里，那时由 #settleLater 再结算
    this.#activity.sweep();
    if (isolating && this.#shareSplatBudget()) {
      surface.requestRepaint();
    }
    // 光环在瓦片之后画：深度测试用瓦片写下的深度，墙和柱子挡得住
    if (this.#marker.prepare(frame, surface, performance.now())) {
      webgl.render(this.#marker.scene, this.#marker.camera);
      animating = true;
    }
    if (this.#pointer.prepare(frame, surface, performance.now())) {
      webgl.render(this.#pointer.scene, this.#pointer.camera);
    }
    webgl.clearDepth();
    if (animating) {
      surface.requestRepaint();
    }
  }

  endFrame(): void {
    this.#webgl?.resetState();
  }

  async addTileset(
    id: string,
    tileset: PreparedTileset,
    options: TilesetOptions,
    signal: AbortSignal,
    offset = 0
  ): Promise<TilesetSphere> {
    this.#assertAlive();
    if (this.#tilesets.has(id)) {
      throw new Error(`瓦片集 ${id} 已经加过`);
    }
    const entry = new TilesetEntry({
      prepared: tileset,
      options,
      cache: this.#cache,
      downloadQueue: this.#downloadQueue,
      parseQueue: this.#parseQueue,
      parseSemaphore: this.#parseSemaphore,
      getDynamicSseFactor: () => this.#distanceBudget.factor,
      math: this.#math,
      fog: this.#fog,
      uploader: this.#uploader,
      requestCullWindow: this.#requestCullWindow,
      releaseImages: this.#releaseImages,
      offset,
      onRequest: (tile, probe) => this.#activity.requested(id, tile, probe),
      events: {
        failed: error => {
          this.#emitter.emit('tilesetfailed', id, new Error(`瓦片集 ${id} 的瓦片加载失败`, { cause: error }));
          // 失败不一定再画一帧
          this.#settleLater();
        },
        initial: () => this.#emitter.emit('tilesetinitial', id),
        repaint: () => this.#requestFrame()
      }
    });
    entry.setErrorScale(this.#scale.value);
    this.#releaseBudgetLock();
    this.#tilesets.set(id, entry);
    try {
      const sphere = await entry.load(signal);
      signal.throwIfAborted();
      this.#assertAlive();
      if (this.#lift?.modelId === id) {
        entry.setLift(this.#lift.meters);
      }
      entry.setClipBoxes(this.#splatClipBoxes());
      this.#surface?.requestRepaint();
      return sphere;
    } catch (error) {
      if (this.#tilesets.get(id) === entry) {
        this.#tilesets.delete(id);
        this.#activity.forget(id);
      }
      entry[Symbol.dispose]();
      throw error;
    }
  }

  updateTileset(id: string, options: TilesetOptions): void {
    this.#tilesets.get(id)?.setOptions(options);
    this.#releaseBudgetLock();
    this.#surface?.requestRepaint();
  }

  removeTileset(id: string): void {
    const entry = this.#tilesets.get(id);
    if (!entry) {
      return;
    }
    this.#tilesets.delete(id);
    this.#activity.forget(id);
    entry[Symbol.dispose]();
    this.#releaseBudgetLock();
    this.#surface?.requestRepaint();
  }

  async addSplat(
    id: string,
    source: SplatSource,
    options: SplatOptions,
    signal: AbortSignal,
    offset = 0
  ): Promise<TilesetSphere> {
    this.#assertAlive();
    this.#releaseAbortedSplat(id);
    const library = await this.#loadSplatLibrary();
    signal.throwIfAborted();
    this.#assertAlive();
    this.#releaseAbortedSplat(id);
    const entry = new SplatEntry({
      library,
      source,
      options,
      math: this.#math,
      budget: this.#splatBudget,
      offset,
      events: {
        failed: error => this.#emitter.emit('splatfailed', id, new Error(`高斯泼溅 ${id} 的数据加载失败`, { cause: error })),
        repaint: () => this.#surface?.requestRepaint()
      }
    });
    this.#splats.set(id, entry);
    this.#loadingSplats.set(entry, signal);
    this.#shareSplatBudget();
    entry.setRenderer(this.#webgl);
    try {
      const sphere = await entry.load(signal);
      signal.throwIfAborted();
      this.#assertAlive();
      this.#loadingSplats.delete(entry);
      this.#clipTilesets();
      return sphere;
    } catch (error) {
      if (this.#splats.get(id) === entry) {
        this.#splats.delete(id);
        this.#activity.forget(id);
        this.#shareSplatBudget();
      }
      entry[Symbol.dispose]();
      throw error;
    }
  }

  updateSplat(id: string, options: SplatOptions): void {
    this.#splats.get(id)?.setOptions(options);
    this.#clipTilesets();
  }

  removeSplat(id: string): void {
    const entry = this.#splats.get(id);
    if (!entry) {
      return;
    }
    this.#splats.delete(id);
    this.#activity.forget(id);
    entry[Symbol.dispose]();
    this.#shareSplatBudget();
    this.#clipTilesets();
  }

  /**
   * 加一个 glTF 模型并播放它的动画（第三人称的人物以后用，现在只有测试用到）；
   * signal 中止时以它的原因结束
   */
  async addModel(id: string, url: string, placement: ModelPlacement, signal: AbortSignal): Promise<void> {
    this.#assertAlive();
    if (this.#models.has(id)) {
      throw new Error(`模型 ${id} 已经加过`);
    }
    const model = await AnimatedModel.load(url, placement, this.#math, signal);
    if (this.#disposed || this.#models.has(id)) {
      model[Symbol.dispose]();
      throw new Error(this.#disposed ? '三维渲染器已释放' : `模型 ${id} 已经加过`);
    }
    this.#models.set(id, model);
    this.#surface?.requestRepaint();
  }

  /** 模型的动画已经播放的秒数；没有这个模型时为 null */
  modelTime(id: string): number | null {
    return this.#models.get(id)?.time ?? null;
  }

  pick(point: ScreenPoint, { hover = false }: PickOptions = {}): ScenePick | null {
    const canvas = this.#surface?.canvas;
    if (!this.#frame || !canvas) {
      return null;
    }
    const ndc = toNdc(point, { width: canvas.clientWidth, height: canvas.clientHeight });
    let nearest: { distance: number; lngLatHeight: [number, number, number] } | null = null;
    // 每个瓦片集、泼溅有自己的局部系，同一条视线上的距离都是米、起点相同，可以直接比较。
    // 悬停时不打泼溅：每帧都会调用，泼溅的射线拾取每次可能几十毫秒（ADR 0149），打到泼溅的地方按后面的算
    const entries = hover ? [...this.#tilesets.values()] : [...this.#tilesets.values(), ...this.#splats.values()];
    for (const entry of entries) {
      const hit = entry.pick(this.#raycaster, ndc);
      if (hit && (!nearest || hit.distance < nearest.distance)) {
        nearest = hit;
      }
    }
    if (!nearest) {
      return null;
    }
    const [lng, lat, height] = nearest.lngLatHeight;
    return { lngLat: [lng, lat], height };
  }

  project(lngLat: LngLat, height: number): ScreenPoint | null {
    const surface = this.#surface;
    if (!this.#frame || !surface) {
      return null;
    }
    const { clientWidth: width, clientHeight } = surface.canvas;
    // 抬高（含隔离）期间只画那一个模型：真实的高度加上它的抬高量和贴地平移
    const shifted = height + this.#liftShift();
    const size = { width, height: clientHeight };
    return this.#math.project(this.#frame, surface.anchor(...lngLat), shifted, size, this.#scratch);
  }

  setLift(lift: SceneLift | null): void {
    this.#lift = lift;
    // 换了一次抬高或隔离，等别的泼溅放数据的时间重新算
    this.#isolatedSince = null;
    for (const [id, entry] of this.#tilesets) {
      entry.setLift(lift?.modelId === id ? lift.meters : 0);
    }
    this.#shareSplatBudget();
    this.#marker.setLift(this.#liftShift());
    this.#pointer.setLift(this.#liftShift());
    this.#releaseBudgetLock();
    this.#surface?.requestRepaint();
  }

  lowestHeight(id: string): number | null {
    return this.#tilesets.get(id)?.lowestHeight() ?? null;
  }

  offsetOf(id: string): number {
    return this.#tilesets.get(id)?.offset ?? this.#splats.get(id)?.offset ?? 0;
  }

  setInteriorFog(enabled: boolean): void {
    this.#fog.value = enabled ? 1 : 0;
    this.#surface?.requestRepaint();
  }

  setMarker(marker: SceneMarker | null): void {
    if (marker) {
      this.#marker.setLift(this.#liftShift());
      this.#marker.show(marker);
    } else {
      this.#marker.hide();
    }
    this.#surface?.requestRepaint();
  }

  setPointer(marker: SceneMarker | null): void {
    if (marker) {
      this.#pointer.setLift(this.#liftShift());
      this.#pointer.show(marker);
    } else {
      this.#pointer.hide();
    }
    this.#surface?.requestRepaint();
  }

  /** 读数（性能测量、测试用） */
  inspect(): ThreeSceneInspection {
    const info = this.#webgl?.info;
    const uploadPending = this.#uploader.pending;
    let loading = 0;
    for (const entry of this.#tilesets.values()) {
      loading += entry.loading;
    }
    return {
      frames: this.#frames,
      drawCalls: info?.render.calls ?? 0,
      triangles: info?.render.triangles ?? 0,
      geometries: info?.memory.geometries ?? 0,
      textures: info?.memory.textures ?? 0,
      cachedBytes: (this.#cache as unknown as { readonly cachedBytes: number }).cachedBytes,
      pinnedBytes: this.#pinnedBytes,
      cacheBytes: this.#cache.minBytesSize,
      cacheLimitBytes: this.#cache.maxBytesSize,
      uploadBytesPerFrame: this.#uploadBytesPerFrame,
      errorScale: this.#scale.value,
      dynamicSseFactor: this.#distanceBudget.factor,
      locked: this.#scale.locked,
      saturated: this.#scale.saturated,
      refused: this.#refused,
      demandBytes: this.#pinnedBytes + this.#pendingBytes,
      pendingBytes: this.#pendingBytes,
      culledBytes: this.#culledBytes,
      raisedFull: this.#scale.raisedFull,
      raisedPredicted: this.#scale.raisedPredicted,
      loading,
      uploadPending,
      uploadedBytes: this.#uploader.uploadedBytes,
      releasedBytes: this.#uploader.releasedBytes,
      settled: this.#steady && !this.#framePending && loading === 0 && uploadPending === 0,
      tilesets: Object.fromEntries([...this.#tilesets].map(([id, entry]) => [id, entry.inspect()])),
      splatBudget: this.#splatBudget,
      splats: Object.fromEntries([...this.#splats].map(([id, entry]) => [id, entry.inspect()]))
    };
  }

  on<E extends keyof SceneRendererEvents>(event: E, callback: SceneRendererEvents[E]): Unsubscribe {
    return this.#emitter.on(event, callback);
  }

  [Symbol.dispose](): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#unsubscribeBudget?.();
    if (this.#attached) {
      this.#attached = false;
      this.#budgetSource?.shown(false);
    }
    for (const entry of this.#tilesets.values()) {
      entry[Symbol.dispose]();
    }
    this.#tilesets.clear();
    for (const entry of this.#splats.values()) {
      entry[Symbol.dispose]();
    }
    this.#splats.clear();
    for (const model of this.#models.values()) {
      model[Symbol.dispose]();
    }
    this.#models.clear();
    this.#marker[Symbol.dispose]();
    this.#pointer[Symbol.dispose]();
    this.#uploader[Symbol.dispose]();
    this.#dropRenderer();
    this.#emitter.events = {};
  }

  // 画帧之外结算这一轮：一个微任务里只做一次，等库改完瓦片的状态
  #settleLater(): void {
    if (this.#settleQueued || this.#disposed) {
      return;
    }
    this.#settleQueued = true;
    queueMicrotask(() => {
      this.#settleQueued = false;
      if (!this.#disposed) {
        this.#activity.sweep();
      }
    });
  }

  #requestFrame(): void {
    this.#framePending = true;
    this.#surface?.requestRepaint();
  }

  #releaseBudgetLock(): void {
    this.#scale.release();
    this.#distanceBudget.release();
  }

  // 这一帧所有瓦片集更新完了：先由距离优先自适应保护收紧远景，仍超载再按软水位交由全局 ErrorScale 放宽
  #adjustErrorScale(drawn: readonly TilesetEntry[], surface: SceneSurface): void {
    const now = performance.now();
    const elapsedMs = this.#lastFrameAt === 0 ? FRAME_MS : now - this.#lastFrameAt;
    this.#lastFrameAt = now;
    this.#frames++;
    let pose: BudgetPose | null = null;
    let refused = 0;
    let pinnedBytes = 0;
    let pendingBytes = 0;
    let culledBytes = 0;
    let usedTiles = 0;
    let culledCount = 0;
    let loading = 0;
    for (const entry of drawn) {
      culledCount += entry.culled;
      loading += entry.loading;
      const demand = entry.demand();
      refused += demand.refused;
      pinnedBytes += demand.pinnedBytes;
      pendingBytes += demand.pendingBytes;
      culledBytes += demand.culledBytes;
      usedTiles += demand.usedTiles;
      pose ??= entry.pose();
    }
    this.#refused = refused;
    this.#pinnedBytes = pinnedBytes;
    this.#pendingBytes = pendingBytes;
    this.#culledBytes = culledBytes;
    if (!pose) {
      this.#steady = true;
      return;
    }
    const { cachedBytes } = this.#cache as unknown as { readonly cachedBytes: number };
    const distanceChanging = this.#distanceBudget.update(
      { refused, cachedBytes, pinnedBytes, loading, culled: culledCount },
      pose,
      elapsedMs
    );
    // 远景衰减已饱和且已固定字节达 88% 同时总需求超过缓存上限时，提前让全局 ErrorScale 温和介入，
    // 留出 12% 缓存空位供 loadAncestors=false 的更粗父级替换块顺利入场
    const softHeadroomBreached =
      pinnedBytes >= this.#cacheLimitBytes * SOFT_HEADROOM_RATIO &&
      this.#distanceBudget.saturated &&
      (pinnedBytes + pendingBytes > this.#cacheLimitBytes || (pendingBytes === 0 && loading > 0));
    const effectiveRefused = refused > 0 ? refused : softHeadroomBreached ? 1 : 0;
    const motion = this.#scale.update(
      { refused: effectiveRefused, cachedBytes, pinnedBytes, pendingBytes, usedTiles },
      pose,
      elapsedMs
    );
    // 有没请求的瓦片或远景衰减仍在调整时要再画一帧：相机停下以后没有别的理由再画，它们就永远不会被请求
    this.#steady = motion === 'steady' && culledCount === 0 && !distanceChanging;
    if (!this.#steady) {
      surface.requestRepaint();
    }
    for (const entry of this.#tilesets.values()) {
      entry.setErrorScale(this.#scale.value);
    }
  }

  // 抬高的瓦片集、隔离的泼溅还在时才算：被移除以后照常画其他内容
  #activeLift(): SceneLift | null {
    const lift = this.#lift;
    return lift && (this.#tilesets.has(lift.modelId) || this.#splats.has(lift.modelId)) ? lift : null;
  }

  // 抬高（含隔离）的模型画在真实高度以上多少米：抬高量加上它贴地的平移；没有抬高时为 0
  #liftShift(): number {
    const lift = this.#activeLift();
    return lift ? lift.meters + this.offsetOf(lift.modelId) : 0;
  }

  // 丢掉 WebGLRenderer：它跟踪的 GPU 资源随之作废，下次画时重新上传；内容（瓦片、泼溅、模型）保留。
  // 泼溅库的绘制对象绑定在渲染器上，一起丢掉
  #dropRenderer(): void {
    for (const entry of this.#splats.values()) {
      entry.setRenderer(null);
    }
    this.#webgl?.dispose();
    this.#webgl = null;
  }

  #loadSplatLibrary(): Promise<SplatLibrary> {
    this.#splatLibrary ??= import('gaussian-splat-lite').catch((error: unknown) => {
      this.#splatLibrary = null;
      throw error;
    });
    return this.#splatLibrary;
  }

  // 同一个 ID 已经有一份：加载已中止、只是还没清理的直接释放，否则是重复加
  #releaseAbortedSplat(id: string): void {
    const previous = this.#splats.get(id);
    if (!previous) {
      return;
    }
    if (!this.#loadingSplats.get(previous)?.aborted) {
      throw new Error(`高斯泼溅 ${id} 已经加过`);
    }
    this.#splats.delete(id);
    this.#activity.forget(id);
    previous[Symbol.dispose]();
    this.#shareSplatBudget();
  }

  // 显示着、读到索引的泼溅的范围（ADR 0149）
  #splatClipBoxes(): ClipBox[] {
    return [...this.#splats.values()].flatMap(entry => entry.clipBox() ?? []);
  }

  // 泼溅加上、移除、显示变了：交给每个瓦片集，要求裁剪、范围重叠的在盒子里不画
  #clipTilesets(): void {
    const boxes = this.#splatClipBoxes();
    for (const entry of this.#tilesets.values()) {
      entry.setClipBoxes(boxes);
    }
    this.#surface?.requestRepaint();
  }

  // 总预算按份平分：多加一份不会让总的高斯个数翻倍。隔离一份泼溅时别的不画、预算设成 1、放掉数据（render 里），
  // 都放掉（或者等到上限）以后隔离的那份拿全部预算，之前仍按平分（splatShares，ADR 0156 R.5）。返回是否还在等
  #shareSplatBudget(): boolean {
    const lifted = this.#activeLift()?.modelId;
    const isolated = lifted !== undefined && this.#splats.has(lifted) ? lifted : null;
    if (isolated === null) {
      this.#isolatedSince = null;
    } else {
      this.#isolatedSince ??= performance.now();
    }
    const { budgets, waiting } = splatShares({
      total: this.#splatBudget,
      ids: [...this.#splats.keys()],
      isolated,
      holding: new Set(isolated === null ? [] : [...this.#splats].filter(([, entry]) => entry.holding).map(([id]) => id)),
      waited: this.#isolatedSince === null ? 0 : performance.now() - this.#isolatedSince
    });
    for (const [id, entry] of this.#splats) {
      entry.setBudget(budgets.get(id) ?? 1);
    }
    return waiting;
  }

  #assertAlive(): void {
    if (this.#disposed) {
      throw new Error('三维渲染器已释放');
    }
  }
}
