import { computed, onScopeDispose, readonly, ref, shallowRef, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { ApiError } from '@/shared/http/errors';
import { type DirectoryLocation, isResourceNode } from '../directory-tree';
import { useResourceTransferMutation, useTransferTreeQuery } from '../queries';
import { type PickerNode, pickerCodes, toPickerTree } from '../transfer-tree';

/** 打开弹窗时的目标资源节点；路径从顶层到它自己，显示调到哪里 */
interface TransferTarget {
  id: string;
  path: string;
  token: string | undefined;
}

/**
 * 调入资源：把别的目录下的资源（图层）调到目标资源节点下，不渲染、不提示。
 * 后端只支持调整资源的归属目录，不支持移动目录；见 docs/modules/resource-management.md 的"调入资源"
 */
export function useResourceTransfer() {
  const mutation = useResourceTransferMutation();
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const target = shallowRef<TransferTarget | null>(null);
  const query = useTransferTreeQuery(() => target.value?.id ?? null);
  // 换目标的当轮查询还是上一个目标的结果，按目标核对后才显示
  const tree = computed<PickerNode[] | undefined>(() => {
    const data = query.data.value;
    return data && data.targetId === target.value?.id ? toPickerTree(data.tree) : undefined;
  });
  const checked = shallowRef<ReadonlySet<string>>(new Set());
  // 只算现在树上还有的资源：重新读取后可能少了
  const selected = computed(() => {
    const codes = pickerCodes(tree.value ?? []);
    return [...checked.value].filter(code => codes.has(code));
  });
  const error = ref('');
  const pending = ref(false);
  let disposed = false;
  onScopeDispose(() => {
    disposed = true;
  });

  // 换会话时立即关闭弹窗并复位提交态，防止旧提交晚到误清或关闭新会话的弹窗
  watch(
    () => session.token,
    () => {
      target.value = null;
      checked.value = new Set();
      error.value = '';
      pending.value = false;
    },
    { flush: 'sync' }
  );

  const canSubmit = computed(() => !pending.value && selected.value.length > 0);

  /** 目标只能是没有下级的资源节点（有下级的目录不列资源，调进去就看不见了）；提交中或弹窗已开时忽略 */
  function open(location: DirectoryLocation) {
    if (disposed || pending.value || target.value || !isResourceNode(location.node)) {
      return;
    }
    const path = [...location.ancestors, location.node].map(node => node.name).join(' / ');
    target.value = { id: location.node.id, path, token: sessionGuard.capture() };
    checked.value = new Set();
    error.value = '';
  }

  function close() {
    if (!pending.value) {
      target.value = null;
      checked.value = new Set();
      error.value = '';
    }
  }

  /** 批量勾上或取消多项资源（用于父级目录全选/取消全选）；提交中不改 */
  function setManyChecked(codes: readonly string[], value: boolean) {
    if (pending.value || codes.length === 0) {
      return;
    }
    const next = new Set(checked.value);
    for (const code of codes) {
      if (value) {
        next.add(code);
      } else {
        next.delete(code);
      }
    }
    checked.value = next;
    error.value = '';
  }

  /** 勾上或取消一项资源；提交中不改 */
  function setChecked(code: string, value: boolean) {
    setManyChecked([code], value);
  }

  /** 返回调入的资源数；没有调入（没勾、失败、页面已销毁或换了会话）是 0，成功后关闭 */
  async function submit(): Promise<number> {
    const current = target.value;
    const codes = selected.value;
    if (!current || pending.value || disposed || codes.length === 0) {
      return 0;
    }
    if (!sessionGuard.isCurrent(current.token)) {
      close();
      return 0;
    }
    pending.value = true;
    error.value = '';
    let done = false;
    try {
      await mutation.mutateAsync({ targetId: current.id, codes, token: current.token });
      done = true;
    } catch (cause) {
      if (!disposed && sessionGuard.isCurrent(current.token)) {
        error.value = cause instanceof ApiError ? cause.message : '调入失败，请重试';
      }
    } finally {
      if (sessionGuard.isCurrent(current.token)) {
        pending.value = false;
      }
    }
    if (disposed || !sessionGuard.isCurrent(current.token)) {
      return 0;
    }
    if (!done) {
      return 0;
    }
    close();
    return codes.length;
  }

  return {
    target: readonly(target),
    tree,
    query,
    selected,
    error: readonly(error),
    pending: readonly(pending),
    canSubmit,
    open,
    close,
    setChecked,
    setManyChecked,
    submit
  };
}
