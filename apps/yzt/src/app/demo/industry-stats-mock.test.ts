// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  floorAreaShares,
  formatCount,
  formatRatio,
  formatTenThousand,
  type IndustryStats,
  industryStatsSchema,
  rankIndustries,
  totalDensity
} from '@/features/resource-map/industry-stats';
import countyFile from '@/shared/map/boundary/data/jiangsu-county.json?raw';
import { districtsOf, JIANGSU_CITIES } from '@/shared/map/region/region-catalog';
import { createRegionBoundaryLoader } from '@/shared/map/region/region-geometry';
import { required } from '@/shared/testing/required';
import { type DemoBuilding, decodeBuildings, type DemoParcel } from './building-data';
import { decodeEnterprises } from './enterprise-data';
import {
  createIndustryStats,
  type IndustryStatsData,
  industryStatsOf,
  type LocatedEnterprise,
  locateEnterprises
} from './industry-stats-mock';

// Mock 的产业统计：口径用手写的几块地核对，数用 Mock 的真实数据对上 docs/demo/industry-space.md"统计应得的数"

const guidOf = (index: number) => index.toString(16).padStart(32, '0');

function parcel(index: number, county: string, cc: string, type: string, farea: number): DemoParcel {
  return { guid: guidOf(index), cc, type, farea, county };
}

function building(index: number, on: DemoParcel, properties: Readonly<Record<string, number>>): DemoBuilding {
  const guid = guidOf(100 + index);
  return {
    guid,
    parcel: on.guid,
    geometry: { type: 'Polygon', coordinates: [] },
    properties: { guid, ...properties, cya_guid: on.guid }
  };
}

const enterprise = (county: string | null, industry: string | null, normal = true): LocatedEnterprise => ({
  county,
  industry,
  normal
});

const XINWU = parcel(1, '320214', '060101', '通用设备制造业/ 专用设备制造业/通用设备制造业', 10_000);
// 没有占地面积：块数照算，面积、基底都不算
const BINHU = parcel(2, '320211', '050801', '仓储业', 0);
const SUYU = parcel(3, '321311', '08H228', '研究和试验发展', 5000);

const SAMPLE: IndustryStatsData = {
  parcels: [XINWU, BINHU, SUYU],
  buildings: [
    building(1, XINWU, { gbarea: 6000, farea: 3000 }),
    building(2, XINWU, { gbarea: 4000, farea: 3000 }),
    building(3, BINHU, { gbarea: 1000, farea: 500 }),
    // 没有面积的楼只算栋数
    building(4, SUYU, {})
  ],
  enterprises: [
    enterprise('320214', '通用设备制造业'),
    enterprise('320214', '通用设备制造业', false),
    // 只有企业、没有用地的行业
    enterprise('320211', '汽车制造业'),
    // 不在任何区县里：只算进全省
    enterprise(null, '通用设备制造业'),
    enterprise('320214', null)
  ]
};

