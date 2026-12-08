import { z } from 'zod';
import { http } from '../http/client';

export const DICTIONARY_NAME_MAX_LENGTH = 30;
export const DICTIONARY_CODE_MAX_LENGTH = 30;
export const DICTIONARY_REMARK_MAX_LENGTH = 100;

/** 字典项：最多三级，按 id 与 pdm 建立父子关系；非空代码在同一个字典里（所有级）唯一，同级按排序从小到大显示 */
export interface DictionaryItem {
  readonly id: string;
  readonly categoryId: string;
  /** 上级字典项 ID（后端 pdm），一级是 null；新增时定下，修改不改 */
  readonly parentId: string | null;
  readonly name: string;
  readonly code: string;
  readonly sort: number;
  readonly remark: string;
}

export type DictionaryItemDraft = Omit<DictionaryItem, 'id' | 'categoryId' | 'parentId'>;

/** 字典：属于一个分类，同分类下名称唯一 */
export interface Dictionary {
  readonly id: string;
  readonly name: string;
  readonly categoryId: string;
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

// 后端返回两级树（分类 → 字典）；children 为 null 或省略时表示没有下级
const rawDictionaryNodeSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  parentId: z.string().nullish(),
  get children(): z.ZodOptional<z.ZodNullable<z.ZodArray<typeof rawDictionaryNodeSchema>>> {
    return z.array(rawDictionaryNodeSchema).nullable().optional();
  }
});

const dictionaryTreeSchema = z.array(rawDictionaryNodeSchema).transform((nodes): DictionaryCategory[] =>
  nodes.map(category => ({
    id: category.id,
    name: category.name,
    dictionaries: (category.children ?? []).map(dictionary => ({
      id: dictionary.id,
      name: dictionary.name,
      categoryId: category.id
    }))
  }))
);

// 字典项列表按新增/编辑字段约定解析；dm 为空或 null 时规范化为空串，pdm 为上级 ID（空串或 null 视为一级），列表按 xh 升序稳定排序
const rawDictionaryItemSchema = z.object({
  id: z.string().min(1),
  categoryId: z.string().min(1),
  mc: z.string(),
  dm: z.string().nullish(),
  xh: z.number(),
  bz: z.string().nullish(),
  pdm: z.string().nullish()
});

const dictionaryItemListSchema = z.array(rawDictionaryItemSchema).transform((rows): DictionaryItem[] =>
  rows
    .map(row => ({
      id: row.id,
      categoryId: row.categoryId,
      parentId: row.pdm?.trim() || null,
      name: row.mc,
      code: row.dm?.trim() ?? '',
      sort: row.xh,
      remark: row.bz ?? ''
    }))
    .toSorted((a, b) => a.sort - b.sort)
);

/** 获取字典分类/字典树；keyword 为空时不传查询参数 */
export function fetchDictionaryTree(keyword?: string, signal?: AbortSignal) {
  const trimmed = keyword?.trim();
  return http.get('/zd-category/tree', {
    query: trimmed ? { keyword: trimmed } : undefined,
    schema: dictionaryTreeSchema,
    signal,
    silent: true
  });
}

export interface DictionaryNodeAddInput {
  name: string;
  parentId: string | null;
}

export interface DictionaryNodeEditInput {
  id: string;
  name: string;
  parentId: string | null;
}

/** 新增分类（parentId 为 null）或字典（parentId 为所属分类 ID） */
export function addDictionaryNode(input: DictionaryNodeAddInput) {
  return http.post('/zd-category/add', input, { schema: z.unknown(), silent: true });
}

/** 编辑分类或字典 */
export function editDictionaryNode(input: DictionaryNodeEditInput) {
  return http.post('/zd-category/edit', input, { schema: z.unknown(), silent: true });
}

/** 删除分类或字典；参数在 query 中 */
export function deleteDictionaryNode(id: string) {
  return http.post('/zd-category/delete', undefined, { query: { id }, schema: z.unknown(), silent: true });
}

/** 获取指定字典下的字典项列表 */
export function fetchDictionaryItems(categoryId: string, signal?: AbortSignal) {
  return http.get('/type/item/list', {
    query: { categoryId },
    schema: dictionaryItemListSchema,
    signal,
    silent: true
  });
}

export interface DictionaryItemAddInput {
  categoryId: string;
  mc: string;
  dm: string | null;
  xh: number;
  bz: string;
  pdm: string | null;
}

export interface DictionaryItemEditInput extends DictionaryItemAddInput {
  id: string;
}

/** 新增字典项 */
export function addDictionaryItem(input: DictionaryItemAddInput) {
  return http.post('/type/item/add', input, { schema: z.unknown(), silent: true });
}

/** 编辑字典项 */
export function editDictionaryItem(input: DictionaryItemEditInput) {
  return http.post('/type/item/edit', input, { schema: z.unknown(), silent: true });
}

/** 删除字典项；参数在 query 中 */
export function deleteDictionaryItem(id: string) {
  return http.post('/type/item/delete', undefined, { query: { id }, schema: z.unknown(), silent: true });
}

/** 把 Excel 导入到一个分类（categoryId 是分类节点的 ID）；返回结构没有实测，只判断业务码 */
export function importDictionaryItems(categoryId: string, file: File) {
  const body = new FormData();
  body.append('file', file);
  return http.post('/type/item/import', body, {
    query: { categoryId },
    schema: z.unknown().transform(() => undefined),
    silent: true
  });
}
