// @vitest-environment node
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { yearOutlineMark } from './legend-swatch-geometry';
import { DEFAULT_YEAR_OUTLINE, resolveYearOutline, yearColor, yearOutlineLook, yearOutlineParts } from './year-styles';

describe('yearOutlineLook', () => {
  it('打开时画着的每一年都有（只画一年也有），默认细虚线、年份色；选了颜色用选的（ADR 0197）', () => {
    expect(resolveYearOutline(undefined)).toStrictEqual(DEFAULT_YEAR_OUTLINE);
    expect(yearOutlineLook([2025, 2023], 2023, { visible: true })).toStrictEqual({
      color: yearColor(2023),
      dash: 'dashed',
      pixels: 1
    });
    expect(yearOutlineLook([2025, 2023], 2025, { visible: true, width: 'L', dash: 'solid' })).toStrictEqual({
      color: yearColor(2025),
      dash: 'solid',
      pixels: 3
    });
    expect(yearOutlineLook([2025], 2025, { visible: true, color: 'rgba(1, 2, 3, 1)' })).toMatchObject({
      color: 'rgba(1, 2, 3, 1)'
    });
  });

  it('默认关（ADR 0197）；关掉、这一年没画时没有', () => {
    expect(yearOutlineLook([2025, 2023], 2025, undefined)).toBeNull();
    expect(yearOutlineLook([2025, 2023], 2025, { visible: false })).toBeNull();
    expect(yearOutlineLook([2025, 2023], 2024, { visible: true })).toBeNull();
  });
});

describe('yearOutlineParts', () => {
  const look = { color: '#ff0000', dash: 'dashed', pixels: 2 } as const;

  // 放进一个只有这一层的样式里校验
  const valid = (geometry: 'fill' | 'line' | 'circle') =>
    yearOutlineParts(geometry, look, [
      { zoom: 8, up: 4, down: 4, side: 4 },
      { zoom: 16, up: 10, down: 6, side: 8 }
    ]).flatMap(part =>
      validateStyleMin({
        version: 8,
        sources: { s: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
        layers: [{ id: 'x', source: 's', type: part.type, ...('layout' in part ? { layout: part.layout } : {}), paint: part.paint } as never]
      })
    );

  it('面往里画线，线叠一条线，点外面套圈；样式都合法', () => {
    expect(yearOutlineParts('fill', look)[0]?.paint).toStrictEqual({
      'line-color': '#ff0000',
      'line-width': 2,
      'line-offset': 1,
      'line-dasharray': [3, 2]
    });
    expect(yearOutlineParts('line', look)[0]?.type).toBe('line');
    const ring = yearOutlineParts('circle', look, [
      { zoom: 8, up: 4, down: 4, side: 4 },
      { zoom: 16, up: 10, down: 6, side: 8 }
    ])[0];
    // 半径 = 最远伸出 + 空隙 2 + 半个线宽
    expect(ring?.paint).toMatchObject({ 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 7, 16, 13] });
    expect(valid('fill')).toStrictEqual([]);
    expect(valid('line')).toStrictEqual([]);
    expect(valid('circle')).toStrictEqual([]);
  });

  it('实线不设 dasharray', () => {
    expect(yearOutlineParts('line', { ...look, dash: 'solid' })[0]?.paint).not.toHaveProperty('line-dasharray');
  });
});

describe('yearOutlineMark', () => {
  it('图例里线宽不超过 2，面的框往里收半个线宽，点是圈', () => {
    const thick = { color: '#ff0000', dash: 'solid', pixels: 3 } as const;
    expect(yearOutlineMark('fill', thick, 20, 14)).toStrictEqual({
      mark: { kind: 'box', x: 1, y: 1, width: 18, height: 12 },
      lineWidth: 2,
      dash: null
    });
    expect(yearOutlineMark('circle', thick, 20, 14).mark).toStrictEqual({ kind: 'ring', cx: 10, cy: 7, r: 6 });
    // 细线的虚线按 1.5 倍放大，图例里才看得出
    expect(yearOutlineMark('line', { ...thick, dash: 'dashed', pixels: 1 }, 20, 14).dash).toStrictEqual([4.5, 3]);
  });
});
