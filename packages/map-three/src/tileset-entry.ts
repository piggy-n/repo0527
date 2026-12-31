import {
  type AnchorMatrices,
  fromEcef,
  type PreparedTileset,
  type SceneFrame,
  type SceneSurface,
  type TileOutcome,
  type TilesetOptions,
  type TilesetSphere
} from '@mx/map-core';
import { abortReason } from '@mx/utils';
import type { DownloadPriorityQueue, LRUCache, PriorityQueue } from '3d-tiles-renderer';
import {
  Box3,
  Group,
  type Intersection,
  type Material,
  Matrix4,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  Plane,
  type Raycaster,
  Scene,
  Sphere,
  Vector3
} from 'three';
import type { BudgetPose } from './error-scale';
import type { FrameMath } from './frame';
import { createSunLights, type FogUniform, TilesetMaterials } from './lighting';
import { LocalFrame } from './local-frame';
import type { ProgressiveTile } from './progressive-traversal';
import { ProgressiveTilesRenderer } from './progressive-tiles-renderer';
import { type CullWindow, RequestCull } from './request-cull';
import { type AsyncSemaphore, type TileInternals, TileLoadPlugin } from './tile-load-plugin';
import { TILE_UNLOADED, tileOutcome, trackTileRequests } from './tile-tracking';
import type { TileUploader } from './tile-uploader';

export interface TilesetEntryEvents {
  /** 瓦片的内容加载失败 */
  readonly failed: (error: unknown) => void;
  /** 显示后视野里的首批瓦片都到了（不在视野里时第一帧就到） */
  readonly initial: () => void;
  /** 有新内容要画 */
  readonly repaint: () => void;
}

export interface TilesetEntryOptions {
  readonly prepared: PreparedTileset;
  readonly options: TilesetOptions;
  /** 所有瓦片集共用的缓存 */
  readonly cache: LRUCache;
  /** 所有瓦片集共用的下载队列（跨模型按中心距离统一排序，单源并发贴合 HTTP/1.1） */
  readonly downloadQueue: DownloadPriorityQueue;
  /** 所有瓦片集共用的解析队列 */
  readonly parseQueue: PriorityQueue;
  /** CPU 解析并发信号量（与 GPU 分帧上传队列解耦） */
  readonly parseSemaphore: AsyncSemaphore;
  /** 当前远景动态 SSE 衰减系数（基础值 + 自适应保护加码） */
  readonly getDynamicSseFactor: () => number;
  readonly math: FrameMath;
  /** 渲染器共用的头灯远处压暗开关 */
  readonly fog: FogUniform;
  /** 所有瓦片集共用的上传队列 */
  readonly uploader: TileUploader;
  /** 相机在这个窗口里走的路达到瓦片直径就不请求（'auto' 按实测的加载时间）；null 时动着也请求 */
  readonly requestCullWindow: CullWindow | null;
  /** 瓦片记完字节以后释放内存里的贴图（ADR 0155 第 5 节） */
  readonly releaseImages: boolean;
  /** 贴地的竖直平移（米，ADR 0170）：整个瓦片集画在真实高度加上它的地方，不变 */
  readonly offset?: number;
  readonly events: TilesetEntryEvents;
  /**
   * 一块瓦片真正排进了下载队列，或者因为相机动着暂缓请求（ADR 0162）：probe 按瓦片现在的状态给出结果（到了、失败、取消），
   * 还在路上、还在暂缓时为 null
   */
  readonly onRequest?: (tile: object, probe: () => TileOutcome | null) => void;
}

/**
 * 裁剪盒（ADR 0149）：盒子的局部系（原点在盒子中心，轴和盒子的边平行）到真实位置的地心坐标，三个方向的半边长（米），
 * 和泼溅画在真实位置以上多少米（贴地的平移，ADR 0170）
 */
export interface ClipBox {
  readonly toEcef: Matrix4;
  readonly half: Vector3;
  readonly shift: number;
}

/** 渐进绘制时的渲染通道选择 */
export type TilesetRenderPass = 'all' | 'primary' | 'fallback';

// 盒子六个面的平面（盒子的局部系）：法线朝外，盒子里面在每个平面的负侧
const BOX_FACES = [
  [1, 0, 0, 'x'],
  [-1, 0, 0, 'x'],
  [0, 1, 0, 'y'],
  [0, -1, 0, 'y'],
  [0, 0, 1, 'z'],
  [0, 0, -1, 'z']
] as const;

