import {
  type ExpressionSpecification,
  type LayerSpecification,
  type SourceSpecification,
  validateStyleMin
} from '@maplibre/maplibre-gl-style-spec';
import type { StyleGroup, StyleImage, StyleImages } from '@mx/map-core';
import type { Resource, ResourceCatalog, ResourceGeometry } from './catalog';
import { defaultFilterOf, type FeatureFilter, filterExpression, NO_FILTER, normalizedFilter } from './feature-filter';
import { filterFieldsOf, type FilterFieldsOf } from './filter-fields';
import { type LabelEmphasis, labelsGroupOf, type LabelTarget, pointReach, resourceLabelLayer } from './labels';
import { type BadgeAnchors, type BadgeTarget, NO_POINTS } from './overlay-badges';
import { noSymbolOverride, type ResourceSymbolOverride, type SymbolOverrideOf } from './resource-symbols';
import {
  DEFAULT_OPACITY,
  overlayStyleLayers,
  pointLooks,
  pointTints,
  type ResourceStyle,
  resourceLabel,
  resourceStyleLayers,
  resourceStyle,
  SOURCE_MAXZOOM,
  sourceLayerOf,
  themeChoices,
  tilesetOf
} from './style-registry';
import { isBodyLayerSuffix, type ResourceLayerPart, sdfOpacity } from './symbols';
import {
  type BadgeStyle,
  drawsBadge,
  overlayCondition,
  overlayIdOfSuffix,
  overlaySuffix,
  type ValueOverlay,
  valueOverlaysOf,
  type ValueOverlaysOf
} from './value-overlays';

// 资源图层的显示状态与分组推导（ADR 0041 第 3、4 节），都是纯函数；拥有者 useResourceLayers 持有状态并调用它们

/** 分组名；数据源和图层的 ID 以它为前缀（ADR 0027） */
export const RESOURCES_GROUP = 'resources';

const ID_PREFIX = `${RESOURCES_GROUP}-`;

/** 资源的数据源 ID，也是它的图层 ID（MapLibre 里数据源和图层的 ID 互不冲突） */
export function resourceSourceId(code: string): string {
  return `${ID_PREFIX}${code}`;
}

/** 资源的叠加项徽标的数据源（GeoJSON，每块地一个点）；后缀不落进主图层、叠加项图层的判断 */
export function resourceBadgeSourceId(code: string): string {
  return `${resourceSourceId(code)}-badges`;
}

/** 徽标锚点的键：瓦片集和瓦片图层名，换年份时作废；不随专题、透明度、过滤变 */
export function badgeKeyOf(code: string, year: number): string {
  return `${tilesetOf(code, year)}/${sourceLayerOf(code, year)}`;
}

// 资源的图层 ID 去掉资源的部分剩下的后缀；主图层、别的资源的图层为 null
function suffixOf(code: string, layerId: string): string | null {
  const id = resourceSourceId(code);
  return layerId.startsWith(`${id}-`) ? layerId.slice(id.length + 1) : null;
}

/**
 * 这个资源画出要素本身的图层：主图层和线按线型拆出的图层，每个要素只在其中一层；纹理、描边、叠加项的图层不算。
 * 框选的估数只数这些图层，换符号时估数不变（ADR 0050 第 2 节）
 */
export function isResourceBodyLayer(code: string, layerId: string): boolean {
  const suffix = suffixOf(code, layerId);
  return layerId === resourceSourceId(code) || (suffix !== null && isBodyLayerSuffix(suffix));
}

/** 这个资源的图层是哪个叠加项的（描边、衬底、徽标、承载层）；不是叠加项的图层为 null。打印的图例、框选按它区分 */
export function overlayIdOfLayer(code: string, layerId: string): string | null {
  const suffix = suffixOf(code, layerId);
  return suffix === null ? null : overlayIdOfSuffix(suffix);
}

