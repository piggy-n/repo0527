import { computed, onScopeDispose, readonly, ref, shallowRef, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { type Dictionary, useDictionaryStore } from '@/shared/dictionary/store';
import type { ResourceRecord } from '../api';
import { useResourceDetailQuery } from '../queries';
import {
  defaultFieldConfig,
  needsDictionary,
  type QueryControl,
  type QueryFieldConfig,
  sameFieldConfig
} from '../query-config';
import { useQueryConfigStore } from '../store';
import { useDiscardConfirm } from './useDiscardConfirm';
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

/** 编辑草稿：开始编辑那一刻的字段和配置，后台刷新详情不覆盖输入 */
interface ConfigDraft {
  fields: ConfigField[];
  base: Readonly<Record<string, QueryFieldConfig>>;
  configs: Readonly<Record<string, QueryFieldConfig>>;
  token: string | undefined;
}

/** 表格的一行：关联的字典已被删除时 dictionary 为 undefined，按未关联显示 */
export interface QueryConfigRow extends ConfigField {
  config: QueryFieldConfig;
  dictionary: Dictionary | undefined;
}

/**
 * 资源的查询配置：字段来自资源详情的查询，配置保存在内存 store（后端还没有接口），草稿、关联字典、属性规范的导入和离开前的确认在这里；
 * 不渲染、不提示。离开（返回列表、切目录、换页面）时有未保存的修改要先确认（useDiscardConfirm），导入中不能离开
 */
export function useQueryConfig() {
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const store = useQueryConfigStore();
  const dictionaries = useDictionaryStore();
  const target = shallowRef<ConfigTarget | null>(null);
  const draft = shallowRef<ConfigDraft | null>(null);
  const error = ref('');
  // 正在关联字典的字段代码，弹窗由页面显示
  const linking = ref<string | null>(null);
  let disposed = false;
  const query = useResourceDetailQuery(() => target.value?.id ?? null);
  // 换资源的当轮查询还是旧资源的结果，按 ID 核对后才显示
  const detail = computed(() => (query.data.value?.id === target.value?.id ? query.data.value?.detail : undefined));
  const editing = computed(() => draft.value !== null);
  const dirty = computed(() => {
    const current = draft.value;
    return current !== null && current.fields.some(({ code }) => !sameConfig(current, code));
  });
  // 编辑中和字段加载失败时不能导入：导入会改字段，和草稿冲突
  const importer = useResourceImport(detail, () => !editing.value && !query.isError.value);
  const { confirming, allowLeave, answerDiscard } = useDiscardConfirm({
    dirty: () => dirty.value,
    busy: () => importer.pending.value
  });

  function sameConfig(current: ConfigDraft, code: string): boolean {
    const next = current.configs[code];
    const base = current.base[code];
    return next !== undefined && base !== undefined && sameFieldConfig(next, base);
  }

  // 已关联、字典仍在
  function linkedDictionary(config: QueryFieldConfig): Dictionary | undefined {
    return config.dictionaryId ? dictionaries.findDictionary(config.dictionaryId)?.dictionary : undefined;
  }

  // 保存过的配置；没保存过的字段按字段类型给默认值
  function savedConfigs(id: string, fields: readonly ConfigField[]): Record<string, QueryFieldConfig> {
    const saved = store.fields(id);
    return Object.fromEntries(
      fields.map(field => [field.code, saved?.[field.code] ?? defaultFieldConfig(field.fieldType)])
    );
  }

  const fields = computed<ConfigField[]>(
    () =>
      draft.value?.fields ??
      (detail.value?.attributes ?? []).map(({ code, name, fieldType }) => ({ code, name, fieldType }))
  );

  const rows = computed<QueryConfigRow[]>(() => {
    const id = target.value?.id;
    if (!id) {
      return [];
    }
    const configs = draft.value?.configs ?? savedConfigs(id, fields.value);
    return fields.value.flatMap(field => {
      const config = configs[field.code];
      return config ? [{ ...field, config, dictionary: linkedDictionary(config) }] : [];
    });
  });

  const linkingRow = computed(() => rows.value.find(row => row.code === linking.value));

  onScopeDispose(() => {
    disposed = true;
  });
  // 换会话时上一个会话的资源和草稿都不保留
  watch(
    () => session.token,
    () => {
      answerDiscard(false);
      draft.value = null;
      target.value = null;
      linking.value = null;
      error.value = '';
    },
    { flush: 'sync' }
  );

  function open(row: ResourceRecord) {
    if (disposed || editing.value || confirming.value || importer.pending.value) {
      return;
    }
    target.value = { id: row.id, name: row.name, year: row.year };
    error.value = '';
  }

  /** 返回列表；返回 false 表示没有离开（用户选择继续编辑，或导入中） */
  async function close(): Promise<boolean> {
    const token = sessionGuard.capture();
    if (!(await allowLeave()) || disposed || !sessionGuard.isCurrent(token)) {
      return false;
    }
    draft.value = null;
    target.value = null;
    linking.value = null;
    error.value = '';
    return true;
  }

  function beginEdit() {
    const id = target.value?.id;
    if (!id || !detail.value || disposed || editing.value || query.isError.value || importer.pending.value) {
      return;
    }
    const base = savedConfigs(id, fields.value);
    draft.value = { fields: fields.value, base, configs: base, token: sessionGuard.capture() };
    error.value = '';
  }

  function update(code: string, change: Partial<QueryFieldConfig>) {
    const current = draft.value;
    const config = current?.configs[code];
    if (!current || !config) {
      return;
    }
    draft.value = { ...current, configs: { ...current.configs, [code]: { ...config, ...change } } };
    error.value = '';
  }

  function setControl(code: string, control: QueryControl) {
    update(code, { control });
  }

  function setEnabled(code: string, enabled: boolean) {
    update(code, { enabled });
  }

  /** 打开关联字典的弹窗；只在编辑时可以 */
  function startLink(code: string) {
    if (editing.value && draft.value?.configs[code]) {
      linking.value = code;
    }
  }

  /** 弹窗的回答：字典 ID 是关联，null 是解除关联，undefined 是取消 */
  function finishLink(dictionaryId?: string | null) {
    const code = linking.value;
    linking.value = null;
    if (code !== null && dictionaryId !== undefined) {
      update(code, { dictionaryId });
    }
  }

  async function cancelEdit() {
    const token = sessionGuard.capture();
    if ((await allowLeave()) && !disposed && sessionGuard.isCurrent(token)) {
      draft.value = null;
      linking.value = null;
      error.value = '';
    }
  }

  /** 返回是否保存成功；下拉控件没有关联字典时不保存，失败时保留草稿 */
  function save(): boolean {
    const current = draft.value;
    const id = target.value?.id;
    if (!current || !id || disposed || confirming.value || !dirty.value || !sessionGuard.isCurrent(current.token)) {
      return false;
    }
    const missing = current.fields.filter(({ code }) => {
      const config = current.configs[code];
      return config !== undefined && needsDictionary(config.control) && !linkedDictionary(config);
    });
    if (missing.length > 0) {
      error.value = `下拉控件要关联字典：${missing.map(field => field.name || field.code).join('、')}`;
      return false;
    }
    // 关联的字典已被删除时按未关联保存
    const configs = Object.fromEntries(
      Object.entries(current.configs).map(([code, config]) => [
        code,
        linkedDictionary(config) ? config : { ...config, dictionaryId: null }
      ])
    );
    store.save(id, configs);
    draft.value = null;
    error.value = '';
    return true;
  }

  return {
    target: readonly(target),
    query,
    detail,
    rows,
    importer,
    editing,
    dirty,
    error: readonly(error),
    confirming,
    linking: readonly(linking),
    linkingRow,
    open,
    close,
    beginEdit,
    setControl,
    setEnabled,
    startLink,
    finishLink,
    cancelEdit,
    save,
    allowLeave,
    answerDiscard
  };
}
