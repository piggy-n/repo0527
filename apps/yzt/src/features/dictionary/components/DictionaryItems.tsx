import { ArrowLeft, Plus, Search } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElMessage,
  ElMessageBox,
  ElOption,
  ElSelect,
  ElSkeleton,
  ElTable,
  ElTableColumn,
  ElTag,
  ElTooltip,
  type ButtonInstance,
  type FormInstance,
  type FormItemRule,
  type FormRules
} from 'element-plus';
import { computed, defineComponent, onBeforeUnmount, type PropType, reactive, ref, shallowRef, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import {
  DICTIONARY_CODE_MAX_LENGTH,
  DICTIONARY_NAME_MAX_LENGTH,
  DICTIONARY_REMARK_MAX_LENGTH,
  type DictionaryLocation
} from '@/shared/dictionary/api';
import {
  DICTIONARY_ITEM_MAX_LEVEL,
  type DictionaryItemNode,
  dictionaryItemTree,
  filterDictionaryItems
} from '@/shared/dictionary/item-tree';
import { useDeleteDictionaryItemMutation, useDictionaryItemsQuery } from '@/shared/dictionary/queries';
import { ApiError } from '@/shared/http/errors';
import { useDictionaryItemForm } from '../composables/useDictionaryItemForm';
import styles from './Dictionary.module.scss';

// 层级列的标签：一级蓝、二级绿、三级灰
const LEVEL_TAGS = [
  { label: '一级', type: 'primary' },
  { label: '二级', type: 'success' },
  { label: '三级', type: 'info' }
] as const;

// 有下级的行的 ID（Element 的展开状态按它们记）
function parentIds(rows: readonly DictionaryItemNode[]): string[] {
  return rows.flatMap(row => (row.children ? [row.id, ...parentIds(row.children)] : []));
}

function renderLevel({ row }: { row: DictionaryItemNode }) {
  const tag = LEVEL_TAGS[row.level - 1];
  return (
    tag && (
      <ElTag type={tag.type} size="small" round disableTransitions>
        {tag.label}
      </ElTag>
    )
  );
}

// 一级半粗、标题色，二级是正文色，三级是辅助文字色
function renderName({ row }: { row: DictionaryItemNode }) {
  const levelClass = {
    1: styles.rootName,
    [DICTIONARY_ITEM_MAX_LEVEL]: styles.lastLevelName
  }[row.level];
  return <span class={levelClass}>{row.name}</span>;
}

/**
 * 字典项管理右侧：选中字典的标题（名称、所属分类和项数）、新增字典项和字典项的树形表格（最多三级）。
 * 数据来自后端 /type/item/list，增改删直连后端接口。单栏（compact）时标题行前面加"返回"
 */
export const DictionaryItems = defineComponent({
  name: 'DictionaryItems',
  props: {
    location: { type: Object as PropType<DictionaryLocation>, required: true },
    compact: Boolean
  },
  emits: {
    back: () => true
  },
  setup(props, { emit, expose }) {
    const sessionGuard = useSessionGuard();
    const deleteMutation = useDeleteDictionaryItemMutation();
    const dictionaryId = computed(() => props.location.dictionary.id);
    const itemsQuery = useDictionaryItemsQuery(dictionaryId);
    const loadedItems = computed(() =>
      itemsQuery.data.value?.categoryId === dictionaryId.value ? itemsQuery.data.value.items : undefined
    );
    const items = computed(() => loadedItems.value ?? []);
    const owner = useDictionaryItemForm(loadedItems);
    const showLoading = useDelayedFlag(() => itemsQuery.isLoading.value);
    const showSaving = useDelayedFlag(owner.pending);
    const formRef = ref<FormInstance>();
    const backButton = ref<ButtonInstance>();
    // 按行 ID 记录删除进行中，防重复点击
    const removingIds = reactive(new Set<string>());

    /** 单栏选了字典以后导航藏起来，焦点移到"返回"，不留在看不见的行上 */
    function focusBack() {
      backButton.value?.ref?.focus();
    }

    expose({ focusBack });
    const rows = computed(() => dictionaryItemTree(items.value));
    // 有子项的行：按全部字典项算，筛选掉子项的行照样不能删
    const parents = computed(() => new Set(parentIds(rows.value)));
    // 搜索和层级筛选：换字典、新增字典项后清空
    const keyword = ref('');
    const pickedLevel = ref<number | null>(null);
    const levels = computed(() => {
      const found = new Set<number>();
      const visit = (list: readonly DictionaryItemNode[]) => {
        for (const row of list) {
          found.add(row.level);
          visit(row.children ?? []);
        }
      };
      visit(rows.value);
      return [...found].toSorted((a, b) => a - b);
    });
    // 选着的层级已经没有字典项时（删掉了最后一项）不再筛选
    const level = computed(() =>
      pickedLevel.value !== null && levels.value.includes(pickedLevel.value) ? pickedLevel.value : null
    );
    const filtering = computed(() => keyword.value.trim() !== '' || level.value !== null);
    const filtered = computed(() => filterDictionaryItems(rows.value, { keyword: keyword.value, level: level.value }));
    const shownRows = computed(() => (filtering.value ? filtered.value.rows : rows.value));
    function clearFilter() {
      keyword.value = '';
      pickedLevel.value = null;
    }
    const dialogTitle = computed(() => {
      const current = owner.target.value;
      if (current?.kind === 'edit') {
        return '修改字典项';
      }
      return current?.parentId ? '添加子项' : '新增字典项';
    });

    // 收起的行记在组件里，默认全部展开：增删改会重建表格的数据，Element 自己的展开状态在新出现的上级上是收起
    const collapsed = shallowRef<ReadonlySet<string>>(new Set());
    // 筛选时全部展开，这时的收起不记
    const expandedKeys = computed(() =>
      parentIds(shownRows.value).filter(id => filtering.value || !collapsed.value.has(id))
    );
    // 换字典时全部展开，清空筛选
    watch(dictionaryId, () => {
      collapsed.value = new Set();
      clearFilter();
    });

    function setCollapsed(id: string, value: boolean) {
      const next = new Set(collapsed.value);
      if (value) {
        next.add(id);
      } else {
        next.delete(id);
      }
      collapsed.value = next;
    }

    const codeRule: FormItemRule = {
      validator: (_rule, value: string, callback) => {
        callback(owner.codeTaken(value) ? new Error('代码已被其他字典项使用') : undefined);
      },
      trigger: 'blur'
    };
    const rules: FormRules = {
      name: [{ required: true, whitespace: true, message: '请输入名称', trigger: 'blur' }],
      code: [codeRule],
      sort: [{ required: true, type: 'number', message: '请输入排序', trigger: 'change' }]
    };

    // ElMessageBox 不随组件卸载关闭：卸载时只关掉本组件打开的确认框
    let confirmingRemoval = false;
    let unmounted = false;
    onBeforeUnmount(() => {
      unmounted = true;
      if (confirmingRemoval) {
        ElMessageBox.close();
      }
    });

    async function remove(item: DictionaryItemNode) {
      const categoryId = dictionaryId.value;
      if (confirmingRemoval || removingIds.has(item.id) || parents.value.has(item.id)) {
        return;
      }
      const token = sessionGuard.capture();
      confirmingRemoval = true;
      try {
        await ElMessageBox.confirm(
          <p class={styles.confirmText}>
            确定删除字典项「{item.name}」吗？删除后不能恢复。
          </p>,
          '删除字典项',
          { type: 'warning', confirmButtonText: '删除' }
        );
      } catch {
        // 点了取消、关闭，或组件卸载时被关闭
        return;
      } finally {
        confirmingRemoval = false;
      }
      if (unmounted || !sessionGuard.isCurrent(token)) {
        return;
      }
      removingIds.add(item.id);
      try {
        await deleteMutation.mutateAsync({ id: item.id, categoryId, token });
        if (!unmounted && sessionGuard.isCurrent(token)) {
          ElMessage.success('字典项已删除');
        }
      } catch (cause) {
        if (!unmounted && sessionGuard.isCurrent(token)) {
          ElMessage.error(cause instanceof ApiError ? cause.message : '删除失败，请重试');
        }
      } finally {
        removingIds.delete(item.id);
      }
    }

    async function submit() {
      if (owner.pending.value) {
        return;
      }
      const valid = await formRef.value?.validate().catch(() => false);
      if (!valid) {
        return;
      }
      const current = owner.target.value;
      const parentId = current?.kind === 'add' ? current.parentId : null;
      if (await owner.submit()) {
        // 在收起的行下添加子项时展开它，看得见新的子项
        if (parentId !== null) {
          setCollapsed(parentId, false);
        }
        // 新增的可能不符合筛选条件，清空后看得见
        if (current?.kind === 'add') {
          clearFilter();
        }
        ElMessage.success('字典项已保存');
      }
    }

    // 三级是末级，"添加子项"置灰；有子项的行后端不允许直接删除（请先删除子项），"删除"置灰保持三按钮对齐
    function renderActions({ row }: { row: DictionaryItemNode }) {
      const busy = removingIds.has(row.id);
      const hasChildren = parents.value.has(row.id);
      return (
        <>
          <ElButton
            link
            type="primary"
            disabled={busy}
            onClick={() => owner.openEdit(dictionaryId.value, row)}
          >
            修改
          </ElButton>
          <ElButton
            link
            type="primary"
            disabled={busy || row.level >= DICTIONARY_ITEM_MAX_LEVEL}
            onClick={() => owner.openAdd(dictionaryId.value, row)}
          >
            添加子项
          </ElButton>
          <ElButton link type="danger" disabled={busy || hasChildren} onClick={() => void remove(row)}>
            删除
          </ElButton>
        </>
      );
    }

    function renderDialog() {
      const { form } = owner;
      const pending = owner.pending.value;
      return (
        <ElDialog
          class={[styles.itemDialog, 'dialog-panel-header']}
          modelValue={owner.target.value !== null}
          title={dialogTitle.value}
          destroyOnClose
          appendToBody
          closeOnClickModal={false}
          closeOnPressEscape={!pending}
          showClose={!pending}
          onUpdate:modelValue={(open: boolean) => {
            if (!open) {
              owner.close();
            }
          }}
        >
          {{
            header: () => <MxTitle level="panel">{dialogTitle.value}</MxTitle>,
            default: () => (
              <>
                {owner.error.value && (
                  <ElAlert class={styles.dialogNotice} type="error" closable={false} title={owner.error.value} />
                )}
                <ElForm
                  ref={formRef}
                  class={styles.itemForm}
                  model={form}
                  rules={rules}
                  labelPosition="top"
                >
                  {owner.parentPath.value && (
                    <ElFormItem key="parent" label="上级">
                      <span class={styles.parentPath}>{owner.parentPath.value}</span>
                    </ElFormItem>
                  )}
                  <ElFormItem key="name" label="名称" prop="name">
                    <ElInput
                      modelValue={form.name}
                      onUpdate:modelValue={(value: string) => {
                        form.name = value;
                      }}
                      placeholder="请输入名称"
                      maxlength={DICTIONARY_NAME_MAX_LENGTH}
                      showWordLimit
                      disabled={pending}
                    />
                  </ElFormItem>
                  <ElFormItem key="code" label="代码" prop="code">
                    <ElInput
                      modelValue={form.code}
                      onUpdate:modelValue={(value: string) => {
                        form.code = value;
                      }}
                      placeholder="请输入代码"
                      maxlength={DICTIONARY_CODE_MAX_LENGTH}
                      showWordLimit
                      disabled={pending}
                    />
                  </ElFormItem>
                  <ElFormItem key="sort" label="排序" prop="sort">
                    <ElInputNumber
                      modelValue={form.sort ?? undefined}
                      onUpdate:modelValue={(value: number | null | undefined) => {
                        form.sort = value ?? null;
                      }}
                      min={0}
                      step={1}
                      precision={0}
                      controlsPosition="right"
                      disabled={pending}
                    />
                  </ElFormItem>
                  <ElFormItem key="remark" label="备注" prop="remark">
                    <ElInput
                      modelValue={form.remark}
                      onUpdate:modelValue={(value: string) => {
                        form.remark = value;
                      }}
                      type="textarea"
                      rows={3}
                      maxlength={DICTIONARY_REMARK_MAX_LENGTH}
                      showWordLimit
                      disabled={pending}
                    />
                  </ElFormItem>
                </ElForm>
              </>
            ),
            footer: () => (
              <>
                <ElButton disabled={pending} onClick={owner.close}>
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
    }

    function renderHead() {
      const { category, dictionary } = props.location;
      const loaded = loadedItems.value !== undefined;
      const total = items.value.length;
      const count = filtering.value ? `${filtered.value.matched.size} / ${total}` : `${total}`;
      const description = loaded ? `${category.name} · ${count} 项` : category.name;
      return (
        <div class={styles.itemsHead}>
          <MxTitle class={styles.itemsTitle} description={description}>
            {dictionary.name}
          </MxTitle>
          <div class={styles.itemsFilter}>
            <ElInput
              modelValue={keyword.value}
              onUpdate:modelValue={(value: string) => (keyword.value = value)}
              placeholder="搜索名称、代码"
              aria-label="搜索字典项的名称、代码"
              prefixIcon={Search}
              clearable
              disabled={!loaded}
            />
            {levels.value.length > 1 && (
              <ElSelect
                class={styles.levelSelect}
                modelValue={level.value ?? undefined}
                onUpdate:modelValue={(value: number | undefined) => (pickedLevel.value = value ?? null)}
                placeholder="全部层级"
                aria-label="按层级筛选"
                clearable
              >
                {levels.value.map(value => (
                  <ElOption key={value} label={LEVEL_TAGS[value - 1]?.label ?? `${value}级`} value={value} />
                ))}
              </ElSelect>
            )}
          </div>
          <div class={styles.itemsActions}>
            {props.compact && (
              <ElButton key="back" ref={backButton} icon={ArrowLeft} onClick={() => emit('back')}>
                返回
              </ElButton>
            )}
            {props.compact ? (
              <ElTooltip key="add" content="新增字典项" placement="top" showAfter={200} hideAfter={0} triggerKeys={[]}>
                <ElButton
                  class={styles.iconButton}
                  type="primary"
                  icon={Plus}
                  disabled={!loaded}
                  aria-label="新增字典项"
                  onClick={() => owner.openAdd(dictionaryId.value)}
                />
              </ElTooltip>
            ) : (
              <ElButton
                key="add"
                type="primary"
                icon={Plus}
                disabled={!loaded}
                onClick={() => owner.openAdd(dictionaryId.value)}
              >
                新增字典项
              </ElButton>
            )}
          </div>
        </div>
      );
    }

    function renderContent() {
      const loaded = loadedItems.value !== undefined;
      return (
        <>
          {itemsQuery.isError.value && (
            <ElAlert class={styles.notice} type="error" closable={false}>
              字典项加载失败{loaded ? '，当前显示上次结果' : ''}
              <ElButton link type="primary" onClick={() => void itemsQuery.refetch()}>
                重试
              </ElButton>
            </ElAlert>
          )}
          {loaded ? (
            <ElTable
              class={styles.table}
              data={shownRows.value}
              rowClassName={({ row }: { row: DictionaryItemNode }) =>
                filtering.value && !filtered.value.matched.has(row.id) ? (styles.contextRow ?? '') : ''
              }
              rowKey="id"
              indent={24}
              expandRowKeys={expandedKeys.value}
              height="100%"
              emptyText={filtering.value ? '没有匹配的字典项' : '暂无字典项'}
              onExpand-change={(row: DictionaryItemNode, expanded: boolean) => {
                if (!filtering.value) {
                  setCollapsed(row.id, !expanded);
                }
              }}
            >
              {/* Element 把展开箭头画在第一个 type 为 default 的列：层级列声明成 index（插槽照常显示），箭头落在名称列 */}
              <ElTableColumn type="index" label="层级" width="80">
                {{ default: renderLevel }}
              </ElTableColumn>
              <ElTableColumn prop="name" label="字典项名称" minWidth="180" showOverflowTooltip>
                {{ default: renderName }}
              </ElTableColumn>
              <ElTableColumn prop="code" label="字典项代码" minWidth="112" showOverflowTooltip />
              <ElTableColumn prop="sort" label="排序" width="72" align="center" />
              <ElTableColumn prop="remark" label="备注" minWidth="140" showOverflowTooltip />
              <ElTableColumn label="操作" width="192" align="center" fixed="right">
                {{ default: renderActions }}
              </ElTableColumn>
            </ElTable>
          ) : (
            showLoading.value && <ElSkeleton rows={6} animated aria-label="正在加载字典项" />
          )}
        </>
      );
    }

    return () => (
      <div class={styles.items}>
        {renderHead()}
        {renderContent()}
        {renderDialog()}
      </div>
    );
  }
});
