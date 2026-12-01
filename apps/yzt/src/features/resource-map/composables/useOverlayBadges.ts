import type { LngLat, RenderedFeature } from '@mx/map-core';
import type { MapContext, MapViewport } from '@mx/map-vue';
import { LatestController, safeReporter } from '@mx/utils';
import { computed, onScopeDispose, type ShallowRef, shallowReadonly, shallowRef, watch } from 'vue';
import type { AnchorFrame } from '@/shared/map/polygon-anchor';
import { type RegionScope, scopeContains } from '@/shared/map/region/region-scope';
import {
  type BadgeAnchors,
  type BadgeTarget,
  nextBadgeAnchors,
  NO_ANCHORS,
  ROUND_BUDGET_MS,
  type UnionBudget,
  unionBudget
} from '../overlay-badges';
import { badgeFrame, type CanvasSize, queryHitFeatures } from '../rendered-badges';
import { overlayBadgeTargets, type ResourceLayersState } from '../resource-layers';
import { valueOverlaysOf, type ValueOverlaysOf } from '../value-overlays';
import type { ResourceLayers } from './useResourceLayers';

/** 叠加项徽标的拥有者：页面把 state 交给资源图层的 deriveGroup */
export interface OverlayBadges {
  /** 各资源的徽标锚点：画面稳定后按画出来的命中图斑求出，每块地一个；不持久化 */
  readonly state: Readonly<ShallowRef<BadgeAnchors>>;
  /**
   * 按当前画面同步重算（打印截图前用），不限求并集的预算，不抛错；画面上的还不是重算后的状态时返回 true：这次换了，
   * 或者之前换了、还没经过一次稳定（同一次空闲里稳定的循环可能先换了），要等它提交、画出来
   */
  readonly refresh: () => boolean;
}

export interface OverlayBadgesOptions {
  /** 区划范围，同 region-clip 的输入：徽标只放在区划里看得见的部分；没有时为 null */
  readonly scope?: () => RegionScope | null;
  /** 叠加项的登记；不传时是 value-overlays.ts 的登记，参数留给测试 */
  readonly overlaysOf?: ValueOverlaysOf;
  /** 查询、计算出错的原因；默认打印到控制台 */
  readonly onError?: (error: unknown) => void;
  /** 计时（毫秒），求并集的预算用；参数留给测试 */
  readonly now?: () => number;
}

