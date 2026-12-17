// 卷帘的年份卡（ADR 0196 第 2 节）怎样放：纯函数，组件只交给它量到的尺寸

/** 卡片离分隔条、离两边的面板的距离 */
export const SWIPE_TAG_GAP = 12;
/** 这一半放不下这么宽时不显示 */
export const SWIPE_TAG_MIN = 96;
/** 卡片最宽 */
export const SWIPE_TAG_MAX = 320;
/** 展开时至少这么宽，放得下 色块 · 年份 · 一段名称 */
export const SWIPE_TAG_OPEN_MIN = 200;

// 收起时一个年份（色块、间距、四位数字）约占的宽度，和左右内边距、展开按钮
const YEAR_WIDTH = 52;
const HEAD_EXTRA = 20 + 28;

/** 地图上空出来的一段（页面坐标里的横向范围）：左边是资源面板的右边，右边是右侧面板或底图卡片的左边 */
export interface SwipeTagBounds {
  readonly left: number;
  readonly right: number;
}

/** 两侧卡片能有多宽；放不下的一侧为 null */
export interface SwipeTagRooms {
  readonly left: number | null;
  readonly right: number | null;
}

// 一侧的空位能放多宽
const roomOf = (width: number) => (width < SWIPE_TAG_MIN ? null : Math.min(width, SWIPE_TAG_MAX));

/** 分隔条在 divider（像素）时两侧卡片能有多宽：不越过分隔条、不压两边的面板，最宽 SWIPE_TAG_MAX */
export function swipeTagRooms(divider: number, bounds: SwipeTagBounds): SwipeTagRooms {
  return {
    left: roomOf(divider - SWIPE_TAG_GAP - bounds.left),
    right: roomOf(bounds.right - divider - SWIPE_TAG_GAP)
  };
}

/** 收起时那一行写哪几年：放不下的折成 +N（more），至少写一年 */
export function summaryYears(years: readonly number[], room: number): { readonly shown: number[]; readonly more: number } {
  const fit = Math.max(1, Math.floor((room - HEAD_EXTRA) / YEAR_WIDTH));
  if (years.length <= fit) {
    return { shown: [...years], more: 0 };
  }
  // 留一个位置给 +N
  const shown = years.slice(0, Math.max(1, fit - 1));
  return { shown, more: years.length - shown.length };
}
