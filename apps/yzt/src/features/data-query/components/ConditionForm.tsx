import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu } from 'element-plus';
import { defineComponent, nextTick, onBeforeUnmount, type PropType, ref, watch } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import type { AttributeField } from '../api';
import {
  activeFields,
  addableFields,
  expressionLines,
  hasValue,
  type Join,
  type ObjectConditions,
  shownFields,
  valueOf,
  withField,
  withMatch,
  withoutField,
  withValue
} from '../conditions';
import type { FieldFocus, FieldsState } from '../composables/useDataQuery';
import { FieldControl } from './FieldControl';
import styles from './ConditionForm.module.scss';
import panelStyles from './DataQueryPanel.module.scss';

const MATCHES: readonly { readonly id: Join; readonly label: string }[] = [
  { id: 'AND', label: '全部满足' },
  { id: 'OR', label: '任一满足' }
];

// 闪一下的时长，同原型
const FLASH_MS = 1400;

/** ③ 属性条件：重要字段默认列出、不能移出，其余启用的字段经"添加条件"加上；最下面是条件表达式 */
export const ConditionForm = defineComponent({
  name: 'ConditionForm',
  props: {
    state: { type: Object as PropType<FieldsState>, required: true },
    conditions: { type: Object as PropType<ObjectConditions>, required: true },
    /** 表达式里的范围 */
    scope: { type: String, required: true },
    /** 结果区摘要里点了的字段 */
    focus: { type: Object as PropType<FieldFocus | null>, default: null }
  },
  emits: {
    update: (conditions: ObjectConditions) => typeof conditions === 'object',
    retry: () => true
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    const flashing = ref<string | null>(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    onBeforeUnmount(() => clearTimeout(timer));

    const flash = async (code: string) => {
      flashing.value = code;
      clearTimeout(timer);
      timer = setTimeout(() => (flashing.value = null), FLASH_MS);
      await nextTick();
      const target = element.value?.querySelector<HTMLElement>(`[data-condition-field="${CSS.escape(code)}"]`);
      target?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };

    watch(
      () => props.focus,
      focus => {
        if (focus) {
          void flash(focus.field);
        }
      }
    );

    const renderField = (field: AttributeField) => {
      const value = valueOf(props.conditions, field);
      return (
        <div
          key={field.code}
          class={[styles.field, hasValue(value) && styles.set, flashing.value === field.code && styles.flash]}
          data-condition-field={field.code}
        >
          <div class={styles.label}>
            <span class={styles.name}>{field.name}</span>
            {!field.important && (
              <button
                type="button"
                class={styles.remove}
                aria-label={`移除条件：${field.name}`}
                onClick={() => emit('update', withoutField(props.conditions, field.code))}
              >
                <SvgIcon name="close" size={12} />
              </button>
            )}
          </div>
          <FieldControl
            field={field}
            value={value}
            onUpdate={next => emit('update', withValue(props.conditions, field.code, next))}
          />
        </div>
      );
    };

    const renderAdd = (fields: readonly AttributeField[]) => {
      const addable = addableFields(fields, props.conditions);
      if (addable.length === 0) {
        return null;
      }
      return (
        <ElDropdown
          trigger="click"
          placement="bottom-start"
          onCommand={(code: string) => {
            emit('update', withField(props.conditions, code));
            void flash(code);
          }}
        >
          {{
            default: () => (
              <button type="button" class={panelStyles.dashed}>
                + 添加条件
              </button>
            ),
            dropdown: () => (
              <ElDropdownMenu>
                {addable.map(field => (
                  <ElDropdownItem key={field.code} command={field.code}>
                    {field.name}
                  </ElDropdownItem>
                ))}
              </ElDropdownMenu>
            )
          }}
        </ElDropdown>
      );
    };

    const renderExpression = (fields: readonly AttributeField[]) => {
      const active = activeFields(fields, props.conditions);
      return (
        <div class={styles.expression} data-condition-expression>
          <div class={styles.expressionHead}>
            <span>条件表达式</span>
            {active.length > 1 && (
              <div class={[panelStyles.segment, panelStyles.segmentSmall]} role="radiogroup" aria-label="字段之间">
                {MATCHES.map(match => {
                  const on = props.conditions.match === match.id;
                  return (
                    <button
                      key={match.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      class={[panelStyles.segmentItem, on && panelStyles.segmentOn]}
                      onClick={() => emit('update', withMatch(props.conditions, match.id))}
                    >
                      {match.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {expressionLines(props.scope, fields, props.conditions).map((line, index) => (
            <div key={index} class={[styles.line, line.indent && styles.indent, line.bracket && styles.bracket]}>
              <span class={styles.lineJoin}>{line.join}</span>
              <span class={styles.lineText}>{line.text}</span>
            </div>
          ))}
        </div>
      );
    };

    return () => {
      const { state } = props;
      if (state.status === 'loading') {
        return <div class={[styles.form, styles.status]}>加载中</div>;
      }
      if (state.status === 'failed') {
        return (
          <div class={[styles.form, styles.status]}>
            <span>
              字段加载失败
              <ElButton link type="primary" onClick={() => emit('retry')}>
                重试
              </ElButton>
            </span>
          </div>
        );
      }
      const { fields } = state;
      if (fields.length === 0) {
        return (
          <div class={styles.form}>
            <div class={styles.empty}>没有可查询的字段</div>
          </div>
        );
      }
      return (
        <div ref={element} class={styles.form} data-condition-form>
          {shownFields(fields, props.conditions).map(renderField)}
          {renderAdd(fields)}
          {renderExpression(fields)}
        </div>
      );
    };
  }
});
