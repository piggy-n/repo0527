import type { Unsubscribe } from '../events';
import type { PreparedTileset } from '../scene/prepare-tileset';
import type { SceneActivities } from '../scene/scene-activity';
import type { SplatOptions, SplatSource } from '../scene/splat-sync';
import type { TilesetSphere } from '../scene/tileset-camera';
import type { TilesetOptions } from '../scene/tileset-sync';
import type { LngLat, PickOptions, ScreenPoint } from '../view/view-input';

// MapLibre 引擎的三维渲染器和 MapLibre 适配器之间的窄接口（ADR 0147 第 5 节）：
// 适配器持有 custom layer 的外壳，每帧把矩阵、投影过渡值和 GL 上下文交给渲染器；渲染器（@mx/map-three）不碰 MapLibre

/** 4×4 矩阵，列主序 */
export type Matrix4Array = ArrayLike<number>;

/** 局部系（x 东、y 上、z 南，米，原点在锚点的椭球面上）到 MapLibre 两种投影的世界坐标 */
export interface AnchorMatrices {
  /** 墨卡托世界（0～1） */
  readonly mercator: Matrix4Array;
  /** 地球投影的单位球 */
  readonly globe: Matrix4Array;
}

/** 外壳挂上时交给渲染器的：共用的 GL 上下文和画布、请求重画、锚点矩阵 */
export interface SceneSurface {
  readonly gl: WebGL2RenderingContext;
  readonly canvas: HTMLCanvasElement;
  requestRepaint(): void;
  /** 东、北按 WGS84 椭球算比例，竖直方向和 MapLibre 的高度比例一致 */
  anchor(lng: number, lat: number): AnchorMatrices;
}

/** 每一帧的投影：来自 MapLibre 的 defaultProjectionData 和 projectionMatrix */
export interface SceneFrame {
  /** 世界坐标到裁剪空间；地球投影时是单位球的 */
  readonly mainMatrix: Matrix4Array;
  /** 过渡段里墨卡托一侧的矩阵 */
  readonly fallbackMatrix: Matrix4Array;
  /** 只有透视投影，不含相机位姿 */
  readonly projectionMatrix: Matrix4Array;
  /** 0 是墨卡托，1 是地球；中间是过渡段，要按 mix(墨卡托, 地球, t) 在裁剪空间插值 */
  readonly transition: number;
  /** 地球背面的裁剪面（单位球坐标） */
  readonly clippingPlane: readonly [number, number, number, number];
}

/**
 * 渲染器报告的事件：瓦片失败、显示后首批瓦片到位、高斯泼溅的数据加载失败；
 * activitychange 是这一轮的加载有变化（每块瓦片都可能通知一次，使用方自己决定多久读一次 activity，ADR 0162）
 */
export interface SceneRendererEvents {
  tilesetfailed: (id: string, error: unknown) => void;
  tilesetinitial: (id: string) => void;
  splatfailed: (id: string, error: unknown) => void;
  activitychange: () => void;
}

/** 拾取到的模型表面：真实的经纬度和椭球高 */
export interface ScenePick {
  readonly lngLat: LngLat;
  readonly height: number;
}

/**
 * 抬高（ADR 0147 第 4 节）：MapLibre 把相机限制在 0 米以上，漫游地下的瓦片集时把它抬高 meters 米。
 * 抬高期间只画这一份模型，画之前用 backdrop 清屏，盖住二维和天空。漫游泼溅时同样只画它（隔离，ADR 0156 R.5），
 * 泼溅不抬高、meters 是 0，这份拿全部泼溅预算。modelId 是瓦片集或泼溅的 ID（两者共用一个空间）
 */
export interface SceneLift {
  readonly modelId: string;
  readonly meters: number;
  /** CSS 颜色 */
  readonly backdrop: string;
}

/** 点击移动的落点：真实的经纬度和椭球高（脚下的地板） */
export interface SceneMarker {
  readonly lngLat: LngLat;
  readonly height: number;
}

/**
 * 三维渲染器（ADR 0147 第 2、5 节）：一个 WebGLRenderer 和 MapLibre 共用 GL 上下文；内容（瓦片集）和 GPU 资源分开，
 * 撤下层、上下文丢失时内容都保留
 */
