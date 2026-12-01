// @vitest-environment node
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { Polygon } from 'geojson';
import { describe, expect, it } from 'vitest';
import {
  allocate,
  type County,
  generateEnterprises,
  mulberry32,
  type Parcel,
  STATUSES,
  TAGS,
  topIndustries,
  usccCheckChar
} from './generate.ts';

const OPTIONS = { total: 600, seed: 7, asOf: '2026-12-01' };
const DAY = 86_400_000;

function square(west: number, south: number, size: number): Polygon {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [west, south],
        [west + size, south],
        [west + size, south + size],
        [west, south + size],
        [west, south]
      ]
    ]
  };
}

const guidOf = (index: number) => index.toString(16).padStart(32, '0');

function parcel(index: number, fields: Partial<Parcel> & Pick<Parcel, 'geometry'>): Parcel {
  return { guid: guidOf(index), type: '通用设备制造业', status: '在用', farea: 10_000, ...fields };
}

// 地块彼此离开 1 公里以上：放在地块外的点不会落进别的地块
const PARCELS: readonly Parcel[] = [
  parcel(1, { geometry: square(120.3, 31.5, 0.004), type: '汽车制造业/专业设备制造业', farea: 40_000 }),
  parcel(2, { geometry: square(120.33, 31.5, 0.003), type: '制造业', farea: 20_000 }),
  // 空置地块上的企业少，异常的比例才调得到约 6%（180 上空置的约占 4%）
  parcel(3, { geometry: square(120.36, 31.5, 0.003), status: '空置', farea: 5000 }),
  parcel(4, { geometry: square(120.3, 31.53, 0.003), status: '在建', type: '医药制造业', farea: 20_000 }),
  parcel(5, { geometry: square(120.27, 31.9, 0.003), type: '纺织业', farea: 10_000 }),
  parcel(6, { geometry: square(118.3, 33.9, 0.004), type: '计算机、通信和其他电子设备制造业', farea: 30_000 }),
  // 南通方向的地块没有占地面积，不放
  parcel(7, { geometry: square(121.0, 32.0, 0.003), farea: 0 })
];

const COUNTIES: readonly County[] = [
  { name: '新吴区', code: '320214', geometry: square(120.2, 31.4, 0.3) },
  { name: '江阴市', code: '320281', geometry: square(120.2, 31.8, 0.3) },
  { name: '宿城区', code: '321302', geometry: square(118.2, 33.8, 0.3) }
];

const generated = generateEnterprises(PARCELS, COUNTIES, OPTIONS);
const { columns } = generated;
const rows = columns.guid.map((_, index) => index);
const parcelOf = (index: number) => {
  const slot = columns.parcel[index] ?? -1;
  return PARCELS.find(item => item.guid === generated.parcels[slot]) ?? null;
};

// 平面近似的距离（米），几百米以内够用
function meters([lng1, lat1]: readonly number[], [lng2, lat2]: readonly number[]): number {
  const x = ((lng2 ?? 0) - (lng1 ?? 0)) * 111_320 * Math.cos(((lat1 ?? 0) * Math.PI) / 180);
  const y = ((lat2 ?? 0) - (lat1 ?? 0)) * 111_320;
  return Math.hypot(x, y);
}

describe('mulberry32', () => {
  it('同一个种子得到同一串数，都在 0～1 之间', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const values = Array.from({ length: 100 }, () => a());

    expect(values).toStrictEqual(Array.from({ length: 100 }, () => b()));
    expect(values.every(value => value >= 0 && value < 1)).toBe(true);
    expect(new Set(values).size).toBe(100);
  });
});

describe('topIndustries', () => {
  it('按块数取最多的几个标准大类，几项的地块每项都算，脏写法映射到最接近的大类，按大类代码排', () => {
    const parcels = [
      parcel(1, { geometry: square(0, 0, 1), type: '汽车制造业/专业设备制造业' }),
      parcel(2, { geometry: square(0, 0, 1), type: '专用设备制造业' }),
      parcel(3, { geometry: square(0, 0, 1), type: '纺织、服装服饰业/制造业' }),
      parcel(4, { geometry: square(0, 0, 1), type: '战略性新兴产业/纺织服装、服饰业/食品制造业' }),
      parcel(5, { geometry: square(0, 0, 1), type: '汽车制造业' })
    ];

    expect(topIndustries(parcels, 3)).toStrictEqual(['纺织服装、服饰业', '专用设备制造业', '汽车制造业']);
    expect(topIndustries(parcels, 10)).toStrictEqual(['食品制造业', '纺织服装、服饰业', '专用设备制造业', '汽车制造业']);
  });

  it('一样多时代码小的在前', () => {
    const parcels = [
      parcel(1, { geometry: square(0, 0, 1), type: '医药制造业' }),
      parcel(2, { geometry: square(0, 0, 1), type: '农副食品加工业' })
    ];

    expect(topIndustries(parcels, 1)).toStrictEqual(['农副食品加工业']);
  });
});

describe('allocate', () => {
  it('按面积分，合计正好是给的数，没有面积的不分', () => {
    const counts = allocate([3, 1, 0, 2, -5], 13);

    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(13);
    expect(counts).toStrictEqual([7, 2, 0, 4, 0]);
  });

  it('都没有面积时都是 0', () => {
    expect(allocate([0, 0], 5)).toStrictEqual([0, 0]);
  });
});

