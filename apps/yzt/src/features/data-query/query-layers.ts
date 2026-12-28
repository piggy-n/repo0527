import { EMPTY_CONDITIONS, type ObjectConditions } from './conditions';
import { layerCodeOf } from './resource-fields';
import { nextResultColor, RESULT_COLORS } from './result-layers';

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
  /** 结果在地图上、页签上的颜色：加入时分配，调顺序不变 */
  readonly color: string;
}

/** 一个资源的年份加入了多少：没有、一部分、全部 */
export type YearSelection = 'none' | 'some' | 'all';

/** 新的查询对象；颜色由 withAdded 加入列表时分配 */
export function newEntry(code: string, year: number): QueryLayerEntry {
  const key = layerCodeOf(code, year);
  return { key, code, year, checked: true, conditions: EMPTY_CONDITIONS, color: RESULT_COLORS[0] };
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

/** 加入一批：已经在列表里的跳过，其余整批放在最上面，批内按给出的先后；按批内先后各分一种没用过的颜色 */
export function withAdded(
  entries: readonly QueryLayerEntry[],
  added: readonly QueryLayerEntry[]
): readonly QueryLayerEntry[] {
  const existing = new Set(entries.map(entry => entry.key));
  const used = entries.map(entry => entry.color);
  const fresh: QueryLayerEntry[] = [];
  for (const entry of added.filter(item => !existing.has(item.key))) {
    const color = nextResultColor(used);
    used.push(color);
    fresh.push({ ...entry, color });
  }
  return fresh.length === 0 ? entries : [...fresh, ...entries];
}

/** 整批替换为方案中的对象：仍在结果中的对象保留原配色，其余对象按先后分配未占用颜色 */
export function withReplaced(
  items: readonly QueryLayerEntry[],
  preservedColors?: ReadonlyMap<string, string>
): readonly QueryLayerEntry[] {
  const unique: QueryLayerEntry[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!seen.has(item.key)) {
      seen.add(item.key);
      unique.push(item);
    }
  }
  // 先预留保留对象的配色，避免排在前面的新对象抢占同色
  const used: string[] = [];
  for (const item of unique) {
    const kept = preservedColors?.get(item.key);
    if (kept !== undefined) {
      used.push(kept);
    }
  }
  const next: QueryLayerEntry[] = [];
  for (const item of unique) {
    const kept = preservedColors?.get(item.key);
    if (kept !== undefined) {
      next.push({ ...item, color: kept });
      continue;
    }
    const color = nextResultColor(used);
    used.push(color);
    next.push({ ...item, color });
  }
  return next;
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
