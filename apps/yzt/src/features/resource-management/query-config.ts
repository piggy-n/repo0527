// 资源字段的查询控件类型，与后端 /resource-management/layer/config 的 control 枚举一致

/** 后端返回的查询控件枚举 */
export type QueryControl = 'SELECT' | 'INPUT' | 'AREA' | 'DATE';

export const QUERY_CONTROLS: readonly QueryControl[] = ['SELECT', 'INPUT', 'AREA', 'DATE'];

export const QUERY_CONTROL_LABELS: Record<QueryControl, string> = {
  SELECT: '选择框',
  INPUT: '输入框',
  AREA: '面积型',
  DATE: '日期型'
};
