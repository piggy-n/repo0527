// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { TableFieldMeta } from './api';
import { buildResultColumns, formatResultCell } from './resource-fields';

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
      { prop: 'tbmj', label: '图斑面积', important: true, enabled: true, named: true },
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
});
