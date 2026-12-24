import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { Geometry, MultiPolygon, Point, Polygon, Position } from 'geojson';
import type {
  LngLat,
  PickResult,
  RenderedFeature,
  ScreenBox,
  ScreenPoint,
  ToolView,
  ViewKind
} from '@mx/map-core';
import { lngLatAt, pixelSizeAt, queryGeometry, screenBoxPolygon } from '@mx/map-tools';
import {
  canShowAllFields,
  featureBounds,
  type FeatureRow,
  hasImportantFields,
  isEmptyValue
} from '@/shared/map/feature-detail/fields';
import { clipToScope, intersectsScope, type RegionScope, scopeContains } from '@/shared/map/region/region-scope';
import type { Resource, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import { type FeatureField, type FeatureRecord, isFeatureGuid } from './api';
import { type DetailField, type DetailNote, type DetailSpec, detailSpecOf } from './detail-fields';
import { type FeatureFilter, filterMatcher } from './feature-filter';
import { formatFieldValue, plainText } from './field-format';
import { isLabelLayer } from './labels';
import { LANDUSE_FIELD_LABELS } from './landuse';
import { markDistance } from './point-shapes';
import {
  drawnYears,
  isResourceBodyLayer,
  overlayIdOfLayer,
  type ResourceLayersState,
  resourceSourceId,
  type SwipeSide,
  type SwipeSideOf
} from './resource-layers';
import { type PointMarkOf, resourceStyle, tilesetOf } from './style-registry';

export { canShowAllFields, featureBounds, type FeatureRow, hasImportantFields, isEmptyValue };

// 点选与详情的纯函数（ADR 0047 第 1～3 节、ADR 0048）：识别的顺序、方式和候选，详情的标题和字段行

/** 资源的后端查询能力（ADR 0048 第 1 节）；按 guid 查详情不分资源，都先查接口，查不到时用地图上的属性（用户 2026-12-08） */
export interface QueryCapability {
  /** 后端范围识别：分页结果带 guid */
  readonly identify: boolean;
}

// 分页结果带 guid 的数据集，逐个实测登记（2026-10-14，年份见 docs/archive/migration.md）；没有登记的不做后端范围识别
const IDENTIFIABLE: ReadonlySet<string> = new Set([
  'bgdc_dltb',
  'bgdc_dltb_czc',
  'bgdc_czcdyd',
  'csxhjctb_hydl',
  'csxhjctb_lvll'
]);

export function queryCapabilityOf(code: string): QueryCapability {
  return { identify: IDENTIFIABLE.has(code) };
}

/** 渲染要素的查询容差（屏幕像素）：面只取包含点击位置的，线、点同旧项目 */
export const PICK_TOLERANCES: Readonly<Record<ResourceGeometry, number>> = { fill: 0, line: 8, circle: 10 };

/** 二维这一级及以上只用渲染要素，不查后端 */
export const RENDERED_PICK_ZOOM = 14;

/** 后端识别每页的条数 */
export const PICK_PAGE_SIZE = 30;

/**
 * 过滤着的资源（ADR 0173）：后端不按属性筛，一页里可能一个都不符合，接着查下一页；一次最多连查这么多页（150 个），
 * 都不符合时这一次当作没有
 */
export const FILTER_SCAN_PAGES = 5;

/** 框选时估数的拒绝阈值：框里的渲染要素去重后超过它时提示缩小范围，不请求后端（ADR 0049 第 2 节） */
export const BOX_ESTIMATE_LIMIT = 5000;

/** 参与识别的资源 */
export interface PickResource {
  readonly resource: Resource;
  readonly year: number;
  readonly sourceId: string;
  /** 查询接口的图层编码，同瓦片集名 */
  readonly layerCode: string;
  /** 识别时的要素过滤（ADR 0173）：后端的结果按它在前端筛，条件变了列表作废；画出来的要素已经按它过滤过 */
  readonly filter: FeatureFilter;
}

/**
 * 一个资源画在地图上的各个年份（已加入并显示、在目录里、没被校验拦下），按面板上的顺序，不看当前级别；每年各自识别（ADR 0195）。
 * 卷帘时只留 visible 给出的、点击位置那一侧画着的年份
 */
export function drawnTargets(
  state: ResourceLayersState,
  invalid: ReadonlyMap<string, unknown>,
  code: string,
  visible: (year: number) => boolean = () => true
): PickResource[] {
  const resource = state.catalog?.resources.get(code);
  const display = state.displays.get(code);
  if (!resource || !display || invalid.has(code)) {
    return [];
  }
  return drawnYears(display)
    .filter(visible)
    .map(year => ({
      resource,
      year,
      sourceId: resourceSourceId(code, year),
      layerCode: tilesetOf(code, year),
      filter: display.filter
    }));
}

/** 参与识别的资源，从上到下：画在地图上（已加入并显示）、当前级别显示、没被校验拦下的 */
export function pickResources(
  state: ResourceLayersState,
  invalid: ReadonlyMap<string, unknown>,
  zoom: number,
  visible?: (code: string, year: number) => boolean
): PickResource[] {
  return state.order.flatMap(code =>
    drawnTargets(state, invalid, code, visible && (year => visible(code, year))).filter(
      target => zoom >= (target.resource.minzoom ?? 0)
    )
  );
}

/** 一个候选要素：属性来自渲染要素（瓦片）或后端的范围查询 */
export interface PickCandidate {
  /** 数据源和 guid，同一个要素只有一个 */
  readonly key: string;
  readonly target: PickResource;
  readonly guid: string;
  readonly properties: Readonly<FeatureRecord>;
  readonly origin: 'rendered' | 'server';
  /** 到点击位置的屏幕距离（像素）；后端结果没有几何，记为 0 */
  readonly distance: number;
}

function candidate(
  target: PickResource,
  guid: string,
  properties: Readonly<FeatureRecord>,
  origin: PickCandidate['origin'],
  distance: number
): PickCandidate {
  return { key: JSON.stringify([target.sourceId, guid]), target, guid, properties, origin, distance };
}

/** 这个资源的渲染要素：按 guid 去重、留下最近的，按距离从近到远（同样近的保持从上到下）；没有 guid 的不算 */
export function renderedCandidates(
  target: PickResource,
  features: readonly RenderedFeature[],
  distanceOf: (feature: RenderedFeature) => number
): PickCandidate[] {
  const nearest = new Map<string, PickCandidate>();
  for (const feature of features) {
    const { sourceId, properties } = feature;
    const { guid } = properties;
    if (sourceId !== target.sourceId || !isFeatureGuid(guid)) {
      continue;
    }
    const distance = distanceOf(feature);
    const previous = nearest.get(guid);
    if (!previous || distance < previous.distance) {
      nearest.set(guid, candidate(target, guid, properties, 'rendered', distance));
    }
  }
  return [...nearest.values()].toSorted((a, b) => a.distance - b.distance);
}

/**
 * 后端范围识别的结果，按返回的顺序；没有 guid 的记录不算，重复的只留第一条。过滤着的资源只留符合条件的（ADR 0173）：
 * 后端不能按属性筛，记录的字段和瓦片一样，按地图的表达式求值
 */
export function serverCandidates(target: PickResource, records: readonly FeatureRecord[]): PickCandidate[] {
  const unique = new Map<string, PickCandidate>();
  const passes = filterMatcher(target.resource.code, target.filter);
  for (const record of records) {
    const { guid } = record;
    if (isFeatureGuid(guid) && !unique.has(guid) && passes(record)) {
      unique.set(guid, candidate(target, guid, record, 'server', 0));
    }
  }
  return [...unique.values()];
}

/** 识别一个资源的方式（ADR 0048 第 2 节） */
export type IdentifyStep =
  | { readonly kind: 'rendered'; readonly candidates: readonly PickCandidate[] }
  | { readonly kind: 'server' }
  | { readonly kind: 'none' };

// 查不查后端：二维 14 级以上只用渲染要素；三维（不论查不查得到渲染要素）和低级别下能后端识别的查后端
function usesBackend(capability: QueryCapability, view: ViewKind, zoom: number): boolean {
  return capability.identify && !(view === '2d' && zoom >= RENDERED_PICK_ZOOM);
}

/** 查后端的资源用后端识别；其他的有渲染要素就用，没有就跳过这个资源 */
export function identifyStep(
  capability: QueryCapability,
  view: ViewKind,
  zoom: number,
  rendered: readonly PickCandidate[]
): IdentifyStep {
  if (usesBackend(capability, view, zoom)) {
    return { kind: 'server' };
  }
  return rendered.length > 0 ? { kind: 'rendered', candidates: rendered } : { kind: 'none' };
}

/** 后端范围识别用的地理范围：点击位置、容差框或框，有区划范围时是和区划求交后整理过的几何 */
export type QueryArea = Point | Polygon | MultiPolygon;

/**
 * 识别一个资源要做的事：渲染要素已经取到，或者用这个地理范围查后端；有区划范围时，查后端的几何整理不出来
 * （顶点太多、简化后无效）是"范围太复杂"，不请求后端（ADR 0051 第 4 节）
 */
export type IdentifyTask =
  | { readonly kind: 'rendered'; readonly target: PickResource; readonly candidates: readonly PickCandidate[] }
  | { readonly kind: 'server'; readonly target: PickResource; readonly geometry: QueryArea }
  | { readonly kind: 'too-complex'; readonly target: PickResource };

// 以点击位置为中心的容差框
function toleranceBox({ x, y }: ScreenPoint, tolerance: number): ScreenBox {
  return { from: { x: x - tolerance, y: y - tolerance }, to: { x: x + tolerance, y: y + tolerance } };
}

// 只留几何和范围相交的渲染要素；没有范围时原样（ADR 0051 第 3 节）。在转换成候选、按 guid 去重之前过滤，
// 同一个 guid 被瓦片切成的几段里有一段相交就留下
function withinScope(features: readonly RenderedFeature[], area: RegionScope | null): readonly RenderedFeature[] {
  return area ? features.filter(({ geometry }) => geometry !== undefined && intersectsScope(geometry, area)) : features;
}

// 查后端的任务：有区划范围时，容差框、框换成和区划求交并整理过的几何，整理不出来时是"范围太复杂"；
// 点击位置的点在区划里，原样使用。几何对所有资源都一样，由调用方只整理一次
function serverTask(
  target: PickResource,
  geometry: Point | Polygon,
  prepared: (() => RegionScope | null) | null
): IdentifyTask {
  if (!prepared || geometry.type === 'Point') {
    return { kind: 'server', target, geometry };
  }
  const area = prepared();
  return area ? { kind: 'server', target, geometry: area } : { kind: 'too-complex', target };
}

// 只算一次的值
function once<T>(compute: () => T): () => T {
  let cached: { readonly value: T } | null = null;
  return () => (cached ??= { value: compute() }).value;
}

// 点选围着的屏幕点，以及判断它在不在区划里用的拾取结果
interface ClickAnchor {
  readonly at: ScreenPoint;
  readonly located: PickResult;
}

// 一种几何类型（容差由它决定）在一次点选里的范围：同一个锚点、同类型、同卷帘侧的资源共用，求交、整理只算一次
interface ClickArea {
  /** 查渲染要素的区域：面是点击位置，线、点是容差框（卷帘时已按所属一侧裁剪） */
  readonly query: ScreenPoint | ScreenBox;
  /** 和区划求交的范围；没有区划范围时为 null */
  readonly area: RegionScope | null;
  /** 查后端的几何：点击位置或容差框，拾取不到时为 null */
  readonly geometry: () => Point | Polygon | null;
  /** 和区划求交后整理过的几何（ADR 0051 第 4 节） */
  readonly prepared: (() => RegionScope | null) | null;
}

// 只打地面的拾取：框选、容差框的四角和像素大小都用它，落在三维模型上时取模型后面的地面（ADR 0157）
const groundPicker =
  (view: Pick<ToolView, 'pick'>) =>
  (at: ScreenPoint): PickResult =>
    view.pick(at, { ground: true });

/**
 * 点击时就定下每个资源怎样识别（ADR 0047、0048 第 2 节）：屏幕上的查询、拾取都在这里同步做完，之后查后端只用地理范围，
 * 地图移动不影响结果。资源从上到下，遇到渲染要素的结果或范围太复杂时停下（下面的资源不会用到，同框选）；
 * 既没有渲染要素、又不能查后端或拾取不到范围的资源不在结果里。
 * 有区划范围时（ADR 0051 第 3 节）：点击位置不在区划里为 null，不识别；线、点的容差框先和区划求交，点的渲染要素只看点本身在不在区划里。
 * 三维里点到模型上时（ADR 0157 的规则甲）：画在模型下面的资源查模型脚下，命中点正下方的地面投影回屏幕，渲染要素、容差框都围着
 * 这一点；画在模型上面的资源（ADR 0161）按鼠标下的地面识别，围着点击位置。四角都只打地面；模型本身永远不是结果。
 * 区划遮罩一直盖在模型上面（ADR 0161）：鼠标下的地面（只打地面的拾取）在区划外就是点在遮罩上，整次不识别；在区划里时，
 * 画在模型下面的资源再看模型脚下在不在区划里（区划外的楼伸进来时跳过它们）。
 * 标注的文字画在所有资源和模型上面（ADR 0160）：先在点击位置查 labeled 认可的资源，点在文字上时结果就是最上面那条文字的要素；
 * 不在文字上时逐个资源识别，不算标注图层（容差框碰到的文字不是点到了它）。
 * 三维里拉伸的面（frontOnly 认可的）只取一栋，先取再看区划：锚点是鼠标下的地面时取渲染要素里最前面的一个（按深度从近到远，
 * 第一个是看得见的那栋，后面的被它挡住），区划外的楼挡在前面时这个资源没有结果，不换成被它挡住的楼；锚点是模型脚下时取足迹包含
 * 命中点的那栋（去脚下的视线贴着地面，最前面的常是挡在脚下前面的别的楼），没有时这个资源没有结果。
 * 有地形时（terrain）面、线贴在地形上、被楼挡住：排在拉伸的面上面的面、线让到最后一个拉伸的面后面，点在楼上时先取楼；点不贴地，照旧按面板的先后
 */
export function planIdentify(
  targets: readonly PickResource[],
  point: ScreenPoint,
  zoom: number,
  view: Pick<ToolView, 'kind' | 'pick' | 'project' | 'queryRendered'>
): IdentifyTask[];
export function planIdentify(
  targets: readonly PickResource[],
  point: ScreenPoint,
  zoom: number,
  view: Pick<ToolView, 'kind' | 'pick' | 'project' | 'queryRendered'>,
  scope: RegionScope | null,
  markOf?: (target: PickResource) => PointMarkOf | null,
  overModels?: (target: PickResource) => boolean,
  labeled?: (target: PickResource) => boolean,
  frontOnly?: (target: PickResource) => boolean,
  terrain?: boolean,
  swipe?: SwipeBoxClip | null
): IdentifyTask[] | null;
export function planIdentify(
  targets: readonly PickResource[],
  point: ScreenPoint,
  zoom: number,
  view: Pick<ToolView, 'kind' | 'pick' | 'project' | 'queryRendered'>,
  scope: RegionScope | null = null,
  markOf: (target: PickResource) => PointMarkOf | null = () => null,
  overModels: (target: PickResource) => boolean = () => false,
  labeled: (target: PickResource) => boolean = () => false,
  frontOnly: (target: PickResource) => boolean = () => false,
  terrain = false,
  swipe: SwipeBoxClip | null = null
): IdentifyTask[] | null {
  const pick = groundPicker(view);
  const clicked = view.pick(point);
  // 模型上的命中点；没点到模型时为 null
  const modelHit = clicked.kind === 'hit' && clicked.surface === 'model' ? clicked.lngLat : null;
  // 两种锚点：模型脚下的地面（投影不到时，如在相机背后，仍用点击位置）和鼠标下的地面；没点到模型时是同一个
  const foot: ClickAnchor = { at: (modelHit && view.project(modelHit)) || point, located: clicked };
  const ground: ClickAnchor = modelHit ? { at: point, located: pick(point) } : foot;
  const anchorOf = (target: PickResource) => (overModels(target) ? ground : foot);
  const inScope = ({ located }: ClickAnchor) =>
    !scope || (located.kind === 'hit' && scopeContains(scope, located.lngLat));
  // 鼠标下的地面在区划外：这个像素是遮罩，等于点在空白处（ADR 0051 第 3 节），不识别；没点到模型时它就是点击位置
  if (!inScope(ground)) {
    return null;
  }
  // 点在文字上：标注画在所有资源和模型上面，结果就是最上面那条文字的要素
  const labelHit = labelHitTask(targets.filter(labeled), point, view, scope);
  if (labelHit) {
    return [labelHit];
  }
  // 同一个锚点、同一种几何类型、同一卷帘侧的资源共用范围，求交、整理只算一次
  const areas = new Map<ClickAnchor, Map<string, ClickArea | null>>();
  const pixelSizes = new Map<ClickAnchor, () => ReturnType<typeof pixelSizeAt>>();
  const areaOf = (anchor: ClickAnchor, type: ResourceGeometry, side: SwipeSide): ClickArea | null => {
    const byKey = areas.get(anchor) ?? new Map<string, ClickArea | null>();
    areas.set(anchor, byKey);
    const key = `${type}:${side}`;
    const cached = byKey.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const pixelSize = pixelSizes.get(anchor) ?? once(() => pixelSizeAt(anchor.at, pick));
    pixelSizes.set(anchor, pixelSize);
    const tolerance = PICK_TOLERANCES[type];
    if (tolerance === 0) {
      if (
        swipe &&
        side !== 'both' &&
        (side === 'left' ? anchor.at.x >= swipe.dividerX : anchor.at.x < swipe.dividerX)
      ) {
        byKey.set(key, null);
        return null;
      }
      const created: ClickArea = {
        query: anchor.at,
        area: scope,
        geometry: once(() => identifyGeometry(type, anchor.at, pick)),
        prepared: scope && once(() => queryGeometry(scope, pixelSize()))
      };
      byKey.set(key, created);
      return created;
    }
    const rawBox = toleranceBox(anchor.at, tolerance);
    const box = swipe ? clipBoxToSwipe(rawBox, side, swipe.dividerX) : rawBox;
    if (!box) {
      byKey.set(key, null);
      return null;
    }
    // 线、点用容差框（卷帘时按所属一侧裁剪）和区划的交集（点的渲染要素另按整个区划）；
    // 三维里容差框的角落在天空上时拾取不到，也用整个区划过滤（不查后端，只用渲染要素）
    const square = screenBoxPolygon(box, pick);
    const area = scope && (square ? clipToScope(square, scope) : scope);
    const created: ClickArea = {
      query: box,
      area,
      geometry: () => square,
      prepared: area && once(() => queryGeometry(area, pixelSize()))
    };
    byKey.set(key, created);
    return created;
  };
  const tasks: IdentifyTask[] = [];
  for (const target of terrain ? drapedBehindExtruded(targets, frontOnly) : targets) {
    const { geometry: type, code } = target.resource;
    const tolerance = PICK_TOLERANCES[type];
    const anchorPoint = anchorOf(target);
    // 画在模型下面的资源：模型脚下在区划外（区划外的楼伸进来）时跳过
    if (!inScope(anchorPoint)) {
      continue;
    }
    const anchor = anchorPoint.at;
    const side: SwipeSide = swipe ? swipe.sideOf(code, target.year) : 'both';
    const resolved = areaOf(anchorPoint, type, side);
    if (!resolved) {
      continue;
    }
    const { query, area, geometry, prepared } = resolved;
    if (scope && !area) {
      continue;
    }
    // 面的距离都是 0，没有范围时不用换算几何；标注图层已经在点击位置查过。叠加项的图层照样算：点在徽标、描边上
    // （徽标伸出了小图斑也算）也选中这个图斑，和填充按 guid 去重
    const extruded = frontOnly(target);
    // 拉伸的面查模型脚下时，按足迹找命中点下面的那栋
    const standing = extruded && anchorPoint === foot ? modelHit : null;
    const withGeometry = tolerance > 0 || area !== null || standing !== null;
    const features = view
      .queryRendered(query, { sources: [target.sourceId], withGeometry })
      .filter(({ layerId }) => !isLabelLayer(layerId));
    const project = (lngLat: LngLat) => view.project(lngLat);
    // 点按到画出的形状的距离过滤和排序，容差同改版前的圆点（ADR 0159 第 3 节）：symbol 图层查到的是整张图标图片；
    // 小标图层上的要素按到小标的距离算
    const mark = type === 'circle' ? markOf(target) : null;
    // 三维里拉伸的面只留一栋，在区划判断之前取
    const front = extruded ? extrusionAt(features, standing) : features;
    // 有区划时点只看点本身在不在区划里：点改大、小标离点远了，点本身可能在容差框外，离得多远由下面按画出的形状算
    const shown = withinScope(front, type === 'circle' ? scope : area);
    const candidates = renderedCandidates(target, shown, feature =>
      mark
        ? markScreenDistance(feature, mark, anchor, project, overlayIdOfLayer(code, feature.layerId))
        : screenDistance(feature.geometry, anchor, project)
    );
    const rendered = mark ? candidates.filter(({ distance }) => distance <= tolerance) : candidates;
    const server = identifyStep(queryCapabilityOf(code), view.kind, zoom, rendered).kind === 'server' && geometry();
    if (server) {
      const task = serverTask(target, server, prepared);
      tasks.push(task);
      if (task.kind === 'too-complex') {
        return tasks;
      }
      continue;
    }
    // 用渲染要素；后端识别拾取不到范围时也退回渲染要素
    if (rendered.length > 0) {
      tasks.push({ kind: 'rendered', target, candidates: rendered });
      return tasks;
    }
  }
  return tasks;
}

// 有地形时识别的先后：MapLibre 6.12 把面、线画进纹理再贴到地形上，贴的时候做深度测试，排在楼上面也被楼挡住；
// 排在最后一个拉伸的面上面的面、线挪到它后面，其余（点、拉伸的面、本来就在下面的）按面板的先后
function drapedBehindExtruded(
  targets: readonly PickResource[],
  frontOnly: (target: PickResource) => boolean
): readonly PickResource[] {
  const last = targets.findLastIndex(frontOnly);
  const lastExtruded = targets[last];
  const draped = (target: PickResource, index: number) =>
    index < last && target.resource.geometry !== 'circle' && !frontOnly(target);
  const moved = targets.filter(draped);
  if (!lastExtruded || moved.length === 0) {
    return targets;
  }
  const kept = targets.filter((target, index) => !draped(target, index));
  const after = kept.indexOf(lastExtruded) + 1;
  return [...kept.slice(0, after), ...moved, ...kept.slice(after)];
}

// 点击位置落在哪条标注的文字上（ADR 0160）：只查开着标注的资源，取最上面那条文字所属的资源，候选是它在这一点的文字，
// 距离算 0；文字所属的要素要在区划范围里。没点在文字上时为 null
function labelHitTask(
  targets: readonly PickResource[],
  point: ScreenPoint,
  view: Pick<ToolView, 'queryRendered'>,
  scope: RegionScope | null
): IdentifyTask | null {
  if (targets.length === 0) {
    return null;
  }
  const sources = targets.map(({ sourceId }) => sourceId);
  const hits = view
    .queryRendered(point, { sources, withGeometry: scope !== null })
    .filter(({ layerId }) => isLabelLayer(layerId));
  const shown = withinScope(hits, scope);
  const [top] = shown;
  const target = top && targets.find(({ sourceId }) => sourceId === top.sourceId);
  if (!target) {
    return null;
  }
  const candidates = renderedCandidates(target, shown, () => 0);
  return candidates.length > 0 ? { kind: 'rendered', target, candidates } : null;
}

// 拉伸的面只留的那一栋：给了模型上的命中点时取第一栋足迹包含它的（没有时一栋都不留），否则取最前面的；
// 留下这栋被瓦片切开的全部片段（同一个 guid），跨区划边界的楼有一片在区划里就算
function extrusionAt(features: readonly RenderedFeature[], standing: LngLat | null): readonly RenderedFeature[] {
  const chosen = standing
    ? features.find(
        ({ geometry }) =>
          (geometry?.type === 'Polygon' || geometry?.type === 'MultiPolygon') &&
          booleanPointInPolygon([...standing], geometry)
      )
    : features[0];
  if (!chosen) {
    return [];
  }
  const { guid } = chosen.properties;
  return isFeatureGuid(guid) ? features.filter(({ properties }) => properties.guid === guid) : [chosen];
}

/** 后端识别用的范围：面用点击位置（只返回包含它的面），线、点用容差框四角拾取到的多边形；拾取不到时为 null */
export function identifyGeometry(
  geometry: ResourceGeometry,
  point: ScreenPoint,
  pick: (point: ScreenPoint) => PickResult
): Point | Polygon | null {
  const tolerance = PICK_TOLERANCES[geometry];
  if (tolerance === 0) {
    const center = lngLatAt(pick, point);
    return center ? { type: 'Point', coordinates: center } : null;
  }
  return screenBoxPolygon(toleranceBox(point, tolerance), pick);
}

/**
 * 查后端的资源框里大约有多少要素（ADR 0050 第 2 节）：只数画出要素本身的图层；带 guid 的去重，
 * 聚合要素按 point_count，其他不带 guid 的按个数（被瓦片切开的会多算）
 */
export function weightedEstimate(code: string, features: readonly RenderedFeature[]): number {
  const guids = new Set<string>();
  let others = 0;
  for (const { layerId, properties } of features) {
    if (!isResourceBodyLayer(code, layerId)) {
      continue;
    }
    const { guid, clustered, point_count: pointCount } = properties;
    if (isFeatureGuid(guid)) {
      guids.add(guid);
    } else {
      others += clustered === true && typeof pointCount === 'number' && pointCount > 0 ? pointCount : 1;
    }
  }
  return guids.size + others;
}

/** 框选一个资源要做的事：同点选；超过估数的上限时提示缩小范围 */
export type BoxTask =
  | IdentifyTask
  | { readonly kind: 'too-many'; readonly target: PickResource; readonly estimate: number };

// 在 a、b 之间（含两端，a、b 不分先后）
const between = (value: number, a: number, b: number) => value >= Math.min(a, b) && value <= Math.max(a, b);

/**
 * 框里的点（ADR 0159）：点是 symbol 图层，查到的是图标图片和框相交的点，图片四周留着描边用的距离场，比画出的形状大一圈；
 * 框选只留位置在框里的点。其他几何、没有几何的要素原样留下
 */
export function pointsInBox(
  features: readonly RenderedFeature[],
  box: ScreenBox,
  project: (lngLat: LngLat) => ScreenPoint | null
): readonly RenderedFeature[] {
  const { from, to } = box;
  const inside = ([lng, lat]: Position) => {
    const point = lng === undefined || lat === undefined ? null : project([lng, lat]);
    return point !== null && between(point.x, from.x, to.x) && between(point.y, from.y, to.y);
  };
  return features.filter(({ geometry }) => {
    if (geometry?.type === 'Point') {
      return inside(geometry.coordinates);
    }
    return geometry?.type === 'MultiPoint' ? geometry.coordinates.some(inside) : true;
  });
}

// 范围在屏幕上的外包框；有顶点投影不到时为 null
function screenBounds(area: RegionScope, project: (lngLat: LngLat) => ScreenPoint | null): ScreenBox | null {
  const positions = (area.type === 'Polygon' ? [area.coordinates] : area.coordinates).flat(2);
  const points = positions.map(([lng = 0, lat = 0]) => project([lng, lat]));
  if (points.some(point => point === null)) {
    return null;
  }
  const xs = points.map(point => point?.x ?? 0);
  const ys = points.map(point => point?.y ?? 0);
  return { from: { x: Math.min(...xs), y: Math.min(...ys) }, to: { x: Math.max(...xs), y: Math.max(...ys) } };
}

/** 卷帘模式下按所属一侧裁剪屏幕框；完全落在另一侧时返回 null */
export function clipBoxToSwipe(box: ScreenBox, side: SwipeSide, dividerX: number): ScreenBox | null {
  if (side === 'both') {
    return box;
  }
  const left = Math.min(box.from.x, box.to.x);
  const right = Math.max(box.from.x, box.to.x);
  const top = Math.min(box.from.y, box.to.y);
  const bottom = Math.max(box.from.y, box.to.y);
  if (side === 'left') {
    const clippedRight = Math.min(right, dividerX);
    return clippedRight > left ? { from: { x: left, y: top }, to: { x: clippedRight, y: bottom } } : null;
  }
  const clippedLeft = Math.max(left, dividerX);
  return clippedLeft < right ? { from: { x: clippedLeft, y: top }, to: { x: right, y: bottom } } : null;
}

/** 卷帘框选裁剪参数：分隔条在地图画布上的 CSS 横坐标与各年份所属一侧 */
export interface SwipeBoxClip {
  readonly dividerX: number;
  readonly sideOf: SwipeSideOf;
}

/**
 * 松手时定下框选怎样识别（ADR 0049 第 2 节、ADR 0050 第 1 节）：资源从上到下，识别方式同点选，先定方式再计数。
 * 查后端的资源用加权估数；只用渲染要素的按有效 guid 计数，为 0 时跳过。遇到渲染要素的结果、超过估数的上限
 * 或范围太复杂时停下。有区划范围时（ADR 0051 第 3 节）：框先和区划求交，框整个在区划外时为 null，不识别；
 * 渲染要素只留和求交范围相交的，估数只数求交范围在屏幕上的外包框里的。三维里框的四角只打地面，落在模型上时取模型后面的
 * 地面，和渲染要素查的是同一块（ADR 0157）。三维里拉伸的面（extruded 认可的）按立体形状查到，楼身在框里、足迹在框的地面
 * 以外的也是框里的楼，只看足迹和整个区划相不相交。卷帘开启时，按各年份所属一侧裁剪查询框
 */
export function planBox(
  targets: readonly PickResource[],
  box: ScreenBox,
  zoom: number,
  view: Pick<ToolView, 'kind' | 'pick' | 'project' | 'queryRendered'>
): BoxTask[];
export function planBox(
  targets: readonly PickResource[],
  box: ScreenBox,
  zoom: number,
  view: Pick<ToolView, 'kind' | 'pick' | 'project' | 'queryRendered'>,
  scope: RegionScope | null,
  extruded?: (target: PickResource) => boolean,
  swipe?: SwipeBoxClip | null
): BoxTask[] | null;
export function planBox(
  targets: readonly PickResource[],
  box: ScreenBox,
  zoom: number,
  view: Pick<ToolView, 'kind' | 'pick' | 'project' | 'queryRendered'>,
  scope: RegionScope | null = null,
  extruded: (target: PickResource) => boolean = () => false,
  swipe: SwipeBoxClip | null = null
): BoxTask[] | null {
  const pick = groundPicker(view);
  const fullPolygon = screenBoxPolygon(box, pick);
  const fullClipped = scope && fullPolygon && clipToScope(fullPolygon, scope);
  if (scope && fullPolygon && !fullClipped) {
    return null;
  }
  interface BoxGeometry {
    readonly box: ScreenBox;
    readonly polygon: Polygon | null;
    readonly area: RegionScope | null;
    readonly estimateArea: ScreenBox;
    readonly prepared: (() => ReturnType<typeof queryGeometry>) | null;
  }
  const cache = new Map<SwipeSide, BoxGeometry | null>();
  const geometryFor = (side: SwipeSide): BoxGeometry | null => {
    const cached = cache.get(side);
    if (cached !== undefined) {
      return cached;
    }
    const targetBox = swipe ? clipBoxToSwipe(box, side, swipe.dividerX) : box;
    if (!targetBox) {
      cache.set(side, null);
      return null;
    }
    const polygon = side === 'both' || !swipe ? fullPolygon : screenBoxPolygon(targetBox, pick);
    const clipped = side === 'both' || !swipe ? fullClipped : scope && polygon && clipToScope(polygon, scope);
    if (scope && polygon && !clipped) {
      cache.set(side, null);
      return null;
    }
    // 三维里框的角落在天空上、拾取不到时，渲染要素按整个区划过滤（不查后端）
    const area = polygon ? clipped : scope;
    const estimateArea = (clipped && screenBounds(clipped, lngLat => view.project(lngLat))) ?? targetBox;
    const center = { x: (targetBox.from.x + targetBox.to.x) / 2, y: (targetBox.from.y + targetBox.to.y) / 2 };
    const prepared = clipped ? once(() => queryGeometry(clipped, pixelSizeAt(center, pick))) : null;
    const value: BoxGeometry = { box: targetBox, polygon, area, estimateArea, prepared };
    cache.set(side, value);
    return value;
  };

  const tasks: BoxTask[] = [];
  for (const target of targets) {
    const side: SwipeSide = swipe ? swipe.sideOf(target.resource.code, target.year) : 'both';
    const boxGeom = geometryFor(side);
    if (!boxGeom) {
      continue;
    }
    const { code } = target.resource;
    const sources = [target.sourceId];
    if (usesBackend(queryCapabilityOf(code), view.kind, zoom)) {
      const estimate = weightedEstimate(code, view.queryRendered(boxGeom.estimateArea, { sources }));
      if (estimate > BOX_ESTIMATE_LIMIT) {
        tasks.push({ kind: 'too-many', target, estimate });
        return tasks;
      }
      if (boxGeom.polygon) {
        const task = serverTask(target, boxGeom.polygon, boxGeom.prepared);
        tasks.push(task);
        if (task.kind === 'too-complex') {
          return tasks;
        }
        continue;
      }
    }
    // 只用渲染要素（后端识别拾取不到范围时也退回这里）：能列出的候选按有效 guid 计数，列不出的不占额度
    const points = target.resource.geometry === 'circle';
    // 标注图层（ADR 0160）、叠加项的图层不算：查到的是文字、徽标碰到框，不是要素在框里
    const rendered = view
      .queryRendered(boxGeom.box, { sources, withGeometry: boxGeom.area !== null || points })
      .filter(({ layerId }) => !isLabelLayer(layerId) && overlayIdOfLayer(code, layerId) === null);
    const inBox = points ? pointsInBox(rendered, boxGeom.box, lngLat => view.project(lngLat)) : rendered;
    const features = withinScope(inBox, extruded(target) ? scope : boxGeom.area);
    const count = new Set(features.flatMap(({ properties: { guid } }) => (isFeatureGuid(guid) ? [guid] : []))).size;
    if (count > BOX_ESTIMATE_LIMIT) {
      tasks.push({ kind: 'too-many', target, estimate: count });
      return tasks;
    }
    if (count > 0) {
      // 框选不按距离排序，保持查询结果从上到下的顺序
      tasks.push({ kind: 'rendered', target, candidates: renderedCandidates(target, features, () => 0) });
      return tasks;
    }
  }
  return tasks;
}

// 点到线段的距离
function segmentDistance(point: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const ratio = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
  return Math.hypot(point.x - a.x - ratio * dx, point.y - a.y - ratio * dy);
}

/**
 * 点要素到点击位置的屏幕距离，按它画出的形状算（ADR 0159 第 3 节）：形状由属性定（mark），定位针取到针尖和针头里近的一个；
 * 要素查自叠加项（overlay）的小标图层时按到那个小标的距离算。不是点、投影不到时为无穷大
 */
export function markScreenDistance(
  { geometry, properties }: RenderedFeature,
  markOf: PointMarkOf,
  point: ScreenPoint,
  project: (lngLat: LngLat) => ScreenPoint | null,
  overlay: string | null = null
): number {
  const mark = markOf(properties, overlay);
  const toPosition = ([lng, lat]: Position) => {
    const projected = lng === undefined || lat === undefined ? null : project([lng, lat]);
    return projected ? markDistance(mark, point.x - projected.x, point.y - projected.y) : Infinity;
  };
  if (geometry?.type === 'Point') {
    return toPosition(geometry.coordinates);
  }
  return geometry?.type === 'MultiPoint' ? Math.min(Infinity, ...geometry.coordinates.map(toPosition)) : Infinity;
}

/**
 * 渲染几何到点击位置的屏幕距离：面为 0（面只查包含点击位置的），线取到各线段的最短距离，点取到点的距离；
 * 没有几何、投影不到时为无穷大
 */
export function screenDistance(
  geometry: Geometry | undefined,
  point: ScreenPoint,
  project: (lngLat: LngLat) => ScreenPoint | null
): number {
  const projectPosition = ([lng, lat]: Position): ScreenPoint | null =>
    lng === undefined || lat === undefined ? null : project([lng, lat]);
  const toPoint = (position: Position) => {
    const projected = projectPosition(position);
    return projected ? Math.hypot(projected.x - point.x, projected.y - point.y) : Infinity;
  };
  const toLine = (line: readonly Position[]) => {
    const projected = line.map(projectPosition);
    let nearest = Infinity;
    for (let index = 1; index < projected.length; index++) {
      const a = projected[index - 1];
      const b = projected[index];
      if (a && b) {
        nearest = Math.min(nearest, segmentDistance(point, a, b));
      }
    }
    return nearest;
  };
  if (!geometry) {
    return Infinity;
  }
  switch (geometry.type) {
    case 'Polygon':
    case 'MultiPolygon':
      return 0;
    case 'Point':
      return toPoint(geometry.coordinates);
    case 'MultiPoint':
      return Math.min(Infinity, ...geometry.coordinates.map(toPoint));
    case 'LineString':
      return toLine(geometry.coordinates);
    case 'MultiLineString':
      return Math.min(Infinity, ...geometry.coordinates.map(toLine));
    case 'GeometryCollection':
      break;
  }
  return Math.min(Infinity, ...geometry.geometries.map(part => screenDistance(part, point, project)));
}

// 地类图斑（含城镇村）
function isLanduse(code: string): boolean {
  const kind = resourceStyle(code).color?.kind;
  return kind === 'landuse-code' || kind === 'landuse-name';
}

// 没登记详情字段的资源，名称、分类取哪些字段，按顺序取第一个有值的（设计稿 5D.6）：地类取地类名称和编码，
// 城市现状数据取 name、没有时取分类名称，分类取 type、没有时取分类名称，其他取坐落单位名称或 name、没有分类
function defaultLabelFields(code: string): { readonly name: readonly string[]; readonly category: readonly string[] } {
  if (isLanduse(code)) {
    return { name: ['dlmc'], category: ['dlbm'] };
  }
  if (code.startsWith('csxhjctb_')) {
    return { name: ['name', 'ccn'], category: ['type', 'ccn'] };
  }
  return { name: ['zldwmc', 'name'], category: [] };
}

// 属性按小写的字段名：原来的字段名和值
type FieldEntries = ReadonlyMap<string, { readonly key: string; readonly value: unknown }>;

function fieldEntries(properties: Readonly<FeatureRecord>): FieldEntries {
  return new Map(Object.entries(properties).map(([key, value]) => [key.toLowerCase(), { key, value }]));
}

// 字段编码大小写不敏感，同字段行的中文名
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

/** 要素的名称和分类 */
export interface FeatureLabel {
  /** 名称字段都没有值时为 null */
  readonly name: string | null;
  /** 候选列表里帮着区分重名的要素；和名称相同时为 null */
  readonly category: string | null;
}

/** 名称和分类：登记了详情字段的按登记的标题、分类字段，没登记的按资源的前缀（defaultLabelFields） */
export function featureLabel(
  code: string,
  properties: Readonly<FeatureRecord>,
  spec: DetailSpec | null = detailSpecOf(code)
): FeatureLabel {
  const fields = spec ? { name: spec.title, category: spec.category } : defaultLabelFields(code);
  const name = firstText(properties, fields.name);
  const category = firstText(properties, fields.category);
  return { name, category: category === name ? null : category };
}

// 登记的字段的叫法：用登记的，没写时同没登记叫法的字段（查三调的字段名表），再查不到用属性名
function registeredLabel(spec: DetailSpec, field: string): string {
  return spec.fields.find(item => item.field === field)?.label ?? LANDUSE_FIELD_LABELS[field.toUpperCase()] ?? field;
}

// 主键和几何不在详情里列出
const HIDDEN_FIELDS = new Set(['guid', 'geom', 'geometry']);

// 后端配的字段名称，按小写的字段编码；没配的不在里面
type FieldNames = ReadonlyMap<string, string>;

// 没登记叫法和格式的字段：叫法先用后端配的，再查三调的字段名表（大小写不敏感），没有值时为 null
function plainRow(key: string, value: unknown, names: FieldNames): FeatureRow {
  const label = names.get(key.toLowerCase()) ?? LANDUSE_FIELD_LABELS[key.toUpperCase()] ?? null;
  return { key, label, value: isEmptyValue(value) ? null : plainText(value) };
}

// 附注的文字：附注字段没有值（isEmptyValue，0 有值）时为 undefined；照字段的值写，前端不推算
function noteText(note: DetailNote, entries: FieldEntries): string | undefined {
  const value = entries.get(note.field)?.value;
  return isEmptyValue(value) ? undefined : `${note.prefix ?? ''}${plainText(value)}${note.suffix ?? ''}`;
}

// 登记的字段：叫法先用后端配的、再用登记的（用户 2026-12-08），格式按登记的；本字段有值时附注放进第二行
function registeredRow(
  field: DetailField,
  key: string,
  value: unknown,
  entries: FieldEntries,
  names: FieldNames
): FeatureRow {
  const plain = plainRow(key, value, names);
  const label = names.get(field.field) ?? field.label ?? plain.label;
  if (!field.format) {
    const note = plain.value === null || !field.note ? undefined : noteText(field.note, entries);
    return note === undefined ? { ...plain, label } : { ...plain, label, secondary: note };
  }
  const formatted = formatFieldValue(field.format, value);
  if (!formatted) {
    return { key, label, value: null };
  }
  const { text, secondary } = formatted;
  return secondary === undefined ? { key, label, value: text } : { key, label, value: text, secondary };
}

/** 警示条的文字"叫法：原值"：登记了警示条、取值命中时有，原值照写不改写；否则为 null */
export function featureAlert(
  code: string,
  properties: Readonly<FeatureRecord>,
  spec: DetailSpec | null = detailSpecOf(code)
): string | null {
  if (!spec?.alert) {
    return null;
  }
  const { field, values } = spec.alert;
  // 只认整个取值相等的字符串，同不写分隔符的叠加项的 match
  const value = fieldEntries(properties).get(field)?.value;
  if (typeof value !== 'string' || !values.includes(value)) {
    return null;
  }
  return `${registeredLabel(spec, field)}：${value}`;
}

/** 详情字段行的选项 */
export interface FeatureRowsOptions {
  /** 挂接的汇总（related.ts 的 relatedRows），紧跟在登记的 after 字段后面 */
  readonly related?: readonly FeatureRow[];
  /** 详情接口给的字段配置（顺序同属性）；没有时（查不到详情、用地图上的属性）不按重要字段筛，叫法不用后端的 */
  readonly fields?: readonly FeatureField[] | null;
  /** 显示全部：同时有重要和不重要的字段时列出全部字段，连登记为隐藏的；否则不起作用 */
  readonly all?: boolean;
}

/**
 * 详情的字段行，没有值的照样按顺序列出（显示"-"）。有重要字段、不是显示全部时只列重要字段，按接口的顺序；
 * 否则没登记的资源按接口返回的顺序，登记了的，登记的字段按登记的顺序排在前面，没列出的按接口返回的顺序接在后面，
 * 隐藏的只在显示全部时列出。挂接的汇总紧跟在登记的 after 字段后面（只列重要字段时 after 要在其中）
 */
export function featureRows(
  code: string,
  properties: Readonly<FeatureRecord>,
  spec: DetailSpec | null = detailSpecOf(code),
  { related = [], fields = null, all = false }: FeatureRowsOptions = {}
): FeatureRow[] {
  const names: FieldNames = new Map(
    fields?.flatMap(({ code: key, name }) => (name === null ? [] : [[key.toLowerCase(), name] as const]))
  );
  const entries = fieldEntries(properties);
  const registered = new Map(spec?.fields.map(field => [field.field, field]));
  const rows: FeatureRow[] = [];
  const after = spec?.related?.after;
  // 换要素时显示全部留着，对没有切换按钮的要素不起作用
  const showAll = all && canShowAllFields(fields);
  if (fields && !showAll && hasImportantFields(fields)) {
    for (const { code: key } of fields.filter(field => field.important)) {
      const field = registered.get(key.toLowerCase());
      const value = properties[key];
      rows.push(field ? registeredRow(field, key, value, entries, names) : plainRow(key, value, names));
      if (key.toLowerCase() === after) {
        rows.push(...related);
      }
    }
    return rows;
  }
  for (const field of spec?.fields ?? []) {
    const entry = entries.get(field.field);
    if (entry) {
      rows.push(registeredRow(field, entry.key, entry.value, entries, names));
    } else if (field.always) {
      rows.push(registeredRow(field, field.field, null, entries, names));
    }
    if (field.field === after) {
      rows.push(...related);
    }
  }
  const hidden = new Set([...HIDDEN_FIELDS, ...(showAll ? [] : (spec?.hidden ?? []))]);
  for (const [key, value] of Object.entries(properties)) {
    const lower = key.toLowerCase();
    if (!hidden.has(lower) && !registered.has(lower)) {
      rows.push(plainRow(key, value, names));
    }
  }
  return rows;
}