/** 一个瓦片集这一帧对缓存的需求 */
export interface TilesetDemand {
  readonly refused: number;
  /** 在用的瓦片的字节 */
  readonly pinnedBytes: number;
  /** 还要加载的瓦片的估计字节 */
  readonly pendingBytes: number;
  /** 其中因为相机走得快没有请求的 */
  readonly culledBytes: number;
  readonly usedTiles: number;
}

/**
 * 这一帧显示的瓦片按细不细分（块数）：屏幕误差和清单的上限比，不算放宽的倍数。
 * 停下后 relaxed、waiting 都是 0 才是按规则整级清楚；finest 是数据里没有更细的了。
 * 只分 REPLACE 的瓦片：ADD 的和子节点一起显示，显示它不等于在等子节点，单独计数
 */
export interface DisplayedDetail {
  /** 屏幕误差不超过上限 */
  readonly sharp: number;
  /** 超过上限、不超过放宽后的上限：放宽了才停在这一级 */
  readonly relaxed: number;
  /** 超过放宽后的上限：要更细的一级，还没到（在下载、没请求、被拒绝），这一块先顶着 */
  readonly waiting: number;
  /** 超过上限、没有子节点 */
  readonly finest: number;
  /** ADD 的瓦片，不分 */
  readonly additive: number;
}

/** 一层完成的瓦片：层（根是 0）、完成的次数（淘汰后又加载的再算一次）、平均字节 */
export interface TileLevelSize {
  readonly depth: number;
  readonly loads: number;
  readonly averageBytes: number;
}

/** 一个瓦片集的读数 */
export interface TilesetEntryInspection {
  readonly show: boolean;
  readonly errorTarget: number;
  /** 这一帧显示的瓦片数 */
  readonly visible: number;
  readonly detail: DisplayedDetail;
  /** 每一层瓦片的实际大小，由浅到深：估计还要加载的字节用的就是它，不够 3 块的层不估计 */
  readonly levels: readonly TileLevelSize[];
  /** 累计：瓦片加载完成、被卸载、加载失败的次数 */
  readonly loaded: number;
  readonly unloaded: number;
  readonly failed: number;
  /** 这一帧因为相机走得快没有请求的瓦片数 */
  readonly culled: number;
  /** 动着不请求的窗口（秒）；动着也请求时为 null */
  readonly cullWindow: number | null;
  /** 现在：等下载和下载中的、解析中的瓦片数 */
  readonly downloading: number;
  readonly parsing: number;
  /** 这一帧在用的瓦片数，和其中视野外的 */
  readonly used: number;
  readonly usedOutOfView: number;
  /** 正在被高斯泼溅的范围裁剪（ADR 0149） */
  readonly clipped: boolean;
}

// 库的这些字段运行时有、类型声明里没有
interface TilesInternals {
  readonly usedSet: Set<TileInternals>;
  readonly visibleTiles: Set<TileInternals>;
  readonly loadingTiles: Set<TileInternals>;
  queueTileForDownload(tile: TileInternals): void;
  requestTileContents(tile: TileInternals): unknown;
  readonly stats: {
    readonly refused: number;
    readonly queued: number;
    readonly downloading: number;
    readonly parsing: number;
    readonly visible: number;
  };
}

/** 拾取到的点：经纬度、真实的椭球高（抬高时已减回去）和到相机的距离（米） */
export interface TilesetHit {
  readonly distance: number;
  readonly lngLatHeight: [number, number, number];
}

// 屏幕误差上限的默认值；清单可以按模型改（docs/config/3dt-manifest.md）
const ERROR_TARGET = 8;
// 一层完成这么多块瓦片才估计这一层的大小：一块特别大的瓦片不能让需求一下子超过上限，放宽了就收不回来
const MIN_SIZE_SAMPLES = 3;

// 命中的面用的材质；多材质的网格按面的材质序号取
function hitMaterial({ object, face }: Intersection): Material | undefined {
  const { material } = object as Mesh;
  return Array.isArray(material) ? material[face?.materialIndex ?? 0] : material;
}

// 半透明的表面不算：隔着玻璃点到的是后面
const opaque = (hit: Intersection) => hitMaterial(hit)?.transparent !== true;

