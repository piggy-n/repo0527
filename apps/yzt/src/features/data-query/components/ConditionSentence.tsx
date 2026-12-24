import { defineComponent, type PropType } from 'vue';
import { type Clause, sentenceText, type Token } from '../conditions';
import styles from './ConditionSentence.module.scss';

/**
 * 查询条件写成的中文：逻辑词和运算符蓝色、辅助词浅灰、字段名和取值深色。inline 时一行放不下省略、悬停看全句（结果区标题）；
 * 否则开头一行、每个条件一行（③ 的条件表达式）。给了 onFocus 时字段名能点，回到表单的这个字段
 */
export const ConditionSentence = defineComponent({
  name: 'ConditionSentence',
  props: {
    head: { type: Array as PropType<readonly Token[]>, required: true },
    clauses: { type: Array as PropType<readonly Clause[]>, required: true },
    inline: { type: Boolean, default: false },
    focusable: { type: Boolean, default: false },
    size: { type: String as PropType<'xs' | 'base'>, default: 'xs' }
  },
  emits: {
    focus: (field: string) => typeof field === 'string'
  },
  setup(props, { emit }) {
    const renderToken = (token: Token, index: number) => {
      const { field } = token;
      if (token.kind === 'field' && field !== undefined && props.focusable) {
        return (
          <button key={index} type="button" class={[styles.field, styles.fieldLink]} onClick={() => emit('focus', field)}>
            {token.text}
          </button>
        );
      }
      return (
        <span key={index} class={styles[token.kind]}>
          {token.text}
        </span>
      );
    };

    const renderClause = (clause: Clause, index: number) => (
      <span key={index} class={styles.clause}>
        {clause.join && <span class={styles.operator}>{clause.join}</span>}
        {clause.tokens.map(renderToken)}
      </span>
    );

    return () => {
      const { head, clauses, inline, size } = props;
      return (
        <div
          class={[styles.root, inline ? styles.inline : styles.block, size === 'base' && styles.base]}
          title={inline ? sentenceText(head, clauses) : undefined}
          data-condition-sentence
        >
          <span class={styles.head}>{head.map(renderToken)}</span>
          {clauses.map(renderClause)}
        </div>
      );
    };
  }
});
