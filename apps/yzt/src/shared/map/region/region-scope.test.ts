// @vitest-environment node
import { bbox } from '@turf/bbox';
import { booleanIntersects } from '@turf/boolean-intersects';
import { intersect } from '@turf/intersect';
import type { BBox, Geometry, LineString, MultiPolygon, Polygon, Position } from 'geojson';
import { describe, expect, it, vi } from 'vitest';
import cityFile from '../boundary/data/jiangsu-city.json?raw';
import { clipToScope, intersectsScope, type RegionScope, scopeContains, scopeEdgesNear } from './region-scope';

// 每次逐段求交时范围有几个坐标：范围外的要素对着上万个坐标的区划直接求交，每个要 5～8 毫秒（ADR 0174 审查）
const intersections = vi.hoisted((): number[] => []);
vi.mock('@turf/boolean-intersects', async importOriginal => {
  const actual = await importOriginal<typeof import('@turf/boolean-intersects')>();
  return {
    ...actual,
    booleanIntersects: (...args: Parameters<typeof actual.booleanIntersects>) => {
      intersections.push(JSON.stringify(args[1]).split('],[').length);
      return actual.booleanIntersects(...args);
    }
  };
});

function square(x: number, y: number, size: number): Position[] {
  return [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
    [x, y]
  ];
}

const box = (x: number, y: number, size: number): Polygon => ({ type: 'Polygon', coordinates: [square(x, y, size)] });

// 10 × 10 的区划，中间有 2 × 2 的洞
const SCOPE: Polygon = { type: 'Polygon', coordinates: [square(0, 0, 10), square(4, 4, 2)] };

const TWO_PARTS: MultiPolygon = { type: 'MultiPolygon', coordinates: [[square(0, 0, 2)], [square(4, 0, 2)]] };

describe('区划范围', () => {
  it('点在区划里：边界上的算，洞里和外面的不算', () => {
    expect(scopeContains(SCOPE, [1, 1])).toBe(true);
    expect(scopeContains(SCOPE, [0, 5])).toBe(true);
    expect(scopeContains(SCOPE, [5, 5])).toBe(false);
    expect(scopeContains(SCOPE, [11, 5])).toBe(false);
  });

  it('框整个在区划里时求交结果就是框，跨过边界时只留区划里的部分', () => {
    const inside = clipToScope(box(1, 1, 2), SCOPE);
    expect(inside?.type).toBe('Polygon');
    expect(inside && bbox(inside)).toStrictEqual([1, 1, 3, 3]);

    const partial = clipToScope(box(8, 8, 4), SCOPE);
    expect(partial && bbox(partial)).toStrictEqual([8, 8, 10, 10]);
  });

  it('框盖住区划的洞时，洞仍在求交结果里挖掉；跨过两个部分时是 MultiPolygon', () => {
    const covering = clipToScope(box(3, 3, 4), SCOPE);
    expect(covering?.type).toBe('Polygon');
    expect(scopeContains(covering ?? box(0, 0, 0), [5, 5])).toBe(false);
    expect(scopeContains(covering ?? box(0, 0, 0), [3.5, 3.5])).toBe(true);

    expect(clipToScope(box(1, 1, 4), TWO_PARTS)?.type).toBe('MultiPolygon');
  });

  it('区划有一部分整个在框外时不出错，只留框里的部分', () => {
    expect(() => clipToScope(box(0.5, 0.5, 1), TWO_PARTS)).not.toThrow();
    const inside = clipToScope(box(0.5, 0.5, 1), TWO_PARTS);
    expect(inside && bbox(inside)).toStrictEqual([0.5, 0.5, 1.5, 1.5]);
  });

  it('不相交或只相接时没有交集', () => {
    expect(clipToScope(box(20, 20, 2), SCOPE)).toBeNull();
    expect(clipToScope(box(10, 0, 2), SCOPE)).toBeNull();
    expect(clipToScope(box(4.5, 4.5, 1), SCOPE)).toBeNull();
  });

  it('要素的几何和范围相交：穿过边界的线、盖住范围的面、边界上的点都算，范围外和洞里的不算', () => {
    const crossing: LineString = { type: 'LineString', coordinates: [[-5, 5], [1, 5]] };
    const outside: LineString = { type: 'LineString', coordinates: [[-5, 5], [-1, 5]] };

    expect(intersectsScope(crossing, SCOPE)).toBe(true);
    expect(intersectsScope(outside, SCOPE)).toBe(false);
    expect(intersectsScope(box(-5, -5, 30), SCOPE)).toBe(true);
    expect(intersectsScope({ type: 'Point', coordinates: [10, 3] }, SCOPE)).toBe(true);
    expect(intersectsScope({ type: 'Point', coordinates: [5, 5] }, SCOPE)).toBe(false);
  });
});

// 市界里某个市的几何
function cityGeometry(code: string): RegionScope {
  const { features } = JSON.parse(cityFile) as { features: { properties: { code: string }; geometry: RegionScope }[] };
  const feature = features.find(({ properties }) => properties.code.startsWith(code));
  if (!feature) {
    throw new Error(`市界里没有 ${code}`);
  }
  return feature.geometry;
}