describe('industryStatsOf 的口径', () => {
  it('区县：行业按"/"拆开、去掉空白、同一块地里重复的只算一次，全额计入；企业只数正常经营的', () => {
    expect(industryStatsOf('320214', SAMPLE)).toStrictEqual({
      year: 2026,
      xzqdm: '320214',
      parcels: { count: 1, area: 10_000 },
      enterprises: 2,
      buildings: { count: 2, floorArea: 10_000 },
      industries: [
        { name: '通用设备制造业', parcels: 1, area: 10_000, enterprises: 1 },
        { name: '专用设备制造业', parcels: 1, area: 10_000, enterprises: 0 }
      ],
      spaces: [{ code: '060101', parcels: 1, area: 10_000, buildings: 2, floorArea: 10_000, footprint: 6000 }]
    });
  });

  it('市按区县代码的前四位；没有占地面积的地块不算面积和基底；只有企业的行业面积是 0', () => {
    expect(industryStatsOf('320200', SAMPLE)).toStrictEqual({
      year: 2026,
      xzqdm: '320200',
      parcels: { count: 2, area: 10_000 },
      enterprises: 3,
      buildings: { count: 3, floorArea: 11_000 },
      industries: [
        { name: '通用设备制造业', parcels: 1, area: 10_000, enterprises: 1 },
        { name: '专用设备制造业', parcels: 1, area: 10_000, enterprises: 0 },
        { name: '仓储业', parcels: 1, area: 0, enterprises: 0 },
        { name: '汽车制造业', parcels: 0, area: 0, enterprises: 1 }
      ],
      spaces: [
        { code: '060101', parcels: 1, area: 10_000, buildings: 2, floorArea: 10_000, footprint: 6000 },
        { code: '050801', parcels: 1, area: 0, buildings: 1, floorArea: 1000, footprint: 0 }
      ]
    });
  });

  it('全省是全部，包括不在任何区县里的企业', () => {
    expect(industryStatsOf('320000', SAMPLE)).toMatchObject({
      parcels: { count: 3, area: 15_000 },
      enterprises: 4,
      buildings: { count: 4, floorArea: 11_000 }
    });
  });

  it('没有数据的区划都是 0；区划目录里没有的代码为 null', () => {
    expect(industryStatsOf('320206', SAMPLE)).toStrictEqual({
      year: 2026,
      xzqdm: '320206',
      parcels: { count: 0, area: 0 },
      enterprises: 0,
      buildings: { count: 0, floorArea: 0 },
      industries: [],
      spaces: []
    });
    expect(['329999', '320299', '', '3202'].map(xzqdm => industryStatsOf(xzqdm, SAMPLE))).toStrictEqual([
      null,
      null,
      null,
      null
    ]);
  });
});

// 动态导入：类型检查不处理 1.27 MB、520 KB 的 JSON
async function loadFile(path: string): Promise<unknown> {
  const module = (await import(/* @vite-ignore */ path)) as { default: unknown };
  return module.default;
}

const buildings = decodeBuildings(await loadFile('./buildings.json'));
const enterprises = decodeEnterprises(await loadFile('./enterprises.json'), new Date(2026, 11, 1));
// 区划定位用的那份县界
const districts = createRegionBoundaryLoader(() => Promise.resolve(JSON.parse(countyFile)));
const statsOf = createIndustryStats({
  buildings: () => Promise.resolve(buildings),
  enterprises: () => Promise.resolve(enterprises),
  districtCodeAt: lngLat => districts.districtCodeAt(lngLat)
});

const statsIn = async (xzqdm: string): Promise<IndustryStats> => required(await statsOf(xzqdm), `${xzqdm} 的统计`);

// 面板上的写法：区划代码，块数、公顷、栋数、万平方米、正常经营的企业、建筑密度
const shown = (stats: IndustryStats) => [
  stats.xzqdm,
  formatCount(stats.parcels.count),
  formatTenThousand(stats.parcels.area),
  formatCount(stats.buildings?.count ?? 0),
  formatTenThousand(stats.buildings?.floorArea ?? 0),
  formatCount(stats.enterprises ?? 0),
  formatRatio(totalDensity(stats.spaces))
];

// 地块、建筑、正常经营的企业各加起来
const totals = (list: readonly IndustryStats[]) => [
  list.reduce((total, stats) => total + stats.parcels.count, 0),
  list.reduce((total, stats) => total + (stats.buildings?.count ?? 0), 0),
  list.reduce((total, stats) => total + (stats.enterprises ?? 0), 0)
];

