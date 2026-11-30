import { readonly, ref, shallowRef } from 'vue';
import { useDictionaryStore } from '@/shared/dictionary/store';

/** 名称弹窗的四种用途：新增分类、重命名分类、在分类下新增字典、重命名字典 */
export type DictionaryEditKind = 'add-category' | 'rename-category' | 'add-dictionary' | 'rename-dictionary';

interface EditTarget {
  kind: DictionaryEditKind;
  // 新增分类时没有；新增字典时是所在分类，重命名时是节点自己
  id?: string;
}

const DUPLICATE_MESSAGES: Record<DictionaryEditKind, string> = {
  'add-category': '已有同名分类',
  'rename-category': '已有同名分类',
  'add-dictionary': '已有同名字典',
  'rename-dictionary': '已有同名字典'
};

/** 分类、字典的新增与重命名：弹窗的目标、输入和错误在这里，写入交给字典 store；不渲染、不提示 */
export function useDictionaryEditor() {
  const store = useDictionaryStore();
  const target = shallowRef<EditTarget | null>(null);
  const name = ref('');
  const error = ref('');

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
  }

  function close() {
    target.value = null;
    name.value = '';
    error.value = '';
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
    if (!id) {
      return null;
    }
    if (kind === 'add-dictionary') {
      return store.addDictionary(id, name.value);
    }
    const renamed =
      kind === 'rename-category' ? store.renameCategory(id, name.value) : store.renameDictionary(id, name.value);
    return renamed ? id : null;
  }

  /** 成功时关闭弹窗，返回新增或重命名的节点 ID；失败时留着弹窗，错误写在 error 里 */
  function submit(): string | null {
    const current = target.value;
    if (!current) {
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

  return { target: readonly(target), name: readonly(name), error: readonly(error), open, close, setName, submit };
}
