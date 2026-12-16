import type { CameraState } from '../camera/camera-model';
import type { Unsubscribe } from '../events';
import type { LngLat } from '../view/view-input';
import { ModelEvents } from '../model-events';
import type { Navigation } from './nav/nav-build';
import type { NavPoint } from './nav/nav-grid';
import { WALK_VIEWS, type WalkView } from './nav/walker';
import { EYE_HEIGHT } from './route-path';

/** 瓦片集的光照：地面上的按太阳，地下、室内用以相机为光源的头灯（ADR 0081 第 3 节） */
export type TilesetLighting = 'sun' | 'headlight';

/**
 * 贴地的参照（ADR 0170）：模型里一处地面的经纬度和真实椭球高，口径和摆放、路线相同。视图把整个模型竖直平移，
 * 让这一处落到引擎的表面上：没有地形时是 0 米，有地形时是这个经纬度的地形高度。平移只在渲染里，拾取、漫游对外仍是真实高度
 */
export interface GroundPoint {
  readonly lng: number;
  readonly lat: number;
  readonly height: number;
}

/** 两个贴地参照是否相同（都没有也算相同） */
export const sameGround = (a: GroundPoint | undefined, b: GroundPoint | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.lng === b.lng && a.lat === b.lat && a.height === b.height);

/** 一个 3D Tiles 瓦片集（ADR 0081 第 2 节） */
export interface TilesetLayer {
  readonly id: string;
  /** tileset.json 的绝对地址：整理索引时按它解析相对的引用 */
  readonly url: string;
  readonly show: boolean;
  /** 同组的只显示一个（白膜的各种效果）：换显示的那个时，旧的留到新的首批瓦片到位 */
  readonly group?: string;
  readonly lighting: TilesetLighting;
  /** 这个瓦片集的屏幕误差上限（像素，正数），不写用引擎的默认值（8）；放不下的模型按模型调大，显存按每级 4 倍算 */
  readonly maximumScreenSpaceError?: number;
  /**
   * 显示着的高斯泼溅的范围里不画这个瓦片集（ADR 0149）：同一处的倾斜摄影和 LCC2 表面几乎重合，一起画会互相穿插，
   * 进到 LCC2 里面时倾斜模型的表面像盖子一样挡住。只在范围重叠时生效，泼溅卸载、隐藏后恢复；不能画泼溅的引擎忽略
   */
  readonly clippedBySplats?: boolean;
  /** 贴地（ADR 0170）：不写时按真实高度摆；变了重新加载 */
  readonly ground?: GroundPoint;
  /** 失败后重试时加 1，视图看到新的值就重新加载 */
  readonly attempt: number;
}

/**
 * LCC2 的摆放（ADR 0149 第 3 节）：数据的局部系（网格的东、北、上，Z 向上，米）的原点和朝向，由配准算好写进清单；
 * 不用数据自带的 offset
 */
export interface SplatPlacement {
  readonly lng: number;
  readonly lat: number;
  /** 原点的椭球高（米），口径和其他模型相同 */
  readonly height: number;
  /** 局部 x 轴从正东逆时针转的角度（度），包括子午线收敛角 */
  readonly heading: number;
}

/** 一份 LCC2 高斯泼溅（ADR 0149）：只有能力声明支持的引擎（maplibre）画，其他引擎忽略 */
export interface SplatLayer {
  readonly id: string;
  /** .lcc2 索引的绝对地址：数据文件按它解析相对的路径 */
  readonly url: string;
  readonly show: boolean;
  readonly placement: SplatPlacement;
  /** 贴地（ADR 0170）：不写时按真实高度摆；变了重新加载。同一处配准过的模型要用同一个点 */
  readonly ground?: GroundPoint;
  /** 失败后重试时加 1，视图看到新的值就重新加载 */
  readonly attempt: number;
}

/** 地下空间（ADR 0081 第 6 节）：漫游时 MapLibre 引擎抬高这个瓦片集，期间隐藏全部二维图层（ADR 0147 第 4 节） */
export interface UndergroundView {
  readonly tilesetId: string;
  /** 地表的不透明度，0～1；原来给 Cesium 引擎的地表用，现在没有视图读（ADR 0153） */
  readonly surfaceOpacity: number;
}

