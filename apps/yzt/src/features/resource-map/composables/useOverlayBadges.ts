import type { LngLat } from '@mx/map-core';
import type { MapContext, MapViewport } from '@mx/map-vue';
import { LatestController, safeReporter } from '@mx/utils';
import { computed, onScopeDispose, type ShallowRef, shallowReadonly, shallowRef, watch } from 'vue';
import type { AnchorFrame } from '@/shared/map/polygon-anchor';
import { type RegionScope, scopeContains } from '@/shared/map/region/region-scope';
import { type BadgeAnchors, NO_ANCHORS, ROUND_BUDGET_MS, type UnionBudget, unionBudget } from '../overlay-badges';
import { badgeFrame, type CanvasSize, renderedBadgeAnchors } from '../rendered-badges';
import { overlayBadgeTargets } from '../resource-layers';
import { valueOverlaysOf, type ValueOverlaysOf } from '../value-overlays';
import type { ResourceLayers } from './useResourceLayers';

/** 叠加项徽标的拥有者：页面把 state 交给资源图层的 deriveGroup */
export interface OverlayBadges {
  /** 各资源的徽标锚点：画面稳定后按画出来的命中图斑求出，每块地一个；不持久化 */
  readonly state: Readonly<ShallowRef<BadgeAnchors>>;
  /**
   * 按当前画面同步重算（打印截图前用），不限求并集的预算，不抛错；画面上的还不是重算后的状态时返回 true：这次换了对象，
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

/**
 * 叠加项的徽标每块地一个（value-overlays.ts）：每次画面稳定（上下文的 whenSettled）后整屏查一次承载层画出的命中图斑，
 * 按 guid 合并各片、求出锚点（overlay-badges.ts），状态没变时不换对象，所以提交、重画、再稳定后就停下。
 * 一轮求并集超出 ROUND_BUDGET_MS 时剩下的先取最大的一片，让出主线程后接着算，相机动了就等下一次稳定。
 * 视图挂上或换掉、暂停后恢复、切换二三维时重新开始等稳定；作用域销毁时停止。在 provideMap 所在组件的 setup 里调用
 */
export function useOverlayBadges(
  map: Pick<MapContext, 'view' | 'dimension' | 'whenSettled' | 'useCamera' | 'projectionRevision'>,
  resources: Pick<ResourceLayers, 'state' | 'configErrors' | 'hiddenInScene'>,
  options: OverlayBadgesOptions = {}
): OverlayBadges {
  const onError = safeReporter(options.onError ?? reportToConsole, 'resource-map');
  const overlaysOf = options.overlaysOf ?? valueOverlaysOf;
  const scopeOf = options.scope ?? (() => null);
  const now = options.now ?? (() => performance.now());
  const state = shallowRef<BadgeAnchors>(NO_ANCHORS);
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
  // state 是在哪个画面里放的
  let placedIn: AnchorFrame | null = null;

  // 按当前画面算一轮、换上新的状态，不抛错；出错时保留上一次的锚点，下一次稳定照常再算
  const update = (view: MapViewport, budget: UnionBudget): void => {
    try {
      const size = view.size();
      const frame = frameOf(view, size);
      const previous = state.value;
      const next = renderedBadgeAnchors(view, { previous, placedIn, targets: targets.value, size, frame, budget });
      placedIn = frame;
      if (next !== previous) {
        state.value = next;
      }
    } catch (error) {
      onError(error);
    }
  };

  // 最近一次稳定时画面上画着的状态：之后换的要等提交、画出来
  let rendered = state.value;

  // 打印截图前用，不限预算：截下的是算完的徽标
  const refresh = (): boolean => {
    const view = map.view.value;
    if (!view) {
      return false;
    }
    update(view, unionBudget(Infinity, now));
    return state.value !== rendered;
  };

  // 一次稳定之后：按预算算一轮，有留下的就让出主线程再接着算，直到算完、作废，或者视图、投影变了（之后会再稳定）
  const afterSettle = async (view: MapViewport, signal: AbortSignal) => {
    const revision = map.projectionRevision.value;
    for (;;) {
      if (signal.aborted || map.view.value !== view || map.projectionRevision.value !== revision) {
        return;
      }
      const budget = unionBudget(ROUND_BUDGET_MS, now);
      update(view, budget);
      if (!budget.deferred()) {
        return;
      }
      // oxlint-disable-next-line no-await-in-loop -- 一轮一轮地算，每轮之间让出主线程
      await nextTask();
    }
  };

  // 等一次稳定、算一次，直到这一轮作废；任何拒绝都结束这一轮，不会空转
  const settleLoop = async (view: MapViewport, signal: AbortSignal) => {
    for (;;) {
      const waiting = state.value;
      try {
        // oxlint-disable-next-line no-await-in-loop -- 每次稳定算一次，算完再等下一次稳定
        await map.whenSettled(signal);
      } catch (error) {
        if (!isAbort(error) && !signal.aborted) {
          onError(error);
        }
        return;
      }
      if (signal.aborted) {
        return;
      }
      // 等的时候没换过：开始等之前提交的已经画出来了。换过的（打印截图前的刷新）可能是这次空闲之后才换的，不算
      if (state.value === waiting) {
        rendered = waiting;
      }
      // oxlint-disable-next-line no-await-in-loop -- 这次稳定的算完再等下一次稳定
      await afterSettle(view, signal);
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