function reportToConsole(error: unknown): void {
  console.error('[resource-map]', error);
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

// 预先订阅的稳定在用到之前就可能作废：拒绝由之后的 await 处理，这里只免掉没人处理的拒绝
function ignore(): void {}

// 让出主线程：排在已经到了的输入、渲染之后
const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

// 画面由什么决定
interface FrameKey {
  readonly view: MapViewport;
  readonly revision: number;
  readonly size: CanvasSize;
  readonly scope: RegionScope | null;
}

const sameFrameKey = (a: FrameKey, b: FrameKey) =>
  a.view === b.view &&
  a.revision === b.revision &&
  a.size.width === b.size.width &&
  a.size.height === b.size.height &&
  a.scope === b.scope;

// 一次稳定时算锚点的输入：画面、要放徽标的资源、资源的显示状态（过滤会改承载层画出的要素）、承载层所在数据源的瓦片请求
interface SettleInput {
  readonly frame: AnchorFrame;
  readonly size: CanvasSize;
  readonly targets: readonly BadgeTarget[];
  readonly resourcesState: ResourceLayersState;
  readonly activity: string;
}

/**
 * 叠加项的徽标每块地一个（value-overlays.ts）：每次画面稳定（上下文的 whenSettled）后整屏查一次承载层画出的命中图斑，
 * 按 guid 合并各片、求出锚点（overlay-badges.ts），状态没变时不换对象，所以提交、重画、再稳定后就停下；画面、目标、显示状态、
 * 承载层的瓦片都没变时再稳定不再查（三维里模型加载时 MapLibre 每帧都空闲一次）。一轮求并集超出 ROUND_BUDGET_MS 时剩下的
 * 先取最大的一片，让出主线程后用同一次查到的要素接着算，画面变了就等下一次稳定。视图挂上或换掉、暂停后恢复、切换二三维时
 * 重新开始等稳定；作用域销毁时停止。在 provideMap 所在组件的 setup 里调用
 */
export function useOverlayBadges(
  map: Pick<MapContext, 'view' | 'dimension' | 'whenSettled' | 'useCamera' | 'projectionRevision' | 'sourceActivity'>,
  resources: Pick<ResourceLayers, 'state' | 'configErrors' | 'hiddenInScene'>,
  options: OverlayBadgesOptions = {}
): OverlayBadges {
  const onError = safeReporter(options.onError ?? reportToConsole, 'resource-map');
  const overlaysOf = options.overlaysOf ?? valueOverlaysOf;
  const scopeOf = options.scope ?? (() => null);
  const now = options.now ?? (() => performance.now());
  const state = shallowRef<BadgeAnchors>(NO_ANCHORS);
  // 状态每换一次加 1：状态可能换回以前的对象（没有目标时的 NO_ANCHORS），按对象比较分不清画面上是哪一次的
  let revision = 0;
  // 最近一次稳定时画面上画着的是哪一次的状态
  let renderedRevision = 0;
  const camera = map.useCamera();
  const targets = computed(() =>
    resources.hiddenInScene.value
      ? []
      : overlayBadgeTargets(resources.state.value, resources.configErrors.value, overlaysOf)
  );
  // 点在不在区划里按点的对象记下：沿用的锚点、极点每轮是同一个对象，区划的边界可能有上万个坐标
  let regionCache: { readonly scope: RegionScope; readonly inside: WeakMap<LngLat, boolean> } | null = null;
  const insideScope = (scope: RegionScope, lngLat: LngLat) => {
    if (regionCache?.scope !== scope) {
      regionCache = { scope, inside: new WeakMap() };
    }
    const known = regionCache.inside.get(lngLat);
    if (known !== undefined) {
      return known;
    }
    const inside = scopeContains(scope, lngLat);
    regionCache.inside.set(lngLat, inside);
    return inside;
  };

  // 这一刻的画面：视图、投影（相机、画布尺寸、二三维）、区划都没变时沿用同一个对象，算过的看得见、看得见的范围一起沿用
  let lastFrame: { readonly key: FrameKey; readonly frame: AnchorFrame } | null = null;
  const frameOf = (view: MapViewport, size: CanvasSize): AnchorFrame => {
    const key: FrameKey = { view, revision: map.projectionRevision.value, size, scope: scopeOf() };
    if (lastFrame && sameFrameKey(lastFrame.key, key)) {
      return lastFrame.frame;
    }
    const frame = badgeFrame(view, { size, zoom: camera.value.zoom, scope: key.scope, contains: insideScope });
    lastFrame = { key, frame };
    return frame;
  };
  // 承载层所在数据源这一轮的瓦片请求：有新的瓦片到了，画出来的要素可能变了
  const activityOf = (list: readonly BadgeTarget[]) =>
    list
      .map(({ sourceId }) => {
        const activity = map.sourceActivity.value.get(sourceId);
        return activity
          ? [sourceId, activity.requested, activity.loaded, activity.failed, activity.startedAt].join(':')
          : sourceId;
      })
      .join('|');
  const inputOf = (view: MapViewport): SettleInput => {
    const size = view.size();
    const list = targets.value;
    return {
      frame: frameOf(view, size),
      size,
      targets: list,
      resourcesState: resources.state.value,
      activity: activityOf(list)
    };
  };
  // state 是在哪个画面里放的
  let placedIn: AnchorFrame | null = null;
  // 最近一次算完（或者出错）时的输入和那时的状态；没算完时为 null
  let finished: (SettleInput & { readonly revision: number }) | null = null;
  const isFinished = (input: SettleInput) =>
    finished !== null &&
    finished.revision === revision &&
    finished.frame === input.frame &&
    finished.targets === input.targets &&
    finished.resourcesState === input.resourcesState &&
    finished.activity === input.activity;

  // 出错时交给 onError、保留上一次的锚点；同样的输入再稳定时不重试（三维里每帧都稳定一次，不刷屏），输入变了再算
  const fail = (error: unknown, input: SettleInput | null) => {
    finished = input && { ...input, revision };
    onError(error);
  };

  // 用查到的要素按预算算一轮、换上新的状态；出错时返回 false
  const round = (input: SettleInput, features: readonly RenderedFeature[], budget: UnionBudget): boolean => {
    try {
      const { frame } = input;
      const next = nextBadgeAnchors({ previous: state.value, placedIn, targets: input.targets, features, frame, budget });
      placedIn = frame;
      if (next !== state.value) {
        state.value = next;
        revision += 1;
      }
      return true;
    } catch (error) {
      fail(error, input);
      return false;
    }
  };

  // 打印截图前用，不限预算：截下的是算完的徽标
  const refresh = (): boolean => {
    const view = map.view.value;
    if (!view) {
      return false;
    }
    let input: SettleInput | null = null;
    try {
      input = inputOf(view);
      if (round(input, queryHitFeatures(view, input.targets, input.size), unionBudget(Infinity, now))) {
        finished = { ...input, revision };
      }
    } catch (error) {
      fail(error, input);
    }
    return revision !== renderedRevision;
  };

  // 一次稳定之后：输入都没变时不算；否则整屏查一次，按预算算一轮，有留下的就让出主线程、用同一次查到的要素接着算，
  // 直到算完、出错（等输入变了的下一次稳定），或者视图、画面、目标、显示状态变了（之后会再稳定）。第一轮是同步算的
  const afterSettle = async (view: MapViewport, signal: AbortSignal) => {
    // 预算从这一轮开始算，查询的时间也算在里面
    let budget = unionBudget(ROUND_BUDGET_MS, now);
    let input: SettleInput;
    try {
      input = inputOf(view);
    } catch (error) {
      fail(error, null);
      return;
    }
    if (isFinished(input)) {
      return;
    }
    let features: readonly RenderedFeature[];
    try {
      features = queryHitFeatures(view, input.targets, input.size);
    } catch (error) {
      fail(error, input);
      return;
    }
    for (;;) {
      if (!round(input, features, budget)) {
        return;
      }
      if (!budget.deferred()) {
        finished = { ...input, revision };
        return;
      }
      // oxlint-disable-next-line no-await-in-loop -- 一轮一轮地算，每轮之间让出主线程
      await nextTask();
      if (signal.aborted || map.view.value !== view) {
        return;
      }
      let current: SettleInput;
      try {
        current = inputOf(view);
      } catch (error) {
        fail(error, null);
        return;
      }
      if (
        current.frame !== input.frame ||
        current.targets !== input.targets ||
        current.resourcesState !== input.resourcesState
      ) {
        return;
      }
      budget = unionBudget(ROUND_BUDGET_MS, now);
    }
  };

  // 等一次稳定、算一次，直到这一轮作废；任何拒绝都结束这一轮，不会空转。下一次稳定在第一轮算完后就订阅：
  // 这一轮的提交画出来、让出主线程的空隙里相机又动了一下，这些稳定都接得住
  const settleLoop = async (view: MapViewport, signal: AbortSignal) => {
    // 开始等的时候的状态：订阅之前就提交了，这次稳定时已经画出来
    let waiting = revision;
    let next = map.whenSettled(signal);
    for (;;) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- 每次稳定算一次，算完再等下一次稳定
        await next;
      } catch (error) {
        if (!isAbort(error) && !signal.aborted) {
          onError(error);
        }
        return;
      }
      if (signal.aborted) {
        return;
      }
      renderedRevision = waiting;
      const rounds = afterSettle(view, signal);
      waiting = revision;
      next = map.whenSettled(signal);
      next.catch(ignore);
      // oxlint-disable-next-line no-await-in-loop -- 这次稳定的算完再处理下一次稳定
      await rounds;
    }
  };

  // 可替换操作（ADR 0039）：视图挂上或换掉、暂停（view 变成 null）后恢复、切换二三维（同一个视图换种类，view 不变，
  // 旧的等待以 AbortError 结束）都重新开始一轮；在 pre 时机开始，等的是新的视图和租约
  const loops = new LatestController();
  onScopeDispose(() => loops[Symbol.dispose]());
  watch(
    [map.view, map.dimension],
    ([view]) => {
      const signal = loops.next();
      if (view) {
        void settleLoop(view, signal);
      }
    },
    { immediate: true }
  );

  return { state: shallowReadonly(state), refresh };
}
