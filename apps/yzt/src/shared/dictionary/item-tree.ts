import type { DictionaryItem } from './api';

/** 字典项最多三级：一级的上级代码是 null，三级是末级，不能再添加子项 */
export const DICTIONARY_ITEM_MAX_LEVEL = 3;

/** 树形表格的一行：字典项加上第几级（从 1 开始），没有下级时不带 children（Element 按有没有它画展开箭头） */
export interface DictionaryItemNode extends DictionaryItem {
  readonly level: number;
  readonly children?: DictionaryItemNode[];
}

function groupByParentCode(items: readonly DictionaryItem[]): Map<string | null, DictionaryItem[]> {
  const groups = new Map<string | null, DictionaryItem[]>();
  for (const item of items) {
    const siblings = groups.get(item.parentCode);
    if (siblings) {
      siblings.push(item);
    } else {
      groups.set(item.parentCode, [item]);
    }
  }
  return groups;
}

/** 按上级代码（pdm）组成树，同级保持 items 里的先后（已按排序排好） */
export function dictionaryItemTree(items: readonly DictionaryItem[]): DictionaryItemNode[] {
  const groups = groupByParentCode(items);
  const visited = new Set<string>();
  function build(parentCode: string | null, level: number): DictionaryItemNode[] {
    const nodes: DictionaryItemNode[] = [];
    for (const item of groups.get(parentCode) ?? []) {
      if (visited.has(item.id)) {
        continue;
      }
      visited.add(item.id);
      const children = build(item.code, level + 1);
      nodes.push(children.length > 0 ? { ...item, level, children } : { ...item, level });
    }
    return nodes;
  }
  return build(null, 1);
}

/** 第几级，从 1 开始；不在 items 里时是 0 */
export function dictionaryItemLevel(items: readonly DictionaryItem[], id: string): number {
  const start = items.find(item => item.id === id);
  if (!start) {
    return 0;
  }
  const byCode = new Map(items.map(item => [item.code, item]));
  const visited = new Set<string>();
  let level = 0;
  for (
    let item: DictionaryItem | undefined = start;
    item && !visited.has(item.id);
    item = item.parentCode === null ? undefined : byCode.get(item.parentCode)
  ) {
    visited.add(item.id);
    level += 1;
  }
  return level;
}

/** 这一项和它的全部下级（返回它们的 ID 集合） */
export function dictionaryItemBranch(items: readonly DictionaryItem[], id: string): Set<string> {
  const root = items.find(item => item.id === id);
  if (!root) {
    return new Set();
  }
  const groups = groupByParentCode(items);
  const branch = new Set<string>();
  const pending: DictionaryItem[] = [root];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    if (branch.has(current.id)) {
      continue;
    }
    branch.add(current.id);
    pending.push(...(groups.get(current.code) ?? []));
  }
  return branch;
}
