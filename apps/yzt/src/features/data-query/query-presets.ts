import type { DrawnShape } from '@mx/map-tools';
import { z } from 'zod';
import { type FieldValue, hasValue, type ObjectConditions } from './conditions';
import { PROVINCE_NAME } from './result-layers';

/** 历史查询最多滚动保留 200 条，兼顾长期回溯与 IndexedDB 轻量读写 */
export const MAX_HISTORY_QUERIES = 200;

/** 常用方案上限（仅作安全防护，日常使用不受限） */
export const MAX_SAVED_PRESETS = 100;

/** 方案名称最大字符数 */
export const MAX_PRESET_NAME_LENGTH = 40;

/** 方案里记录的一个查询对象（不保存动态分配的颜色，回填时由列表重新分配） */
export interface PresetObject {
  readonly code: string;
  readonly year: number;
  readonly name: string;
  readonly checked: boolean;
  readonly conditions: ObjectConditions;
  readonly conditionCount: number;
}

/** 可持久化的查询范围：全省、行政区，或地图上绘制的框选/多边形（本地 SHP 二进制文件不持久化） */
export type PresetScope =
  | { readonly kind: 'province' }
  | { readonly kind: 'region'; readonly code: string; readonly label: string }
  | { readonly kind: 'shape'; readonly shape: DrawnShape };

/** 保存方案或记录历史所需的查询配置快照 */
export interface QueryPresetPayload {
  readonly objects: readonly PresetObject[];
  readonly currentKey: string | null;
  readonly scope: PresetScope;
}

/** 一条常用查询方案 */
export interface SavedQueryPreset extends QueryPresetPayload {
  readonly id: string;
  readonly name: string;
  readonly pinned: boolean;
}

/** 一条历史查询记录 */
export interface HistoryQueryRecord extends QueryPresetPayload {
  readonly id: string;
  readonly savedAt: number;
}

/** 写入 IndexedDB 的完整结构 */
export interface StoredQueryPresets {
  readonly saved: readonly SavedQueryPreset[];
  readonly history: readonly HistoryQueryRecord[];
}

/** 历史查询的时间筛选档位 */
export type HistoryTimeFilter = 'all' | 'today' | '7d' | '30d';

export const EMPTY_QUERY_PRESETS: StoredQueryPresets = { saved: [], history: [] };

const textItemSchema = z.object({
  operator: z.enum(['LIKE', 'NOT', 'EQ']),
  text: z.string()
});

const fieldValueSchema: z.ZodType<FieldValue> = z.discriminatedUnion('control', [
  z.object({ control: z.literal('INPUT'), items: z.array(textItemSchema), join: z.enum(['AND', 'OR']) }),
  z.object({ control: z.literal('SELECT'), values: z.array(z.string()) }),
  z.object({ control: z.literal('AREA'), min: z.number().nullable(), max: z.number().nullable() }),
  z.object({ control: z.literal('DATE'), range: z.tuple([z.string(), z.string()]).nullable() })
]);

const conditionsSchema: z.ZodType<ObjectConditions> = z.object({
  added: z.array(z.string()),
  values: z.record(z.string(), fieldValueSchema),
  match: z.enum(['AND', 'OR'])
});

const drawnShapeSchema: z.ZodType<DrawnShape> = z.object({
  kind: z.enum(['rectangle', 'polygon']),
  pixelSize: z.number().positive().nullable(),
  polygon: z.object({
    type: z.literal('Polygon'),
    coordinates: z.array(z.array(z.tuple([z.number(), z.number()])).min(4)).min(1)
  })
});

const presetScopeSchema: z.ZodType<PresetScope> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('province') }),
  z.object({ kind: z.literal('region'), code: z.string().min(1), label: z.string().min(1) }),
  z.object({ kind: z.literal('shape'), shape: drawnShapeSchema })
]);

