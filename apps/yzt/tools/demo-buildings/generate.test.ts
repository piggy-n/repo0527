// @vitest-environment node
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { Polygon, Position } from 'geojson';
import { describe, expect, it } from 'vitest';
import { decodeBuildings, decodeShape } from '../../src/app/demo/building-data.ts';
import {
  areaFloors,
  type Building,
  type County,
  encodeShape,
  floorsOf,
  generateBuildings,
  type Parcel,
  poleOf,
  serializeBuildings
} from './generate.ts';

// 1 格约 10 米；地块、楼都在 (120.3, 31.5) 附近
const UNIT = 0.0001;
const [ORIGIN_X, ORIGIN_Y] = [120.3, 31.5];

// 去掉浮点的尾差，坐标正好是 1e-6 度的整数倍
const at = (x: number, y: number): Position =>
  [ORIGIN_X + x * UNIT, ORIGIN_Y + y * UNIT].map(value => Math.round(value * 1e9) / 1e9);

// 点在第几格
const gridOf = ([x = 0, y = 0]: Position) => [(x - ORIGIN_X) / UNIT, (y - ORIGIN_Y) / UNIT];

function polygon(...points: readonly (readonly [number, number])[]): Polygon {
  const ring = points.map(([x, y]) => at(x, y));
  const [first] = ring;
  return { type: 'Polygon', coordinates: [first ? [...ring, first] : ring] };
}

const rectangle = (west: number, south: number, east: number, north: number) =>
  polygon([west, south], [east, south], [east, north], [west, north]);

const guidOf = (index: number) => index.toString(16).padStart(32, '0');

const SOURCE = { parcels: 'test_parcels', buildings: 'test_buildings' };

function parcel(index: number, geometry: Polygon, fields: Partial<Parcel> = {}): Parcel {
  return { guid: guidOf(index), cc: '060101', type: '通用设备制造业', farea: 10_000, geometry, ...fields };
}

function building(index: number, geometry: Polygon, fields: Partial<Building> = {}): Building {
  return { guid: guidOf(index), height: 12, gbarea: 3000, farea: 1000, geometry, ...fields };
}

// 两块相邻的地：A 在左、B 在右，各 10 × 10 格
const PARCEL_A = parcel(0xa, rectangle(0, 0, 10, 10));
const PARCEL_B = parcel(0xb, rectangle(10, 0, 20, 10), { cc: '050801', farea: 0 });
// 远处一块地，不在任何区县里
const PARCEL_C = parcel(0xc, rectangle(100, 100, 110, 110));

// L 形的楼：主体 7 × 7 格在 A 里，一条 1 格宽的长臂伸进 B，外包框的中心在 B 里
const L_SHAPED = building(1, polygon([2, 2], [19.5, 2], [19.5, 3], [9, 3], [9, 9], [2, 9]));

const COUNTIES: readonly County[] = [
  { code: '320214', geometry: rectangle(-50, -50, 10, 50) },
  { code: '320211', geometry: rectangle(10, -50, 60, 50) }
];

describe('floorsOf', () => {
  it('建筑总面积 ÷ 基底占地面积，四舍五入，至少 1 层', () => {
    expect(floorsOf({ height: 30, gbarea: 3400, farea: 1000 })).toBe(3);
    expect(floorsOf({ height: 30, gbarea: 3500, farea: 1000 })).toBe(4);
    expect(floorsOf({ height: 30, gbarea: 300, farea: 1000 })).toBe(1);
  });

  it('层数 × 2.4 米超过高度时收回成高度 ÷ 2.4 米取整，至少 1 层；没有高度时不收回', () => {
    expect(floorsOf({ height: 12, gbarea: 5000, farea: 1000 })).toBe(5);
    expect(floorsOf({ height: 9, gbarea: 5000, farea: 1000 })).toBe(3);
    expect(floorsOf({ height: 2, gbarea: 2000, farea: 1000 })).toBe(1);
    expect(floorsOf({ height: null, gbarea: 9000, farea: 1000 })).toBe(9);
    expect(floorsOf({ height: -9999, gbarea: 9000, farea: 1000 })).toBe(9);
  });

  it('基底占地面积、建筑总面积没有值或不大于 0 时没有层数', () => {
    for (const farea of [null, 0, -9999]) {
      expect(floorsOf({ height: 12, gbarea: 3000, farea })).toBeNull();
    }
    for (const gbarea of [null, 0, -9999]) {
      expect(floorsOf({ height: 12, gbarea, farea: 1000 })).toBeNull();
    }
    expect(areaFloors(3000, 0)).toBeNull();
  });
});

describe('poleOf', () => {
  it('L 形的面取主体里离边最远的点，不是外包框的中心', () => {
    const geometry = L_SHAPED.geometry;
    const pole = poleOf(geometry);
    const [x = 0, y = 0] = gridOf(pole);

    expect(booleanPointInPolygon(pole, geometry)).toBe(true);
    expect(x).toBeCloseTo(5.5, 1);
    expect(y).toBeCloseTo(5.5, 1);
  });

  it('几个面时取外环面积最大的那个', () => {
    const small = rectangle(0, 0, 2, 2).coordinates;
    const large = rectangle(10, 0, 20, 10).coordinates;
    const [x = 0, y = 0] = gridOf(poleOf({ type: 'MultiPolygon', coordinates: [small, large] }));

    expect(x).toBeCloseTo(15, 1);
    expect(y).toBeCloseTo(5, 1);
  });
});

