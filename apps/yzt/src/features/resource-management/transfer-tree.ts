import type { TransferNode, TransferResource } from './api';

// 调入资源弹窗的树：包含资源的父级目录也带复选框以支持快捷全选，但最终仅提交资源 code；目录没有 ID，用在树里的位置作 key

/** 弹窗树的一行；资源的 key 是它的 code */
export interface PickerNode {
  key: string;
  name: string;
  resource: boolean;
  children?: PickerNode[];
}

/** 资源没有 children，目录有（可能是空数组） */
export function isTransferResource(node: TransferNode): node is TransferResource {
  return !('children' in node);
}

/** 转成弹窗树：去掉下面没有资源的目录（空目录没有可选的）；目录的 key 是从顶层数的序号 */
export function toPickerTree(nodes: readonly TransferNode[], path = 'dir'): PickerNode[] {
  return nodes.flatMap((node, index): PickerNode[] => {
    if (isTransferResource(node)) {
      return [{ key: node.code, name: node.name, resource: true }];
    }
    const key = `${path}.${index}`;
    const children = toPickerTree(node.children, key);
    return children.length > 0 ? [{ key, name: node.name, resource: false, children }] : [];
  });
}

/** 一个节点下资源的 code（资源本身返回自己，目录递归收集其下属资源；传入 include 时只收集符合条件的资源） */
export function descendantCodes(node: PickerNode, include?: (resource: PickerNode) => boolean): string[] {
  if (node.resource) {
    return !include || include(node) ? [node.key] : [];
  }
  return (node.children ?? []).flatMap(child => descendantCodes(child, include));
}

/** 弹窗树里全部资源的 code */
export function pickerCodes(nodes: readonly PickerNode[]): Set<string> {
  return new Set(nodes.flatMap(node => descendantCodes(node)));
}
