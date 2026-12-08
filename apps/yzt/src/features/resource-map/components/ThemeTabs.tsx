import { defineComponent, type PropType } from 'vue';
import type { ThemeChoice } from '../style-registry';
import styles from './ThemeTabs.module.scss';

/** 基本专题在 data-legend-theme 上的写法：专题的 id 是登记的小写字母，不会和它重名 */
export const BASE_THEME_KEY = '$base';

/**
 * 专题标签：资源登记了几套按属性配色时，在展开的子图例最上面一行，只写各专题的名称，单选，点了立即切换；
 * 样子同过滤浮层的字段标签（FeatureFilter）。右侧"图例"页和图层的图例浮层共用，是否出现由上层按条目决定
 */
export const ThemeTabs = defineComponent({
  name: 'ThemeTabs',
  props: {
    themes: { type: Array as PropType<readonly ThemeChoice[]>, required: true },
    /** 当前专题；基本专题是 undefined */
    theme: { type: String as PropType<string | undefined>, default: undefined }
  },
  emits: {
    select: (theme: string | undefined) => theme === undefined || typeof theme === 'string'
  },
  setup(props, { emit }) {
    return () => (
      <div class={styles.themes} role="tablist" aria-label="配色的专题" data-legend-themes>
        {props.themes.map(choice => {
          const selected = choice.id === props.theme;
          const key = choice.id ?? BASE_THEME_KEY;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              class={[styles.theme, selected && styles.selected]}
              aria-selected={selected}
              title={choice.label}
              data-legend-theme={key}
              onClick={() => {
                if (!selected) {
                  emit('select', choice.id);
                }
              }}
            >
              <span class={styles.label}>{choice.label}</span>
            </button>
          );
        })}
      </div>
    );
  }
});
