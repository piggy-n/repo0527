import { ArrowDown, Check } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { useEventListener } from '@vueuse/core';
import { ElIcon, ElPopover } from 'element-plus';
import { computed, defineComponent, type PropType, ref, watch } from 'vue';
import type { StatField } from '../stat-api';
import type { NonGroupableCondition } from '../stat-model';
import styles from './OverviewDimensionSelect.module.scss';

/**
 * 查询结果「统计图表」副栏右侧紧凑统计维度选择器（方案 B）：
 * - 常规展开态高度 28px，与左侧只读查询条件框等高，零纵向高度增量；
 * - 常规底部面板态浮层向上展开（top-end）防贴底裁切，全屏态向下展开（bottom-end）；
 * - 单维度呈简洁只读芯片，多维度支持一键切换并在底部虚线分组列明不参与分组的非分类筛选条件
 */
export const OverviewDimensionSelect = defineComponent({
  name: 'OverviewDimensionSelect',
  props: {
    fields: { type: Array as PropType<readonly StatField[]>, required: true },
    current: { type: String as PropType<string | null>, default: null },
    valueSummaryByCode: {
      type: Object as PropType<ReadonlyMap<string, string>>,
      required: true
    },
    nonGroupable: {
      type: Array as PropType<readonly NonGroupableCondition[]>,
      required: true
    },
    maximized: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false }
  },
  emits: {
    select: (code: string) => typeof code === 'string'
  },
  setup(props, { emit }) {
    const popover = ref<InstanceType<typeof ElPopover>>();
    const triggerRef = ref<HTMLButtonElement>();
    const open = ref(false);

    useEventListener(document, 'keydown', (event: KeyboardEvent) => {
      if (open.value && event.key === 'Escape') {
        event.preventDefault();
        popover.value?.hide();
        triggerRef.value?.focus();
      }
    });

    const single = computed(() => props.fields.length <= 1);
    const activeIndex = computed(() => {
      const idx = props.fields.findIndex(field => field.code === props.current);
      return idx >= 0 ? idx : 0;
    });
    const activeField = computed(() => props.fields[activeIndex.value] ?? null);

    watch(
      () => [props.disabled, single.value] as const,
      ([isDisabled, isSingle]) => {
        if ((isDisabled || isSingle) && open.value) {
          popover.value?.hide();
        }
      }
    );

    const handleSelect = (code: string) => {
      popover.value?.hide();
      if (code !== props.current) {
        emit('select', code);
      }
    };

    const renderBody = () => {
      const total = props.fields.length;
      const nonGroupable = props.nonGroupable;
      return (
        <div class={styles.body} data-overview-dim-popover>
          <div class={styles.head}>
            <MxTitle level="section">按属性条件切换维度</MxTitle>
            <span class={styles.headCount} data-overview-dim-count>
              {total} 个可选
            </span>
          </div>
          <div class={styles.list} role="listbox" aria-label="可选统计维度">
            {props.fields.map(field => {
              const active = field.code === activeField.value?.code;
              const sub = props.valueSummaryByCode.get(field.code.toUpperCase());
              return (
                <button
                  key={field.code}
                  type="button"
                  role="option"
                  aria-selected={active}
                  class={[styles.option, active && styles.optionActive]}
                  data-overview-dim-option={field.code}
                  onClick={() => handleSelect(field.code)}
                >
                  <span class={styles.optionMain}>
                    <span class={styles.optionTitle} title={field.name}>
                      {field.name}
                    </span>
                    {sub && (
                      <span class={styles.optionSub} title={sub}>
                        {sub}
                      </span>
                    )}
                  </span>
                  {active && (
                    <ElIcon class={styles.optionCheck} aria-hidden="true">
                      <Check />
                    </ElIcon>
                  )}
                </button>
              );
            })}
          </div>
          {nonGroupable.length > 0 && (
            <div class={styles.disabledSection} data-overview-dim-non-groupable>
              <div class={styles.disabledTitle}>以下条件仅作数据筛选，不支持分组统计</div>
              {nonGroupable.map(item => (
                <div key={`${item.code}:${item.name}`} class={styles.disabledRow}>
                  <span class={styles.disabledName} title={item.name}>
                    {item.name}
                  </span>
                  <span class={styles.disabledType}>{item.controlLabel}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    };

    return () => {
      const current = activeField.value;
      if (!current) {
        return null;
      }
      const total = props.fields.length;
      const isSingle = single.value;

      return (
        <div class={styles.root} data-overview-dim-select>
          <span class={styles.divider} aria-hidden="true" />
          <span class={styles.label}>统计维度</span>
          {isSingle ? (
            <span class={styles.singleChip} title={current.name} data-overview-dim-single>
              <span class={styles.singleName}>{current.name}</span>
              <span class={styles.singleBadge}>单维度</span>
            </span>
          ) : (
            <ElPopover
              ref={popover}
              role="dialog"
              trigger="click"
              placement={props.maximized ? 'bottom-end' : 'top-end'}
              width={272}
              disabled={props.disabled}
              popperClass={styles.popper}
              onBefore-enter={() => {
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
                    class={[styles.trigger, open.value && styles.triggerOpen]}
                    disabled={props.disabled}
                    aria-expanded={open.value}
                    aria-label={`切换统计维度，当前：${current.name}`}
                    data-overview-dim-trigger
                  >
                    <span class={styles.triggerName} title={current.name} data-overview-dim-current>
                      {current.name}
                    </span>
                    <span class={styles.pill} data-overview-dim-pill>
                      {activeIndex.value + 1}/{total}
                    </span>
                    <ElIcon class={[styles.chevron, open.value && styles.chevronOpen]} aria-hidden="true">
                      <ArrowDown />
                    </ElIcon>
                  </button>
                ),
                default: renderBody
              }}
            </ElPopover>
          )}
        </div>
      );
    };
  }
});
