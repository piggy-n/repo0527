import type { FilterNodeMethodFunction } from 'element-plus';

function nodeText(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const { name, label } = data as { name?: unknown; label?: unknown };
  if (typeof name === 'string') {
    return name;
  }
  return typeof label === 'string' ? label : null;
}

/** ElTree 的搜索：名称包含关键词的节点和它下面的都留下，上级由 Element 留下并展开（用户 2026-12-11） */
export const matchesNameOrAncestor: FilterNodeMethodFunction = (value, _data, node) => {
  if (typeof value !== 'string' || value === '') {
    return true;
  }
  const term = value.toLowerCase();
  for (let current: typeof node | null = node; current !== null && current.level > 0; current = current.parent) {
    const text = nodeText(current.data);
    if (text !== null && text.toLowerCase().includes(term)) {
      return true;
    }
  }
  return false;
};