describe('generateEnterprises', () => {
  it('同样的输入和种子得到同样的结果，和地块的先后无关；换种子就不同', () => {
    expect(generateEnterprises(PARCELS.toReversed(), COUNTIES, OPTIONS)).toStrictEqual(generated);
    expect(generateEnterprises(PARCELS, COUNTIES, { ...OPTIONS, seed: 8 }).columns.guid).not.toStrictEqual(
      columns.guid
    );
  });

  it('每列都是给的家数；登记状态、标签、币种的取值表照设计', () => {
    expect(new Set(Object.values(columns).map(column => column.length))).toStrictEqual(new Set([OPTIONS.total]));
    expect(generated.statuses).toStrictEqual(STATUSES);
    expect(STATUSES).toStrictEqual([
      '正常经营（开业/存续）',
      '异常：已吊销',
      '异常：已注销',
      '异常：经营异常',
      '异常：迁出'
    ]);
    expect(TAGS).toStrictEqual(['专精特新', '高新技术企业', '上市公司', '独角兽']);
    expect(generated.currencies[0]).toStrictEqual({ name: '元', rate: 1 });
  });

  it('按占地面积分到各地块，没有面积的地块不放；所在地块的点都在地块里', () => {
    const located = rows.flatMap(index => {
      const found = parcelOf(index);
      return found ? [{ index, parcel: found }] : [];
    });
    const counted = new Map<string, number>();
    for (const { parcel: found } of located) {
      counted.set(found.guid, (counted.get(found.guid) ?? 0) + 1);
    }
    const outsideTheirs = located.filter(
      ({ index, parcel: found }) =>
        !booleanPointInPolygon([columns.lon[index] ?? 0, columns.lat[index] ?? 0], found.geometry)
    );

    expect(outsideTheirs).toStrictEqual([]);
    expect(counted.get(guidOf(7))).toBeUndefined();
    // 第一块的面积是第五块的 4 倍
    expect(counted.get(guidOf(1)) ?? 0).toBeGreaterThan(3 * (counted.get(guidOf(5)) ?? 0));
  });

  it('约 5% 放在地块外 300 米以内', () => {
    const outside = rows.filter(index => columns.parcel[index] === -1);
    const vertices = PARCELS.flatMap(({ geometry }) =>
      geometry.type === 'Polygon' ? geometry.coordinates.flat() : []
    );

    expect(outside.length / OPTIONS.total).toBeGreaterThan(0.02);
    expect(outside.length / OPTIONS.total).toBeLessThan(0.09);
    for (const index of outside) {
      const point = [columns.lon[index] ?? 0, columns.lat[index] ?? 0];
      expect(Math.min(...vertices.map(vertex => meters(point, vertex)))).toBeLessThanOrEqual(300);
    }
  });

  it('异常约 6%，空置地块上的多数异常；在建地块上的照常经营、成立于近两年', () => {
    const abnormal = rows.filter(index => (columns.status[index] ?? 0) > 0);
    const onVacant = rows.filter(index => parcelOf(index)?.status === '空置');
    const onBuilding = rows.filter(index => parcelOf(index)?.status === '在建');
    const asOf = Date.parse(`${OPTIONS.asOf}T00:00:00Z`);

    expect(abnormal.length / OPTIONS.total).toBeGreaterThan(0.03);
    expect(abnormal.length / OPTIONS.total).toBeLessThan(0.1);
    expect(onVacant.filter(index => (columns.status[index] ?? 0) > 0).length / onVacant.length).toBeGreaterThan(0.5);
    expect(onBuilding.length).toBeGreaterThan(0);
    for (const index of onBuilding) {
      expect(columns.status[index]).toBe(0);
      const founded = Date.parse(`${columns.founded[index] ?? ''}T00:00:00Z`);
      expect(asOf - founded).toBeLessThanOrEqual(730 * DAY);
    }
  });

  it('标签约 8%，只给正常经营的企业；成立日期约一半有，都不晚于参照日期', () => {
    const tagged = rows.filter(index => (columns.tag[index] ?? 0) > 0);
    const founded = columns.founded.filter(date => date !== '');

    expect(tagged.length / OPTIONS.total).toBeGreaterThan(0.04);
    expect(tagged.length / OPTIONS.total).toBeLessThan(0.13);
    expect(tagged.every(index => columns.status[index] === 0)).toBe(true);
    expect(founded.length / OPTIONS.total).toBeGreaterThan(0.45);
    expect(founded.length / OPTIONS.total).toBeLessThan(0.65);
    expect(founded.every(date => date <= OPTIONS.asOf)).toBe(true);
  });

  it('行业取所在地块的产业类型，脏写法映射到大类；地块没有标准大类时另取一个', () => {
    for (const index of rows.filter(row => parcelOf(row)?.guid === guidOf(1))) {
      expect(['汽车制造业', '专用设备制造业']).toContain(generated.industries[columns.industry[index] ?? -1]);
    }
    const generic = rows.filter(row => parcelOf(row)?.guid === guidOf(2));
    expect(generic.length).toBeGreaterThan(0);
    expect(generic.every(index => generated.industries[columns.industry[index] ?? -1] !== undefined)).toBe(true);
  });

  it('名称不重名，前面是县级市名、无锡或宿迁；信用代码 18 位、带区划代码，校验位故意不对', () => {
    expect(new Set(columns.name).size).toBe(OPTIONS.total);
    for (const index of rows) {
      const name = columns.name[index] ?? '';
      const uscc = columns.uscc[index] ?? '';
      const lat = columns.lat[index] ?? 0;
      const lon = columns.lon[index] ?? 0;
      const place = lon < 119 ? '宿迁' : lat > 31.8 ? '江阴' : '无锡';
      const region = lon < 119 ? '321302' : lat > 31.8 ? '320281' : '320214';

      expect(name).toMatch(new RegExp(`^${place}.{2}.+有限公司$`));
      expect(uscc).toMatch(new RegExp(`^91${region}MA[0-9A-HJ-NP-RTUWXY]{8}$`));
      expect(uscc.at(-1)).not.toBe(usccCheckChar(uscc.slice(0, 17)));
    }
  });
});