/**
 * 路线上的一点：脚下地板的 [经度, 纬度, 椭球高]，视点在它上面一个眼高；矮的地方（泼溅的矮墓道，ADR 0156 第 3 节）
 * 第 4 个值是视点在地板以上的米数，比眼高低
 */
export type RoutePoint =
  | readonly [lng: number, lat: number, floor: number]
  | readonly [lng: number, lat: number, floor: number, eye: number];

/** 路线漫游（ADR 0083 第 2 节）：拥有者持有意图，视图逐帧推进并报告进度 */
export interface RouteRoam {
  readonly kind: 'route';
  /** 这一次漫游：换路线时换一个 */
  readonly id: string;
  readonly path: readonly RoutePoint[];
  readonly playing: boolean;
  /** 米/秒，和步行用同一种单位（ADR 0097 第 4 节） */
  readonly speed: number;
  /** 重新开始时加 1，视图回到起点 */
  readonly run: number;
}

/** 清单里步行的出生点：脚下地板的经纬度、椭球高，朝向（度，正北为 0、顺时针） */
export interface WalkSpawnPoint {
  readonly lng: number;
  readonly lat: number;
  readonly height: number;
  readonly heading: number;
}

/**
 * 步行漫游（ADR 0086 第 2 节）：拥有者建好导航网格交给会话，视图选出生点、接管键鼠逐帧行走；
 * 回到出生点、脱困是一次性的命令，写成计数，加 1 就做一次
 */
export interface WalkRoam {
  readonly kind: 'walk';
  /** 这一次步行：每次开始换一个 */
  readonly id: string;
  /** 建好后不再修改 */
  readonly navigation: Navigation;
  readonly spawn: WalkSpawnPoint | null;
  /** 步行速度，米/秒 */
  readonly speed: number;
  readonly respawn: number;
  readonly unstuck: number;
  /** 完整地图打开时暂停：不响应键鼠（ADR 0087） */
  readonly paused: boolean;
  /** 在完整地图上双击的瞬移：count 每次加 1，闪切到 spot（导航网格的局部系） */
  readonly teleport: { readonly count: number; readonly spot: NavPoint } | null;
  /** 人称（ADR 0090）：随时可以换，相机沿弹簧臂滑出、收回 */
  readonly view: WalkView;
  /** 第三人称的人物模型（glTF 的绝对地址）：第一次换到第三人称时才加载 */
  readonly avatar: string;
}

export type SceneRoam = RouteRoam | WalkRoam;

/** 三维独有的内容；二维视图不读 */
export interface SceneContent {
  readonly tilesets: readonly TilesetLayer[];
  /** 高斯泼溅（ADR 0149）；没有时不写。ID 和瓦片集共用一个空间，状态都在 SceneStatus 里 */
  readonly splats?: readonly SplatLayer[];
  readonly underground: UndergroundView | null;
  /**
   * 漫游这份泼溅时只画它（隔离，ADR 0156 R.5）：MapLibre 引擎接管期间隐藏全部二维图层、用底色清屏，这份拿全部泼溅预算；
   * 别的模型由拥有者设成不显示。不能和 underground 同时有；没有时不写
   */
  readonly isolatedSplat?: string;
  /** 没有漫游时不写 */
  readonly roam?: SceneRoam;
}

/** 视图报告的路线漫游进度：属于哪一次漫游、第几遍，走过的和总的长度（米） */
export interface RouteRoamStatus {
  readonly kind: 'route';
  readonly id: string;
  readonly run: number;
  readonly distance: number;
  readonly total: number;
  readonly finished: boolean;
}

/** 步行的阶段：飞进站内、行走中、附近找不到能站的地方（failed） */
export type WalkPhase = 'entering' | 'walking' | 'failed';

/**
 * 步行中的提示：没点到能站的地面（not-standable）、落点被挡住（hidden）、点击移动途中受阻（blocked）、
 * 当前位置开阔不用脱困（open）、附近没有开阔的地面（no-open-ground）、第三人称的人物模型加载失败（avatar-failed，ADR 0090）
 */
export type WalkNotice = 'not-standable' | 'hidden' | 'blocked' | 'open' | 'no-open-ground' | 'avatar-failed';

/** 步行中的人（导航网格的局部系）：位置和脚下的地板、朝向（局部偏航，弧度）、水平视场角（弧度）、点击移动的落点 */
export interface WalkPlayer {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly yaw: number;
  readonly hfov: number;
  readonly target: { readonly x: number; readonly y: number } | null;
}

