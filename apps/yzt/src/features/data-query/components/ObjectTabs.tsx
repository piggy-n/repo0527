import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from '@element-plus/icons-vue';
import { useResizeObserver } from '@vueuse/core';
import { ElButton, ElTooltip } from 'element-plus';
import { defineComponent, nextTick, type PropType, ref, watch } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import styles from './ObjectTabs.module.scss';

/** 一个页签：查询对象（资源名 年份）和它的结果颜色 */
export interface ObjectTab {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  /** 没勾的对象：置灰 */
  readonly off?: boolean;
  /** 是否带有属性筛选条件（结果页签展示轻量筛选微标） */
  readonly filtered?: boolean;
  /** 条件微标悬停提示（显示该对象的条件摘要） */
  readonly filterTooltip?: string;
}

// 点左右箭头一次滚动可见宽度的这么多
const PAGE_RATIO = 0.8;

/**
 * 查询对象的下划线页签：颜色点 + 资源名 年份 + 可选移除按钮，③ 属性条件和查询结果共用（用户 2026-12-25 统一下划线样式）。
 * 一行放不下时能横向滚动（滚轮、箭头），也能展开换行看全部；当前的滚到看得见
 */
export const ObjectTabs = defineComponent({
  name: 'ObjectTabs',
  props: {
    tabs: { type: Array as PropType<readonly ObjectTab[]>, required: true },
    current: { type: String as PropType<string | null>, default: null },
    label: { type: String, required: true },
    /** 是否在每个页签后显示 × 快捷移除按钮 */
    removable: { type: Boolean, default: false }
  },
  emits: {
    select: (key: string) => typeof key === 'string',
    remove: (key: string) => typeof key === 'string'
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    const expanded = ref(false);
    // 一行放不下；展开时按收起时量的算
    const overflow = ref(false);
    const atStart = ref(true);
    const atEnd = ref(true);

    const measure = () => {
      const list = element.value;
      if (!list || expanded.value) {
        return;
      }
      overflow.value = list.scrollWidth > list.clientWidth + 1;
      atStart.value = list.scrollLeft <= 0;
      atEnd.value = list.scrollLeft + list.clientWidth >= list.scrollWidth - 1;
    };
    useResizeObserver(element, measure);

    const reveal = async (key: string | null) => {
      await nextTick();
      measure();
      if (key === null || expanded.value) {
        return;
      }
      const list = element.value;
      const trigger = list?.querySelector<HTMLElement>(`[data-object-tab="${CSS.escape(key)}"]`);
      const tab = trigger?.parentElement ?? trigger;
      if (!list || !tab) {
        return;
      }
      // 只调自身横向滚动，避免 scrollIntoView 连带滚偏外层面板
      const listRect = list.getBoundingClientRect();
      const tabRect = tab.getBoundingClientRect();
      if (tabRect.left < listRect.left) {
        list.scrollLeft += tabRect.left - listRect.left;
      } else if (tabRect.right > listRect.right) {
        list.scrollLeft += tabRect.right - listRect.right;
      }
    };
    watch(() => props.current, reveal, { immediate: true });
    watch(
      () => props.tabs.map(tab => `${tab.key}:${tab.label}:${tab.filtered ? '1' : '0'}`).join('\0'),
      () => {
        if (props.tabs.length <= 1) {
          expanded.value = false;
          overflow.value = false;
        }
        void reveal(props.current);
      }
    );

    // 竖着滚的滚轮换成横着滚
    const onWheel = (event: WheelEvent) => {
      const list = element.value;
      if (!list || expanded.value || !overflow.value || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
        return;
      }
      event.preventDefault();
      list.scrollLeft += event.deltaY;
    };
    const page = (direction: 1 | -1) => {
      const list = element.value;
      list?.scrollBy({ left: direction * list.clientWidth * PAGE_RATIO, behavior: 'smooth' });
    };
    const toggle = () => {
      expanded.value = !expanded.value;
      if (!expanded.value) {
        void reveal(props.current);
      }
    };

    const renderControls = () => (
      <div class={styles.controls}>
        {!expanded.value && [
          <ElButton
            key="previous"
            link
            icon={ArrowLeft}
            aria-label="向左滚动"
            disabled={atStart.value}
            onClick={() => page(-1)}
          />,
          <ElButton key="next" link icon={ArrowRight} aria-label="向右滚动" disabled={atEnd.value} onClick={() => page(1)} />
        ]}
        <ElButton
          key="expand"
          link
          icon={expanded.value ? ArrowUp : ArrowDown}
          aria-label={expanded.value ? '收起' : '展开全部'}
          aria-expanded={expanded.value}
          onClick={toggle}
        />
      </div>
    );

    return () => (
      <div class={[styles.root, expanded.value && styles.expanded]}>
        <div
          ref={element}
          class={styles.tabs}
          role="tablist"
          aria-label={props.label}
          onWheel={onWheel}
          onScroll={measure}
        >
          {props.tabs.map(tab => {
            const on = tab.key === props.current;
            return (
              <div
                key={tab.key}
                class={[styles.tab, props.removable && styles.tabRemovable, on && styles.on, tab.off && styles.off]}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={on}
                  title={tab.filterTooltip ?? tab.label}
                  class={styles.tabTrigger}
                  data-object-tab={tab.key}
                  onClick={() => emit('select', tab.key)}
                >
                  <span class={styles.dot} style={{ backgroundColor: tab.color }} />
                  <span class={styles.text}>{tab.label}</span>
                  {tab.filtered && (
                    <ElTooltip
                      {...MAP_TOOLTIP_PROPS}
                      content={tab.filterTooltip ?? '已设置属性筛选条件'}
                      placement="top"
                    >
                      <span class={styles.filterBadge} data-tab-filtered aria-label="已设置属性筛选条件">
                        <SvgIcon name="layer-filter" size={10} />
                      </span>
                    </ElTooltip>
                  )}
                </button>
                {props.removable && (
                  <button
                    type="button"
                    class={styles.remove}
                    title="移除"
                    aria-label={`移除页签：${tab.label}`}
                    onClick={(event: MouseEvent) => {
                      event.stopPropagation();
                      emit('remove', tab.key);
                    }}
                  >
                    <SvgIcon name="close" size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {(overflow.value || expanded.value) && renderControls()}
      </div>
    );
  }
});
