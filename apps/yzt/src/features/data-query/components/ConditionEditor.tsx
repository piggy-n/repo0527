import { ArrowDown, ArrowUp, Close, Plus } from '@element-plus/icons-vue';
import {
  ElButton,
  ElDatePicker,
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
  ElInput,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect
} from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
import type { Condition } from '../conditions';
import type { ConditionPatch } from '../composables/useQueryLayers';
import type { ConditionField, InputOperator } from '../layer-fields';
import styles from './ConditionEditor.module.scss';
import formStyles from './QueryForm.module.scss';

const OPERATOR_LABELS: Readonly<Record<InputOperator, string>> = {
  LIKE: '包含',
  NOT: '不包含',
  '>': '>',
  '<': '<',
  '=': '=',
  '>=': '>=',
  '<=': '<='
};

/** 显示或隐藏 SQL 语句：整行的描边按钮（参考旧页面） */
export const SqlPreview = defineComponent({
  name: 'SqlPreview',
  props: {
    sql: { type: String, required: true }
  },
  setup(props) {
    const visible = ref(false);
    return () => (
      <div class={formStyles.sql}>
        <ElButton
          type="primary"
          plain
          class={formStyles.wide}
          icon={visible.value ? ArrowUp : ArrowDown}
          onClick={() => (visible.value = !visible.value)}
        >
          {visible.value ? '隐藏 SQL 语句' : '显示 SQL 语句'}
        </ElButton>
        {visible.value && <ElInput type="textarea" modelValue={props.sql} rows={3} readonly />}
      </div>
    );
  }
});

/**
 * 筛选条件的编辑（ADR 0104 的写法，ADR 0176 起每个图层一份）：条件卡片按字段类型给出下拉、输入或日期，条件之间是 AND / OR，
 * 下面是整行的"添加查询条件"和"显示 SQL 语句"。只显示和报告，条件由拥有者持有
 */
export const ConditionEditor = defineComponent({
  name: 'ConditionEditor',
  props: {
    conditions: { type: Array as PropType<readonly Condition[]>, required: true },
    /** 还能加的字段 */
    fields: { type: Array as PropType<readonly ConditionField[]>, required: true },
    sql: { type: String, required: true },
    /** 没有条件时的说明 */
    emptyText: { type: String, required: true }
  },
  emits: {
    add: (field: string) => typeof field === 'string',
    remove: (key: number) => typeof key === 'number',
    update: (key: number, patch: ConditionPatch) => typeof key === 'number' && typeof patch === 'object'
  },
  setup(props, { emit }) {
    const update = (key: number, patch: ConditionPatch) => emit('update', key, patch);

    const renderControl = (condition: Condition) => {
      const { field, key, value } = condition;
      const text = typeof value === 'string' ? value : '';
      if (field.type === 'multiple') {
        return (
          <ElSelect
            class={formStyles.control}
            modelValue={typeof value === 'string' ? [] : [...value]}
            multiple
            collapseTags
            collapseTagsTooltip
            filterable
            clearable
            placeholder={`请选择${field.label}`}
            onUpdate:modelValue={(next: string[]) => update(key, { value: next })}
          >
            {field.options.map(option => (
              <ElOption key={option.code} value={option.code} label={option.name} />
            ))}
          </ElSelect>
        );
      }
      if (field.type === 'single') {
        return (
          <ElSelect
            class={formStyles.control}
            modelValue={text}
            filterable
            clearable
            placeholder={`请选择${field.label}`}
            onUpdate:modelValue={(next: string | undefined) => update(key, { value: next ?? '' })}
          >
            {field.options.map(option => (
              <ElOption key={option.code} value={option.code} label={option.name} />
            ))}
          </ElSelect>
        );
      }
      if (field.type === 'input') {
        return [
          <ElSelect
            key="operator"
            class={styles.operator}
            modelValue={condition.operator ?? ''}
            onUpdate:modelValue={(operator: InputOperator) => update(key, { operator })}
          >
            {field.operators.map(operator => (
              <ElOption key={operator} value={operator} label={OPERATOR_LABELS[operator]} />
            ))}
          </ElSelect>,
          <ElInput
            key="value"
            class={formStyles.control}
            modelValue={text}
            type={field.operators.includes('>') ? 'number' : 'text'}
            placeholder="请输入"
            onUpdate:modelValue={(next: string) => update(key, { value: next })}
          />
        ];
      }
      return (
        <ElDatePicker
          class={[formStyles.control, styles.date]}
          modelValue={text === '' ? undefined : text}
          type="date"
          valueFormat="YYYY-MM-DD"
          placeholder="请选择日期"
          onUpdate:modelValue={(next: string | null) => update(key, { value: next ?? '' })}
        />
      );
    };

    // 条件列表下面整行的"添加查询条件"（参考旧页面），点开是还没加的字段
    const renderAdd = () => {
      const disabled = props.fields.length === 0;
      return (
        <ElDropdown
          class={formStyles.wide}
          trigger="click"
          placement="bottom"
          disabled={disabled}
          maxHeight={280}
          onCommand={(field: string) => emit('add', field)}
        >
          {{
            default: () => (
              <ElButton type="primary" plain class={formStyles.wide} icon={Plus} disabled={disabled}>
                添加查询条件
              </ElButton>
            ),
            dropdown: () => (
              <ElDropdownMenu>
                {props.fields.map(field => (
                  <ElDropdownItem key={field.field} command={field.field}>
                    {field.label}
                  </ElDropdownItem>
                ))}
              </ElDropdownMenu>
            )
          }}
        </ElDropdown>
      );
    };

    const renderConditions = () => {
      const { conditions } = props;
      if (conditions.length === 0) {
        return <p class={styles.empty}>{props.emptyText}</p>;
      }
      return conditions.flatMap((condition, index) => [
        <div key={condition.key} class={styles.condition} data-condition={condition.field.field}>
          <div class={styles.conditionHead}>
            <span class={styles.conditionLabel}>{condition.field.label}</span>
            <ElButton
              link
              icon={Close}
              aria-label={`删除条件：${condition.field.label}`}
              onClick={() => emit('remove', condition.key)}
            />
          </div>
          <div class={styles.controls}>{renderControl(condition)}</div>
        </div>,
        // 连接写在前一个条件上，连接它和下一个（同旧页面）；最后一个没有
        index < conditions.length - 1 && (
          <div key={`link-${condition.key}`} class={styles.connector}>
            <ElRadioGroup
              size="small"
              modelValue={condition.link}
              onUpdate:modelValue={(link: string | number | boolean | undefined) =>
                update(condition.key, { link: link === 'OR' ? 'OR' : 'AND' })
              }
            >
              <ElRadioButton value="AND">AND</ElRadioButton>
              <ElRadioButton value="OR">OR</ElRadioButton>
            </ElRadioGroup>
          </div>
        )
      ]);
    };

    return () => (
      <div class={formStyles.section}>
        <div class={styles.conditions}>{renderConditions()}</div>
        {renderAdd()}
        <SqlPreview sql={props.sql} />
      </div>
    );
  }
});
