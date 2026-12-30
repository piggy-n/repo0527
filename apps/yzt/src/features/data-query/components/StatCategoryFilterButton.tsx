import { Filter, Search } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { useEventListener } from '@vueuse/core';
import { ElCheckbox, ElIcon, ElInput, ElPopover } from 'element-plus';
import { computed, defineComponent, type PropType, ref } from 'vue';
import type { StatIndicatorCode, StatSeriesItem } from '../stat-api';
import { formatMeasure, formatStatRatio, statSeriesPresetsOf } from '../stat-model';
import styles from './StatCategoryFilterButton.module.scss';

/**
 * 多区划柱折组合图的折线分类筛选浮层：
 * 支持自适应前 N 项 / 全选快捷筛选、搜索过滤与单分类勾选，勾选后即时更新叠加折线
 */
export const StatCategoryFilterButton = defineComponent({
  name: 'StatCategoryFilterButton',
  props: {
    series: { type: Array as PropType<readonly StatSeriesItem[]>, required: true },
    selectedCodes: { type: Array as PropType<readonly string[]>, required: true },
    indicator: { type: String as PropType<StatIndicatorCode>, required: true },
    unit: { type: String, required: true },
    totalSum: { type: Number, required: true },
    colorOf: { type: Function as PropType<(code: string) => string>, required: true }
  },
  emits: {
    'update:selectedCodes': (codes: readonly string[]) => Array.isArray(codes)
  },
  setup(props, { emit }) {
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

    const selectedSet = computed(() => new Set(props.selectedCodes));
    const presets = computed(() => statSeriesPresetsOf(props.series.length));

    const matchedSeries = computed(() => {
      const word = keyword.value.trim().toLowerCase();
      if (word === '') {
        return props.series;
      }
      return props.series.filter(
        item => item.name.toLowerCase().includes(word) || item.code.toLowerCase().includes(word)
      );
    });

    const isPresetActive = (count: number): boolean => {
      const target = props.series.slice(0, Math.min(count, props.series.length));
      return (
        target.length === selectedSet.value.size && target.every(item => selectedSet.value.has(item.code))
      );
    };

    const applyPreset = (count: number) => {
      emit(
        'update:selectedCodes',
        props.series.slice(0, Math.min(count, props.series.length)).map(item => item.code)
      );
    };

    const toggleSeriesCode = (code: string) => {
      const nextSet = new Set(selectedSet.value);
      if (nextSet.has(code)) {
        nextSet.delete(code);
      } else {
        nextSet.add(code);
      }
      // 按 series 规范顺序输出，保持图例顺序与配色稳定
      emit(
        'update:selectedCodes',
        props.series.filter(item => nextSet.has(item.code)).map(item => item.code)
      );
    };

    const formatMetric = (item: StatSeriesItem): string => {
      const fmt = formatMeasure(item.totalSum, props.indicator, props.unit);
      const ratio = props.totalSum > 0 ? Number(((item.totalSum / props.totalSum) * 100).toFixed(2)) : 0;
      const measure = fmt.unit ? `${fmt.value}${fmt.unit}` : fmt.value;
      return `${measure} · ${formatStatRatio(ratio)}`;
    };

    const renderBody = () => {
      const selected = selectedSet.value;
      const total = props.series.length;
      const matched = matchedSeries.value;

      return (
        <div class={styles.body} data-stat-category-filter-popover>
          <div class={styles.head}>
            <MxTitle level="section">筛选折线分类</MxTitle>
            <span class={styles.headCount} data-stat-category-popover-count>
              {selected.size} / {total}
            </span>
          </div>

          <div class={styles.presets}>
            <div class={styles.presetGroup} role="group" aria-label="快捷筛选">
              {presets.value.map(preset => {
                const active = isPresetActive(preset.count);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    class={[styles.presetBtn, active && styles.presetActive]}
                    aria-pressed={active}
                    data-stat-cat-preset={preset.id}
                    onClick={() => applyPreset(preset.count)}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              class={styles.clearBtn}
              disabled={selected.size === 0}
              data-stat-cat-clear
              onClick={() => emit('update:selectedCodes', [])}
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
              aria-label="搜索折线分类"
              onUpdate:modelValue={(value: string) => (keyword.value = value)}
            />
          </div>

          <ul class={styles.list} aria-label="统计分类列表">
            {matched.map(item => {
              const checked = selected.has(item.code);
              return (
                <li key={item.code} class={styles.row} data-stat-cat-item={item.code}>
                  <ElCheckbox
                    class={styles.checkbox}
                    modelValue={checked}
                    onUpdate:modelValue={() => toggleSeriesCode(item.code)}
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
      const total = props.series.length;
      const count = selectedSet.value.size;
      const active = count < total || open.value;

      return (
        <ElPopover
          ref={popover}
          role="dialog"
          trigger="click"
          placement="top-end"
          width={296}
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
                data-stat-category-filter-trigger
              >
                <ElIcon class={styles.triggerIcon}>
                  <Filter />
                </ElIcon>
                <span>筛选分类</span>
                <span class={styles.badge} data-stat-category-count>
                  {count}/{total}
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
