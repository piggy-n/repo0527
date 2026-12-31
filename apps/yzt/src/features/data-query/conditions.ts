import type { AttributeField, FieldControl, FieldOption } from './api';

// 查询对象的属性条件（docs/modules/data-query.md 的"属性条件"）：字段来自 attribute-dict，按字段代码记值；
// 输入框可以有几项，项之间"或 / 且"，整体加括号；字段之间全部满足或任一满足。都是纯函数，拥有者是 useQueryLayers

/** 条件之间的连接 */
export type Join = 'AND' | 'OR';

/** 输入框的运算符：包含、不包含、等于 */
export type TextOperator = 'LIKE' | 'NOT' | 'EQ';

export const TEXT_OPERATORS: readonly TextOperator[] = ['LIKE', 'NOT', 'EQ'];

export const OPERATOR_LABELS: Readonly<Record<TextOperator, string>> = { LIKE: '包含', NOT: '不包含', EQ: '等于' };

export const JOIN_LABELS: Readonly<Record<Join, string>> = { AND: '且', OR: '或' };

export interface TextItem {
  readonly operator: TextOperator;
  readonly text: string;
}

/** 一个字段的值，按控件分；空字符串、空数组、null 表示没填 */
export type FieldValue =
  | { readonly control: 'INPUT'; readonly items: readonly TextItem[]; readonly join: Join }
  | { readonly control: 'SELECT'; readonly values: readonly string[] }
  | { readonly control: 'AREA'; readonly min: number | null; readonly max: number | null }
  | { readonly control: 'DATE'; readonly range: readonly [string, string] | null };

/** 一个查询对象的条件 */
export interface ObjectConditions {
  /** 加上的非重要字段，按加上的先后 */
  readonly added: readonly string[];
  /** 按字段代码；控件和字段对不上（关联或取消了字典）的值不算 */
  readonly values: Readonly<Record<string, FieldValue>>;
  /** 字段之间 */
  readonly match: Join;
}

export const EMPTY_CONDITIONS: ObjectConditions = { added: [], values: {}, match: 'AND' };

export function blankValue(control: FieldControl): FieldValue {
  switch (control) {
    case 'INPUT':
      return { control, items: [{ operator: 'LIKE', text: '' }], join: 'OR' };
    case 'SELECT':
      return { control, values: [] };
    case 'AREA':
      return { control, min: null, max: null };
    case 'DATE':
      break;
  }
  return { control, range: null };
}

/** 字段的当前值：没设过或控件变了时是空的 */
export function valueOf(conditions: ObjectConditions, field: AttributeField): FieldValue {
  const value = conditions.values[field.code];
  return value?.control === field.control ? value : blankValue(field.control);
}

const filledItems = (items: readonly TextItem[]) => items.filter(item => item.text.trim() !== '');

export function hasValue(value: FieldValue): boolean {
  switch (value.control) {
    case 'INPUT':
      return filledItems(value.items).length > 0;
    case 'SELECT':
      return value.values.length > 0;
    case 'AREA':
      return value.min !== null || value.max !== null;
    case 'DATE':
      break;
  }
  return value.range !== null;
}

/** 对象上是否填写了任意属性条件（不依赖字段列表，字段未就绪时用于防止静默丢条件） */
export function hasFilledCondition(conditions: ObjectConditions): boolean {
  return Object.values(conditions.values).some(hasValue);
}

/** 检查属性条件是否合法；目前校验面积区间的最小值不能大于最大值 */
export function invalidConditionReason(fields: readonly AttributeField[], conditions: ObjectConditions): string | null {
  for (const field of activeFields(fields, conditions)) {
    const value = valueOf(conditions, field);
    if (value.control === 'AREA' && value.min !== null && value.max !== null && value.min > value.max) {
      return `${field.name}的最小值不能大于最大值`;
    }
  }
  return null;
}

// 按加上的先后，不按字段列表重排（用户 2026-12-09）；没加上却有值的排在后面，按字段列表
function inAddedOrder(fields: readonly AttributeField[], conditions: ObjectConditions): AttributeField[] {
  const order = new Map(conditions.added.map((code, index) => [code, index]));
  const rank = (field: AttributeField) => order.get(field.code) ?? conditions.added.length;
  return fields.toSorted((a, b) => rank(a) - rank(b));
}

/** 填了值的字段，按加上的先后 */
export function activeFields(fields: readonly AttributeField[], conditions: ObjectConditions): AttributeField[] {
  return inAddedOrder(fields, conditions).filter(field => hasValue(valueOf(conditions, field)));
}

/**
 * 表单里列出的字段，按加上的先后：加上的字段，以及填了值的（加上的被移出配置时仍显示到清除）；
 * 默认一个也没有，重要字段也要加（用户 2026-12-09）
 */
