import { type ConditionField, HOSPITAL_FIELDS, PARCEL_FIELDS, SCHOOL_FIELDS, TOWN_FIELDS } from './layer-fields';

// 数据查询按资源代码登记的条件字段和结果列（ADR 0176 第 5 节）：一个资源的各个年份共用；没登记的资源不能设条件，
// 结果表的列按接口返回的字段显示

/** 结果表的一列；decimals 是面积这类数值保留的小数位 */
export interface ResultColumn {
  readonly prop: string;
  readonly label: string;
  readonly decimals?: number;
}

/** 一个资源能设的条件字段和结果表的列 */
export interface ResourceFields {
  readonly fields: readonly ConditionField[];
  readonly columns: readonly ResultColumn[];
}

// 结果表的列沿用旧页面，字段名按接口实际返回修正（学校的 ifch → iftc，地类图斑的 Tbxhmc → tbxhmc）；
// 接口不返回的列（学校、医院的 gxsj，医院的 quota、bz）保留，显示为空，记在 docs/archive/migration.md
export const SCHOOL_COLUMNS: readonly ResultColumn[] = [
  { prop: 'cc', label: '变化(或细化)后类型代码' },
  { prop: 'ccn', label: '变化(或细化)后类型名称' },
  { prop: 'name', label: '学校名称' },
  { prop: 'type', label: '类型' },
  { prop: 'iftc', label: '是否为职业教育院校' },
  { prop: 'gxsj', label: '更新时间' }
];

export const HOSPITAL_COLUMNS: readonly ResultColumn[] = [
  { prop: 'cc', label: '变化(或细化)后类型代码' },
  { prop: 'ccn', label: '变化(或细化)后类型名称' },
  { prop: 'name', label: '医疗机构名称' },
  { prop: 'type', label: '类型' },
  { prop: 'grade', label: '医院等级' },
  { prop: 'quota', label: '规模' },
  { prop: 'ifch', label: '是否为县(区)级及以上医院' },
  { prop: 'gxsj', label: '更新时间' },
  { prop: 'bz', label: '备注' }
];

export const TOWN_COLUMNS: readonly ResultColumn[] = [
  { prop: 'bsm', label: '标识码' },
  { prop: 'ysdm', label: '要素代码' },
  { prop: 'czclx', label: '城镇村等用地类型' },
  { prop: 'czcdm', label: '城镇村代码' },
  { prop: 'czcmc', label: '城镇村名称' },
  { prop: 'czcmj', label: '城镇村面积（亩）', decimals: 1 },
  { prop: 'bz', label: '备注' }
];

export const PARCEL_COLUMNS: readonly ResultColumn[] = [
  { prop: 'bsm', label: '标识码' },
  { prop: 'tbbh', label: '图斑编号' },
  { prop: 'dlbm', label: '地类编码' },
  { prop: 'dlmc', label: '地类名称' },
  { prop: 'qsxz', label: '权属性质' },
  { prop: 'tbxhmc', label: '图斑细化名称' },
  { prop: 'tbmj', label: '图斑面积（亩）', decimals: 1 },
  { prop: 'bz', label: '备注' }
];

const SCHOOL: ResourceFields = { fields: SCHOOL_FIELDS, columns: SCHOOL_COLUMNS };
const HOSPITAL: ResourceFields = { fields: HOSPITAL_FIELDS, columns: HOSPITAL_COLUMNS };

// 资源代码同现状底图的资源目录：学校、医疗机构的面层和点层是两个资源
const RESOURCE_FIELDS: ReadonlyMap<string, ResourceFields> = new Map([
  ['bgdc_dltb', { fields: PARCEL_FIELDS, columns: PARCEL_COLUMNS }],
  ['bgdc_czcdyd', { fields: TOWN_FIELDS, columns: TOWN_COLUMNS }],
  ['csxhjctb_xxa', SCHOOL],
  ['csxhjctb_xxp', SCHOOL],
  ['csxhjctb_yljga', HOSPITAL],
  ['csxhjctb_yljgp', HOSPITAL]
]);

/** 资源登记的条件字段和结果列；没登记时为 undefined */
export function resourceFieldsOf(code: string): ResourceFields | undefined {
  return RESOURCE_FIELDS.get(code);
}

/** 图层的表名：资源代码_年份，同瓦片集的名称；查询接口的 layerCode 就是它 */
export function layerCodeOf(code: string, year: number): string {
  return `${code}_${year}`;
}
