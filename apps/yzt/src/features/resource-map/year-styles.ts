import type { ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { ResourceSymbolOverride } from './resource-symbols';

// 同一资源几个年份同时显示时怎样区分（ADR 0195 第 3 节）

/** 年份色：同一年在各资源、各次打开都是同一种颜色 */
export const YEAR_COLORS: Readonly<Record<number, string>> = {
  2019: '#4d7c0f',
  2020: '#8c6d3f',
  2021: '#3b82f6',
  2022: '#d6457f',
  2023: '#12a3a3',
  2024: '#7b5cf0',
  2025: '#f08c2e',
  2026: '#e64b4b'
};

// 表里没有的年份按年份轮流取这几种
const SPARE_COLORS = ['#0f766e', '#b45309', '#6d28d9', '#be123c', '#0369a1', '#4d7c0f'] as const;

/** 一年的年份色 */
export function yearColor(year: number): string {
  return YEAR_COLORS[year] ?? SPARE_COLORS[Math.abs(year) % SPARE_COLORS.length];
}

/**
 * 没配年份样式时较晚年份的样式：在资源的覆盖上改成统一样式，面只描边、线是虚线、点换填充色，都用年份色；
 * 标注、叠加项等其余设置照旧
 */
export function autoYearOverride(
  geometry: ResourceGeometry,
  year: number,
  base: ResourceSymbolOverride | undefined
): ResourceSymbolOverride {
  const color = yearColor(year);
  if (geometry === 'fill') {
    return {
      ...base,
      mode: 'uniform',
      uniform: { fillStyle: 'none', outlineColor: color, outlineWidth: 2, outlineDash: 'solid' }
    };
  }
  if (geometry === 'line') {
    return { ...base, mode: 'uniform', uniform: { color, dash: 'dashed' } };
  }
  return { ...base, mode: 'uniform', uniform: { fillColor: color } };
}
