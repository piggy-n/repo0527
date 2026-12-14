import { Search } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElMessage,
  ElTree,
  type TreeInstance
} from 'element-plus';
import { defineComponent, nextTick, type PropType, ref, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { useTreeExpansion } from '@/shared/tree/useTreeExpansion';
import type { useResourceTransfer } from '../composables/useResourceTransfer';
import { descendantCodes, type PickerNode } from '../transfer-tree';
import styles from './ResourceTransferDialog.module.scss';

// 按资源名称筛选（不区分大小写）；目录本身不参与，下面有匹配的资源时由 Element 显示
function matches(value: unknown, data: { name?: unknown; resource?: unknown }) {
  return (
    data.resource === true &&
    typeof data.name === 'string' &&
    typeof value === 'string' &&
    data.name.toLowerCase().includes(value.toLowerCase())
  );
}

/** 调入资源：在可选树里勾资源，确定后由拥有者（useResourceTransfer）写入 */
export const ResourceTransferDialog = defineComponent({
  name: 'ResourceTransferDialog',
  props: {
    owner: { type: Object as PropType<ReturnType<typeof useResourceTransfer>>, required: true }
  },
  emits: {
    // 调入完成，targetId 是调到的资源节点
    transferred: (_targetId: string) => true,
    // 关闭动画结束（从目录设置打开时回到设置）
    closed: () => true
  },
  setup(props, { emit }) {
    const tree = ref<TreeInstance>();
    const keyword = ref('');
    const expansion = useTreeExpansion<PickerNode>({
      tree,
      nodes: () => props.owner.tree.value ?? [],
      keyOf: node => node.key,
      childrenOf: node => node.children,
      keyword: () => keyword.value.trim()
    });
    const showLoading = useDelayedFlag(() => props.owner.query.isLoading.value);
    const showSaving = useDelayedFlag(() => props.owner.pending.value);

    // 树上的勾选与半选态跟着拥有者（只传叶资源 code，父级全选/半选由 Element 自动联动；提交中点的复选框也还原）
    function syncChecked() {
      tree.value?.setCheckedKeys(props.owner.selected.value, true);
    }

    // 读到（或重新读到）一份树：恢复勾选；筛选和展开由 expansion 恢复
    watch(
      () => props.owner.tree.value,
      () => void nextTick(syncChecked)
    );

    // 每次打开从空的筛选、默认的展开开始
    watch(
      () => props.owner.target.value,
      target => {
        if (target) {
          keyword.value = '';
          expansion.reset();
        }
      }
    );

    // 点击资源或父级目录复选框时，目录在有筛选词时仅收集可见匹配的子资源 code；按该集合是否全选决定勾上或取消
    function toggle(data: PickerNode) {
      const term = keyword.value.trim();
      const codes =
        !data.resource && term ? descendantCodes(data, item => matches(term, item)) : descendantCodes(data);
      const selected = new Set(props.owner.selected.value);
      const check = !codes.every(code => selected.has(code));
      props.owner.setManyChecked(codes, check);
      void nextTick(syncChecked);
    }

    async function confirm() {
      // 成功后拥有者会关闭弹窗、清掉目标，先记下
      const targetId = props.owner.target.value?.id;
      const count = await props.owner.submit();
      if (count > 0 && targetId) {
        ElMessage.success(`已调入 ${count} 项资源`);
        emit('transferred', targetId);
      }
    }

    function renderTree() {
      const { owner } = props;
      const nodes = owner.tree.value;
      if (!nodes) {
        if (owner.query.isError.value) {
          return (
            <ElAlert class={styles.loadError} type="error" closable={false}>
              资源加载失败
              <ElButton link type="primary" onClick={() => void owner.query.refetch()}>
                重试
              </ElButton>
            </ElAlert>
          );
        }
        return <div class={styles.state}>{showLoading.value ? '正在加载资源…' : ''}</div>;
      }
      return (
        <ElTree
          ref={tree}
          class={[styles.tree, owner.pending.value && 'tree-checkbox-locked']}
          data={nodes}
          nodeKey="key"
          props={{ label: 'name', children: 'children' }}
          showCheckbox
          defaultExpandedKeys={expansion.keys.value}
          autoExpandParent={false}
          filterNodeMethod={matches}
          emptyText={keyword.value.trim() ? '没有匹配的资源' : '暂无可调入的资源'}
          onCheck={(data: PickerNode) => toggle(data)}
          onNode-expand={expansion.onExpand}
          onNode-collapse={expansion.onCollapse}
        >
          {{
            // 名称放不下时省略，悬停看全称
            default: ({ data }: { data: PickerNode }) => (
              <span class={styles.name} title={data.name}>
                {data.name}
              </span>
            )
          }}
        </ElTree>
      );
    }

    function renderBody() {
      const { owner } = props;
      return (
        <ElForm labelPosition="top">
          {owner.error.value && (
            <ElAlert class={styles.notice} type="error" title={owner.error.value} closable={false} />
          )}
          <ElFormItem label="调入到">
            <span class={styles.path} title={owner.target.value?.path}>
              {owner.target.value?.path}
            </span>
          </ElFormItem>
          <ElFormItem label="资源">
            <div class={styles.picker}>
              <ElInput
                modelValue={keyword.value}
                onUpdate:modelValue={(value: string) => (keyword.value = value)}
                placeholder="资源名称"
                aria-label="筛选资源"
                prefixIcon={Search}
                clearable
                disabled={!owner.tree.value}
              />
              <div class={styles.box}>{renderTree()}</div>
            </div>
          </ElFormItem>
        </ElForm>
      );
    }

    return () => {
      const { owner } = props;
      return (
        <ElDialog
          class={[styles.dialog, 'dialog-panel-header']}
          modelValue={owner.target.value !== null}
          title="调入资源"
          // 树有固定高度，矮屏时上下居中才放得下
          alignCenter
          appendToBody
          destroyOnClose
          closeOnClickModal={false}
          // 提交中不能关闭
          closeOnPressEscape={!owner.pending.value}
          showClose={!owner.pending.value}
          onUpdate:modelValue={(open: boolean) => {
            if (!open) {
              owner.close();
            }
          }}
          onClosed={() => emit('closed')}
        >
          {{
            header: () => <MxTitle level="panel">调入资源</MxTitle>,
            default: renderBody,
            footer: () => (
              <div class={styles.footer}>
                <span class={styles.count}>已选 {owner.selected.value.length} 项</span>
                <ElButton disabled={owner.pending.value} onClick={owner.close}>
                  取消
                </ElButton>
                <ElButton
                  type="primary"
                  disabled={!owner.canSubmit.value}
                  loading={showSaving.value}
                  onClick={() => void confirm()}
                >
                  确定
                </ElButton>
              </div>
            )
          }}
        </ElDialog>
      );
    };
  }
});
