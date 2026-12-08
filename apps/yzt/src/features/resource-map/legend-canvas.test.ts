// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LegendSwatch } from './legend';
import { drawLegendSwatch } from './legend-canvas';
import { shapeSvgPath } from './point-shapes';

// Path2D 只记下路径字符串
class FakePath {
  constructor(readonly d = '') {}
}

// 只记下按路径填充时的颜色和填充规则，其他调用什么也不做
function recordingContext() {
  const fills: [string, string, string | undefined][] = [];
  const state: Record<string | symbol, unknown> = { globalAlpha: 1 };
  const context = new Proxy(state, {
    get(target, key) {
      if (key in target) {
        return target[key];
      }
      if (key === 'fill') {
        return (path?: unknown, rule?: string) => {
          if (path instanceof FakePath) {
            fills.push([path.d, String(target.fillStyle), rule]);
          }
        };
      }
      return () => undefined;
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    }
  });
  return { context: context as unknown as CanvasRenderingContext2D, fills };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('drawLegendSwatch', () => {
  it('面上的徽标同右侧图例：有描边时先用描边色填满形状，再按 evenodd 填填充色，定位针的孔露出描边色', () => {
    vi.stubGlobal('Path2D', FakePath);
    const swatch: LegendSwatch = {
      geometry: 'fill',
      fill: '#00FF00',
      outline: '#0000FF',
      outlineWidth: 0,
      outlineDash: null,
      badge: { shape: 'pin', fill: '#D6004A', stroke: '#FFFFFF', strokeWidth: 1 }
    };
    const { context, fills } = recordingContext();

    drawLegendSwatch(context, swatch, { x: 0, y: 0, width: 22, height: 16 });

    const badge = shapeSvgPath('pin', 11, 8, 4);
    expect(fills.filter(([d]) => d === badge)).toStrictEqual([
      [badge, '#FFFFFF', undefined],
      [badge, '#D6004A', 'evenodd']
    ]);
  });
});
