import { computed, onScopeDispose, reactive, readonly, ref, shallowRef, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { ApiError } from '@/shared/http/errors';
import type { ResourceFieldConfig, ResourceRecord } from '../api';
import {
  useBindFieldDictionaryMutation,
  useFieldNameMutation,
  useFieldStatusMutation,
  useResourceConfigQuery
} from '../queries';
import type { QueryControl } from '../query-config';
import { useResourceImport } from './useResourceImport';

/** 正在配置的资源：从列表打开时的行，标题在字段加载前就能显示 */
export interface ConfigTarget {
  id: string;
  name: string;
  year: number | null;
}

/** 表格的一行：控件类型、启停、关联字典均来自后端 /layer/config */
export interface QueryConfigRow {
  attrId: string;
  code: string;
  name: string | null;
  fieldType: string;
  control: QueryControl;
  enabled: boolean;
  dictionaryId: string | null;
  dictionaryName: string | null;
  savingName: boolean;
  savingStatus: boolean;
}

/** 一次改名的结果交给调用方：失败时是提示，成功、没改、作废（换了会话、页面销毁）时是 null */
type NameResolver = (error: string | null) => void;

// 一批要一起提交的名称（按字段代码，null 是清空）和等结果的调用方；previous 是改之前显示的名称，失败时提示用
interface NameBatch {
  names: Readonly<Record<string, string | null>>;
  waiters: readonly { previous: string; resolve: NameResolver }[];
}

// 一个资源的改名队列：sending 在发送中的整表请求里，waiting 等它结束后一起发。保存成功时新名称已经写进
// 缓存（Vue Query 同步交给 query.data），撤掉这批也不闪回旧名称
interface NameQueue {
  token: string | undefined;
  sending: NameBatch | null;
  waiting: NameBatch | null;
}

/**
 * 资源的查询配置：每行即时生效。控件类型由后端只读返回（关联字典后变为 SELECT，取消关联恢复原控件）；
 * 字段启停、关联字典、字段名称和属性规范导入均直连后端，不渲染、不提示。
 * 交互见 docs/modules/dictionary.md 与 docs/modules/resource-management.md
 */
export function useQueryConfig(initialTarget?: ConfigTarget) {
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const nameMutation = useFieldNameMutation();
  const statusMutation = useFieldStatusMutation();
  const bindMutation = useBindFieldDictionaryMutation();
  const target = shallowRef<ConfigTarget | null>(initialTarget ? { ...initialTarget } : null);
  // 正在关联字典的字段 attrId
  const linking = shallowRef<string | null>(null);
  const linkPending = ref(false);
  const linkError = ref('');
  // 按 attrId 记录进行中的启停操作，同 ID 防重复、不同 ID 可并发，用 Symbol 隔离旧会话的晚到结果（避免 reactive Map 包装对象）
  const statusOps = reactive(new Map<string, symbol>());
  // 按资源 ID：离开了还在发送的，结果照样记到原来的资源上
  const nameQueues = shallowRef<ReadonlyMap<string, NameQueue>>(new Map());
  let disposed = false;

  const query = useResourceConfigQuery(() => target.value?.id ?? null);
  // 换资源的当轮查询还是旧资源的结果，按 ID 核对后才显示
  const fields = computed<ResourceFieldConfig[] | undefined>(() =>
    query.data.value?.id === target.value?.id ? query.data.value?.fields : undefined
  );

  const currentQueue = computed(() => (target.value ? nameQueues.value.get(target.value.id) : undefined));
  // 当前资源改了还没保存成功的名称；后改的盖住发送中的
  const pendingNames = computed<Readonly<Record<string, string | null>>>(() => ({
    ...currentQueue.value?.sending?.names,
    ...currentQueue.value?.waiting?.names
  }));
  const savingNames = computed(() => Object.keys(pendingNames.value).length > 0);
  // 字段加载成功后才允许导入；改名保存中或字段加载失败时不能导入
  const importTarget = computed(() =>
    fields.value !== undefined && target.value ? { id: target.value.id, year: target.value.year } : undefined
  );
  const importer = useResourceImport(
    importTarget,
    () => !savingNames.value && !linkPending.value && statusOps.size === 0 && !query.isError.value
  );

  const rows = computed<QueryConfigRow[]>(() => {
    const list = fields.value;
    if (!list) {
      return [];
    }
    const pending = pendingNames.value;
    return list.map(field => {
      const savingName = Object.hasOwn(pending, field.code);
      const name = savingName ? (pending[field.code] ?? null) : field.name;
      return {
        attrId: field.attrId,
        code: field.code,
        name,
        fieldType: field.fieldType,
        control: field.control,
        enabled: field.enabled,
        dictionaryId: field.dictionaryId,
        dictionaryName: field.dictionaryName,
        savingName,
        savingStatus: statusOps.has(field.attrId)
      };
    });
  });

  const linkingRow = computed(() => rows.value.find(row => row.attrId === linking.value));
  /** 所有已关联字典的字段均可解除关联，解除后后端自动恢复原控件类型 */
  const canUnlink = computed(() => linkingRow.value !== undefined && linkingRow.value.dictionaryId !== null);

  onScopeDispose(() => {
    disposed = true;
  });

  // 换会话时上一个会话的资源、弹窗、启停状态和改名队列都不保留
  watch(
    () => session.token,
    () => {
      target.value = null;
      linking.value = null;
      linkPending.value = false;
      linkError.value = '';
      statusOps.clear();
      nameQueues.value.forEach(queue => queue.waiting?.waiters.forEach(waiter => waiter.resolve(null)));
      nameQueues.value = new Map();
    },
    { flush: 'sync' }
  );

  function open(row: ResourceRecord) {
    if (disposed || importer.pending.value) {
      return;
    }
    target.value = { id: row.id, name: row.name, year: row.year };
    linking.value = null;
    linkError.value = '';
  }

  /** 能否离开：导入或关联字典提交中不能；改名和启停照常离开，结果记在原资源上 */
  function allowLeave(): boolean {
    return !disposed && !importer.pending.value && !linkPending.value;
  }

  /** 返回列表；返回 false 表示没有离开（导入或提交中） */
  function close(): boolean {
    if (!allowLeave()) {
      return false;
    }
    target.value = null;
    linking.value = null;
    linkError.value = '';
    return true;
  }

  /** 切换字段启用状态：按 attrId 防重复，不同字段可并发；失败返回错误文案，其余返回 null */
  async function toggleEnabled(attrId: string): Promise<string | null> {
    const layerId = target.value?.id;
    const row = rows.value.find(item => item.attrId === attrId);
    if (!layerId || !row || disposed || importer.pending.value || query.isError.value || statusOps.has(attrId)) {
      return null;
    }
    const token = sessionGuard.capture();
    const operation = Symbol('field-status');
    statusOps.set(attrId, operation);
    try {
      await statusMutation.mutateAsync({ layerId, attrId, enabled: !row.enabled, token });
      return null;
    } catch (cause) {
      if (disposed || !sessionGuard.isCurrent(token)) {
        return null;
      }
      const label = row.name || row.code;
      const reason = cause instanceof ApiError ? cause.message : '请重试';
      return `「${label}」状态修改失败：${reason}`;
    } finally {
      if (statusOps.get(attrId) === operation) {
        statusOps.delete(attrId);
      }
    }
  }

  /** 打开关联字典弹窗 */
  function startLink(attrId: string) {
    if (
      disposed ||
      importer.pending.value ||
      linkPending.value ||
      query.isError.value ||
      !rows.value.some(row => row.attrId === attrId)
    ) {
      return;
    }
    linking.value = attrId;
    linkError.value = '';
  }

  /** 取消关闭关联字典弹窗；提交中不能关闭 */
  function cancelLink() {
    if (!linkPending.value) {
      linking.value = null;
      linkError.value = '';
    }
  }

  /** 提交关联（传字典 ID）或解除关联（传 null）；成功关闭弹窗并返回 true，失败保留弹窗并记录错误 */
  async function finishLink(dictionaryId: string | null): Promise<boolean> {
    const layerId = target.value?.id;
    const attrId = linking.value;
    if (!layerId || !attrId || disposed || linkPending.value || importer.pending.value) {
      return false;
    }
    if (dictionaryId === null && !canUnlink.value) {
      return false;
    }
    const token = sessionGuard.capture();
    linkPending.value = true;
    linkError.value = '';
    try {
      await bindMutation.mutateAsync({ layerId, attrId, dictionaryId, token });
      if (disposed || !sessionGuard.isCurrent(token)) {
        return false;
      }
      linking.value = null;
      return true;
    } catch (cause) {
      if (!disposed && sessionGuard.isCurrent(token)) {
        linkError.value = cause instanceof ApiError ? cause.message : '操作失败，请重试';
      }
      return false;
    } finally {
      if (sessionGuard.isCurrent(token)) {
        linkPending.value = false;
      }
    }
  }

  // 空了的队列直接去掉
  function setQueue(id: string, queue: NameQueue) {
    const next = new Map(nameQueues.value);
    if (queue.sending || queue.waiting) {
      next.set(id, queue);
    } else {
      next.delete(id);
    }
    nameQueues.value = next;
  }

  // 发出这个资源等着的名称：发送中的结束后才发下一批；失败时这批名称不再盖住后端的，界面回到原来的名称
  async function flush(id: string) {
    const queue = nameQueues.value.get(id);
    if (disposed || !queue || queue.sending || !queue.waiting) {
      return;
    }
    const batch = queue.waiting;
    setQueue(id, { ...queue, sending: batch, waiting: null });
    let reason: string | null = null;
    try {
      await nameMutation.mutateAsync({ id, names: batch.names, token: queue.token });
    } catch (cause) {
      reason = cause instanceof ApiError ? cause.message : '请重试';
    }
    const current = nameQueues.value.get(id);
    // 换了会话（队列已清空）或页面销毁：不报告结果，等着的也不再发、按作废结束
    if (current?.sending !== batch || disposed || !sessionGuard.isCurrent(queue.token)) {
      batch.waiters.forEach(waiter => waiter.resolve(null));
      if (current?.sending === batch) {
        current.waiting?.waiters.forEach(waiter => waiter.resolve(null));
        setQueue(id, { ...current, sending: null, waiting: null });
      }
      return;
    }
    setQueue(id, { ...current, sending: null });
    batch.waiters.forEach(({ previous, resolve }) =>
      resolve(reason === null ? null : `「${previous}」的名称保存失败：${reason}`));
    void flush(id);
  }

  /**
   * 改字段名称（去掉首尾空白，空的是清空）；马上显示新名称，后台整表提交。返回失败时的提示，其余是 null。
   * 和现在显示的一样、导入中时不提交
   */
  function renameField(code: string, value: string): Promise<string | null> {
    const id = target.value?.id;
    const row = rows.value.find(item => item.code === code);
    const name = value.trim() || null;
    if (!id || !row || disposed || importer.pending.value || name === row.name) {
      return Promise.resolve(null);
    }
    return new Promise(resolve => {
      const queue = nameQueues.value.get(id) ?? { token: sessionGuard.capture(), sending: null, waiting: null };
      const waiting: NameBatch = {
        names: { ...queue.waiting?.names, [code]: name },
        waiters: [...(queue.waiting?.waiters ?? []), { previous: row.name || code, resolve }]
      };
      setQueue(id, { ...queue, waiting });
      void flush(id);
    });
  }

  return {
    target: readonly(target),
    query,
    fields,
    rows,
    importer,
    savingNames,
    linking: readonly(linking),
    linkingRow,
    linkPending: readonly(linkPending),
    linkError: readonly(linkError),
    canUnlink,
    open,
    close,
    allowLeave,
    toggleEnabled,
    startLink,
    cancelLink,
    finishLink,
    renameField
  };
}