/** 瓦片的基础地址：MapLibre 在 Worker 里请求瓦片，要绝对地址；后面直接拼瓦片集和 {z}/{x}/{y}，不经过 URL（会转义花括号） */
export function resourceTileBase(apiBaseUrl: string, origin: string): string {
  return new URL(`${apiBaseUrl}/api/tiles/`, origin).href;
}

/** 一个资源的显示状态 */
export interface ResourceDisplay {
  /** 已加入当前地图（ADR 0157）；移出时其他设置保留，再加入时沿用 */
  readonly added: boolean;
  /** 显示：当前图层里行首的复选框，只对已加入的资源起作用 */
  readonly checked: boolean;
  /** 0～1 */
  readonly opacity: number;
  /** 资源的年份之一 */
  readonly year: number;
  /** 显示标注（ADR 0160）：只对画在地图上、登记了标注字段的资源起作用；默认都不开（用户 2026-11-16） */
  readonly labeled: boolean;
  /** 要素过滤（ADR 0173）：按字段勾着的取值，NO_FILTER 是不过滤；和透明度一样按资源、按套记下 */
  readonly filter: FeatureFilter;
}

/** 按 code 的显示状态；连同它所基于的目录放在一起，推导只读这一份，不会读到目录换了、状态还没合并的中间态 */
export interface ResourceLayersState {
  /** 目录还没加载时为 null */
  readonly catalog: ResourceCatalog | null;
  readonly displays: ReadonlyMap<string, ResourceDisplay>;
  /**
   * 叠放顺序，包括没加入的：已加入的按它从上到下画在地图上，新加入的插到给出的位置（默认最前，ADR 0161）；和目录树的顺序无关
   * （ADR 0157，取代 ADR 0118）
   */
  readonly order: readonly string[];
}

export const EMPTY_RESOURCE_LAYERS: ResourceLayersState = Object.freeze({
  catalog: null,
  displays: new Map(),
  order: []
});

/** 资源最新的一年：目录保证年份升序、至少一年 */
export function latestYear(resource: Resource): number {
  return resource.years[resource.years.length - 1];
}

// 登记表里默认勾选的资源（地类图斑）默认加入并显示；过滤字段登记了默认勾选的，按它过滤
function defaultDisplay(resource: Resource, fieldsOf: FilterFieldsOf): ResourceDisplay {
  const shown = resourceStyle(resource.code).checked ?? false;
  const filter = defaultFilterOf(fieldsOf(resource.code));
  return { added: shown, checked: shown, opacity: DEFAULT_OPACITY, year: latestYear(resource), labeled: false, filter };
}

/** 画在地图上：已加入当前地图并且显示 */
export function isDrawn(display: ResourceDisplay | undefined): boolean {
  return display !== undefined && display.added && display.checked;
}

/**
 * 画出标注（ADR 0160）：资源画在地图上、开着标注、看得见。透明度为 0 时不画：看不见的文字照样占着避让的位置，
 * 会挤掉别的标注，也会被点到
 */
export function isLabelShown(display: ResourceDisplay | undefined): display is ResourceDisplay {
  return isDrawn(display) && display?.labeled === true && display.opacity > 0;
}

/** 当前地图里的资源（包括隐藏的），按叠放顺序从上到下 */
export function addedCodes(state: ResourceLayersState): string[] {
  return state.order.filter(code => state.displays.get(code)?.added === true);
}

// 有目录里没有的资源时抛错
function assertKnown(state: ResourceLayersState, codes: readonly string[]): void {
  const missing = codes.find(code => !state.displays.has(code));
  if (missing !== undefined) {
    throw new Error(`目录里没有资源 ${missing}`);
  }
}

/**
 * 加入当前地图（ADR 0157、0161）：没加入的按给出的先后整批插到已加入的资源里的第 at 位（默认最前，超出时接在最后）并显示，
 * 批内保持给出的先后；已加入的不动，不重复。没有要加入的时返回原来的状态对象；有目录里没有的资源、at 不是非负整数时抛错
 */
