import { LatestController } from '@mx/utils';
import { computed, type MaybeRefOrGetter, onScopeDispose, readonly, ref, shallowRef, toValue } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { ApiError } from '@/shared/http/errors';
import { fetchResourceCount, type ResourceDirectory } from '../api';
import { descendantIds, findDirectory, isResourceNode } from '../directory-tree';
import { useResourceDirectoryMutation } from '../queries';

/** 打开弹窗时的快照：要调整的节点（只含最上层的）和它们的名称 */
interface MoveTarget {
  ids: string[];
  names: string[];
  token: string | undefined;
}

type TargetCheck = { state: 'none' } | { state: 'checking' } | { state: 'blocked'; message: string };

/**
 * 调整所属目录：勾选的节点连同下级移到另一节点下或顶层，不渲染、不提示；
 * 可选目标的规则见 docs/modules/resource-management.md 的"多级目录与调整所属目录"
 */
export function useDirectoryMove(tree: MaybeRefOrGetter<ResourceDirectory[]>) {
  const mutation = useResourceDirectoryMutation();
  const sessionGuard = useSessionGuard();
  const target = shallowRef<MoveTarget | null>(null);
  // 选中的目标：undefined 是还没选，null 是顶层
  const parentId = ref<string | null | undefined>(undefined);
  const check = shallowRef<TargetCheck>({ state: 'none' });
  const error = ref('');
  const pending = ref(false);
  const checks = new LatestController();
  let disposed = false;
  onScopeDispose(() => {
    disposed = true;
    checks[Symbol.dispose]();
  });

  // 要调整的节点和它们的全部下级：不能作为目标
  const excluded = computed(() => {
    const ids = new Set<string>();
    for (const id of target.value?.ids ?? []) {
      const node = findDirectory(toValue(tree), id)?.node;
      if (node) {
        ids.add(id);
        descendantIds(node).forEach(child => ids.add(child));
      }
    }
    return ids;
  });

  // 节点的直接上级，顶层是 null
  const parentOf = (id: string) => findDirectory(toValue(tree), id)?.ancestors.at(-1)?.id ?? null;
  // 要调整的节点的直接上级都相同时，选它什么都不会变
  const commonParent = computed(() => {
    const parents = new Set((target.value?.ids ?? []).map(parentOf));
    return parents.size === 1 ? [...parents][0] : undefined;
  });

  /** 这个节点（null 是顶层）能不能作为目标 */
  function selectable(id: string | null): boolean {
    if (!target.value || id === commonParent.value) {
      return false;
    }
    return id === null || (!excluded.value.has(id) && findDirectory(toValue(tree), id) !== undefined);
  }

  const canSubmit = computed(
    () => !pending.value && parentId.value !== undefined && selectable(parentId.value) && check.value.state === 'none'
  );

  /** ids 是勾选的最上层节点；写入进行中或弹窗已开时忽略 */
  function open(ids: string[]) {
    const nodes = ids.map(id => findDirectory(toValue(tree), id)?.node);
    if (disposed || pending.value || target.value || ids.length === 0 || nodes.some(node => !node)) {
      return;
    }
    target.value = { ids, names: nodes.map(node => node?.name ?? ''), token: sessionGuard.capture() };
    parentId.value = undefined;
    check.value = { state: 'none' };
    error.value = '';
  }

  function close() {
    if (!pending.value) {
      checks.abort();
      target.value = null;
      parentId.value = undefined;
      check.value = { state: 'none' };
      error.value = '';
    }
  }

  /** 选目标；目标是资源节点时查它的资源条数 */
  async function choose(id: string | null) {
    if (pending.value || !selectable(id)) {
      return;
    }
    parentId.value = id;
    error.value = '';
    const node = id === null ? undefined : findDirectory(toValue(tree), id)?.node;
    if (!node || !isResourceNode(node)) {
      checks.abort();
      check.value = { state: 'none' };
      return;
    }
    const signal = checks.next();
    check.value = { state: 'checking' };
    try {
      const count = await fetchResourceCount(node.name, signal);
      if (!signal.aborted) {
        check.value = count > 0 ? { state: 'blocked', message: `「${node.name}」有 ${count} 条资源` } : { state: 'none' };
      }
    } catch {
      if (!signal.aborted) {
        check.value = { state: 'blocked', message: '资源条数查询失败，请重新选择' };
      }
    }
  }

  /** 返回是否完成写入；页面销毁或换了会话后不再返回成功 */
  async function submit(): Promise<boolean> {
    const current = target.value;
    const parent = parentId.value;
    if (!current || pending.value || disposed || parent === undefined) {
      return false;
    }
    if (!sessionGuard.isCurrent(current.token)) {
      close();
      return false;
    }
    // 打开之后目录刷新过：要调整的节点或目标不在了
    if (current.ids.some(id => !findDirectory(toValue(tree), id)) || !selectable(parent)) {
      error.value = '目录已变化，请关闭后重新操作';
      return false;
    }
    if (!canSubmit.value) {
      return false;
    }
    pending.value = true;
    try {
      await mutation.mutateAsync({
        change: { kind: 'move', ids: current.ids, parentId: parent },
        token: current.token
      });
      if (disposed || !sessionGuard.isCurrent(current.token)) {
        return false;
      }
      target.value = null;
      parentId.value = undefined;
      return true;
    } catch (cause) {
      if (!disposed && sessionGuard.isCurrent(current.token)) {
        error.value = cause instanceof ApiError ? cause.message : '操作失败，请重试';
      }
      return false;
    } finally {
      pending.value = false;
    }
  }

  return {
    target: readonly(target),
    parentId: readonly(parentId),
    check: readonly(check),
    error: readonly(error),
    pending: readonly(pending),
    canSubmit,
    selectable,
    open,
    close,
    choose,
    submit
  };
}
