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

/** 按上级代码（pdm）组成树，同级保持 items 里的先后（已按排序排好）；找不到上级的孤立项与环节点挂为一级，不静默丢弃 */
export function dictionaryItemTree(items: readonly DictionaryItem[]): DictionaryItemNode[] {
  const groups = groupByParentCode(items);
  const existingCodes = new Set(items.map(item => item.code).filter(code => code !== ''));
  const visited = new Set<string>();

  function attach(item: DictionaryItem, level: number): DictionaryItemNode {
    visited.add(item.id);
    const children: DictionaryItemNode[] = [];
    if (item.code !== '') {
      for (const child of groups.get(item.code) ?? []) {
        if (!visited.has(child.id)) {
          children.push(attach(child, level + 1));
        }
      }
    }
    return children.length > 0 ? { ...item, level, children } : { ...item, level };
  }

  const roots: DictionaryItemNode[] = [];
  for (const item of items) {
    if (visited.has(item.id)) {
      continue;
    }
    if (item.parentCode === null || !existingCodes.has(item.parentCode)) {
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

/** 第几级，从 1 开始；不在 items 里时是 0 */
export function dictionaryItemLevel(items: readonly DictionaryItem[], id: string): number {
  const start = items.find(item => item.id === id);
  if (!start) {
    return 0;
  }
  const byCode = new Map(items.filter(item => item.code !== '').map(item => [item.code, item]));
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
    if (current.code !== '') {
      pending.push(...(groups.get(current.code) ?? []));
    }
  }
  return branch;
}
