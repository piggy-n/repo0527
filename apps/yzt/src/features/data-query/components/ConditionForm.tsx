import { MxTitle } from '@mx/ui';
import { useResizeObserver } from '@vueuse/core';
import { ElButton, ElInput } from 'element-plus';
import { defineComponent, nextTick, onBeforeUnmount, type PropType, ref, watch } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import type { AttributeField } from '../api';
import {
  addableFields,
  conditionClauses,
  conditionsSql,
  hasValue,
  type Join,
  type ObjectConditions,
  type SentenceSubject,
  sentenceHead,
  shownFields,
  valueOf,
  withField,
  withMatch,
  withoutField,
  withValue
} from '../conditions';
import type { FieldFocus, FieldsState } from '../composables/useDataQuery';
import { ConditionSentence } from './ConditionSentence';
import { FieldControl } from './FieldControl';
import styles from './ConditionForm.module.scss';
import panelStyles from './DataQueryPanel.module.scss';

const MATCHES: readonly { readonly id: Join; readonly label: string }[] = [
  { id: 'AND', label: '全部满足' },
  { id: 'OR', label: '任一满足' }
];

// 条件表达式展开后的两种写法
const EXPRESSION_VIEWS: readonly { readonly id: 'text' | 'sql'; readonly label: string }[] = [
  { id: 'text', label: '表达式' },
  { id: 'sql', label: 'SQL' }
];

// 闪一下的时长，同原型
const FLASH_MS = 1400;
// 已消费过的焦点定位对象：切对象或关目录重新挂载后只闪一次，以后再切回来不误闪
const consumedFocus = new WeakSet<FieldFocus>();

// 添加条件的浮层里每个字段右边的控件类型
const CONTROL_NAMES: Readonly<Record<AttributeField['control'], string>> = {
  SELECT: '下拉',
  INPUT: '文本',
  AREA: '面积',
  DATE: '日期'
};

// 小号的分段按钮：字段之间全部 / 任一满足，表达式和 SQL
const renderSegment = <T extends string>(
  label: string,
  items: readonly { readonly id: T; readonly label: string }[],
  current: T,
  select: (id: T) => void
) => (
  <div class={[panelStyles.segment, panelStyles.segmentSmall]} role="radiogroup" aria-label={label}>
    {items.map(item => {
      const on = current === item.id;
      return (
        <button
          key={item.id}
          type="button"
          role="radio"
          aria-checked={on}
          class={[panelStyles.segmentItem, on && panelStyles.segmentOn]}
          onClick={() => select(item.id)}
        >
          {item.label}
        </button>
      );
    })}
  </div>
);

// 条件拼成的 SQL：没有条件时查全部，不写 WHERE
const selectSql = (table: string, where: string) =>
  where === '' ? `SELECT * FROM ${table}` : `SELECT * FROM ${table}\nWHERE ${where}`;

// 重要字段的标记：名称前一颗星、名称加粗（用户 2026-12-09）
const renderStar = () => (
  <span class={styles.star} role="img" aria-label="重要字段" title="重要字段">
    <SvgIcon name="star-filled" size={12} />
  </span>
);

// 子区块标题右侧的收起 / 展开按钮，三处样式保持一致
const renderCollapseToggle = (open: boolean, toggle: () => void) => (
  <ElButton link type="primary" aria-expanded={open} onClick={toggle}>
    {open ? '收起' : '展开'}
  </ElButton>
);