const presetObjectSchema: z.ZodType<PresetObject> = z.object({
  code: z.string().min(1),
  year: z.number().int(),
  name: z.string().min(1),
  checked: z.boolean(),
  conditions: conditionsSchema,
  conditionCount: z.number().int().nonnegative()
});

const savedPresetSchema: z.ZodType<SavedQueryPreset> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  pinned: z.boolean(),
  objects: z.array(presetObjectSchema).min(1),
  currentKey: z.string().nullable(),
  scope: presetScopeSchema
});

const historyRecordSchema: z.ZodType<HistoryQueryRecord> = z.object({
  id: z.string().min(1),
  savedAt: z.number().nonnegative(),
  objects: z.array(presetObjectSchema).min(1),
  currentKey: z.string().nullable(),
  scope: presetScopeSchema
});

function tolerantListSchema<T>(itemSchema: z.ZodType<T>, max: number): z.ZodType<readonly T[]> {
  return z.array(z.unknown()).transform(items => {
    const valid: T[] = [];
    for (const item of items) {
      const parsed = itemSchema.safeParse(item);
      if (parsed.success) {
        valid.push(parsed.data);
        if (valid.length >= max) {
          break;
        }
      }
    }
    return valid;
  });
}

/** 读出 IndexedDB 时的校验规则：对每条记录逐项宽容校验，仅剔除单条非法项，避免单条异常导致整库作废 */
export const storedQueryPresetsSchema: z.ZodType<StoredQueryPresets> = z.object({
  saved: tolerantListSchema(savedPresetSchema, MAX_SAVED_PRESETS),
  history: tolerantListSchema(historyRecordSchema, MAX_HISTORY_QUERIES)
});

/** 将 ObjectConditions 拷贝为普通对象，避免 Vue 响应式代理进入 IndexedDB */
export function cloneConditions(conditions: ObjectConditions): ObjectConditions {
  const values: Record<string, FieldValue> = {};
  for (const [key, value] of Object.entries(conditions.values)) {
    switch (value.control) {
      case 'INPUT':
        values[key] = {
          control: 'INPUT',
          items: value.items.map(item => ({ operator: item.operator, text: item.text })),
          join: value.join
        };
        break;
      case 'SELECT':
        values[key] = { control: 'SELECT', values: [...value.values] };
        break;
      case 'AREA':
        values[key] = { control: 'AREA', min: value.min, max: value.max };
        break;
      case 'DATE':
        values[key] = { control: 'DATE', range: value.range ? [value.range[0], value.range[1]] : null };
        break;
    }
  }
  return { added: [...conditions.added], values, match: conditions.match };
}

/** 拷贝可持久化范围（脱除响应式代理） */
export function clonePresetScope(scope: PresetScope): PresetScope {
  if (scope.kind === 'province') {
    return { kind: 'province' };
  }
  if (scope.kind === 'region') {
    return { kind: 'region', code: scope.code, label: scope.label };
  }
  return {
    kind: 'shape',
    shape: {
      kind: scope.shape.kind,
      pixelSize: scope.shape.pixelSize,
      polygon: {
        type: 'Polygon',
        coordinates: scope.shape.polygon.coordinates.map(ring => ring.map(point => [point[0] ?? 0, point[1] ?? 0]))
      }
    }
  };
}

/** 拷贝方案快照（保证纯数据，可直接结构化克隆进 IndexedDB） */
export function clonePresetPayload(payload: QueryPresetPayload): QueryPresetPayload {
  return {
    objects: payload.objects.map(item => ({
      code: item.code,
      year: item.year,
      name: item.name,
      checked: item.checked,
      conditions: cloneConditions(item.conditions),
      conditionCount: item.conditionCount
    })),
    currentKey: payload.currentKey,
    scope: clonePresetScope(payload.scope)
  };
}

/** 统计单对象上已填写的属性条件条数（不依赖字段字典就绪） */
export function countFilledConditions(conditions: ObjectConditions): number {
  return Object.values(conditions.values).filter(hasValue).length;
}