export function withAdded(state: ResourceLayersState, codes: readonly string[], at = 0): ResourceLayersState {
  assertKnown(state, codes);
  if (!(Number.isInteger(at) && at >= 0)) {
    throw new RangeError(`位置应是非负整数，收到 ${at}`);
  }
  const fresh = [...new Set(codes)].filter(code => state.displays.get(code)?.added === false);
  if (fresh.length === 0) {
    return state;
  }
  const displays = new Map(state.displays);
  for (const code of fresh) {
    const display = displays.get(code);
    if (display) {
      displays.set(code, { ...display, added: true, checked: true });
    }
  }
  const moved = new Set(fresh);
  const added = addedCodes(state);
  const rest = state.order.filter(code => !moved.has(code) && state.displays.get(code)?.added !== true);
  return { ...state, displays, order: [...added.toSpliced(at, 0, ...fresh), ...rest] };
}

/**
 * 移出当前地图：透明度、年份等设置保留，再加入时沿用；没加入的忽略。
 * 没有要移出的时返回原来的状态对象；有目录里没有的资源时抛错
 */
export function withRemoved(state: ResourceLayersState, codes: readonly string[]): ResourceLayersState {
  assertKnown(state, codes);
  const removing = codes.filter(code => state.displays.get(code)?.added === true);
  if (removing.length === 0) {
    return state;
  }
  const displays = new Map(state.displays);
  for (const code of removing) {
    const display = displays.get(code);
    if (display) {
      displays.set(code, { ...display, added: false });
    }
  }
  return { ...state, displays };
}

/**
 * 在当前地图里把资源挪到第 to 位（在已加入的资源里从上往下数，从 0 开始）：已加入的按新的先后排在最前，没加入的跟在后面。
 * 位置不变时返回原来的状态对象；资源没加入、位置越界时抛错
 */
export function withMoved(state: ResourceLayersState, code: string, to: number): ResourceLayersState {
  const added = addedCodes(state);
  const from = added.indexOf(code);
  if (from === -1) {
    throw new Error(`资源 ${code} 不在当前地图里`);
  }
  if (!(Number.isInteger(to) && to >= 0 && to < added.length)) {
    throw new RangeError(`位置应在 0～${added.length - 1} 之间，收到 ${to}`);
  }
  if (from === to) {
    return state;
  }
  const reordered = added.toSpliced(from, 1).toSpliced(to, 0, code);
  const rest = state.order.filter(other => state.displays.get(other)?.added !== true);
  return { ...state, order: [...reordered, ...rest] };
}

// 年份仍在资源的年份里就保留，否则改用最新的一年；过滤条件按现在能过滤的字段整理（ADR 0173），不换成默认的条件；
// 加入、勾选和透明度保留
function keptDisplay(display: ResourceDisplay, resource: Resource, fieldsOf: FilterFieldsOf): ResourceDisplay {
  const year = resource.years.includes(display.year) ? display.year : latestYear(resource);
  const filter = normalizedFilter(fieldsOf(resource.code), display.filter);
  return year === display.year && filter === display.filter ? display : { ...display, year, filter };
}

// 已有的资源保持原来的顺序，新出现的按目录的顺序排在最后
function mergedOrder(previous: readonly string[], catalog: ResourceCatalog): string[] {
  const order = previous.filter(code => catalog.resources.has(code));
  const existing = new Set(order);
  return [...order, ...[...catalog.resources.keys()].filter(code => !existing.has(code))];
}

/**
 * 目录（重新）加载后按资源合并显示状态（ADR 0041 第 3 节）：仍有的资源保留加入、勾选、透明度、过滤和顺序，年份不再有效时改用最新的一年；
 * 新出现的用登记表的默认值（过滤是登记的默认勾选），排在最后；目录里没有了的删掉。顺序不再按目录树整理（ADR 0157）。
 * 持久化恢复的状态同样经过这里，不直接使用存下的值；fieldsOf 只有测试换掉
 */
