import {
  type NavBuildProgress,
  type Navigation,
  type NavPoint,
  type RoamStatus,
  type RouteRoamStatus,
  RoutePath,
  type SceneActivity,
  type SceneContent,
  type StyleGroup,
  type TilesetStatus,
  type WalkNotice,
  type WalkPlayer,
  type WalkRoamStatus,
  type WalkView,
  WALK_VIEWS
} from '@mx/map-core';
import type { CameraOperation, MapContext } from '@mx/map-vue';
import {
  computed,
  type ComputedRef,
  type MaybeRefOrGetter,
  onScopeDispose,
  type ShallowRef,
  shallowReadonly,
  shallowRef,
  toValue,
  watch
} from 'vue';
import {
  checkLabelStylePatch,
  type LabelColorField,
  type LabelStyle,
  normalizeColor
} from '@/shared/map/label-style';
import type { PreferenceScope } from '@/shared/storage/preference-scope';
import { usePreference } from '@/shared/storage/use-preference';
import type { SceneModel } from '../catalog';
import { type IndoorMap, indoorMapOf } from '../indoor-map/indoor-map';
import {
  type ModelLabelOverride,
  type ModelLabelPreview,
  modelLabelsGroup,
  type ModelLabelTarget,
  nextModelLabelOverride,
  resolveModelLabel
} from '../model-labels';
import {
  restoredSceneModels,
  type StoredSceneModels,
  storedSceneModelsSchema,
  toStoredSceneModels
} from '../scene-models-preference';
import { type RouteTrack, routePlayer, trackPoints } from '../indoor-map/route-track';
import {
  buildFraction,
  type LoadNavigation,
  loadNavigation as defaultLoadNavigation,
  type LoadSplatNavigation,
  loadSplatNavigation as defaultLoadSplatNavigation
} from '../navigation';
import {
  currentEffect,
  currentTilesetId,
  DEFAULT_ROAM_SPEED,
  deriveSceneContent,
  loadStateOf,
  type ModelLoadState,
  ROAM_SPEEDS,
  type RoamChoice,
  type RouteChoice,
  type SceneModelsState,
  tilesetIdOf,
  walkAvatarUrl,
  type WalkChoice
} from '../scene-content';

/**
 * 拥有者用到的上下文：引擎不支持高斯泼溅时（sceneCapabilities.splats）目录里不列出这类模型（ADR 0149）；
 * 二维里加入的模型只进列表，不飞过去、不能定位（ADR 0157）
 */
export type SceneModelsContext = Pick<
  MapContext,
  | 'sceneStatus'
  | 'sceneActivity'
  | 'roamStatus'
  | 'runCameraOperation'
  | 'beginCameraOperation'
  | 'sceneCapabilities'
  | 'dimension'
>;

/** 漫游的方式：步行或路线，同一次漫游里在面板上切换（ADR 0097 第 2 节） */
export type RoamMode = 'walk' | 'route';

/** 路线漫游的阶段：停在起点、播放中、暂停、到了终点 */
export type RoutePhase = 'ready' | 'playing' | 'paused' | 'finished';

/**
 * 步行的阶段（ADR 0086 第 5 节）：分析站内空间（建导航网格，progress 是 0～1）、飞进站内、行走中；
 * 失败分两种：导航网格建不出来（可以重试）、附近找不到能站的地方
 */
export type WalkStage =
  | { readonly kind: 'preparing'; readonly progress: number }
  | { readonly kind: 'entering' }
  | { readonly kind: 'walking' }
  | { readonly kind: 'failed'; readonly reason: 'build' | 'spawn' };

/** 步行中最近的一条提示；count 每来一条加 1，同样的提示再来一次也能看出来 */
export interface WalkNoticeState {
  readonly notice: WalkNotice;
  readonly count: number;
}

export interface SceneModelsOptions {
  /** 建导航网格；默认读索引、下载瓦片、在 Worker 里构建，测试时换掉 */
  readonly loadNavigation?: LoadNavigation;
  /** 建高斯泼溅的导航网格（ADR 0156）；默认读 LCC2 索引、下载碰撞网格、在 Worker 里构建，测试时换掉 */
  readonly loadSplatNavigation?: LoadSplatNavigation;
  /** 第三人称的人物模型的绝对地址；默认随应用部署的 Cesium Man */
  readonly avatarUrl?: string;
  /** 偏好范围：给了就按账号记住加入的模型、显隐和白膜的效果（ADR 0167）；开发页不传 */
  readonly preferences?: PreferenceScope | null;
  /** 贴地（ADR 0170）：清单写了地面点的模型平移到引擎表面上；现状底图始终给 true（ADR 0193），不给时不贴地 */
  readonly groundClamp?: boolean;
}

