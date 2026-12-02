import { acceptHMRUpdate, defineStore } from 'pinia';
import { ref, shallowRef, watch } from 'vue';
import { useSessionStore } from '../auth/session-store';
import { DICTIONARY_ITEM_MAX_LEVEL, dictionaryItemBranch, dictionaryItemLevel } from './item-tree';

/** 字典项：最多三级，代码在同一个字典里（所有级）唯一，同级按排序从小到大显示 */
export interface DictionaryItem {
  readonly id: string;
  /** 上级字典项，一级是 null；新增时定下，修改不改 */
  readonly parentId: string | null;
  readonly name: string;
  readonly code: string;
  readonly sort: number;
  readonly remark: string;
}

export type DictionaryItemDraft = Omit<DictionaryItem, 'id' | 'parentId'>;

/** 字典：属于一个分类，名称全局唯一（查询配置里只显示字典名称） */
export interface Dictionary {
  readonly id: string;
  readonly name: string;
  readonly items: readonly DictionaryItem[];
}

/** 字典分类：只有一级，下面是字典，不再嵌套 */
export interface DictionaryCategory {
  readonly id: string;
  readonly name: string;
  readonly dictionaries: readonly Dictionary[];
}

export interface DictionaryLocation {
  category: DictionaryCategory;
  dictionary: Dictionary;
}

export const DICTIONARY_NAME_MAX_LENGTH = 30;
export const DICTIONARY_CODE_MAX_LENGTH = 30;
export const DICTIONARY_REMARK_MAX_LENGTH = 100;

// 稳定排序：排序相同的字典项保持原来的先后，新增的排在同排序的最后；同级的先后由此而来
function sortItems(items: readonly DictionaryItem[]): DictionaryItem[] {
  return items.toSorted((a, b) => a.sort - b.sort);
}

/**
 * 字典分类、字典和字典项。后端还没有接口，先放在内存里（docs/modules/dictionary.md）：
 * 离开页面再回来仍在，刷新浏览器丢失，换会话时清空；校验不通过的写入返回失败，提示由调用方决定
 */
