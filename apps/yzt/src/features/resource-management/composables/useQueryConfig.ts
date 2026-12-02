import { computed, onScopeDispose, readonly, shallowRef, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { type Dictionary, useDictionaryStore } from '@/shared/dictionary/store';
import { ApiError } from '@/shared/http/errors';
import type { ResourceRecord } from '../api';
import { useFieldNameMutation, useResourceDetailQuery } from '../queries';
import { defaultFieldConfig, needsDictionary, type QueryControl, type QueryFieldConfig } from '../query-config';
import { useQueryConfigStore } from '../store';
import { useResourceImport } from './useResourceImport';

/** 正在配置的资源：从列表打开时的行，标题在字段加载前就能显示 */
interface ConfigTarget {
  id: string;
  name: string;
  year: number | null;
}

/** 字段的结构来自资源详情的属性，查询配置只认字段代码 */
interface ConfigField {
  code: string;
  name: string | null;
  fieldType: string;
}

/** 表格的一行：关联的字典已被删除时 dictionary 为 undefined，按未关联显示；saving 是名称改了、还没保存成功 */
export interface QueryConfigRow extends ConfigField {
  config: QueryFieldConfig;
  dictionary: Dictionary | undefined;
  saving: boolean;
}

/** 正在关联字典的字段；control 是改成下拉时等着字典的控件类型，选定字典才和字典一起生效 */
interface LinkTarget {
  code: string;
  control: QueryControl | null;
}

/** 一次改名的结果交给调用方：失败时是提示，成功、没改、作废（换了会话、页面销毁）时是 null */
type NameResolver = (error: string | null) => void;

// 一批要一起提交的名称（按字段代码，null 是清空）和等结果的调用方；previous 是改之前显示的名称，失败时提示用
interface NameBatch {
  names: Readonly<Record<string, string | null>>;
  waiters: readonly { previous: string; resolve: NameResolver }[];
}

// 一个资源的改名队列：sending 在发送中的整表请求里，waiting 等它结束后一起发。保存成功时新名称已经写进
// 详情的缓存（Vue Query 同步交给 query.data），撤掉这批也不闪回旧名称
interface NameQueue {
  token: string | undefined;
  sending: NameBatch | null;
  waiting: NameBatch | null;
}

/**
 * 资源的查询配置：没有全局的编辑和保存，每行即时生效（用户 2026-12-02）。控件类型、启用、关联字典写进内存 store
 * （后端还没有接口）；字段名称写后端（整表接口），同一资源排队发送。属性规范的导入也在这里；不渲染、不提示。
 * 交互见 docs/modules/resource-management.md 的"查询配置改成行内即时操作"
 */
export function useQueryConfig() {
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const store = useQueryConfigStore();
  const dictionaries = useDictionaryStore();
  const nameMutation = useFieldNameMutation();
  const target = shallowRef<ConfigTarget | null>(null);
  const linking = shallowRef<LinkTarget | null>(null);
  // 按资源 ID：离开了还在发送的，结果照样记到原来的资源上
  const nameQueues = shallowRef<ReadonlyMap<string, NameQueue>>(new Map());
  let disposed = false;
  const query = useResourceDetailQuery(() => target.value?.id ?? null);
  // 换资源的当轮查询还是旧资源的结果，按 ID 核对后才显示
  const detail = computed(() => (query.data.value?.id === target.value?.id ? query.data.value?.detail : undefined));

  const currentQueue = computed(() => (target.value ? nameQueues.value.get(target.value.id) : undefined));
  // 当前资源改了还没保存成功的名称；后改的盖住发送中的
  const pendingNames = computed<Readonly<Record<string, string | null>>>(() => ({
    ...currentQueue.value?.sending?.names,
    ...currentQueue.value?.waiting?.names
  }));
  const savingNames = computed(() => Object.keys(pendingNames.value).length > 0);
  // 改名保存中、字段加载失败时不能导入：导入会整表换掉字段
  const importer = useResourceImport(detail, () => !savingNames.value && !query.isError.value);

  // 已关联、字典仍在
  function linkedDictionary(config: QueryFieldConfig): Dictionary | undefined {
    return config.dictionaryId ? dictionaries.findDictionary(config.dictionaryId)?.dictionary : undefined;
  }

  const fields = computed<ConfigField[]>(() =>
    (detail.value?.attributes ?? []).map(({ code, name, fieldType }) => ({ code, name, fieldType }))
  );

  // 保存过的配置；没保存过的字段按字段类型给默认值
  function savedConfigs(id: string): Record<string, QueryFieldConfig> {
    const saved = store.fields(id);
    return Object.fromEntries(
      fields.value.map(field => [field.code, saved?.[field.code] ?? defaultFieldConfig(field.fieldType)])
    );
  }

  const rows = computed<QueryConfigRow[]>(() => {
    const id = target.value?.id;
    if (!id) {
      return [];
    }
    const configs = savedConfigs(id);
    const pending = pendingNames.value;
    return fields.value.flatMap(field => {
      const config = configs[field.code];
      const saving = Object.hasOwn(pending, field.code);
      const name = saving ? (pending[field.code] ?? null) : field.name;
      return config ? [{ ...field, name, config, dictionary: linkedDictionary(config), saving }] : [];
    });
  });

  const linkingRow = computed(() => rows.value.find(row => row.code === linking.value?.code));
  /** 关联弹窗里能不能解除关联：下拉控件必须有字典，要先改控件类型；改成下拉时弹出的也不能 */
  const canUnlink = computed(() => {
    const row = linkingRow.value;
    return linking.value?.control === null && row?.dictionary !== undefined && !needsDictionary(row.config.control);
  });

  onScopeDispose(() => {
    disposed = true;
  });
  // 换会话时上一个会话的资源和改名队列都不保留：等着的不再发、按作废结束，发送中的回来后不报告结果
  watch(
    () => session.token,
    () => {
      target.value = null;
      linking.value = null;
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
  }

  /** 能否离开：导入中不能；改名还在发送的照样离开，结果记在原来的资源上 */
  function allowLeave(): boolean {
    return !disposed && !importer.pending.value;
  }

  /** 返回列表；返回 false 表示没有离开（导入中） */
  function close(): boolean {
    if (!allowLeave()) {
      return false;
    }
    target.value = null;
    linking.value = null;
    return true;
  }

  // 改一个字段的配置，整个资源的配置一起写进 store
  function update(code: string, change: Partial<QueryFieldConfig>) {
    const id = target.value?.id;
    if (!id || disposed || importer.pending.value) {
      return;
    }
    const configs = savedConfigs(id);
    const config = configs[code];
    if (config) {
      store.save(id, { ...configs, [code]: { ...config, ...change } });
    }
  }

  /** 改控件类型；改成下拉而还没关联字典时先打开关联弹窗，选定字典才生效，取消则不变 */
  function setControl(code: string, control: QueryControl) {
    const row = rows.value.find(item => item.code === code);
    if (!row || disposed || importer.pending.value) {
      return;
    }
    if (needsDictionary(control) && !row.dictionary) {
      linking.value = { code, control };
      return;
    }
    update(code, { control });
  }

  function setEnabled(code: string, enabled: boolean) {
    update(code, { enabled });
  }

  /** 打开关联字典的弹窗 */
  function startLink(code: string) {
    if (!disposed && !importer.pending.value && rows.value.some(row => row.code === code)) {
      linking.value = { code, control: null };
    }
  }

  /** 弹窗的回答：字典 ID 是关联（改成下拉时连同控件类型），null 是解除关联，undefined 是取消 */
  function finishLink(dictionaryId?: string | null) {
    const current = linking.value;
    const unlinkable = canUnlink.value;
    linking.value = null;
    if (!current || dictionaryId === undefined) {
      return;
    }
    if (dictionaryId === null) {
      if (unlinkable) {
        update(current.code, { dictionaryId: null });
      }
      return;
    }
    update(current.code, current.control ? { control: current.control, dictionaryId } : { dictionaryId });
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
    detail,
    rows,
    importer,
    savingNames,
    linking: readonly(linking),
    linkingRow,
    canUnlink,
    open,
    close,
    allowLeave,
    setControl,
    setEnabled,
    startLink,
    finishLink,
    renameField
  };
}