export function mergeDisplayState(
  previous: ResourceLayersState,
  catalog: ResourceCatalog,
  fieldsOf: FilterFieldsOf = filterFieldsOf
): ResourceLayersState {
  if (previous.catalog === catalog) {
    return previous;
  }
  const displays = new Map<string, ResourceDisplay>();
  for (const resource of catalog.resources.values()) {
    const display = previous.displays.get(resource.code);
    const merged = display ? keptDisplay(display, resource, fieldsOf) : defaultDisplay(resource, fieldsOf);
    displays.set(resource.code, merged);
  }
  return { catalog, displays, order: mergedOrder(previous.order, catalog) };
}

// 批量设置年份固定列出的年份（ADR 0094）：数据里还没有时也列出
const FIXED_BATCH_YEARS: readonly number[] = [2020, 2021];

/**
 * 批量设置年份可选的年份（ADR 0052 第 2 节、ADR 0094）：多年份资源的年份并集，加上固定的 2020、2021，新的在前；
 * 其他只出现在单年份资源里的年份不列出；目录还没加载时没有
 */
export function batchYearOptions(catalog: ResourceCatalog | null): number[] {
  if (!catalog) {
    return [];
  }
  const years = new Set(FIXED_BATCH_YEARS);
  for (const resource of catalog.resources.values()) {
    if (resource.years.length > 1) {
      resource.years.forEach(year => years.add(year));
    }
  }
  return [...years].toSorted((a, b) => b - a);
}

/**
 * 批量设置年份后的显示状态（ADR 0052 第 2 节）：有这一年的资源不论是否加入、显示都切过去，其他不变；
 * 没有资源要改时（包括没有任何资源有这一年，ADR 0094）返回原来的状态对象；年份不是整数时抛错
 */
export function withYearForAll(state: ResourceLayersState, year: number): ResourceLayersState {
  if (!Number.isInteger(year)) {
    throw new RangeError(`年份应是整数，收到 ${year}`);
  }
  const displays = new Map(state.displays);
  let changed = false;
  for (const { code, years } of state.catalog?.resources.values() ?? []) {
    const display = displays.get(code);
    if (display && years.includes(year) && display.year !== year) {
      displays.set(code, { ...display, year });
      changed = true;
    }
  }
  return changed ? { ...state, displays } : state;
}

// fill 图层要限定为面：MapLibre 会把线也当成环填充（城镇村等用地的瓦片里夹着退化的线）
const GEOMETRY_FILTERS: Readonly<Record<ResourceGeometry, ExpressionSpecification>> = {
  fill: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
  line: ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
  circle: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false]
};

interface ResourceEntry {
  /** 矢量数据源，有徽标要画时还有徽标数据源 */
  readonly sources: Readonly<Record<string, SourceSpecification>>;
  /**
   * 主图层，以及按需拆出的纹理图层、描边图层（ADR 0045 第 2 节），叠加项的图层接在后面（点的小标也在这里，同在矢量数据源上），
   * 面的徽标在这个资源的最上面，从下到上
   */
  readonly layers: readonly LayerSpecification[];
  readonly images: StyleImages;
}

// 要素的过滤：几何类型，加上要素过滤的条件（ADR 0173）；资源的图层和标注图层都用它
function featureFilterOf(resource: Resource, filter: FeatureFilter): ExpressionSpecification {
  const geometry = GEOMETRY_FILTERS[resource.geometry];
  const condition = filterExpression(resource.code, filter);
  return condition ? ['all', geometry, condition] : geometry;
}

// 共用的部分：数据源、瓦片图层名、最小级别
type LayerCommon = Pick<LayerSpecification & { type: 'fill' }, 'source' | 'source-layer' | 'minzoom'>;

// 一个图层的 ID：主图层同数据源，拆出的图层加后缀
const partLayerId = (id: string, part: ResourceLayerPart) => (part.suffix ? `${id}-${part.suffix}` : id);

