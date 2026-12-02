import type { Point } from 'geojson';
import type { FeatureRecord } from '@/features/resource-map/api';
import { buildCatalog, type ResourceCatalog } from '@/features/resource-map/catalog';
import type { FeatureDetailStatus } from '@/features/resource-map/composables/useFeaturePick';
import { type DetailSpec, type DetailSpecOf, detailSpecOf } from '@/features/resource-map/detail-fields';
import { NO_FILTER } from '@/features/resource-map/feature-filter';
import type { PickCandidate, PickResource } from '@/features/resource-map/feature-query';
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
  alert: { field: 'state', values: ['停用', '暂停使用：设备检修，恢复时间另行通知'] }
};

/** 样例页的登记：示例场所用本页的，别的按登记表 */
export const sampleSpecOf: DetailSpecOf = code => (code === SAMPLE_SITE_CODE ? SITE_SPEC : detailSpecOf(code));

/** 一种详情：识别到的候选和详情的加载状态 */
export interface DetailSample {
  readonly id: string;
  readonly label: string;
  readonly candidate: PickCandidate;
  readonly detail: FeatureDetailStatus;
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
  )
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

/** 切换的几种详情：示例场所的四种，接着是企业点的三种、单体建筑 */
export const DETAIL_SAMPLES: readonly DetailSample[] = [...SITE_DETAILS, ...ENTERPRISE_DETAILS, BUILDING_DETAIL];
