import { defineComponent, type PropType } from 'vue';
import type { SwipeEntry, SwipeSideEntries } from '@/features/resource-map/composables/useYearCompare';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { SWIPE_TAG_GAP, SWIPE_TAG_OPEN_MIN, type SwipeTagBounds, summaryYears, swipeTagRooms } from './swipe-year-tags';
import styles from './SwipeYearTags.module.scss';

/**
 * 卷帘的年份卡（ADR 0196 第 2 节）：地图左右两半的下角、底边和状态栏齐平，挨着分隔条。收起时一行年份，展开后列表往上长，
 * 每行 年份 · 图层名；两侧以分隔条为轴镜像（用户 2026-12-17）；两侧一起展开、收起，状态由页面持有。这一侧没有对比的年份、放不下时不显示。
 * 不画色块：年份轮廓默认关、颜色能改，色块说不清是什么（用户 2026-12-16）
 */
export const SwipeYearTags = defineComponent({
  name: 'SwipeYearTags',
  props: {
    entries: { type: Object as PropType<SwipeSideEntries>, required: true },
    /** 分隔条在地图宽度上的比例 */
    position: { type: Number, required: true },
    /** 地图（页面根元素）的宽度 */
    width: { type: Number, required: true },
    /** 地图上空出来的横向范围 */
    bounds: { type: Object as PropType<SwipeTagBounds>, required: true },
    open: { type: Boolean, default: false }
  },
  emits: {
    'update:open': (open: boolean) => typeof open === 'boolean'
  },
  setup(props, { emit }) {
    const renderSide = (side: 'left' | 'right', items: readonly SwipeEntry[], room: number | null) => {
      if (items.length === 0 || room === null) {
        return null;
      }
      const { open } = props;
      const divider = props.position * props.width;
      const { shown, more } = summaryYears([...new Set(items.map(item => item.year))], room);
      return (
        <div
          key={side}
          class={[styles.tags, open && styles.open, side === 'left' && styles.left]}
          style={{
            ...(side === 'left'
              ? { right: `${props.width - divider + SWIPE_TAG_GAP}px` }
              : { left: `${divider + SWIPE_TAG_GAP}px` }),
            maxWidth: `${room}px`,
            minWidth: open ? `${Math.min(SWIPE_TAG_OPEN_MIN, room)}px` : undefined
          }}
          data-swipe-tags={side}
        >
          {open && (
            <ul class={styles.list} aria-label={side === 'left' ? '左侧对比的图层' : '右侧对比的图层'}>
              {items.map(item => (
                <li key={`${item.code}@${item.year}`} class={styles.row}>
                  <span class={styles.year}>{item.year}</span>
                  <span class={styles.name} title={item.name}>
                    {item.name}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            class={styles.head}
            aria-expanded={open}
            aria-label={open ? '收起对比的年份' : '展开对比的年份'}
            onClick={() => emit('update:open', !open)}
          >
            <span class={styles.years}>
              {shown.map(year => (
                <span key={year}>{year}</span>
              ))}
              {more > 0 && <span class={styles.more}>{`+${more}`}</span>}
            </span>
            <SvgIcon class={styles.caret} name="dashboard-chevron" size={12} rotate={open ? 90 : 270} />
          </button>
        </div>
      );
    };

    return () => {
      const rooms = swipeTagRooms(props.position * props.width, props.bounds);
      return [
        renderSide('left', props.entries.left, rooms.left),
        renderSide('right', props.entries.right, rooms.right)
      ];
    };
  }
});
