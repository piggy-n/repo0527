import { MxTitle } from '@mx/ui';
import { ElButton, ElDialog, ElForm, ElFormItem, ElInput, ElMessage, ElOption, ElSelect } from 'element-plus';
import { computed, defineComponent, type PropType } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { type DictionaryCategory, DICTIONARY_NAME_MAX_LENGTH } from '@/shared/dictionary/api';
import type { DictionaryEditKind, useDictionaryEditor } from '../composables/useDictionaryEditor';
import styles from './Dictionary.module.scss';

const DIALOG_TITLES: Record<DictionaryEditKind, string> = {
  'add-category': '新增分类',
  'rename-category': '重命名分类',
  'add-dictionary': '新增字典',
  'rename-dictionary': '重命名字典'
};

/** 分类、字典的名称弹窗；新增字典时多一个所属分类。输入和写入由拥有者（useDictionaryEditor）负责 */
export const DictionaryNameDialog = defineComponent({
  name: 'DictionaryNameDialog',
  props: {
    owner: { type: Object as PropType<ReturnType<typeof useDictionaryEditor>>, required: true },
    categories: { type: Array as PropType<readonly DictionaryCategory[]>, required: true }
  },
  emits: {
    // 保存成功，id 是新增或重命名的节点（若树尚未包含则可能为 null）
    saved: (_kind: DictionaryEditKind, _id: string | null) => true
  },
  setup(props, { emit }) {
    const kind = computed(() => props.owner.target.value?.kind);
    const title = computed(() => (kind.value ? DIALOG_TITLES[kind.value] : ''));
    const nameLabel = computed(() => (kind.value?.endsWith('category') ? '分类名称' : '字典名称'));
    const showSaving = useDelayedFlag(props.owner.pending);

    async function submit() {
      const current = kind.value;
      const result = await props.owner.submit();
      if (!current || !result.saved) {
        return;
      }
      ElMessage.success(current.endsWith('category') ? '分类已保存' : '字典已保存');
      emit('saved', current, result.id);
    }

    function renderForm() {
      const { owner } = props;
      const pending = owner.pending.value;
      return (
        <ElForm labelPosition="top">
          {kind.value === 'add-dictionary' && (
            <ElFormItem label="所属分类" required error={owner.categoryError.value}>
              <ElSelect
                class={styles.categorySelect}
                modelValue={owner.categoryId.value ?? undefined}
                placeholder="请选择所属分类"
                disabled={pending}
                onUpdate:modelValue={owner.setCategory}
              >
                {props.categories.map(category => (
                  <ElOption key={category.id} label={category.name} value={category.id} />
                ))}
              </ElSelect>
            </ElFormItem>
          )}
          <ElFormItem label={nameLabel.value} required error={owner.error.value}>
            <ElInput
              modelValue={owner.name.value}
              onUpdate:modelValue={owner.setName}
              placeholder={`请输入${nameLabel.value}`}
              maxlength={DICTIONARY_NAME_MAX_LENGTH}
              showWordLimit
              disabled={pending}
              onKeydown={(event: Event | KeyboardEvent) => {
                // 输入法选字时的回车不算提交
                if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          </ElFormItem>
        </ElForm>
      );
    }

    return () => {
      const pending = props.owner.pending.value;
      return (
        <ElDialog
          class={[styles.nameDialog, 'dialog-panel-header']}
          modelValue={props.owner.visible.value}
          title={title.value}
          destroyOnClose
          appendToBody
          closeOnClickModal={false}
          closeOnPressEscape={!pending}
          showClose={!pending}
          onUpdate:modelValue={(open: boolean) => {
            if (!open) {
              props.owner.close();
            }
          }}
        >
          {{
            header: () => <MxTitle level="panel">{title.value}</MxTitle>,
            default: renderForm,
            footer: () => (
              <>
                <ElButton disabled={pending} onClick={props.owner.close}>
                  取消
                </ElButton>
                <ElButton type="primary" disabled={pending} loading={showSaving.value} onClick={() => void submit()}>
                  保存
                </ElButton>
              </>
            )
          }}
        </ElDialog>
      );
    };
  }
});
