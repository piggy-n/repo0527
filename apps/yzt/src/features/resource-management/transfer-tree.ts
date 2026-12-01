import type { TransferNode, TransferResource } from './api';

// 调入资源弹窗的树：只有资源能勾；目录没有 ID，用在树里的位置作 key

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

/** 转成弹窗树：去掉下面没有资源的目录（只能勾资源，空目录没有可选的）；目录的 key 是从顶层数的序号 */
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

/** 弹窗树里全部资源的 code */
export function pickerCodes(nodes: readonly PickerNode[]): Set<string> {
  const codes = new Set<string>();
  const visit = (items: readonly PickerNode[]) => {
    for (const item of items) {
      if (item.resource) {
        codes.add(item.key);
      }
      visit(item.children ?? []);
    }
  };
  visit(nodes);
  return codes;
}