/** ③ 属性条件：默认空，启用的字段经"添加条件"加上（重要字段在前、带星），每个都能移出；最下面是条件表达式 */
export const ConditionForm = defineComponent({
  name: 'ConditionForm',
  props: {
    state: { type: Object as PropType<FieldsState>, required: true },
    conditions: { type: Object as PropType<ObjectConditions>, required: true },
    /** 表达式里的范围 */
    scope: { type: String, required: true },
    /** 表达式里的对象 */
    subject: { type: Object as PropType<SentenceSubject>, required: true },
    /** SQL 里的表名 */
    table: { type: String, required: true },
    /** 结果区摘要里点了的字段 */
    focus: { type: Object as PropType<FieldFocus | null>, default: null }
  },
  emits: {
    update: (conditions: ObjectConditions) => typeof conditions === 'object',
    retry: () => true
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    const scrollEl = ref<HTMLElement>();
    const formEl = ref<HTMLElement>();
    // 筛选条件与条件关系默认展开、条件表达式默认收起，三者各自独立折叠（用户 2026-12-10）
    const listOpen = ref(true);
    const matchOpen = ref(true);
    const expressionOpen = ref(false);
    const expressionView = ref<'text' | 'sql'>('text');
    const flashing = ref<string | null>(null);
    const canScrollTop = ref(false);
    const canScrollBottom = ref(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    onBeforeUnmount(() => clearTimeout(timer));

    const syncScrollEdges = () => {
      const container = scrollEl.value;
      if (!container) {
        canScrollTop.value = false;
        canScrollBottom.value = false;
        return;
      }
      canScrollTop.value = container.scrollTop > 1;
      canScrollBottom.value = container.scrollTop + container.clientHeight < container.scrollHeight - 1;
    };
    useResizeObserver(scrollEl, syncScrollEdges);
    useResizeObserver(formEl, syncScrollEdges);
    watch(
      [() => props.conditions.added.length, () => Object.keys(props.conditions.values).length, listOpen],
      () => {
        void nextTick(syncScrollEdges);
      },
      { immediate: true }
    );

    const reveal = async (code: string) => {
      await nextTick();
      const target = element.value?.querySelector<HTMLElement>(`[data-condition-field="${CSS.escape(code)}"]`);
      target?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };

    // 从结果摘要点回来的字段闪一下；若筛选条件处于收起态则自动展开以便定位
    const flash = async (code: string) => {
      listOpen.value = true;
      flashing.value = code;
      clearTimeout(timer);
      timer = setTimeout(() => (flashing.value = null), FLASH_MS);
      await reveal(code);
    };

    watch(
      () => props.focus,
      focus => {
        if (focus && focus.key === props.table && !consumedFocus.has(focus)) {
          consumedFocus.add(focus);
          void flash(focus.field);
        }
      },
      { immediate: true }
    );

    const renderField = (field: AttributeField, index: number) => {
      const value = valueOf(props.conditions, field);
      return (
        <div
          key={field.code}
          class={[styles.field, hasValue(value) && styles.set, flashing.value === field.code && styles.flash]}
          data-condition-field={field.code}
        >
          <div class={styles.label}>
            <span class={styles.index} data-condition-index>
              {index + 1}.
            </span>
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
    const toggleList = () => {
      listOpen.value = !listOpen.value;
      if (!listOpen.value) {
        addOpen.value = false;
      }
    };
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
      void reveal(code);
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
      const word = keyword.value.trim().toLowerCase();
      const matched =
        word === ''
          ? addable
          : addable.filter(
              field => field.name.toLowerCase().includes(word) || field.code.toLowerCase().includes(word)
            );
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

    // 展开后的内容：查询的整句中文，或发给后端的条件拼成的 SQL（范围另外传，不在 SQL 里）
    const renderExpressionBody = (fields: readonly AttributeField[], clauses: ReturnType<typeof conditionClauses>) => (
      <div key="body" class={styles.expressionBody}>
        {expressionView.value === 'text' ? (
          <ConditionSentence
            head={sentenceHead(props.scope, clauses, props.conditions.match, props.subject)}
            clauses={clauses}
          />
        ) : (
          <pre class={styles.sql} data-condition-sql>
            {selectSql(props.table, conditionsSql(fields, props.conditions))}
          </pre>
        )}
      </div>
    );

    // 条件表达式（纯只读预览区）：默认收起只留标题与展开按钮，展开后显示表达式 / SQL 切换及对应语句内容
    const renderExpression = (fields: readonly AttributeField[]) => {
      const clauses = conditionClauses(fields, props.conditions);
      const open = expressionOpen.value;
      return (
        <div class={styles.expression} data-condition-expression>
          <MxTitle>
            {{
              default: () => '条件表达式',
              extra: () => renderCollapseToggle(open, () => (expressionOpen.value = !open))
            }}
          </MxTitle>
          {open && (
            <div key="tools" class={styles.expressionTools}>
              {renderSegment('表达式的写法', EXPRESSION_VIEWS, expressionView.value, view => {
                expressionView.value = view;
              })}
            </div>
          )}
          {open && renderExpressionBody(fields, clauses)}
        </div>
      );
    };

    const renderListHead = () => (
      <div class={[styles.listHead, !listOpen.value && styles.listHeadFolded]} data-condition-list-head>
        <MxTitle>
          {{
            default: () => '筛选条件',
            extra: () => renderCollapseToggle(listOpen.value, toggleList)
          }}
        </MxTitle>
      </div>
    );

    return () => {
      const { state } = props;
      if (state.status === 'loading') {
        return <div class={[styles.plainBox, styles.status]}>加载中</div>;
      }
      if (state.status === 'failed') {
        return (
          <div class={[styles.plainBox, styles.status]}>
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
          <div class={styles.root}>
            {renderListHead()}
            {listOpen.value && (
              <div class={styles.plainBox}>
                <div class={styles.empty}>未配置筛选字段，查询全部数据</div>
              </div>
            )}
            <div class={styles.foot}>{renderExpression(fields)}</div>
          </div>
        );
      }
      const shown = shownFields(fields, props.conditions);
      const addControl = renderAdd(fields);
      return (
        <div ref={element} class={styles.root} data-condition-form>
          {renderListHead()}
          {listOpen.value && (
            <div
              ref={scrollEl}
              class={[
                styles.scroll,
                shown.length === 0 && styles.scrollEmpty,
                shown.length > 0 && canScrollTop.value && styles.scrollCanTop,
                shown.length > 0 && canScrollBottom.value && styles.scrollCanBottom
              ]}
              data-conditions-scroll
              data-scroll-top={shown.length > 0 && canScrollTop.value ? 'true' : undefined}
              data-scroll-bottom={shown.length > 0 && canScrollBottom.value ? 'true' : undefined}
              onScroll={syncScrollEdges}
            >
              {shown.length > 0 && (
                <div ref={formEl} class={styles.form}>
                  {shown.map(renderField)}
                </div>
              )}
            </div>
          )}
          {listOpen.value && addControl !== null && (
            <div class={[styles.addWrap, shown.length === 0 && styles.addWrapCompact]} data-condition-add-bar>
              {addControl}
            </div>
          )}
          <div class={styles.foot} data-condition-footer>
            {shown.length > 1 && (
              <div class={styles.matchSection} data-condition-match>
                <MxTitle>
                  {{
                    default: () => '条件关系',
                    extra: () => renderCollapseToggle(matchOpen.value, () => (matchOpen.value = !matchOpen.value))
                  }}
                </MxTitle>
                {matchOpen.value &&
                  renderSegment('条件关系', MATCHES, props.conditions.match, match =>
                    emit('update', withMatch(props.conditions, match))
                  )}
              </div>
            )}
            {renderExpression(fields)}
          </div>
        </div>
      );
    };
  }
});
