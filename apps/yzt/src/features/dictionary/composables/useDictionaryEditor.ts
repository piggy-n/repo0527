import { type MaybeRefOrGetter, onScopeDispose, readonly, ref, shallowRef, toValue, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { type DictionaryCategory, DICTIONARY_NAME_MAX_LENGTH } from '@/shared/dictionary/api';
import { useAddDictionaryNodeMutation, useEditDictionaryNodeMutation } from '@/shared/dictionary/queries';
import {
  categoryNameTaken,
  dictionaryNameTaken,
  findCategoryByName,
  findDictionary,
  findDictionaryInCategory
} from '@/shared/dictionary/tree';
import { ApiError } from '@/shared/http/errors';

/** 名称弹窗的四种用途：新增分类、重命名分类、在分类下新增字典、重命名字典 */
export type DictionaryEditKind = 'add-category' | 'rename-category' | 'add-dictionary' | 'rename-dictionary';

interface EditTarget {
  kind: DictionaryEditKind;
  // 新增分类时没有；新增字典时是打开时预选的分类，重命名时是节点自己
  id?: string;
  // 重命名字典时记录所属分类 ID，传给后端 parentId
  parentId: string | null;
  originalName: string;
}

export type DictionarySubmitResult = { saved: true; id: string | null } | { saved: false };

const DUPLICATE_MESSAGES: Record<DictionaryEditKind, string> = {
  'add-category': '已有同名分类',
  'rename-category': '已有同名分类',
  'add-dictionary': '已有同名字典',
  'rename-dictionary': '已有同名字典'
};

/**
 * 分类、字典的新增与重命名：弹窗的目标、输入、提交态与错误在这里，写入调用后端接口；不渲染、不提示。
 * 开关和内容分开：关闭只关开关，内容留到下次打开再换，弹窗关闭动画期间标题、所属分类不跳变
 */
export function useDictionaryEditor(categories: MaybeRefOrGetter<readonly DictionaryCategory[]>) {
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  const addMutation = useAddDictionaryNodeMutation();
  const editMutation = useEditDictionaryNodeMutation();
  const visible = ref(false);
  const target = shallowRef<EditTarget | null>(null);
  const name = ref('');
  const error = ref('');
  const categoryId = ref<string | null>(null);
  const categoryError = ref('');
  const pending = ref(false);
  let disposed = false;

  onScopeDispose(() => {
    disposed = true;
  });

  // 换会话关闭弹窗，不把旧会话的输入留给新会话
  watch(
    () => session.token,
    () => {
      visible.value = false;
      pending.value = false;
      error.value = '';
      categoryError.value = '';
    },
    { flush: 'sync' }
  );

  function open(kind: DictionaryEditKind, id?: string) {
    if (disposed || pending.value) {
      return;
    }
    const list = toValue(categories);
    let originalName = '';
    let parentId: string | null = null;
    if (kind === 'rename-category') {
      const category = id ? list.find(entry => entry.id === id) : undefined;
      if (!category) {
        return;
      }
      originalName = category.name;
    } else if (kind === 'rename-dictionary') {
      const location = id ? findDictionary(list, id) : undefined;
      if (!location) {
        return;
      }
      originalName = location.dictionary.name;
      parentId = location.category.id;
    }
    target.value = { kind, id, parentId, originalName };
    name.value = originalName;
    error.value = '';
    categoryError.value = '';
    categoryId.value = kind === 'add-dictionary' ? (id ?? list[0]?.id ?? null) : null;
    visible.value = true;
  }

  function close() {
    if (!pending.value) {
      visible.value = false;
    }
  }

  function setCategory(id: string) {
    if (!pending.value) {
      categoryId.value = id;
      categoryError.value = '';
      error.value = '';
    }
  }

  function setName(value: string) {
    if (!pending.value) {
      name.value = value;
      error.value = '';
    }
  }

  function nameTaken(current: EditTarget): boolean {
    const list = toValue(categories);
    const except = current.kind.startsWith('rename') ? current.id : undefined;
    if (current.kind.endsWith('category')) {
      return categoryNameTaken(list, name.value, except);
    }
    const parentId = current.kind === 'add-dictionary' ? categoryId.value : current.parentId;
    return parentId !== null && dictionaryNameTaken(list, parentId, name.value, except);
  }

  /** 成功时关闭弹窗并返回节点 ID（新增接口不返回 ID 时从刷新后的树按名称找回）；失败保留弹窗并写入 error */
  async function submit(): Promise<DictionarySubmitResult> {
    const current = target.value;
    if (disposed || pending.value || !visible.value || !current) {
      return { saved: false };
    }
    const list = toValue(categories);
    if (current.kind === 'add-dictionary' && !list.some(category => category.id === categoryId.value)) {
      categoryError.value = '请选择所属分类';
      return { saved: false };
    }
    const trimmed = name.value.trim();
    if (!trimmed) {
      error.value = '请输入名称';
      return { saved: false };
    }
    if (trimmed.length > DICTIONARY_NAME_MAX_LENGTH) {
      error.value = `名称不能超过 ${DICTIONARY_NAME_MAX_LENGTH} 个字符`;
      return { saved: false };
    }
    if (nameTaken(current)) {
      error.value = DUPLICATE_MESSAGES[current.kind];
      return { saved: false };
    }
    if (current.kind.startsWith('rename') && trimmed === current.originalName) {
      close();
      return { saved: false };
    }

    let renameParentId: string | null = null;
    if (current.kind === 'rename-category') {
      if (!current.id || !list.some(category => category.id === current.id)) {
        error.value = '分类已变化，请关闭后重试';
        return { saved: false };
      }
    } else if (current.kind === 'rename-dictionary') {
      const location = current.id ? findDictionary(list, current.id) : undefined;
      if (!location || current.parentId === null) {
        error.value = '字典已变化，请关闭后重试';
        return { saved: false };
      }
      renameParentId = location.category.id;
    }

    const token = sessionGuard.capture();
    pending.value = true;
    error.value = '';
    try {
      if (current.kind === 'add-category') {
        await addMutation.mutateAsync({ input: { name: trimmed, parentId: null }, token });
      } else if (current.kind === 'add-dictionary') {
        await addMutation.mutateAsync({ input: { name: trimmed, parentId: categoryId.value }, token });
      } else if (current.id) {
        await editMutation.mutateAsync({ input: { id: current.id, name: trimmed, parentId: renameParentId }, token });
      } else {
        return { saved: false };
      }
      if (disposed || !sessionGuard.isCurrent(token)) {
        return { saved: false };
      }
      const updated = toValue(categories);
      let id: string | null = current.id ?? null;
      if (current.kind === 'add-category') {
        id = findCategoryByName(updated, trimmed)?.id ?? null;
      } else if (current.kind === 'add-dictionary' && categoryId.value) {
        id = findDictionaryInCategory(updated, categoryId.value, trimmed)?.dictionary.id ?? null;
      }
      visible.value = false;
      return { saved: true, id };
    } catch (cause) {
      if (!disposed && sessionGuard.isCurrent(token)) {
        error.value = cause instanceof ApiError ? cause.message : '操作失败，请重试';
      }
      return { saved: false };
    } finally {
      if (sessionGuard.isCurrent(token)) {
        pending.value = false;
      }
    }
  }

  return {
    visible: readonly(visible),
    target: readonly(target),
    name: readonly(name),
    error: readonly(error),
    categoryId: readonly(categoryId),
    categoryError: readonly(categoryError),
    pending: readonly(pending),
    open,
    close,
    setName,
    setCategory,
    submit
  };
}
