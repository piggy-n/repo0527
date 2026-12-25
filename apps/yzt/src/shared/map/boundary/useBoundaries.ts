import type { StyleGroup } from '@mx/map-core';
import { MAP_RUNTIME_PRELOAD } from '@mx/map-vue';
import { computed, type ComputedRef, hasInjectionContext, inject, shallowRef } from 'vue';
import type { PreferenceScope } from '../../storage/preference-scope';
import { usePreference } from '../../storage/use-preference';
import { tryUseQueryClient, useRegionGeometryQuery } from '../region/queries';
import { storedBoundariesSchema } from './boundary-preference';
import {
  BOUNDARY_OPTIONS,
  boundaryGroup,
  type BoundaryLevel,
  type BoundaryOption,
  type BoundaryState,
  INITIAL_BOUNDARY_STATE
} from './boundary-style';

/** 边界几何数据的加载状态；本地静态数据或无查询缓存时恒为 ready */
export type BoundaryLoadStatus = 'idle' | 'loading' | 'ready' | 'failed';

/** 行政区边界的拥有者（ADR 0033）：状态随页面，面板通过 props 拿到它，页面把推导函数绑定到 boundaries 分组 */
export interface Boundaries {
  readonly options: readonly BoundaryOption[];
  /** 每一级是否显示 */
  readonly visible: ComputedRef<Readonly<Record<BoundaryLevel, boolean>>>;
  /** 三级共用的透明度（0～1） */
  readonly opacity: ComputedRef<number>;
  /** 接口边界几何的加载状态 */
  readonly status: ComputedRef<BoundaryLoadStatus>;
  readonly setVisible: (level: BoundaryLevel, visible: boolean) => void;
  /** 不在 0～1 之间时直接抛错 */
  readonly setOpacity: (value: number) => void;
  /** 接口几何加载失败时重新拉取 */
  readonly retry: () => void;
  readonly deriveGroup: () => StyleGroup;
}

export interface UseBoundariesOptions {
  /** 页面提供时记住上次的级别和透明度（ADR 0042）；不提供时不读不写 */
  readonly preferences?: PreferenceScope | null;
  /** 初始显示的级别；不传时只显示省界 */
  readonly initialVisible?: Partial<Record<BoundaryLevel, boolean>>;
  /** 数据来源：有查询缓存时默认走区划边界接口（api）；开发页与纯本地模块传 local 沿用本地静态文件 */
  readonly source?: 'api' | 'local';
}

function anyVisible({ visible }: BoundaryState): boolean {
  return visible.province || visible.city || visible.county;
}

/** 创建行政区边界的拥有者，在页面的 setup 中调用；进入页面时按初始级别显示，存下的偏好读到后替换一次 */
export function useBoundaries(options: UseBoundariesOptions = {}): Boundaries {
  const { preferences, initialVisible, source = 'api' } = options;
  const initial: BoundaryState = initialVisible
    ? { visible: { ...INITIAL_BOUNDARY_STATE.visible, ...initialVisible }, opacity: INITIAL_BOUNDARY_STATE.opacity }
    : INITIAL_BOUNDARY_STATE;
  // 状态不可变，变化时整体替换；值没变时不替换，推导不会重新执行
  const state = shallowRef<BoundaryState>(initial);

  // 有查询缓存时接入全量区划几何：初始存在可见边界（默认省界）时立即拉取，避免被默认业务图层和 2 秒兜底拖慢；
  // 初始全部关闭且带地图预加载器时，等画面稳定后空闲预加载，偏好恢复或用户手动勾选时立即拉取
  const queryClient = source === 'local' ? null : tryUseQueryClient();
  const hasPreloader = hasInjectionContext() && inject(MAP_RUNTIME_PRELOAD, null) !== null;
  const eager = shallowRef(!hasPreloader || anyVisible(initial));
  const geometryQuery = queryClient ? useRegionGeometryQuery(() => eager.value) : null;

  if (preferences) {
    usePreference(preferences, {
      name: 'boundaries',
      version: 1,
      schema: storedBoundariesSchema,
      snapshot: () => state.value,
      restore: stored => {
        if (stored) {
          state.value = stored;
          if (anyVisible(stored)) {
            eager.value = true;
          }
        }
      }
    });
  }

  const status = computed((): BoundaryLoadStatus => {
    if (!geometryQuery || geometryQuery.data.value !== undefined) {
      return 'ready';
    }
    if (geometryQuery.isFetching.value) {
      return 'loading';
    }
    return geometryQuery.isError.value ? 'failed' : 'idle';
  });

  const retry = () => {
    if (!geometryQuery) {
      return;
    }
    if (!eager.value) {
      eager.value = true;
      return;
    }
    if (!geometryQuery.isFetching.value) {
      void geometryQuery.refetch();
    }
  };

  const setVisible = (level: BoundaryLevel, visible: boolean) => {
    const current = state.value;
    if (visible) {
      if (!eager.value) {
        eager.value = true;
      } else if (geometryQuery && geometryQuery.isError.value && !geometryQuery.isFetching.value) {
        void geometryQuery.refetch();
      }
    }
    if (current.visible[level] !== visible) {
      state.value = { ...current, visible: { ...current.visible, [level]: visible } };
    }
  };

  const setOpacity = (value: number) => {
    if (!(Number.isFinite(value) && value >= 0 && value <= 1)) {
      throw new RangeError(`边界的透明度应在 0～1 之间，收到 ${value}`);
    }
    if (value !== state.value.opacity) {
      state.value = { ...state.value, opacity: value };
    }
  };

  return {
    options: BOUNDARY_OPTIONS,
    visible: computed(() => state.value.visible),
    opacity: computed(() => state.value.opacity),
    status,
    setVisible,
    setOpacity,
    retry,
    deriveGroup: () =>
      geometryQuery
        ? boundaryGroup(state.value, geometryQuery.data.value?.collections ?? null)
        : boundaryGroup(state.value)
  };
}