// 一个图层：ID 按后缀区分，按线型拆开的图层在要素的过滤之外再按要素的线型过滤，透明度乘在各几何类型的不透明度上
function layerOf(
  part: ResourceLayerPart,
  id: string,
  common: LayerCommon,
  featureFilter: ExpressionSpecification,
  opacity: number
): LayerSpecification {
  const layerId = partLayerId(id, part);
  const filter: ExpressionSpecification = part.filter ? ['all', featureFilter, part.filter] : featureFilter;
  const shared = { ...common, id: layerId, filter };
  if (part.type === 'fill') {
    // 只供查询的承载层不画：常量 0 时 MapLibre 不画这一层，查询照常（不看透明度）
    return { ...shared, type: 'fill', paint: { ...part.paint, 'fill-opacity': part.queryOnly ? 0 : opacity } };
  }
  if (part.type === 'line') {
    const paint = { ...part.paint, 'line-opacity': opacity };
    return { ...shared, type: 'line', layout: part.layout, paint };
  }
  if (part.type === 'fill-extrusion') {
    // 拉伸的不透明度只能是常量（或按级别），资源的透明度正好是常量
    return { ...shared, type: 'fill-extrusion', paint: { ...part.paint, 'fill-extrusion-opacity': opacity } };
  }
  // 点、点的小标的 symbol 图层（ADR 0159）：图标的透明度同时作用于填充和描边，有字时字也一样（SDF，同标注）
  const text = 'text-field' in part.layout ? { 'text-opacity': sdfOpacity(opacity) } : {};
  const paint = { ...part.paint, 'icon-opacity': sdfOpacity(opacity), ...text };
  return { ...shared, type: 'symbol', layout: part.layout, paint };
}

// 叠加项的徽标图层：画在资源的徽标数据源上，一块地一个点，点上带着图斑的属性。几何的过滤由承载层负责（查到的都是面），
// 要素过滤（ADR 0173）的条件在点上照样求值，过滤收窄时立即生效；级别、透明度跟着资源
function badgeLayer(
  code: string,
  overlay: ValueOverlay,
  { layout, paint }: BadgeStyle,
  { opacity, filter }: ResourceDisplay,
  zoomRange: { readonly minzoom?: number }
): LayerSpecification {
  const condition = filterExpression(code, filter);
  const hit = overlayCondition(overlay);
  const text = 'text-field' in layout ? { 'text-opacity': sdfOpacity(opacity) } : {};
  return {
    id: `${resourceSourceId(code)}-${overlaySuffix(overlay.id, 'badge')}`,
    type: 'symbol',
    source: resourceBadgeSourceId(code),
    ...zoomRange,
    filter: condition ? ['all', hit, condition] : hit,
    layout,
    paint: { ...paint, 'icon-opacity': sdfOpacity(opacity), ...text }
  };
}