// 判断射线命中是否来自兜底粗模通道（TilesRenderer 会将所属瓦片写在每个对象的 userData.tile 上）
function isFallbackHit(object: Object3D, fallbackGroup: Object3D): boolean {
  let current: Object3D | null = object;
  while (current) {
    const tile = (current.userData as { readonly tile?: ProgressiveTile }).tile;
    if (tile) {
      return Boolean(tile.traversal.isFallback);
    }
    if (current === fallbackGroup) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/** 按单次包围体拾取结果筛除透明与裁剪面，优先取主通道精块，未命中时回退粗模底托 */
export function selectTilesetHit(
  hits: readonly Intersection[],
  fallbackGroup: Object3D,
  isClipped: (point: Vector3) => boolean
): Intersection | undefined {
  const validHits = hits.filter(item => opaque(item) && !isClipped(item.point));
  return validHits.find(item => !isFallbackHit(item.object, fallbackGroup)) ?? validHits[0];
}

// 去掉仅给渲染器做目录安全校验用的 baseDirectory，确保序列化给 3d-tiles-renderer 的根 JSON 符合规范
function serializePrepared(prepared: PreparedTileset): string {
  const { baseDirectory: _, ...clean } = prepared;
  return JSON.stringify(clean);
}

/**
 * 一个 3D Tiles 瓦片集（ADR 0147 第 5 节、ADR 0200）：一个 ProgressiveTilesRenderer，局部系锚在包围球的球心；
 * 每帧先遍历出待下载块，再由渲染器跨模型统一按中心距离提交，最后按主/兜底通道绘制到共用的 GL 上下文里
 */
export class TilesetEntry implements Disposable {
  readonly tiles: ProgressiveTilesRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera();
  readonly #math: FrameMath;
  readonly #events: TilesetEntryEvents;
  readonly #root = new Group();
  readonly #materials: TilesetMaterials;
  readonly #clip = new Matrix4();
  readonly #url: string;
  #options: TilesetOptions;
  // 所有瓦片集共用的放宽倍数，乘在各自的屏幕误差上限上
  #errorScale = 1;
  // 最近一次选瓦片时用的屏幕误差上限：倍数在这一帧画完后才改，读数要和选瓦片时的比
  #selectedWith = ERROR_TARGET;
  #frame: LocalFrame | null = null;
  #anchor: AnchorMatrices | null = null;
  #initial = false;
  // 最近一帧画了：拾取只看画出来的
  #drawn = false;
  // 抬高量（米，ADR 0147 第 4 节）和贴地的平移（ADR 0170）：局部系里沿 y 移动两者之和，拾取的命中点减回去
  #lift = 0;
  readonly offset: number;
  readonly #cache: LRUCache;
  // 最近一次更新以来还算着"在用"：共用的缓存淘汰不掉，不画的瓦片集要解除
  #pinned = false;
  // 每一层完成的瓦片的总字节和块数，估计还要加载的字节用
  readonly #sizeByDepth = new Map<number, { bytes: number; count: number }>();
  // 样本够了的最深一层：排不进队的瓦片不知道是哪一层，按它估计
  #deepestSized = -1;
  #loaded = 0;
  #unloaded = 0;
  #failed = 0;
  // 加载好、还没卸载的瓦片：上下文丢了以后要它们重新下载
  readonly #loadedTiles = new Set<TileInternals>();
  readonly #uploader: TileUploader;
  readonly #releaseImages: boolean;
  readonly #requestCull: RequestCull | null;
  // 这一帧因为相机走得快没有请求的瓦片
  readonly #culled = new Set<TileInternals>();
  // 相机动着时请求的瓦片和请求的时刻：能画了以后算加载要多久
  readonly #requestedAt = new WeakMap<TileInternals, number>();
  readonly #sphere = new Sphere();
  // 裁剪平面（这个瓦片集的场景坐标，跟着泼溅贴地的平移）：所有材质共用这个数组，原地改；空的时候不裁
  readonly #clipPlanes: Plane[] = [];
  // 渲染器给的显示着的泼溅的范围：只用第一个和这个瓦片集重叠的
  #clipBoxes: readonly ClipBox[] = [];
  // 根索引的包围球（地心坐标）：判断和裁剪盒是否重叠
  #ecefSphere: Sphere | null = null;

  constructor({
    prepared,
    options,
    cache,
    downloadQueue,
    parseQueue,
    parseSemaphore,
    getDynamicSseFactor,
    math,
    fog,
    uploader,
    requestCullWindow,
    releaseImages,
    offset = 0,
    events,
    onRequest
  }: TilesetEntryOptions) {
    this.offset = offset;
    this.#requestCull = requestCullWindow === null ? null : new RequestCull(requestCullWindow);
    this.#cache = cache;
    this.#uploader = uploader;
    this.#releaseImages = releaseImages;
    this.#math = math;
    this.#events = events;
    this.#options = options;
    this.#materials = new TilesetMaterials(fog, this.#clipPlanes);
    // 根索引里内容都是绝对地址，用 Blob 地址交给瓦片库，读到根索引后释放；外部子索引按需流式加载
    this.#url = URL.createObjectURL(new Blob([serializePrepared(prepared)], { type: 'application/json' }));
    const tiles = new ProgressiveTilesRenderer(this.#url, getDynamicSseFactor);
    tiles.lruCache = cache;
    tiles.downloadQueue = downloadQueue;
    tiles.parseQueue = parseQueue;
    // 渐进单块即显（ADR 0200）：不再强行拉取全部视外兄弟和全部中间祖先，由轻量化冷启动粗底托补齐上下文
    tiles.loadAncestors = false;
    tiles.loadSiblings = false;
    tiles.errorTarget = this.#errorTarget();
    tiles.registerPlugin(
      new TileLoadPlugin({
        uploader,
        cache,
        parseSemaphore,
        baseDirectory: prepared.baseDirectory,
        onReady: tile => this.#onTileReady(tile)
      })
    );
    // 库没有按瓦片决定要不要请求的接口：选瓦片时调用的这个方法是唯一的入口。版本锁定，浏览器测试用真实的库验证
    const internals = tiles as unknown as TilesInternals;
    const queue = internals.queueTileForDownload.bind(tiles);
    internals.queueTileForDownload = tile => {
      if (this.#cullsRequest(tile)) {
        this.#culled.add(tile);
        // 动着暂缓请求的块也算这一轮（ADR 0162）：停下就请求，飞过去、拖动时模型算加载中
        onRequest?.(tile, this.#probe(tile));
      } else {
        this.#noteRequest(tile);
        queue(tile);
      }
    };
    // 真正开始请求的块记进这一轮（ADR 0162）
    if (onRequest) {
      trackTileRequests(internals, tile => onRequest(tile, this.#probe(tile)));
    }
    tiles.setCamera(this.camera);
    tiles.setResolution(this.camera, 1, 1);
    // 库在记完这块瓦片的字节（缓存的记账）以后才派发 load-model：这时才能释放内存里的贴图
    tiles.addEventListener('load-model', ({ scene, tile }) => {
      const loadedTile = tile as unknown as TileInternals;
      this.#materials.adopt(scene, this.#options.lighting);
      this.#loaded++;
      this.#loadedTiles.add(loadedTile);
      this.#rememberSize(loadedTile);
      if (this.#releaseImages) {
        this.#uploader.release(scene);
      }
    });
    tiles.addEventListener('dispose-model', ({ scene, tile }) => {
      this.#materials.release(scene);
      this.#unloaded++;
      this.#loadedTiles.delete(tile as unknown as TileInternals);
    });
    tiles.addEventListener('load-error', ({ tile, error }) => {
      if (tile) {
        this.#failed++;
        events.failed(error);
      }
    });
    tiles.addEventListener('needs-update', () => events.repaint());
    this.tiles = tiles;
    this.#root.matrixAutoUpdate = false;
    this.#root.add(tiles.group, tiles.fallbackGroup);
    this.scene.add(this.#root, ...createSunLights());
  }

  /** 这一帧是否有主清晰通道内容可画 */
  get hasPrimary(): boolean {
    return this.tiles.hasPrimary;
  }

  /** 这一帧是否有粗模兜底通道内容可画 */
  get hasFallback(): boolean {
    return this.tiles.hasFallback;
  }

  /** 切换双通道绘制时的可见组：稳态无兜底时直接走 all 单遍绘制 */
  setRenderPass(pass: TilesetRenderPass): void {
    this.tiles.group.visible = pass !== 'fallback';
    this.tiles.fallbackGroup.visible = pass === 'fallback';
  }

  /** 读入根索引：锚点放在包围球的球心，给出包围球；signal 中止时以它的原因结束 */
  load(signal: AbortSignal): Promise<TilesetSphere> {
    const { tiles } = this;
    return new Promise<TilesetSphere>((resolve, reject) => {
      const cleanup = () => {
        tiles.removeEventListener('load-root-tileset', onRoot);
        tiles.removeEventListener('load-error', onError);
        signal.removeEventListener('abort', onAbort);
        URL.revokeObjectURL(this.#url);
      };
      const onRoot = () => {
        cleanup();
        const sphere = new Sphere();
        if (!tiles.getBoundingSphere(sphere)) {
          reject(new Error('瓦片集的根节点没有包围体'));
          return;
        }
        this.#frame = LocalFrame.fromEcefCenter(sphere.center);
        this.#ecefSphere = sphere;
        this.#placeRoot();
        this.#placeClip();
        const { x, y, z } = sphere.center;
        resolve({ center: this.#frame.anchor, height: fromEcef([x, y, z])[2], radius: sphere.radius });
      };
      const onError = ({ tile, error }: { tile: unknown; error: Error }) => {
        if (tile === null) {
          cleanup();
          reject(error);
        }
      };
      const onAbort = () => {
        cleanup();
        reject(abortReason(signal));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      tiles.addEventListener('load-root-tileset', onRoot);
      tiles.addEventListener('load-error', onError);
      signal.addEventListener('abort', onAbort);
      // 第一次更新时开始读根索引，此时还没有相机，不选瓦片
      tiles.update();
    });
  }

  setOptions(options: TilesetOptions): void {
    if (options.lighting !== this.#options.lighting) {
      // 同时覆盖主通道 group 和兜底通道 fallbackGroup 里的已加载瓦片
      this.#materials.apply(this.#root, options.lighting);
    }
    this.#options = options;
    this.tiles.errorTarget = this.#errorTarget();
    this.#placeClip();
  }

  /** 显示着的高斯泼溅的范围（ADR 0149）：选项要求裁剪、和这个瓦片集重叠时裁掉第一个重叠的盒子里面的部分 */
  setClipBoxes(boxes: readonly ClipBox[]): void {
    this.#clipBoxes = boxes;
    this.#placeClip();
  }

  /** 抬高 meters 米（ADR 0147 第 4 节）：0 时恢复 */
  setLift(meters: number): void {
    if (meters !== this.#lift) {
      this.#lift = meters;
      this.#placeRoot();
      this.#placeClip();
    }
  }

  /**
   * 根节点包围体最低处的真实椭球高（米）；根索引还没读到时为 null。包围盒（球时是按地心坐标轴的外接盒）的角点
   * 和包围球的最低点都不会高于模型，取两者里高的那个：苏州站的根节点是半径 335 米的球，外接盒的角点要低两百多米
   */
  lowestHeight(): number | null {
    const box = new Box3();
    const matrix = new Matrix4();
    const sphere = new Sphere();
    // 包围盒、包围球和变换都在瓦片库的坐标系里，也就是地心坐标
    if (!this.#frame || !this.tiles.getOrientedBoundingBox(box, matrix) || !this.tiles.getBoundingSphere(sphere)) {
      return null;
    }
    const { center } = sphere;
    const sphereLowest = fromEcef([center.x, center.y, center.z])[2] - sphere.radius;
    let boxLowest = Number.POSITIVE_INFINITY;
    const corner = new Vector3();
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          corner.set(x, y, z).applyMatrix4(matrix);
          boxLowest = Math.min(boxLowest, fromEcef([corner.x, corner.y, corner.z])[2]);
        }
      }
    }
    return Math.max(sphereLowest, boxLowest);
  }

  /** 这一帧不画（抬高别的瓦片集期间）：也拾取不到 */
  skipFrame(): void {
    this.#drawn = false;
    this.#culled.clear();
    this.#releaseUsed();
  }

  /**
   * 上下文丢了以后：释放过内存里贴图的瓦片不能再上传，从缓存里拿掉（库卸载它们、记成没请求），恢复后重新下载。
   * 不释放贴图时不用：恢复后的渲染器从内存里重新上传
   */
  discardContent(): void {
    if (!this.#releaseImages) {
      return;
    }
    // 卸载时 dispose-model 把它从集合里删掉：Set 边遍历边删照样走完
    for (const tile of this.#loadedTiles) {
      this.#cache.remove(tile);
    }
  }

  /** 屏幕误差放宽 scale 倍 */
  setErrorScale(scale: number): void {
    this.#errorScale = scale;
    this.tiles.errorTarget = this.#errorTarget();
  }

  /** 这一帧对缓存的需求：最近一次 finishTraversal 之后读 */
  demand(): TilesetDemand {
    const { usedSet, loadingTiles, stats } = this.tiles as unknown as TilesInternals;
    let pinnedBytes = 0;
    for (const tile of usedSet) {
      // 跳过因更粗父节点尚未加载而临时保底的旧子块，避免与正在加载的父节点重复记账
      if (!tile.traversal.isHoldover) {
        pinnedBytes += this.#cache.getMemoryUsage(tile);
      }
    }
    // 缓存满的时候排不进队的瓦片不知道是哪些，按最深一层算
    let pendingBytes = stats.refused * this.#sizeAt(this.#deepestSized);
    for (const tile of loadingTiles) {
      // 已经不要了、但还在下载的不算：它们不占需求，算上的话放宽以后需求也不降，会一直放宽到它们下载完。
      // 淘汰后重新请求的也不算：库排队时就把它原来的字节记进了缓存，已经算在 pinnedBytes 里
      if (tile.internal.hasRenderableContent && usedSet.has(tile) && this.#cache.getMemoryUsage(tile) === 0) {
        pendingBytes += this.#sizeAt(tile.internal.depth);
      }
    }
    // 没有请求的也算：这一路还是要它们。不算的话动着的时候需求总是很低，一路收紧，停下时要从最细的一层开始放宽
    let culledBytes = 0;
    for (const tile of this.#culled) {
      if (tile.internal.hasRenderableContent) {
        culledBytes += this.#sizeAt(tile.internal.depth);
      }
    }
    return {
      refused: stats.refused,
      pinnedBytes,
      pendingBytes: pendingBytes + culledBytes,
      culledBytes,
      usedTiles: usedSet.size
    };
  }

  /** 这一帧因为相机走得快没有请求的瓦片数：不是 0 时要再画一帧，相机停下才请求得到 */
  get culled(): number {
    return this.#culled.size;
  }

  /** 现在正在下载、解析、等待上传的瓦片数：请求被取消时不一定还有下一帧，要现读 */
  get loading(): number {
    const { queued, downloading, parsing } = (this.tiles as unknown as TilesInternals).stats;
    return queued + downloading + parsing;
  }

  /** 最近一帧的相机：地心坐标，离地高度取局部系的 y */
  pose(): BudgetPose | null {
    const frame = this.#frame;
    if (!frame) {
      return null;
    }
    const position = new Vector3().copy(this.camera.position).applyMatrix4(frame.toEcef);
    const direction = this.camera.getWorldDirection(new Vector3()).transformDirection(frame.toEcef);
    return {
      position: [position.x, position.y, position.z],
      direction: [direction.x, direction.y, direction.z],
      height: this.camera.position.y
    };
  }

  inspect(): TilesetEntryInspection {
    const { stats, usedSet } = this.tiles as unknown as TilesInternals;
    let usedOutOfView = 0;
    for (const tile of usedSet) {
      if (!tile.traversal.inFrustum) {
        usedOutOfView++;
      }
    }
    return {
      show: this.#options.show,
      errorTarget: this.tiles.errorTarget,
      // 不画的瓦片集不再更新：库的统计停在之前
      visible: this.#drawn ? stats.visible : 0,
      detail: this.#displayedDetail(),
      levels: [...this.#sizeByDepth]
        .toSorted(([a], [b]) => a - b)
        .map(([depth, { bytes, count }]) => ({ depth, loads: count, averageBytes: bytes / count })),
      loaded: this.#loaded,
      unloaded: this.#unloaded,
      failed: this.#failed,
      culled: this.#culled.size,
      cullWindow: this.#requestCull?.windowSeconds ?? null,
      downloading: stats.queued + stats.downloading,
      parsing: stats.parsing,
      used: usedSet.size,
      usedOutOfView,
      clipped: this.#clipPlanes.length > 0
    };
  }

  /**
   * 两段式帧准备的第一段：换算相机并执行非阻塞遍历，返回本帧待下载块给渲染器跨模型统一排序提交；
   * 不显示、根索引没到、在地球背面时返回 null
   */
  prepareTraversal(frame: SceneFrame, surface: SceneSurface, width: number, height: number): ProgressiveTile[] | null {
    this.#drawn = false;
    // 不画的时候没有暂缓的块：暂缓的只在选瓦片时记下
    this.#culled.clear();
    const localFrame = this.#frame;
    if (!this.#options.show || !localFrame) {
      this.#releaseUsed();
      return null;
    }
    this.#anchor ??= surface.anchor(...localFrame.anchor);
    if (this.#math.behindGlobe(frame, this.#anchor)) {
      this.#releaseUsed();
      return null;
    }
    this.#math.syncCamera(this.camera, this.#math.clipMatrix(frame, this.#anchor, this.#clip), frame);
    this.scene.updateMatrixWorld(true);
    this.tiles.setResolution(this.camera, width, height);
    this.#updateRequestCull();
    this.#selectedWith = this.tiles.errorTarget;
    const deferred = this.tiles.traverseOnly();
    this.#pinned = true;
    this.#drawn = true;
    return deferred;
  }

  /** 两段式帧准备的第二段：向共享 LRU 提交跨模型排序后的单块瓦片 */
  commitTile(tile: ProgressiveTile): boolean {
    return this.tiles.commitTile(tile);
  }

  /** 两段式帧准备的第三段：提交结束后调度淘汰，并在此刻判断首批瓦片是否到位 */
  finishTraversal(): void {
    this.tiles.finishUpdate();
    // 还有没请求的瓦片时库的进度也是 1：要等它们都到了才算；必须在 commitTile 排完本帧请求后再判
    if (!this.#initial && this.tiles.root && this.tiles.loadProgress === 1 && this.#culled.size === 0) {
      this.#initial = true;
      this.#events.initial();
    }
  }

  /**
   * 按最近一帧的投影拾取：射线由裁剪矩阵的逆直接算出近处、远处两点（ndc 是画布上的点），不用拆出的相机位置。
   * 渐进加载期间优先拾取主通道精块，未命中时回退拾取兜底粗模
   */
  pick(raycaster: Raycaster, ndc: readonly [number, number]): TilesetHit | null {
    const localFrame = this.#frame;
    if (!this.#drawn || !localFrame) {
      return null;
    }
    const { origin, direction } = raycaster.ray;
    origin.set(ndc[0], ndc[1], -1).unproject(this.camera);
    direction.set(ndc[0], ndc[1], 1).unproject(this.camera).sub(origin).normalize();
    // 裁掉的部分画不出来，也不该拾取到；TilesGroup.raycast 一次包围体遍历同时覆盖主通道与兜底通道的活跃瓦片，
    // 按所属瓦片归属优先取主通道精块，未命中时再回退到粗模底托
    const hit = selectTilesetHit(
      raycaster.intersectObject(this.tiles.group, true),
      this.tiles.fallbackGroup,
      point => this.#isClipped(point)
    );
    if (!hit) {
      return null;
    }
    // 命中点在抬高、贴地平移后的局部系里：减回去才是真实的位置
    const real = hit.point.clone().setY(hit.point.y - this.#shift());
    return { distance: hit.distance, lngLatHeight: localFrame.toLngLatHeight(real) };
  }

  [Symbol.dispose](): void {
    URL.revokeObjectURL(this.#url);
    this.tiles.dispose();
    this.#materials.dispose();
  }

  // 按选项、重叠重算裁剪平面：盒子的局部系 → 地心坐标 → 这个瓦片集的局部系，再按泼溅画在哪里竖直平移（ADR 0170）
  #placeClip(): void {
    const planes = this.#clipPlanes;
    const frame = this.#frame;
    const box = this.#options.clippedBySplats ? this.#clipBoxes.find(item => this.#overlaps(item)) : undefined;
    planes.length = 0;
    if (!box || !frame) {
      return;
    }
    const matrix = new Matrix4().makeTranslation(0, box.shift, 0).multiply(frame.fromEcef).multiply(box.toEcef);
    for (const [x, y, z, axis] of BOX_FACES) {
      planes.push(new Plane(new Vector3(x, y, z), -box.half[axis]).applyMatrix4(matrix));
    }
  }

  // 画出来的包围球和盒子相交：球心换到盒子的局部系（z 向上），按两者贴地的平移之差挪动，离盒子最近的点不超过半径
  #overlaps({ toEcef, half, shift }: ClipBox): boolean {
    const sphere = this.#ecefSphere;
    if (!sphere) {
      return false;
    }
    const center = sphere.center.clone().applyMatrix4(toEcef.clone().invert());
    center.z += this.offset - shift;
    const nearest = center.clone().clamp(half.clone().negate(), half);
    return nearest.distanceTo(center) <= sphere.radius;
  }

  #isClipped(point: Vector3): boolean {
    const planes = this.#clipPlanes;
    return planes.length > 0 && planes.every(plane => plane.distanceToPoint(point) < 0);
  }

  #updateRequestCull(): void {
    this.#culled.clear();
    const pose = this.#requestCull ? this.pose() : null;
    if (pose) {
      this.#requestCull?.update(pose.position, performance.now());
    }
  }

  // 动着时请求的记下时刻。停着时请求的不算：停下时看到的一次全请求，排队很长，不代表动着的时候要等多久
  #noteRequest(tile: TileInternals): void {
    if (!this.#requestCull || tile.internal.loadingState !== TILE_UNLOADED) {
      return;
    }
    if (this.#requestCull.moving) {
      this.#requestedAt.set(tile, performance.now());
    } else {
      this.#requestedAt.delete(tile);
    }
  }

  // 这一轮里一块的结果：还在暂缓（这一帧又因为相机动着没请求）时还在等；回到"没请求"、也不再暂缓的是不要了，算取消
  #probe(tile: TileInternals): () => TileOutcome | null {
    return () => {
      const { loadingState } = tile.internal;
      return loadingState === TILE_UNLOADED && this.#culled.has(tile) ? null : tileOutcome(loadingState);
    };
  }

  #onTileReady(tile: TileInternals): void {
    const requestedAt = this.#requestedAt.get(tile);
    if (requestedAt !== undefined) {
      this.#requestedAt.delete(tile);
      this.#requestCull?.recordLoad(performance.now() - requestedAt);
    }
  }

  // 只拦还没开始的有内容瓦片；外部子索引不拦（但仍受中心距离队列排序），加快树展开
  #cullsRequest(tile: TileInternals): boolean {
    if (!this.#requestCull || tile.internal.loadingState !== TILE_UNLOADED || tile.internal.hasUnrenderableContent) {
      return false;
    }
    tile.engineData.boundingVolume.getSphere(this.#sphere);
    return this.#requestCull.culls(this.#sphere.radius);
  }

  // 不再更新的瓦片集不会自己解除"在用"：所有瓦片集共用一个缓存，不解除的话它占的字节别的瓦片集永远用不上
  #releaseUsed(): void {
    if (!this.#pinned) {
      return;
    }
    this.#pinned = false;
    const { usedSet } = this.tiles as unknown as TilesInternals;
    for (const tile of usedSet) {
      this.#cache.markUnused(tile);
    }
    usedSet.clear();
  }

  #rememberSize(tile: TileInternals): void {
    const { depth } = tile.internal;
    const size = this.#sizeByDepth.get(depth) ?? { bytes: 0, count: 0 };
    size.bytes += this.#cache.getMemoryUsage(tile);
    size.count++;
    this.#sizeByDepth.set(depth, size);
    if (size.count >= MIN_SIZE_SAMPLES) {
      this.#deepestSized = Math.max(this.#deepestSized, depth);
    }
  }

  // 这一层一块瓦片的估计大小；样本不够时不估计
  #sizeAt(depth: number): number {
    const size = this.#sizeByDepth.get(depth);
    return size && size.count >= MIN_SIZE_SAMPLES ? size.bytes / size.count : 0;
  }

  #errorTarget(): number {
    return (this.#options.maximumScreenSpaceError ?? ERROR_TARGET) * this.#errorScale;
  }

  // 只在读数时算，不在每帧里：兜底通道里的粗模一律记为 waiting，其余按屏幕误差和清单上限分
  #displayedDetail(): DisplayedDetail {
    const detail = { sharp: 0, relaxed: 0, waiting: 0, finest: 0, additive: 0 };
    if (!this.#drawn) {
      return detail;
    }
    const { visibleTiles } = this.tiles as unknown as TilesInternals;
    const base = this.#options.maximumScreenSpaceError ?? ERROR_TARGET;
    const errorTarget = this.#selectedWith;
    for (const tile of visibleTiles) {
      if (tile.traversal.isFallback) {
        detail.waiting++;
        continue;
      }
      const { error } = tile.traversal;
      // ADD 的不管细不细都显示，子节点在视野外、被优化跳过时也什么都不等：看不出是不是在等
      if (tile.refine === 'ADD') {
        detail.additive++;
      } else if (error <= base) {
        detail.sharp++;
      } else if (tile.children.length === 0) {
        detail.finest++;
      } else if (error <= errorTarget) {
        detail.relaxed++;
      } else {
        detail.waiting++;
      }
    }
    return detail;
  }

  // 地心坐标到局部系，再沿局部系的 y 移动抬高量和贴地的平移
  #placeRoot(): void {
    const frame = this.#frame;
    if (!frame) {
      return;
    }
    this.#root.matrix.makeTranslation(0, this.#shift(), 0).multiply(frame.fromEcef);
    this.#root.matrixWorldNeedsUpdate = true;
  }

  // 画在真实高度以上多少米
  #shift(): number {
    return this.#lift + this.offset;
  }
}
