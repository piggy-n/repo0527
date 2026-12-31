// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { AttributeField } from './api';
import {
  addableFields,
  conditionClauses,
  conditionsSql,
  EMPTY_CONDITIONS,
  fieldSql,
  fieldTokens,
  type FieldValue,
  hasFilledCondition,
  invalidConditionReason,
  type Join,
  type ObjectConditions,
  quoteValue,
  sentenceHead,
  sentenceText,
  shownFields,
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

// 一个字段的条件写成的文字
const text = (field: AttributeField, value: FieldValue) =>
  sentenceText([], [{ join: '', tokens: fieldTokens(field, value) }]);

describe('字段的 SQL', () => {
  it('输入框：包含、不包含、等于；几项加括号，按或 / 且连；没填的项跳过；单引号写两次，LIKE 转义通配符', () => {
    expect(fieldSql('NAME', input('OR', ['LIKE', ' 新桥 ']))).toBe("NAME LIKE '%新桥%'");
    expect(fieldSql('NAME', input('AND', ['NOT', '湖熟'], ['EQ', "O'K"], ['LIKE', ' ']))).toBe(
      "(NAME NOT LIKE '%湖熟%' AND NAME = 'O''K')"
    );
    expect(fieldSql('NAME', input('AND', ['LIKE', '50%_\\a'], ['EQ', '50%_\\a']))).toBe(
      "(NAME LIKE '%50\\%\\_\\\\a%' AND NAME = '50%_\\a')"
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
    // 非法日期字符串不抛异常，避免在 computed 中触发错误
    expect(fieldSql('GXSJ', { control: 'DATE', range: ['2024-01-01', 'invalid'] })).toBe(
      "(GXSJ >= '2024-01-01' AND GXSJ < 'invalid')"
    );
    expect(quoteValue("a'b")).toBe("'a''b'");
  });

  it('面积区间校验最小值不能大于最大值；hasFilledCondition 不依赖字段列表', () => {
    const inverted = withValue(EMPTY_CONDITIONS, 'TBMJ', { control: 'AREA', min: 500, max: 100 });
    expect(invalidConditionReason(FIELDS, inverted)).toBe('图斑面积的最小值不能大于最大值');
    expect(invalidConditionReason(FIELDS, withValue(EMPTY_CONDITIONS, 'TBMJ', { control: 'AREA', min: 100, max: 500 }))).toBeNull();
    expect(invalidConditionReason(FIELDS, withValue(EMPTY_CONDITIONS, 'TBMJ', { control: 'AREA', min: 100, max: null }))).toBeNull();
    expect(hasFilledCondition(EMPTY_CONDITIONS)).toBe(false);
    expect(hasFilledCondition(inverted)).toBe(true);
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
  it('默认一个也不列（重要的也要加），加上的按加上的先后列出，条件也按这个顺序；移出时值一起清掉', () => {
    expect(shownFields(FIELDS, EMPTY_CONDITIONS)).toStrictEqual([]);
    expect(addableFields(FIELDS, EMPTY_CONDITIONS)).toStrictEqual(FIELDS);
    const added = withField(withField(EMPTY_CONDITIONS, 'TBMJ'), 'DLBM');
    expect(shownFields(FIELDS, added)).toStrictEqual([AREA, LAND]);
    expect(addableFields(FIELDS, added)).toStrictEqual([UNIT, DATE]);
    expect(withoutField(added, 'DLBM')).toStrictEqual(withField(EMPTY_CONDITIONS, 'TBMJ'));

    const filled = withValue(added, 'TBMJ', { control: 'AREA', min: 1, max: null });
    expect(conditionsSql(FIELDS, withValue(filled, 'DLBM', { control: 'SELECT', values: ['0101'] }))).toBe(
      "TBMJ >= 1 AND DLBM IN ('0101')"
    );
    expect(withoutField(filled, 'TBMJ')).toStrictEqual(withField(EMPTY_CONDITIONS, 'DLBM'));
  });
});

describe('查询条件的中文', () => {
  it('运算符、字段名、取值分开；选择框写名称，多于三项写等 N 项；面积和日期写介于、不小于、不大于', () => {
    expect(fieldTokens(LAND, { control: 'SELECT', values: ['0101'] })).toStrictEqual([
      { kind: 'field', text: '地类编码', field: 'DLBM' },
      { kind: 'operator', text: '属于' },
      { kind: 'value', text: '水田' }
    ]);
    expect(text(LAND, { control: 'SELECT', values: ['0101', '0103', '0201', 'X'] })).toBe('地类编码 属于 水田、旱地、果园 等4项');
    expect(text(AREA, { control: 'AREA', min: null, max: 5 })).toBe('图斑面积 不大于 5');
    expect(text(AREA, { control: 'AREA', min: 1, max: null })).toBe('图斑面积 不小于 1');
    expect(text(DATE, { control: 'DATE', range: ['2024-01-01', '2024-12-31'] })).toBe(
      '更新时间 介于 2024-01-01 ~ 2024-12-31'
    );
    expect(text(UNIT, input('AND', ['LIKE', '新桥'], ['NOT', '湖熟']))).toBe('坐落单位名称（包含 "新桥" 且 不包含 "湖熟"）');
  });

  it('整句：查询 范围 对象 数据，且满足 / 满足任一，条件之间写且 / 或；没有对象时从范围写起，没有条件时不接满足', () => {
    let conditions = withValue(EMPTY_CONDITIONS, 'DLBM', { control: 'SELECT', values: ['0101'] });
    conditions = withValue(conditions, 'ZLDWMC', input('OR', ['LIKE', '新桥']));
    const clauses = conditionClauses(FIELDS, conditions);
    expect(clauses.map(item => ({ field: item.field, control: item.control, valueText: item.valueText }))).toStrictEqual([
      { field: 'DLBM', control: 'SELECT', valueText: '水田' },
      { field: 'ZLDWMC', control: 'INPUT', valueText: '包含 "新桥"' }
    ]);
    const subject = { name: '地类图斑', year: 2022 };
    expect(sentenceText(sentenceHead('江苏省', clauses, 'AND', subject), clauses)).toBe(
      '查询 江苏省 范围内 2022年 地类图斑 数据，且满足：地类编码 属于 水田 且 坐落单位名称 包含 "新桥"'
    );
    const any = conditionClauses(FIELDS, withMatch(conditions, 'OR'));
    expect(sentenceText(sentenceHead('南京市', any, 'OR'), any)).toBe(
      '南京市 范围内，满足任一：地类编码 属于 水田 或 坐落单位名称 包含 "新桥"'
    );
    expect(sentenceText(sentenceHead('江苏省', [], 'AND', subject), [])).toBe('查询 江苏省 范围内 2022年 地类图斑 数据');
  });
});