/** 汇总方案或历史记录中全部对象的属性条件总条数 */
export function presetConditionCount(objects: readonly PresetObject[]): number {
  return objects.reduce((sum, item) => sum + item.conditionCount, 0);
}

/** 方案范围的简明展示文本 */
export function presetScopeText(scope: PresetScope): string {
  if (scope.kind === 'province') {
    return PROVINCE_NAME;
  }
  if (scope.kind === 'region') {
    return scope.label;
  }
  return scope.shape.kind === 'rectangle' ? '框选区域' : '多边形区域';
}

/** 为「保存为常用方案」生成默认名称（如 地类图斑 2025 · 南京市） */
export function defaultPresetName(objects: readonly PresetObject[], scope: PresetScope): string {
  const first = objects[0];
  const subject = first
    ? objects.length > 1
      ? `${first.name} ${first.year} 等 ${objects.length} 项`
      : `${first.name} ${first.year}`
    : '查询方案';
  const scopeLabel =
    scope.kind === 'region' ? (scope.label.split(' / ').at(-1)?.trim() || scope.label) : presetScopeText(scope);
  return `${subject} · ${scopeLabel}`.slice(0, MAX_PRESET_NAME_LENGTH);
}

/** 内容去重键：相同对象、条件与范围的历史记录不重复堆积，刷新到顶部 */
export function historyContentKey(payload: QueryPresetPayload): string {
  return JSON.stringify({
    objects: payload.objects.map(item => ({
      code: item.code,
      year: item.year,
      checked: item.checked,
      conditions: item.conditions
    })),
    scope:
      payload.scope.kind === 'shape'
        ? { kind: 'shape', shapeKind: payload.scope.shape.kind, coordinates: payload.scope.shape.polygon.coordinates }
        : payload.scope.kind === 'region'
          ? { kind: 'region', code: payload.scope.code }
          : { kind: 'province' }
  });
}

/** 规范化常用方案顺序：置顶项在前，非置顶项在后，各自保持原有顺序 */
export function normalizeSavedOrder(saved: readonly SavedQueryPreset[]): readonly SavedQueryPreset[] {
  const pinned = saved.filter(item => item.pinned);
  const unpinned = saved.filter(item => !item.pinned);
  return [...pinned, ...unpinned].slice(0, MAX_SAVED_PRESETS);
}

/** 新增常用方案：插在非置顶列表最前（序号 1），置顶项位置不受影响 */
export function withSavedPreset(
  saved: readonly SavedQueryPreset[],
  next: SavedQueryPreset
): readonly SavedQueryPreset[] {
  const pinned = saved.filter(item => item.pinned);
  const unpinned = saved.filter(item => !item.pinned);
  const combined = next.pinned ? [next, ...pinned, ...unpinned] : [...pinned, next, ...unpinned];
  return combined.slice(0, MAX_SAVED_PRESETS);
}

/** 切换常用方案置顶状态：置顶移至置顶区首位，取消置顶移至非置顶区首位 */
export function withPinnedToggled(saved: readonly SavedQueryPreset[], id: string): readonly SavedQueryPreset[] {
  const target = saved.find(item => item.id === id);
  if (!target) {
    return saved;
  }
  const rest = saved.filter(item => item.id !== id);
  const pinned = rest.filter(item => item.pinned);
  const unpinned = rest.filter(item => !item.pinned);
  if (target.pinned) {
    return [...pinned, { ...target, pinned: false }, ...unpinned];
  }
  return [{ ...target, pinned: true }, ...pinned, ...unpinned];
}

