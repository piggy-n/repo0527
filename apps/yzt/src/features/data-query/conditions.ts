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

/** 填了值的字段，顺序同字段列表 */
export function activeFields(fields: readonly AttributeField[], conditions: ObjectConditions): AttributeField[] {
  return fields.filter(field => hasValue(valueOf(conditions, field)));
}

/** 表单里列出的字段：重要字段、加上的字段，以及填了值的（加上的被移出配置时仍显示到清除） */
export function shownFields(fields: readonly AttributeField[], conditions: ObjectConditions): AttributeField[] {
  const added = new Set(conditions.added);
  return fields.filter(
    field => field.important || added.has(field.code) || hasValue(valueOf(conditions, field))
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

// 结束日期包含当天：小于第二天
function nextDay(date: string): string {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

const group = (parts: readonly string[], join: Join) =>
  parts.length > 1 ? `(${parts.join(` ${join} `)})` : (parts[0] ?? '');

function textSql(code: string, { operator, text }: TextItem): string {
  const value = text.trim();
  if (operator === 'EQ') {
    return `${code} = ${quoteValue(value)}`;
  }
  return `${code} ${operator === 'NOT' ? 'NOT LIKE' : 'LIKE'} ${quoteValue(`%${value}%`)}`;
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

const leaves = (option: FieldOption): string[] =>
  option.children.length === 0 ? [option.code] : option.children.flatMap(leaves);

/** 选中的字典项落到条件上：选了一组时换成组里的末级项（组的代码只是分类，如地类的"湿地"） */
export function leafCodes(options: readonly FieldOption[], codes: readonly string[]): string[] {
  const result = codes.flatMap(code => {
    const option = findOption(options, code);
    return option ? leaves(option) : [code];
  });
  return [...new Set(result)];
}

function areaText(min: number | null, max: number | null): string {
  if (min !== null && max !== null) {
    return `${min}~${max}`;
  }
  return min === null ? `≤${max ?? ''}` : `≥${min}`;
}

/** 结果区摘要里的值，短写 */
export function summaryText(field: AttributeField, value: FieldValue): string {
  switch (value.control) {
    case 'INPUT':
      return filledItems(value.items)
        .map(item => `${OPERATOR_LABELS[item.operator]}"${item.text.trim()}"`)
        .join(` ${JOIN_LABELS[value.join]} `);
    case 'SELECT': {
      const first = optionName(field, value.values[0] ?? '');
      return value.values.length > 1 ? `${first} 等${value.values.length}项` : first;
    }
    case 'AREA':
      return areaText(value.min, value.max);
    case 'DATE':
      break;
  }
  return value.range === null ? '' : `${value.range[0]}~${value.range[1]}`;
}

/** 条件表达式里的一段；输入框几项时加括号 */
export function phraseText(field: AttributeField, value: FieldValue): string {
  switch (value.control) {
    case 'INPUT': {
      const parts = filledItems(value.items).map(
        item => `${field.name} ${OPERATOR_LABELS[item.operator]} "${item.text.trim()}"`
      );
      return parts.length > 1 ? `( ${parts.join(` ${JOIN_LABELS[value.join]} `)} )` : (parts[0] ?? '');
    }
    case 'SELECT': {
      const names = value.values.map(code => optionName(field, code));
      const shown = names.length > 3 ? `${names.slice(0, 3).join('、')} 等${names.length}项` : names.join('、');
      return `${field.name} 属于 ${shown}`;
    }
    case 'AREA':
      return `${field.name} ${areaText(value.min, value.max)}`;
    case 'DATE':
      break;
  }
  return value.range === null ? '' : `${field.name} 在 ${value.range[0]} ~ ${value.range[1]}`;
}

/** 条件表达式的一行：前面的连接词、文字，括号里的缩进 */
export interface ExpressionLine {
  readonly join: string;
  readonly text: string;
  readonly indent?: boolean;
  readonly bracket?: boolean;
}

/** 条件表达式：范围在最前，字段之间任一满足时整体加括号 */
export function expressionLines(
  scope: string,
  fields: readonly AttributeField[],
  conditions: ObjectConditions
): ExpressionLine[] {
  const parts = activeFields(fields, conditions).map(field => phraseText(field, valueOf(conditions, field)));
  const lines: ExpressionLine[] = [{ join: '', text: `范围 ${scope}` }];
  if (conditions.match === 'OR' && parts.length > 1) {
    return [
      ...lines,
      { join: JOIN_LABELS.AND, text: '(', bracket: true },
      ...parts.map((text, index) => ({ join: index === 0 ? '' : JOIN_LABELS.OR, text, indent: true })),
      { join: '', text: ')', bracket: true }
    ];
  }
  return [...lines, ...parts.map(text => ({ join: JOIN_LABELS.AND, text }))];
}