export interface SceneModels {
  /** 目录：清单还没到、失败时为空；引擎不支持的种类（能力声明 splats 为 false 时的高斯泼溅）不在里面 */
  readonly models: ComputedRef<readonly SceneModel[]>;
  /** 清单已经到了：区分"还没有目录"和"目录是空的" */
  readonly hasCatalog: ComputedRef<boolean>;
  /** 清单到了，记下的模型也合并进来了（ADR 0167）：这之后 added 里没有的就是没有加入，不是还没恢复 */
  readonly restored: ComputedRef<boolean>;
  /** 加入当前地图的模型（ADR 0157）：当前图层里的先后，新加入的在最前，按账号记住（ADR 0167）；三维里加入即加载 */
  readonly added: Readonly<ShallowRef<readonly string[]>>;
  /** 隐藏的模型：三维内容里不显示，数据留着，再显示时不重新下载 */
  readonly hidden: Readonly<ShallowRef<ReadonlySet<string>>>;
  /** 模型当前显示的瓦片集的状态；没加入、还没有报告时是 loading */
  readonly stateOf: (id: string) => ModelLoadState;
  /**
   * 模型当前显示的瓦片集读完索引以后这一轮的加载（ADR 0162）：瓦片集按块数，高斯泼溅只有当前视角细节的比例；
   * 没加入、二维里、还没有请求过时为 null
   */
  readonly activityOf: (id: string) => SceneActivity | null;
  readonly effectOf: (id: string) => string;
  /**
   * 加入当前地图：没加入过的整批放在最前，批内保持给出的先后；已经加入的不动。三维里等第一个新加入的就绪后飞过去，
   * 不看已经加入了几个；二维里只进列表，切到三维时也不飞
   */
  readonly add: (ids: readonly string[]) => void;
  /** 移出当前地图：换过的效果、重试次数、导航网格一起忘掉，在它里面的漫游一并结束；不动相机 */
  readonly remove: (ids: readonly string[]) => void;
  /** 显示、隐藏已加入的模型；隐藏时放弃飞向它，在它里面的漫游一并结束 */
  readonly setVisible: (id: string, visible: boolean) => void;
  /** 在已加入的模型里移到 to：只改列表的先后，遮挡按模型在空间里的位置。to 超出范围时抛错 */
  readonly moveModel: (id: string, to: number) => void;
  readonly setEffect: (id: string, effectId: string) => void;
  /**
   * 一次新的相机操作：飞到模型，还没就绪时等就绪后飞（失败了就等重试）；地下的模型也只是飞过去，没有单独的钻地
   * （ADR 0097 第 5 节）。只在三维里、显示着的模型能定位
   */
  readonly locate: (id: string) => void;
  /** 失败的瓦片集重新加载 */
  readonly retry: (id: string) => void;
  /** 正在进行的漫游：路线（ADR 0083）或步行（ADR 0086）；漫游地下的模型时在地下空间（ADR 0097 第 5 节） */
  readonly roam: Readonly<ShallowRef<RoamChoice | null>>;
  /**
   * 当前图层里的"漫游"（ADR 0097 第 1 节、0157）：清单里有出生点的从步行开始，否则停在上次走的（没走过就是第一条）路线的起点；
   * 只有加载完成、有出生点或路线的模型能开始
   */
  readonly startRoam: (id: string) => void;
  /** 漫游面板上换方式：同一个模型，速度不变；换回路线时接着上次的路线。没在漫游、模型没有这种方式时抛错 */
  readonly setRoamMode: (mode: RoamMode) => void;
  /** 漫游的速度（米/秒，ADR 0097 第 4 节）：步行和路线共用，在几次漫游之间沿用；没在漫游、不是档位时抛错 */
  readonly setSpeed: (speed: number) => void;
  /** 这一次（路线是这一遍）漫游的状态；视图还没报告时为 null */
  readonly roamStatus: ComputedRef<RoamStatus | null>;
  /** 路线漫游的阶段；没在路线漫游时为 null */
  readonly routePhase: ComputedRef<RoutePhase | null>;
  /**
   * 开始一条路线：一次新的相机操作，停在起点；之后有别的定位就退出。只有加载完成的模型能开始；
   * 室内和高斯泼溅的模型同时建导航网格，建好后有小地图（ADR 0097 第 6 节、0156），路线不等它
   */
  readonly startRoute: (id: string, routeId: string) => void;
  /** 开始、继续；到了终点从头再走一遍 */
  readonly playRoute: () => void;
  readonly pauseRoute: () => void;
  /** 步行的阶段；没在步行时为 null */
  readonly walkStage: ComputedRef<WalkStage | null>;
  readonly walkNotice: ComputedRef<WalkNoticeState | null>;
  /**
   * 开始步行：一次新的相机操作，导航网格没建过就先建（建好的按模型留着），建好后交给会话；之后有别的定位就退出。
   * 只有加载完成、清单里有出生点的模型能开始
   */
  readonly startWalk: (id: string) => void;
  /** 导航网格建不出来时重新建 */
  readonly retryWalk: () => void;
  /** 换人称（ADR 0090）：在几次步行之间沿用 */
  readonly setWalkView: (view: WalkView) => void;
  readonly respawnWalk: () => void;
  readonly unstuckWalk: () => void;
  /** 漫游模型的室内地图（ADR 0087）：导航网格建好以后才有，步行和路线都有 */
  readonly indoorMap: ComputedRef<IndoorMap | null>;
  /**
   * 地图上的人：步行时是视图报告的位置和朝向（进到站内以后才有）；路线漫游时按走过的米数从路线上取（导航网格建好以后才有）
   */
  readonly roamPlayer: ComputedRef<WalkPlayer | null>;
  /** 路线漫游时画在地图上的路线；导航网格建好以后才有 */
  readonly routeTrack: ComputedRef<RouteTrack | null>;
  /** 完整地图打开着：步行暂停；路线暂停，关上时打开前在播放就接着播放 */
  readonly mapOpen: ComputedRef<boolean>;
  readonly openMap: () => void;
  readonly closeMap: () => void;
  /** 在完整地图上双击：闪切到 spot（导航网格的局部系），关掉完整地图；只有步行能瞬移 */
  readonly teleportWalk: (spot: NavPoint) => void;
  /** 结束漫游（还在建的导航网格一并中止），地下的模型同时回到地面 */
  readonly exitRoam: () => void;
  /** 绑定给会话的推导函数（ADR 0081 第 2 节） */
  readonly deriveContent: () => SceneContent;
  /** 模型的名称开着（ADR 0194）：加入时开着，关掉的按账号记住 */
  readonly labeledOf: (id: string) => boolean;
  /** 开关已加入的模型的名称 */
  readonly setLabeled: (id: string, labeled: boolean) => void;
  /** 名称确认过的外观（不含取色器的预览） */
  readonly labelOf: (id: string) => LabelStyle;
  /** 改名称的外观：和默认相同的项不记 */
  readonly setLabel: (id: string, patch: ModelLabelOverride) => void;
  /** 取色器拖动时预览名称的颜色，确认时用 setLabel 写入；同一时间只有一个预览 */
  readonly previewLabelColor: (id: string, field: LabelColorField, color: string) => void;
  /** 丢弃这个模型没确认的预览 */
  readonly clearLabelPreview: (id: string) => void;
  readonly resetLabel: (id: string) => void;
  /** 名称的外观改过 */
  readonly hasLabelOverride: (id: string) => boolean;
  /**
   * model-labels 分组（ADR 0194）：三维里、没在漫游时，加入、显示着、就绪、开着名称的模型各一条，标在包围球心下面；
   * 次序同图层列表
   */
  readonly deriveLabelsGroup: () => StyleGroup;
}