export interface SceneRenderer extends Disposable {
  /** 每个瓦片集、高斯泼溅这一轮的加载（ADR 0162）：没有变化时是同一个对象，变化时发 activitychange；移除的不再有 */
  readonly activity: SceneActivities;
  /** 外壳加到地图上（onAdd）：同一个上下文再次挂上时复用之前的渲染器和 GPU 资源 */
  attach(surface: SceneSurface): void;
  /** 外壳从地图撤下（onRemove）：不再画，内容和 GPU 资源保留 */
  detach(): void;
  /** GL 上下文丢失：丢掉渲染器和 GPU 资源，内容（瓦片集、模型）保留；恢复后再次 attach 时重新上传（内存里没留贴图的瓦片重新下载） */
  loseContext(): void;
  /** MapLibre 每帧在绘制图层之前调用 */
  prerender(): void;
  render(frame: SceneFrame): void;
  /** MapLibre 画完一帧（地图的 render 事件）：渲染器在回调外改过的 GL 状态要作废 */
  endFrame(): void;
  /**
   * 建好瓦片集并加进场景，给出包围球（真实高度）；signal 中止时销毁建好的瓦片集、以中止的原因结束。
   * offset 是贴地的竖直平移（米，下沉为负，ADR 0170），整个瓦片集画在真实高度加上它的地方，加上以后不变
   */
  addTileset(
    id: string,
    tileset: PreparedTileset,
    options: TilesetOptions,
    signal: AbortSignal,
    offset?: number
  ): Promise<TilesetSphere>;
  updateTileset(id: string, options: TilesetOptions): void;
  removeTileset(id: string): void;
  /**
   * 加一份 LCC2 高斯泼溅（ADR 0149）：读索引、按摆放放进场景，给出包围球（真实高度）；数据随相机流式加载。
   * signal 中止时释放建好的、以中止的原因结束；offset 同瓦片集
   */
  addSplat(
    id: string,
    source: SplatSource,
    options: SplatOptions,
    signal: AbortSignal,
    offset?: number
  ): Promise<TilesetSphere>;
  updateSplat(id: string, options: SplatOptions): void;
  removeSplat(id: string): void;
  /**
   * 按最近一帧的相机拾取画出的模型（瓦片集和高斯泼溅），跳过半透明的表面（隔着玻璃点到的是后面）；
   * 结果是真实的高度（减回贴地的平移和抬高量）。没有打到、还没画过时为 null；悬停时不打高斯泼溅（ADR 0149）
   */
  pick(point: ScreenPoint, options?: PickOptions): ScenePick | null;
  /**
   * 按最近一帧的相机投影真实的位置；还没画过、在相机背后时为 null。抬高（含隔离）期间加上抬高的那个模型的抬高量
   * 和贴地平移，其余时候不加（不知道这个位置属于哪个模型）
   */
  project(lngLat: LngLat, height: number): ScreenPoint | null;
  /** 抬高一个瓦片集，null 时恢复；没有这个瓦片集时不抬高 */
  setLift(lift: SceneLift | null): void;
  /** 瓦片集根节点包围盒最低处的真实椭球高（米）；没有这个瓦片集、根索引还没读到时为 null */
  lowestHeight(id: string): number | null;
  /** 瓦片集或高斯泼溅加上时给的贴地平移（米，ADR 0170）；没有这个模型时为 0 */
  offsetOf(id: string): number;
  /** 头灯按距离压暗远处：步行时打开 */
  setInteriorFog(enabled: boolean): void;
  /** 点击移动的落点光环；null 撤掉 */
  setMarker(marker: SceneMarker | null): void;
  /** 步行时悬停的落点圈；null 撤掉 */
  setPointer(marker: SceneMarker | null): void;
  on<E extends keyof SceneRendererEvents>(event: E, callback: SceneRendererEvents[E]): Unsubscribe;
}

/** 三维的预算（ADR 0155 第 1 节、ADR 0200）：瓦片缓存淘汰到、到它不再加载（字节），每帧提前上传（字节，null 不提前上传），泼溅的总预算（高斯个数），以及可选的远景动态屏幕误差衰减系数 */
export interface SceneBudget {
  readonly cacheBytes: number;
  readonly cacheLimitBytes: number;
  readonly uploadBytesPerFrame: number | null;
  readonly splatBudget: number;
  readonly dynamicSseFactor?: number;
}

/**
 * app 交给渲染器的预算来源（ADR 0155 第 6 节）：档位的判断、降档和崩溃标记都在 app，渲染器只按它给的预算做，不读配置
 */
export interface SceneBudgetSource {
  /** 第一次挂到地图上时调用：按 WebGL 报的显卡名字定下这个会话的档位，给出预算 */
  resolve(renderer: string): SceneBudget;
  /** 预算变了（丢上下文降档、用户恢复画质）时通知；返回取消订阅 */
  subscribe(listener: (budget: SceneBudget) => void): Unsubscribe;
  /** GL 上下文丢了：降一档，经 subscribe 通知 */
  contextLost(): void;
  /** 三维挂上、撤下（切二维、离开地图页）：崩溃标记跟着记、删 */
  shown(shown: boolean): void;
}

/** 创建渲染器；不给预算来源时用渲染器自己的默认值（标准档） */
export type CreateSceneRenderer = (budget?: SceneBudgetSource) => SceneRenderer;

/** 加载三维模块后给出创建渲染器的函数：由 map-vue 动态导入 @mx/map-three（ADR 0147 第 5 节） */
export type SceneRendererLoader = () => Promise<CreateSceneRenderer>;
