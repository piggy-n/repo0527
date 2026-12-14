// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  columnPresetOptions,
  DEFAULT_COLUMN_FILTER,
  filterResultColumns,
  invertColumns,
  selectAllColumns,
  toggleColumn
} from './column-filter';
import type { ResultColumn } from './resource-fields';

const COLUMNS: readonly ResultColumn[] = [
  { prop: 'dlbm', label: '地类编码', important: true, enabled: true, named: true },
  { prop: 'tbmj', label: '图斑面积', important: true, enabled: true, named: true },
  { prop: 'gxsj', label: '更新时间', important: false, enabled: true, named: true },
  { prop: 'bsm', label: '标识码', important: false, enabled: false, named: true },
  { prop: 'wybm', label: 'wybm', important: false, enabled: false, named: false }
];

describe('column-filter', () => {
  it('默认全部字段；快捷筛选支持全部、重要、已启用、已命名并统计数量', () => {
    expect(columnPresetOptions(COLUMNS)).toStrictEqual([
      { id: 'all', label: '全部字段', count: 5 },
      { id: 'important', label: '重要字段', count: 2 },
      { id: 'enabled', label: '已启用字段', count: 3 },
      { id: 'named', label: '已命名字段', count: 4 }
    ]);
    expect(filterResultColumns(COLUMNS, DEFAULT_COLUMN_FILTER).map(c => c.prop)).toStrictEqual([
      'dlbm',
      'tbmj',
      'gxsj',
      'bsm',
      'wybm'
    ]);
    expect(filterResultColumns(COLUMNS, { kind: 'preset', preset: 'important' }).map(c => c.prop)).toStrictEqual([
      'dlbm',
      'tbmj'
    ]);
    expect(filterResultColumns(COLUMNS, { kind: 'preset', preset: 'enabled' }).map(c => c.prop)).toStrictEqual([
      'dlbm',
      'tbmj',
      'gxsj'
    ]);
    expect(filterResultColumns(COLUMNS, { kind: 'preset', preset: 'named' }).map(c => c.prop)).toStrictEqual([
      'dlbm',
      'tbmj',
      'gxsj',
      'bsm'
    ]);
  });

  it('单列勾选/取消勾选、全选、反选均实时生效，全部勾选时归并回默认全部预设', () => {
    const afterUncheck = toggleColumn(COLUMNS, DEFAULT_COLUMN_FILTER, 'wybm');
    expect(afterUncheck.kind).toBe('custom');
    expect(filterResultColumns(COLUMNS, afterUncheck).map(c => c.prop)).toStrictEqual(['dlbm', 'tbmj', 'gxsj', 'bsm']);

    // 再次勾回最后一项后归并回默认预设 'all'
    expect(toggleColumn(COLUMNS, afterUncheck, 'wybm')).toBe(DEFAULT_COLUMN_FILTER);

    // 从重要字段反选：得到其余 3 列
    const inverted = invertColumns(COLUMNS, { kind: 'preset', preset: 'important' });
    expect(filterResultColumns(COLUMNS, inverted).map(c => c.prop)).toStrictEqual(['gxsj', 'bsm', 'wybm']);

    // 搜索子集内的全选与反选只影响目标子集
    const subset = COLUMNS.slice(0, 2);
    const allSubset = selectAllColumns(COLUMNS, inverted, subset);
    expect(allSubset).toBe(DEFAULT_COLUMN_FILTER);

    const invertSubset = invertColumns(COLUMNS, DEFAULT_COLUMN_FILTER, subset);
    expect(filterResultColumns(COLUMNS, invertSubset).map(c => c.prop)).toStrictEqual(['gxsj', 'bsm', 'wybm']);
  });

  it('自定义列过滤对 prop 大小写不敏感：大小写列定义切换时不会全部误隐藏', () => {
    const upperColumns: readonly ResultColumn[] = COLUMNS.map(column => ({
      ...column,
      prop: column.prop.toUpperCase()
    }));
    const customFromLower = toggleColumn(COLUMNS, DEFAULT_COLUMN_FILTER, 'wybm');
    expect(filterResultColumns(upperColumns, customFromLower).map(c => c.prop)).toStrictEqual([
      'DLBM',
      'TBMJ',
      'GXSJ',
      'BSM'
    ]);

    const customFromUpper = toggleColumn(upperColumns, DEFAULT_COLUMN_FILTER, 'WYBM');
    expect(filterResultColumns(COLUMNS, customFromUpper).map(c => c.prop)).toStrictEqual([
      'dlbm',
      'tbmj',
      'gxsj',
      'bsm'
    ]);

    // 即使外部直接传入含大写键的自定义集合，同样可正确匹配小写列
    expect(
      filterResultColumns(COLUMNS, { kind: 'custom', visible: new Set(['DLBM', 'TBMJ']) }).map(c => c.prop)
    ).toStrictEqual(['dlbm', 'tbmj']);
  });
});
