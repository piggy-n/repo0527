import { computed, shallowRef } from 'vue';
import { defaultSwipeSide, type ResourceLayersState, type SwipeSide, type SwipeSideOf } from '../resource-layers';

/** 几个年份怎样一起看（ADR 0195）：叠加或卷帘 */
export type CompareMode = 'overlay' | 'swipe';

export interface YearCompareOptions {
  /** 资源的显示状态：默认的一侧按画着的年份算 */
  readonly state: () => ResourceLayersState;
  /** 卷帘用不了（三维开着地形，ADR 0195 第 2 节）：按钮灰着，已经在卷帘的按叠加画 */
  readonly blocked?: () => boolean;
}

const sideKey = (code: string, year: number) => `${code}@${year}`;

/**
 * 多时相对比的视图状态（ADR 0195）：模式、分隔条、每年改过的一侧。只在这次打开页面期间记住，不进偏好；
 * 拥有者按 swipeSideOf 推导图层，视图按 position 裁剪
 */
export function useYearCompare(options: YearCompareOptions) {
  const mode = shallowRef<CompareMode>('overlay');
  // 分隔条在地图宽度上的比例
  const position = shallowRef(0.5);
  const overrides = shallowRef<ReadonlyMap<string, SwipeSide>>(new Map());

  const blocked = computed(() => options.blocked?.() ?? false);
  // 实际在卷帘：选了卷帘、没被挡住
  const swiping = computed(() => mode.value === 'swipe' && !blocked.value);

  const sideOf: SwipeSideOf = (code, year) =>
    overrides.value.get(sideKey(code, year)) ?? defaultSwipeSide(options.state().displays.get(code), year);

  return {
    mode,
    position,
    blocked,
    swiping,
    /** 卷帘时各年份的一侧，给拥有者和图例；叠加时为 undefined */
    swipeSideOf: (): SwipeSideOf | undefined => (swiping.value ? sideOf : undefined),
    /** 卷帘时视图的分隔条；叠加时为 null */
    clipPosition: computed(() => (swiping.value ? position.value : null)),
    sideOf,
    setMode: (next: CompareMode): void => {
      if (next === 'swipe' && blocked.value) {
        throw new Error('三维开着地形时不能卷帘');
      }
      mode.value = next;
    },
    setPosition: (next: number): void => {
      const clamped = Math.min(Math.max(next, 0), 1);
      if (clamped !== position.value) {
        position.value = clamped;
      }
    },
    /** 改一年的一侧；改回默认的一侧时不再记着 */
    setSide: (code: string, year: number, side: SwipeSide): void => {
      const key = sideKey(code, year);
      const next = new Map(overrides.value);
      if (side === defaultSwipeSide(options.state().displays.get(code), year)) {
        next.delete(key);
      } else {
        next.set(key, side);
      }
      overrides.value = next;
    }
  };
}

export type YearCompare = ReturnType<typeof useYearCompare>;