export function shownFields(fields: readonly AttributeField[], conditions: ObjectConditions): AttributeField[] {
  const added = new Set(conditions.added);
  return inAddedOrder(fields, conditions).filter(
    field => added.has(field.code) || hasValue(valueOf(conditions, field))
  );
}

/** 还能加的字段 */
export function addableFields(fields: readonly AttributeField[], conditions: ObjectConditions): AttributeField[] {
  const shown = new Set(shownFields(fields, conditions).map(field => field.code));
  return fields.filter(field => !shown.has(field.code));
}

export function withValue(conditions: ObjectConditions, code: string, value: FieldValue): ObjectConditions {
  return { ...conditions, values: { ...conditions.values, [code]: value } };
}

export function withField(conditions: ObjectConditions, code: string): ObjectConditions {
  return conditions.added.includes(code) ? conditions : { ...conditions, added: [...conditions.added, code] };
}

/** 移出加上的字段，值一起清掉 */
export function withoutField(conditions: ObjectConditions, code: string): ObjectConditions {
  const { [code]: _removed, ...values } = conditions.values;
  return { ...conditions, added: conditions.added.filter(item => item !== code), values };
}

export function withMatch(conditions: ObjectConditions, match: Join): ObjectConditions {
  return { ...conditions, match };
}

