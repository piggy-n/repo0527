import type { ResourceDirectory } from './api';

// 资源目录树的纯函数。层级不限：没有下级的是资源节点（资源挂在它下面，点了列出资源），有下级的是目录节点

/** 没有下级的是资源节点；后端用 null 或空数组表示没有下级 */
export function isResourceNode(node: ResourceDirectory): boolean {
  return !node.children?.length;
}

/** 按树的顺序列出全部资源节点 */
export function resourceNodes(tree: readonly ResourceDirectory[]): ResourceDirectory[] {
  return tree.flatMap(node => (isResourceNode(node) ? [node] : resourceNodes(node.children ?? [])));
}

/** 找到的节点和它的上级（从顶层到直接上级） */
export interface DirectoryLocation {
  node: ResourceDirectory;
  ancestors: ResourceDirectory[];
}

export function findDirectory(tree: readonly ResourceDirectory[], id: string): DirectoryLocation | undefined {
  for (const node of tree) {
    if (node.id === id) {
      return { node, ancestors: [] };
    }
    const found = findDirectory(node.children ?? [], id);
    if (found) {
      return { node: found.node, ancestors: [node, ...found.ancestors] };
    }
  }
  return undefined;
}

/** 按名称找节点；名称在整棵树里唯一（新增接口不返回 ID，新增后按名称找回） */
export function findDirectoryByName(tree: readonly ResourceDirectory[], name: string): DirectoryLocation | undefined {
  for (const node of tree) {
    if (node.name === name) {
      return { node, ancestors: [] };
    }
    const found = findDirectoryByName(node.children ?? [], name);
    if (found) {
      return { node: found.node, ancestors: [node, ...found.ancestors] };
    }
  }
  return undefined;
}

/** 上级路径的名称，如"基础库 / 土地资源"；顶层节点是空字符串 */
export function ancestorPath(location: DirectoryLocation | undefined): string {
  return location?.ancestors.map(node => node.name).join(' / ') ?? '';
}

/** 全部下级（不含自己）的 ID */
export function descendantIds(node: ResourceDirectory): string[] {
  const ids: string[] = [];
  const visit = (nodes: readonly ResourceDirectory[]) => {
    for (const child of nodes) {
      ids.push(child.id);
      visit(child.children ?? []);
    }
  };
  visit(node.children ?? []);
  return ids;
}

/** 树上全部名称；后端要求名称在整棵树里唯一 */
export function directoryNames(tree: readonly ResourceDirectory[]): Set<string> {
  const names = new Set<string>();
  const visit = (nodes: readonly ResourceDirectory[]) => {
    for (const node of nodes) {
      names.add(node.name);
      visit(node.children ?? []);
    }
  };
  visit(tree);
  return names;
}

/** 新增的节点排在同级最后：同级最大的 sort 加 1，没有同级时是 0 */
export function nextSort(siblings: readonly ResourceDirectory[]): number {
  return siblings.reduce((max, node) => Math.max(max, (node.sort ?? -1) + 1), 0);
}

/** 勾选的节点里只留最上层的：上级也勾了的节点随上级一起调整，不单独计数 */
export function topmostIds(tree: readonly ResourceDirectory[], ids: ReadonlySet<string>): string[] {
  const result: string[] = [];
  const visit = (nodes: readonly ResourceDirectory[]) => {
    for (const node of nodes) {
      if (ids.has(node.id)) {
        result.push(node.id);
      } else {
        visit(node.children ?? []);
      }
    }
  };
  visit(tree);
  return result;
}
