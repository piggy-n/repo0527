import { ElInput, type InputInstance } from 'element-plus';
import { defineComponent, nextTick, type PropType, ref } from 'vue';
import { TreeAction } from '@/shared/tree-row/TreeRow';
import styles from './FieldNameCell.module.scss';

/**
 * 查询配置表格里的字段名称：名称后面跟编辑按钮（悬停这一行、键盘焦点时出现，保存中和触屏常显），点了整格换成输入框；
 * 回车或点到别处提交，Esc 取消，回车、Esc 后焦点回到编辑按钮。保存中按钮转圈、不能再改；提交交给拥有者
 */
export const FieldNameCell = defineComponent({
  name: 'FieldNameCell',
  props: {
    name: { type: String as PropType<string | null>, default: null },
    code: { type: String, required: true },
    saving: Boolean,
    disabled: Boolean
  },
  emits: {
    commit: (_value: string) => true
  },
  setup(props, { emit }) {
    const editing = ref(false);
    const draft = ref('');
    const input = ref<InputInstance>();
    const action = ref<HTMLElement>();

    function focusAction() {
      void nextTick(() => action.value?.querySelector('button')?.focus());
    }

    function start() {
      if (props.disabled || props.saving) {
        return;
      }
      draft.value = props.name ?? '';
      editing.value = true;
      void nextTick(() => {
        input.value?.focus();
        input.value?.select();
      });
    }

    // 回车、Esc 先结束编辑，之后输入框卸载时的 blur 不再提交一次
    function finish(commit: boolean, refocus: boolean) {
      if (!editing.value) {
        return;
      }
      editing.value = false;
      if (commit) {
        emit('commit', draft.value);
      }
      if (refocus) {
        focusAction();
      }
    }

    function onKeydown(event: Event) {
      if (!(event instanceof KeyboardEvent)) {
        return;
      }
      if (event.key === 'Enter' && !event.isComposing) {
        finish(true, true);
      } else if (event.key === 'Escape') {
        finish(false, true);
      }
    }

    return () => {
      if (editing.value) {
        return (
          <ElInput
            key="input"
            ref={input}
            class={styles.input}
            modelValue={draft.value}
            aria-label={`${props.code}的字段名称`}
            onUpdate:modelValue={(value: string) => {
              draft.value = value;
            }}
            onKeydown={onKeydown}
            onBlur={() => finish(true, false)}
          />
        );
      }
      const label = props.name || props.code;
      const verb = props.saving ? '正在保存' : '编辑';
      // 单元格里还有按钮，全局样式的空值"-"（:empty）用不上，没有名称时自己写
      return (
        <span key="view" class={styles.view}>
          <span class={[styles.name, !props.name && styles.empty]} title={props.name ?? undefined}>
            {props.name || '-'}
          </span>
          <span ref={action} class={[styles.action, props.saving && styles.saving]}>
            <TreeAction
              icon="tree-node-edit"
              label={props.saving ? '正在保存' : '编辑名称'}
              ariaLabel={`${verb}${label}的名称`}
              busy={props.saving}
              disabled={props.disabled}
              onClick={start}
            />
          </span>
        </span>
      );
    };
  }
});
