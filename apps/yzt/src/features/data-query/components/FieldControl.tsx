import { ElDatePicker, ElInput, ElInputNumber, ElOption, ElSelect, ElTreeSelect } from 'element-plus';
import { defineComponent, type PropType } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import type { AttributeField } from '../api';
import {
  type FieldValue,
  JOIN_LABELS,
  leafCodes,
  OPERATOR_LABELS,
  TEXT_OPERATORS,
  type TextItem,
  type TextOperator
} from '../conditions';
import styles from './ConditionForm.module.scss';

const TREE_PROPS = { value: 'code', label: 'name', children: 'children' } as const;

const isRange = (value: unknown): value is [string, string] =>
  Array.isArray(value) && value.length === 2 && value.every(item => typeof item === 'string');

/** 一个字段的控件：选择框（字典项，可以选一组）、输入框（几项，或 / 且）、面积型（最小~最大）、日期型（起止） */
export const FieldControl = defineComponent({
  name: 'FieldControl',
  props: {
    field: { type: Object as PropType<AttributeField>, required: true },
    value: { type: Object as PropType<FieldValue>, required: true }
  },
  emits: {
    update: (value: FieldValue) => typeof value === 'object'
  },
  setup(props, { emit }) {
    const renderInput = (items: readonly TextItem[], join: 'AND' | 'OR') => {
      const label = props.field.name;
      const setItems = (next: readonly TextItem[]) => emit('update', { control: 'INPUT', items: next, join });
      const setItem = (index: number, patch: Partial<TextItem>) => {
        const item = items[index];
        if (item) {
          setItems(items.with(index, { ...item, ...patch }));
        }
      };
      return (
        <div class={[styles.multi, items.length > 1 && styles.group]}>
          {items.map((item, index) => [
            index > 0 && (
              <button
                key={`join-${index}`}
                type="button"
                class={styles.join}
                aria-label={`${label}的几项之间：${JOIN_LABELS[join]}，点击切换`}
                onClick={() => emit('update', { control: 'INPUT', items, join: join === 'OR' ? 'AND' : 'OR' })}
              >
                {JOIN_LABELS[join]}
              </button>
            ),
            <div key={`item-${index}`} class={styles.row}>
              <ElInput
                class={styles.input}
                modelValue={item.text}
                clearable
                placeholder="请输入"
                aria-label={label}
                onUpdate:modelValue={(text: string) => setItem(index, { text })}
              >
                {{
                  prepend: () => (
                    <ElSelect
                      class={styles.operator}
                      modelValue={item.operator}
                      aria-label={`${label}的运算`}
                      onUpdate:modelValue={(operator: TextOperator) => setItem(index, { operator })}
                    >
                      {TEXT_OPERATORS.map(operator => (
                        <ElOption key={operator} value={operator} label={OPERATOR_LABELS[operator]} />
                      ))}
                    </ElSelect>
                  )
                }}
              </ElInput>
              {items.length > 1 && (
                <button
                  type="button"
                  class={styles.itemRemove}
                  aria-label={`删除${label}的第 ${index + 1} 项`}
                  onClick={() => setItems(items.filter((_, other) => other !== index))}
                >
                  <SvgIcon name="close" size={12} />
                </button>
              )}
            </div>
          ])}
          <button
            type="button"
            class={styles.itemAdd}
            onClick={() => setItems([...items, { operator: 'LIKE', text: '' }])}
          >
            + 再加一项
          </button>
        </div>
      );
    };

    return () => {
      const { field, value } = props;
      switch (value.control) {
        case 'SELECT':
          return (
            <ElTreeSelect
              class={styles.control}
              modelValue={[...value.values]}
              data={field.options as unknown as Record<string, unknown>[]}
              props={TREE_PROPS}
              nodeKey="code"
              multiple
              showCheckbox
              filterable
              clearable
              collapseTags
              collapseTagsTooltip
              maxCollapseTags={2}
              placeholder="请选择"
              aria-label={field.name}
              // ElTreeSelect 的类型没有声明这个事件
              {...{
                'onUpdate:modelValue': (codes: unknown) =>
                  emit('update', {
                    control: 'SELECT',
                    values: Array.isArray(codes) ? leafCodes(field.options, codes.map(String)) : []
                  })
              }}
            />
          );
        case 'INPUT':
          return renderInput(value.items, value.join);
        case 'AREA':
          return (
            <div class={styles.range}>
              <ElInputNumber
                modelValue={value.min ?? undefined}
                controls={false}
                placeholder="最小"
                aria-label={`${field.name}最小`}
                onUpdate:modelValue={(min: number | undefined | null) =>
                  emit('update', { ...value, min: min ?? null })
                }
              />
              <span class={styles.dash}>~</span>
              <ElInputNumber
                modelValue={value.max ?? undefined}
                controls={false}
                placeholder="最大"
                aria-label={`${field.name}最大`}
                onUpdate:modelValue={(max: number | undefined | null) =>
                  emit('update', { ...value, max: max ?? null })
                }
              />
            </div>
          );
        case 'DATE':
          break;
      }
      return (
        <ElDatePicker
          class={styles.control}
          modelValue={value.range ? [...value.range] : null}
          type="daterange"
          valueFormat="YYYY-MM-DD"
          rangeSeparator="~"
          startPlaceholder="开始日期"
          endPlaceholder="结束日期"
          aria-label={field.name}
          onUpdate:modelValue={(range: unknown) =>
            emit('update', { control: 'DATE', range: isRange(range) ? [range[0], range[1]] : null })
          }
        />
      );
    };
  }
});
