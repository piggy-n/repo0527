import { LatestController } from '@mx/utils';
import { computed, type MaybeRefOrGetter, onScopeDispose, readonly, ref, shallowRef, toValue, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { ApiError } from '@/shared/http/errors';
import { fetchResourceCount, type ResourceDirectory, type ResourceDirectoryChange } from '../api';
import { ancestorPath, findDirectory, isResourceNode, nextSort, siblingDirectories } from '../directory-tree';
import { useResourceCountCache, useResourceDirectoryMutation } from '../queries';

/** 目录名称的最大长度，和旧页面的输入框一致 */
export const DIRECTORY_NAME_MAX_LENGTH = 20;

export type DirectoryEditKind = 'add' | 'rename' | 'remove';

/**
 * 打开弹窗时记下的节点快照：确认期间目录刷新了，也不能悄悄换成另一个节点。
 * 新增的 id 是上级（null 是顶层），改名、删除的 id 是节点自己；name 是这个节点打开时的名称，顶层是空字符串
 */
type DirectoryTarget =
  | { kind: 'add'; id: string | null; name: string; token: string | undefined }
  | { kind: 'rename' | 'remove'; id: string; name: string; token: string | undefined };

/** 资源条数的检查：给资源节点新增下级、删除资源节点前，要确认它下面没有资源 */
type ResourceCheck =
  | { state: 'none' }
  | { state: 'checking' }
  | { state: 'clear' }
  | { state: 'blocked'; message: string };

function toChange(target: DirectoryTarget, name: string, tree: ResourceDirectory[]): ResourceDirectoryChange {
  if (target.kind === 'add') {
    return { kind: 'add', parentId: target.id, name, sort: nextSort(siblingDirectories(tree, target.id)) };
  }
  if (target.kind === 'rename') {
    return { kind: 'rename', id: target.id, name };
  }
  return { kind: 'remove', id: target.id };
}

/**
 * 目录维护：任意节点新增下级、改名、删除，一个页面同时只有一次写入，不渲染、不提示；
 * 哪些节点不能删、不能加下级见 docs/modules/resource-management.md 的"多级目录"
 */
export function useDirectoryEditor(tree: MaybeRefOrGetter<ResourceDirectory[]>) {
  const mutation = useResourceDirectoryMutation();
  const rememberCount = useResourceCountCache();
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const target = shallowRef<DirectoryTarget | null>(null);
  const name = ref('');
  const error = ref('');
  const check = shallowRef<ResourceCheck>({ state: 'none' });
  const pending = ref(false);
  // 资源条数的检查是可替换操作：换了目标或关闭后，晚到的结果不算
  const checks = new LatestController();
  let disposed = false;
  // 销毁时连同进行中的维护一起作废：等着资源条数的删除流程回来后看到没有目标，不再弹确认框
  onScopeDispose(() => {
    disposed = true;
    checks[Symbol.dispose]();
    target.value = null;
    check.value = { state: 'none' };
  });

  // 换会话时立即清空旧弹窗和提交态，避免旧提交晚到误清或把旧草稿留给新会话
  watch(
    () => session.token,
    () => {
      checks.abort();
      target.value = null;
      name.value = '';
      error.value = '';
      check.value = { state: 'none' };
      pending.value = false;
    },
    { flush: 'sync' }
  );

  // 新增时的上级路径（含上级自己）；顶层是"顶层"
  const parentPath = computed(() => {
    const current = target.value;
    if (current?.kind !== 'add') {
      return '';
    }
    if (current.id === null) {
      return '顶层';
    }
    const location = findDirectory(toValue(tree), current.id);
    return [ancestorPath(location), location?.node.name].filter(Boolean).join(' / ');
  });

  /** 能不能点保存：没在检查、没被拦下；改名时名称非空且变了（新增时点了再提示名称的问题） */
  const canSubmit = computed(() => {
    const current = target.value;
    if (!current || pending.value || check.value.state === 'checking' || check.value.state === 'blocked') {
      return false;
    }
    const trimmed = name.value.trim();
    return current.kind !== 'rename' || (trimmed !== '' && trimmed !== current.name);
  });

  // 资源节点下有资源时拦下；查询失败时也拦下：新增时关闭弹窗重新打开再试，删除时再点一次删除
  async function checkResources(node: ResourceDirectory, kind: DirectoryEditKind) {
    if (!isResourceNode(node)) {
      check.value = { state: 'none' };
      return;
    }
    const signal = checks.next();
    check.value = { state: 'checking' };
    try {
      const count = await fetchResourceCount(node.id, signal);
      // 行尾按它重新决定显示哪些操作（之前条数读失败或已经过时，按钮才会出现在这里）
      rememberCount(node.id, count);
      if (signal.aborted) {
        return;
      }
      const message = `「${node.name}」有 ${count} 条资源${kind === 'remove' ? '，不能删除' : ''}`;
      check.value = count > 0 ? { state: 'blocked', message } : { state: 'clear' };
    } catch {
      if (!signal.aborted) {
        const retry = kind === 'remove' ? '请重试' : '请关闭后重试';
        check.value = { state: 'blocked', message: `资源条数查询失败，${retry}` };
      }
    }
  }

  /**
   * 开始一次维护，返回是否开始了：写入进行中、已有进行中的维护或节点不对时忽略。新增的 id 是上级（null 是顶层）。
   * 资源条数检查结束后才完成；删除要等它，再看检查的结果
   */
  async function open(kind: DirectoryEditKind, id: string | null): Promise<boolean> {
    if (disposed || pending.value || target.value) {
      return false;
    }
    const token = sessionGuard.capture();
    const location = id === null ? undefined : findDirectory(toValue(tree), id);
    if (kind === 'add' && (id === null || location)) {
      target.value = { kind, id, name: location?.node.name ?? '', token };
    } else if (kind !== 'add' && location && (kind === 'rename' || isResourceNode(location.node))) {
      // 有下级的目录节点不能删
      target.value = { kind, id: location.node.id, name: location.node.name, token };
    } else {
      return false;
    }
    name.value = kind === 'rename' ? (location?.node.name ?? '') : '';
    error.value = '';
    check.value = { state: 'none' };
    // 顶层节点（根节点）总能新增下级（用户 2026-12-06），不查资源条数
    const rootAdd = kind === 'add' && location?.ancestors.length === 0;
    if (location && kind !== 'rename' && !rootAdd) {
      await checkResources(location.node, kind);
    }
    return true;
  }

  function close() {
    if (!pending.value) {
      checks.abort();
      target.value = null;
      error.value = '';
      check.value = { state: 'none' };
    }
  }

  function setName(value: string) {
    if (!pending.value) {
      name.value = value;
      error.value = '';
    }
  }

  // 名称不合法时返回提示；删除不需要名称。仅在同一父级下判重（允许跨级、父子重名），改名时跳过自身
  function validateName(current: DirectoryTarget, trimmed: string): string {
    if (current.kind === 'remove') {
      return '';
    }
    if (!trimmed) {
      return '请输入目录名称';
    }
    if (trimmed.length > DIRECTORY_NAME_MAX_LENGTH) {
      return `目录名称不能超过 ${DIRECTORY_NAME_MAX_LENGTH} 个字符`;
    }
    const nodes = toValue(tree);
    if (current.kind === 'add') {
      return siblingDirectories(nodes, current.id).some(node => node.name === trimmed) ? '名称已存在' : '';
    }
    const parentId = findDirectory(nodes, current.id)?.ancestors.at(-1)?.id ?? null;
    const duplicate = siblingDirectories(nodes, parentId).some(node => node.id !== current.id && node.name === trimmed);
    return duplicate ? '名称已存在' : '';
  }

  // 打开弹窗之后目录刷新过：节点（新增时是上级）被删、改了名，或删除的节点有了下级，不按旧快照写入
  function isStale(current: DirectoryTarget): boolean {
    if (current.id === null) {
      return false;
    }
    const node = findDirectory(toValue(tree), current.id)?.node;
    return node?.name !== current.name || (current.kind === 'remove' && !isResourceNode(node));
  }

  /** 返回是否完成写入；页面销毁或换了会话后不再返回成功，也不显示旧会话的错误 */
  async function submit(): Promise<boolean> {
    const current = target.value;
    if (!current || pending.value || disposed) {
      return false;
    }
    if (!sessionGuard.isCurrent(current.token)) {
      close();
      return false;
    }
    if (isStale(current)) {
      error.value = current.kind === 'remove' ? '目录已变化，请重新操作' : '目录已变化，请关闭后重新操作';
      return false;
    }
    if (check.value.state === 'checking' || check.value.state === 'blocked') {
      return false;
    }
    const trimmed = name.value.trim();
    error.value = validateName(current, trimmed);
    if (error.value) {
      return false;
    }
    // 名称没变的改名不用写入
    if (current.kind === 'rename' && trimmed === current.name) {
      close();
      return false;
    }

    pending.value = true;
    try {
      await mutation.mutateAsync({
        change: toChange(current, trimmed, toValue(tree)),
        token: current.token
      });
      if (disposed || !sessionGuard.isCurrent(current.token)) {
        return false;
      }
      target.value = null;
      check.value = { state: 'none' };
      return true;
    } catch (cause) {
      if (!disposed && sessionGuard.isCurrent(current.token)) {
        error.value = cause instanceof ApiError ? cause.message : '操作失败，请重试';
      }
      return false;
    } finally {
      if (sessionGuard.isCurrent(current.token)) {
        pending.value = false;
      }
    }
  }

  return {
    target: readonly(target),
    name: readonly(name),
    error: readonly(error),
    check: readonly(check),
    pending: readonly(pending),
    parentPath,
    canSubmit,
    open,
    close,
    setName,
    submit
  };
}
