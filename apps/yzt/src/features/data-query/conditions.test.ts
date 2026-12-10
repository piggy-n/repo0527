// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { AttributeField } from './api';
import {
  addableFields,
  conditionsSql,
  EMPTY_CONDITIONS,
  expressionLines,
  fieldSql,
  type FieldValue,
  type Join,
  leafCodes,
  type ObjectConditions,
  quoteValue,
  shownFields,
  summaryText,
  type TextOperator,
  valueOf,
  withField,
  withMatch,
  withoutField,
  withValue
} from './conditions';

const LAND: AttributeField = {
  code: 'DLBM',
  name: '地类编码',
  control: 'SELECT',
  important: true,
  options: [
    {
      code: '01',
      name: '耕地',
      children: [
        { code: '0101', name: '水田', children: [] },
        { code: '0103', name: '旱地', children: [] }
      ]
    },
    { code: '0201', name: '果园', children: [] }
  ]
};
const UNIT: AttributeField = { code: 'ZLDWMC', name: '坐落单位名称', control: 'INPUT', important: false, options: [] };
const AREA: AttributeField = { code: 'TBMJ', name: '图斑面积', control: 'AREA', important: false, options: [] };
const DATE: AttributeField = { code: 'GXSJ', name: '更新时间', control: 'DATE', important: false, options: [] };
const FIELDS = [LAND, UNIT, AREA, DATE];

const input = (join: Join, ...items: [TextOperator, string][]): FieldValue => ({
  control: 'INPUT',
  items: items.map(([operator, text]) => ({ operator, text })),
  join
});

describe('字段的 SQL', () => {
  it('输入框：包含、不包含、等于；几项加括号，按或 / 且连；没填的项跳过；单引号写两次', () => {
    expect(fieldSql('NAME', input('OR', ['LIKE', ' 新桥 ']))).toBe("NAME LIKE '%新桥%'");
    expect(fieldSql('NAME', input('AND', ['NOT', '湖熟'], ['EQ', "O'K"], ['LIKE', ' ']))).toBe(
      "(NAME NOT LIKE '%湖熟%' AND NAME = 'O''K')"
    );
    expect(fieldSql('NAME', input('OR', ['LIKE', '']))).toBe('');
  });

  it('选择框是 IN，面积是最小、最大，日期的结束日包含当天', () => {
    expect(fieldSql('DLBM', { control: 'SELECT', values: ['0101', '0103'] })).toBe("DLBM IN ('0101','0103')");
    expect(fieldSql('TBMJ', { control: 'AREA', min: 10, max: null })).toBe('TBMJ >= 10');
    expect(fieldSql('TBMJ', { control: 'AREA', min: 10, max: 20.5 })).toBe('(TBMJ >= 10 AND TBMJ <= 20.5)');
    expect(fieldSql('GXSJ', { control: 'DATE', range: ['2024-01-01', '2024-12-31'] })).toBe(
      "(GXSJ >= '2024-01-01' AND GXSJ < '2025-01-01')"
    );
    expect(quoteValue("a'b")).toBe("'a''b'");
  });

  it('字段之间全部满足用 AND，任一满足用 OR 并整体加括号；控件变了的值不算', () => {
    let conditions: ObjectConditions = withValue(EMPTY_CONDITIONS, 'DLBM', { control: 'SELECT', values: ['0201'] });
    conditions = withValue(conditions, 'ZLDWMC', input('OR', ['LIKE', '新桥'], ['LIKE', '湖熟']));
    expect(conditionsSql(FIELDS, conditions)).toBe(
      "DLBM IN ('0201') AND (ZLDWMC LIKE '%新桥%' OR ZLDWMC LIKE '%湖熟%')"
    );
    expect(conditionsSql(FIELDS, withMatch(conditions, 'OR'))).toBe(
      "(DLBM IN ('0201') OR (ZLDWMC LIKE '%新桥%' OR ZLDWMC LIKE '%湖熟%'))"
    );

    const changed: AttributeField = { ...UNIT, control: 'SELECT' };
    expect(conditionsSql([LAND, changed], conditions)).toBe("DLBM IN ('0201')");
    expect(valueOf(conditions, changed)).toStrictEqual({ control: 'SELECT', values: [] });
  });
});

describe('表单里的字段', () => {
  it('默认一个也不列（重要的也要加），加上的按字段顺序列出；移出时值一起清掉', () => {
    expect(shownFields(FIELDS, EMPTY_CONDITIONS)).toStrictEqual([]);
    expect(addableFields(FIELDS, EMPTY_CONDITIONS)).toStrictEqual(FIELDS);
    const added = withField(withField(EMPTY_CONDITIONS, 'TBMJ'), 'DLBM');
    expect(shownFields(FIELDS, added)).toStrictEqual([LAND, AREA]);
    expect(addableFields(FIELDS, added)).toStrictEqual([UNIT, DATE]);
    expect(withoutField(added, 'DLBM')).toStrictEqual(withField(EMPTY_CONDITIONS, 'TBMJ'));

    const filled = withValue(added, 'TBMJ', { control: 'AREA', min: 1, max: null });
    expect(withoutField(filled, 'TBMJ')).toStrictEqual(withField(EMPTY_CONDITIONS, 'DLBM'));
  });

  it('选了一组时换成组里的末级项', () => {
    expect(leafCodes(LAND.options, ['01', '0101', '0201'])).toStrictEqual(['0101', '0103', '0201']);
  });
});

describe('摘要和条件表达式', () => {
  it('摘要短写，选择框显示名称', () => {
    expect(summaryText(LAND, { control: 'SELECT', values: ['0101', '0103'] })).toBe('水田 等2项');
    expect(summaryText(UNIT, input('AND', ['LIKE', '新桥'], ['NOT', '湖熟']))).toBe('包含"新桥" 且 不包含"湖熟"');
    expect(summaryText(AREA, { control: 'AREA', min: null, max: 5 })).toBe('≤5');
  });

  it('范围在最前；任一满足时字段整体加括号，输入框几项也加括号', () => {
    let conditions = withValue(EMPTY_CONDITIONS, 'DLBM', { control: 'SELECT', values: ['0101'] });
    conditions = withValue(conditions, 'ZLDWMC', input('OR', ['LIKE', '新桥'], ['LIKE', '湖熟']));
    expect(expressionLines('南京市', FIELDS, conditions)).toStrictEqual([
      { join: '', text: '范围 南京市' },
      { join: '且', text: '地类编码 属于 水田' },
      { join: '且', text: '( 坐落单位名称 包含 "新桥" 或 坐落单位名称 包含 "湖熟" )' }
    ]);
    expect(expressionLines('全省', FIELDS, withMatch(conditions, 'OR'))).toStrictEqual([
      { join: '', text: '范围 全省' },
      { join: '且', text: '(', bracket: true },
      { join: '', text: '地类编码 属于 水田', indent: true },
      { join: '或', text: '( 坐落单位名称 包含 "新桥" 或 坐落单位名称 包含 "湖熟" )', indent: true },
      { join: '', text: ')', bracket: true }
    ]);
  });
});