// 有最小显示级别的资源，数据源和图层用同一个最小级别：更低的级别不请求瓦片。
// 叠加项的图层接在资源自己的图层后面，过滤、级别、透明度都跟着资源；面有徽标要画时另有徽标数据源，徽标图层在这个资源的最上面；
// 点的改色在主图层的 icon-color 里，不加图层，点的小标在矢量数据源上、接在点图层后面，不建徽标数据源。
// 徽标数据源一直留着（没有锚点、锚点的键对不上时是 NO_POINTS），不随锚点反复增删。
// extruded 时登记了拉伸的面换成同 ID 的 fill-extrusion 主图层（resourceStyleLayers），数据源、过滤、级别照旧
function resourceEntry(
  resource: Resource,
  display: ResourceDisplay,
  tileBase: string,
  style: ResourceStyle,
  override: ResourceSymbolOverride | undefined,
  overlaysOf: ValueOverlaysOf,
  badges: BadgeAnchors | undefined,
  extruded: boolean
): ResourceEntry {
  const { code, minzoom } = resource;
  const { opacity, year, filter } = display;
  const id = resourceSourceId(code);
  const { promoteId } = style;
  const zoomRange = minzoom === undefined ? {} : { minzoom };
  const sources: Record<string, SourceSpecification> = {
    [id]: {
      type: 'vector',
      tiles: [`${tileBase}${tilesetOf(code, year)}/{z}/{x}/{y}.pbf`],
      maxzoom: SOURCE_MAXZOOM,
      ...zoomRange,
      ...(promoteId === undefined ? {} : { promoteId })
    }
  };
  const common: LayerCommon = { source: id, 'source-layer': sourceLayerOf(code, year), ...zoomRange };
  const features = featureFilterOf(resource, filter);
  // 点的改色包在主图层的 icon-color 里，不另加图层：本体图层、框选估数、标注、点选、三维插槽都不变
  const tints = pointTints(resource, override, style, overlaysOf);
  const own = resourceStyleLayers(resource, style, override, tints, extruded);
  const overlays = overlaysOf(code).map(overlay => ({
    overlay,
    styled: overlayStyleLayers(resource, overlay, override, style)
  }));
  const styled = [own, ...overlays.map(item => item.styled)];
  const layers = styled.flatMap(item => item.parts).map(part => layerOf(part, id, common, features, opacity));
  const badgeLayers = overlays.flatMap(({ overlay, styled: { badge } }) =>
    badge ? [badgeLayer(code, overlay, badge, display, zoomRange)] : []
  );
  if (badgeLayers.length > 0) {
    const stored = badges?.get(code);
    sources[resourceBadgeSourceId(code)] = {
      type: 'geojson',
      data: stored?.key === badgeKeyOf(code, year) ? stored.data : NO_POINTS
    };
  }
  // 点的形状图片同一个形状是同一个对象，合并时重复的键不会换掉图片；没有叠加项时就是资源自己的图片
  const images: StyleImages =
    overlays.length === 0 ? own.images : Object.fromEntries(styled.flatMap(item => Object.entries(item.images)));
  return { sources, layers: [...layers, ...badgeLayers], images };
}

/**
 * 资源的标注图层要用的（ADR 0160）：数据源、瓦片图层名、要素的过滤（ADR 0173）、级别和透明度来自资源，样式是默认标注叠加覆盖；
 * 点资源的文字按画出的点让开。没有登记标注字段的资源为 null
 */
export function labelTargetOf(
  resource: Resource,
  { opacity, year, filter }: ResourceDisplay,
  override: ResourceSymbolOverride | undefined,
  style: ResourceStyle = resourceStyle(resource.code)
): LabelTarget | null {
  const label = resourceLabel(resource, override, style);
  if (!label) {
    return null;
  }
  const { code, geometry, minzoom } = resource;
  return {
    code,
    geometry,
    source: resourceSourceId(code),
    sourceLayer: sourceLayerOf(code, year),
    filter: featureFilterOf(resource, filter),
    minzoom,
    label,
    reach: geometry === 'circle' ? pointReach(pointLooks(resource, override, style)) : null,
    opacity
  };
}

// 校验的一种样子：专题按类别配色画出的图层，原因前面写专题名
interface ThemeVariant {
  readonly prefix: string;
  readonly override: ResourceSymbolOverride;
}

// 校验的维度：平面；登记了拉伸的面再加三维里拉伸的样子，原因前面写"三维："
const FLAT_ONLY = [false] as const;
const FLAT_AND_EXTRUDED = [false, true] as const;

/**
 * 逐个资源校验它的数据源和图层（ADR 0041 第 4 节），返回不合法的资源和原因；只在目录变化时调用。
 * 样式默认取登记表，参数留给测试；按默认符号校验，覆盖的取值已由拥有者和存储格式限定在合法范围（ADR 0044）。
 * 登记了标注字段的资源连同默认标注的图层一起校验（ADR 0160）；登记了专题的资源再逐个专题按类别配色校验，
 * 不合法的专题会让整个视图失败（ADR 0026），不能等用户切过去才暴露，原因前面写专题名。叠加项的图层和资源的图层一起校验。
 * 登记了拉伸的面每个专题再按三维里拉伸的样子校验一次，原因前面写"三维："
 */
