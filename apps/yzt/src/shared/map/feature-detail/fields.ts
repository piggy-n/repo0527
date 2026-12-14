import { bbox } from '@turf/bbox';
import type { Geometry } from 'geojson';
import type { ViewBounds } from '@mx/map-core';
import type { FeatureField, FeatureRecord } from './api';

/** 三调的字段名（旧项目 featureModel.js 的 LANDUSE_LABELS），键是大写的字段编码；其他资源的同名字段也用它 */
export const LANDUSE_FIELD_LABELS: Readonly<Record<string, string>> = {
  WYBM: '唯一编码',
  BSM: '标识码',
  YSDM: '要素代码',
  TBYBH: '图斑预编号',
  TBBH: '图斑编号',
  DLBM: '地类编码',
  DLMC: '地类名称',
  QSXZ: '权属性质',
  QSDWDM: '权属单位代码',
  QSDWMC: '权属单位名称',
  ZLDWDM: '坐落单位代码',
  ZLDWMC: '坐落单位名称',
  TBMJ: '图斑面积',
  KCDLBM: '扣除地类编码',
  KCXS: '扣除地类系数',
  KCMJ: '扣除地类面积',
  TBDLMJ: '图斑地类面积',
  GDLX: '耕地类型',
  GDPDJB: '耕地坡度级别',
  XZDWKD: '线状地物宽度',
  TBXHDM: '图斑细化代码',
  TBXHMC: '图斑细化名称',
  ZZSXDM: '种植属性代码',
  ZZSXMC: '种植属性名称',
  GDDB: '耕地等别',
  FRDBS: '飞入地标识',
  CZCSXM: '城镇村属性码',
  SJNF: '数据年份',
  MSSM: '描述说明',
  HDMC: '海岛名称',
  BZ: '备注',
  SJDB: '数据大版',
  GXSJ: '更新时间'
};

// 后端用来占位的"没有值"（城市现状数据的大多数字段是 -9999）
const PLACEHOLDERS: ReadonlySet<unknown> = new Set([null, undefined, '', -9999, '-9999', -999, '-999']);

/** 字段没有值：null、空字符串和 -9999、-999 这类占位值；"-" 可能有意义（如无变化），不算 */
export function isEmptyValue(value: unknown): boolean {
  return PLACEHOLDERS.has(value);
}

/** 没有登记格式的值的文字：字符串原样，其他写成 JSON */
export function plainText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** 定位用的外包范围 */
export function featureBounds(geometry: Geometry): ViewBounds {
  // 查询结果没有 bbox 属性，坐标只取前两维，结果总是四个数
  const [west, south, east, north] = bbox(geometry, { recompute: true });
  return [west, south, east, north];
}

/** 详情的一行 */
export interface FeatureRow {
  readonly key: string;
  /** 没登记叫法、字段名表里也没有时为 null，显示字段编码 */
  readonly label: string | null;
  /** 没有值时为 null */
  readonly value: string | null;
  /** 值下面灰色的第二行（面积的换算、登记的附注） */
  readonly secondary?: string;
  /** 值还在加载（挂接的汇总）：值的位置转圈，不写"-" */
  readonly pending?: boolean;
}

/** 字段里有勾了重要字段的：详情默认只列这些，可以切换显示全部 */
export function hasImportantFields(fields: readonly FeatureField[] | null | undefined): boolean {
  return fields?.some(field => field.important) ?? false;
}

/** 同时有重要和不重要的字段：只有这时"显示全部"才有区别，才给切换的按钮 */
export function canShowAllFields(fields: readonly FeatureField[] | null | undefined): boolean {
  return hasImportantFields(fields) && (fields?.some(field => !field.important) ?? false);
}

// 主键、分区与几何不在通用详情里列出
const DETAIL_HIDDEN_FIELDS = new Set(['guid', 'region_code', 'geom', 'geometry', 'shape', 'the_geom']);

/**
 * 通用详情字段行（同现状底图规则）：有重要字段且未展开全部时仅列重要字段（按接口顺序）；
 * 否则列出全部非系统字段；名称优先取后端配置，其次三调字段名表，都没有为 null（由界面显示字段编码）
 */
export function detailRowsOf(
  properties: Readonly<FeatureRecord>,
  fields: readonly FeatureField[],
  all = false
): FeatureRow[] {
  const showAll = all && canShowAllFields(fields);
  const onlyImportant = !showAll && hasImportantFields(fields);
  const selectedFields = onlyImportant ? fields.filter(field => field.important) : fields;
  const rows: FeatureRow[] = [];
  const seen = new Set<string>();
  for (const field of selectedFields) {
    const lower = field.code.toLowerCase();
    seen.add(lower);
    if (DETAIL_HIDDEN_FIELDS.has(lower)) {
      continue;
    }
    const value = properties[field.code];
    const label = field.name ?? LANDUSE_FIELD_LABELS[field.code.toUpperCase()] ?? null;
    rows.push({ key: field.code, label, value: isEmptyValue(value) ? null : plainText(value) });
  }
  if (!onlyImportant) {
    for (const [key, value] of Object.entries(properties)) {
      const lower = key.toLowerCase();
      if (DETAIL_HIDDEN_FIELDS.has(lower) || seen.has(lower)) {
        continue;
      }
      const label = LANDUSE_FIELD_LABELS[key.toUpperCase()] ?? null;
      rows.push({ key, label, value: isEmptyValue(value) ? null : plainText(value) });
    }
  }
  return rows;
}

function firstText(properties: Readonly<FeatureRecord>, keys: readonly string[]): string | null {
  const values = new Map(Object.entries(properties).map(([key, value]) => [key.toLowerCase(), value]));
  for (const key of keys) {
    const value = values.get(key);
    if ((typeof value === 'string' || typeof value === 'number') && !isEmptyValue(value)) {
      return String(value);
    }
  }
  return null;
}

/** 要素详情的标题：按资源常见名称字段取首个有值的，都没有时回退资源名称 */
export function detailTitleOf(code: string, properties: Readonly<FeatureRecord>, fallback: string): string {
  if (code.startsWith('bgdc_dltb')) {
    return firstText(properties, ['dlmc']) ?? fallback;
  }
  if (code.startsWith('csxhjctb_')) {
    return firstText(properties, ['name', 'type', 'ccn']) ?? fallback;
  }
  return firstText(properties, ['qymc', 'czcmc', 'zldwmc', 'name', 'dlmc']) ?? fallback;
}
