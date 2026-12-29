import type { RegionCascaderOption, RegionCatalog } from '@/shared/map/region/region-catalog';
import type { QueryRequest } from './api';
import type { LayerRun } from './composables/useQueryResults';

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

/** 将独立选中的市/区划代码整理为后端 query-stat 可接收的 xzqdm 参数（不做数量限制与父子折叠） */
export interface CustomRegionResolution {
  readonly xzqdm: string;
  /** 是否相对主查询基准进一步缩小了范围 */
  readonly narrowed: boolean;
  /** 规范化后留存的区划代码（空数组表示未缩小、按基准范围统计） */
  readonly selectedCodes: readonly string[];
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

/** 收集当前作用域下全部可选节点代码（支持父子独立勾选，市级与区县级均计入） */
function collectAllCodes(options: readonly RegionCascaderOption[], out: Set<string>): void {
  for (const node of options) {
    out.add(node.value);
    if (node.children && node.children.length > 0) {
      collectAllCodes(node.children, out);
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
    collectAllCodes(options, allowedCodes);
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
 * - 空选时回落为主查询基准单码（如 320000 / 320100）
 * - 非空时剔除越界项并去重，直接按独立选中的市/区县代码逗号拼接透传，不设数量上限
 */
export function resolveCustomRegionXzqdm(
  scope: CustomRegionScope,
  rawSelected: readonly string[]
): CustomRegionResolution {
  if (scope.kind !== 'selectable') {
    return { xzqdm: '', narrowed: false, selectedCodes: [] };
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const code of rawSelected) {
    if (scope.allowedCodes.has(code) && !seen.has(code)) {
      seen.add(code);
      unique.push(code);
    }
  }
  if (unique.length === 0) {
    return { xzqdm: scope.baseCode, narrowed: false, selectedCodes: [] };
  }
  return { xzqdm: unique.join(','), narrowed: true, selectedCodes: unique };
}
