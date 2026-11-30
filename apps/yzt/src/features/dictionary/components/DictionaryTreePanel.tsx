import { Delete, EditPen, Plus } from '@element-plus/icons-vue';
import { MxPanel, MxTitle } from '@mx/ui';
import {
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElMessage,
  ElMessageBox,
  ElTree,
  type TreeInstance
} from 'element-plus';
import { computed, defineComponent, nextTick, onBeforeUnmount, type PropType, reactive, ref, watch } from 'vue';
import { DICTIONARY_NAME_MAX_LENGTH, useDictionaryStore } from '@/shared/dictionary/store';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { revealInScroll } from '@/shared/map/layer-panel/scroll';
import { type DictionaryEditKind, useDictionaryEditor } from '../composables/useDictionaryEditor';
import styles from './Dictionary.module.scss';

/** 树的节点：分类下面是字典，字典是末级 */
interface TreeNode {
  id: string;
  name: string;
  kind: 'category' | 'dictionary';
  children?: TreeNode[];
}

const DIALOG_TITLES: Record<DictionaryEditKind, string> = {
  'add-category': '新增分类',
  'rename-category': '重命名分类',
  'add-dictionary': '新增字典',
  'rename-dictionary': '重命名字典'
};

// 操作按钮在树节点里，点击不能同时选中节点
function renderAction(icon: typeof Plus, label: string, onClick: () => void, type?: 'primary' | 'danger') {
  return (
    <ElButton
      link
      type={type}
      icon={icon}
      aria-label={label}
      onClick={(event: MouseEvent) => {
        event.stopPropagation();
        onClick();
      }}
    />
  );
}

