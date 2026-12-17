import { computed, shallowRef, watch } from 'vue';
import {
  defaultSwipeSide,
  drawnYears,
  type ResourceLayersState,
  type SwipeSide,
  type SwipeSideOf
} from '../resource-layers';

/** 几个年份怎样一起看（ADR 0195）：叠加或卷帘 */
export type CompareMode = 'overlay' | 'swipe';

export interface YearCompareOptions {
  /** 资源的显示状态：默认的一侧按画着的年份算 */
  readonly state: () => ResourceLayersState;
  /** 卷帘用不了（三维开着地形，ADR 0195 第 2 节）：按钮灰着，已经在卷帘的按叠加画 */
  readonly blocked?: () => boolean;
}

const sideKey = (code: string, year: number) => `${code}@${year}`;

/** 卷帘时一侧对比的一项：资源的一年 */
export interface SwipeEntry {
  readonly code: string;
  readonly name: string;
  readonly year: number;
}

/** 卷帘时两侧各自对比的资源和年份（ADR 0196 第 2 节）：按年份从早到晚，同一年按图层的顺序 */
export interface SwipeSideEntries {
  readonly left: readonly SwipeEntry[];
  readonly right: readonly SwipeEntry[];
}

const NO_SIDE_ENTRIES: SwipeSideEntries = { left: [], right: [] };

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
  // 图层里有资源（隐藏的也算）：都移出后没有可对比的，退出卷帘、回到叠加，再加图层时从叠加开始（用户 2026-12-16）
  const hasResources = computed(() => [...options.state().displays.values()].some(display => display.added));
  // 选了卷帘以后才读资源：页面在资源图层之前创建它，建立时不能读状态
  watch(
    () => mode.value === 'swipe' && hasResources.value,
    (now, before) => {
      if (before && !now) {
        mode.value = 'overlay';
      }
    }
  );
  // 实际在卷帘：选了卷帘、没被挡住、有资源
  const swiping = computed(() => mode.value === 'swipe' && !blocked.value && hasResources.value);

  const sideOf: SwipeSideOf = (code, year) =>
    overrides.value.get(sideKey(code, year)) ?? defaultSwipeSide(options.state().displays.get(code), year);

  // 两侧的年份卡列的（ADR 0196 第 2 节）：只算画着两年以上的资源，两侧都画的年份不算
  const sideEntries = computed((): SwipeSideEntries => {
    if (!swiping.value) {
      return NO_SIDE_ENTRIES;
    }
    const { order, displays, catalog } = options.state();
    const sides: Record<'left' | 'right', (SwipeEntry & { readonly rank: number })[]> = { left: [], right: [] };
    order.forEach((code, rank) => {
      const drawn = drawnYears(displays.get(code));
      const name = catalog?.resources.get(code)?.name;
      if (drawn.length < 2 || name === undefined) {
        return;
      }
      for (const year of drawn) {
        const side = sideOf(code, year);
        if (side !== 'both') {
          sides[side].push({ code, name, year, rank });
        }
      }
    });
    const sorted = (items: readonly (SwipeEntry & { readonly rank: number })[]) =>
      items.toSorted((a, b) => a.year - b.year || a.rank - b.rank).map(({ code, name, year }) => ({ code, name, year }));
    return { left: sorted(sides.left), right: sorted(sides.right) };
  });
  // 年份卡展开着：两侧一起，默认收起
  const tagsOpen = shallowRef(false);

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
    /** 卷帘时两侧的年份卡列的；叠加时两侧都是空的 */
    sideEntries,
    /** 年份卡展开着 */
    tagsOpen,
    setTagsOpen: (open: boolean): void => {
      tagsOpen.value = open;
    },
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
