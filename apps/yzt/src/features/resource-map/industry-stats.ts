import { z } from 'zod';
import { LOCAL_REGION_CATALOG, type RegionCatalog } from '@/shared/map/region/region-catalog';
import { INDUSTRY_SPACE_TYPES } from './class-dictionaries';
import { LANDUSE_FALLBACK_COLOR } from './landuse';

// 产业统计（docs/modules/industry-stats.md）：后端汇总接口的契约、面板要显示的排行、构成、密度和格式

const count = z.number().int().nonnegative();
const amount = z.number().nonnegative();

const industryRowSchema = z.object({
  /** 行业名称：产业类型按"/"拆开、去掉空白，原样 */
  name: z.string(),
  /** 有这个行业的地块数（一块地写了几个行业时每个都算） */
  parcels: count,
  /** 这些地块的占地面积合计，平方米 */
  area: amount,
  /** 这个行业正常经营的企业数 */
  enterprises: count
});

const spaceRowSchema = z.object({
  /** 空间类型的代码（cc） */
  code: z.string(),
  parcels: count,
  area: amount,
  /** 这类地块上的建筑栋数、建筑面积合计（平方米） */
  buildings: count,
  floorArea: amount,
  /** 有占地面积的地块上的建筑基底面积合计（平方米），算建筑密度 */
  footprint: amount
});

/** 统计接口 data 的结构；面积都是平方米，只算大于 0 的占地面积 */
export const industryStatsSchema = z.object({
  /** 数据年份：后端取最新一年 */
  year: z.number().int(),
  /** 查的区划代码，原样回显 */
  xzqdm: z.string(),
  parcels: z.object({ count, area: amount }),
  /** 正常经营的企业数；没有企业数据时为 null */
  enterprises: count.nullable(),
  /** 建筑栋数和建筑面积合计；没有建筑数据时为 null */
  buildings: z.object({ count, floorArea: amount }).nullable(),
  industries: z.array(industryRowSchema),
  spaces: z.array(spaceRowSchema)
});

export type IndustryStats = z.infer<typeof industryStatsSchema>;
export type IndustryRow = IndustryStats['industries'][number];
export type SpaceRow = IndustryStats['spaces'][number];

/** 全省的区划代码：没有选区划时查它 */
export const PROVINCE_XZQDM = '320000';

/** 范围的名称："江苏省""南京市""南京市 / 玄武区"；区划目录里没有的代码原样 */
export function scopeName(xzqdm: string, catalog: RegionCatalog = LOCAL_REGION_CATALOG): string {
  if (xzqdm === PROVINCE_XZQDM || xzqdm === catalog.province.code) {
    return catalog.province.name;
  }
  const region = catalog.find(xzqdm);
  return region ? catalog.pathOf(region) : xzqdm;
}

/** 面板显示什么 */
export type IndustryStatsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly error: unknown }
  /** stale：显示的是上一个区划的（换区划后的占位），新区划的还在查 */
  | { readonly kind: 'ready'; readonly stats: IndustryStats; readonly stale: boolean };

/**
 * 按查询的结果定面板的状态：数据是不是这次要查的看它回显的 xzqdm，不看是否在查（后台刷新当前区划时照常显示）；
 * 失败时手上只有别的区划的数据就算失败，不把旧数显示在新区划下
 */
export function industryStatsState(
  xzqdm: string,
  data: IndustryStats | undefined,
  error: unknown
): IndustryStatsState {
  if (data?.xzqdm === xzqdm) {
    return { kind: 'ready', stats: data, stale: false };
  }
  if (error) {
    return { kind: 'failed', error };
  }
  return data ? { kind: 'ready', stats: data, stale: true } : { kind: 'loading' };
}

/** 行业排行一开始列出的个数，其余点"全部"再展开 */
export const TOP_INDUSTRIES = 10;

/**
 * 行业排行：按用地面积从大到小，一样时按地块数、企业数从多到少，再按名称；
 * 没有地块、只有企业的行业面积是 0，自然排在后面
 */
export function rankIndustries(rows: readonly IndustryRow[]): IndustryRow[] {
  return rows.toSorted(
    (a, b) =>
      b.area - a.area || b.parcels - a.parcels || b.enterprises - a.enterprises || a.name.localeCompare(b.name, 'zh-CN')
  );
}

