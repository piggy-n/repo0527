import type { RegionCascaderOption, RegionCatalog, RegionLevel } from '@/shared/map/region/region-catalog';
import type { QueryRequest } from './api';
import type { LayerRun } from './composables/useQueryResults';

/** 自定义统计行政区划选择器的可选态描述 */
export interface SelectableCustomRegionScope {
  readonly kind: 'selectable';
  readonly baseCode: string;
  readonly baseName: string;
  /** 省级快照提供市/区县两列，市级快照提供单列区县 */
  readonly levelMode: 'two-level' | 'district-only';
  readonly options: readonly RegionCascaderOption[];
  readonly cityCodes: ReadonlySet<string>;
  readonly districtCodes: ReadonlySet<string>;
  readonly allowedCodes: ReadonlySet<string>;
  readonly codeToName: ReadonlyMap<string, string>;
  readonly placeholder: string;
}

/** 自定义统计行政区划选择器的作用域描述（严格绑定上次已执行查询的快照） */
export type CustomRegionScope =
  | SelectableCustomRegionScope
  | {
      readonly kind: 'locked';
      readonly reason: 'leaf' | 'spatial';
      readonly label: string;
      readonly tooltip: string;
    };

/** 将同级选中的市或区县代码整理为后端 query-stat 可接收的 xzqdm 参数 */
export interface CustomRegionResolution {
  readonly xzqdm: string;
  /** 是否相对主查询基准进一步缩小了范围 */
  readonly narrowed: boolean;
  /** 规范化后留存的同级区划代码（空数组表示未缩小、按基准范围统计） */
  readonly selectedCodes: readonly string[];
  /** 当前已选区划所属层级（null 表示未选择） */
  readonly level: RegionLevel | null;
}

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

/** 判断单个代码在当前作用域下的行政区划层级 */
export function codeLevelInScope(scope: SelectableCustomRegionScope, code: string): RegionLevel | null {
  if (scope.cityCodes.has(code)) {
    return 'city';
  }
  if (scope.districtCodes.has(code)) {
    return 'district';
  }
  return null;
}

