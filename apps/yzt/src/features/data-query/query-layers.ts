import { EMPTY_CONDITIONS, type ObjectConditions } from './conditions';
import { layerCodeOf } from './resource-fields';

// 查询对象的列表：一项是资源的一个年份，最上面的画在最上面；都是纯函数，拥有者是 useQueryLayers

/** 查询对象 */
export interface QueryLayerEntry {
  /** 表名（资源代码_年份），也是列表里的身份 */
  readonly key: string;
  readonly code: string;
  readonly year: number;
  /** 勾着的才画预览、参与查询；加入时勾上 */
  readonly checked: boolean;
  readonly conditions: ObjectConditions;
}

/** 一个资源的年份加入了多少：没有、一部分、全部 */
export type YearSelection = 'none' | 'some' | 'all';

export function newEntry(code: string, year: number): QueryLayerEntry {
  return { key: layerCodeOf(code, year), code, year, checked: true, conditions: EMPTY_CONDITIONS };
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

/** 改一项的条件；不在列表里或没变时返回原来的数组 */
export function withConditions(
  entries: readonly QueryLayerEntry[],
  key: string,
  conditions: ObjectConditions
): readonly QueryLayerEntry[] {
  const target = entries.find(entry => entry.key === key);
  if (!target || target.conditions === conditions) {
    return entries;
  }
  return entries.map(entry => (entry.key === key ? { ...entry, conditions } : entry));
}

/** 勾上或取消一项；不在列表里或没变时返回原来的数组 */
export function withChecked(
  entries: readonly QueryLayerEntry[],
  key: string,
  checked: boolean
): readonly QueryLayerEntry[] {
  const target = entries.find(entry => entry.key === key);
  if (!target || target.checked === checked) {
    return entries;
  }
  return entries.map(entry => (entry.key === key ? { ...entry, checked } : entry));
}
