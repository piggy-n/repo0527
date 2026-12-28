import type { RegionCascaderOption, RegionCatalog } from '@/shared/map/region/region-catalog';
import type { QueryRequest } from './api';
import type { LayerRun } from './composables/useQueryResults';

/** 后端 query-stat 接口 xzqdm 字段最长 64 字符（9 个 6 位码加 8 个逗号为 62 字符） */
export const MAX_CUSTOM_REGION_COUNT = 9;

/** 自定义统计行政区划选择器的作用域描述（严格绑定上次已执行查询的快照） */
export type CustomRegionScope =
  | {
      readonly kind: 'selectable';
      readonly baseCode: string;
      readonly baseName: string;
      readonly options: readonly RegionCascaderOption[];
      readonly allowedCodes: ReadonlySet<string>;
      readonly placeholder: string;
    }
  | {
      readonly kind: 'locked';
      readonly reason: 'leaf' | 'spatial';
      readonly label: string;
      readonly tooltip: string;
    };

/** 将选中的末级区划代码折叠/校验为后端 query-stat 可接受的 xzqdm 参数 */
export type CustomRegionResolution =
  | {
      readonly ok: true;
      readonly xzqdm: string;
      /** 是否相对主查询基准进一步缩小了范围 */
      readonly narrowed: boolean;
      /** 规范化后留存的末级代码（空数组表示未缩小、按基准范围统计） */
      readonly selectedCodes: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

/** 生成本次查询快照的范围身份键；仅随已执行查询变化，不受左侧未提交草稿影响 */
export function snapshotScopeKeyOf(request: QueryRequest): string {
  if (request.kind === 'attribute') {
    return `attr:${request.xzqdm}`;
  }
  if (request.kind === 'geometry') {
    return `geom:${request.geometry}`;
  }
  return `shp:${request.fileId}`;
}

function collectLeafCodes(options: readonly RegionCascaderOption[], out: Set<string>): void {
  for (const node of options) {
    if (node.children && node.children.length > 0) {
      collectLeafCodes(node.children, out);
    } else {
      out.add(node.value);
    }
  }
}

/** 根据上次已执行查询的结果快照，推导自定义统计的行政区划可选范围与锁定态 */
export function deriveCustomRegionScope(run: LayerRun | null, catalog: RegionCatalog): CustomRegionScope {
  if (!run) {
    return { kind: 'locked', reason: 'spatial', label: '', tooltip: '' };
  }
  const { request, summary } = run;
  if (request.kind !== 'attribute') {
    return {
      kind: 'locked',
      reason: 'spatial',
      label: summary.scope.text,
      tooltip: '空间范围查询暂不支持按行政区划筛选'
    };
  }
  const baseCode = request.xzqdm;
  if (baseCode === catalog.province.code) {
    const options = catalog.cascaderOptions({ includeProvince: false });
    const allowedCodes = new Set<string>();
    collectLeafCodes(options, allowedCodes);
    return {
      kind: 'selectable',
      baseCode,
      baseName: catalog.province.name,
      options,
      allowedCodes,
      placeholder: `全部（${catalog.province.name}）`
    };
  }
  const region = catalog.find(baseCode);
  if (!region) {
    return {
      kind: 'locked',
      reason: 'leaf',
      label: summary.scope.text,
      tooltip: '当前查询范围不可继续筛选行政区划'
    };
  }
  const districts = region.level === 'city' ? catalog.districtsOf(region.code) : [];
  if (region.level === 'district' || districts.length === 0) {
    return {
      kind: 'locked',
      reason: 'leaf',
      label: catalog.pathOf(region),
      tooltip: '当前查询已限定至末级区县'
    };
  }
  const options: RegionCascaderOption[] = districts.map(district => ({
    value: district.code,
    label: district.name
  }));
  return {
    kind: 'selectable',
    baseCode: region.code,
    baseName: region.name,
    options,
    allowedCodes: new Set(districts.map(district => district.code)),
    placeholder: `全部（${region.name}）`
  };
}

/**
 * 推导发送给后端 /query-stat/aggregate 与 /export 的 xzqdm：
 * - 空选或全选当前基准范围 -> 回落为基准单码（如 320000 / 320100）
 * - 省级基准下恰好全选单个市的所有区县 -> 折叠为该市单码（如 320100），避免触发 64 字符上限
 * - 其余组合以逗号拼接末级 6 位代码；超过 MAX_CUSTOM_REGION_COUNT（9）时拒绝并给出提示
 */
export function resolveCustomRegionXzqdm(
  scope: CustomRegionScope,
  rawSelected: readonly string[],
  catalog: RegionCatalog
): CustomRegionResolution {
  if (scope.kind !== 'selectable') {
    return { ok: true, xzqdm: '', narrowed: false, selectedCodes: [] };
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const code of rawSelected) {
    if (scope.allowedCodes.has(code) && !seen.has(code)) {
      seen.add(code);
      unique.push(code);
    }
  }
  if (unique.length === 0 || unique.length === scope.allowedCodes.size) {
    return { ok: true, xzqdm: scope.baseCode, narrowed: false, selectedCodes: [] };
  }

  // 省级基准下如果刚好选中单个地市的全部末级区县，折叠为单个市级代码，兼容后端 64 字符校验与前缀查询
  if (scope.baseCode === catalog.province.code) {
    const cityCodes = new Set<string>();
    for (const code of unique) {
      const region = catalog.find(code);
      if (region) {
        cityCodes.add(region.cityCode);
      }
    }
    if (cityCodes.size === 1) {
      const [onlyCity] = cityCodes;
      if (onlyCity !== undefined) {
        const cityDistricts = catalog.districtsOf(onlyCity);
        if (cityDistricts.length > 0 && cityDistricts.every(district => seen.has(district.code))) {
          return { ok: true, xzqdm: onlyCity, narrowed: true, selectedCodes: unique };
        }
      }
    }
  }

  if (unique.length > MAX_CUSTOM_REGION_COUNT) {
    return { ok: false, reason: `当前最多同时选择 ${MAX_CUSTOM_REGION_COUNT} 个区县` };
  }
  return { ok: true, xzqdm: unique.join(','), narrowed: true, selectedCodes: unique };
}

/**
 * 校验级联草稿选值是否符合单市折叠或 9 区县上限规则（仅依赖 scope.options，用于下拉展开期间即时校验）
 */
export function validateCustomRegionSelection(
  scope: CustomRegionScope,
  rawSelected: readonly string[]
): { readonly ok: true; readonly selectedCodes: readonly string[] } | { readonly ok: false; readonly reason: string } {
  if (scope.kind !== 'selectable') {
    return { ok: true, selectedCodes: [] };
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const code of rawSelected) {
    if (scope.allowedCodes.has(code) && !seen.has(code)) {
      seen.add(code);
      unique.push(code);
    }
  }
  if (unique.length === 0 || unique.length === scope.allowedCodes.size) {
    return { ok: true, selectedCodes: [] };
  }
  if (unique.length <= MAX_CUSTOM_REGION_COUNT) {
    return { ok: true, selectedCodes: unique };
  }
  // 省级基准下恰好全选单个地市的全部区县时，后续会折叠为单个市级代码，因此放行
  const singleCityMatch = scope.options.some(node => {
    const children = node.children;
    if (!children || children.length === 0 || children.length !== unique.length) {
      return false;
    }
    return children.every(child => seen.has(child.value));
  });
  if (singleCityMatch) {
    return { ok: true, selectedCodes: unique };
  }
  return { ok: false, reason: `当前最多同时选择 ${MAX_CUSTOM_REGION_COUNT} 个区县` };
}
