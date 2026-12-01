import type { ValueOverlay, ValueOverlaysOf } from './value-overlays';

// 测试用的叠加项登记：不依赖登记表里真实资源的数据。纯函数的测试直接注入 testOverlaysOf，
// 组件、拥有者的测试用 vi.mock 把它接到 valueOverlaysOf 上

/** 叠加"空置"：按 status 的取值，描边、徽标都用默认的 */
export const VACANT: ValueOverlay = { id: 'vacant', label: '空置', property: 'status', values: ['空置'] };

/** 叠加"新兴"：按 stage 的取值，红色实线、方形徽标不带字（和 test-themes.ts 的"阶段"专题同属性） */
export const EMERGING: ValueOverlay = {
  id: 'emerging',
  label: '新兴',
  property: 'stage',
  values: ['新兴'],
  outline: { color: '#FF0000', width: 'M', dash: 'solid' },
  badge: { shape: 'square', color: '#0000FF' }
};

/** 点的叠加"停用"：按 status 的取值把点的填充换成灰色；不画描边、徽标（登记到面上时什么也不画） */
export const GREYED: ValueOverlay = {
  id: 'greyed',
  label: '停用',
  property: 'status',
  values: ['停用'],
  outline: null,
  badge: null,
  tint: { color: '#9AA0A6' }
};

/** 点的叠加"重点"：多值属性 tags 含"重点"时点的右上角画金色五角星；不改色、不画描边 */
export const STARRED: ValueOverlay = {
  id: 'starred',
  label: '重点',
  property: 'tags',
  values: ['重点'],
  separator: '/',
  outline: null,
  badge: { shape: 'star', color: '#F2A900' }
};

/** 登记了叠加项的资源，按 code：值是叠加项 */
export function testOverlaysOf(registered: Readonly<Record<string, readonly ValueOverlay[]>>): ValueOverlaysOf {
  return code => registered[code] ?? [];
}