/** 推导当前已选区划列表锁定的行政区划层级（同次统计仅允许同一层级） */
export function regionSelectionLevelOf(
  scope: SelectableCustomRegionScope,
  codes: readonly string[]
): RegionLevel | null {
  for (const code of codes) {
    const level = codeLevelInScope(scope, code);
    if (level !== null) {
      return level;
    }
  }
  return null;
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
    const cityCodes = new Set<string>();
    const districtCodes = new Set<string>();
    const allowedCodes = new Set<string>();
    const codeToName = new Map<string, string>();
    for (const city of options) {
      cityCodes.add(city.value);
      allowedCodes.add(city.value);
      codeToName.set(city.value, city.label);
      for (const district of city.children ?? []) {
        districtCodes.add(district.value);
        allowedCodes.add(district.value);
        codeToName.set(district.value, district.label);
      }
    }
    return {
      kind: 'selectable',
      baseCode,
      baseName: catalog.province.name,
      levelMode: 'two-level',
      options,
      cityCodes,
      districtCodes,
      allowedCodes,
      codeToName,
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
  const districtCodes = new Set(districts.map(district => district.code));
  const codeToName = new Map(districts.map(district => [district.code, district.name]));
  return {
    kind: 'selectable',
    baseCode: region.code,
    baseName: region.name,
    levelMode: 'district-only',
    options,
    cityCodes: new Set(),
    districtCodes,
    allowedCodes: districtCodes,
    codeToName,
    placeholder: `全部（${region.name}）`
  };
}

/**
 * 推导发送给后端 /query-stat/aggregate 与 /export 的 xzqdm：
 * - 空选时回落为主查询基准单码（如 320000 / 320100）
 * - 严格禁止跨级混选：仅保留与首个合法代码同层级的区划，去重后按逗号拼接透传，不设数量上限
 */
export function resolveCustomRegionXzqdm(
  scope: CustomRegionScope,
  rawSelected: readonly string[]
): CustomRegionResolution {
  if (scope.kind !== 'selectable') {
    return { xzqdm: '', narrowed: false, selectedCodes: [], level: null };
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  let lockedLevel: RegionLevel | null = null;
  for (const code of rawSelected) {
    if (!scope.allowedCodes.has(code) || seen.has(code)) {
      continue;
    }
    const level = codeLevelInScope(scope, code);
    if (level === null) {
      continue;
    }
    if (lockedLevel === null) {
      lockedLevel = level;
    } else if (level !== lockedLevel) {
      continue;
    }
    seen.add(code);
    unique.push(code);
  }
  if (unique.length === 0) {
    return { xzqdm: scope.baseCode, narrowed: false, selectedCodes: [], level: null };
  }
  return { xzqdm: unique.join(','), narrowed: true, selectedCodes: unique, level: lockedLevel };
}

/** 切换单个行政区划节点的勾选态：禁止跨级混选且勾选设区市绝不联动子区县 */
export function toggleCustomRegionCode(
  scope: SelectableCustomRegionScope,
  current: readonly string[],
  code: string
): readonly string[] {
  const targetLevel = codeLevelInScope(scope, code);
  if (targetLevel === null) {
    return current;
  }
  const lockedLevel = regionSelectionLevelOf(scope, current);
  if (lockedLevel !== null && lockedLevel !== targetLevel) {
    return current;
  }
  if (current.includes(code)) {
    return current.filter(item => item !== code);
  }
  return [...current, code];
}

/** 设区市列「全选 / 取消全选」：仅在未选或已选市级时生效，传入 targetCodes 时仅操作当前可见子集并保留其余已选项 */
export function toggleAllCustomCities(
  scope: SelectableCustomRegionScope,
  current: readonly string[],
  targetCodes?: readonly string[]
): readonly string[] {
  if (scope.levelMode !== 'two-level') {
    return current;
  }
  const lockedLevel = regionSelectionLevelOf(scope, current);
  if (lockedLevel === 'district') {
    return current;
  }
  const allCities = scope.options.map(option => option.value);
  const targets =
    targetCodes === undefined ? allCities : allCities.filter(code => targetCodes.includes(code));
  if (targets.length === 0) {
    return current;
  }
  const selectedSet = new Set(current);
  const allSelected = targets.every(code => selectedSet.has(code));
  if (allSelected) {
    const removeSet = new Set(targets);
    return current.filter(code => !removeSet.has(code));
  }
  const next = [...current];
  for (const code of targets) {
    if (!selectedSet.has(code)) {
      next.push(code);
    }
  }
  return next;
}

/** 指定设区市下区县列（或市级快照单列）「全选 / 取消全选」：保留跨市或筛选外已选的其他区县 */
export function toggleAllCustomDistricts(
  scope: SelectableCustomRegionScope,
  current: readonly string[],
  cityCode?: string,
  targetCodes?: readonly string[]
): readonly string[] {
  const lockedLevel = regionSelectionLevelOf(scope, current);
  if (lockedLevel === 'city') {
    return current;
  }
  const baseDistricts =
    scope.levelMode === 'district-only'
      ? scope.options.map(option => option.value)
      : (scope.options.find(option => option.value === cityCode)?.children?.map(child => child.value) ?? []);
  const targetDistricts =
    targetCodes === undefined ? baseDistricts : baseDistricts.filter(code => targetCodes.includes(code));
  if (targetDistricts.length === 0) {
    return current;
  }
  const selectedSet = new Set(current);
  const allSelected = targetDistricts.every(code => selectedSet.has(code));
  if (allSelected) {
    const removeSet = new Set(targetDistricts);
    return current.filter(code => !removeSet.has(code));
  }
  const next = [...current];
  for (const code of targetDistricts) {
    if (!selectedSet.has(code)) {
      next.push(code);
    }
  }
  return next;
}
