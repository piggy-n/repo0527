import type { Point } from 'geojson';
import type { FeatureRecord } from '@/features/resource-map/api';
import { buildCatalog, type ResourceCatalog } from '@/features/resource-map/catalog';
import type { FeatureDetailStatus } from '@/features/resource-map/composables/useFeaturePick';
import { type DetailSpec, type DetailSpecOf, detailSpecOf } from '@/features/resource-map/detail-fields';
import { NO_FILTER } from '@/features/resource-map/feature-filter';
import type { PickCandidate, PickResource } from '@/features/resource-map/feature-query';
import type { RelatedStatus } from '@/features/resource-map/related';
import { resourceSourceId } from '@/features/resource-map/resource-layers';
import { tilesetOf } from '@/features/resource-map/style-registry';
import { SAMPLE_CATALOG } from './samples';

/** 资源详情的样例资源：只在本页，登记了警示条和附注，不用真实资源的登记 */
export const SAMPLE_SITE_CODE = 'sample_site';

const SITE_CATALOG = buildCatalog([
  {
    code: null,
    name: '样例',
    children: [{ code: SAMPLE_SITE_CODE, name: '示例场所', geoType: 'Point', yearList: [2026] }]
  }
]);

const SITE_SPEC: DetailSpec = {
  title: ['name'],
  category: ['kind'],
  fields: [
    { field: 'name', label: '名称', always: true },
    { field: 'kind', label: '类别', always: true },
    { field: 'state', label: '运行状态', always: true },
    { field: 'area', label: '占地面积', always: true, format: { kind: 'area', zeroIsEmpty: true } },
    { field: 'opened', label: '启用日期', always: true, note: { field: 'age', prefix: '启用 ', suffix: ' 年' } }
  ],
  hidden: ['age'],
  alert: { field: 'state', values: ['停用', '暂停使用：设备检修，恢复时间另行通知'] },
  // 挂在场所上的水泵：数量、装机功率、设备占地比例（水泵的占地合计 ÷ 场所的占地面积），接在占地面积后面
  related: {
    code: 'sample_pump',
    key: 'site_guid',
    after: 'area',
    rows: [
      { kind: 'count', label: '水泵数量', unit: '台' },
      { kind: 'sum', label: '装机功率', field: 'power', format: { kind: 'number', unit: '千瓦', digits: 1 } },
      { kind: 'ratio', label: '设备占地比例', field: 'footprint', of: 'area', digits: 1 }
    ]
  }
};

/** 样例页的登记：示例场所用本页的，别的按登记表 */
export const sampleSpecOf: DetailSpecOf = code => (code === SAMPLE_SITE_CODE ? SITE_SPEC : detailSpecOf(code));

/** 一种详情：识别到的候选和详情的加载状态 */
export interface DetailSample {
  readonly id: string;
  readonly label: string;
  readonly candidate: PickCandidate;
  readonly detail: FeatureDetailStatus;
  /** 挂接的汇总；不写时没有这几行 */
  readonly related?: RelatedStatus;
}

const POINT: Point = { type: 'Point', coordinates: [119.4, 32.9] };

/** 目录里这个资源最新一年的识别目标（不过滤）；目录里没有时抛错 */
export function targetOf(catalog: ResourceCatalog, code: string): PickResource {
  const resource = catalog.resources.get(code);
  const year = resource?.years.at(-1);
  if (!resource || year === undefined) {
    throw new Error(`样例目录里没有 ${code}`);
  }
  return { resource, year, sourceId: resourceSourceId(code), layerCode: tilesetOf(code, year), filter: NO_FILTER };
}

// 一种详情：guid 按序号造，候选和详情的属性相同；loading 时详情还没到
function sample(
  id: string,
  label: string,
  target: PickResource,
  index: number,
  attributes: Readonly<FeatureRecord>,
  loading = false
): DetailSample {
  const guid = String(index).repeat(32);
  const properties = { guid, ...attributes };
  const candidate: PickCandidate = {
    key: `${target.sourceId}:${guid}`,
    target,
    guid,
    properties,
    origin: 'rendered',
    distance: 0
  };
  const detail: FeatureDetailStatus = loading
    ? { kind: 'loading' }
    : { kind: 'ready', detail: { properties, geometry: POINT } };
  return { id, label, candidate, detail };
}

const SITE = targetOf(SITE_CATALOG, SAMPLE_SITE_CODE);

// 挂接汇总的三种：同一个场所，四台水泵（装机功率 1,250.5 千瓦，占地合计 200 平方米 ÷ 3,200）、加载中、失败
const PUMPED_SITE = sample('related', '汇总', SITE, 9, {
  name: '中心泵站',
  kind: '泵站',
  state: '在用',
  area: 3200,
  opened: '2015-09-01',
  age: 11
});
const PUMPS: readonly FeatureRecord[] = [
  ['a', 315, 48],
  ['b', 315, 48],
  ['c', 250, 40],
  ['d', 370.5, 64]
].map(([digit, power, footprint]) => ({
  guid: String(digit).repeat(32),
  site_guid: PUMPED_SITE.candidate.guid,
  power,
  footprint
}));
const RELATED_DETAILS: readonly DetailSample[] = [
  { ...PUMPED_SITE, related: { kind: 'ready', name: '水泵', records: PUMPS } },
  { ...PUMPED_SITE, id: 'related-loading', label: '汇总加载中', related: { kind: 'loading', name: '水泵' } },
  {
    ...PUMPED_SITE,
    id: 'related-failed',
    label: '汇总失败',
    related: { kind: 'failed', name: '水泵', error: new Error('系统异常') }
  }
];

