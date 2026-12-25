import {
  type ExpressionSpecification,
  type LayerSpecification,
  validateStyleMin,
  type VectorSourceSpecification
} from '@maplibre/maplibre-gl-style-spec';
import { type StyleGroup, type StyleImage, type StyleImages, SWIPE_METADATA_KEY } from '@mx/map-core';
import type { Resource, ResourceCatalog, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import { SOURCE_MAXZOOM } from '@/shared/resource-catalog/min-zooms';
import { defaultFilterOf, type FeatureFilter, filterExpression, NO_FILTER, normalizedFilter } from './feature-filter';
import { filterFieldsOf, type FilterFieldsOf } from './filter-fields';
import { type LabelEmphasis, labelsGroupOf, type LabelTarget, pointReach, resourceLabelLayer } from './labels';
import {
  noSymbolOverride,
  type ResourceSymbolOverride,
  type SymbolOverrideOf,
  yearOutlineOverrideOf
} from './resource-symbols';
import {
  DEFAULT_OPACITY,
  fixedModeOf,
  overlayStyleLayers,
  pointLooks,
  pointTints,
  type ResourceStyle,
  resourceLabel,
  resourceStyleLayers,
  resourceStyle,
  sourceLayerOf,
  themeChoices,
  tilesetOf
} from './style-registry';
import { isBodyLayerSuffix, type ResourceLayerPart, sdfOpacity } from './symbols';
import { overlayIdOfSuffix, valueOverlaysOf, type ValueOverlaysOf } from './value-overlays';
import { type YearOutlineLook, yearOutlineLook, yearOutlineParts } from './year-styles';

// 资源图层的显示状态与分组推导（ADR 0041 第 3、4 节），都是纯函数；拥有者 useResourceLayers 持有状态并调用它们

/** 分组名；数据源和图层的 ID 以它为前缀（ADR 0027） */
export const RESOURCES_GROUP = 'resources';

const ID_PREFIX = `${RESOURCES_GROUP}-`;

/**
 * 资源一个年份的数据源 ID，也是它的主图层 ID（MapLibre 里数据源和图层的 ID 互不冲突）；每个画着的年份一个数据源（ADR 0195）
 */
export function resourceSourceId(code: string, year: number): string {
  return `${ID_PREFIX}${code}@${year}`;
}

// 资源的图层 ID：资源、年份，拆出的图层后面加后缀
const LAYER_ID = /^resources-(.+)@(\d+)(?:-(.+))?$/;

/** 资源图层 ID 里的资源、年份和后缀（主图层的后缀为 null）；不是资源的图层为 null */
export function parseResourceLayerId(
  layerId: string
): { readonly code: string; readonly year: number; readonly suffix: string | null } | null {
  const match = LAYER_ID.exec(layerId);
  return match ? { code: match[1], year: Number(match[2]), suffix: match[3] ?? null } : null;
}

// 这个资源（任一年份）的图层：后缀，主图层是 null；别的资源的图层为 undefined
function suffixOf(code: string, layerId: string): string | null | undefined {
  const parsed = parseResourceLayerId(layerId);
  return parsed?.code === code ? parsed.suffix : undefined;
}

/**
 * 这个资源（任一年份）画出要素本身的图层：主图层和线按线型拆出的图层，每个要素只在其中一层；纹理、描边、叠加项的图层不算。
 * 框选的估数只数这些图层，换符号时估数不变（ADR 0050 第 2 节）
 */
export function isResourceBodyLayer(code: string, layerId: string): boolean {
  const suffix = suffixOf(code, layerId);
  return suffix === null || (suffix !== undefined && isBodyLayerSuffix(suffix));
}

/** 这个资源的图层是哪个叠加项的（描边、衬底、徽标）；不是叠加项的图层为 null。打印的图例、框选按它区分 */
export function overlayIdOfLayer(code: string, layerId: string): string | null {
  const suffix = suffixOf(code, layerId);
  return suffix ? overlayIdOfSuffix(suffix) : null;
}

/** 瓦片的基础地址：MapLibre 在 Worker 里请求瓦片，要绝对地址；后面直接拼瓦片集和 {z}/{x}/{y}，不经过 URL（会转义花括号） */
export function resourceTileBase(apiBaseUrl: string, origin: string): string {
  return new URL(`${apiBaseUrl}/api/tiles/`, origin).href;
}

/** 资源选中的一个年份 */
export interface YearDisplay {
  readonly year: number;
  /** 显示：年份子行的复选框；资源本身隐藏时都不画 */
  readonly checked: boolean;
}

/** 一个资源的显示状态 */
export interface ResourceDisplay {
  /** 已加入当前地图（ADR 0157）；移出时其他设置保留，再加入时沿用 */
  readonly added: boolean;
  /** 显示：当前图层里行首的复选框，只对已加入的资源起作用 */
  readonly checked: boolean;
  /** 0～1 */
  readonly opacity: number;
  /** 选中的年份（ADR 0195）：资源的年份里的几个，按面板上的顺序（上面的画在上面）、不重复、至少一个；资源显示时只画勾着的 */
  readonly years: readonly YearDisplay[];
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
  const years = [{ year: latestYear(resource), checked: true }];
  return { added: shown, checked: shown, opacity: DEFAULT_OPACITY, years, labeled: false, filter };
}

/** 画在地图上：已加入当前地图、显示，并且至少勾着一个年份 */
export function isDrawn(display: ResourceDisplay | undefined): boolean {
  return display !== undefined && display.added && display.checked && display.years.some(({ checked }) => checked);
}

/** 画在地图上的年份，按面板上的顺序；资源没画在地图上时没有 */
export function drawnYears(display: ResourceDisplay | undefined): number[] {
  return display && isDrawn(display) ? display.years.filter(({ checked }) => checked).map(({ year }) => year) : [];
}

/** 代表这个资源的一年：画着的最上面的一年，都没画时是选中的第一年；标注、单个年份的图例和详情按它 */
export function shownYear(display: ResourceDisplay): number {
  return (display.years.find(({ checked }) => checked) ?? display.years[0]).year;
}

/** 卷帘时一个年份画在哪一侧（ADR 0195 第 2 节）；叠加时没有 */
export type SwipeSide = 'left' | 'right' | 'both';

/** 卷帘时各年份的一侧；叠加时不传 */
export type SwipeSideOf = (code: string, year: number) => SwipeSide;

/**
 * 卷帘的默认一侧：同一资源画着两年以上时最上面的一年在右、其余在左，只画着一年的两侧都有；没画着的按两侧
 */
export function defaultSwipeSide(display: ResourceDisplay | undefined, year: number): SwipeSide {
  const drawn = drawnYears(display);
  if (drawn.length < 2 || !drawn.includes(year)) {
    return 'both';
  }
  return year === drawn[0] ? 'right' : 'left';
}

/**
 * 资源一年的年份轮廓（ADR 0196 第 1 节、0197）：画着的年份打开了轮廓时画（只画一年也算），设置在资源的覆盖里，
 * 单独设过的年份用自己的；不画为 null
 */
export function resourceYearOutline(
  display: ResourceDisplay | undefined,
  year: number,
  override: ResourceSymbolOverride | undefined
): YearOutlineLook | null {
  return yearOutlineLook(drawnYears(display), year, yearOutlineOverrideOf(override, year));
}

// 资源的某一年要是这个资源的年份之一
function assertYear(resource: Resource, year: number): void {
  if (!resource.years.includes(year)) {
    throw new RangeError(`资源 ${resource.code} 没有 ${year} 年的数据，可选：${resource.years.join('、')}`);
  }
}

/** 选上一年并显示（ADR 0195）：插在第一个比它早的年份前面；已经选了的返回原来的对象；不是这个资源的年份时抛错 */
export function withYearAdded(display: ResourceDisplay, resource: Resource, year: number): ResourceDisplay {
  assertYear(resource, year);
  if (display.years.some(item => item.year === year)) {
    return display;
  }
  const at = display.years.findIndex(item => item.year < year);
  const years = display.years.toSpliced(at < 0 ? display.years.length : at, 0, { year, checked: true });
  return { ...display, years };
}

/** 把一年挪到年份里的第 to 位（ADR 0195，面板上拖动、上移下移）：位置不变时返回原来的对象；没选这一年、位置超出时抛错 */
export function withYearMoved(display: ResourceDisplay, year: number, to: number): ResourceDisplay {
  const from = display.years.findIndex(item => item.year === year);
  if (from < 0) {
    throw new Error(`没有选 ${year} 年`);
  }
  if (!Number.isInteger(to) || to < 0 || to >= display.years.length) {
    throw new RangeError(`位置 ${to} 超出了 0～${display.years.length - 1}`);
  }
  if (from === to) {
    return display;
  }
  const rest = display.years.toSpliced(from, 1);
  return { ...display, years: rest.toSpliced(to, 0, display.years[from]) };
}

/** 去掉一年：没选的返回原来的对象；只剩这一年时抛错（移除整个资源用移出） */
export function withYearRemoved(display: ResourceDisplay, year: number): ResourceDisplay {
  if (!display.years.some(item => item.year === year)) {
    return display;
  }
  if (display.years.length === 1) {
    throw new Error('至少要选一个年份');
  }
  return { ...display, years: display.years.filter(item => item.year !== year) };
}

/** 一年的显示、隐藏：值没变时返回原来的对象；没选这一年时抛错 */
export function withYearChecked(display: ResourceDisplay, year: number, checked: boolean): ResourceDisplay {
  const found = display.years.find(item => item.year === year);
  if (!found) {
    throw new Error(`没有选 ${year} 年`);
  }
  if (found.checked === checked) {
    return display;
  }
  return { ...display, years: display.years.map(item => (item.year === year ? { year, checked } : item)) };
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

// 选中的年份只留资源还有的，一个都不剩时改用最新的一年；过滤条件按现在能过滤的字段整理（ADR 0173），不换成默认的条件；
// 加入、勾选和透明度保留
function keptDisplay(display: ResourceDisplay, resource: Resource, fieldsOf: FilterFieldsOf): ResourceDisplay {
  const kept = display.years.filter(({ year }) => resource.years.includes(year));
  const years = kept.length === display.years.length ? display.years : kept;
  const filter = normalizedFilter(fieldsOf(resource.code), display.filter);
  if (years === display.years && filter === display.filter) {
    return display;
  }
  return { ...display, years: years.length > 0 ? years : [{ year: latestYear(resource), checked: true }], filter };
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

// fill 图层要限定为面：MapLibre 会把线也当成环填充（城镇村等用地的瓦片里夹着退化的线）
const GEOMETRY_FILTERS: Readonly<Record<ResourceGeometry, ExpressionSpecification>> = {
  fill: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
  line: ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
  circle: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false]
};

interface ResourceEntry {
  readonly id: string;
  readonly source: VectorSourceSpecification;
  /** 主图层，以及按需拆出的纹理图层、描边图层（ADR 0045 第 2 节），叠加项的图层接在后面（点的小标也在这里），从下到上 */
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

// 一个图层：ID 按后缀区分，按线型拆开的图层在要素的过滤之外再按要素的线型过滤，透明度乘在各几何类型的不透明度上；
// translucentFill 为 true（卷帘或区划裁剪）时，fill 图层不透明度封顶 0.999 避免进入 MapLibre 的 opaque pass
function layerOf(
  part: ResourceLayerPart,
  id: string,
  common: LayerCommon,
  featureFilter: ExpressionSpecification,
  opacity: number,
  translucentFill = false
): LayerSpecification {
  const layerId = partLayerId(id, part);
  const filter: ExpressionSpecification = part.filter ? ['all', featureFilter, part.filter] : featureFilter;
  const shared = { ...common, id: layerId, filter };
  if (part.type === 'fill') {
    const fillOpacity = translucentFill ? Math.min(opacity, TRANSLUCENT_MAX_OPACITY) : opacity;
    return { ...shared, type: 'fill', paint: { ...part.paint, 'fill-opacity': fillOpacity } };
  }
  if (part.type === 'line') {
    const paint = { ...part.paint, 'line-opacity': opacity };
    return { ...shared, type: 'line', layout: part.layout, paint };
  }
  if (part.type === 'circle') {
    // 点外面的圈（年份轮廓）：只有描边
    return { ...shared, type: 'circle', paint: { ...part.paint, 'circle-stroke-opacity': opacity } };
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

// 有最小显示级别的资源，数据源和图层用同一个最小级别：更低的级别不请求瓦片。
// 叠加项的图层接在资源自己的图层后面，过滤、级别、透明度都跟着资源；点的改色在主图层的 icon-color 里，不加图层，
// 点的小标在矢量数据源上、接在点图层后面。
// extruded 时登记了拉伸的面换成同 ID 的 fill-extrusion 主图层（resourceStyleLayers），数据源、过滤、级别照旧。
// 年份轮廓（outline，ADR 0196）接在最后，拉伸的面不画
function resourceEntry(
  resource: Resource,
  { opacity, filter }: Pick<ResourceDisplay, 'opacity' | 'filter'>,
  year: number,
  tileBase: string,
  style: ResourceStyle,
  override: ResourceSymbolOverride | undefined,
  overlaysOf: ValueOverlaysOf,
  extruded: boolean,
  outline: YearOutlineLook | null = null,
  translucentFill = false
): ResourceEntry {
  const id = resourceSourceId(resource.code, year);
  const { minzoom } = resource;
  const { promoteId } = style;
  const zoomRange = minzoom === undefined ? {} : { minzoom };
  const source: VectorSourceSpecification = {
    type: 'vector',
    tiles: [`${tileBase}${tilesetOf(resource.code, year)}/{z}/{x}/{y}.pbf`],
    maxzoom: SOURCE_MAXZOOM,
    ...zoomRange,
    ...(promoteId === undefined ? {} : { promoteId })
  };
  const common: LayerCommon = { source: id, 'source-layer': sourceLayerOf(resource.code, year), ...zoomRange };
  const features = featureFilterOf(resource, filter);
  // 点的改色包在主图层的 icon-color 里，不另加图层：本体图层、框选估数、标注、点选、三维插槽都不变
  const tints = pointTints(resource, override, style, overlaysOf);
  const own = resourceStyleLayers(resource, style, override, tints, extruded);
  const overlays = overlaysOf(resource.code).map(overlay => overlayStyleLayers(resource, overlay, override, style));
  const raised = extruded && resource.geometry === 'fill' && style.extrusion !== undefined;
  const reach = resource.geometry === 'circle' ? pointReach(pointLooks(resource, override, style)) : [];
  const outlineParts = outline && !raised ? yearOutlineParts(resource.geometry, outline, reach) : [];
  const parts = [...[own, ...overlays].flatMap(layers => layers.parts), ...outlineParts];
  // 点的形状图片同一个形状是同一个对象，合并时重复的键不会换掉图片；没有叠加项时就是资源自己的图片
  const images: StyleImages =
    overlays.length === 0
      ? own.images
      : Object.fromEntries([own, ...overlays].flatMap(layers => Object.entries(layers.images)));
  return {
    id,
    source,
    layers: parts.map(part => layerOf(part, id, common, features, opacity, translucentFill)),
    images
  };
}

/**
 * 资源的标注图层要用的（ADR 0160）：数据源、瓦片图层名、要素的过滤（ADR 0173）、级别和透明度来自资源，样式是默认标注叠加覆盖；
 * 点资源的文字按画出的点让开。只给最新的一个画着的年份画（ADR 0195，几年都画会叠在一起），year 不传时按它。
 * 没有登记标注字段的资源为 null
 */
export function labelTargetOf(
  resource: Resource,
  display: ResourceDisplay,
  override: ResourceSymbolOverride | undefined,
  style: ResourceStyle = resourceStyle(resource.code),
  year: number = shownYear(display),
  symbolOverride: ResourceSymbolOverride | undefined = override,
  side: SwipeSide = 'both'
): LabelTarget | null {
  const label = resourceLabel(resource, override, style);
  if (!label) {
    return null;
  }
  const { opacity, filter } = display;
  const { code, geometry, minzoom } = resource;
  return {
    code,
    year,
    geometry,
    source: resourceSourceId(code, year),
    sourceLayer: sourceLayerOf(code, year),
    filter: featureFilterOf(resource, filter),
    minzoom,
    label,
    reach: geometry === 'circle' ? pointReach(pointLooks(resource, symbolOverride, style)) : null,
    opacity,
    side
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
    const year = latestYear(resource);
    const display: ResourceDisplay = {
      added: true,
      checked: true,
      opacity: DEFAULT_OPACITY,
      years: [{ year, checked: true }],
      labeled: true,
      filter: NO_FILTER
    };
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
          const mode = fixedModeOf(style, extruded ? '3d' : '2d');
          const drawn = mode ? { ...override, mode } : override;
          // 标注图层二三维一样，只随平面校验一次
          const entry = resourceEntry(resource, display, year, tileBase, style, drawn, overlaysOf, extruded);
          const label = extruded ? null : labelTargetOf(resource, display, override, style);
          const all = label ? [...entry.layers, resourceLabelLayer(label)] : [...entry.layers];
          const where = `${extruded ? '三维：' : ''}${prefix}`;
          const found = validateStyleMin({ version: 8, sources: { [entry.id]: entry.source }, layers: all });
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
  /** 三维：登记了拉伸的面资源的主图层换成同 ID 的 fill-extrusion；不传时都是平面 */
  readonly extruded?: boolean;
  /** 用户按年份配的样式（ADR 0195 第 3 节），有时代替资源的覆盖；不传时没有 */
  readonly yearOverrideOf?: YearOverrideOf;
  /** 卷帘时各年份的一侧；叠加时不传 */
  readonly sideOf?: SwipeSideOf;
  /** 启用了仅裁切业务图层的区划裁剪（ADR 0199）：fill 图层不透明度封顶 0.999，避免提前进入 opaque pass */
  readonly clipped?: boolean;
}

/** 用户按年份配的样式；没配时为 undefined */
export type YearOverrideOf = (code: string, year: number) => ResourceSymbolOverride | undefined;

export const noYearOverride: YearOverrideOf = () => undefined;

// 卷帘和区划裁剪时面不能完全不透明：MapLibre 把不透明的面放在 opaque pass 画，自定义合成层包不住（ADR 0195、0199）
const TRANSLUCENT_MAX_OPACITY = 0.999;

/**
 * 资源一个年份画出来的覆盖（ADR 0195 第 3 节、ADR 0196）：按年份配了样式的用它，其余是资源的覆盖；年份之间靠年份轮廓区分
 */
export function yearSymbolOverride(
  resource: Resource,
  year: number,
  overrideOf: SymbolOverrideOf = noSymbolOverride,
  yearOverrideOf: YearOverrideOf = noYearOverride
): ResourceSymbolOverride | undefined {
  return yearOverrideOf(resource.code, year) ?? overrideOf(resource.code);
}

/**
 * resources 分组：只有画在地图上（已加入并显示）且校验通过的资源，每个画着的年份一个数据源（ADR 0195）；面板上排在前面的资源画在上面，
 * 同一资源面板上排在前面的年份在上。三维里（extruded）登记了拉伸的面资源画成同 ID 的 fill-extrusion；卷帘时只画在一侧的图层带一侧的标记
 */
export function resourcesGroup({
  state,
  invalid,
  tileBase,
  overrideOf = noSymbolOverride,
  overlaysOf = valueOverlaysOf,
  extruded = false,
  yearOverrideOf = noYearOverride,
  sideOf,
  clipped = false
}: ResourcesGroupInput): StyleGroup {
  const sources: Record<string, VectorSourceSpecification> = {};
  const layers: LayerSpecification[] = [];
  const images: Record<string, StyleImage> = {};
  // order 从上到下，样式里的图层从下到上
  for (const code of state.order.toReversed()) {
    const resource = state.catalog?.resources.get(code);
    const display = state.displays.get(code);
    if (!resource || !display || !isDrawn(display) || invalid.has(code)) {
      continue;
    }
    const style = resourceStyle(code);
    for (const year of drawnYears(display).toReversed()) {
      const override = yearSymbolOverride(resource, year, overrideOf, yearOverrideOf);
      const side = sideOf?.(code, year) ?? 'both';
      const shown =
        side === 'both' ? display : { ...display, opacity: Math.min(display.opacity, TRANSLUCENT_MAX_OPACITY) };
      const outline = resourceYearOutline(display, year, overrideOf(code));
      const entry = resourceEntry(
        resource,
        shown,
        year,
        tileBase,
        style,
        override,
        overlaysOf,
        extruded,
        outline,
        clipped || side !== 'both'
      );
      sources[entry.id] = entry.source;
      const metadata = { [SWIPE_METADATA_KEY]: side };
      layers.push(...(side === 'both' ? entry.layers : entry.layers.map(layer => ({ ...layer, metadata }))));
      // 几个资源用到同一种花纹时是同一张图片
      Object.assign(images, entry.images);
    }
  }
  return Object.keys(images).length > 0 ? { sources, layers, images } : { sources, layers };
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
  // 最下面是面板上最下面的那个画着的年份；按年份的样式不改主图层是第一层
  const year = drawnYears(state.displays.get(code)).at(-1);
  const [part] = resourceStyleLayers(resource, resourceStyle(code), overrideOf(code)).parts;
  return part && year !== undefined ? partLayerId(resourceSourceId(code, year), part) : undefined;
}

export interface ResourceLabelsInput {
  readonly state: ResourceLayersState;
  /** 校验不通过的资源，不进入推导 */
  readonly invalid: ReadonlyMap<string, unknown>;
  /** 用户调整的符号和标注；不传时都用默认 */
  readonly overrideOf?: SymbolOverrideOf;
  /** 单独改过一年的符号覆盖（ADR 0195）：点标注按该年实际点尺寸让开，标注文本仍读资源级 */
  readonly yearOverrideOf?: YearOverrideOf;
  /** 卷帘时各年份的一侧（ADR 0195）：标注跟随所属年份一侧裁剪，不跨过分隔条画到另一侧 */
  readonly sideOf?: SwipeSideOf;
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
  yearOverrideOf = noYearOverride,
  sideOf,
  emphasis = null
}: ResourceLabelsInput): StyleGroup {
  const targets = state.order.flatMap(code => {
    const resource = state.catalog?.resources.get(code);
    const display = state.displays.get(code);
    if (!resource || !display || !isLabelShown(display) || invalid.has(code)) {
      return [];
    }
    const year = shownYear(display);
    const symbolOverride = yearSymbolOverride(resource, year, overrideOf, yearOverrideOf);
    const side = sideOf?.(code, year) ?? 'both';
    const target = labelTargetOf(resource, display, overrideOf(code), undefined, year, symbolOverride, side);
    return target ? [target] : [];
  });
  return labelsGroupOf(targets, emphasis);
}
