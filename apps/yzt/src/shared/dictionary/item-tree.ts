import type { DictionaryItem } from './store';

/** 字典项最多三级：一级的上级是 null，三级是末级，不能再添加子项 */
export const DICTIONARY_ITEM_MAX_LEVEL = 3;

/** 树形表格的一行：字典项加上第几级（从 1 开始），没有下级时不带 children（Element 按有没有它画展开箭头） */
export interface DictionaryItemNode extends DictionaryItem {
  readonly level: number;
  readonly children?: DictionaryItemNode[];
}

function groupByParent(items: readonly DictionaryItem[]): Map<string | null, DictionaryItem[]> {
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

/** 按上级组成树，同级保持 items 里的先后（store 已按排序排好） */
export function dictionaryItemTree(items: readonly DictionaryItem[]): DictionaryItemNode[] {
  const groups = groupByParent(items);
  function build(parentId: string | null, level: number): DictionaryItemNode[] {
    const nodes: DictionaryItemNode[] = [];
    for (const item of groups.get(parentId) ?? []) {
      const children = build(item.id, level + 1);
      nodes.push(children.length > 0 ? { ...item, level, children } : { ...item, level });
    }
    return nodes;
  }
  return build(null, 1);
}

/** 第几级，从 1 开始；不在 items 里时是 0 */
export function dictionaryItemLevel(items: readonly DictionaryItem[], id: string): number {
  const byId = new Map(items.map(item => [item.id, item]));
  let level = 0;
  for (let item = byId.get(id); item; item = item.parentId === null ? undefined : byId.get(item.parentId)) {
    level += 1;
  }
  return level;
}

/** 这一项和它的全部下级 */
export function dictionaryItemBranch(items: readonly DictionaryItem[], id: string): Set<string> {
  const groups = groupByParent(items);
  const branch = new Set<string>();
  const pending = items.some(item => item.id === id) ? [id] : [];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    branch.add(current);
    pending.push(...(groups.get(current) ?? []).map(item => item.id));
  }
  return branch;
}
