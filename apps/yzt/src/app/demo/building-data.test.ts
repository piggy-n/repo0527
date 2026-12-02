// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { type BuildingFile, decodeBuildings, decodeShape } from './building-data';

const PARCEL_A = 'a'.repeat(32);
const PARCEL_B = 'b'.repeat(32);
const BUILDING_A = 'c'.repeat(32);
const BUILDING_B = 'd'.repeat(32);

const SQUARE = [120_300_000, 31_500_000, 100, 0, 0, 100, -100, 0];

const FILE: BuildingFile = {
  source: { parcels: 'test_parcels', buildings: 'test_buildings' },
  parcels: {
    guid: [PARCEL_A, PARCEL_B],
    cc: ['060101', '050801'],
    type: ['通用设备制造业', '装卸搬运和仓储业'],
    farea: [12_000.5, 0],
    county: ['320214', null]
  },
  buildings: {
    guid: [BUILDING_A, BUILDING_B],
    parcel: [1, 0],
    dscs: [3, null],
    height: [12.5, null],
    gbarea: [3000, 800],
    farea: [1000, null],
    shape: [[[SQUARE]], [[SQUARE], [[121_000_000, 32_000_000, 50, 0, 0, 50]]]]
  }
};

describe('decodeShape', () => {
  it('差值累加回 1e-6 度的整数坐标，环补上首点；一个面是 Polygon，带洞', () => {
    const hole = [120_300_020, 31_500_020, 10, 0, 0, 10];

    expect(decodeShape([[SQUARE, hole]])).toStrictEqual({
      type: 'Polygon',
      coordinates: [
        [
          [120.3, 31.5],
          [120.3001, 31.5],
          [120.3001, 31.5001],
          [120.3, 31.5001],
          [120.3, 31.5]
        ],
        [
          [120.30002, 31.50002],
          [120.30003, 31.50002],
          [120.30003, 31.50003],
          [120.30002, 31.50002]
        ]
      ]
    });
  });
});

describe('decodeBuildings', () => {
  it('产业面的属性和区县原样给出', () => {
    expect(decodeBuildings(FILE).parcels).toStrictEqual([
      { guid: PARCEL_A, cc: '060101', type: '通用设备制造业', farea: 12_000.5, county: '320214' },
      { guid: PARCEL_B, cc: '050801', type: '装卸搬运和仓储业', farea: 0, county: null }
    ]);
  });

  it('楼的属性：所在地块的 guid 写成 cya_guid，没有值的字段不写；几个面是 MultiPolygon', () => {
    const [first, second] = decodeBuildings(FILE).buildings;

    expect(first?.parcel).toBe(PARCEL_B);
    expect(first?.properties).toStrictEqual({
      guid: BUILDING_A,
      dscs: 3,
      height: 12.5,
      gbarea: 3000,
      farea: 1000,
      cya_guid: PARCEL_B
    });
    expect(first?.geometry.type).toBe('Polygon');
    expect(second?.properties).toStrictEqual({ guid: BUILDING_B, gbarea: 800, cya_guid: PARCEL_A });
    expect(second?.geometry.type).toBe('MultiPolygon');
    expect(second?.geometry.coordinates).toHaveLength(2);
  });

  it('各列长度不一样、地块的序号超出范围、环不到三个点时报错', () => {
    const { buildings } = FILE;

    expect(() => decodeBuildings({ ...FILE, buildings: { ...buildings, dscs: [3] } })).toThrow('各列的长度不一样');
    expect(() => decodeBuildings({ ...FILE, buildings: { ...buildings, parcel: [1, 2] } })).toThrow(
      '产业面的序号 2 超出范围'
    );
    expect(() =>
      decodeBuildings({ ...FILE, buildings: { ...buildings, shape: [[[SQUARE]], [[[1, 2, 3, 4]]]] } })
    ).toThrow('环至少要有三个点');
  });
});
