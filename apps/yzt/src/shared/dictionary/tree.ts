import type { DictionaryCategory, DictionaryItem, DictionaryLocation } from './api';

/** 在分类树中按 ID 查找字典及其所属分类 */
export function findDictionary(categories: readonly DictionaryCategory[], id: string): DictionaryLocation | undefined {
  for (const category of categories) {
    const dictionary = category.dictionaries.find(item => item.id === id);
    if (dictionary) {
      return { category, dictionary };
    }
  }
  return undefined;
}

/** 在指定分类下按名称查找字典（新增接口不返回 ID 时用于找回新节点；允许跨分类重名） */
export function findDictionaryInCategory(
  categories: readonly DictionaryCategory[],
  categoryId: string,
  name: string
): DictionaryLocation | undefined {
  const trimmed = name.trim();
  const category = categories.find(entry => entry.id === categoryId);
  const dictionary = category?.dictionaries.find(item => item.name === trimmed);
  return category && dictionary ? { category, dictionary } : undefined;
}

/** 按名称查找分类 */
export function findCategoryByName(
  categories: readonly DictionaryCategory[],
  name: string
): DictionaryCategory | undefined {
  const trimmed = name.trim();
  return categories.find(category => category.name === trimmed);
}

/** 树里的第一个字典 ID，没有字典时为 null */
export function firstDictionaryId(categories: readonly DictionaryCategory[]): string | null {
  return categories.find(category => category.dictionaries.length > 0)?.dictionaries[0]?.id ?? null;
}

/** 分类名称是否已被其他分类使用 */
export function categoryNameTaken(
  categories: readonly DictionaryCategory[],
  name: string,
  exceptId?: string
): boolean {
  const trimmed = name.trim();
  return categories.some(category => category.id !== exceptId && category.name === trimmed);
}

/** 字典名称是否已被同一分类下其他字典使用（仅同级判重，允许跨分类和父子重名） */
export function dictionaryNameTaken(
  categories: readonly DictionaryCategory[],
  categoryId: string,
  name: string,
  exceptId?: string
): boolean {
  const trimmed = name.trim();
  const category = categories.find(entry => entry.id === categoryId);
  return category?.dictionaries.some(dictionary => dictionary.id !== exceptId && dictionary.name === trimmed) ?? false;
}

/** 非空字典项代码是否已被当前字典内其他项使用（代码非必填，留空不判重） */
export function itemCodeTaken(items: readonly DictionaryItem[], code: string, exceptId?: string): boolean {
  const trimmed = code.trim();
  return trimmed !== '' && items.some(item => item.id !== exceptId && item.code === trimmed);
}