/** 重命名常用方案；空白名称不做改动 */
export function withRenamedPreset(
  saved: readonly SavedQueryPreset[],
  id: string,
  rawName: string
): readonly SavedQueryPreset[] {
  const name = rawName.trim().slice(0, MAX_PRESET_NAME_LENGTH);
  if (name === '') {
    return saved;
  }
  let changed = false;
  const next = saved.map(item => {
    if (item.id !== id || item.name === name) {
      return item;
    }
    changed = true;
    return { ...item, name };
  });
  return changed ? next : saved;
}

/** 按 ID 删除列表中的某一项 */
export function withRemovedById<T extends { readonly id: string }>(items: readonly T[], id: string): readonly T[] {
  const next = items.filter(item => item.id !== id);
  return next.length === items.length ? items : next;
}

/** 记录一条历史查询：相同内容去重并置顶刷新时间，超出上限时丢弃最早记录 */
export function withRecordedHistory(
  history: readonly HistoryQueryRecord[],
  record: HistoryQueryRecord
): readonly HistoryQueryRecord[] {
  const targetKey = historyContentKey(record);
  const deduped = history.filter(item => historyContentKey(item) !== targetKey);
  return [record, ...deduped].slice(0, MAX_HISTORY_QUERIES);
}

/** 将异步读取完成前内存里新增的方案与历史记录合并到库中旧数据之上，避免首屏竞态覆写清空历史 */
export function mergeStoredPresets(stored: StoredQueryPresets, pending: StoredQueryPresets): StoredQueryPresets {
  let saved = normalizeSavedOrder(stored.saved);
  const existingIds = new Set(saved.map(item => item.id));
  for (const item of [...pending.saved].toReversed()) {
    if (!existingIds.has(item.id)) {
      saved = withSavedPreset(saved, item);
      existingIds.add(item.id);
    }
  }
  let history: readonly HistoryQueryRecord[] = stored.history.slice(0, MAX_HISTORY_QUERIES);
  for (const item of [...pending.history].toReversed()) {
    history = withRecordedHistory(history, item);
  }
  return { saved, history };
}

/** 关键词检索：匹配方案名（若有）、范围文字以及各查询对象名称/年份/代码 */
export function matchesPresetKeyword(
  item: QueryPresetPayload & { readonly name?: string },
  keyword: string
): boolean {
  const trimmed = keyword.trim().toLowerCase();
  if (trimmed === '') {
    return true;
  }
  if (item.name && item.name.toLowerCase().includes(trimmed)) {
    return true;
  }
  if (presetScopeText(item.scope).toLowerCase().includes(trimmed)) {
    return true;
  }
  return item.objects.some(obj => `${obj.name} ${obj.year} ${obj.code}`.toLowerCase().includes(trimmed));
}

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 按时间范围过滤历史查询：今天按自然日 0 点起算，近 7/30 天按滚动窗口计算 */
export function matchesHistoryTime(savedAt: number, filter: HistoryTimeFilter, now = Date.now()): boolean {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'today') {
    return savedAt >= startOfDay(now);
  }
  const windowDays = filter === '7d' ? 7 : 30;
  return now - savedAt <= windowDays * DAY_MS;
}

const pad2 = (value: number) => String(value).padStart(2, '0');

/** 历史查询卡片头部的简洁相对/日期时间 */
export function formatHistoryTime(savedAt: number, now = Date.now()): string {
  const diff = now - savedAt;
  if (diff >= 0 && diff < MINUTE_MS) {
    return '刚刚';
  }
  if (diff >= 0 && diff < 60 * MINUTE_MS) {
    return `${Math.floor(diff / MINUTE_MS)} 分钟前`;
  }
  const date = new Date(savedAt);
  const todayStart = startOfDay(now);
  const timePart = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (savedAt >= todayStart && savedAt < todayStart + DAY_MS) {
    return `今天 ${timePart}`;
  }
  const nowDate = new Date(now);
  if (date.getFullYear() === nowDate.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${timePart}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 历史查询时间悬停提示用的完整时间戳 */
export function formatFullTimestamp(savedAt: number): string {
  const date = new Date(savedAt);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}