/** SQL 里的字符串：单引号写两次 */
export function quoteValue(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

// 结束日期包含当天：小于第二天；非法日期字符串原样返回，不在 computed 里抛异常
function nextDay(date: string): string {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return Number.isNaN(next.getTime()) ? date : next.toISOString().slice(0, 10);
}

const group = (parts: readonly string[], join: Join) =>
  parts.length > 1 ? `(${parts.join(` ${join} `)})` : (parts[0] ?? '');

// PostgreSQL LIKE 默认用反斜杠转义（2026-12-09 实测确认）：先转义 \ 本身，再转义 % 和 _
const escapeLike = (value: string) => value.replace(/[\\_%]/g, '\\$&');

function textSql(code: string, { operator, text }: TextItem): string {
  const value = text.trim();
  if (operator === 'EQ') {
    return `${code} = ${quoteValue(value)}`;
  }
  return `${code} ${operator === 'NOT' ? 'NOT LIKE' : 'LIKE'} ${quoteValue(`%${escapeLike(value)}%`)}`;
}

/** 一个字段的表达式；几部分的加括号。没填时为空字符串 */
export function fieldSql(code: string, value: FieldValue): string {
  switch (value.control) {
    case 'INPUT':
      return group(
        filledItems(value.items).map(item => textSql(code, item)),
        value.join
      );
    case 'SELECT':
      return value.values.length === 0 ? '' : `${code} IN (${value.values.map(quoteValue).join(',')})`;
    case 'AREA': {
      const parts = [
        ...(value.min === null ? [] : [`${code} >= ${value.min}`]),
        ...(value.max === null ? [] : [`${code} <= ${value.max}`])
      ];
      return group(parts, 'AND');
    }
    case 'DATE':
      break;
  }
  return value.range === null
    ? ''
    : `(${code} >= ${quoteValue(value.range[0])} AND ${code} < ${quoteValue(nextDay(value.range[1]))})`;
}

/** 接口的 conditions 参数：填了的字段按 match 连起来，任一满足时整体加括号；都没填时为空字符串 */
export function conditionsSql(fields: readonly AttributeField[], conditions: ObjectConditions): string {
  const parts = activeFields(fields, conditions).map(field => fieldSql(field.code, valueOf(conditions, field)));
  return conditions.match === 'OR' ? group(parts, 'OR') : parts.join(' AND ');
}

function findOption(options: readonly FieldOption[], code: string): FieldOption | undefined {
  for (const option of options) {
    const found = option.code === code ? option : findOption(option.children, code);
    if (found) {
      return found;
    }
  }
  return undefined;
}

const optionName = (field: AttributeField, code: string) => findOption(field.options, code)?.name ?? code;

/**
 * 中文语句里的一段：逻辑词和运算符（查询、且、或、包含……）蓝色，辅助词（范围内、数据）浅灰，字段名加粗、取值深色；
 * 字段名带代码，点了回到表单
 */
export interface Token {
  readonly kind: 'operator' | 'keyword' | 'field' | 'value';
  readonly text: string;
  readonly field?: string;
}

/** 一个条件：前面的连接词（第一个为空）、中文分段及结构化条件元数据 */
export interface Clause {
  readonly join: string;
  readonly tokens: readonly Token[];
  /** 条件对应的字段代码（用于统计图表维度匹配与顺序对齐） */
  readonly field?: string;
  /** 条件控件类型（区分可分组的 SELECT 与仅作筛选的 INPUT / AREA / DATE） */
  readonly control?: FieldControl;
  /** 条件取值摘要文本（供统计维度下拉副标题展示） */
  readonly valueText?: string;
}

const operator = (text: string): Token => ({ kind: 'operator', text });
const keyword = (text: string): Token => ({ kind: 'keyword', text });
const valueToken = (text: string): Token => ({ kind: 'value', text });

// 选择框最多列出三项，其余写"等 N 项"
function selectText(field: AttributeField, codes: readonly string[]): string {
  const names = codes.map(code => optionName(field, code));
  return names.length > 3 ? `${names.slice(0, 3).join('、')} 等${names.length}项` : names.join('、');
}

function rangeTokens(min: string | null, max: string | null): Token[] {
  if (min !== null && max !== null) {
    return [operator('介于'), valueToken(`${min} ~ ${max}`)];
  }
  return min === null ? [operator('不大于'), valueToken(max ?? '')] : [operator('不小于'), valueToken(min)];
}

const numberText = (value: number | null) => (value === null ? null : String(value));

// 括号、逗号这类标点并进相邻的一段，不和前后隔开
const withPrefix = (prefix: string, [first, ...rest]: readonly Token[]): Token[] =>
  first ? [{ ...first, text: prefix + first.text }, ...rest] : [];
const withSuffix = (tokens: readonly Token[], suffix: string): Token[] => {
  const last = tokens.at(-1);
  return last ? [...tokens.slice(0, -1), { ...last, text: last.text + suffix }] : [];
};

/** 一个字段的条件写成几段；输入框几项时字段名只写一次，几项加括号 */
export function fieldTokens(field: AttributeField, value: FieldValue): Token[] {
  const name: Token = { kind: 'field', text: field.name, field: field.code };
  switch (value.control) {
    case 'INPUT': {
      const filled = filledItems(value.items);
      const items = filled.flatMap((item, index) => [
        ...(index === 0 ? [] : [operator(JOIN_LABELS[value.join])]),
        operator(OPERATOR_LABELS[item.operator]),
        valueToken(`"${item.text.trim()}"`)
      ]);
      return filled.length > 1 ? [name, ...withSuffix(withPrefix('（', items), '）')] : [name, ...items];
    }
    case 'SELECT':
      return [name, operator('属于'), valueToken(selectText(field, value.values))];
    case 'AREA':
      return [name, ...rangeTokens(numberText(value.min), numberText(value.max))];
    case 'DATE':
      break;
  }
  return value.range === null ? [name] : [name, ...rangeTokens(value.range[0], value.range[1])];
}

/** 填了值的字段写成的条件，字段之间按 match 用"且 / 或"连接 */
export function conditionClauses(fields: readonly AttributeField[], conditions: ObjectConditions): Clause[] {
  return activeFields(fields, conditions).map((field, index) => {
    const value = valueOf(conditions, field);
    const tokens = fieldTokens(field, value);
    const valueText =
      value.control === 'SELECT'
        ? selectText(field, value.values)
        : tokensText(tokens.slice(1));
    return {
      join: index === 0 ? '' : JOIN_LABELS[conditions.match],
      tokens,
      field: field.code,
      control: field.control,
      valueText
    };
  });
}

/** 语句的对象：资源名和年份 */
export interface SentenceSubject {
  readonly name: string;
  readonly year: number;
}

/**
 * 语句的开头：查询 江苏省 范围内 2022年 地类图斑 数据，且满足：；不给对象时只写范围（结果区的标题已有对象）。
 * 没有条件时不接"满足"，几个条件任一满足时写"满足任一"
 */
export function sentenceHead(
  scope: string,
  clauses: readonly Clause[],
  match: Join,
  subject?: SentenceSubject
): Token[] {
  const head = subject
    ? [
        operator('查询'),
        valueToken(scope),
        keyword('范围内'),
        valueToken(`${subject.year}年 ${subject.name}`),
        keyword('数据')
      ]
    : [valueToken(scope), keyword('范围内')];
  if (clauses.length === 0) {
    return head;
  }
  // 逗号跟在前一段后面，换行时不落到行首
  return [...withSuffix(head, '，'), operator(match === 'OR' && clauses.length > 1 ? '满足任一：' : '且满足：')];
}

// 中文标点前后不留空格
const tokensText = (tokens: readonly Token[]) =>
  tokens
    .map(token => token.text)
    .join(' ')
    .replaceAll(/ ?([（），：]) ?/g, '$1');

/** 整句的纯文字（悬停提示、测试） */
export function sentenceText(head: readonly Token[], clauses: readonly Clause[]): string {
  const parts = clauses.map(clause => (clause.join ? `${clause.join} ` : '') + tokensText(clause.tokens));
  return [tokensText(head), ...parts]
    .filter(part => part !== '')
    .join(' ')
    .replace('： ', '：');
}
