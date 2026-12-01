import type { RangeField, RegisteredField } from './filter-fields';

// 测试用的过滤字段登记：不依赖登记表里真实资源的数据。纯函数的测试经 registeredFilterField、rangeFilterField 换成能过滤的字段直接注入，
// 组件、拥有者的测试用 vi.mock 把它接到 filterFieldsOf 上（这个文件只导入类型，mock 的工厂里能导入）

/** 登记了默认勾选的假资源 */
export const STATUS_CODE = 'test_status';

/** 状态（state）：正常一组（只有一项）、异常一组，资源第一次出现时只勾"正常"，兜底叫"没有状态" */
export const STATUS_FIELD: RegisteredField = {
  property: 'state',
  label: '状态',
  values: ['正常', '吊销', '注销'],
  groups: [
    { name: '正常', keys: ['正常'] },
    { name: '异常', keys: ['吊销', '注销'] }
  ],
  initial: ['正常'],
  otherLabel: '没有状态'
};

/** 标签（tags）：多值字段，兜底叫"无标签"，没有分组和默认勾选 */
export const TAG_FIELD: RegisteredField = {
  property: 'tags',
  label: '标签',
  values: ['甲', '乙'],
  separator: '/',
  otherLabel: '无标签'
};

/** 登记了数值分档的假资源 */
export const RANGE_CODE = 'test_ranges';

/** 人数（staff）：四档，边界 10、50、100；兜底不写叫法（"没有值"） */
export const STAFF_FIELD: RangeField = {
  property: 'staff',
  label: '人数',
  ranges: [{ label: '10 以下' }, { min: 10, label: '10～49' }, { min: 50, label: '50～99' }, { min: 100, label: '100 以上' }]
};
