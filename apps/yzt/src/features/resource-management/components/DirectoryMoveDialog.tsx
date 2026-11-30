import { MxTitle } from '@mx/ui';
import { ElButton, ElDialog, ElForm, ElFormItem, ElRadio, ElTree } from 'element-plus';
import { computed, defineComponent, type PropType } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import type { ResourceDirectory } from '../api';
import type { useDirectoryMove } from '../composables/useDirectoryMove';
import { resourceDirectoryIcon } from '../directory-icons';
import styles from './ResourceManagement.module.scss';

// 目标树的第一行"顶层"；真实节点的 ID 不会是空字符串（接口校验 min(1)）
const TOP_KEY = '';

interface TargetNode {
  id: string;
  name: string;
  source?: ResourceDirectory;
  children?: TargetNode[];
}

function toTarget(node: ResourceDirectory): TargetNode {
  return { id: node.id, name: node.name, source: node, children: node.children?.map(toTarget) };
}

/** 调整所属目录：选一个目标（能选的行带单选框），确定后由拥有者（useDirectoryMove）写入 */
export const DirectoryMoveDialog = defineComponent({
  name: 'DirectoryMoveDialog',
  props: {
    owner: { type: Object as PropType<ReturnType<typeof useDirectoryMove>>, required: true },
    nodes: { type: Array as PropType<ResourceDirectory[]>, required: true }
  },
  emits: {
    // 调整完成，parentId 是目标（null 是顶层）
    moved: (_parentId: string | null) => true
  },
  setup(props, { emit }) {
    const showSaving = useDelayedFlag(() => props.owner.pending.value);
    const showChecking = useDelayedFlag(() => props.owner.check.value.state === 'checking');
    const data = computed<TargetNode[]>(() => [{ id: TOP_KEY, name: '顶层', children: props.nodes.map(toTarget) }]);
    const chosen = computed(() => {
      const value = props.owner.parentId.value;
      return value === null ? TOP_KEY : value;
    });
    const parentOf = (node: TargetNode) => (node.id === TOP_KEY ? null : node.id);

    async function confirm() {
      const parentId = props.owner.parentId.value;
      if (parentId !== undefined && (await props.owner.submit())) {
        emit('moved', parentId);
      }
    }

    function renderNode({ data: node }: { data: TargetNode }) {
      const selectable = props.owner.selectable(parentOf(node));
      const icon = node.source && (
        <SvgIcon
          class={styles.moveIcon}
          name={resourceDirectoryIcon(node.source)}
          size={18}
        />
      );
      if (!selectable) {
        return (
          <span class={[styles.moveRow, styles.moveDisabled]}>
            {icon}
            <span class={styles.moveName} title={node.name}>
              {node.name}
            </span>
          </span>
        );
      }
      return (
        <span class={styles.moveRow}>
          {/* 点单选框由它自己选，不再冒泡成点整行（否则会选两次） */}
          <span class={styles.moveRadioWrap} onClick={(event: MouseEvent) => event.stopPropagation()}>
            <ElRadio
              class={styles.moveRadio}
              modelValue={chosen.value}
              value={node.id}
              aria-label={node.name}
              onUpdate:modelValue={() => void props.owner.choose(parentOf(node))}
            />
          </span>
          {icon}
          <span class={styles.moveName} title={node.name}>
            {node.name}
          </span>
        </span>
      );
    }

    function renderBody() {
      const { owner } = props;
      const check = owner.check.value;
      const names = owner.target.value?.names.join('、') ?? '';
      const error = check.state === 'blocked' ? check.message : owner.error.value;
      return (
        <ElForm labelPosition="top">
          <ElFormItem label="调整的目录">
            <span class={styles.moveNames} title={names}>
              {names}
            </span>
          </ElFormItem>
          <ElFormItem label="所属目录" error={error}>
            <ElTree
              class={[styles.moveTree, error && styles.moveTreeError]}
              data={data.value}
              props={{ label: 'name', children: 'children' }}
              nodeKey="id"
              defaultExpandAll
              expandOnClickNode={false}
              onNode-click={(node: TargetNode) => void owner.choose(parentOf(node))}
            >
              {{ default: renderNode }}
            </ElTree>
          </ElFormItem>
        </ElForm>
      );
    }

    return () => {
      const { owner } = props;
      return (
        <ElDialog
          class={[styles.moveDialog, 'dialog-panel-header']}
          modelValue={owner.target.value !== null}
          title="调整所属目录"
          appendToBody
          destroyOnClose
          closeOnClickModal={false}
          // 调整中不能关闭
          closeOnPressEscape={!owner.pending.value}
          showClose={!owner.pending.value}
          onUpdate:modelValue={(open: boolean) => {
            if (!open) {
              owner.close();
            }
          }}
        >
          {{
            header: () => <MxTitle level="panel">调整所属目录</MxTitle>,
            default: renderBody,
            footer: () => (
              <>
                <ElButton disabled={owner.pending.value} onClick={owner.close}>
                  取消
                </ElButton>
                <ElButton
                  type="primary"
                  disabled={!owner.canSubmit.value}
                  loading={showSaving.value || showChecking.value}
                  onClick={() => void confirm()}
                >
                  确定
                </ElButton>
              </>
            )
          }}
        </ElDialog>
      );
    };
  }
});
