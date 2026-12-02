// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { INDUSTRY_SPACE_TYPES } from './class-dictionaries';
import {
  barShare,
  densityOf,
  floorAreaShares,
  formatCount,
  formatRatio,
  formatTenThousand,
  type IndustryRow,
  type IndustryStats,
  industryStatsSchema,
  industryStatsState,
  listedIndustries,
  rankIndustries,
  scopeName,
  type SpaceRow,
  spaceDensities,
  TOP_INDUSTRIES,
  totalDensity
} from './industry-stats';
import { LANDUSE_FALLBACK_COLOR } from './landuse';

const [INDUSTRIAL, STORAGE, RESEARCH] = INDUSTRY_SPACE_TYPES.map(({ value }) => value);

const space = (code: string | undefined, overrides: Partial<SpaceRow> = {}): SpaceRow => ({
  code: code ?? '',
  parcels: 10,
  area: 40_000,
  buildings: 20,
  floorArea: 60_000,
  footprint: 16_000,
  ...overrides
});

const industry = (name: string, area: number, parcels = 1, enterprises = 0): IndustryRow => ({
  name,
  parcels,
  area,
  enterprises
});

// 契约的一份：南京市玄武区，两个行业、两类空间
const STATS: IndustryStats = {
  year: 2025,
  xzqdm: '320102',
  parcels: { count: 12, area: 50_000 },
  enterprises: 30,
  buildings: { count: 40, floorArea: 90_000 },
  industries: [industry('纺织业', 30_000, 7, 18), industry('医药制造业', 20_000, 5, 12)],
  spaces: [space(INDUSTRIAL, { parcels: 9, area: 42_000 }), space(STORAGE, { parcels: 3, area: 8_000 })]
};

describe('industryStatsSchema', () => {
  it('按契约解析；没有企业、建筑数据时为 null', () => {
    expect(industryStatsSchema.parse(STATS)).toStrictEqual(STATS);
    const partial = { ...STATS, enterprises: null, buildings: null };
    expect(industryStatsSchema.parse(partial)).toStrictEqual(partial);
  });

  it.each([
    ['数量是小数', { parcels: { count: 1.5, area: 0 } }],
    ['面积小于 0', { parcels: { count: 1, area: -1 } }],
    ['少了建筑', { buildings: undefined }],
    ['行业不是数组', { industries: null }]
  ])('%s：不合格', (_, broken) => {
    expect(industryStatsSchema.safeParse({ ...STATS, ...broken }).success).toBe(false);
  });
});

describe('scopeName', () => {
  it('全省、市、区县写路径；目录里没有的代码原样', () => {
    expect(scopeName('320000')).toBe('江苏省');
    expect(scopeName('320100')).toBe('南京市');
    expect(scopeName('320102')).toBe('南京市 / 玄武区');
    expect(scopeName('999999')).toBe('999999');
  });
});

describe('industryStatsState', () => {
  const OTHER = { ...STATS, xzqdm: '320100' };
  const error = new Error('系统异常');

  it('数据回显的是要查的区划：照常显示，后台刷新出错也照常', () => {
    expect(industryStatsState('320102', STATS, null)).toStrictEqual({ kind: 'ready', stats: STATS, stale: false });
    expect(industryStatsState('320102', STATS, error)).toStrictEqual({ kind: 'ready', stats: STATS, stale: false });
  });

  it('手上是别的区划的：在查时显示它、标为旧的；失败时算失败，不把旧数显示在新区划下', () => {
    expect(industryStatsState('320102', OTHER, null)).toStrictEqual({ kind: 'ready', stats: OTHER, stale: true });
    expect(industryStatsState('320102', OTHER, error)).toStrictEqual({ kind: 'failed', error });
  });

  it('还没有数据：加载中；失败就是失败', () => {
    expect(industryStatsState('320102', undefined, null)).toStrictEqual({ kind: 'loading' });
    expect(industryStatsState('320102', undefined, error)).toStrictEqual({ kind: 'failed', error });
  });
});

