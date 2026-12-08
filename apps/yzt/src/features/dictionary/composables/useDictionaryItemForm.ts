import { computed, type MaybeRefOrGetter, onScopeDispose, reactive, readonly, ref, shallowRef, toValue, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import type { DictionaryItem } from '@/shared/dictionary/api';
import { DICTIONARY_ITEM_MAX_LEVEL, dictionaryItemLevel } from '@/shared/dictionary/item-tree';
import { useAddDictionaryItemMutation, useEditDictionaryItemMutation } from '@/shared/dictionary/queries';
import { itemCodeTaken } from '@/shared/dictionary/tree';
import { ApiError } from '@/shared/http/errors';

/** 字典项弹窗的输入；排序清空时是 null，由表单校验拦下 */
export interface DictionaryItemFormModel {
  name: string;
  code: string;
  sort: number | null;
  remark: string;
}

// 新增时记上级代码 pdm（null 是一级）和上级 ID（用于展开收起的行）；修改时记字典项 ID 与原 pdm
type FormTarget =
  | { kind: 'add'; dictionaryId: string; parentId: string | null; parentCode: string | null }
  | { kind: 'edit'; dictionaryId: string; itemId: string; parentCode: string | null };

// 新增时排序默认排在同级的最后
function nextSort(list: readonly DictionaryItem[], parentCode: string | null): number {
  const siblings = list.filter(item => item.parentCode === parentCode);
  return siblings.reduce((max, item) => Math.max(max, item.sort), 0) + 1;
}

/** 字典项的新增、添加子项与修改：弹窗的目标、输入、提交态与错误在这里，写入调用后端接口；不渲染、不提示 */
export function useDictionaryItemForm(items: MaybeRefOrGetter<readonly DictionaryItem[] | undefined>) {
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const addMutation = useAddDictionaryItemMutation();
  const editMutation = useEditDictionaryItemMutation();
  const target = shallowRef<FormTarget | null>(null);
  const form = reactive<DictionaryItemFormModel>({ name: '', code: '', sort: null, remark: '' });
  const pending = ref(false);
  const error = ref('');
  let disposed = false;

  onScopeDispose(() => {
    disposed = true;
  });

  watch(
    () => session.token,
    () => {
      target.value = null;
      pending.value = false;
      error.value = '';
    },
    { flush: 'sync' }
  );

  /** 修改存在子项的字典项时代码不可清空，避免破坏子项的 pdm 关联 */
  const codeRequired = computed(() => {
    const current = target.value;
    if (current?.kind !== 'edit') {
      return false;
    }
    const list = toValue(items) ?? [];
    const edited = list.find(item => item.id === current.itemId);
    return Boolean(edited?.code && list.some(item => item.id !== edited.id && item.parentCode === edited.code));
  });

  /** 添加子项时上级的路径（含上级自己），如"耕地 / 水浇地"；其余情况是空字符串 */
  const parentPath = computed(() => {
    const current = target.value;
    if (current?.kind !== 'add' || current.parentCode === null) {
      return '';
    }
    const byCode = new Map((toValue(items) ?? []).filter(item => item.code !== '').map(item => [item.code, item]));
    const visited = new Set<string>();
    const names: string[] = [];
    for (
      let item = byCode.get(current.parentCode);
      item && !visited.has(item.id);
      item = item.parentCode ? byCode.get(item.parentCode) : undefined
    ) {
      visited.add(item.id);
      names.unshift(item.name);
    }
    return names.join(' / ');
  });

  /** 新增字典项；未加载到当前字典的项列表时不允许打开；parent 不传是一级，传入上级项时添加子项（无代码或三级末级不可添加） */
  function openAdd(dictionaryId: string, parent: DictionaryItem | null = null) {
    const list = toValue(items);
    if (disposed || pending.value || list === undefined) {
      return;
    }
    if (parent !== null) {
      const level = dictionaryItemLevel(list, parent.id);
      // 后端按 pdm（上级代码 dm）建立父子关系，没有代码或已是三级的项不能添加子项
      if (!parent.code.trim() || level === 0 || level >= DICTIONARY_ITEM_MAX_LEVEL) {
        return;
      }
    }
    const parentCode = parent?.code ?? null;
    target.value = { kind: 'add', dictionaryId, parentId: parent?.id ?? null, parentCode };
    error.value = '';
    Object.assign(form, { name: '', code: '', sort: nextSort(list, parentCode), remark: '' });
  }

  function openEdit(dictionaryId: string, item: DictionaryItem) {
    if (disposed || pending.value) {
      return;
    }
    target.value = { kind: 'edit', dictionaryId, itemId: item.id, parentCode: item.parentCode };
    error.value = '';
    Object.assign(form, { name: item.name, code: item.code, sort: item.sort, remark: item.remark });
  }

  function close() {
    if (!pending.value) {
      target.value = null;
      error.value = '';
    }
  }

  /** 代码在当前字典里是否已被别的字典项使用 */
  function codeTaken(code: string): boolean {
    const current = target.value;
    const exceptId = current?.kind === 'edit' ? current.itemId : undefined;
    return current !== null && itemCodeTaken(toValue(items) ?? [], code, exceptId);
  }

  /** 非空代码是否与当前项的上级代码 pdm 相同（空代码与无上级不判重） */
  function sameAsParentCode(code: string): boolean {
    const current = target.value;
    const trimmed = code.trim();
    return current !== null && current.parentCode !== null && trimmed !== '' && trimmed === current.parentCode;
  }

  /** 成功时关闭弹窗并返回 true；失败保留弹窗并将原因写入 error */
  async function submit(): Promise<boolean> {
    const current = target.value;
    if (disposed || pending.value || !current || form.sort === null) {
      return false;
    }
    const code = form.code.trim() || null;
    if ((codeRequired.value && code === null) || (code !== null && code === current.parentCode)) {
      return false;
    }
    const payload = {
      categoryId: current.dictionaryId,
      mc: form.name.trim(),
      dm: code,
      xh: form.sort,
      bz: form.remark.trim(),
      pdm: current.parentCode
    };
    const token = sessionGuard.capture();
    pending.value = true;
    error.value = '';
    try {
      if (current.kind === 'add') {
        await addMutation.mutateAsync({ input: payload, token });
      } else {
        await editMutation.mutateAsync({ input: { id: current.itemId, ...payload }, token });
      }
      if (disposed || !sessionGuard.isCurrent(token)) {
        return false;
      }
      target.value = null;
      return true;
    } catch (cause) {
      if (!disposed && sessionGuard.isCurrent(token)) {
        error.value = cause instanceof ApiError ? cause.message : '保存失败，请重试';
      }
      return false;
    } finally {
      if (sessionGuard.isCurrent(token)) {
        pending.value = false;
      }
    }
  }

  return {
    target: readonly(target),
    form,
    codeRequired,
    parentPath,
    pending: readonly(pending),
    error: readonly(error),
    openAdd,
    openEdit,
    close,
    codeTaken,
    sameAsParentCode,
    submit
  };
}
