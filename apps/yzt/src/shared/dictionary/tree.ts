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

/** 在分类树中按名称查找字典（新增接口不返回 ID 时用于找回新节点） */
export function findDictionaryByName(
  categories: readonly DictionaryCategory[],
  name: string
): DictionaryLocation | undefined {
  const trimmed = name.trim();
  for (const category of categories) {
    const dictionary = category.dictionaries.find(item => item.name === trimmed);
    if (dictionary) {
      return { category, dictionary };
    }
  }
  return undefined;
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

/** 字典名称是否已被全树其他字典使用 */
export function dictionaryNameTaken(
  categories: readonly DictionaryCategory[],
  name: string,
  exceptId?: string
): boolean {
  const trimmed = name.trim();
  return categories.some(category =>
    category.dictionaries.some(dictionary => dictionary.id !== exceptId && dictionary.name === trimmed)
  );
}

/** 字典项代码是否已被当前字典内其他项使用 */
export function itemCodeTaken(items: readonly DictionaryItem[], code: string, exceptId?: string): boolean {
  const trimmed = code.trim();
  return items.some(item => item.id !== exceptId && item.code === trimmed);
}
