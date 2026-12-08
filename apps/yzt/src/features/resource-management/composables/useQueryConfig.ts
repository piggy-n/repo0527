import { computed, onScopeDispose, reactive, readonly, ref, shallowRef, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { ApiError } from '@/shared/http/errors';
import type { ResourceFieldConfig, ResourceRecord } from '../api';
import {
  useBindFieldDictionaryMutation,
  useFieldImportantMutation,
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

/** 表格的一行：控件类型、启停、重要字段、关联字典均来自后端 /layer/config */
export interface QueryConfigRow {
  attrId: string;
  code: string;
  name: string | null;
  fieldType: string;
  control: QueryControl;
  enabled: boolean;
  important: boolean;
  dictionaryId: string | null;
  dictionaryName: string | null;
  savingName: boolean;
  savingStatus: boolean;
  savingImportant: boolean;
}

// 进行中的单字段改名操作：保存中马上显示新名称，用 Symbol 隔离旧会话的晚到结果
interface PendingName {
  layerId: string;
  name: string | null;
  operation: symbol;
}

/**
 * 资源的查询配置：每行即时生效。控件类型由后端只读返回（关联字典后变为 SELECT，取消关联恢复原控件）；
 * 字段启停、重要字段、关联字典、字段名称和属性规范导入均直连后端，不渲染、不提示。
 * 交互见 docs/modules/dictionary.md 与 docs/modules/resource-management.md
 */
export function useQueryConfig() {
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const nameMutation = useFieldNameMutation();
  const statusMutation = useFieldStatusMutation();
  const importantMutation = useFieldImportantMutation();
  const bindMutation = useBindFieldDictionaryMutation();
  const target = shallowRef<ConfigTarget | null>(null);
  // 正在关联字典的字段 attrId
  const linking = shallowRef<string | null>(null);
  const linkPending = ref(false);
  const linkError = ref('');
  // 按 attrId 记录进行中的启停操作，同 ID 防重复、不同 ID 可并发，用 Symbol 隔离旧会话的晚到结果（避免 reactive Map 包装对象）
  const statusOps = reactive(new Map<string, symbol>());
  // 重要字段的开关同上，和启停分开记，同一行两个开关互不挡
  const importantOps = reactive(new Map<string, symbol>());
  // 按 attrId 记录进行中的改名操作（离开了还在发送的，结果照样记到原来的资源上）
  const nameOps = shallowRef<ReadonlyMap<string, PendingName>>(new Map());
  let disposed = false;

  const query = useResourceConfigQuery(() => target.value?.id ?? null);
  // 换资源的当轮查询还是旧资源的结果，按 ID 核对后才显示
  const fields = computed<ResourceFieldConfig[] | undefined>(() =>
    query.data.value?.id === target.value?.id ? query.data.value?.fields : undefined
  );

  const savingNames = computed(() => {
    const id = target.value?.id;
    if (!id) {
      return false;
    }
    for (const entry of nameOps.value.values()) {
      if (entry.layerId === id) {
        return true;
      }
    }
    return false;
  });
  // 字段加载成功后才允许导入；改名保存中或字段加载失败时不能导入
  const importTarget = computed(() =>
    fields.value !== undefined && target.value ? { id: target.value.id, year: target.value.year } : undefined
  );
  const importAvailable = computed(
    () =>
      !savingNames.value &&
      !linkPending.value &&
      statusOps.size === 0 &&
      importantOps.size === 0 &&
      !query.isError.value
  );
  const importer = useResourceImport(importTarget, importAvailable);
  /** 导入按钮能不能点：同导入自己的判断，再加上没在导入 */
  const canImport = computed(() => importAvailable.value && !importer.pending.value);

  const rows = computed<QueryConfigRow[]>(() => {
    const list = fields.value;
    if (!list) {
      return [];
    }
    const ops = nameOps.value;
    return list.map(field => {
      const pendingName = ops.get(field.attrId);
      const savingName = pendingName !== undefined;
      const name = savingName ? pendingName.name : field.name;
      return {
        attrId: field.attrId,
        code: field.code,
        name,
        fieldType: field.fieldType,
        control: field.control,
        enabled: field.enabled,
        important: field.important,
        dictionaryId: field.dictionaryId,
        dictionaryName: field.dictionaryName,
        savingName,
        savingStatus: statusOps.has(field.attrId),
        savingImportant: importantOps.has(field.attrId)
      };
    });
  });

  const linkingRow = computed(() => rows.value.find(row => row.attrId === linking.value));
  /** 所有已关联字典的字段均可解除关联，解除后后端自动恢复原控件类型 */
  const canUnlink = computed(() => linkingRow.value !== undefined && linkingRow.value.dictionaryId !== null);

  onScopeDispose(() => {
    disposed = true;
  });

  // 换会话时上一个会话的资源、弹窗、启停状态和进行中的改名都不保留
  watch(
    () => session.token,
    () => {
      target.value = null;
      linking.value = null;
      linkPending.value = false;
      linkError.value = '';
      statusOps.clear();
      importantOps.clear();
      nameOps.value = new Map();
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

  /** 切换重要字段：同启停，按 attrId 防重复，不同字段可并发；失败返回错误文案，其余返回 null */
  async function toggleImportant(attrId: string): Promise<string | null> {
    const layerId = target.value?.id;
    const row = rows.value.find(item => item.attrId === attrId);
    if (!layerId || !row || disposed || importer.pending.value || query.isError.value || importantOps.has(attrId)) {
      return null;
    }
    const token = sessionGuard.capture();
    const operation = Symbol('field-important');
    importantOps.set(attrId, operation);
    try {
      await importantMutation.mutateAsync({ layerId, attrId, important: !row.important, token });
      return null;
    } catch (cause) {
      if (disposed || !sessionGuard.isCurrent(token)) {
        return null;
      }
      const label = row.name || row.code;
      const reason = cause instanceof ApiError ? cause.message : '请重试';
      return `「${label}」重要字段修改失败：${reason}`;
    } finally {
      if (importantOps.get(attrId) === operation) {
        importantOps.delete(attrId);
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

  function setNameOp(attrId: string, entry: PendingName | null) {
    const next = new Map(nameOps.value);
    if (entry) {
      next.set(attrId, entry);
    } else {
      next.delete(attrId);
    }
    nameOps.value = next;
  }

  /**
   * 改字段名称（去掉首尾空白，空的是清空）：按 attrId 防重复、不同字段可并发；马上显示新名称，
   * 后台调用单字段接口提交。失败返回提示并恢复原名称，其余返回 null
   */
  async function renameField(attrId: string, value: string): Promise<string | null> {
    const layerId = target.value?.id;
    const row = rows.value.find(item => item.attrId === attrId);
    const name = value.trim() || null;
    if (
      !layerId ||
      !row ||
      disposed ||
      importer.pending.value ||
      query.isError.value ||
      nameOps.value.has(attrId) ||
      name === row.name
    ) {
      return null;
    }
    const previous = row.name || row.code;
    const token = sessionGuard.capture();
    const operation = Symbol('field-name');
    setNameOp(attrId, { layerId, name, operation });
    try {
      await nameMutation.mutateAsync({ layerId, attrId, name, token });
      return null;
    } catch (cause) {
      if (disposed || !sessionGuard.isCurrent(token)) {
        return null;
      }
      const reason = cause instanceof ApiError ? cause.message : '请重试';
      return `「${previous}」的名称保存失败：${reason}`;
    } finally {
      if (nameOps.value.get(attrId)?.operation === operation) {
        setNameOp(attrId, null);
      }
    }
  }

  return {
    target: readonly(target),
    query,
    fields,
    rows,
    importer,
    canImport,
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
    toggleImportant,
    startLink,
    cancelLink,
    finishLink,
    renameField
  };
}