export function validateCatalog(
  catalog: ResourceCatalog | null,
  tileBase: string,
  styleOf: (code: string) => ResourceStyle = resourceStyle,
  overlaysOf: ValueOverlaysOf = valueOverlaysOf
): ReadonlyMap<string, readonly string[]> {
  const invalid = new Map<string, readonly string[]>();
  for (const resource of catalog?.resources.values() ?? []) {
    const display = { added: true, checked: true, opacity: DEFAULT_OPACITY, year: latestYear(resource), labeled: true, filter: NO_FILTER };
    try {
      const style = styleOf(resource.code);
      const variants = [
        { prefix: '', override: undefined },
        ...themeChoices(style).flatMap(({ id, label }): ThemeVariant[] =>
          id === undefined ? [] : [{ prefix: `${label}：`, override: { theme: id, mode: 'classified' } }]
        )
      ];
      const dimensions = resource.geometry === 'fill' && style.extrusion ? FLAT_AND_EXTRUDED : FLAT_ONLY;
      const errors = variants.flatMap(({ prefix, override }) =>
        dimensions.flatMap(extruded => {
          // 不给锚点：徽标数据源是空的，徽标图层照样校验；标注图层二三维一样，只随平面校验一次
          const entry = resourceEntry(resource, display, tileBase, style, override, overlaysOf, undefined, extruded);
          const label = extruded ? null : labelTargetOf(resource, display, override, style);
          const layers = label ? [...entry.layers, resourceLabelLayer(label)] : [...entry.layers];
          const where = `${extruded ? '三维：' : ''}${prefix}`;
          const found = validateStyleMin({ version: 8, sources: entry.sources, layers });
          return found.map(({ message }) => `${where}${message}`);
        })
      );
      if (errors.length > 0) {
        invalid.set(resource.code, errors);
      }
    } catch (error) {
      // 结果在 computed 里使用，不能抛错（ADR 0028）
      invalid.set(resource.code, [String(error)]);
    }
  }
  return invalid;
}

export interface ResourcesGroupInput {
  readonly state: ResourceLayersState;
  /** 校验不通过的资源，不进入推导 */
  readonly invalid: ReadonlyMap<string, unknown>;
  readonly tileBase: string;
  /** 用户调整的符号（ADR 0044 第 4 节）；不传时都用默认符号 */
  readonly overrideOf?: SymbolOverrideOf;
  /** 叠加项的登记；不传时是 value-overlays.ts 的登记，参数留给测试 */
  readonly overlaysOf?: ValueOverlaysOf;
  /** 叠加项徽标的锚点（useOverlayBadges）；不传时徽标数据源都是空的，不画徽标 */
  readonly badges?: BadgeAnchors;
  /** 三维：登记了拉伸的面资源的主图层换成同 ID 的 fill-extrusion；不传时都是平面 */
  readonly extruded?: boolean;
}

/**
 * resources 分组：只有画在地图上（已加入并显示）且校验通过的资源，每个资源一个数据源（有徽标要画时另有徽标数据源）、
 * 一组图层；面板上排在前面的画在上面
 */
export function resourcesGroup({
  state,
  invalid,
  tileBase,
  overrideOf = noSymbolOverride,
  overlaysOf = valueOverlaysOf,
  badges,
  extruded = false
}: ResourcesGroupInput): StyleGroup {
  const sources: Record<string, SourceSpecification> = {};
  const layers: LayerSpecification[] = [];
  const images: Record<string, StyleImage> = {};
  // order 从上到下，样式里的图层从下到上
  for (const code of state.order.toReversed()) {
    const resource = state.catalog?.resources.get(code);
    const display = state.displays.get(code);
    if (resource && display && isDrawn(display) && !invalid.has(code)) {
      const style = resourceStyle(code);
      const entry = resourceEntry(resource, display, tileBase, style, overrideOf(code), overlaysOf, badges, extruded);
      Object.assign(sources, entry.sources);
      layers.push(...entry.layers);
      // 几个资源用到同一种花纹时是同一张图片
      Object.assign(images, entry.images);
    }
  }
  return Object.keys(images).length > 0 ? { sources, layers, images } : { sources, layers };
}