/** 字典分类树：分类可以新增字典、重命名、删除；字典是末级，只能选中、重命名、删除 */
export const DictionaryTreePanel = defineComponent({
  name: 'DictionaryTreePanel',
  props: {
    // 选中的字典 ID
    selected: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    select: (_id: string | null) => true
  },
  setup(props, { emit }) {
    const store = useDictionaryStore();
    const editor = useDictionaryEditor();
    const tree = ref<TreeInstance>();
    const nodes = computed<TreeNode[]>(() =>
      store.categories.map(category => ({
        id: category.id,
        name: category.name,
        kind: 'category',
        children: category.dictionaries.map(dictionary => ({
          id: dictionary.id,
          name: dictionary.name,
          kind: 'dictionary'
        }))
      }))
    );
    const dialogTitle = computed(() => {
      const kind = editor.target.value?.kind;
      return kind ? DIALOG_TITLES[kind] : '';
    });
    const nameLabel = computed(() => (editor.target.value?.kind.endsWith('category') ? '分类名称' : '字典名称'));
    // 写入字典 store 都会换一份树的数据、重建节点；收起的分类记在这里，重建后不再展开，新增的分类默认展开
    const collapsed = reactive(new Set<string>());
    const expandedKeys = computed(() => nodes.value.map(node => node.id).filter(id => !collapsed.has(id)));

    // 树重建（增删改名）后，高亮跟上
    watch(nodes, () => {
      void nextTick(() => tree.value?.setCurrentKey(props.selected ?? undefined));
    });
    // 打开页面和换了选中的字典时（"配置字典项"跳过来、在树上点选），高亮跟上，并把它滚到看得见；
    // 只在选中变化时滚，增删改重建树时不把用户滚开的位置拉回来
    watch(
      () => props.selected,
      () => {
        void nextTick(() => {
          tree.value?.setCurrentKey(props.selected ?? undefined);
          const root: unknown = tree.value?.$el;
          const current =
            root instanceof HTMLElement ? root.querySelector('.is-current > .el-tree-node__content') : null;
          if (current instanceof HTMLElement) {
            revealInScroll(current);
          }
        });
      },
      { immediate: true }
    );

    // ElMessageBox 不随组件卸载关闭：卸载时只关掉本组件打开的确认框
    let confirmingRemoval = false;
    onBeforeUnmount(() => {
      if (confirmingRemoval) {
        ElMessageBox.close();
      }
    });

    async function confirmRemoval(title: string, message: string): Promise<boolean> {
      confirmingRemoval = true;
      try {
        await ElMessageBox.confirm(<p class={styles.confirmText}>{message}</p>, title, {
          type: 'warning',
          confirmButtonText: '删除'
        });
        return true;
      } catch {
        // 点了取消、关闭，或组件卸载时被关闭
        return false;
      } finally {
        confirmingRemoval = false;
      }
    }

    async function removeCategory(node: TreeNode) {
      if (confirmingRemoval) {
        return;
      }
      const count = node.children?.length ?? 0;
      const message =
        count > 0
          ? `确定删除分类「${node.name}」吗？其中的 ${count} 个字典和它们的字典项会一起删除，删除后不能恢复。`
          : `确定删除分类「${node.name}」吗？删除后不能恢复。`;
      if (!(await confirmRemoval('删除分类', message))) {
        return;
      }
      const hadSelected = node.children?.some(child => child.id === props.selected) ?? false;
      if (store.removeCategory(node.id)) {
        ElMessage.success('分类已删除');
        if (hadSelected) {
          emit('select', null);
        }
      }
    }

    async function removeDictionary(node: TreeNode) {
      if (confirmingRemoval) {
        return;
      }
      const message = `确定删除字典「${node.name}」吗？其中的字典项会一起删除，删除后不能恢复。`;
      if (!(await confirmRemoval('删除字典', message))) {
        return;
      }
      if (store.removeDictionary(node.id)) {
        ElMessage.success('字典已删除');
        if (node.id === props.selected) {
          emit('select', null);
        }
      }
    }

    function submit() {
      const kind = editor.target.value?.kind;
      const id = editor.submit();
      if (id === null) {
        return;
      }
      ElMessage.success(kind === 'add-category' || kind === 'rename-category' ? '分类已保存' : '字典已保存');
      // 新增的字典直接选中，接着维护字典项
      if (kind === 'add-dictionary') {
        emit('select', id);
      }
    }

    function selectNode(node: TreeNode) {
      if (node.kind === 'dictionary') {
        emit('select', node.id);
      } else {
        // 点分类只展开收起，高亮留在原来的字典上
        tree.value?.setCurrentKey(props.selected ?? undefined);
      }
    }

    function renderNode({ data }: { data: TreeNode }) {
      const actions =
        data.kind === 'category'
          ? [
            renderAction(Plus, `在${data.name}新增字典`, () => editor.open('add-dictionary', data.id), 'primary'),
            renderAction(EditPen, `重命名${data.name}`, () => editor.open('rename-category', data.id)),
            renderAction(Delete, `删除${data.name}`, () => void removeCategory(data), 'danger')
          ]
          : [
            renderAction(EditPen, `重命名${data.name}`, () => editor.open('rename-dictionary', data.id)),
            renderAction(Delete, `删除${data.name}`, () => void removeDictionary(data), 'danger')
          ];
      return (
        <span class={[styles.treeRow, data.id === props.selected && styles.selected]}>
          {data.kind === 'category' && <SvgIcon class={styles.treeIcon} name="menu-dictionary" size={18} />}
          <span class={styles.treeName} title={data.name}>
            {data.name}
          </span>
          <span class={styles.treeActions}>{actions}</span>
        </span>
      );
    }

    function renderDialog() {
      return (
        <ElDialog
          class={[styles.nameDialog, 'dialog-panel-header']}
          modelValue={editor.target.value !== null}
          title={dialogTitle.value}
          destroyOnClose
          appendToBody
          closeOnClickModal={false}
          onUpdate:modelValue={(open: boolean) => {
            if (!open) {
              editor.close();
            }
          }}
        >
          {{
            header: () => <MxTitle level="panel">{dialogTitle.value}</MxTitle>,
            default: () => (
              <ElForm labelPosition="top">
                <ElFormItem label={nameLabel.value} required error={editor.error.value}>
                  <ElInput
                    modelValue={editor.name.value}
                    onUpdate:modelValue={editor.setName}
                    placeholder={`请输入${nameLabel.value}`}
                    maxlength={DICTIONARY_NAME_MAX_LENGTH}
                    showWordLimit
                    onKeydown={(event: Event | KeyboardEvent) => {
                      // 输入法选字时的回车不算提交
                      if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing) {
                        event.preventDefault();
                        submit();
                      }
                    }}
                  />
                </ElFormItem>
              </ElForm>
            ),
            footer: () => (
              <>
                <ElButton onClick={editor.close}>取消</ElButton>
                <ElButton type="primary" onClick={submit}>
                  保存
                </ElButton>
              </>
            )
          }}
        </ElDialog>
      );
    }

    return () => (
      <MxPanel headerTone="muted" title="字典分类">
        {{
          actions: () => (
            <ElButton type="primary" icon={Plus} onClick={() => editor.open('add-category')}>
              新增分类
            </ElButton>
          ),
          default: () => [
            nodes.value.length > 0 ? (
              <ElTree
                key="tree"
                class={styles.tree}
                ref={tree}
                data={nodes.value}
                props={{ label: 'name', children: 'children' }}
                nodeKey="id"
                defaultExpandedKeys={expandedKeys.value}
                highlightCurrent
                currentNodeKey={props.selected ?? undefined}
                onNode-click={selectNode}
                onNode-collapse={(node: TreeNode) => collapsed.add(node.id)}
                onNode-expand={(node: TreeNode) => collapsed.delete(node.id)}
              >
                {{ default: renderNode }}
              </ElTree>
            ) : (
              <div key="empty" class={styles.state}>
                暂无字典分类
              </div>
            ),
            renderDialog()
          ]
        }}
      </MxPanel>
    );
  }
});
