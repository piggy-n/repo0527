// 资源节点下资源的顺序（目录设置里排序）：同现状底图图层的上移、下移、置顶、置底

export type ResourceMoveAction = 'move-up' | 'move-down' | 'move-top' | 'move-bottom';

/** 移动到的位置；已经到头、不在列表里时为 null */
export function moveTarget(codes: readonly string[], code: string, action: ResourceMoveAction): number | null {
  const index = codes.indexOf(code);
  if (index === -1) {
    return null;
  }
  const to = { 'move-up': index - 1, 'move-down': index + 1, 'move-top': 0, 'move-bottom': codes.length - 1 }[action];
  return to < 0 || to >= codes.length || to === index ? null : to;
}

/** 把 from 上的一项移到 to，返回新数组 */
export function moveAt(codes: readonly string[], from: number, to: number): string[] {
  const next = [...codes];
  const [item] = next.splice(from, 1);
  if (item !== undefined) {
    next.splice(to, 0, item);
  }
  return next;
}

/** 按本地的顺序排列：本地没有的（刚调进来的）排在后面，本地有、已经不在的去掉 */
export function arrange<T extends { code: string }>(items: readonly T[], codes: readonly string[]): T[] {
  const byCode = new Map(items.map(item => [item.code, item]));
  const ordered = codes.flatMap(code => byCode.get(code) ?? []);
  const known = new Set(codes);
  return [...ordered, ...items.filter(item => !known.has(item.code))];
}
