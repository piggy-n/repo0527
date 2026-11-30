import { readonly, ref, shallowRef } from 'vue';
import { useDictionaryStore } from '@/shared/dictionary/store';

/** 名称弹窗的四种用途：新增分类、重命名分类、在分类下新增字典、重命名字典 */
export type DictionaryEditKind = 'add-category' | 'rename-category' | 'add-dictionary' | 'rename-dictionary';

interface EditTarget {
  kind: DictionaryEditKind;
  // 新增分类时没有；新增字典时是打开时预选的分类，重命名时是节点自己
  id?: string;
}

const DUPLICATE_MESSAGES: Record<DictionaryEditKind, string> = {
  'add-category': '已有同名分类',
  'rename-category': '已有同名分类',
  'add-dictionary': '已有同名字典',
  'rename-dictionary': '已有同名字典'
};

/**
 * 分类、字典的新增与重命名：弹窗的目标、输入和错误在这里，写入交给字典 store；不渲染、不提示。
 * 新增字典时可以改所属分类：从分类行打开时预选这一类，否则预选第一个分类。
 * 开关和内容分开：关闭只关开关，内容留到下次打开再换，弹窗关闭动画期间标题、所属分类不跳变
 */
export function useDictionaryEditor() {
  const store = useDictionaryStore();
  const visible = ref(false);
  const target = shallowRef<EditTarget | null>(null);
  const name = ref('');
  const error = ref('');
  const categoryId = ref<string | null>(null);
  const categoryError = ref('');

  function currentName(kind: DictionaryEditKind, id: string | undefined): string {
    if (!id) {
      return '';
    }
    if (kind === 'rename-category') {
      return store.categories.find(category => category.id === id)?.name ?? '';
    }
    return kind === 'rename-dictionary' ? (store.findDictionary(id)?.dictionary.name ?? '') : '';
  }

  function open(kind: DictionaryEditKind, id?: string) {
    target.value = { kind, id };
    name.value = currentName(kind, id);
    error.value = '';
    categoryError.value = '';
    categoryId.value = kind === 'add-dictionary' ? (id ?? store.categories[0]?.id ?? null) : null;
    visible.value = true;
  }

  function close() {
    visible.value = false;
  }

  function setCategory(id: string) {
    categoryId.value = id;
    categoryError.value = '';
  }

  function setName(value: string) {
    name.value = value;
    error.value = '';
  }

  function nameTaken(kind: DictionaryEditKind, id: string | undefined): boolean {
    const except = kind.startsWith('rename') ? id : undefined;
    return kind.endsWith('category')
      ? store.categoryNameTaken(name.value, except)
      : store.dictionaryNameTaken(name.value, except);
  }

  function write(kind: DictionaryEditKind, id: string | undefined): string | null {
    if (kind === 'add-category') {
      return store.addCategory(name.value);
    }
    if (kind === 'add-dictionary') {
      return categoryId.value ? store.addDictionary(categoryId.value, name.value) : null;
    }
    if (!id) {
      return null;
    }
    const renamed =
      kind === 'rename-category' ? store.renameCategory(id, name.value) : store.renameDictionary(id, name.value);
    return renamed ? id : null;
  }

  /** 成功时关闭弹窗，返回新增或重命名的节点 ID；失败时留着弹窗，错误写在 error 里 */
  function submit(): string | null {
    const current = target.value;
    if (!visible.value || !current) {
      return null;
    }
    if (current.kind === 'add-dictionary' && !store.categories.some(category => category.id === categoryId.value)) {
      categoryError.value = '请选择所属分类';
      return null;
    }
    if (!name.value.trim()) {
      error.value = '请输入名称';
      return null;
    }
    if (nameTaken(current.kind, current.id)) {
      error.value = DUPLICATE_MESSAGES[current.kind];
      return null;
    }
    const id = write(current.kind, current.id);
    if (id === null) {
      // 打开弹窗后所在的分类或节点已被删除
      error.value = '分类或字典已不存在';
      return null;
    }
    close();
    return id;
  }

  return {
    visible: readonly(visible),
    target: readonly(target),
    name: readonly(name),
    error: readonly(error),
    categoryId: readonly(categoryId),
    categoryError: readonly(categoryError),
    open,
    close,
    setName,
    setCategory,
    submit
  };
}