/**
 * 视图报告的步行状态；notices 每来一条提示加 1，同样的提示再来一次也能看出来；
 * player 是人现在的位置和朝向，进到站内以后每帧变了就报告（小地图用，ADR 0087）；view 是视图正在用的人称（状态栏用）
 */
export interface WalkRoamStatus {
  readonly kind: 'walk';
  readonly id: string;
  readonly phase: WalkPhase;
  readonly view: WalkView;
  readonly notice: WalkNotice | null;
  readonly notices: number;
  readonly player: WalkPlayer | null;
}

export type RoamStatus = RouteRoamStatus | WalkRoamStatus;

/** 加好的模型：让整个模型进入画布的相机，包围球心的经纬度（模型的名称标在这里） */
export interface ModelFraming {
  readonly camera: CameraState;
  readonly center: LngLat;
}

/** 视图报告的瓦片集（或高斯泼溅）状态；就绪后带上让整个模型进入画布的相机和包围球心 */
export type TilesetStatus =
  | { readonly state: 'loading' }
  | ({ readonly state: 'ready' } & ModelFraming)
  | { readonly state: 'failed'; readonly error: unknown };

/** 按瓦片集、高斯泼溅的 ID 的状态；每次变化换一个新的 Map */
export type SceneStatus = ReadonlyMap<string, TilesetStatus>;

export const NO_SCENE_STATUS: SceneStatus = new Map();

export const EMPTY_SCENE_CONTENT: SceneContent = Object.freeze({ tilesets: Object.freeze([]), underground: null });

interface SceneContentModelEvents {
  change: (content: SceneContent) => void;
}

const isCount = (value: number) => Number.isInteger(value) && value >= 0;

function validateWalk({ id, spawn, speed, respawn, unstuck, teleport, view, avatar }: WalkRoam): void {
  if (!(speed > 0 && Number.isFinite(speed))) {
    throw new Error(`步行 ${id} 的速度不是正数：${speed}`);
  }
  if (!isCount(respawn) || !isCount(unstuck)) {
    throw new Error(`步行 ${id} 的回到出生点、脱困次数不是非负整数`);
  }
  if (spawn && ![spawn.lng, spawn.lat, spawn.height, spawn.heading].every(Number.isFinite)) {
    throw new Error(`步行 ${id} 的出生点有不是数的坐标`);
  }
  if (teleport) {
    const { count, spot } = teleport;
    if (!isCount(count) || ![spot.x, spot.y, spot.floor].every(Number.isFinite)) {
      throw new Error(`步行 ${id} 的瞬移次数不是非负整数，或者位置有不是数的坐标`);
    }
  }
  if (!WALK_VIEWS.includes(view)) {
    throw new Error(`步行 ${id} 的人称不对：${view}`);
  }
  if (!URL.canParse(avatar)) {
    throw new Error(`步行 ${id} 的人物模型地址不是绝对地址：${avatar}`);
  }
}

function validateRoam(roam: SceneRoam): void {
  if (roam.kind === 'walk') {
    validateWalk(roam);
    return;
  }
  const { id, path, speed, run } = roam;
  if (path.length < 2) {
    throw new Error(`漫游 ${id} 的路线少于两个点`);
  }
  if (!path.every(point => (point.length === 3 || point.length === 4) && point.every(Number.isFinite))) {
    throw new Error(`漫游 ${id} 的路线有不是数的坐标`);
  }
  if (!path.every(([, , , eye = EYE_HEIGHT]) => eye > 0 && eye <= EYE_HEIGHT)) {
    throw new Error(`漫游 ${id} 的路线有眼高不在 0～${EYE_HEIGHT} 米之间的点`);
  }
  if (!(speed > 0 && Number.isFinite(speed))) {
    throw new Error(`漫游 ${id} 的速度不是正数：${speed}`);
  }
  if (!isCount(run)) {
    throw new Error(`漫游 ${id} 的遍数不是非负整数：${run}`);
  }
}

function validateGround(what: string, ground: GroundPoint | undefined): void {
  if (ground && (![ground.lng, ground.lat, ground.height].every(Number.isFinite) || Math.abs(ground.lat) > 90)) {
    throw new Error(`${what} 的贴地参照有不是数的值，或者纬度超出范围`);
  }
}

