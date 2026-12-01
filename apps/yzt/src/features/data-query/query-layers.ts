import type { Condition } from './conditions';
import { layerCodeOf } from './resource-fields';

// 图层列表（ADR 0176 第 3、4 节）：一项是资源的一个年份，最上面的画在最上面、结果页签排在最前；都是纯函数，拥有者是 useQueryLayers

/** 图层列表里的一项 */
export interface QueryLayerEntry {
  /** 表名（资源代码_年份），也是列表里的身份 */
  readonly key: string;
  readonly code: string;
  readonly year: number;
  /** 勾着：显示在地图上，也是查询的对象 */
  readonly visible: boolean;
  readonly conditions: readonly Condition[];
}

/** 一个资源的年份加入了多少：没有、一部分、全部 */
export type YearSelection = 'none' | 'some' | 'all';

/** 工具栏的移动 */
export type MoveTarget = 'up' | 'down' | 'top' | 'bottom';

export function newEntry(code: string, year: number, conditions: readonly Condition[]): QueryLayerEntry {
  return { key: layerCodeOf(code, year), code, year, visible: true, conditions };
}

export function hasLayer(entries: readonly QueryLayerEntry[], code: string, year: number): boolean {
  const key = layerCodeOf(code, year);
  return entries.some(entry => entry.key === key);
}

/** 资源的这些年份加入了多少；资源没有年份时算没有 */
export function selectionOf(
  entries: readonly QueryLayerEntry[],
  code: string,
  years: readonly number[]
): YearSelection {
  const added = years.filter(year => hasLayer(entries, code, year)).length;
  if (added === 0) {
    return 'none';
  }
  return added === years.length ? 'all' : 'some';
}

/** 加入一批：已经在列表里的跳过，其余整批放在最上面，批内按给出的先后 */
export function withAdded(
  entries: readonly QueryLayerEntry[],
  added: readonly QueryLayerEntry[]
): readonly QueryLayerEntry[] {
  const existing = new Set(entries.map(entry => entry.key));
  const fresh = added.filter(entry => !existing.has(entry.key));
  return fresh.length === 0 ? entries : [...fresh, ...entries];
}

/** 移出一些项；都不在列表里时返回原来的数组 */
export function withRemoved(
  entries: readonly QueryLayerEntry[],
  keys: ReadonlySet<string>
): readonly QueryLayerEntry[] {
  const next = entries.filter(entry => !keys.has(entry.key));
  return next.length === entries.length ? entries : next;
}

/** 把一项挪到第 to 位；位置不变或超出范围时返回原来的数组 */
export function withMoved(entries: readonly QueryLayerEntry[], key: string, to: number): readonly QueryLayerEntry[] {
  const from = entries.findIndex(entry => entry.key === key);
  const entry = entries[from];
  if (entry === undefined || from === to || to < 0 || to >= entries.length) {
    return entries;
  }
  const rest = entries.filter((_, index) => index !== from);
  return [...rest.slice(0, to), entry, ...rest.slice(to)];
}

/** 工具栏的移动挪到第几位；已经到头、不在列表里时为 null */
export function moveIndex(entries: readonly QueryLayerEntry[], key: string, target: MoveTarget): number | null {
  const index = entries.findIndex(entry => entry.key === key);
  if (index === -1) {
    return null;
  }
  const last = entries.length - 1;
  const to = { up: index - 1, down: index + 1, top: 0, bottom: last }[target];
  return to === index || to < 0 || to > last ? null : to;
}

/** 改一项的显隐或条件；不在列表里时返回原来的数组 */
export function withUpdated(
  entries: readonly QueryLayerEntry[],
  key: string,
  patch: Partial<Pick<QueryLayerEntry, 'visible' | 'conditions'>>
): readonly QueryLayerEntry[] {
  if (!entries.some(entry => entry.key === key)) {
    return entries;
  }
  return entries.map(entry => (entry.key === key ? { ...entry, ...patch } : entry));
}
