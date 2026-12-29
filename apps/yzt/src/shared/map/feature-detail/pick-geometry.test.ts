// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { LngLat, ScreenPoint } from '@mx/map-core';
import { PICK_TOLERANCES, screenDistance, toleranceBox } from './pick-geometry';

const identity = ([x, y]: LngLat): ScreenPoint => ({ x, y });

describe('pick-geometry', () => {
  it('容差常量与容差框按像素展开', () => {
    expect(PICK_TOLERANCES).toStrictEqual({ fill: 0, line: 8, circle: 10 });
    expect(toleranceBox({ x: 100, y: 50 }, 10)).toStrictEqual({
      from: { x: 90, y: 40 },
      to: { x: 110, y: 60 }
    });
  });

  it('屏幕距离：面为 0，点取欧氏距离，线取到线段最短距离，缺几何或投影失败为无穷大', () => {
    expect(
      screenDistance(
        { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]] },
        { x: 5, y: 5 },
        identity
      )
    ).toBe(0);
    expect(screenDistance({ type: 'Point', coordinates: [103, 54] }, { x: 100, y: 50 }, identity)).toBe(5);
    expect(
      screenDistance(
        { type: 'LineString', coordinates: [[0, 0], [20, 0]] },
        { x: 10, y: 6 },
        identity
      )
    ).toBe(6);
    expect(screenDistance(undefined, { x: 0, y: 0 }, identity)).toBe(Infinity);
    expect(screenDistance({ type: 'Point', coordinates: [1, 1] }, { x: 0, y: 0 }, () => null)).toBe(Infinity);
  });
});
