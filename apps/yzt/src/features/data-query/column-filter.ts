import type { ResultColumn } from './resource-fields';

/** 结果表快捷列筛选预设：全部字段（默认）、重要字段、已启用字段、已命名字段 */
export type ColumnPreset = 'all' | 'important' | 'enabled' | 'named';

/** 一个查询结果对象的列显示过滤状态 */
export type ColumnFilter =
  | { readonly kind: 'preset'; readonly preset: ColumnPreset }
  | { readonly kind: 'custom'; readonly visible: ReadonlySet<string> };

export const DEFAULT_COLUMN_FILTER: ColumnFilter = Object.freeze({ kind: 'preset', preset: 'all' });

/** 快捷筛选按钮项 */
export interface ColumnPresetOption {
  readonly id: ColumnPreset;
  readonly label: string;
  readonly count: number;
}

/** 某个快捷预设命中的列 */
export function columnsForPreset(columns: readonly ResultColumn[], preset: ColumnPreset): ResultColumn[] {
  if (preset === 'all') {
    return [...columns];
  }
  if (preset === 'important') {
    return columns.filter(column => column.important);
  }
  if (preset === 'enabled') {
    return columns.filter(column => column.enabled);
  }
  return columns.filter(column => column.named);
}

/** 生成快捷筛选选项列表及各预设包含的列数 */
export function columnPresetOptions(columns: readonly ResultColumn[]): ColumnPresetOption[] {
  return [
    { id: 'all', label: '全部字段', count: columns.length },
    { id: 'important', label: '重要字段', count: columnsForPreset(columns, 'important').length },
    { id: 'enabled', label: '已启用字段', count: columnsForPreset(columns, 'enabled').length },
    { id: 'named', label: '已命名字段', count: columnsForPreset(columns, 'named').length }
  ];
}

const normalizeProp = (prop: string) => prop.toLowerCase();

const allColumnsSelected = (columns: readonly ResultColumn[], visibleLower: ReadonlySet<string>) =>
  columns.every(column => visibleLower.has(normalizeProp(column.prop)));

/** 根据当前过滤状态筛选实际可见的列（保持原列顺序，prop 按小写不区分大小写匹配） */
export function filterResultColumns(columns: readonly ResultColumn[], filter: ColumnFilter): ResultColumn[] {
  if (filter.kind === 'preset') {
    return columnsForPreset(columns, filter.preset);
  }
  const visible = new Set([...filter.visible].map(normalizeProp));
  return columns.filter(column => visible.has(normalizeProp(column.prop)));
}

/** 当前可见列的 prop 集合 */
export function visiblePropSet(columns: readonly ResultColumn[], filter: ColumnFilter): ReadonlySet<string> {
  return new Set(filterResultColumns(columns, filter).map(column => column.prop));
}

const visibleLowerSet = (columns: readonly ResultColumn[], filter: ColumnFilter) =>
  new Set(filterResultColumns(columns, filter).map(column => normalizeProp(column.prop)));

/** 勾选或取消勾选单个列；全部勾选时自动归并回默认全部预设 */
export function toggleColumn(
  columns: readonly ResultColumn[],
  filter: ColumnFilter,
  prop: string
): ColumnFilter {
  const next = visibleLowerSet(columns, filter);
  const key = normalizeProp(prop);
  if (!next.delete(key)) {
    next.add(key);
  }
  return allColumnsSelected(columns, next) ? DEFAULT_COLUMN_FILTER : { kind: 'custom', visible: next };
}

/** 全选候选列（默认全部列）；若全部列已选中则归并回默认预设 */
export function selectAllColumns(
  columns: readonly ResultColumn[],
  filter: ColumnFilter,
  targets: readonly ResultColumn[] = columns
): ColumnFilter {
  const next = visibleLowerSet(columns, filter);
  for (const column of targets) {
    next.add(normalizeProp(column.prop));
  }
  return allColumnsSelected(columns, next) ? DEFAULT_COLUMN_FILTER : { kind: 'custom', visible: next };
}

/** 反选候选列（默认全部列）；若全部列被选中则归并回默认预设 */
export function invertColumns(
  columns: readonly ResultColumn[],
  filter: ColumnFilter,
  targets: readonly ResultColumn[] = columns
): ColumnFilter {
  const next = visibleLowerSet(columns, filter);
  for (const column of targets) {
    const key = normalizeProp(column.prop);
    if (!next.delete(key)) {
      next.add(key);
    }
  }
  return allColumnsSelected(columns, next) ? DEFAULT_COLUMN_FILTER : { kind: 'custom', visible: next };
}
