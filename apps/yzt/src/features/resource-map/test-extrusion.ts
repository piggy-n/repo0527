import type { ResourceStyle } from './style-registry';

// 测试用的拉伸登记：不依赖登记表里真实资源的数据。测试用 vi.mock 把它接到 resourceStyle 上，或者直接把样式传给推导
// （这个文件只导入类型，mock 的工厂里能导入）

/** 登记了拉伸的假资源（面） */
export const EXTRUDED_CODE = 'test_extruded';

/** 甲类、乙类的颜色，兜底"其他"是灰色 */
export const EXTRUDED_COLORS = { a: '#D9433F', b: '#2278BE', other: '#999999' } as const;

/** 一层 4 米 */
export const EXTRUDED_STOREY = 4;

/** 按 kind 分甲类、乙类；高度是 top（米），没有时层数 levels 乘 4 米 */
export const EXTRUDED_STYLE: ResourceStyle = {
  color: {
    kind: 'values',
    property: 'kind',
    entries: [
      { value: 'a', label: '甲类', color: EXTRUDED_COLORS.a },
      { value: 'b', label: '乙类', color: EXTRUDED_COLORS.b }
    ],
    fallback: EXTRUDED_COLORS.other
  },
  extrusion: { height: 'top', floors: 'levels', storey: EXTRUDED_STOREY }
};

/** 测试登记的样式，按 code；不是测试的资源时为 undefined */
export function testExtrudedStyle(code: string): ResourceStyle | undefined {
  return code === EXTRUDED_CODE ? EXTRUDED_STYLE : undefined;
}
