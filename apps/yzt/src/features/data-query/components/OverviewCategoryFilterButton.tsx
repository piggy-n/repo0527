import { Filter, Search } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { useEventListener } from '@vueuse/core';
import { ElCheckbox, ElIcon, ElInput, ElPopover } from 'element-plus';
import { computed, defineComponent, type PropType, ref } from 'vue';
import type { StatAggregateItem } from '../stat-api';
import { formatAreaSmart, formatStatInt, formatStatRatio } from '../stat-model';
import styles from './StatCategoryFilterButton.module.scss';

/** 统计图表分类筛选模式：默认前 11 项 + 其余合并 / 显示全部明细 / 按勾选聚焦 */
export type OverviewCategoryFilter =
  | { readonly mode: 'top11' }
  | { readonly mode: 'all' }
  | { readonly mode: 'custom'; readonly codes: readonly string[] };

/**
 * 统计图表长尾分类（「其余 N 个二级类」/ 普通多分类）明细查看与筛选浮层：
 * 支持切换默认前 11 项（合并其余）、显示全部、关键词搜索与按分类勾选实时联动环形图与柱状图
 */
export const OverviewCategoryFilterButton = defineComponent({
  name: 'OverviewCategoryFilterButton',
  props: {
    items: { type: Array as PropType<readonly StatAggregateItem[]>, required: true },
    filter: { type: Object as PropType<OverviewCategoryFilter>, required: true },
    supportsArea: { type: Boolean, required: true },
    colorOf: { type: Function as PropType<(code: string) => string>, required: true }
  },
  emits: {
    'update:filter': (next: OverviewCategoryFilter) => typeof next === 'object'
  },
  setup(props, { emit, expose }) {
    const popover = ref<InstanceType<typeof ElPopover>>();
    const triggerRef = ref<HTMLButtonElement>();
    const open = ref(false);
    const keyword = ref('');

    useEventListener(document, 'keydown', (event: KeyboardEvent) => {
      if (open.value && event.key === 'Escape') {
        event.preventDefault();
        popover.value?.hide();
        triggerRef.value?.focus();
      }
    });

    const selectedSet = computed((): ReadonlySet<string> => {
      if (props.filter.mode === 'all') {
        return new Set(props.items.map(item => item.code));
      }
      if (props.filter.mode === 'top11') {
        return new Set(props.items.slice(0, 11).map(item => item.code));
      }
      return new Set(props.filter.codes);
    });

    const matchedItems = computed(() => {
      const word = keyword.value.trim().toLowerCase();
      if (word === '') {
        return props.items;
      }
      return props.items.filter(
        item => item.name.toLowerCase().includes(word) || item.code.toLowerCase().includes(word)
      );
    });

    const toggleCode = (code: string) => {
      const nextSet = new Set(selectedSet.value);
      if (nextSet.has(code)) {
        nextSet.delete(code);
      } else {
        nextSet.add(code);
      }
      const ordered = props.items.filter(item => nextSet.has(item.code)).map(item => item.code);
      if (ordered.length === props.items.length) {
        emit('update:filter', { mode: 'all' });
        return;
      }
      emit('update:filter', { mode: 'custom', codes: ordered });
    };

    const formatMetric = (item: StatAggregateItem): string => {
      if (props.supportsArea) {
        const fmt = formatAreaSmart(item.sum);
        return `${fmt.value}${fmt.unit} · ${formatStatRatio(item.ratio)}`;
      }
      return `${formatStatInt(item.count)}个 · ${formatStatRatio(item.ratio)}`;
    };

    const openPopover = () => {
      if (!open.value) {
        triggerRef.value?.click();
      }
    };

    expose({ open: openPopover });

    const renderBody = () => {
      const total = props.items.length;
      const mode = props.filter.mode;
      const selected = selectedSet.value;
      const matched = matchedItems.value;
      const headBadge =
        mode === 'all' ? `全部 ${total}` : mode === 'top11' ? `前 11 / ${total}` : `${selected.size} / ${total}`;

      return (
        <div class={styles.body} data-overview-category-popover>
          <div class={styles.head}>
            <MxTitle level="section">全部分类明细</MxTitle>
            <span class={styles.headCount} data-overview-category-popover-count>
              {headBadge}
            </span>
          </div>

          <div class={styles.presets}>
            <div class={styles.presetGroup} role="group" aria-label="快捷展示">
              <button
                type="button"
                class={[styles.presetBtn, mode === 'top11' && styles.presetActive]}
                aria-pressed={mode === 'top11'}
                data-overview-cat-preset="top11"
                onClick={() => emit('update:filter', { mode: 'top11' })}
              >
                前 11 项
              </button>
              <button
                type="button"
                class={[styles.presetBtn, mode === 'all' && styles.presetActive]}
                aria-pressed={mode === 'all'}
                data-overview-cat-preset="all"
                onClick={() => emit('update:filter', { mode: 'all' })}
              >
                全部 ({total})
              </button>
            </div>
            <button
              type="button"
              class={styles.clearBtn}
              disabled={selected.size === 0}
              data-overview-cat-clear
              onClick={() => emit('update:filter', { mode: 'custom', codes: [] })}
            >
              清空
            </button>
          </div>

          <div class={styles.searchBar}>
            <ElInput
              modelValue={keyword.value}
              size="small"
              clearable
              prefixIcon={Search}
              placeholder="搜索分类名称或代码"
              aria-label="搜索统计分类"
              onUpdate:modelValue={(value: string) => (keyword.value = value)}
            />
          </div>

          <ul class={styles.list} aria-label="全部分类列表">
            {matched.map(item => {
              const checked = selected.has(item.code);
              return (
                <li key={item.code} class={styles.row} data-overview-cat-item={item.code}>
                  <ElCheckbox
                    class={styles.checkbox}
                    modelValue={checked}
                    onUpdate:modelValue={() => toggleCode(item.code)}
                  >
                    <span class={styles.rowContent}>
                      <span
                        class={[styles.dot, !checked && styles.dotUnchecked]}
                        style={checked ? { backgroundColor: props.colorOf(item.code) } : undefined}
                      />
                      <span class={styles.name} title={item.name}>
                        {item.name}
                      </span>
                      <span class={styles.metric}>{formatMetric(item)}</span>
                    </span>
                  </ElCheckbox>
                </li>
              );
            })}
            {matched.length === 0 && <li class={styles.empty}>无匹配分类</li>}
          </ul>
        </div>
      );
    };

    return () => {
      const total = props.items.length;
      const mode = props.filter.mode;
      const badge =
        mode === 'all' ? `全部 ${total}` : mode === 'top11' ? `11/${total}` : `${props.filter.codes.length}/${total}`;
      const active = mode !== 'top11' || open.value;

      return (
        <ElPopover
          ref={popover}
          role="dialog"
          trigger="click"
          placement="bottom-end"
          width={308}
          disabled={total === 0}
          popperClass={styles.popper}
          onBefore-enter={() => {
            keyword.value = '';
            open.value = true;
          }}
          onBefore-leave={() => {
            open.value = false;
          }}
        >
          {{
            reference: () => (
              <button
                ref={triggerRef}
                type="button"
                class={[styles.trigger, active && styles.triggerActive]}
                aria-expanded={open.value}
                data-overview-category-trigger
              >
                <ElIcon class={styles.triggerIcon}>
                  <Filter />
                </ElIcon>
                <span>筛选</span>
                <span class={styles.badge} data-overview-category-count>
                  {badge}
                </span>
              </button>
            ),
            default: renderBody
          }}
        </ElPopover>
      );
    };
  }
});
