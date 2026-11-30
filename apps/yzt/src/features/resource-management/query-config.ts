// 资源字段的查询配置：控件类型和数据查询属性条件的四种一致（data-query 的 ConditionField），文字还是数字的比较方式由字段类型决定

/** 查询条件用的控件 */
export type QueryControl = 'input' | 'single' | 'multiple' | 'datetime';

export const QUERY_CONTROLS: readonly QueryControl[] = ['input', 'single', 'multiple', 'datetime'];

export const QUERY_CONTROL_LABELS: Record<QueryControl, string> = {
  input: '输入框',
  single: '下拉单选',
  multiple: '下拉多选',
  datetime: '日期'
};

/** 一个字段的查询配置；未关联字典时 dictionaryId 是 null */
export interface QueryFieldConfig {
  readonly control: QueryControl;
  readonly enabled: boolean;
  readonly dictionaryId: string | null;
}

/** 下拉的选项来自字典项，必须关联字典 */
export function needsDictionary(control: QueryControl): boolean {
  return control === 'single' || control === 'multiple';
}

/** 没有配置过的字段：日期类型用日期控件，其余用输入框；默认启用，不关联字典 */
export function defaultFieldConfig(fieldType: string): QueryFieldConfig {
  return { control: /date|time/i.test(fieldType) ? 'datetime' : 'input', enabled: true, dictionaryId: null };
}

export function sameFieldConfig(a: QueryFieldConfig, b: QueryFieldConfig): boolean {
  return a.control === b.control && a.enabled === b.enabled && a.dictionaryId === b.dictionaryId;
}
