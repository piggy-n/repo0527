import { useMediaQuery } from '@vueuse/core';
import { MxTitle } from '@mx/ui';
import { ElButton, ElDialog, ElInput, ElMessage, ElTooltip, type InputInstance } from 'element-plus';
import { computed, defineComponent, nextTick, type PropType, ref, watch } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import { TreeAction } from '@/shared/tree-row/TreeRow';
import { DIRECTORY_NAME_MAX_LENGTH, type useDirectoryEditor } from '../composables/useDirectoryEditor';
import type { useDirectoryResources } from '../composables/useDirectoryResources';
import { ancestorPath, type DirectoryLocation, isResourceNode } from '../directory-tree';
import { useResourceCountQuery } from '../queries';
import { DirectoryResourceList } from './DirectoryResourceList';
import styles from './DirectorySettingsDialog.module.scss';

/** 从设置里开的另一个弹窗：先关设置，关完再开（不叠两层） */
export type DirectorySettingsAction = 'transfer' | 'add' | 'remove';

const BUTTON_TYPES = { transfer: undefined, add: 'primary', remove: 'danger' } as const;

// 和样式里的窄屏同一条件：按钮换小号才在一行放得下三个
const NARROW_QUERY = '(max-width: 480px)';

/**
 * 目录设置：上面是目录卡片（名称就地改、上级路径，调入资源、新增下级、删除），资源节点下面是资源（排序、改名）。
 * 做不了的按钮置灰，悬停说明原因；见 docs/modules/resource-management.md 的"目录设置"
 */
