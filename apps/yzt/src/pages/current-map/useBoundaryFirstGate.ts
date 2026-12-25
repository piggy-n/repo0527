import type { SourceActivities, ViewKind } from '@mx/map-core';
import { onScopeDispose, type Ref, type ShallowRef, shallowReadonly, shallowRef, watch } from 'vue';
import type { ResourceLayersState } from '@/features/resource-map/resource-layers';
import type { BoundaryLevel, BoundaryState } from '@/shared/map/boundary/boundary-style';
import type { BoundaryLoadStatus } from '@/shared/map/boundary/useBoundaries';

const BOUNDARY_LEVELS: readonly BoundaryLevel[] = ['province', 'city', 'county'];

/** 弱网保护上限（毫秒）：边界接口在慢网下耗时过长时自动放行默认业务图层 */
export const BOUNDARY_FIRST_MAX_WAIT_MS = 1500;

/** 边界数据就绪且视图就绪后，若地图未产生边界数据源切片事件（如单测假地图或空数据）的兜底放行时长（毫秒） */
export const BOUNDARY_FIRST_PAINT_GRACE_MS = 300;

export interface BoundaryFirstGateOptions {
  /** 行政区边界拥有者的只读视图（状态与各级别显隐） */
  readonly boundaries: {
    readonly status: Readonly<Ref<BoundaryLoadStatus>>;
    readonly visible: Readonly<Ref<BoundaryState['visible']>>;
  };
  /** 地图数据源活动快照：用于观察边界 GeoJSON 瓦片在 Worker 中完成切片 */
  readonly sourceActivity: Readonly<ShallowRef<SourceActivities>>;
  /** 地图视图是否已就绪（样式已加载、边界数据源可提交） */
  readonly viewReady: () => boolean;
  /** 当前地图维度：切到三维时立即放行 */
  readonly dimension: Readonly<Ref<ViewKind>>;
  /** 资源图层状态：首次目录合并后的后续变化视为用户主动操作，立即放行 */
  readonly resourcesState: Readonly<Ref<ResourceLayersState>>;
  /** 页面上其他需要立即显示业务图层的用户意图（打印、非浏览工具、区划定位等） */
  readonly interacted?: () => boolean;
  /** 弱网保护上限（毫秒），默认 1500 */
  readonly maxWaitMs?: number;
  /** 无切片事件时的首次绘制兜底时长（毫秒），默认 300 */
  readonly paintGraceMs?: number;
}

export interface BoundaryFirstGate {
  /** 为 true 时暂缓将默认业务图层挂载到地图样式，待首屏行政区边界渲染完成或触发兜底后永久放行 */
  readonly holding: Readonly<ShallowRef<boolean>>;
  /** 手动立即放行（幂等） */
  readonly release: () => void;
}

function visibleBoundarySourceIds(visible: BoundaryState['visible']): string[] {
  return BOUNDARY_LEVELS.filter(level => visible[level]).map(level => `boundaries-${level}`);
}

/**
 * 现状底图首屏加载时序闸门：行政区边界（省界）优先拉取并在无瓦片争抢的 Worker 池中完成首次绘制，
 * 随后立即放行默认业务图层挂载；不阻塞资源目录接口拉取与左侧面板展示。
 * 任一以下条件满足即永久放行：
 * 1. 可见边界在地图中完成切片并绘制两帧（或无切片事件时经过短兜底）；
 * 2. 边界全部隐藏、边界加载失败或超过弱网保护上限；
 * 3. 用户切到三维、操作图层列表或触发打印/点选/区划定位等交互
 */
