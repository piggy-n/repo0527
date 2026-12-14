/** 怎样读一棵树：各处的节点结构不同，由使用方说明 */
export interface TreeAccess<T> {
  readonly keyOf: (node: T) => string;
  /** 分类返回它的下级（可能是空数组），末级返回 undefined */
  readonly childrenOf: (node: T) => readonly T[] | undefined;
}

/** 全部分类的键，按树的顺序；空分类没有可展开的，不算 */
export function expandableKeys<T>(nodes: readonly T[], access: TreeAccess<T>): string[] {
  return nodes.flatMap(node => {
    const children = access.childrenOf(node);
    return children?.length ? [access.keyOf(node), ...expandableKeys(children, access)] : [];
  });
}

/**
 * 树默认展开的分类（docs/design/theme.md 的"树的默认展开"）：只展开选中的节点所在的路径，有多个就都展开；
 * 一个也没有时展开第一条路径，到第一个末级节点为止。选中的节点自己不展开
 */
export function defaultExpandedKeys<T>(
  nodes: readonly T[],
  access: TreeAccess<T>,
  isChosen: (node: T) => boolean = () => false
): string[] {
  const { keyOf, childrenOf } = access;
  const chosenPaths = (list: readonly T[]): { readonly keys: string[]; readonly found: boolean } => {
    const keys: string[] = [];
    let found = false;
    for (const node of list) {
      const below = chosenPaths(childrenOf(node) ?? []);
      if (below.found) {
        keys.push(keyOf(node), ...below.keys);
      }
      found ||= below.found || isChosen(node);
    }
    return { keys, found };
  };
  const firstPath = (list: readonly T[]): string[] | null => {
    for (const node of list) {
      const children = childrenOf(node);
      if (children === undefined) {
        return [];
      }
      const below = firstPath(children);
      if (below) {
        return [keyOf(node), ...below];
      }
    }
    return null;
  };
  const chosen = chosenPaths(nodes);
  return chosen.found ? chosen.keys : (firstPath(nodes) ?? []);
}
