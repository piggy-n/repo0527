import { Plus } from '@element-plus/icons-vue';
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
import { TreeRow } from '@/shared/tree-row/TreeRow';
import type { ResourceDirectory } from '../api';
import { DIRECTORY_NAME_MAX_LENGTH, useDirectoryEditor } from '../composables/useDirectoryEditor';
import { useResourceTransfer } from '../composables/useResourceTransfer';
import { directoryIds, findAddedDirectory, findDirectory, isResourceNode } from '../directory-tree';
import { DirectoryActions } from './DirectoryActions';
import { ResourceTransferDialog } from './ResourceTransferDialog';
import styles from './ResourceManagement.module.scss';

/**
 * 资源目录面板：多级目录树、行内维护和调入资源，选中只跟随 props.selected；
 * 交互见 docs/modules/resource-management.md 的"多级目录""调入资源"
 */
export const ResourceDirectoryPanel = defineComponent({
  name: 'ResourceDirectoryPanel',
  props: {
    nodes: { type: Array as PropType<ResourceDirectory[]>, required: true },
    selected: String,
    loading: Boolean,
    error: Boolean,
    // 查询配置导入期间不能改目录
    maintenanceDisabled: Boolean,
    // 切换前的检查（例如查询配置导入中），返回 false 时不切换
    beforeSelect: Function as PropType<(id: string) => boolean | Promise<boolean>>,
    // 组件样例：不读资源条数（不请求接口）
    skipCounts: Boolean
  },
  emits: {
    select: (_id: string) => true,
    retry: () => true
  },
  setup(props, { emit }) {
    const layout = useSplitLayout();
    const tree = ref<TreeInstance>();
    const editor = useDirectoryEditor(() => props.nodes);
    const transfer = useResourceTransfer();
    const showLoading = useDelayedFlag(() => props.loading);
    const showSaving = useDelayedFlag(editor.pending);
    const showChecking = useDelayedFlag(() => editor.check.value.state === 'checking');
    // 写入中（含调入资源）、编辑查询配置或导入期间不能维护；还有进行中的维护（删除前查资源条数、等确认）时也不能再开一次
    const entriesDisabled = () =>
      editor.pending.value || transfer.pending.value || props.maintenanceDisabled || editor.target.value !== null;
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

    // 树重建（增删改名）后恢复高亮
    watch(
      () => props.nodes,
      () => {
        void nextTick(() => {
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
      // 新增接口不返回 ID，且目录允许跨级/父子重名：记录提交前已有节点 ID，在目标父级下找新增的节点
      const existingIds = target?.kind === 'add' ? directoryIds(props.nodes) : undefined;
      if (!(await editor.submit())) {
        return;
      }
      ElMessage.success('目录已保存');
      // 新增后展开上级、选中新节点
      const location =
        target?.kind === 'add' && existingIds ? findAddedDirectory(props.nodes, target.id, name, existingIds) : undefined;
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

    // 调到这个资源节点下
    function startTransfer(id: string) {
      const location = findDirectory(props.nodes, id);
      if (location) {
        transfer.open(location);
      }
    }

    // 调入后选中目标，右侧列出调进来的资源（窄屏时抽屉保持打开，同新增）
    async function transferred(id: string) {
      const location = findDirectory(props.nodes, id);
      if (location) {
        location.ancestors.forEach(node => collapsed.delete(node.id));
        await selectNode(location.node, false);
      }
    }

    function renderNode({ data }: { data: ResourceDirectory }) {
      return (
        <TreeRow name={data.name} icon={isResourceNode(data) ? 'resource-default' : undefined}>
          {{
            actions: () => (
              <DirectoryActions
                node={data}
                disabled={entriesDisabled()}
                skipCounts={props.skipCounts}
                onAdd={() => void editor.open('add', data.id)}
                onTransfer={() => startTransfer(data.id)}
                onEdit={() => void editor.open('rename', data.id)}
                onRemove={() => void remove(data.id)}
              />
            )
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
          class={styles.tree}
          ref={tree}
          data={props.nodes}
          props={{ label: 'name', children: 'children' }}
          nodeKey="id"
          defaultExpandedKeys={expandedKeys.value}
          // 展开列表变化时只展开列出的节点，不顺带展开上级：否则收起一个节点时，它下面展开着的目录节点会把它又撑开
          autoExpandParent={false}
          highlightCurrent
          currentNodeKey={props.selected}
          onNode-click={(node: ResourceDirectory) => void selectNode(node)}
          onNode-collapse={(node: ResourceDirectory) => collapsed.add(node.id)}
          onNode-expand={(node: ResourceDirectory) => collapsed.delete(node.id)}
        >
          {{ default: renderNode }}
        </ElTree>
      );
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
            <ResourceTransferDialog key="transfer" owner={transfer} onTransferred={id => void transferred(id)} />
          ]
        }}
      </MxPanel>
    );
  }
});