// 正在建的导航网格：哪个模型，进度或失败；步行和路线共用（ADR 0097 第 6 节）
type NavigationBuild =
  | { readonly modelId: string; readonly state: 'building'; readonly progress: number }
  | { readonly modelId: string; readonly state: 'failed'; readonly error: unknown };

/**
 * 三维模型的拥有者（ADR 0081、0083、0086、0097、0157）：持有加入、显隐、先后、白膜效果、重试、定位和漫游，推导会话的三维内容；
 * 状态来自上下文的 sceneStatus、roamStatus。参数不合法时抛错
 */
export function useSceneModels(
  map: SceneModelsContext,
  catalog: MaybeRefOrGetter<readonly SceneModel[] | undefined>,
  {
    loadNavigation = defaultLoadNavigation,
    loadSplatNavigation = defaultLoadSplatNavigation,
    avatarUrl = walkAvatarUrl(),
    preferences = null,
    groundClamp = false
  }: SceneModelsOptions = {}
): SceneModels {
  const models = computed(() =>
    (toValue(catalog) ?? []).filter(model => model.kind !== 'splat' || map.sceneCapabilities.splats)
  );
  const hasCatalog = computed(() => toValue(catalog) !== undefined);
  const added = shallowRef<readonly string[]>([]);
  const hidden = shallowRef<ReadonlySet<string>>(new Set());
  const effects = shallowRef<ReadonlyMap<string, string>>(new Map());
  const shownEffects = shallowRef<ReadonlyMap<string, readonly string[]>>(new Map());
  const attempts = shallowRef<ReadonlyMap<string, number>>(new Map());
  const roam = shallowRef<RoamChoice | null>(null);
  // 模型的名称（ADR 0194）：关掉的、改过的外观、取色器的预览
  const unlabeled = shallowRef<ReadonlySet<string>>(new Set());
  const labelOverrides = shallowRef<ReadonlyMap<string, ModelLabelOverride>>(new Map());
  const labelPreview = shallowRef<ModelLabelPreview | null>(null);
  const navigations = shallowRef<ReadonlyMap<string, Navigation>>(new Map());
  const navigationBuild = shallowRef<NavigationBuild | null>(null);
  // 路线漫游时打开完整地图：记下打开前是否在播放，关上时接着播放
  const routeMap = shallowRef<{ readonly resume: boolean } | null>(null);
  // 等就绪后要飞过去的模型：加入、定位时开始的相机操作；移出、隐藏它时放弃，再加入别的或有了别的定位时由 run 放弃
  const pendingLocate = shallowRef<{ readonly modelId: string; readonly operation: CameraOperation } | null>(null);
  // 漫游开始时的相机操作：中止（有了别的定位）就退出漫游
  let roamSignal: AbortSignal | null = null;
  let roamCount = 0;
  // 正在建的导航网格：退出漫游、漫游别的模型、卸载模型时中止；同一个模型换方式时接着建
  let building: { readonly modelId: string; readonly controller: AbortController } | null = null;
  // 漫游速度在几次漫游、两种方式之间沿用，人称在几次步行之间沿用
  let roamSpeed = DEFAULT_ROAM_SPEED;
  let walkView: WalkView = 'first';
  // 每个模型上次走的路线：从步行换回路线、再次漫游时接着用
  const lastRoutes = new Map<string, string>();

  // 记下的模型（ADR 0167）：偏好读到了（没存过、开关关着、读取失败时是 null）先放在这里，清单到了再合并；
  // 合并之前列表里没有模型，合并时不飞过去
  const recalled = shallowRef<{ readonly stored: StoredSceneModels | null } | null>(
    preferences ? null : { stored: null }
  );
  const merged = shallowRef(false);
  if (preferences) {
    usePreference(preferences, {
      name: 'scene-models',
      version: 1,
      schema: storedSceneModelsSchema,
      snapshot: () =>
        toStoredSceneModels({
          added: added.value,
          hidden: hidden.value,
          effects: effects.value,
          unlabeled: unlabeled.value,
          labels: labelOverrides.value
        }),
      restore: stored => {
        recalled.value = { stored };
      }
    });
  }
  watch(
    () => [recalled.value, hasCatalog.value] as const,
    ([recall, catalogReady]) => {
      if (!recall || !catalogReady || merged.value) {
        return;
      }
      if (recall.stored) {
        const record = restoredSceneModels(recall.stored, models.value);
        added.value = record.added;
        hidden.value = record.hidden;
        effects.value = record.effects;
        unlabeled.value = record.unlabeled;
        labelOverrides.value = record.labels;
      }
      merged.value = true;
    },
    { immediate: true }
  );

  const modelOf = (id: string): SceneModel => {
    const model = models.value.find(item => item.id === id);
    if (!model) {
      throw new Error(`目录里没有模型 ${id}`);
    }
    return model;
  };

  const statusOf = (model: SceneModel): TilesetStatus | undefined =>
    map.sceneStatus.value.get(currentTilesetId(model, effects.value));

  const assertAdded = (id: string) => {
    if (!added.value.includes(id)) {
      throw new Error(`模型 ${id} 没有加入`);
    }
  };

  // 等它就绪后飞过去；新的相机操作作废还没飞的上一个
  const flyWhenReady = (id: string) => {
    pendingLocate.value = { modelId: id, operation: map.beginCameraOperation() };
  };

  // 不再飞向它，在它里面的漫游一并结束
  const letGo = (id: string) => {
    if (pendingLocate.value?.modelId === id) {
      pendingLocate.value = null;
    }
    if (roam.value?.modelId === id) {
      exitRoam();
    }
  };

  const add = (ids: readonly string[]) => {
    const fresh = [...new Set(ids)].filter(id => {
      modelOf(id);
      return !added.value.includes(id);
    });
    const [first] = fresh;
    if (first === undefined) {
      return;
    }
    added.value = [...fresh, ...added.value];
    if (map.dimension.value === '3d') {
      flyWhenReady(first);
    }
  };

  const remove = (ids: readonly string[]) => {
    const gone = new Set(ids.filter(id => added.value.includes(id)));
    if (gone.size === 0) {
      return;
    }
    for (const id of gone) {
      letGo(id);
    }
    added.value = added.value.filter(id => !gone.has(id));
    if ([...gone].some(id => hidden.value.has(id))) {
      hidden.value = new Set([...hidden.value].filter(id => !gone.has(id)));
    }
    // 移出时这些模型换过的效果、重试次数、导航网格一起忘掉：再加入时是默认的效果
    if ([...gone].some(id => effects.value.has(id))) {
      effects.value = new Map([...effects.value].filter(([modelId]) => !gone.has(modelId)));
    }
    shownEffects.value = new Map([...shownEffects.value].filter(([modelId]) => !gone.has(modelId)));
    // 名称的开关和外观同效果一起忘掉：再加入时是默认的
    if ([...gone].some(id => unlabeled.value.has(id))) {
      unlabeled.value = new Set([...unlabeled.value].filter(id => !gone.has(id)));
    }
    if ([...gone].some(id => labelOverrides.value.has(id))) {
      labelOverrides.value = new Map([...labelOverrides.value].filter(([modelId]) => !gone.has(modelId)));
    }
    if (labelPreview.value && gone.has(labelPreview.value.id)) {
      labelPreview.value = null;
    }
    // 重试次数按瓦片集 ID 记；高斯泼溅没有瓦片集，按模型 ID 记
    const attemptIds = new Set(
      [...gone].flatMap(id => {
        const model = modelOf(id);
        return model.splat ? [model.id] : model.effects.map(effect => tilesetIdOf(model, effect.id));
      })
    );
    attempts.value = new Map([...attempts.value].filter(([attemptId]) => !attemptIds.has(attemptId)));
    if ([...gone].some(id => navigations.value.has(id))) {
      navigations.value = new Map([...navigations.value].filter(([modelId]) => !gone.has(modelId)));
    }
  };

  const setVisible = (id: string, visible: boolean) => {
    assertAdded(id);
    if (visible !== hidden.value.has(id)) {
      return;
    }
    if (visible) {
      hidden.value = new Set([...hidden.value].filter(item => item !== id));
      return;
    }
    letGo(id);
    hidden.value = new Set([...hidden.value, id]);
  };

  const moveModel = (id: string, to: number) => {
    assertAdded(id);
    const list = added.value;
    if (!(Number.isInteger(to) && to >= 0 && to < list.length)) {
      throw new RangeError(`位置应在 0～${list.length - 1} 之间，收到 ${to}`);
    }
    const from = list.indexOf(id);
    if (from !== to) {
      added.value = list.toSpliced(from, 1).toSpliced(to, 0, id);
    }
  };

  const setEffect = (id: string, effectId: string) => {
    const model = modelOf(id);
    if (!model.effects.some(effect => effect.id === effectId) || model.kind !== 'white') {
      throw new Error(`模型 ${id} 没有效果 ${effectId}`);
    }
    const previous = currentEffect(model, effects.value);
    if (previous === effectId) {
      return;
    }
    effects.value = new Map([...effects.value, [id, effectId]]);
    // 换走的效果留在场景里，换回来不用重新下载
    const kept = shownEffects.value.get(id) ?? [];
    if (!kept.includes(previous)) {
      shownEffects.value = new Map([...shownEffects.value, [id, [...kept, previous]]]);
    }
  };

  const locate = (id: string) => {
    assertAdded(id);
    if (map.dimension.value !== '3d') {
      throw new Error('二维里不能定位三维模型');
    }
    if (hidden.value.has(id)) {
      throw new Error(`模型 ${id} 隐藏着，不能定位`);
    }
    const status = statusOf(modelOf(id));
    if (status?.state === 'ready') {
      const { camera } = status;
      map.runCameraOperation(control => control.flyTo(camera));
    } else {
      flyWhenReady(id);
    }
  };

  // 加载失败时继续等，重试后就绪的照样飞过去
  watch(
    () => {
      const pending = pendingLocate.value;
      const model = pending && models.value.find(item => item.id === pending.modelId);
      return model ? statusOf(model) : undefined;
    },
    status => {
      const pending = pendingLocate.value;
      if (pending && status?.state === 'ready') {
        pendingLocate.value = null;
        const { camera } = status;
        pending.operation.run(control => control.flyTo(camera));
      }
    }
  );

  const retry = (id: string) => {
    assertAdded(id);
    const tilesetId = currentTilesetId(modelOf(id), effects.value);
    attempts.value = new Map([...attempts.value, [tilesetId, (attempts.value.get(tilesetId) ?? 0) + 1]]);
  };

  // 视图报告的是这一次（路线还要是这一遍）漫游才算
  const roamStatus = computed((): RoamStatus | null => {
    const current = roam.value;
    const status = map.roamStatus.value;
    if (!current || status?.kind !== current.kind || status.id !== current.id) {
      return null;
    }
    return status.kind === 'route' && current.kind === 'route' && status.run !== current.run ? null : status;
  });

  const routeStatus = computed((): RouteRoamStatus | null =>
    roamStatus.value?.kind === 'route' ? roamStatus.value : null
  );

  const walkStatus = computed((): WalkRoamStatus | null =>
    roamStatus.value?.kind === 'walk' ? roamStatus.value : null
  );

  const routePhase = computed((): RoutePhase | null => {
    const current = roam.value;
    if (current?.kind !== 'route') {
      return null;
    }
    const status = routeStatus.value;
    if (status?.finished) {
      return 'finished';
    }
    if (current.playing) {
      return 'playing';
    }
    return (status?.distance ?? 0) > 0 ? 'paused' : 'ready';
  });

  const walkStage = computed((): WalkStage | null => {
    const current = roam.value;
    if (current?.kind !== 'walk') {
      return null;
    }
    const build = navigationBuild.value?.modelId === current.modelId ? navigationBuild.value : null;
    if (build?.state === 'failed') {
      return { kind: 'failed', reason: 'build' };
    }
    if (!navigations.value.has(current.modelId)) {
      return { kind: 'preparing', progress: build?.state === 'building' ? build.progress : 0 };
    }
    const phase = walkStatus.value?.phase ?? 'entering';
    return phase === 'failed' ? { kind: 'failed', reason: 'spawn' } : { kind: phase };
  });

  const walkNotice = computed((): WalkNoticeState | null => {
    const status = walkStatus.value;
    return status?.notice ? { notice: status.notice, count: status.notices } : null;
  });

  const releaseOperation = () => {
    roamSignal?.removeEventListener('abort', exitRoam);
    roamSignal = null;
  };

  const stopBuilding = () => {
    building?.controller.abort();
    building = null;
    navigationBuild.value = null;
  };

  function exitRoam(): void {
    releaseOperation();
    stopBuilding();
    routeMap.value = null;
    roam.value = null;
  }
  onScopeDispose(stopBuilding);

  // 开始一次漫游：一次新的相机操作，之后有别的定位就退出；地下的模型漫游时在地下空间，相机能到地表以下。
  // 同一个模型换方式时，还在建的导航网格接着建
  const beginRoam = (model: SceneModel, choice: RoamChoice) => {
    releaseOperation();
    if (building?.modelId !== model.id) {
      stopBuilding();
    }
    const { signal } = map.beginCameraOperation();
    // 开始、退出时先撤掉上一次的监听，所以中止的一定是当前这次漫游
    signal.addEventListener('abort', exitRoam, { once: true });
    roamSignal = signal;
    routeMap.value = null;
    roam.value = choice;
  };

  const assertRoamable = (model: SceneModel, what: string) => {
    if (hidden.value.has(model.id)) {
      throw new Error(`模型 ${model.id} 隐藏着，不能${what}`);
    }
    if (loadStateOf(statusOf(model)) !== 'ready') {
      throw new Error(`模型 ${model.id} 还不能${what}`);
    }
  };

  // 白膜各种效果的几何一样，取当前的那一个
  const currentEffectUrl = (model: SceneModel): string => {
    const effectId = currentEffect(model, effects.value);
    const effect = model.effects.find(item => item.id === effectId);
    if (!effect) {
      throw new Error(`模型 ${model.id} 没有效果 ${effectId}`);
    }
    return effect.url;
  };

  // 建好的放进按模型的导航网格里；中止的不写入，失败的记下（步行显示在漫游面板上，路线只是没有小地图）
  const build = async (model: SceneModel) => {
    stopBuilding();
    const controller = new AbortController();
    building = { modelId: model.id, controller };
    const { signal } = controller;
    navigationBuild.value = { modelId: model.id, state: 'building', progress: 0 };
    const options = {
      signal,
      onProgress: (progress: NavBuildProgress) => {
        if (!signal.aborted) {
          navigationBuild.value = { modelId: model.id, state: 'building', progress: buildFraction(progress) };
        }
      }
    };
    try {
      // 高斯泼溅用碰撞网格建，按清单的摆放和出生点（ADR 0156）；瓦片集用最精细一级的瓦片
      const navigation = model.splat
        ? await loadSplatNavigation(model.splat, model, options)
        : await loadNavigation(currentEffectUrl(model), options);
      if (signal.aborted) {
        return;
      }
      // 楼层和着色也在分析站内空间时算好，进到站内再算会顿一下
      indoorMapOf(navigation);
      building = null;
      navigationBuild.value = null;
      navigations.value = new Map([...navigations.value, [model.id, navigation]]);
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      building = null;
      navigationBuild.value = { modelId: model.id, state: 'failed', error };
    }
  };

  // 没建过、也没在建时开始建；上次失败的重新建
  const ensureNavigation = (model: SceneModel) => {
    if (!navigations.value.has(model.id) && building?.modelId !== model.id) {
      void build(model);
    }
  };

  const startRoute = (id: string, routeId: string) => {
    assertAdded(id);
    const model = modelOf(id);
    if (!model.routes.some(route => route.id === routeId)) {
      throw new Error(`模型 ${id} 没有路线 ${routeId}`);
    }
    assertRoamable(model, '漫游');
    lastRoutes.set(id, routeId);
    beginRoam(model, {
      kind: 'route',
      modelId: id,
      routeId,
      id: `${id}/${routeId}/${++roamCount}`,
      playing: false,
      speed: roamSpeed,
      run: 0
    });
    // 室内和高斯泼溅的模型才有小地图
    if (model.kind === 'indoor' || model.splat) {
      ensureNavigation(model);
    }
  };

  const updateRoute = (change: Partial<Pick<RouteChoice, 'playing' | 'run'>>) => {
    const current = roam.value;
    if (current?.kind !== 'route') {
      throw new Error('没有在路线漫游');
    }
    roam.value = { ...current, ...change };
  };

  const playRoute = () => {
    const current = roam.value;
    if (routePhase.value === 'finished' && current?.kind === 'route') {
      updateRoute({ playing: true, run: current.run + 1 });
    } else {
      updateRoute({ playing: true });
    }
  };

  const startWalk = (id: string) => {
    assertAdded(id);
    const model = modelOf(id);
    if (!model.spawn) {
      throw new Error(`模型 ${id} 的清单里没有出生点，不能步行`);
    }
    assertRoamable(model, '步行');
    beginRoam(model, {
      kind: 'walk',
      modelId: id,
      id: `${id}/walk/${++roamCount}`,
      speed: roamSpeed,
      respawn: 0,
      unstuck: 0,
      paused: false,
      teleport: null,
      view: walkView
    });
    ensureNavigation(model);
  };

  const currentWalk = (): WalkChoice => {
    const current = roam.value;
    if (current?.kind !== 'walk') {
      throw new Error('没有在步行');
    }
    return current;
  };

  const retryWalk = () => {
    const current = currentWalk();
    if (walkStage.value?.kind !== 'failed' || walkStage.value.reason !== 'build') {
      throw new Error('导航网格没有失败，不用重试');
    }
    void build(modelOf(current.modelId));
  };

  // 上次走的路线还在清单里就接着用，否则第一条；没有路线时为 undefined
  const routeFor = (model: SceneModel): string | undefined => {
    const last = lastRoutes.get(model.id);
    return model.routes.some(route => route.id === last) ? last : model.routes[0]?.id;
  };

  const startRoam = (id: string) => {
    const model = modelOf(id);
    const routeId = routeFor(model);
    if (model.spawn) {
      startWalk(id);
    } else if (routeId !== undefined) {
      startRoute(id, routeId);
    } else {
      throw new Error(`模型 ${id} 既没有出生点也没有路线，不能漫游`);
    }
  };

  const setRoamMode = (mode: RoamMode) => {
    const current = roam.value;
    if (!current) {
      throw new Error('没有在漫游');
    }
    if (current.kind === mode) {
      return;
    }
    const model = modelOf(current.modelId);
    if (mode === 'walk') {
      startWalk(model.id);
      return;
    }
    const routeId = routeFor(model);
    if (routeId === undefined) {
      throw new Error(`模型 ${model.id} 没有路线`);
    }
    startRoute(model.id, routeId);
  };

  const setSpeed = (speed: number) => {
    const current = roam.value;
    if (!current) {
      throw new Error('没有在漫游');
    }
    if (!ROAM_SPEEDS.includes(speed)) {
      throw new Error(`漫游速度只能是 ${ROAM_SPEEDS.join('、')}：${speed}`);
    }
    roamSpeed = speed;
    if (speed !== current.speed) {
      roam.value = { ...current, speed };
    }
  };

  const setWalkView = (view: WalkView) => {
    const current = currentWalk();
    if (!WALK_VIEWS.includes(view)) {
      throw new Error(`人称只能是 ${WALK_VIEWS.join('、')}：${view}`);
    }
    walkView = view;
    if (view !== current.view) {
      roam.value = { ...current, view };
    }
  };

  const respawnWalk = () => {
    const current = currentWalk();
    roam.value = { ...current, respawn: current.respawn + 1 };
  };

  const unstuckWalk = () => {
    const current = currentWalk();
    roam.value = { ...current, unstuck: current.unstuck + 1 };
  };

  const roamNavigation = computed(() => {
    const current = roam.value;
    return current ? (navigations.value.get(current.modelId) ?? null) : null;
  });

  const indoorMap = computed((): IndoorMap | null => {
    const navigation = roamNavigation.value;
    return navigation ? indoorMapOf(navigation) : null;
  });

  // 路线漫游的路线；清单刷新后没有了时为 undefined
  const currentRoute = computed(() => {
    const current = roam.value;
    if (current?.kind !== 'route') {
      return undefined;
    }
    return models.value.find(model => model.id === current.modelId)?.routes.find(route => route.id === current.routeId);
  });

  // 路线的几何和换到导航网格局部系的折线只随路线、导航网格变化，不随走过的米数重算
  const routePath = computed(() => (currentRoute.value ? new RoutePath(currentRoute.value.path) : null));
  const routePoints = computed(() => {
    const route = currentRoute.value;
    const navigation = roamNavigation.value;
    return route && navigation ? trackPoints(navigation.frame, route.path) : null;
  });

  const roamPlayer = computed((): WalkPlayer | null => {
    const current = roam.value;
    if (current?.kind === 'walk') {
      return walkStatus.value?.player ?? null;
    }
    const navigation = roamNavigation.value;
    const path = routePath.value;
    return navigation && path ? routePlayer(navigation.frame, path, routeStatus.value?.distance ?? 0) : null;
  });

  const routeTrack = computed((): RouteTrack | null => {
    const points = routePoints.value;
    return points ? { points, walked: routeStatus.value?.distance ?? 0 } : null;
  });

  const mapOpen = computed(() => {
    const current = roam.value;
    return current?.kind === 'walk' ? current.paused : current?.kind === 'route' && routeMap.value !== null;
  });

  // 完整地图在进到站内以后（路线是导航网格建好以后）才能打开；步行打开、关上时暂停、继续，
  // 路线打开时暂停，关上时打开前在播放就接着播放
  const setMapOpen = (open: boolean) => {
    const current = roam.value;
    if (!current) {
      throw new Error('没有在漫游');
    }
    if (current.kind === 'walk') {
      if (open && walkStage.value?.kind !== 'walking') {
        throw new Error('还没有进到站内，不能打开完整地图');
      }
      if (current.paused !== open) {
        roam.value = { ...current, paused: open };
      }
      return;
    }
    if (open && !routeMap.value) {
      if (!indoorMap.value) {
        throw new Error('站内地图还没有准备好，不能打开完整地图');
      }
      routeMap.value = { resume: current.playing };
      if (current.playing) {
        updateRoute({ playing: false });
      }
    } else if (!open && routeMap.value) {
      const { resume } = routeMap.value;
      routeMap.value = null;
      if (resume && routePhase.value !== 'finished') {
        updateRoute({ playing: true });
      }
    }
  };

  const teleportWalk = (spot: NavPoint) => {
    const current = currentWalk();
    if (![spot.x, spot.y, spot.floor].every(Number.isFinite)) {
      throw new Error(`瞬移的位置有不是数的坐标：${spot.x}, ${spot.y}, ${spot.floor}`);
    }
    roam.value = { ...current, paused: false, teleport: { count: (current.teleport?.count ?? 0) + 1, spot } };
  };

  // ---------- 名称（ADR 0194）
  const setLabeled = (id: string, labeled: boolean) => {
    assertAdded(id);
    if (labeled !== unlabeled.value.has(id)) {
      return;
    }
    unlabeled.value = labeled
      ? new Set([...unlabeled.value].filter(item => item !== id))
      : new Set([...unlabeled.value, id]);
  };

  const labelOf = (id: string): LabelStyle => resolveModelLabel(labelOverrides.value.get(id));

  const clearLabelPreview = (id: string) => {
    if (labelPreview.value?.id === id) {
      labelPreview.value = null;
    }
  };

  const setLabel = (id: string, patch: ModelLabelOverride) => {
    assertAdded(id);
    checkLabelStylePatch(labelOf(id), patch);
    const next = nextModelLabelOverride(labelOverrides.value.get(id), patch);
    clearLabelPreview(id);
    const others = [...labelOverrides.value].filter(([modelId]) => modelId !== id);
    labelOverrides.value = new Map(Object.keys(next).length === 0 ? others : [...others, [id, next]]);
  };

  const previewLabelColor = (id: string, field: LabelColorField, color: string) => {
    assertAdded(id);
    const normalized = normalizeColor(color);
    if (normalized === null) {
      throw new Error(`${field} 不是颜色：${color}`);
    }
    // 预览回到确认的颜色就是没有预览（同资源的标注，ADR 0044）
    if (normalizeColor(labelOf(id)[field]) === normalized) {
      if (labelPreview.value?.id === id && labelPreview.value.field === field) {
        labelPreview.value = null;
      }
      return;
    }
    labelPreview.value = { id, field, color: normalized };
  };

  const resetLabel = (id: string) => {
    clearLabelPreview(id);
    if (labelOverrides.value.has(id)) {
      labelOverrides.value = new Map([...labelOverrides.value].filter(([modelId]) => modelId !== id));
    }
  };

  // 画出来的外观：确认的加上预览
  const shownLabelOf = (id: string): LabelStyle => {
    const label = labelOf(id);
    const preview = labelPreview.value;
    return preview?.id === id ? { ...label, [preview.field]: preview.color } : label;
  };

  const deriveLabelsGroup = (): StyleGroup => {
    if (map.dimension.value !== '3d' || roam.value) {
      return modelLabelsGroup([]);
    }
    const byId = new Map(models.value.map(model => [model.id, model]));
    const targets = added.value.flatMap((id): ModelLabelTarget[] => {
      const model = byId.get(id);
      if (!model || hidden.value.has(id) || unlabeled.value.has(id)) {
        return [];
      }
      const status = statusOf(model);
      return status?.state === 'ready' ? [{ model, center: status.center, label: shownLabelOf(id) }] : [];
    });
    return modelLabelsGroup(targets);
  };

  const state = (): SceneModelsState => ({
    added: added.value,
    hidden: hidden.value,
    effects: effects.value,
    shownEffects: shownEffects.value,
    attempts: attempts.value,
    roam: roam.value,
    navigations: navigations.value,
    avatar: avatarUrl
  });

  return {
    models,
    hasCatalog,
    restored: computed(() => merged.value),
    added: shallowReadonly(added),
    hidden: shallowReadonly(hidden),
    stateOf: id => (added.value.includes(id) ? loadStateOf(statusOf(modelOf(id))) : 'loading'),
    activityOf: id =>
      added.value.includes(id)
        ? (map.sceneActivity.value.get(currentTilesetId(modelOf(id), effects.value)) ?? null)
        : null,
    effectOf: id => currentEffect(modelOf(id), effects.value),
    add,
    remove,
    setVisible,
    moveModel,
    setEffect,
    locate,
    retry,
    roam: shallowReadonly(roam),
    startRoam,
    setRoamMode,
    setSpeed,
    roamStatus,
    routePhase,
    startRoute,
    playRoute,
    pauseRoute: () => updateRoute({ playing: false }),
    walkStage,
    walkNotice,
    startWalk,
    retryWalk,
    setWalkView,
    respawnWalk,
    unstuckWalk,
    indoorMap,
    roamPlayer,
    routeTrack,
    mapOpen,
    openMap: () => setMapOpen(true),
    closeMap: () => setMapOpen(false),
    teleportWalk,
    exitRoam,
    deriveContent: () => deriveSceneContent(models.value, state(), { groundClamp }),
    labeledOf: id => !unlabeled.value.has(id),
    setLabeled,
    labelOf,
    setLabel,
    previewLabelColor,
    clearLabelPreview,
    resetLabel,
    hasLabelOverride: id => labelOverrides.value.has(id),
    deriveLabelsGroup
  };
}
