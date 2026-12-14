import type { DictionaryItem } from './api';

/** 字典项最多三级：一级的上级 ID（后端 pdm）是 null，三级是末级，不能再添加子项 */
export const DICTIONARY_ITEM_MAX_LEVEL = 3;

/** 树形表格的一行：字典项加上第几级（从 1 开始），没有下级时不带 children（Element 按有没有它画展开箭头） */
export interface DictionaryItemNode extends DictionaryItem {
  readonly level: number;
  readonly children?: DictionaryItemNode[];
}

function groupByParentId(items: readonly DictionaryItem[]): Map<string | null, DictionaryItem[]> {
  const groups = new Map<string | null, DictionaryItem[]>();
  for (const item of items) {
    const siblings = groups.get(item.parentId);
    if (siblings) {
      siblings.push(item);
    } else {
      groups.set(item.parentId, [item]);
    }
  }
  return groups;
}

/** 按上级 ID（后端 pdm）与 id 组成树，同级保持 items 里的先后（已按排序排好）；找不到上级的孤立项与环节点挂为一级，不静默丢弃 */
export function dictionaryItemTree(items: readonly DictionaryItem[]): DictionaryItemNode[] {
  const groups = groupByParentId(items);
  const existingIds = new Set(items.map(item => item.id));
  const visited = new Set<string>();

  function attach(item: DictionaryItem, level: number): DictionaryItemNode {
    visited.add(item.id);
    const children: DictionaryItemNode[] = [];
    for (const child of groups.get(item.id) ?? []) {
      if (!visited.has(child.id)) {
        children.push(attach(child, level + 1));
      }
    }
    return children.length > 0 ? { ...item, level, children } : { ...item, level };
  }

  const roots: DictionaryItemNode[] = [];
  for (const item of items) {
    if (visited.has(item.id)) {
      continue;
    }
    if (item.parentId === null || !existingIds.has(item.parentId)) {
      roots.push(attach(item, 1));
    }
  }
  // 存在循环引用的残余节点同样挂在一级，保证返回节点数与 items 总数一致
  for (const item of items) {
    if (!visited.has(item.id)) {
      roots.push(attach(item, 1));
    }
  }
  return roots;
}

/** 字典项列表的筛选：名称或代码包含关键词（不分大小写）、第几级；两个都给时同时符合 */
export interface DictionaryItemFilter {
  readonly keyword: string;
  readonly level: number | null;
}

/** 筛选字典项的树：留下符合的行和它们的上级；matched 是符合的行，不在里面的是只为了看出层级的上级 */
export function filterDictionaryItems(
  rows: readonly DictionaryItemNode[],
  { keyword, level }: DictionaryItemFilter
): { readonly rows: DictionaryItemNode[]; readonly matched: ReadonlySet<string> } {
  const term = keyword.trim().toLowerCase();
  const matched = new Set<string>();
  const visit = (list: readonly DictionaryItemNode[]): DictionaryItemNode[] =>
    list.flatMap(({ children, ...row }) => {
      const hit =
        (level === null || row.level === level) &&
        (row.name.toLowerCase().includes(term) || row.code.toLowerCase().includes(term));
      if (hit) {
        matched.add(row.id);
      }
      const below = visit(children ?? []);
      if (below.length > 0) {
        return [{ ...row, children: below }];
      }
      return hit ? [row] : [];
    });
  return { rows: visit(rows), matched };
}

/** 第几级，从 1 开始，同树形表格里显示的（上级 ID 成环时也一样）；不在 items 里时是 0 */
export function dictionaryItemLevel(items: readonly DictionaryItem[], id: string): number {
  const pending = [...dictionaryItemTree(items)];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (node.id === id) {
      return node.level;
    }
    pending.push(...(node.children ?? []));
  }
  return 0;
}
