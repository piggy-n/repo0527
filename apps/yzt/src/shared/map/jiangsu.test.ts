// @vitest-environment node
import type { Position } from 'geojson';
import { describe, expect, it } from 'vitest';
import staticCity from './basemap/data/jiangsu-static-city.json';
import province from './boundary/data/jiangsu-province.json';
import { JIANGSU_BOUNDS } from './jiangsu';

function positions(value: unknown): Position[] {
  if (Array.isArray(value) && typeof value[0] === 'number') {
    return [value as Position];
  }
  return Array.isArray(value) ? value.flatMap(positions) : [];
}

function marginsOf(features: readonly { readonly geometry: { readonly coordinates: unknown } }[]) {
  const points = features.flatMap(feature => positions(feature.geometry.coordinates));
  const lngs = points.map(([lng]) => lng ?? Number.NaN);
  const lats = points.map(([, lat]) => lat ?? Number.NaN);
  const [west, south, east, north] = JIANGSU_BOUNDS;
  return [
    Math.min(...lngs) - west,
    Math.min(...lats) - south,
    east - Math.max(...lngs),
    north - Math.max(...lats)
  ];
}

describe('江苏的范围', () => {
  it('完整包含同步后的静态市界（含江苏省岛屿）与本地省界，静态市界四边留白不超过 0.05°', () => {
    for (const margin of marginsOf(staticCity.features)) {
      expect(margin).toBeGreaterThanOrEqual(0);
      expect(margin).toBeLessThan(0.05);
    }
    for (const margin of marginsOf(province.features)) {
      expect(margin).toBeGreaterThanOrEqual(0);
    }
  });
});