describe('行业排行', () => {
  const ROWS = [
    industry('乙', 5_000, 2, 3),
    industry('只有企业', 0, 0, 40),
    industry('甲', 9_000, 1, 1),
    industry('丙', 5_000, 4, 0),
    industry('没有面积', 0, 2, 0),
    industry('丁', 5_000, 4, 6)
  ];

  it('按用地面积从大到小，一样时按地块数、企业数；没有地块、只有企业的排在最后', () => {
    expect(rankIndustries(ROWS).map(({ name }) => name)).toStrictEqual(['甲', '丁', '丙', '乙', '没有面积', '只有企业']);
  });

  it('面积、地块、企业都一样时按名称，不改原来的数组', () => {
    const rows = [industry('通用设备制造业', 1), industry('专用设备制造业', 1), industry('纺织业', 1)];
    expect(rankIndustries(rows).map(({ name }) => name)).toStrictEqual(['纺织业', '通用设备制造业', '专用设备制造业']);
    expect(rows.map(({ name }) => name)).toStrictEqual(['通用设备制造业', '专用设备制造业', '纺织业']);
  });

  it('收起时只列前 10 个，展开列全部；不到 10 个时都列', () => {
    const many = Array.from({ length: 23 }, (_, index) => industry(`行业${index}`, 100 - index));
    expect(TOP_INDUSTRIES).toBe(10);
    expect(listedIndustries(many, false)).toStrictEqual(many.slice(0, 10));
    expect(listedIndustries(many, true)).toHaveLength(23);
    expect(listedIndustries(many.slice(0, 4), false)).toHaveLength(4);
  });

  it('条的长度按最长的算，最长的是 0 时都是 0', () => {
    expect(barShare(250, 1_000)).toBe(0.25);
    expect(barShare(1_000, 1_000)).toBe(1);
    expect(barShare(0, 0)).toBe(0);
  });
});

describe('建筑面积构成', () => {
  it('各类占合计的比例，按空间类型字典的先后，颜色和名称取字典；为 0 的类不列', () => {
    const spaces = [
      space(RESEARCH, { floorArea: 30_000 }),
      space(STORAGE, { floorArea: 0 }),
      space(INDUSTRIAL, { floorArea: 90_000 })
    ];

    const shares = floorAreaShares(spaces);

    expect(shares.map(({ code, share }) => [code, share])).toStrictEqual([
      [INDUSTRIAL, 0.75],
      [RESEARCH, 0.25]
    ]);
    expect(shares[0]).toMatchObject({ label: '工业空间', color: INDUSTRY_SPACE_TYPES[0]?.color, floorArea: 90_000 });
  });

  it('字典里没有的代码原样、灰色，排在后面；合计是 0 时没有构成', () => {
    const shares = floorAreaShares([space('99X999', { floorArea: 10_000 }), space(STORAGE, { floorArea: 30_000 })]);
    expect(shares.map(({ code, label, color }) => [code, label, color])).toStrictEqual([
      [STORAGE, '仓储空间', INDUSTRY_SPACE_TYPES[1]?.color],
      ['99X999', '99X999', LANDUSE_FALLBACK_COLOR]
    ]);
    expect(floorAreaShares([space(INDUSTRIAL, { floorArea: 0 })])).toStrictEqual([]);
    expect(floorAreaShares([])).toStrictEqual([]);
  });
});

describe('建筑密度', () => {
  it('基底面积 ÷ 占地面积，大于 1 照写；占地面积是 0 时没有', () => {
    expect(densityOf(16_000, 40_000)).toBe(0.4);
    expect(densityOf(48_000, 40_000)).toBe(1.2);
    expect(densityOf(0, 40_000)).toBe(0);
    expect(densityOf(0, 0)).toBeNull();
  });

  it('合计是各类加起来再除，不是各类的平均', () => {
    const spaces = [
      space(INDUSTRIAL, { footprint: 30_000, area: 100_000 }),
      space(STORAGE, { footprint: 9_000, area: 10_000 })
    ];
    expect(totalDensity(spaces)).toBeCloseTo(39_000 / 110_000);
    expect(totalDensity([space(INDUSTRIAL, { footprint: 0, area: 0 })])).toBeNull();
    expect(totalDensity([])).toBeNull();
  });

  it('有地块的类都列，按字典的先后；没有占地面积的为 null', () => {
    const spaces = [
      space(RESEARCH, { footprint: 6_000, area: 5_000 }),
      space(STORAGE, { parcels: 0, area: 0, footprint: 0 }),
      space(INDUSTRIAL, { area: 0, footprint: 0 })
    ];
    expect(spaceDensities(spaces).map(({ code, density }) => [code, density])).toStrictEqual([
      [INDUSTRIAL, null],
      [RESEARCH, 1.2]
    ]);
  });
});

describe('格式', () => {
  it('数量千分位；面积除以一万、一位小数；比例一位小数，没有时"-"', () => {
    expect(formatCount(12_345)).toBe('12,345');
    expect(formatCount(0)).toBe('0');
    expect(formatTenThousand(34_289_000)).toBe('3,428.9');
    expect(formatTenThousand(6_690_000)).toBe('669.0');
    expect(formatTenThousand(0)).toBe('0.0');
    expect(formatTenThousand(449)).toBe('0.0');
    expect(formatRatio(0.40218)).toBe('40.2%');
    expect(formatRatio(1.2173)).toBe('121.7%');
    expect(formatRatio(0)).toBe('0.0%');
    expect(formatRatio(null)).toBe('-');
  });

  it('面积为 0 的密度写"-"，不是"0.0%"', () => {
    expect(formatRatio(densityOf(0, 0))).toBe('-');
    expect(formatRatio(totalDensity([space(INDUSTRIAL, { area: 0, footprint: 0 })]))).toBe('-');
  });
});