/** 列出的行业：收起时只有前 TOP_INDUSTRIES 个 */
export function listedIndustries(ranked: readonly IndustryRow[], expanded: boolean): readonly IndustryRow[] {
  return expanded ? ranked : ranked.slice(0, TOP_INDUSTRIES);
}

/** 条的长度占最长的几分之几（0～1）；最大值是 0 时都是 0 */
export function barShare(value: number, max: number): number {
  return max > 0 ? Math.min(value / max, 1) : 0;
}

/** 空间类型：名称和颜色取空间类型的字典（同地图的配色），字典里没有的代码原样、灰色 */
export interface SpaceKind {
  readonly code: string;
  readonly label: string;
  readonly color: string;
}

const SPACE_ORDER = INDUSTRY_SPACE_TYPES.map(({ value }) => value);

function spaceKind(code: string): SpaceKind {
  const entry = INDUSTRY_SPACE_TYPES.find(({ value }) => value === code);
  return {
    code,
    label: entry?.label ?? code,
    color: entry?.color ?? LANDUSE_FALLBACK_COLOR
  };
}

// 空间类型按字典的先后排，换区划时先后和颜色都不变；字典里没有的按代码排在后面
function bySpaceOrder(a: SpaceRow, b: SpaceRow): number {
  const rank = ({ code }: SpaceRow) => {
    const index = SPACE_ORDER.indexOf(code);
    return index < 0 ? SPACE_ORDER.length : index;
  };
  return rank(a) - rank(b) || a.code.localeCompare(b.code);
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** 建筑面积构成的一类：share 是占各类合计的比例 */
export interface FloorAreaShare extends SpaceKind {
  readonly floorArea: number;
  readonly share: number;
}

/** 建筑面积构成：各空间类型的建筑面积占合计的比例，为 0 的类不列；合计是 0 时为空 */
export function floorAreaShares(spaces: readonly SpaceRow[]): FloorAreaShare[] {
  const total = sum(spaces.map(({ floorArea }) => floorArea));
  if (total <= 0) {
    return [];
  }
  return spaces
    .filter(({ floorArea }) => floorArea > 0)
    .toSorted(bySpaceOrder)
    .map(({ code, floorArea }) => {
      const { label, color } = spaceKind(code);
      return { code, label, color, floorArea, share: floorArea / total };
    });
}

/** 建筑密度：基底面积 ÷ 占地面积，大于 1 照写；占地面积是 0 时没有（null） */
export function densityOf(footprint: number, area: number): number | null {
  return area > 0 ? footprint / area : null;
}

/** 全部空间类型合起来的建筑密度 */
export function totalDensity(spaces: readonly SpaceRow[]): number | null {
  return densityOf(sum(spaces.map(({ footprint }) => footprint)), sum(spaces.map(({ area }) => area)));
}

/** 一类空间的建筑密度 */
export interface SpaceDensity extends SpaceKind {
  readonly density: number | null;
}

/** 各空间类型的建筑密度：有地块的类都列，没有占地面积的写"-" */
export function spaceDensities(spaces: readonly SpaceRow[]): SpaceDensity[] {
  return spaces
    .filter(({ parcels }) => parcels > 0)
    .toSorted(bySpaceOrder)
    .map(({ code, footprint, area }) => {
      const { label, color } = spaceKind(code);
      return { code, label, color, density: densityOf(footprint, area) };
    });
}

const WHOLE = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const ONE_DECIMAL = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** 数量：千分位，如"12,345" */
export function formatCount(value: number): string {
  return WHOLE.format(value);
}

/** 平方米除以一万、一位小数、千分位：公顷和万平方米都是这个数，如"1,234.5" */
export function formatTenThousand(squareMeters: number): string {
  return ONE_DECIMAL.format(squareMeters / 10_000);
}

/** 比例写成百分数、一位小数，如"45.7%""112.5%"；没有时"-" */
export function formatRatio(ratio: number | null): string {
  return ratio === null ? '-' : `${ONE_DECIMAL.format(ratio * 100)}%`;
}
