import type { ConditionField, InputOperator } from './layer-fields';

/** 条件之间的连接：写在前一个条件上，连接它和下一个（同旧页面） */
export type LinkType = 'AND' | 'OR';

/** 属性查询表单里的一个条件；多选的值是数组，其余是字符串，空字符串、空数组表示没填 */
export interface Condition {
  /** 列表里的身份：同一个字段删掉再加回来是新的条件 */
  readonly key: number;
  readonly field: ConditionField;
  readonly value: string | readonly string[];
  /** 输入框的运算符；其余类型为 null */
  readonly operator: InputOperator | null;
  readonly link: LinkType;
}

/** 新加的条件：值取字段的初始值，输入框默认第一个运算符 */
export function newCondition(field: ConditionField, key: number): Condition {
  const condition: Condition = { key, field, value: '', operator: null, link: 'AND' };
  if (field.type === 'multiple') {
    return { ...condition, value: field.initial ?? [] };
  }
  if (field.type === 'single') {
    return { ...condition, value: field.initial ?? '' };
  }
  return field.type === 'input' ? { ...condition, operator: field.operators[0] ?? null } : condition;
}

/** SQL 里的字符串：单引号写两次 */
export function quoteValue(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function isFilled({ value }: Condition): boolean {
  return typeof value === 'string' ? value !== '' : value.length > 0;
}

// 一个条件的表达式；LIKE、NOT 按包含、不包含拼（旧页面的 LIKE 不加通配符、NOT 拼出的 SQL 不合法，ADR 0104）
function expression({ field, value, operator }: Condition): string {
  if (typeof value !== 'string') {
    return `${field.field} IN (${value.map(quoteValue).join(',')})`;
  }
  if (operator === 'LIKE') {
    return `${field.field} LIKE ${quoteValue(`%${value}%`)}`;
  }
  if (operator === 'NOT') {
    return `${field.field} NOT LIKE ${quoteValue(`%${value}%`)}`;
  }
  return `${field.field} ${operator ?? '='} ${quoteValue(value)}`;
}

/** 接口的 conditions 参数：没填的条件跳过，其余按各自的连接拼起来；都没填时为空字符串 */
export function conditionsText(conditions: readonly Condition[]): string {
  const filled = conditions.filter(isFilled);
  return filled
    .map((condition, index) => {
      const text = expression(condition);
      return index < filled.length - 1 ? `${text} ${condition.link} ` : text;
    })
    .join('');
}

/** 图层的筛选条件里显示的 SQL：只有这个图层的条件，范围（全省、行政区、画的范围）不写在里面（ADR 0176） */
export function layerSql(table: string, conditions: readonly Condition[]): string {
  const text = conditionsText(conditions);
  return text === '' ? `SELECT * FROM ${table}` : `SELECT * FROM ${table} WHERE ${text}`;
}
