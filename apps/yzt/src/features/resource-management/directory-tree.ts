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

/** 指定父级下的直接子节点；parentId 为 null 表示顶层目录 */
export function siblingDirectories(tree: readonly ResourceDirectory[], parentId: string | null): readonly ResourceDirectory[] {
  return parentId === null ? tree : (findDirectory(tree, parentId)?.node.children ?? []);
}

/** 收集树上全部目录 ID，用于新增接口不返回 ID 时定位刚新增的节点 */
export function directoryIds(tree: readonly ResourceDirectory[]): Set<string> {
  const ids = new Set<string>();
  const visit = (nodes: readonly ResourceDirectory[]) => {
    for (const node of nodes) {
      ids.add(node.id);
      visit(node.children ?? []);
    }
  };
  visit(tree);
  return ids;
}

/** 在目标父级下找刚新增的目录：目录允许跨级/父子重名，只在目标父级的直接子节点里找提交前不存在的同名节点 */
export function findAddedDirectory(
  tree: readonly ResourceDirectory[],
  parentId: string | null,
  name: string,
  existingIds: ReadonlySet<string>
): DirectoryLocation | undefined {
  const parent = parentId === null ? undefined : findDirectory(tree, parentId);
  if (parentId !== null && !parent) {
    return undefined;
  }
  const siblings = parent ? (parent.node.children ?? []) : tree;
  const added = siblings.find(node => node.name === name && !existingIds.has(node.id));
  if (!added) {
    return undefined;
  }
  return { node: added, ancestors: parent ? [...parent.ancestors, parent.node] : [] };
}

/** 上级路径的名称，如"基础库 / 土地资源"；顶层节点是空字符串 */
export function ancestorPath(location: DirectoryLocation | undefined): string {
  return location?.ancestors.map(node => node.name).join(' / ') ?? '';
}

/** 新增的节点排在同级最后：同级最大的 sort 加 1，没有同级时是 0 */
export function nextSort(siblings: readonly ResourceDirectory[]): number {
  return siblings.reduce((max, node) => Math.max(max, (node.sort ?? -1) + 1), 0);
}