// 坐标保留 9 位小数后排序，比较两个几何是否由同样的点组成
function pointsOf(geometry: RegionScope | null): string[] {
  const polygons = !geometry ? [] : geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons
    .flat(2)
    .map(([lng = 0, lat = 0]) => `${lng.toFixed(9)},${lat.toFixed(9)}`)
    .toSorted();
}

describe('scopeEdgesNear', () => {
  it('外包框和矩形相交的边，含洞的边；矩形在范围外时没有', () => {
    const near = scopeEdgesNear(SCOPE, [3.5, 3.5, 4.5, 4.5]);
    // 洞的左下角
    expect(near).toStrictEqual([
      [
        [4, 4],
        [6, 4]
      ],
      [
        [4, 6],
        [4, 4]
      ]
    ]);
    expect(scopeEdgesNear(SCOPE, [11, 11, 12, 12])).toStrictEqual([]);
    expect(scopeEdgesNear(TWO_PARTS, [1.5, -0.5, 4.5, 0.5])).toHaveLength(4);
  });

  it('南京市界：结果和逐段判断外包框一样', () => {
    const nanjing = cityGeometry('320100');
    const polygons = nanjing.type === 'Polygon' ? [nanjing.coordinates] : nanjing.coordinates;
    const all = polygons.flat().flatMap(ring => ring.slice(1).map((end, index) => [ring[index] ?? [], end] as const));
    const [west = 0, south = 0, east = 0, north = 0] = bbox(nanjing);
    const boxes = Array.from({ length: 50 }, (_, index): BBox => {
      const x = west + ((index * 0.37) % 1) * (east - west);
      const y = south + ((index * 0.61) % 1) * (north - south);
      const size = 0.001 * (1 + (index % 7) * 10);
      return [x, y, x + size, y + size];
    });

    const found = boxes.map(bounds => edgeKeys(scopeEdgesNear(nanjing, bounds)));
    expect(found).toStrictEqual(boxes.map(bounds => edgeKeys(all.filter(edge => edgeOverlaps(bounds, edge)))));
    expect(found.filter(edges => edges.length > 0).length).toBeGreaterThan(5);
  });
});

// 线段的外包框和矩形相交
function edgeOverlaps([west, south, east, north]: BBox, [[x1 = 0, y1 = 0], [x2 = 0, y2 = 0]]: readonly Position[]) {
  return Math.max(x1, x2) >= west && Math.min(x1, x2) <= east && Math.max(y1, y2) >= south && Math.min(y1, y2) <= north;
}

// 线段排好序，比较两组是否相同
function edgeKeys(edges: readonly (readonly Position[])[]): string[] {
  return edges.map(edge => JSON.stringify(edge)).toSorted();
}

describe('区划范围：求交前先裁掉远处的边', () => {
  const nanjing = cityGeometry('320100');
  const direct = (area: Polygon) =>
    intersect({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: area },
        { type: 'Feature', properties: {}, geometry: nanjing }
      ]
    })?.geometry ?? null;

  it.each([
    ['在南京里', box(118.7, 32.0, 0.05)],
    ['跨东界', box(119.0, 31.95, 0.3)],
    ['跨北界', box(118.7, 32.4, 0.25)],
    ['离得很远', box(120.5, 33.5, 0.2)]
  ])('结果和直接求交一样：%s', (_name, area) => {
    expect(pointsOf(clipToScope(area, nanjing))).toStrictEqual(pointsOf(direct(area)));
  });
});

describe('区划范围：要素先把范围裁到附近再逐段求交', () => {
  const nanjing = cityGeometry('320100');
  const ring = nanjing.type === 'Polygon' ? nanjing.coordinates[0] : nanjing.coordinates[0]?.[0];

  it('紧贴边界里外的方块和点、跨过边界的短线，结果和直接求交一样；逐段求交时范围只剩要素附近的几个坐标', () => {
    const vertices = ring ?? [];
    const features = Array.from({ length: 300 }, (_, index): Geometry => {
      const [lng = 0, lat = 0] = vertices[(index * 37) % (vertices.length - 1)] ?? [];
      const offset = index % 2 === 0 ? 0.002 : -0.004;
      if (index % 3 === 0) {
        return box(lng + offset, lat + offset, 0.002);
      }
      if (index % 3 === 1) {
        return { type: 'LineString', coordinates: [[lng - 0.003, lat - 0.002], [lng + 0.003, lat + 0.002]] };
      }
      return { type: 'Point', coordinates: [lng + offset, lat] };
    });
    const expected = features.map(geometry => booleanIntersects(geometry, nanjing));
    intersections.length = 0;

    expect(features.map(geometry => intersectsScope(geometry, nanjing))).toStrictEqual(expected);
    expect(expected.filter(Boolean).length).toBeGreaterThan(60);
    expect(expected.filter(value => !value).length).toBeGreaterThan(60);
    expect(intersections.length).toBeGreaterThan(60);
    expect(Math.max(...intersections)).toBeLessThan(100);
  });
});
