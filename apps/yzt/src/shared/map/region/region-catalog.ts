import catalog from './data/jiangsu-regions.json';

export type RegionLevel = 'city' | 'district';

/** 区划目录里的一个市或区县（ADR 0036）；没有选择就是全省 */
export interface Region {
  /** 6 位行政区划代码 */
  readonly code: string;
  readonly name: string;
  readonly level: RegionLevel;
  /** 所在的市；市就是它自己 */
  readonly cityCode: string;
}

/** "当前位置"的一级；code 为 null 的是全省 */
export interface RegionTrailItem {
  readonly code: string | null;
  readonly name: string;
}

// 用 type 而不是 interface：Element 的级联选项带索引签名，只有对象类型别名能直接赋给它
export type RegionCascaderOption = {
  label: string;
  value: string;
  children?: RegionCascaderOption[];
};

export interface RegionCityInput {
  readonly code: string;
  readonly name: string;
  readonly districts: readonly { readonly code: string; readonly name: string }[];
}

export interface RegionProvince {
  readonly code: string;
  readonly name: string;
}

/** 行政区划目录：按树构建的只读索引，供区划定位、位置点、查询、监测指标和产业统计共用 */
export interface RegionCatalog {
  readonly province: RegionProvince;
  /** 省下第一级节点（市级及无下级的特殊单元） */
  readonly cities: readonly Region[];
  /** 某个市下的区县；不是市的代码或没有下级时为空 */
  readonly districtsOf: (cityCode: string) => readonly Region[];
  /** 按代码查找市或区县；省级代码返回 undefined */
  readonly find: (code: string) => Region | undefined;
  /** 区划的路径，如"南京市 / 玄武区"；市只有自己的名称 */
  readonly pathOf: (region: Region) => string;
  /** 区县所在的市的名称；市自己为 null */
  readonly parentCityName: (region: Region) => string | null;
  /** 当前选择的各级，从省开始，最后一级是选中的区划 */
  readonly trailOf: (selected: Region | null) => readonly RegionTrailItem[];
  /** 搜索：路径包含关键字的区划，按目录顺序，最多 20 条 */
  readonly search: (keyword: string) => Region[];
  /** 级联选择器选项；无下级的叶子节点不写 children，避免空子菜单 */
  readonly cascaderOptions: (options?: { readonly includeProvince?: boolean }) => RegionCascaderOption[];
}

/** 搜索最多给出的条数，与旧项目一致 */
const SEARCH_LIMIT = 20;

const DEFAULT_PROVINCE: RegionProvince = { code: '320000', name: '江苏省' };

/** 按省和市/区县列表构建只读区划目录 */
export function createRegionCatalog(
  province: RegionProvince,
  entries: readonly RegionCityInput[]
): RegionCatalog {
  const cities: readonly Region[] = entries.map(({ code, name }) => ({
    code,
    name,
    level: 'city',
    cityCode: code
  }));
  const districts = new Map<string, readonly Region[]>(
    entries.map(({ code: cityCode, districts: list }) => [
      cityCode,
      list.map(({ code, name }) => ({ code, name, level: 'district', cityCode }))
    ])
  );
  const districtsOfCity = (cityCode: string): readonly Region[] => districts.get(cityCode) ?? [];
  // 目录顺序：每个市后面跟着它的区县，搜索结果按这个顺序排列
  const allRegions: readonly Region[] = cities.flatMap(city => [city, ...districtsOfCity(city.code)]);
  const byCode = new Map(allRegions.map(region => [region.code, region]));
  const provinceTrail: RegionTrailItem = { code: null, name: province.name };

  const find = (code: string): Region | undefined => byCode.get(code);
  const pathOf = (region: Region): string =>
    region.level === 'city' ? region.name : `${find(region.cityCode)?.name ?? ''} / ${region.name}`;
  const parentCityNameOf = (region: Region): string | null =>
    region.level === 'district' ? (find(region.cityCode)?.name ?? '') : null;
  const trailOf = (selected: Region | null): readonly RegionTrailItem[] => {
    if (!selected) {
      return [provinceTrail];
    }
    const city = { code: selected.cityCode, name: find(selected.cityCode)?.name ?? '' };
    return selected.level === 'city'
      ? [provinceTrail, city]
      : [provinceTrail, city, { code: selected.code, name: selected.name }];
  };
  const search = (keyword: string): Region[] => {
    const text = keyword.trim();
    if (!text) {
      return [];
    }
    return allRegions.filter(region => pathOf(region).includes(text)).slice(0, SEARCH_LIMIT);
  };

  // 无下级的叶子节点省略 children，ElCascader 不会拉出空子菜单
  const cityOptions: RegionCascaderOption[] = cities.map(city => {
    const children = districtsOfCity(city.code).map(district => ({ value: district.code, label: district.name }));
    return children.length > 0
      ? { value: city.code, label: city.name, children }
      : { value: city.code, label: city.name };
  });
  const provinceOptions: RegionCascaderOption[] = [
    cityOptions.length > 0
      ? { value: province.code, label: province.name, children: cityOptions }
      : { value: province.code, label: province.name }
  ];

  return {
    province,
    cities,
    districtsOf: districtsOfCity,
    find,
    pathOf,
    parentCityName: parentCityNameOf,
    trailOf,
    search,
    cascaderOptions: ({ includeProvince = false } = {}) => (includeProvince ? provinceOptions : cityOptions)
  };
}

/** 本地静态区划目录（13 市 95 区县），供指标 AI 计算、开发样例及无查询缓存的离线单测使用 */
export const LOCAL_REGION_CATALOG: RegionCatalog = createRegionCatalog(DEFAULT_PROVINCE, catalog);

/** 江苏的 13 个市，顺序沿用旧项目 */
export const JIANGSU_CITIES = LOCAL_REGION_CATALOG.cities;

/** 某个市的区县；不是市的代码时为空 */
export function districtsOf(cityCode: string): readonly Region[] {
  return LOCAL_REGION_CATALOG.districtsOf(cityCode);
}

export function findRegion(code: string): Region | undefined {
  return LOCAL_REGION_CATALOG.find(code);
}

/** 区划的路径，如"南京市 / 玄武区"；市只有自己的名称 */
export function regionPath(region: Region): string {
  return LOCAL_REGION_CATALOG.pathOf(region);
}

/** 区县所在的市的名称；市自己为 null */
export function parentCityName(region: Region): string | null {
  return LOCAL_REGION_CATALOG.parentCityName(region);
}

/** 当前选择的各级，从江苏省开始，最后一级是选中的区划（ADR 0053 第 4 节，设计稿 5D.4） */
export function regionTrail(selected: Region | null): readonly RegionTrailItem[] {
  return LOCAL_REGION_CATALOG.trailOf(selected);
}

/** 去掉名称末尾的"市"，如"南京市"显示为"南京" */
export function shortRegionName(name: string): string {
  return name.replace(/市$/, '');
}

/**
 * 搜索：路径包含关键字的区划，按目录顺序，最多 20 条。旧项目把完全相同的排在前面，是因为"江苏省"一项包含所有关键字；
 * 目录里没有这一项，完全相同的本来就排在最前
 */
export function searchRegions(keyword: string): Region[] {
  return LOCAL_REGION_CATALOG.search(keyword);
}