/**
 * 要放叠加项徽标的资源，从上到下：画在地图上、校验通过、有画徽标的叠加项（只叠在面上）；承载层的 ID 同 resourcesGroup。
 * 徽标画不画和覆盖无关（drawsBadge），不用传覆盖
 */
export function overlayBadgeTargets(
  state: ResourceLayersState,
  invalid: ReadonlyMap<string, unknown>,
  overlaysOf: ValueOverlaysOf = valueOverlaysOf
): BadgeTarget[] {
  return state.order.flatMap(code => {
    const resource = state.catalog?.resources.get(code);
    const display = state.displays.get(code);
    if (!resource || !display || !isDrawn(display) || invalid.has(code)) {
      return [];
    }
    const sourceId = resourceSourceId(code);
    const hitLayerIds = overlaysOf(code)
      .filter(overlay => drawsBadge(resource.geometry, overlay))
      .map(overlay => `${sourceId}-${overlaySuffix(overlay.id, 'hit')}`);
    if (hitLayerIds.length === 0) {
      return [];
    }
    return [{ code, sourceId, hitLayerIds, key: badgeKeyOf(code, display.year), minzoom: resource.minzoom }];
  });
}

/**
 * 三维模型层的插槽（ADR 0161）：给出的资源（从上到下）里画在地图上（已加入、显示、校验通过）的、最下面那个资源的最下面一层，
 * ID 同 resourcesGroup；都没画时为 undefined
 */
export function lowestLayerOf(
  state: ResourceLayersState,
  invalid: ReadonlyMap<string, unknown>,
  codes: readonly string[],
  overrideOf: SymbolOverrideOf = noSymbolOverride
): string | undefined {
  const code = codes.findLast(item => isDrawn(state.displays.get(item)) && !invalid.has(item));
  const resource = code === undefined ? undefined : state.catalog?.resources.get(code);
  if (code === undefined || !resource) {
    return undefined;
  }
  const [part] = resourceStyleLayers(resource, resourceStyle(code), overrideOf(code)).parts;
  return part && partLayerId(resourceSourceId(code), part);
}

export interface ResourceLabelsInput {
  readonly state: ResourceLayersState;
  /** 校验不通过的资源，不进入推导 */
  readonly invalid: ReadonlyMap<string, unknown>;
  /** 用户调整的符号和标注；不传时都用默认 */
  readonly overrideOf?: SymbolOverrideOf;
  /** 正在加强标注的要素：它所在资源的标注滤掉它（ADR 0160） */
  readonly emphasis?: LabelEmphasis | null;
}

/**
 * resource-labels 分组（ADR 0160）：画出标注（isLabelShown）、校验通过、登记了标注字段的资源，引用资源分组的数据源，
 * 和 resources 分组读同一份状态、同一轮提交；碰撞时点 > 线 > 面，同一种几何按面板的先后
 */
export function resourceLabelsGroup({
  state,
  invalid,
  overrideOf = noSymbolOverride,
  emphasis = null
}: ResourceLabelsInput): StyleGroup {
  const targets = state.order.flatMap(code => {
    const resource = state.catalog?.resources.get(code);
    const display = state.displays.get(code);
    if (!resource || !display || !isLabelShown(display) || invalid.has(code)) {
      return [];
    }
    const target = labelTargetOf(resource, display, overrideOf(code));
    return target ? [target] : [];
  });
  return labelsGroupOf(targets, emphasis);
}