export const useDictionaryStore = defineStore('dictionaries', () => {
  const session = useSessionStore();
  const categories = shallowRef<readonly DictionaryCategory[]>([]);
  // 编号只需在本 store 里唯一；不用 crypto.randomUUID，普通 HTTP 的内网没有它
  const nextId = ref(0);

  function reset() {
    categories.value = [];
  }

  // store 不随页面卸载，换会话时清空，不把上一个账号的数据留给下一个
  watch(() => session.token, reset, { flush: 'sync' });

  function createId(prefix: string): string {
    nextId.value += 1;
    return `${prefix}-${nextId.value}`;
  }

  function findDictionary(id: string): DictionaryLocation | undefined {
    for (const category of categories.value) {
      const dictionary = category.dictionaries.find(item => item.id === id);
      if (dictionary) {
        return { category, dictionary };
      }
    }
    return undefined;
  }

  function categoryNameTaken(name: string, exceptId?: string): boolean {
    const trimmed = name.trim();
    return categories.value.some(category => category.id !== exceptId && category.name === trimmed);
  }

  function dictionaryNameTaken(name: string, exceptId?: string): boolean {
    const trimmed = name.trim();
    return categories.value.some(category =>
      category.dictionaries.some(dictionary => dictionary.id !== exceptId && dictionary.name === trimmed)
    );
  }

  function itemCodeTaken(dictionaryId: string, code: string, exceptId?: string): boolean {
    const trimmed = code.trim();
    const items = findDictionary(dictionaryId)?.dictionary.items ?? [];
    return items.some(item => item.id !== exceptId && item.code === trimmed);
  }

  function updateCategory(id: string, change: (category: DictionaryCategory) => DictionaryCategory) {
    categories.value = categories.value.map(category => (category.id === id ? change(category) : category));
  }

  function updateDictionary(id: string, change: (dictionary: Dictionary) => Dictionary) {
    const location = findDictionary(id);
    if (!location) {
      return;
    }
    updateCategory(location.category.id, category => ({
      ...category,
      dictionaries: category.dictionaries.map(dictionary => (dictionary.id === id ? change(dictionary) : dictionary))
    }));
  }

  /** 返回新分类的 ID；名称为空、过长或重名时返回 null */
  function addCategory(name: string): string | null {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > DICTIONARY_NAME_MAX_LENGTH || categoryNameTaken(trimmed)) {
      return null;
    }
    const id = createId('dictionary-category');
    categories.value = [...categories.value, { id, name: trimmed, dictionaries: [] }];
    return id;
  }

  function renameCategory(id: string, name: string): boolean {
    const trimmed = name.trim();
    const exists = categories.value.some(category => category.id === id);
    if (!exists || !trimmed || trimmed.length > DICTIONARY_NAME_MAX_LENGTH || categoryNameTaken(trimmed, id)) {
      return false;
    }
    updateCategory(id, category => ({ ...category, name: trimmed }));
    return true;
  }

  /** 连同下面的字典和字典项一起删除 */
  function removeCategory(id: string): boolean {
    if (!categories.value.some(category => category.id === id)) {
      return false;
    }
    categories.value = categories.value.filter(category => category.id !== id);
    return true;
  }

  /** 返回新字典的 ID；分类不存在、名称为空、过长或和任何字典重名时返回 null */
  function addDictionary(categoryId: string, name: string): string | null {
    const trimmed = name.trim();
    const exists = categories.value.some(category => category.id === categoryId);
    if (!exists || !trimmed || trimmed.length > DICTIONARY_NAME_MAX_LENGTH || dictionaryNameTaken(trimmed)) {
      return null;
    }
    const id = createId('dictionary');
    updateCategory(categoryId, category => ({
      ...category,
      dictionaries: [...category.dictionaries, { id, name: trimmed, items: [] }]
    }));
    return id;
  }

  function renameDictionary(id: string, name: string): boolean {
    const trimmed = name.trim();
    if (
      !findDictionary(id) ||
      !trimmed ||
      trimmed.length > DICTIONARY_NAME_MAX_LENGTH ||
      dictionaryNameTaken(trimmed, id)
    ) {
      return false;
    }
    updateDictionary(id, dictionary => ({ ...dictionary, name: trimmed }));
    return true;
  }

  function removeDictionary(id: string): boolean {
    const location = findDictionary(id);
    if (!location) {
      return false;
    }
    updateCategory(location.category.id, category => ({
      ...category,
      dictionaries: category.dictionaries.filter(dictionary => dictionary.id !== id)
    }));
    return true;
  }

  // 去掉首尾空白后的输入；名称、代码为空或过长，代码在字典里重复，排序不是非负整数时返回 null
  function normalizeDraft(dictionaryId: string, draft: DictionaryItemDraft, exceptId?: string) {
    const name = draft.name.trim();
    const code = draft.code.trim();
    const remark = draft.remark.trim();
    const valid =
      name.length > 0 &&
      name.length <= DICTIONARY_NAME_MAX_LENGTH &&
      code.length > 0 &&
      code.length <= DICTIONARY_CODE_MAX_LENGTH &&
      remark.length <= DICTIONARY_REMARK_MAX_LENGTH &&
      Number.isInteger(draft.sort) &&
      draft.sort >= 0 &&
      !itemCodeTaken(dictionaryId, code, exceptId);
    return valid ? { name, code, sort: draft.sort, remark } : null;
  }

  /**
   * 新增一个字典项，返回它的 ID；parentId 是上级（null 是一级）。
   * 字典或上级不存在、上级已是三级、输入不合规则（见 normalizeDraft）时返回 null
   */
  function addItem(dictionaryId: string, draft: DictionaryItemDraft, parentId: string | null = null): string | null {
    const dictionary = findDictionary(dictionaryId)?.dictionary;
    const fields = normalizeDraft(dictionaryId, draft);
    if (!dictionary || !fields) {
      return null;
    }
    if (parentId !== null) {
      const parentLevel = dictionaryItemLevel(dictionary.items, parentId);
      if (parentLevel === 0 || parentLevel >= DICTIONARY_ITEM_MAX_LEVEL) {
        return null;
      }
    }
    const id = createId('dictionary-item');
    const items = [...dictionary.items, { id, parentId, ...fields }];
    updateDictionary(dictionaryId, current => ({ ...current, items: sortItems(items) }));
    return id;
  }

  /** 修改名称、代码、排序、备注，上级不变；已删除的字典项不能被编辑回来 */
  function updateItem(dictionaryId: string, id: string, draft: DictionaryItemDraft): boolean {
    const dictionary = findDictionary(dictionaryId)?.dictionary;
    const fields = normalizeDraft(dictionaryId, draft, id);
    const old = dictionary?.items.find(item => item.id === id);
    if (!dictionary || !fields || !old) {
      return false;
    }
    const updated: DictionaryItem = { ...old, ...fields };
    const items = dictionary.items.map(item => (item.id === id ? updated : item));
    updateDictionary(dictionaryId, current => ({ ...current, items: sortItems(items) }));
    return true;
  }

  /** 连同全部下级一起删除 */
  function removeItem(dictionaryId: string, id: string): boolean {
    const dictionary = findDictionary(dictionaryId)?.dictionary;
    const branch = dictionaryItemBranch(dictionary?.items ?? [], id);
    if (branch.size === 0) {
      return false;
    }
    updateDictionary(dictionaryId, current => ({
      ...current,
      items: current.items.filter(item => !branch.has(item.id))
    }));
    return true;
  }

  return {
    categories,
    nextId,
    reset,
    findDictionary,
    categoryNameTaken,
    dictionaryNameTaken,
    itemCodeTaken,
    addCategory,
    renameCategory,
    removeCategory,
    addDictionary,
    renameDictionary,
    removeDictionary,
    addItem,
    updateItem,
    removeItem
  };
});

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useDictionaryStore, import.meta.hot));
}
