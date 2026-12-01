// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { type Condition, conditionsText, layerSql, newCondition } from './conditions';
import { type ConditionField, NUMBER_OPERATORS, TEXT_OPERATORS } from './layer-fields';

const TYPE: ConditionField = {
  label: '类型',
  field: 'TYPE',
  type: 'multiple',
  options: [],
  initial: ['小学', '高级中学'],
  shown: true
};
const NAME: ConditionField = { label: '名称', field: 'NAME', type: 'input', operators: TEXT_OPERATORS };
const AREA: ConditionField = { label: '面积', field: 'CZCMJ', type: 'input', operators: NUMBER_OPERATORS };
const GRADE: ConditionField = { label: '等级', field: 'GRADE', type: 'single', options: [] };
const DATE: ConditionField = { label: '更新时间', field: 'GXSJ', type: 'datetime' };

const condition = (field: ConditionField, patch: Partial<Condition> = {}): Condition => ({
  ...newCondition(field, 1),
  ...patch
});

describe('newCondition', () => {
  it('多选取字段的初始值，输入框默认第一个运算符，连接默认 AND', () => {
    expect(newCondition(TYPE, 3)).toStrictEqual({
      key: 3,
      field: TYPE,
      value: ['小学', '高级中学'],
      operator: null,
      link: 'AND'
    });
    expect(newCondition(NAME, 4)).toMatchObject({ value: '', operator: 'LIKE' });
    expect(newCondition(GRADE, 5)).toMatchObject({ value: '', operator: null });
    expect(newCondition(DATE, 6)).toMatchObject({ value: '', operator: null });
  });
});

describe('conditionsText', () => {
  it('多选拼成 IN，单选、日期拼成等于，值里的单引号写两次', () => {
    expect(
      conditionsText([
        condition(TYPE),
        condition(GRADE, { value: "一'级" }),
        condition(DATE, { value: '2023-09-07', link: 'OR' })
      ])
    ).toBe("TYPE IN ('小学','高级中学') AND GRADE = '一''级' AND GXSJ = '2023-09-07'");
  });

  it('LIKE、NOT 按包含、不包含拼（ADR 0104），数值比较保留运算符', () => {
    expect(conditionsText([condition(NAME, { value: '小学' })])).toBe("NAME LIKE '%小学%'");
    expect(conditionsText([condition(NAME, { value: '小学', operator: 'NOT' })])).toBe("NAME NOT LIKE '%小学%'");
    expect(conditionsText([condition(AREA, { value: '100', operator: '>=' })])).toBe("CZCMJ >= '100'");
  });

  it('连接写在前一个条件上；没填的条件跳过，连接按剩下的条件拼', () => {
    const conditions = [
      condition(NAME, { value: '中学', link: 'OR' }),
      condition(GRADE, { value: '' }),
      condition(TYPE, { value: [] }),
      condition(AREA, { value: '10', operator: '>' })
    ];
    expect(conditionsText(conditions)).toBe("NAME LIKE '%中学%' OR CZCMJ > '10'");
    expect(conditionsText([condition(GRADE)])).toBe('');
  });
});

describe('layerSql', () => {
  it('只有这个图层的条件，范围不写在里面；没填的条件不写，都没填时没有 WHERE', () => {
    expect(layerSql('bgdc_dltb_2025', [condition(TYPE), condition(NAME, { value: '' })])).toBe(
      "SELECT * FROM bgdc_dltb_2025 WHERE TYPE IN ('小学','高级中学')"
    );
    expect(layerSql('bgdc_dltb_2025', [condition(NAME, { value: '' })])).toBe('SELECT * FROM bgdc_dltb_2025');
  });
});
