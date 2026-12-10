import { ElButton, ElInput } from 'element-plus';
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

// 添加条件的浮层里每个字段右边的控件类型
const CONTROL_NAMES: Readonly<Record<AttributeField['control'], string>> = {
  SELECT: '下拉',
  INPUT: '文本',
  AREA: '面积',
  DATE: '日期'
};

// 重要字段的标记：名称前一颗星、名称加粗（用户 2026-12-09）
const renderStar = () => (
  <span class={styles.star} role="img" aria-label="重要字段" title="重要字段">
    <SvgIcon name="star-filled" size={12} />
  </span>
);

/** ③ 属性条件：默认空，启用的字段经"添加条件"加上（重要字段在前、带星），每个都能移出；最下面是条件表达式 */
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
            {field.important && renderStar()}
            <span class={[styles.name, field.important && styles.nameImportant]}>{field.name}</span>
            <button
              type="button"
              class={styles.remove}
              aria-label={`移除条件：${field.name}`}
              onClick={() => emit('update', withoutField(props.conditions, field.code))}
            >
              <SvgIcon name="close" size={12} />
            </button>
          </div>
          <FieldControl
            field={field}
            value={value}
            onUpdate={next => emit('update', withValue(props.conditions, field.code, next))}
          />
        </div>
      );
    };

    // 添加条件在按钮的位置就地展开，不用浮层：面板里滚动时浮层会翻上去盖住上面的条件
    const addOpen = ref(false);
    const keyword = ref('');
    const addPanel = ref<HTMLElement>();
    const addInput = ref<InstanceType<typeof ElInput>>();
    const openAdd = async () => {
      keyword.value = '';
      addOpen.value = true;
      await nextTick();
      addPanel.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      addInput.value?.focus();
    };
    const add = (code: string) => {
      addOpen.value = false;
      emit('update', withField(props.conditions, code));
      void flash(code);
    };

    const renderAdd = (fields: readonly AttributeField[]) => {
      const addable = addableFields(fields, props.conditions);
      if (addable.length === 0) {
        return null;
      }
      if (!addOpen.value) {
        return (
          <button type="button" class={panelStyles.dashed} onClick={() => void openAdd()}>
            + 添加条件
          </button>
        );
      }
      const word = keyword.value.trim();
      const matched = word === '' ? addable : addable.filter(field => field.name.includes(word));
      return (
        <div ref={addPanel} class={styles.addPanel} data-condition-add>
          <div class={styles.addHead}>
            <ElInput
              ref={addInput}
              modelValue={keyword.value}
              size="small"
              clearable
              placeholder="搜索字段"
              aria-label="搜索字段"
              onUpdate:modelValue={(value: string) => (keyword.value = value)}
              onKeydown={(event: Event | KeyboardEvent) => {
                if (event instanceof KeyboardEvent && event.key === 'Escape') {
                  addOpen.value = false;
                }
              }}
            />
            <ElButton link type="primary" onClick={() => (addOpen.value = false)}>
              取消
            </ElButton>
          </div>
          <ul class={styles.addList} role="listbox" aria-label="可添加的字段">
            {matched.map(field => (
              <li key={field.code}>
                <button type="button" role="option" class={styles.addItem} onClick={() => add(field.code)}>
                  {field.important && renderStar()}
                  <span class={[styles.addName, field.important && styles.nameImportant]}>{field.name}</span>
                  <span class={styles.addType}>{CONTROL_NAMES[field.control]}</span>
                </button>
              </li>
            ))}
            {matched.length === 0 && <li class={styles.addEmpty}>没有匹配的字段</li>}
          </ul>
        </div>
      );
    };

    // 有填了值的条件才显示表达式；范围在 ② 里已经看得到
    const renderExpression = (fields: readonly AttributeField[]) => {
      const active = activeFields(fields, props.conditions);
      if (active.length === 0) {
        return null;
      }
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
          <div class={styles.expressionBody}>
            {expressionLines(props.scope, fields, props.conditions).map((line, index) => (
              <div key={index} class={[styles.line, line.indent && styles.indent, line.bracket && styles.bracket]}>
                <span class={styles.lineJoin}>{line.join}</span>
                <span class={styles.lineText}>{line.text}</span>
              </div>
            ))}
          </div>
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