function validateSplat({ id, url, attempt, placement, ground }: SplatLayer): void {
  if (!URL.canParse(url)) {
    throw new Error(`高斯泼溅 ${id} 的地址不是绝对地址：${url}`);
  }
  if (!isCount(attempt)) {
    throw new Error(`高斯泼溅 ${id} 的重试次数不是非负整数：${attempt}`);
  }
  const { lng, lat, height, heading } = placement;
  if (![lng, lat, height, heading].every(Number.isFinite) || Math.abs(lat) > 90) {
    throw new Error(`高斯泼溅 ${id} 的摆放有不是数的值，或者纬度超出范围`);
  }
  validateGround(`高斯泼溅 ${id}`, ground);
}

function validate({ tilesets, splats = [], underground, isolatedSplat, roam }: SceneContent): void {
  const ids = new Set<string>();
  for (const { id, url, attempt, maximumScreenSpaceError: screenError, ground } of tilesets) {
    if (ids.has(id)) {
      throw new Error(`瓦片集 ID 重复：${id}`);
    }
    ids.add(id);
    if (!URL.canParse(url)) {
      throw new Error(`瓦片集 ${id} 的地址不是绝对地址：${url}`);
    }
    if (!isCount(attempt)) {
      throw new Error(`瓦片集 ${id} 的重试次数不是非负整数：${attempt}`);
    }
    if (screenError !== undefined && !(Number.isFinite(screenError) && screenError > 0)) {
      throw new Error(`瓦片集 ${id} 的屏幕误差不是正数：${screenError}`);
    }
    validateGround(`瓦片集 ${id}`, ground);
  }
  // 地下空间只能是瓦片集：先查它，再把泼溅的 ID 加进来查重复
  if (underground && !ids.has(underground.tilesetId)) {
    throw new Error(`钻地的瓦片集不存在：${underground.tilesetId}`);
  }
  for (const splat of splats) {
    if (ids.has(splat.id)) {
      throw new Error(`三维模型 ID 重复：${splat.id}`);
    }
    ids.add(splat.id);
    validateSplat(splat);
  }
  if (underground) {
    const { surfaceOpacity } = underground;
    if (!(surfaceOpacity >= 0 && surfaceOpacity <= 1)) {
      throw new Error(`地表不透明度不在 0～1 之间：${surfaceOpacity}`);
    }
  }
  if (isolatedSplat !== undefined) {
    if (!splats.some(({ id }) => id === isolatedSplat)) {
      throw new Error(`隔离的泼溅不存在：${isolatedSplat}`);
    }
    if (underground) {
      throw new Error('隔离泼溅时不能同时有地下空间');
    }
  }
  if (roam) {
    validateRoam(roam);
  }
}

/**
 * 会话的三维内容（ADR 0081 第 2 节）：整体替换，每次替换修订号加 1，同一轮事件循环里的替换合并成一次通知；
 * 不合法时抛错，状态不变
 */
export class SceneContentModel implements Disposable {
  readonly #events = new ModelEvents<SceneContentModelEvents>('SceneContentModel');
  #current = EMPTY_SCENE_CONTENT;
  #revision = 0;
  #notified = 0;
  #flushScheduled = false;

  get current(): SceneContent {
    return this.#current;
  }

  /** 每次替换加 1 */
  get revision(): number {
    return this.#revision;
  }

  /** 换成这份内容；同一个对象不算变化 */
  set(content: SceneContent): void {
    this.#events.assertAlive();
    if (content === this.#current) {
      return;
    }
    validate(content);
    this.#current = content;
    this.#revision++;
    if (!this.#flushScheduled) {
      this.#flushScheduled = true;
      queueMicrotask(() => this.#flush());
    }
  }

  on<E extends keyof SceneContentModelEvents>(event: E, callback: SceneContentModelEvents[E]): Unsubscribe {
    return this.#events.on(event, callback);
  }

  [Symbol.dispose](): void {
    this.#events[Symbol.dispose]();
  }

  #flush(): void {
    this.#flushScheduled = false;
    if (this.#events.disposed || this.#notified === this.#revision) {
      return;
    }
    this.#notified = this.#revision;
    this.#events.emit('change', this.#current);
  }
}
