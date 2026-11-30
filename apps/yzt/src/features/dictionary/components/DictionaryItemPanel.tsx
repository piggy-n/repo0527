import { Plus } from '@element-plus/icons-vue';
import { MxPanel, MxTitle } from '@mx/ui';
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElMessageBox,
  ElTable,
  ElTableColumn,
  type FormInstance,
  type FormItemRule,
  type FormRules
} from 'element-plus';
import { computed, defineComponent, onBeforeUnmount, type PropType, ref } from 'vue';
import {
  DICTIONARY_CODE_MAX_LENGTH,
  DICTIONARY_NAME_MAX_LENGTH,
  DICTIONARY_REMARK_MAX_LENGTH,
  type DictionaryItem,
  useDictionaryStore
} from '@/shared/dictionary/store';
import { useDictionaryItemForm } from '../composables/useDictionaryItemForm';
import styles from './Dictionary.module.scss';

/** 选中字典的字典项：新增、修改、删除；没有选中字典时只显示提示 */
export const DictionaryItemPanel = defineComponent({
  name: 'DictionaryItemPanel',
  props: {
    dictionaryId: { type: String as PropType<string | null>, default: null }
  },
  setup(props) {
    const store = useDictionaryStore();
    const owner = useDictionaryItemForm();
    const formRef = ref<FormInstance>();
    const location = computed(() => (props.dictionaryId ? store.findDictionary(props.dictionaryId) : undefined));
    const dialogTitle = computed(() => (owner.target.value?.itemId ? '修改字典项' : '新增字典项'));

    const codeRule: FormItemRule = {
      validator: (_rule, value: string, callback) => {
        callback(owner.codeTaken(value) ? new Error('代码已被其他字典项使用') : undefined);
      },
      trigger: 'blur'
    };
    const rules: FormRules = {
      name: [{ required: true, whitespace: true, message: '请输入名称', trigger: 'blur' }],
      code: [{ required: true, whitespace: true, message: '请输入代码', trigger: 'blur' }, codeRule],
      sort: [{ required: true, type: 'number', message: '请输入排序', trigger: 'change' }]
    };

    // ElMessageBox 不随组件卸载关闭：卸载时只关掉本组件打开的确认框
    let confirmingRemoval = false;
    onBeforeUnmount(() => {
      if (confirmingRemoval) {
        ElMessageBox.close();
      }
    });

    async function remove(item: DictionaryItem) {
      const dictionaryId = props.dictionaryId;
      if (confirmingRemoval || !dictionaryId) {
        return;
      }
      confirmingRemoval = true;
      try {
        await ElMessageBox.confirm(
          <p class={styles.confirmText}>确定删除字典项「{item.name}」吗？删除后不能恢复。</p>,
          '删除字典项',
          { type: 'warning', confirmButtonText: '删除' }
        );
      } catch {
        // 点了取消、关闭，或组件卸载时被关闭
        return;
      } finally {
        confirmingRemoval = false;
      }
      if (store.removeItem(dictionaryId, item.id)) {
        ElMessage.success('字典项已删除');
      }
    }

    async function submit() {
      const valid = await formRef.value?.validate().catch(() => false);
      if (!valid) {
        return;
      }
      if (owner.submit()) {
        ElMessage.success('字典项已保存');
      } else {
        ElMessage.error('保存失败，字典可能已被删除');
      }
    }

    function renderActions({ row }: { row: DictionaryItem }) {
      const dictionaryId = props.dictionaryId;
      return (
        <>
          <ElButton link type="primary" onClick={() => dictionaryId && owner.open(dictionaryId, row)}>
            修改
          </ElButton>
          <ElButton link type="danger" onClick={() => void remove(row)}>
            删除
          </ElButton>
        </>
      );
    }

    function renderDialog() {
      const { form } = owner;
      return (
        <ElDialog
          class={[styles.itemDialog, 'dialog-panel-header']}
          modelValue={owner.target.value !== null}
          title={dialogTitle.value}
          destroyOnClose
          appendToBody
          closeOnClickModal={false}
          onUpdate:modelValue={(open: boolean) => {
            if (!open) {
              owner.close();
            }
          }}
        >
          {{
            header: () => <MxTitle level="panel">{dialogTitle.value}</MxTitle>,
            default: () => (
              <ElForm
                ref={formRef}
                class={styles.itemForm}
                model={form}
                rules={rules}
                labelPosition="top"
              >
                <ElFormItem label="名称" prop="name">
                  <ElInput
                    modelValue={form.name}
                    onUpdate:modelValue={(value: string) => {
                      form.name = value;
                    }}
                    placeholder="请输入名称"
                    maxlength={DICTIONARY_NAME_MAX_LENGTH}
                    showWordLimit
                  />
                </ElFormItem>
                <ElFormItem label="代码" prop="code">
                  <ElInput
                    modelValue={form.code}
                    onUpdate:modelValue={(value: string) => {
                      form.code = value;
                    }}
                    placeholder="请输入代码"
                    maxlength={DICTIONARY_CODE_MAX_LENGTH}
                    showWordLimit
                  />
                </ElFormItem>
                <ElFormItem label="排序" prop="sort">
                  <ElInputNumber
                    modelValue={form.sort ?? undefined}
                    onUpdate:modelValue={(value: number | null | undefined) => {
                      form.sort = value ?? null;
                    }}
                    min={0}
                    step={1}
                    precision={0}
                    controlsPosition="right"
                  />
                </ElFormItem>
                <ElFormItem label="备注" prop="remark">
                  <ElInput
                    modelValue={form.remark}
                    onUpdate:modelValue={(value: string) => {
                      form.remark = value;
                    }}
                    type="textarea"
                    rows={3}
                    maxlength={DICTIONARY_REMARK_MAX_LENGTH}
                    showWordLimit
                  />
                </ElFormItem>
              </ElForm>
            ),
            footer: () => (
              <>
                <ElButton onClick={owner.close}>取消</ElButton>
                <ElButton type="primary" onClick={() => void submit()}>
                  保存
                </ElButton>
              </>
            )
          }}
        </ElDialog>
      );
    }

    return () => {
      const current = location.value;
      return (
        <MxPanel
          headerTone="muted"
          title={current?.dictionary.name ?? '字典项'}
          description={current?.category.name}
        >
          {{
            actions: () => (
              <ElButton
                type="primary"
                icon={Plus}
                disabled={!current}
                onClick={() => current && owner.open(current.dictionary.id)}
              >
                新增字典项
              </ElButton>
            ),
            default: () => [
              <ElTable
                key="table"
                class={styles.table}
                data={[...(current?.dictionary.items ?? [])]}
                height="100%"
                emptyText={current ? '暂无字典项' : '请选择字典'}
              >
                <ElTableColumn prop="name" label="字典项名称" minWidth="160" showOverflowTooltip />
                <ElTableColumn prop="code" label="字典项代码" minWidth="120" showOverflowTooltip />
                <ElTableColumn prop="sort" label="排序" width="90" align="center" />
                <ElTableColumn prop="remark" label="备注" minWidth="160" showOverflowTooltip />
                <ElTableColumn label="操作" width="120" align="center">
                  {{ default: renderActions }}
                </ElTableColumn>
              </ElTable>,
              renderDialog()
            ]
          }}
        </MxPanel>
      );
    };
  }
});