describe('Mock 的真实数据对上"统计应得的数"', () => {
  it('各区划的地块、用地、建筑、建筑面积、正常经营的企业和建筑密度', async () => {
    const regions = [
      '320000',
      '320200',
      '320214',
      '320211',
      '321300',
      '321311',
      '320600',
      '320682',
      '320100',
      '320206'
    ];

    const actual = await Promise.all(regions.map(async xzqdm => shown(await statsIn(xzqdm))));

    expect(actual).toStrictEqual([
      ['320000', '935', '3,428.9', '8,737', '2,802.5', '3,268', '40.2%'],
      ['320200', '660', '2,083.9', '6,536', '2,069.9', '2,035', '42.8%'],
      ['320214', '557', '1,858.7', '5,603', '1,772.7', '1,813', '41.8%'],
      ['320211', '103', '225.2', '933', '297.2', '222', '51.4%'],
      ['321300', '264', '1,344.9', '2,196', '731.3', '1,233', '36.1%'],
      ['321311', '264', '1,344.9', '2,196', '731.3', '1,233', '36.1%'],
      // 南通方向的 11 块都没有占地面积：用地 0，密度没有
      ['320600', '11', '0.0', '5', '1.3', '0', '-'],
      ['320682', '11', '0.0', '5', '1.3', '0', '-'],
      // 没有产业用地：面板只写"没有产业用地"
      ['320100', '0', '0.0', '0', '0.0', '0', '-'],
      ['320206', '0', '0.0', '0', '0.0', '0', '-']
    ]);
  });

  it('企业按点判断所在的区县：各区划的企业（不分登记状态）', async () => {
    const located = await locateEnterprises(enterprises, lngLat => districts.districtCodeAt(lngLat));
    const within = (xzqdm: string) =>
      located.filter(({ county }) =>
        xzqdm === '320000' ? true : xzqdm.endsWith('00') ? county?.startsWith(xzqdm.slice(0, 4)) : county === xzqdm
      ).length;

    expect(['320000', '320200', '320214', '320211', '321300', '321311', '320600', '320100'].map(within)).toStrictEqual(
      [3500, 2129, 1902, 227, 1371, 1371, 0, 0]
    );
  });

  it('全省的建筑面积构成；宿迁没有研发设计空间', async () => {
    const province = await statsIn('320000');
    const suqian = await statsIn('321300');

    expect(
      floorAreaShares(province.spaces).map(({ label, floorArea, share }) => [
        label,
        formatTenThousand(floorArea),
        formatRatio(share)
      ])
    ).toStrictEqual([
      ['工业空间', '2,539.3', '90.6%'],
      ['仓储空间', '84.5', '3.0%'],
      ['研发设计空间', '178.7', '6.4%']
    ]);
    expect(suqian.spaces.map(({ code }) => code).toSorted()).toStrictEqual(['050801', '060101']);
  });

  it('全省的行业 47 个，全额计入后相加是总面积的 112.7%；按用地面积的前三', async () => {
    const province = await statsIn('320000');
    const industryArea = province.industries.reduce((total, { area }) => total + area, 0);

    expect(province.industries).toHaveLength(47);
    expect(formatRatio(industryArea / province.parcels.area)).toBe('112.7%');
    expect(
      rankIndustries(province.industries)
        .slice(0, 3)
        .map(({ name, parcels, area, enterprises: count }) => [name, parcels, formatTenThousand(area), count])
    ).toStrictEqual([
      ['计算机、通信和其他电子设备制造业', 132, '669.0', 620],
      ['通用设备制造业', 175, '442.2', 407],
      ['专用设备制造业', 134, '369.8', 320]
    ]);
  });

  it('每个市、区县的结果都合契约、回显代码；市是它各区县的和，各市加起来是全省', async () => {
    const province = await statsIn('320000');
    const cities = await Promise.all(
      JIANGSU_CITIES.map(async city => ({
        city: await statsIn(city.code),
        districts: await Promise.all(districtsOf(city.code).map(({ code }) => statsIn(code)))
      }))
    );
    const all = [province, ...cities.flatMap(({ city, districts: parts }) => [city, ...parts])];

    expect(all.filter(stats => !industryStatsSchema.safeParse(stats).success)).toStrictEqual([]);
    expect(cities.map(({ city, districts: parts }) => [city.xzqdm, ...totals(parts)])).toStrictEqual(
      cities.map(({ city }) => [city.xzqdm, ...totals([city])])
    );
    expect(totals(cities.map(({ city }) => city))).toStrictEqual(totals([province]));
  });
});
