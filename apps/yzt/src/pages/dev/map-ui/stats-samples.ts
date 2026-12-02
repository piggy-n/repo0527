import { INDUSTRY_SPACE_TYPES } from '@/features/resource-map/class-dictionaries';
import type { IndustryRow, IndustryStats, IndustryStatsState, SpaceRow } from '@/features/resource-map/industry-stats';

/** 产业统计样例的场景 */
export type StatsScene = 'province' | 'district' | 'updating' | 'loading' | 'failed' | 'empty' | 'partial';

/** 切换的场景和按钮上的名称 */
export const STATS_SCENES: readonly { readonly id: StatsScene; readonly label: string }[] = [
  { id: 'province', label: '全省' },
  { id: 'district', label: '区县' },
  { id: 'updating', label: '换区划' },
  { id: 'loading', label: '统计中' },
  { id: 'failed', label: '失败' },
  { id: 'empty', label: '没有产业用地' },
  { id: 'partial', label: '没有企业和建筑' }
];

const [INDUSTRIAL = '', STORAGE = '', RESEARCH = ''] = INDUSTRY_SPACE_TYPES.map(({ value }) => value);

const HECTARE = 10_000;

// 行业：名称、公顷、块数、企业家数
const industry = (name: string, hectares: number, parcels: number, enterprises: number): IndustryRow => ({
  name,
  parcels,
  area: hectares * HECTARE,
  enterprises
});

const space = (code: string, parcels: number, area: number, buildings: number, floorArea: number, footprint: number) =>
  ({ code, parcels, area, buildings, floorArea, footprint }) satisfies SpaceRow;

// 全省：16 个行业（多于 10 个，有两个很长的名称、一个只有企业），三类空间
const PROVINCE: IndustryStats = {
  year: 2025,
  xzqdm: '320000',
  parcels: { count: 1286, area: 52_417_300 },
  enterprises: 4152,
  buildings: { count: 12_904, floorArea: 38_265_100 },
  industries: [
    industry('计算机、通信和其他电子设备制造业', 812.4, 168, 702),
    industry('通用设备制造业', 655.1, 203, 511),
    industry('专用设备制造业', 498.7, 151, 388),
    industry('电气机械和器材制造业', 471.2, 137, 402),
    industry('汽车制造业', 390.6, 64, 158),
    industry('化学原料和化学制品制造业', 352.9, 58, 97),
    industry('金属制品业', 301.5, 122, 266),
    industry('医药制造业', 244.8, 49, 133),
    industry('橡胶和塑料制品业', 198.3, 77, 141),
    industry('纺织业', 176.0, 81, 120),
    industry('铁路、船舶、航空航天和其他运输设备制造业', 152.6, 23, 41),
    industry('非金属矿物制品业', 120.4, 39, 58),
    industry('仪器仪表制造业', 88.2, 31, 74),
    industry('软件和信息技术服务业', 61.7, 18, 203),
    industry('研究和试验发展', 40.3, 12, 86),
    industry('专业技术服务业', 0, 0, 37)
  ],
  spaces: [
    space(INDUSTRIAL, 1150, 47_800_000, 11_600, 33_900_000, 18_200_000),
    space(STORAGE, 82, 2_900_000, 760, 1_650_000, 1_080_000),
    space(RESEARCH, 54, 1_717_300, 544, 2_715_100, 690_000)
  ]
};

// 区县：7 个行业（不到 10 个，没有"全部"）；研发设计的密度大于 100%，仓储没有占地面积、没有建筑面积
const DISTRICT: IndustryStats = {
  year: 2025,
  xzqdm: '320115',
  parcels: { count: 214, area: 8_120_000 },
  enterprises: 655,
  buildings: { count: 2140, floorArea: 6_350_000 },
  industries: [
    industry('汽车制造业', 236.5, 41, 96),
    industry('电气机械和器材制造业', 188.0, 52, 171),
    industry('通用设备制造业', 140.2, 47, 133),
    industry('计算机、通信和其他电子设备制造业', 96.4, 28, 118),
    industry('医药制造业', 60.9, 14, 52),
    industry('研究和试验发展', 38.7, 9, 61),
    industry('金属制品业', 22.1, 23, 24)
  ],
  spaces: [
    space(INDUSTRIAL, 190, 7_400_000, 1910, 5_600_000, 3_050_000),
    space(STORAGE, 8, 0, 64, 0, 0),
    space(RESEARCH, 16, 720_000, 166, 750_000, 790_000)
  ]
};

const EMPTY: IndustryStats = {
  year: 2025,
  xzqdm: '320118',
  parcels: { count: 0, area: 0 },
  enterprises: 0,
  buildings: { count: 0, floorArea: 0 },
  industries: [],
  spaces: []
};

// 各场景的固定状态
const SAMPLES: Readonly<Record<StatsScene, IndustryStatsState>> = {
  province: { kind: 'ready', stats: PROVINCE, stale: false },
  district: { kind: 'ready', stats: DISTRICT, stale: false },
  updating: { kind: 'ready', stats: PROVINCE, stale: true },
  loading: { kind: 'loading' },
  failed: { kind: 'failed', error: new Error('系统异常') },
  empty: { kind: 'ready', stats: EMPTY, stale: false },
  partial: { kind: 'ready', stats: { ...DISTRICT, enterprises: null, buildings: null }, stale: false }
};

/** 场景对应的固定状态：不查接口 */
export function statsSample(scene: StatsScene): IndustryStatsState {
  return SAMPLES[scene];
}