describe('encodeShape', () => {
  it('按 1e-6 度取整，环里存第一个点和后面各点的差，不存首尾重合的点；还原后补上首点', () => {
    const geometry: Polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [120.300_000_4, 31.5],
          [120.300_101, 31.500_000_2],
          [120.300_101, 31.500_201],
          [120.300_000_4, 31.5]
        ]
      ]
    };
    const shape = encodeShape(geometry);

    expect(shape).toStrictEqual([[[120_300_000, 31_500_000, 101, 0, 0, 201]]]);
    expect(decodeShape(shape)).toStrictEqual({
      type: 'Polygon',
      coordinates: [
        [
          [120.3, 31.5],
          [120.300_101, 31.5],
          [120.300_101, 31.500_201],
          [120.3, 31.5]
        ]
      ]
    });
  });

  it('洞和几个面原样还原；取整后重合的相邻点只存一个', () => {
    const outer = rectangle(0, 0, 10, 10).coordinates[0] ?? [];
    const hole = rectangle(2, 2, 4, 4).coordinates[0] ?? [];
    const [first, ...rest] = rectangle(20, 0, 30, 10).coordinates[0] ?? [];
    const repeated = first ? [first, [(first[0] ?? 0) + 2e-7, first[1] ?? 0], ...rest] : [];
    const geometry = { type: 'MultiPolygon' as const, coordinates: [[outer, hole], [repeated]] };
    const decoded = decodeShape(encodeShape(geometry));

    expect(decoded).toStrictEqual({ type: 'MultiPolygon', coordinates: [[outer, hole], [[first, ...rest]]] });
  });

  it('取整后不到三个点时报错', () => {
    expect(() => encodeShape(polygon([0, 0], [0.001, 0], [0.001, 0.001]))).toThrow('环取整后不到三个点');
  });
});

describe('generateBuildings', () => {
  const others = [
    // 整栋在 B 里
    building(2, rectangle(12, 5, 15, 8), { height: 30, gbarea: 20_000, farea: 1000 }),
    // 整栋不在任何地块里，不要
    building(3, rectangle(40, 40, 45, 45)),
    // 属性没有值、-9999 的不写
    building(4, rectangle(103, 103, 106, 106), { height: -9999, gbarea: 2000, farea: 0 })
  ];
  // 在用例里生成：生成或校验出错时只算这几条失败，不连累别的用例
  const generated = () => generateBuildings([L_SHAPED, ...others], [PARCEL_B, PARCEL_C, PARCEL_A], COUNTIES, SOURCE);
  const decoded = () => decodeBuildings(generated());

  it('楼挂在不可达极点所在的地块上：L 形的楼挂在 A，不看外包框的中心；哪块地都不在的楼不要', () => {
    expect(decoded().buildings.map(({ guid, parcel: owner }) => [guid, owner])).toStrictEqual([
      [guidOf(1), PARCEL_A.guid],
      [guidOf(2), PARCEL_B.guid],
      [guidOf(4), PARCEL_C.guid]
    ]);
  });

  it('属性：guid、地上层数、高度、两种面积、所在地块；没有值的不写', () => {
    const [first, second, third] = decoded().buildings;

    expect(first?.properties).toStrictEqual({
      guid: guidOf(1),
      dscs: 3,
      height: 12,
      gbarea: 3000,
      farea: 1000,
      cya_guid: PARCEL_A.guid
    });
    // 推算 20 层，× 2.4 米超过 30 米，收回成 12 层
    expect(second?.properties).toMatchObject({ dscs: 12, height: 30 });
    expect(third?.properties).toStrictEqual({ guid: guidOf(4), gbarea: 2000, cya_guid: PARCEL_C.guid });
  });

  it('产业面全部列出、按 guid 排，带上地块的不可达极点所在的区县，不在区县里是 null', () => {
    expect(decoded().parcels).toStrictEqual([
      { guid: PARCEL_A.guid, cc: '060101', type: '通用设备制造业', farea: 10_000, county: '320214' },
      { guid: PARCEL_B.guid, cc: '050801', type: '通用设备制造业', farea: 0, county: '320211' },
      { guid: PARCEL_C.guid, cc: '060101', type: '通用设备制造业', farea: 10_000, county: null }
    ]);
    expect(generated().source).toStrictEqual(SOURCE);
  });

  it('和输入的先后无关', () => {
    const reversed = generateBuildings(
      [...others, L_SHAPED].toReversed(),
      [PARCEL_A, PARCEL_C, PARCEL_B],
      COUNTIES,
      SOURCE
    );

    expect(reversed).toStrictEqual(generated());
  });

  it('同一个 guid 出现两次时报错', () => {
    expect(() => generateBuildings([L_SHAPED, L_SHAPED], [PARCEL_A], COUNTIES, SOURCE)).toThrow('重复');
  });
});

describe('serializeBuildings', () => {
  it('读回来和写的一样；各列一行，楼的几何一栋一行，末尾换行', () => {
    const file = generateBuildings(
      [L_SHAPED, building(2, rectangle(12, 5, 15, 8))],
      [PARCEL_A, PARCEL_B],
      COUNTIES,
      SOURCE
    );
    const text = serializeBuildings(file);
    const lines = text.split('\n');

    expect(JSON.parse(text)).toStrictEqual(file);
    expect(lines).toContain(`    "guid": ${JSON.stringify(file.buildings.guid)},`);
    expect(lines).toContain(`      ${JSON.stringify(file.buildings.shape[0])},`);
    expect(lines).toContain(`      ${JSON.stringify(file.buildings.shape[1])}`);
    expect(text.endsWith('}\n')).toBe(true);
  });
});
