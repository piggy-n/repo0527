import { ENTERPRISE_NORMAL } from '@/features/resource-map/class-dictionaries';
import { type IndustryStats, PROVINCE_XZQDM } from '@/features/resource-map/industry-stats';
import { findRegion } from '@/shared/map/region/region-catalog';
import type { RegionBoundaryLoader } from '@/shared/map/region/region-geometry';
import type { DemoBuilding, DemoParcel } from './building-data';
import type { DemoData } from './demo-features';
import { DEMO_BUILDING_RESOURCE } from './demo-resources';
import type { DemoEnterprise } from './enterprise-data';

// 演示的产业统计（docs/demo/industry-space.md"统计应得的数"）：Mock 用产业面、单体建筑、企业点的数据当场汇总，
// 契约和口径同 docs/modules/industry-stats.md。区划按县界的几何：地块看不可达极点所在的区县（buildings.json 的 county），
// 企业看点，建筑跟着所在的地块；市按区县代码的前四位

/** 点所在区县的 6 位代码，同区划定位用的县界；不在任何区县里时为 null */
export type DistrictCodeAt = RegionBoundaryLoader['districtCodeAt'];

/** 一家企业：所在的区县、行业、是不是正常经营 */
export interface LocatedEnterprise {
  readonly county: string | null;
  /** 行业类别；没有时为 null */
  readonly industry: string | null;
  readonly normal: boolean;
}

/** 统计用的数据 */
export interface IndustryStatsData {
  readonly parcels: readonly DemoParcel[];
  readonly buildings: readonly DemoBuilding[];
  readonly enterprises: readonly LocatedEnterprise[];
}

// 产业面、单体建筑、企业点都是这一年的
const YEAR = DEMO_BUILDING_RESOURCE.year;

type InScope = (county: string | null) => boolean;

// 区县代码在不在要统计的范围里：全省是全部；区划目录里没有这个代码时为 null
function scopeOf(xzqdm: string): InScope | null {
  if (xzqdm === PROVINCE_XZQDM) {
    return () => true;
  }
  const region = findRegion(xzqdm);
  if (!region) {
    return null;
  }
  const prefix = xzqdm.slice(0, 4);
  return region.level === 'city' ? county => county?.startsWith(prefix) === true : county => county === xzqdm;
}

// 面积：没有值或不大于 0 的算 0
const positive = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0);

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

// 产业类型按"/"拆开、去掉空白，同一块地里重复的只算一次；名称原样
function industriesOf(type: string): string[] {
  return [
    ...new Set(
      type
        .split('/')
        .map(name => name.trim())
        .filter(name => name !== '')
    )
  ];
}

function entryOf<T>(entries: Map<string, T>, key: string, create: () => T): T {
  const found = entries.get(key);
  if (found) {
    return found;
  }
  const created = create();
  entries.set(key, created);
  return created;
}

function buildingsByParcel(buildings: readonly DemoBuilding[]): Map<string, DemoBuilding[]> {
  const grouped = new Map<string, DemoBuilding[]>();
  for (const building of buildings) {
    entryOf(grouped, building.parcel, () => []).push(building);
  }
  return grouped;
}

interface IndustryTally {
  parcels: number;
  area: number;
  enterprises: number;
}

interface SpaceTally {
  parcels: number;
  area: number;
  buildings: number;
  floorArea: number;
  footprint: number;
}

const emptyIndustry = (): IndustryTally => ({ parcels: 0, area: 0, enterprises: 0 });
const emptySpace = (): SpaceTally => ({ parcels: 0, area: 0, buildings: 0, floorArea: 0, footprint: 0 });

/**
 * 一个区划的统计，结构同统计接口的 data：占地面积只算大于 0 的，基底面积只算有占地面积的地块上的楼，
 * 企业只数正常经营的；区划目录里没有这个代码时为 null
 */
export function industryStatsOf(
  xzqdm: string,
  { parcels, buildings, enterprises }: IndustryStatsData
): IndustryStats | null {
  const inScope = scopeOf(xzqdm);
  if (!inScope) {
    return null;
  }
  const byParcel = buildingsByParcel(buildings);
  const total = emptySpace();
  const industries = new Map<string, IndustryTally>();
  const spaces = new Map<string, SpaceTally>();
  for (const parcel of parcels.filter(({ county }) => inScope(county))) {
    const area = positive(parcel.farea);
    const on = byParcel.get(parcel.guid) ?? [];
    const floorArea = sum(on.map(({ properties }) => positive(properties.gbarea)));
    const footprint = area > 0 ? sum(on.map(({ properties }) => positive(properties.farea))) : 0;
    for (const tally of [total, entryOf(spaces, parcel.cc, emptySpace)]) {
      tally.parcels += 1;
      tally.area += area;
      tally.buildings += on.length;
      tally.floorArea += floorArea;
      tally.footprint += footprint;
    }
    for (const name of industriesOf(parcel.type)) {
      const industry = entryOf(industries, name, emptyIndustry);
      industry.parcels += 1;
      industry.area += area;
    }
  }
  const counted = enterprises.filter(({ county, normal }) => normal && inScope(county));
  for (const { industry } of counted) {
    if (industry !== null) {
      entryOf(industries, industry, emptyIndustry).enterprises += 1;
    }
  }
  return {
    year: YEAR,
    xzqdm,
    parcels: { count: total.parcels, area: total.area },
    enterprises: counted.length,
    buildings: { count: total.buildings, floorArea: total.floorArea },
    industries: [...industries].map(([name, { parcels: count, area, enterprises: located }]) => ({
      name,
      parcels: count,
      area,
      enterprises: located
    })),
    spaces: [...spaces].map(([code, { parcels: count, area, buildings: built, floorArea, footprint }]) => ({
      code,
      parcels: count,
      area,
      buildings: built,
      floorArea,
      footprint
    }))
  };
}

/** 判断每家企业所在的区县，带上行业和是不是正常经营 */
export function locateEnterprises(
  enterprises: readonly DemoEnterprise[],
  districtCodeAt: DistrictCodeAt
): Promise<LocatedEnterprise[]> {
  return Promise.all(
    enterprises.map(async ({ lngLat, properties }) => ({
      county: await districtCodeAt(lngLat),
      industry: typeof properties.hylb === 'string' ? properties.hylb : null,
      normal: properties.djzt === ENTERPRISE_NORMAL
    }))
  );
}

export interface IndustryStatsMockOptions extends DemoData {
  readonly districtCodeAt: DistrictCodeAt;
}

/**
 * Mock 的统计：按区划代码汇总，区划目录里没有这个代码时为 null（不读数据）；
 * 企业所在的区县第一次统计时判断一次，之后共用，判断失败时下次重新判断
 */
export function createIndustryStats({
  enterprises,
  buildings,
  districtCodeAt
}: IndustryStatsMockOptions): (xzqdm: string) => Promise<IndustryStats | null> {
  const located = new WeakMap<readonly DemoEnterprise[], Promise<LocatedEnterprise[]>>();
  const locate = (all: readonly DemoEnterprise[]) => {
    const found = located.get(all);
    if (found) {
      return found;
    }
    const started = locateEnterprises(all, districtCodeAt);
    located.set(all, started);
    started.catch(() => {
      if (located.get(all) === started) {
        located.delete(all);
      }
    });
    return started;
  };

  return async xzqdm => {
    if (!scopeOf(xzqdm)) {
      return null;
    }
    const [data, all] = await Promise.all([buildings(), enterprises()]);
    return industryStatsOf(xzqdm, { ...data, enterprises: await locate(all) });
  };
}
