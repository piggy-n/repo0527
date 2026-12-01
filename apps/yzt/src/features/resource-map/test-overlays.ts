import type { ValueOverlay, ValueOverlaysOf } from './value-overlays';

// 测试用的叠加项登记：不依赖登记表里真实资源的数据。纯函数的测试直接注入 testOverlaysOf，
// 组件、拥有者的测试用 vi.mock 把它接到 valueOverlaysOf 上。只从 value-overlays 导入类型：
// mock 的工厂里导入这个文件，值导入会等着正在 mock 的模块，测试卡住

/** 叠加"空置"：按 status 的取值，默认的描边（衬白线），红底（OVERLAY_COLOR）写"空"的圆形徽标（徽标要登记才画） */
export const VACANT: ValueOverlay = {
  id: 'vacant',
  label: '空置',
  property: 'status',
  values: ['空置'],
  badge: { shape: 'circle', color: '#D6004A', text: '空' }
};

/** 叠加"在建"：按 status 的取值，蓝色点划线，不衬白线、不画徽标（同产业面的状态轮廓） */
export const BUILDING: ValueOverlay = {
  id: 'building',
  label: '在建',
  property: 'status',
  values: ['在建'],
  outline: { color: '#0000FF', width: 'S', dash: 'dashDot' },
  casing: false
};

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
