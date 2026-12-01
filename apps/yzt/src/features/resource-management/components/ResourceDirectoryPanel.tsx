import { Plus, Rank } from '@element-plus/icons-vue';
import { MxPanel, MxTitle, useSplitLayout } from '@mx/ui';
import {
  ElAlert,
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
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { revealInScroll } from '@/shared/map/layer-panel/scroll';
import { TreeAction, TreeRow } from '@/shared/tree-row/TreeRow';
import type { ResourceDirectory } from '../api';
import { DIRECTORY_NAME_MAX_LENGTH, useDirectoryEditor } from '../composables/useDirectoryEditor';
import { useDirectoryMove } from '../composables/useDirectoryMove';
import { descendantIds, findDirectory, findDirectoryByName, isResourceNode, topmostIds } from '../directory-tree';
import { resourceDirectoryIcon } from '../directory-icons';
import { DirectoryMoveDialog } from './DirectoryMoveDialog';
import styles from './ResourceManagement.module.scss';

/**
 * 资源目录面板：多级目录树、行内维护和批量调整所属目录，选中只跟随 props.selected；
 * 交互见 docs/modules/resource-management.md 的"多级目录与调整所属目录"
 */
export const ResourceDirectoryPanel = defineComponent({
  name: 'ResourceDirectoryPanel',
  props: {
    nodes: { type: Array as PropType<ResourceDirectory[]>, required: true },
    selected: String,
    loading: Boolean,
    error: Boolean,
    // 编辑查询配置、导入期间不能改目录
    maintenanceDisabled: Boolean,
    // 切换前的确认（例如查询配置有未保存的修改、导入中），返回 false 时不切换
    beforeSelect: Function as PropType<(id: string) => Promise<boolean>>
  },
  emits: {
    select: (_id: string) => true,
    retry: () => true
  },
  setup(props, { emit }) {
    const layout = useSplitLayout();
    const tree = ref<TreeInstance>();
    const editor = useDirectoryEditor(() => props.nodes);
    const mover = useDirectoryMove(() => props.nodes);
    const showLoading = useDelayedFlag(() => props.loading);
    const showSaving = useDelayedFlag(editor.pending);
    const showChecking = useDelayedFlag(() => editor.check.value.state === 'checking');
    // 写入中、编辑查询配置或导入期间不能维护，复选框也锁住
    const actionsDisabled = () => editor.pending.value || mover.pending.value || props.maintenanceDisabled;
    // 还有进行中的维护（删除前查资源条数、等确认）时，行尾和头部的维护入口也不能用，不能再开一次
    const entriesDisabled = () => actionsDisabled() || editor.target.value !== null;
    // 勾选的节点；勾了上级时下级随上级一起调整，显示为勾上并禁用，不单独记
    const checked = reactive(new Set<string>());
    const roots = computed(() => topmostIds(props.nodes, checked));
    const implied = computed(() => {
      const ids = new Set<string>();
      for (const id of roots.value) {
        const node = findDirectory(props.nodes, id)?.node;
        if (node) {
          descendantIds(node).forEach(child => ids.add(child));
        }
      }
      return ids;
    });
    // 写入会换一份树的数据、重建节点；收起的目录节点记在这里，重建后不再展开，新增的默认展开
    const collapsed = reactive(new Set<string>());
    const expandedKeys = computed(() => {
      const ids: string[] = [];
      const visit = (nodes: ResourceDirectory[]) => {
        for (const node of nodes) {
          if (!isResourceNode(node) && !collapsed.has(node.id)) {
            ids.push(node.id);
          }
          visit(node.children ?? []);
        }
      };
      visit(props.nodes);
      return ids;
    });
    const dialogTitle = computed(() => {
      const target = editor.target.value;
      if (target?.kind === 'add') {
        return target.id === null ? '新增目录' : '新增下级目录';
      }
      return target?.kind === 'rename' ? '编辑目录' : '';
    });

    function syncChecked() {
      tree.value?.setCheckedKeys([...roots.value, ...implied.value]);
    }

    // 树重建（增删改名、调整）后：去掉已经不在的勾选，恢复勾选和高亮
    watch(
      () => props.nodes,
      nodes => {
        for (const id of checked) {
          if (!findDirectory(nodes, id)) {
            checked.delete(id);
          }
        }
        void nextTick(() => {
          syncChecked();
          tree.value?.setCurrentKey(props.selected, false);
          // 换数据时 Element 会展开当前节点的上级，又不发 node-expand：按记下的收起状态收回去
          for (const id of collapsed) {
            tree.value?.getNode(id)?.collapse();
          }
        });
      }
    );

    // 换了选中（点选、新增后选中新节点、当前节点被删后页面改选）：高亮跟上，并滚到看得见；
    // 只在选中变化时滚，增删改重建树时不把用户滚开的位置拉回来
    watch(
      () => props.selected,
      selected => {
        // 选中节点的上级会被展开（不发 node-expand），从收起的记录里去掉
        if (selected !== undefined) {
          findDirectory(props.nodes, selected)?.ancestors.forEach(node => collapsed.delete(node.id));
        }
        void nextTick(() => {
          tree.value?.setCurrentKey(props.selected);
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

    // 勾上：之前单独勾的下级并进来；取消：连同随它勾上的下级一起取消。锁住的复选框（维护禁用、随上级勾上的下级）点了还原
    function toggleChecked(node: ResourceDirectory, value: boolean) {
      if (actionsDisabled() || implied.value.has(node.id)) {
        void nextTick(syncChecked);
        return;
      }
      if (value) {
        descendantIds(node).forEach(id => checked.delete(id));
        checked.add(node.id);
      } else {
        checked.delete(node.id);
      }
      void nextTick(syncChecked);
    }

    function clearChecked() {
      checked.clear();
      void nextTick(syncChecked);
    }

    // ElMessageBox 不随组件卸载关闭：卸载时只关掉本组件打开的确认框
    let confirmingRemoval = false;
    let unmounted = false;
    onBeforeUnmount(() => {
      unmounted = true;
      if (confirmingRemoval) {
        ElMessageBox.close();
      }
    });

    async function confirmRemoval(name: string): Promise<boolean> {
      confirmingRemoval = true;
      try {
        await ElMessageBox.confirm(
          <p class={styles.confirmText}>确定删除「{name}」吗？删除后不能恢复。</p>,
          '删除目录',
          { type: 'warning', confirmButtonText: '删除' }
        );
        return true;
      } catch {
        // 点了取消、关闭，或组件卸载时被关闭
        return false;
      } finally {
        confirmingRemoval = false;
      }
    }

    // 删除没有输入弹窗：先开始一次维护（记下节点快照、查资源条数），没有资源再确认、提交；
    // 已有进行中的维护时不开始，查完以后再核对还是这一次、组件还在
    async function remove(id: string) {
      if (confirmingRemoval || !(await editor.open('remove', id))) {
        return;
      }
      const target = editor.target.value;
      const check = editor.check.value;
      if (unmounted || target?.kind !== 'remove' || target.id !== id) {
        return;
      }
      if (check.state !== 'clear') {
        if (check.state === 'blocked') {
          ElMessage.warning(check.message);
        }
        editor.close();
        return;
      }
      if (!(await confirmRemoval(target.name))) {
        editor.close();
        return;
      }
      // submit 仍会核对节点快照、会话和组件是否已卸载，确认框不负责这些
      if (await editor.submit()) {
        ElMessage.success('目录已删除');
      } else if (editor.error.value) {
        ElMessage.error(editor.error.value);
      }
      editor.close();
    }

    async function submit() {
      const target = editor.target.value;
      const name = editor.name.value.trim();
      if (!(await editor.submit())) {
        return;
      }
      ElMessage.success('目录已保存');
      // 新增后展开上级、选中新节点；名称在整棵树里唯一，按名称找回（新增接口不返回 ID）
      const location = target?.kind === 'add' ? findDirectoryByName(props.nodes, name) : undefined;
      if (location) {
        location.ancestors.forEach(node => collapsed.delete(node.id));
        // 窄屏时抽屉保持打开，用户接着在目录里操作
        await selectNode(location.node, false);
      }
    }

    // closeDrawer：窄屏时选完收起抽屉，只有点选节点时收起
    async function selectNode(node: ResourceDirectory, closeDrawer = true) {
      // 先恢复树上的高亮：点到目录节点或切换被拒绝时，高亮仍在原来的资源节点上；
      // 不展开上级，否则收起选中节点所在的目录节点时会马上又展开
      tree.value?.setCurrentKey(props.selected, false);
      if (!isResourceNode(node)) {
        return;
      }
      if (node.id !== props.selected) {
        if (props.beforeSelect && !(await props.beforeSelect(node.id))) {
          return;
        }
        emit('select', node.id);
      }
      // 窄屏时目录在抽屉里，选完收起；点的是已经选中的节点也收起
      if (closeDrawer && layout.compact.value) {
        layout.closeAside();
      }
    }

    function moved(parentId: string | null) {
      if (parentId !== null) {
        collapsed.delete(parentId);
        findDirectory(props.nodes, parentId)?.ancestors.forEach(node => collapsed.delete(node.id));
      }
      clearChecked();
      ElMessage.success('已调整所属目录');
    }

    function renderNode({ data }: { data: ResourceDirectory }) {
      const disabled = entriesDisabled();
      const directory = !isResourceNode(data);
      return (
        <TreeRow name={data.name} icon={resourceDirectoryIcon(data)}>
          {{
            actions: () => [
              <TreeAction
                key="add"
                icon="tree-node-add"
                label="新增下级"
                ariaLabel={`在${data.name}新增下级`}
                disabled={disabled}
                onClick={() => void editor.open('add', data.id)}
              />,
              <TreeAction
                key="edit"
                icon="tree-node-edit"
                label="编辑"
                ariaLabel={`编辑${data.name}`}
                disabled={disabled}
                onClick={() => void editor.open('rename', data.id)}
              />,
              <TreeAction
                key="remove"
                icon="trash"
                label="删除"
                ariaLabel={`删除${data.name}`}
                tip={directory ? '先删除下级目录' : undefined}
                danger
                disabled={disabled || directory}
                onClick={() => void remove(data.id)}
              />
            ]
          }}
        </TreeRow>
      );
    }

    // 没有目录时：加载中显示提示（延迟出现），失败时只显示上面的失败提示
    function renderEmpty() {
      let text = '暂无资源目录';
      if (showLoading.value) {
        text = '正在加载目录…';
      } else if (props.loading || props.error) {
        text = '';
      }
      return (
        <div key="empty" class={styles.state}>
          {text}
        </div>
      );
    }

    function renderTree() {
      return (
        <ElTree
          key="tree"
          class={[styles.tree, 'tree-checkbox-quiet', actionsDisabled() && 'tree-checkbox-locked']}
          ref={tree}
          data={props.nodes}
          props={{
            label: 'name',
            children: 'children',
            // 随上级勾上的下级锁住复选框；不用节点的 disabled，那样整行不能用键盘到达
            class: (data: { id?: unknown }) =>
              typeof data.id === 'string' && implied.value.has(data.id) ? 'is-check-locked' : ''
          }}
          nodeKey="id"
          defaultExpandedKeys={expandedKeys.value}
          // 展开列表变化时只展开列出的节点，不顺带展开上级：否则收起一个节点时，它下面展开着的目录节点会把它又撑开
          autoExpandParent={false}
          highlightCurrent
          currentNodeKey={props.selected}
          showCheckbox
          checkStrictly
          // 点资源节点是选中，不顺带勾选
          checkOnClickLeaf={false}
          onCheck={(data: ResourceDirectory, state: { checkedKeys: (string | number)[] }) =>
            toggleChecked(data, state.checkedKeys.includes(data.id))
          }
          onNode-click={(node: ResourceDirectory) => void selectNode(node)}
          onNode-collapse={(node: ResourceDirectory) => collapsed.add(node.id)}
          onNode-expand={(node: ResourceDirectory) => collapsed.delete(node.id)}
        >
          {{ default: renderNode }}
        </ElTree>
      );
    }

    function renderBatchBar() {
      const disabled = actionsDisabled();
      return [
        <span key="count" class={styles.batchCount}>
          已选 {roots.value.length} 项
        </span>,
        <ElButton key="clear" link type="primary" disabled={disabled} onClick={clearChecked}>
          清空
        </ElButton>,
        <ElButton key="move" type="primary" icon={Rank} disabled={disabled} onClick={() => mover.open(roots.value)}>
          调整所属目录
        </ElButton>
      ];
    }

    function renderDialog() {
      const target = editor.target.value;
      const check = editor.check.value;
      return (
        <ElDialog
          class={[styles.dialog, 'dialog-panel-header']}
          modelValue={target !== null && target.kind !== 'remove'}
          title={dialogTitle.value}
          destroyOnClose
          appendToBody
          closeOnClickModal={false}
          // 保存中不能关闭
          closeOnPressEscape={!editor.pending.value}
          showClose={!editor.pending.value}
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
                {target?.kind === 'add' && (
                  <ElFormItem label="上级目录" error={check.state === 'blocked' ? check.message : ''}>
                    <span class={styles.parentPath}>{editor.parentPath.value}</span>
                  </ElFormItem>
                )}
                <ElFormItem label="目录名称" required error={editor.error.value}>
                  <ElInput
                    modelValue={editor.name.value}
                    onUpdate:modelValue={editor.setName}
                    placeholder="请输入目录名称"
                    maxlength={DIRECTORY_NAME_MAX_LENGTH}
                    showWordLimit
                    disabled={editor.pending.value}
                    onKeydown={(event: Event | KeyboardEvent) => {
                      if (!(event instanceof KeyboardEvent) || event.key !== 'Enter') {
                        return;
                      }
                      // 回车不提交外层表单；输入法选字时的回车不算提交
                      event.preventDefault();
                      if (!event.isComposing) {
                        void submit();
                      }
                    }}
                  />
                </ElFormItem>
              </ElForm>
            ),
            footer: () => (
              <>
                <ElButton disabled={editor.pending.value} onClick={editor.close}>
                  取消
                </ElButton>
                <ElButton
                  type="primary"
                  disabled={!editor.canSubmit.value}
                  loading={showSaving.value || showChecking.value}
                  onClick={() => void submit()}
                >
                  保存
                </ElButton>
              </>
            )
          }}
        </ElDialog>
      );
    }

    return () => (
      <MxPanel headerTone="muted" title="资源目录">
        {{
          actions: () => (
            <ElButton
              type="primary"
              icon={Plus}
              disabled={entriesDisabled()}
              onClick={() => void editor.open('add', null)}
            >
              新增目录
            </ElButton>
          ),
          default: () => [
            props.error && (
              <ElAlert key="error" type="error" closable={false} class={styles.notice}>
                目录加载失败{props.nodes.length > 0 ? '，当前显示上次结果' : ''}
                <ElButton link type="primary" onClick={() => emit('retry')}>
                  重试目录
                </ElButton>
              </ElAlert>
            ),
            props.nodes.length > 0 ? renderTree() : renderEmpty(),
            renderDialog(),
            <DirectoryMoveDialog key="move" owner={mover} nodes={props.nodes} onMoved={moved} />
          ],
          footer: roots.value.length > 0 ? renderBatchBar : undefined
        }}
      </MxPanel>
    );
  }
});
