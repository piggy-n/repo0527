// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { extrusionHeight, type ResourceExtrusion } from './extrusion';
import { paintValueOf } from './test-expression';

// 按 MapLibre 的语义求拉伸的高度
const heightOf = (spec: ResourceExtrusion, properties: Readonly<Record<string, unknown>>) =>
  paintValueOf('fill-extrusion', 'fill-extrusion-height', extrusionHeight(spec), properties, 16);

const WITH_FLOORS: ResourceExtrusion = { height: 'top', floors: 'levels', storey: 4 };
const HEIGHT_ONLY: ResourceExtrusion = { height: 'top', storey: 4 };

describe('extrusionHeight', () => {
  it('有高度用高度：数字、数字串照数值，层数不看', () => {
    expect(heightOf(WITH_FLOORS, { top: 12.5, levels: 9 })).toBe(12.5);
    expect(heightOf(WITH_FLOORS, { top: '12.0' })).toBe(12);
    expect(heightOf(WITH_FLOORS, { top: 3, levels: 10 })).toBe(3);
  });

  it('高度没有值（-9999、0、空串、null、转不成数字、没有这个属性）时层数乘层高', () => {
    expect(heightOf(WITH_FLOORS, { top: -9999, levels: 3 })).toBe(12);
    expect(heightOf(WITH_FLOORS, { top: 0, levels: '2' })).toBe(8);
    expect(heightOf(WITH_FLOORS, { top: '', levels: 5 })).toBe(20);
    expect(heightOf(WITH_FLOORS, { top: null, levels: 1 })).toBe(4);
    expect(heightOf(WITH_FLOORS, { top: '35米', levels: 2 })).toBe(8);
    expect(heightOf(WITH_FLOORS, { levels: 6 })).toBe(24);
  });

  it('都没有值时是 0（贴地），不编造高度', () => {
    expect(heightOf(WITH_FLOORS, {})).toBe(0);
    expect(heightOf(WITH_FLOORS, { top: '', levels: '' })).toBe(0);
    expect(heightOf(WITH_FLOORS, { top: null, levels: null })).toBe(0);
    expect(heightOf(WITH_FLOORS, { top: -9999, levels: -9999 })).toBe(0);
    expect(heightOf(WITH_FLOORS, { top: 0, levels: 0 })).toBe(0);
    expect(heightOf(WITH_FLOORS, { levels: '3层' })).toBe(0);
  });

  it('不登记层数时只看高度，没有值时 0', () => {
    expect(heightOf(HEIGHT_ONLY, { top: '18.5', levels: 3 })).toBe(18.5);
    expect(heightOf(HEIGHT_ONLY, { top: -9999, levels: 3 })).toBe(0);
    expect(heightOf(HEIGHT_ONLY, { top: '' })).toBe(0);
    expect(heightOf(HEIGHT_ONLY, {})).toBe(0);
  });

  it('层高按登记的', () => {
    expect(heightOf({ ...WITH_FLOORS, storey: 3 }, { levels: 7 })).toBe(21);
  });
});