export function useBoundaryFirstGate(options: BoundaryFirstGateOptions): BoundaryFirstGate {
  const {
    boundaries,
    sourceActivity,
    viewReady,
    dimension,
    resourcesState,
    interacted,
    maxWaitMs = BOUNDARY_FIRST_MAX_WAIT_MS,
    paintGraceMs = BOUNDARY_FIRST_PAINT_GRACE_MS
  } = options;

  const initialVisible = visibleBoundarySourceIds(boundaries.visible.value);
  const startHolding =
    initialVisible.length > 0 &&
    boundaries.status.value !== 'failed' &&
    dimension.value === '2d' &&
    !(interacted?.() ?? false);
  const holding = shallowRef(startHolding);

  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let paintGraceTimer: ReturnType<typeof setTimeout> | null = null;
  let frameFirst: number | null = null;
  let frameSecond: number | null = null;
  let paintScheduled = false;

  const clearPaintGrace = () => {
    if (paintGraceTimer !== null) {
      clearTimeout(paintGraceTimer);
      paintGraceTimer = null;
    }
  };

  const clearTimers = () => {
    if (maxWaitTimer !== null) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
    if (paintGraceTimer !== null) {
      clearTimeout(paintGraceTimer);
      paintGraceTimer = null;
    }
    if (frameFirst !== null) {
      cancelAnimationFrame(frameFirst);
      frameFirst = null;
    }
    if (frameSecond !== null) {
      cancelAnimationFrame(frameSecond);
      frameSecond = null;
    }
  };

  const release = () => {
    if (!holding.value) {
      return;
    }
    clearTimers();
    holding.value = false;
  };

  // 等两帧让浏览器把刚切片完成的省界合成上屏，再启动重业务瓦片下载与解码
  const scheduleReleaseAfterPaint = () => {
    if (!holding.value || paintScheduled) {
      return;
    }
    paintScheduled = true;
    if (paintGraceTimer !== null) {
      clearTimeout(paintGraceTimer);
      paintGraceTimer = null;
    }
    frameFirst = requestAnimationFrame(() => {
      frameFirst = null;
      frameSecond = requestAnimationFrame(() => {
        frameSecond = null;
        release();
      });
    });
  };

  if (holding.value) {
    maxWaitTimer = setTimeout(release, maxWaitMs);

    // 首次目录合并属于默认状态，不放行；之后再变更说明用户主动操作了图层
    let initialCatalogLoaded = resourcesState.value.catalog !== null;
    watch(resourcesState, next => {
      if (!holding.value) {
        return;
      }
      if (!initialCatalogLoaded) {
        if (next.catalog !== null) {
          initialCatalogLoaded = true;
        }
        return;
      }
      release();
    });

    watch(
      () =>
        [
          boundaries.status.value,
          boundaries.visible.value,
          viewReady(),
          dimension.value,
          interacted?.() ?? false,
          sourceActivity.value
        ] as const,
      ([status, visible, ready, currentDimension, hasInteracted, activities]) => {
        if (!holding.value) {
          return;
        }
        const sourceIds = visibleBoundarySourceIds(visible);
        if (sourceIds.length === 0 || status === 'failed' || currentDimension !== '2d' || hasInteracted) {
          release();
          return;
        }
        if (status !== 'ready' || !ready) {
          clearPaintGrace();
          return;
        }
        const observed = sourceIds.map(id => activities.get(id));
        const anyLoading = observed.some(activity => activity !== undefined && activity.finishedAt === null);
        if (anyLoading) {
          clearPaintGrace();
          return;
        }
        // 当前全部可见边界源均已完成切片时直接进入两帧绘制放行
        if (observed.every(activity => activity !== undefined)) {
          scheduleReleaseAfterPaint();
          return;
        }
        // 部分或全部可见边界源暂无切片事件（如命中缓存、空数据或单测假地图）时按兜底时长放行，避免锁死到 maxWaitMs
        if (paintGraceTimer === null && !paintScheduled) {
          paintGraceTimer = setTimeout(() => {
            paintGraceTimer = null;
            const currentLoading = visibleBoundarySourceIds(boundaries.visible.value).some(id => {
              const activity = sourceActivity.value.get(id);
              return activity !== undefined && activity.finishedAt === null;
            });
            if (!currentLoading) {
              scheduleReleaseAfterPaint();
            }
          }, paintGraceMs);
        }
      },
      { immediate: true }
    );
  }

  onScopeDispose(clearTimers);

  return {
    holding: shallowReadonly(holding),
    release
  };
}
