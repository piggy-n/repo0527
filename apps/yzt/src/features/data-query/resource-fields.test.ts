// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { TableFieldMeta } from './api';
import { buildResultColumns, formatResultCell, formatResultCellDetail, sortResultRows } from './resource-fields';

describe('buildResultColumns 与 formatResultCell', () => {
  const META: readonly TableFieldMeta[] = [
    { code: 'DLBM', name: '地类编码', important: true, enabled: true },
    { code: 'TBMJ', name: '图斑面积', important: true, enabled: true },
    { code: 'BSM', name: '标识码', important: false, enabled: false },
    { code: 'WYBM', name: null, important: false, enabled: false },
    { code: 'GXSJ', name: '更新时间', important: false, enabled: true }
  ];

  it('有记录时按 attribute-dict 顺序排列实际存在的列，名称优先、无名称与未配置列展示字段代码，排除 guid/region_code/几何', () => {
    const row = {
      guid: '0000007508924045a3420bf70c036cbb',
      region_code: '320321',
      geom: '{"type":"Point"}',
      wybm: 'w1',
      bsm: '3201',
      extra_field: '扩展',
      tbmj: 155.19,
      dlbm: '旱地'
    };
    // GXSJ 不在 rows 中不出现；WYBM 无配置名回退字段代码 wybm；未配置的 extra_field 接在末尾
    expect(buildResultColumns(META, [row])).toStrictEqual([
      { prop: 'dlbm', label: '地类编码', important: true, enabled: true, named: true },
      { prop: 'tbmj', label: '图斑面积', important: true, enabled: true, named: true, numeric: true },
      { prop: 'bsm', label: '标识码', important: false, enabled: false, named: true },
      { prop: 'wybm', label: 'wybm', important: false, enabled: false, named: false },
      { prop: 'extra_field', label: 'extra_field', important: false, enabled: false, named: false }
    ]);
  });

  it('遍历当页全部记录收集键并集：首行缺少的可空字段在后续行出现时不会漏列', () => {
    const first = { guid: 'g1', dlbm: '水田' };
    const second = { guid: 'g2', dlbm: '旱地', gxsj: '2024-01-01', extra_note: '补录' };
    expect(buildResultColumns(META, [first, second]).map(column => column.prop)).toStrictEqual([
      'dlbm',
      'gxsj',
      'extra_note'
    ]);
  });

  it('attribute-dict 为空时按记录全量键展示字段代码并隐藏系统与几何字段', () => {
    const row = { guid: 'a', region_code: '3201', the_geom: '', cc: '08H2', name: '学校' };
    expect(buildResultColumns([], [row])).toStrictEqual([
      { prop: 'cc', label: 'cc', important: false, enabled: false, named: false },
      { prop: 'name', label: 'name', important: false, enabled: false, named: false }
    ]);
  });

  it('查询结果为空（无样本行）时回退展示 attribute-dict 配置的列，prop 统一小写与分页记录键一致', () => {
    expect(buildResultColumns(META, undefined)).toStrictEqual([
      { prop: 'dlbm', label: '地类编码', important: true, enabled: true, named: true },
      { prop: 'tbmj', label: '图斑面积', important: true, enabled: true, named: true },
      { prop: 'bsm', label: '标识码', important: false, enabled: false, named: true },
      { prop: 'wybm', label: 'wybm', important: false, enabled: false, named: false },
      { prop: 'gxsj', label: '更新时间', important: false, enabled: true, named: true }
    ]);
  });

  it('空值与 -9999 / -999 占位值格式化为空串，交由全局表格空值样式显示 "-"；0 与常规文本原样保留', () => {
    expect(formatResultCell(null)).toBe('');
    expect(formatResultCell(undefined)).toBe('');
    expect(formatResultCell('')).toBe('');
    expect(formatResultCell(-9999)).toBe('');
    expect(formatResultCell('-9999')).toBe('');
    expect(formatResultCell(-999)).toBe('');
    expect(formatResultCell(0)).toBe('0');
    expect(formatResultCell(155.19)).toBe('155.19');
    expect(formatResultCell('旱地')).toBe('旱地');
  });

  it('数值列识别排除年份、编码、标识码及混合类型列；仅整理改写过的数值返回 rawTooltip', () => {
    const meta: readonly TableFieldMeta[] = [
      { code: 'TBMJ', name: '图斑面积', important: true, enabled: true },
      { code: 'KCXS', name: '扣除地类系数', important: false, enabled: true },
      { code: 'SJNF', name: '数据年份', important: false, enabled: true },
      { code: 'TBBH', name: '图斑编号', important: false, enabled: true },
      { code: 'DLBM', name: '地类编码', important: true, enabled: true },
      { code: 'MIXED', name: '混合列', important: false, enabled: true }
    ];
    const rows = [
      { tbmj: 17568.40125, kcxs: 0.0125, sjnf: 2025, tbbh: 21401158, dlbm: 101, mixed: 12 },
      { tbmj: -9999, kcxs: 0, sjnf: 2025, tbbh: 21401159, dlbm: 103, mixed: '文本' }
    ];
    const cols = buildResultColumns(meta, rows);
    expect(cols.filter(col => col.numeric).map(col => col.prop)).toStrictEqual(['tbmj', 'kcxs']);

    // 未被改写的数值不附带 rawTooltip
    expect(formatResultCellDetail(0, true)).toStrictEqual({ text: '0' });
    expect(formatResultCellDetail(-0, true)).toStrictEqual({ text: '0' });
    expect(formatResultCellDetail(155.19, true)).toStrictEqual({ text: '155.19' });
    expect(formatResultCellDetail(0.0125, true)).toStrictEqual({ text: '0.0125' });
    expect(formatResultCellDetail(0.000012, true)).toStrictEqual({ text: '0.000012' });
    expect(formatResultCellDetail(-9999, true)).toStrictEqual({ text: '' });

    // 经千分位或小数位整理的数值返回完整原始值
    expect(formatResultCellDetail(17568.40125, true)).toStrictEqual({
      text: '17,568.4013',
      rawTooltip: '17568.40125'
    });
    expect(formatResultCellDetail(128904.63, true)).toStrictEqual({
      text: '128,904.63',
      rawTooltip: '128904.63'
    });
    expect(formatResultCellDetail(12.3456789, true)).toStrictEqual({
      text: '12.3457',
      rawTooltip: '12.3456789'
    });
  });

  it('sortResultRows 按数值或中文顺序排序，空值与 -9999/-999 始终置底', () => {
    const rows = [
      { id: 'empty', name: '', area: -9999 },
      { id: 'c', name: '林地', area: 120 },
      { id: 'a', name: '耕地', area: 5.5 },
      { id: 'null', name: null, area: null },
      { id: 'b', name: '草地', area: 30 }
    ];

    expect(sortResultRows(rows, null)).toBe(rows);
    expect(sortResultRows(rows, { prop: 'area', order: 'ascending' }).map(r => r.id)).toStrictEqual([
      'a',
      'b',
      'c',
      'empty',
      'null'
    ]);
    expect(sortResultRows(rows, { prop: 'area', order: 'descending' }).map(r => r.id)).toStrictEqual([
      'c',
      'b',
      'a',
      'empty',
      'null'
    ]);
    // 文本列升序、降序均将空值排在末尾
    const textAsc = sortResultRows(rows, { prop: 'name', order: 'ascending' }).map(r => r.id);
    expect(textAsc.slice(-2)).toStrictEqual(['empty', 'null']);
    const textDesc = sortResultRows(rows, { prop: 'name', order: 'descending' }).map(r => r.id);
    expect(textDesc.slice(-2)).toStrictEqual(['empty', 'null']);
    expect(textDesc.slice(0, 3)).toStrictEqual(textAsc.slice(0, 3).toReversed());
  });
});