export const DirectorySettingsDialog = defineComponent({
  name: 'DirectorySettingsDialog',
  props: {
    modelValue: Boolean,
    // 设置的节点；关闭动画期间仍保留
    location: { type: Object as PropType<DirectoryLocation | null>, default: null },
    editor: { type: Object as PropType<ReturnType<typeof useDirectoryEditor>>, required: true },
    resources: { type: Object as PropType<ReturnType<typeof useDirectoryResources>>, required: true },
    // 写入中、查询配置导入中：不能维护
    disabled: Boolean,
    // 组件样例：不读条数（不请求接口），资源节点按没有资源算
    sample: Boolean
  },
  emits: {
    'update:modelValue': (_open: boolean) => true,
    // 关闭动画结束
    closed: () => true,
    action: (_kind: DirectorySettingsAction) => true
  },
  setup(props, { emit }) {
    const input = ref<InputInstance>();
    const editing = ref(false);
    const narrow = useMediaQuery(NARROW_QUERY);

    const node = computed(() => props.location?.node ?? null);
    const resource = computed(() => node.value !== null && isResourceNode(node.value));
    const count = useResourceCountQuery(() =>
      props.modelValue && resource.value && !props.sample ? (node.value?.id ?? null) : null
    );

    // 资源节点下的资源条数：样例按 0；读失败时不拦（点了以后 useDirectoryEditor 照常再查一次）
    const resourceCount = computed((): number | 'loading' | 'unknown' => {
      if (props.sample) {
        return 0;
      }
      const data = count.data.value;
      if (data && data.id === node.value?.id) {
        return data.count;
      }
      return count.isError.value ? 'unknown' : 'loading';
    });

    // 做不了时的原因，做得了是 null
    const blocked = computed(() => {
      const location = props.location;
      if (!location) {
        return { transfer: null, add: null, remove: null };
      }
      const amount = resourceCount.value;
      const hasResources = typeof amount === 'number' && amount > 0;
      const loading = amount === 'loading' ? '正在读取资源条数' : null;
      if (!resource.value) {
        return { transfer: '有下级目录', add: null, remove: '有下级目录' };
      }
      return {
        transfer: null,
        // 有资源时也能新增下级（用户 2026-12-07）：之后它是目录节点，原来的资源在树里看不到，要先调走
        add: null,
        remove: loading ?? (hasResources ? '目录下有资源' : null)
      };
    });

    // 设置关了、换了节点（关的时候节点可能同时清空）：放弃改名；维护被别处结束（换会话）：退出改名
    watch(
      () => [props.modelValue, node.value?.id, props.editor.target.value] as const,
      ([open, id, target]) => {
        if (!editing.value) {
          return;
        }
        if (target?.kind !== 'rename') {
          editing.value = false;
        } else if (!open || target.id !== id) {
          cancelRename();
        }
      }
    );

    async function startRename() {
      const id = node.value?.id;
      if (!id || props.disabled || !(await props.editor.open('rename', id))) {
        return;
      }
      editing.value = true;
      void nextTick(() => {
        input.value?.focus();
        input.value?.select();
      });
    }

    function cancelRename() {
      props.editor.close();
      editing.value = false;
    }

    // 回车、点到别处提交；名称没变时直接结束；失败时留在输入框里显示原因
    async function submitRename() {
      if (!editing.value || props.editor.pending.value) {
        return;
      }
      if (props.editor.name.value.trim() === node.value?.name) {
        cancelRename();
        return;
      }
      if (await props.editor.submit()) {
        editing.value = false;
        ElMessage.success('目录已保存');
      }
    }

    function renderName() {
      const current = node.value;
      if (!current) {
        return null;
      }
      if (editing.value) {
        return (
          <div class={styles.nameEdit}>
            <ElInput
              ref={input}
              modelValue={props.editor.name.value}
              onUpdate:modelValue={props.editor.setName}
              aria-label="目录名称"
              maxlength={DIRECTORY_NAME_MAX_LENGTH}
              disabled={props.editor.pending.value}
              onKeydown={(event: Event | KeyboardEvent) => {
                if (!(event instanceof KeyboardEvent)) {
                  return;
                }
                if (event.key === 'Enter' && !event.isComposing) {
                  event.preventDefault();
                  void submitRename();
                } else if (event.key === 'Escape') {
                  // 只退出改名，不关设置
                  event.stopPropagation();
                  cancelRename();
                }
              }}
              onBlur={() => void submitRename()}
            />
            {props.editor.error.value && <div class={styles.error}>{props.editor.error.value}</div>}
          </div>
        );
      }
      return (
        <div class={styles.name}>
          <span class={styles.nameText} title={current.name}>
            {current.name}
          </span>
          <TreeAction
            icon="tree-node-edit"
            label="编辑名称"
            ariaLabel={`编辑${current.name}的名称`}
            disabled={props.disabled}
            onClick={() => void startRename()}
          />
        </div>
      );
    }

    function renderAction(kind: DirectorySettingsAction, icon: IconName, label: string) {
      const reason = blocked.value[kind];
      return (
        <ElTooltip key={kind} {...MAP_TOOLTIP_PROPS} content={reason ?? ''} disabled={!reason} placement="top">
          {/* 置灰的按钮不发鼠标事件，包一层才能看到原因 */}
          <span class={styles.actionWrap}>
            <ElButton
              type={BUTTON_TYPES[kind]}
              size={narrow.value ? 'small' : 'default'}
              plain={kind === 'remove'}
              disabled={props.disabled || reason !== null}
              onClick={() => emit('action', kind)}
            >
              {{
                icon: () => <SvgIcon name={icon} size={16} />,
                default: () => label
              }}
            </ElButton>
          </span>
        </ElTooltip>
      );
    }

    function renderBody() {
      const location = props.location;
      if (!location) {
        return null;
      }
      return (
        <div class={styles.body}>
          <div class={styles.card}>
            <div class={styles.main}>
              {renderName()}
              <div class={styles.path}>{ancestorPath(location) || '顶层目录'}</div>
            </div>
            <div class={styles.actions}>
              {renderAction('transfer', 'tree-node-transfer', '调入资源')}
              {renderAction('add', 'tree-node-add', '新增下级')}
              {renderAction('remove', 'trash', '删除')}
            </div>
          </div>
          {resource.value && <DirectoryResourceList owner={props.resources} disabled={props.disabled} />}
        </div>
      );
    }

    return () => (
      <ElDialog
        class={[styles.dialog, 'dialog-panel-header']}
        modelValue={props.modelValue}
        title="目录设置"
        top="10vh"
        appendToBody
        closeOnClickModal={false}
        // 改名保存中不能关：关的时候放弃不了进行中的写入
        closeOnPressEscape={!props.editor.pending.value}
        showClose={!props.editor.pending.value}
        onUpdate:modelValue={(open: boolean) => emit('update:modelValue', open)}
        onClosed={() => emit('closed')}
      >
        {{
          header: () => <MxTitle level="panel">目录设置</MxTitle>,
          default: renderBody
        }}
      </ElDialog>
    );
  }
});
