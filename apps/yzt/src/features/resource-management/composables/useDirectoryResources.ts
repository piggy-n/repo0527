import { computed, type MaybeRefOrGetter, onScopeDispose, readonly, ref, shallowRef, toValue, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { ApiError } from '@/shared/http/errors';
import type { DirectoryResource } from '../api';
import { useDirectoryResourcesQuery, useResourceRenameMutation, useResourceSortMutation } from '../queries';
import { arrange, moveAt, moveTarget, type ResourceMoveAction } from '../resource-order';

/** 排完以后停这么久再提交：连着点几下上移只提交一次 */
export const RESOURCE_SORT_DELAY = 400;

/** 资源名称的最大长度 */
export const RESOURCE_NAME_MAX_LENGTH = 50;

// 改了还没确认保存的顺序（等提交、提交中），记下是哪个节点、哪个会话改的
interface LocalOrder {
  id: string;
  codes: string[];
  token: string | undefined;
}

// 正在保存的名称先显示出来；缓存里的对象不能原地改
function withName(item: DirectoryResource, name: string | undefined): DirectoryResource {
  return name === undefined ? item : { ...item, name };
}

const reason = (cause: unknown) => (cause instanceof ApiError ? cause.message : '请重试');

/**
 * 目录设置里的资源：排序和改名都即时生效，不渲染、不提示（失败交给 onError）。
 * 排序先在列表里换位置，停一会儿后整份提交；提交中又改了，等这次结束再提交最新的；失败回到后端的顺序。
 * 改名马上显示，失败时恢复。见 docs/modules/resource-management.md 的"目录设置"
 */
export function useDirectoryResources(id: MaybeRefOrGetter<string | null>, onError: (message: string) => void) {
  const query = useDirectoryResourcesQuery(id);
  const sortMutation = useResourceSortMutation();
  const renameMutation = useResourceRenameMutation();
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const local = shallowRef<LocalOrder | null>(null);
  // 正在保存的名称，按资源编码
  const names = shallowRef<ReadonlyMap<string, string>>(new Map());
  const sorting = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending = false;
  let resend = false;

  /** 现在显示的资源；换节点的当轮查询还是上一个节点的结果，按节点核对后才给 */
  const items = computed<DirectoryResource[] | undefined>(() => {
    const data = query.data.value;
    const current = toValue(id);
    if (!data || data.id !== current) {
      return undefined;
    }
    const ordered = local.value?.id === current ? arrange(data.resources, local.value.codes) : data.resources;
    const pending = names.value;
    return ordered.map(item => withName(item, pending.get(item.code)));
  });

  const renaming = computed(() => new Set(names.value.keys()));

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    resend = false;
    local.value = null;
    names.value = new Map();
    sorting.value = false;
  }

  // 换会话：丢掉没提交的顺序和正在保存的名称，旧会话的结果不再写进来
  watch(() => session.token, reset, { flush: 'sync' });

  // 换了节点：上一个节点等着的顺序马上提交
  watch(
    () => toValue(id),
    () => {
      if (timer !== undefined) {
        void send();
      }
    }
  );

  // 写操作不随卸载取消：等着的顺序马上提交
  onScopeDispose(() => {
    if (timer !== undefined) {
      void send();
    }
  });

  async function send() {
    clearTimeout(timer);
    timer = undefined;
    if (sending) {
      resend = true;
      return;
    }
    const batch = local.value;
    if (!batch) {
      sorting.value = false;
      return;
    }
    sending = true;
    let failed = false;
    try {
      await sortMutation.mutateAsync({ menuId: batch.id, codes: batch.codes, token: batch.token });
      // 提交期间没再改：缓存里已经是这份顺序
      if (local.value === batch) {
        local.value = null;
      }
    } catch (cause) {
      failed = true;
      if (sessionGuard.isCurrent(batch.token)) {
        // 回到后端的顺序，等着的也不再提交
        if (local.value?.id === batch.id) {
          local.value = null;
        }
        resend = false;
        onError(`排序保存失败：${reason(cause)}`);
      }
    } finally {
      sending = false;
    }
    if (!sessionGuard.isCurrent(batch.token)) {
      return;
    }
    if (resend && !failed) {
      resend = false;
      await send();
      return;
    }
    sorting.value = timer !== undefined;
  }

  function reorder(codes: string[]) {
    const current = toValue(id);
    if (current === null) {
      return;
    }
    local.value = { id: current, codes, token: sessionGuard.capture() };
    sorting.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => void send(), RESOURCE_SORT_DELAY);
  }

  const codes = () => items.value?.map(item => item.code) ?? [];

  /** 能不能这样移动（到头了、不在列表里时不能） */
  function canMove(code: string | null, action: ResourceMoveAction): boolean {
    return code !== null && moveTarget(codes(), code, action) !== null;
  }

  /** 上移、下移、置顶、置底 */
  function move(code: string, action: ResourceMoveAction) {
    const list = codes();
    const to = moveTarget(list, code, action);
    if (to !== null) {
      reorder(moveAt(list, list.indexOf(code), to));
    }
  }

  /** 拖动放下：从 from 移到 to */
  function drop(from: number, to: number) {
    const list = codes();
    if (from !== to && from >= 0 && from < list.length && to >= 0 && to < list.length) {
      reorder(moveAt(list, from, to));
    }
  }

  /** 改名：去掉首尾空白，空的、没变的、正在保存的不提交 */
  async function rename(code: string, value: string) {
    const current = toValue(id);
    const item = items.value?.find(entry => entry.code === code);
    const name = value.trim();
    if (current === null || !item || !name || name === item.name || names.value.has(code)) {
      return;
    }
    const token = sessionGuard.capture();
    names.value = new Map(names.value).set(code, name);
    try {
      await renameMutation.mutateAsync({ menuId: current, code, name, token });
    } catch (cause) {
      if (sessionGuard.isCurrent(token)) {
        onError(`「${item.name}」的名称保存失败：${reason(cause)}`);
      }
    } finally {
      // 成功时缓存里已经是新名称；失败时显示回原来的
      if (sessionGuard.isCurrent(token)) {
        const next = new Map(names.value);
        next.delete(code);
        names.value = next;
      }
    }
  }

  return {
    query,
    items,
    renaming,
    sorting: readonly(sorting),
    canMove,
    move,
    drop,
    rename
  };
}
