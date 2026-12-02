import type { ExpressionSpecification } from '@maplibre/maplibre-gl-style-spec';
import { amountOf } from './match-expression';

// 三维里把面拉伸成立体（fill-extrusion）的登记和高度表达式；登记写在 style-registry.ts 的 ResourceStyle.extrusion

/** 拉伸的登记：有高度用高度，没有时层数乘层高，都没有时贴地 */
export interface ResourceExtrusion {
  /** 高度（米）的属性，小写 */
  readonly height: string;
  /** 层数的属性，小写；不写时只看高度 */
  readonly floors?: string;
  /** 一层的高度（米），大于 0；只在按层数算时用 */
  readonly storey: number;
}

/**
 * 拉伸的高度（米）：高度大于 0 时用高度，否则层数大于 0 时层数乘层高，都没有时 0（贴地画顶面，不编造高度）。
 * 属性的数值同数值分档（amountOf）：数字串照数值，空串、null、转不成数字的算没有
 */
export function extrusionHeight({ height, floors, storey }: ResourceExtrusion): ExpressionSpecification {
  const byHeight = amountOf(['get', height]);
  if (floors === undefined) {
    return ['max', byHeight, 0];
  }
  const byFloors: ExpressionSpecification = ['*', ['var', 'floors'], storey];
  return [
    'let',
    'height',
    byHeight,
    'floors',
    amountOf(['get', floors]),
    ['case', ['>', ['var', 'height'], 0], ['var', 'height'], ['>', ['var', 'floors'], 0], byFloors, 0]
  ];
}
