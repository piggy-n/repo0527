// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeBuildings } from '../../src/app/demo/building-data.ts';
import { MIN_STOREY } from './generate.ts';

// 入库的 buildings.json（cli.ts 生成）：数量照 docs/demo/industry-space.md 的"单体建筑的数据"和"统计应得的数"

const raw: unknown = JSON.parse(readFileSync(new URL('../../src/app/demo/buildings.json', import.meta.url), 'utf8'));
const { parcels, buildings } = decodeBuildings(raw);
const countyOf = new Map(parcels.map(({ guid, county }) => [guid, county]));

const isSorted = (guids: readonly string[]) => guids.every((guid, index) => index === 0 || (guids[index - 1] ?? '') < guid);

function countBy<T>(items: readonly T[], key: (item: T) => string | null): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const name = key(item) ?? '-';
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

describe('入库的 buildings.json', () => {
  it('935 块产业面，8,737 栋楼挂在 880 块上；guid 不重复、按 guid 排，都是一个面', () => {
    expect(parcels).toHaveLength(935);
    expect(buildings).toHaveLength(8737);
    expect(new Set(buildings.map(({ parcel }) => parcel)).size).toBe(880);
    expect(isSorted(parcels.map(({ guid }) => guid))).toBe(true);
    expect(isSorted(buildings.map(({ guid }) => guid))).toBe(true);
    expect(buildings.every(({ geometry }) => geometry.type === 'Polygon')).toBe(true);
  });

  it('每栋都有层数、高度和两种面积', () => {
    for (const field of ['dscs', 'height', 'gbarea', 'farea']) {
      expect(buildings.filter(({ properties }) => typeof properties[field] !== 'number')).toStrictEqual([]);
    }
  });

  it('层数四档 6,222 / 1,716 / 676 / 123 栋，最高 31 层；两层以上的楼层数 × 2.4 米不超过高度', () => {
    const floors = buildings.map(({ properties }) => ({ dscs: Number(properties.dscs), height: properties.height }));
    const band = (min: number, max: number) => floors.filter(({ dscs }) => dscs >= min && dscs <= max).length;

    expect([band(1, 1), band(2, 3), band(4, 6), band(7, Infinity)]).toStrictEqual([6222, 1716, 676, 123]);
    expect(Math.max(...floors.map(({ dscs }) => dscs))).toBe(31);
    expect(floors.filter(({ dscs, height }) => dscs > 1 && dscs * MIN_STOREY > Number(height))).toStrictEqual([]);
  });

  it('区县按地块的不可达极点：新吴 557 块、滨湖 103、宿豫 264、如皋 11；楼跟着地块：5,603、933、2,196、5 栋', () => {
    expect(countBy(parcels, ({ county }) => county)).toStrictEqual({
      '320214': 557,
      '320211': 103,
      '321311': 264,
      '320682': 11
    });
    expect(countBy(buildings, ({ parcel }) => countyOf.get(parcel) ?? null)).toStrictEqual({
      '320214': 5603,
      '320211': 933,
      '321311': 2196,
      '320682': 5
    });
  });
});