/** 第一种：命中警示条的详情，启用日期下面有附注 */
export const DEFAULT_DETAIL_SAMPLE = sample('alert', '警示条', SITE, 1, {
  name: '东区泵站',
  kind: '泵站',
  state: '停用',
  area: 1520,
  opened: '2019-03-15',
  age: 7
});

// 示例场所的几种详情；长警示的附注是 0 年，没有警示的没有启用日期（有年数也不写附注）
const SITE_DETAILS: readonly DetailSample[] = [
  DEFAULT_DETAIL_SAMPLE,
  sample('long', '长警示', SITE, 2, {
    name: '西区泵站',
    kind: '泵站',
    state: '暂停使用：设备检修，恢复时间另行通知',
    area: 860,
    opened: '2026-05-20',
    age: 0
  }),
  sample('plain', '没有警示', SITE, 3, { name: '南区泵站', kind: '泵站', state: '在用', area: 2400, age: 3 }),
  sample(
    'loading',
    '加载中',
    SITE,
    4,
    { name: '北区泵站', kind: '泵站', state: '停用', area: 1180, opened: '2020-01-01' },
    true
  ),
  ...RELATED_DETAILS
];

// 企业点（演示的 Mock）的三种详情，用登记表的登记：异常的有警示条，成立 10 年、0 年和没有成立日期；属性是合成的
const ENTERPRISE = targetOf(SAMPLE_CATALOG, 'csxhjctb_qyjy');

// 正常企业的属性，没有成立日期的那家同它，只是没有标签、成立日期，注册资本是外币
const NORMAL_ENTERPRISE: Readonly<FeatureRecord> = {
  qymc: '无锡示例电子科技有限公司',
  uscc: '91320200MA00000022',
  hylb: '计算机、通信和其他电子设备制造业',
  djzt: '正常经营（开业/存续）',
  cbrs: '86人',
  cbrs_num: 86,
  zczb: '2,000万(元)',
  zczb_num: 2000
};

const ENTERPRISE_DETAILS: readonly DetailSample[] = [
  sample('enterprise-abnormal', '异常企业', ENTERPRISE, 5, {
    qymc: '宿迁示例通用设备有限公司',
    uscc: '91321300MA00000011',
    hylb: '通用设备制造业',
    djzt: '异常：已吊销',
    cbrs: '0人',
    cbrs_num: 0,
    zczb: '500万(元)',
    zczb_num: 500,
    clrq: '2016-04-18',
    clnx: 10
  }),
  sample('enterprise-normal', '正常企业', ENTERPRISE, 6, {
    ...NORMAL_ENTERPRISE,
    yzqybq: '专精特新/高新技术企业',
    clrq: '2026-05-20',
    clnx: 0
  }),
  sample('enterprise-undated', '没有成立日期', ENTERPRISE, 7, {
    ...NORMAL_ENTERPRISE,
    zczb: '100万(美元)',
    zczb_num: 710
  })
];

// 单体建筑（演示的 Mock）的详情，用登记表的登记：楼没有名称，标题是资源名；属性是合成的
const BUILDING_DETAIL = sample('building', '单体建筑', targetOf(SAMPLE_CATALOG, 'csxhjctb_jdz'), 8, {
  dscs: 5,
  height: 18.6,
  gbarea: 6420.5,
  farea: 1284.1,
  cya_guid: '9'.repeat(32)
});

// 产业面挂接单体建筑（演示的 Mock）的两种，用登记表的登记：六栋楼（建筑总面积 52,201 平方米，基底合计 16,895.4 ÷
// 52,360.5 = 32.3%）、没有楼；属性是合成的
const PARCEL = sample('parcel', '产业面', targetOf(SAMPLE_CATALOG, 'csxhjctb_cya'), 0, {
  ccn: '工业空间',
  status: '在用',
  stage: '传统产业',
  type: '通用设备制造业',
  farea: 52_360.5,
  dlmc: '工业用地',
  dlbm: '0601',
  sjnf: 2026
});
const PARCEL_BUILDINGS: readonly FeatureRecord[] = [
  [12_840.6, 4280.2],
  [9630, 3210],
  [21_500.8, 5375.2],
  [4200, 2100],
  [3150, 1050],
  [880, 880]
].map(([gbarea, farea], index) => ({
  guid: String.fromCodePoint(0x61 + index).repeat(32),
  gbarea,
  farea,
  cya_guid: PARCEL.candidate.guid
}));
const PARCEL_DETAILS: readonly DetailSample[] = [
  { ...PARCEL, related: { kind: 'ready', name: '单体建筑', records: PARCEL_BUILDINGS } },
  { ...PARCEL, id: 'parcel-empty', label: '产业面没有楼', related: { kind: 'ready', name: '单体建筑', records: [] } }
];

/** 切换的几种详情：示例场所的几种，接着是企业点的三种、单体建筑、产业面的两种 */
export const DETAIL_SAMPLES: readonly DetailSample[] = [
  ...SITE_DETAILS,
  ...ENTERPRISE_DETAILS,
  BUILDING_DETAIL,
  ...PARCEL_DETAILS
];
