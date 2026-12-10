import { defineComponent, nextTick, type PropType, ref, watch } from 'vue';
import styles from './ObjectTabs.module.scss';

/** 一个页签：查询对象（资源名 年份）和它的结果颜色 */
export interface ObjectTab {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  /** 没勾的对象：置灰 */
  readonly off?: boolean;
}

/**
 * 查询对象的胶囊页签：颜色点 + 资源名 年份，放不下时横向滚动，当前的滚到看得见；
 * ③ 属性条件和结果栏共用（用户 2026-12-09）
 */
export const ObjectTabs = defineComponent({
  name: 'ObjectTabs',
  props: {
    tabs: { type: Array as PropType<readonly ObjectTab[]>, required: true },
    current: { type: String as PropType<string | null>, default: null },
    label: { type: String, required: true }
  },
  emits: {
    select: (key: string) => typeof key === 'string'
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();

    watch(
      () => props.current,
      async key => {
        await nextTick();
        if (key === null) {
          return;
        }
        const tab = element.value?.querySelector<HTMLElement>(`[data-object-tab="${CSS.escape(key)}"]`);
        tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      },
      { immediate: true }
    );

    return () => (
      <div ref={element} class={styles.tabs} role="tablist" aria-label={props.label}>
        {props.tabs.map(tab => {
          const on = tab.key === props.current;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={on}
              title={tab.label}
              class={[styles.tab, on && styles.on, tab.off && styles.off]}
              data-object-tab={tab.key}
              onClick={() => emit('select', tab.key)}
            >
              <span class={styles.dot} style={{ backgroundColor: tab.color }} />
              <span class={styles.text}>{tab.label}</span>
            </button>
          );
        })}
      </div>
    );
  }
});
