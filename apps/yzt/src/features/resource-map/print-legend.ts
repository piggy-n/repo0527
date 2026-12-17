import { bbox } from '@turf/bbox';
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { Polygon } from 'geojson';
import type { RenderedFeature, ScreenBox, ToolView } from '@mx/map-core';
import { screenBoxPolygon } from '@mx/map-tools';
import type { PrintLegendBlock, PrintLegendRow } from '@/shared/map/print/print-legend';
import type { ResourceGeometry } from '@/shared/resource-catalog/catalog';
import { clipToScope, intersectsScope, type RegionScope } from '@/shared/map/region/region-scope';
import { clipBoxToSwipe, type PickResource, pickResources } from './feature-query';
import { landuseItemLabel, landuseLegendItems, legendEntry, type LegendSwatch, type YearLegendOptions } from './legend';
import { drawLegendSwatch, drawYearOutline } from './legend-canvas';
import {
  isResourceBodyLayer,
  noYearOverride,
  overlayIdOfLayer,
  type ResourceLayersState,
  resourceYearOutline,
  type SwipeSide,
  type SwipeSideOf,
  yearSymbolOverride
} from './resource-layers';
import type { ResourceSymbolOverride, SymbolOverrideOf } from './resource-symbols';
import { classKeyOf, type ClassKeyOf } from './style-registry';
import { drawsTint, overlayMatcher, valueOverlaysOf, type ValueOverlaysOf } from './value-overlays';
import type { YearOutlineLook } from './year-styles';

// 导出图片的资源图例（ADR 0174）：只列画面里画出来的资源，按属性配色的只列画面里出现的取值（用户 2026-11-24，
// ADR 0043 第 3 节留下的按需统计）；整屏查一次渲染要素，按图层同一个 match 求出取值

/** 参与打印的资源：画在地图上、当前级别显示、没被校验拦下、看得见（透明度大于 0）的，从上到下 */
export function printedResources(
  state: ResourceLayersState,
  invalid: ReadonlyMap<string, unknown>,
  zoom: number
): PickResource[] {
  return pickResources(state, invalid, zoom).filter(
    ({ resource }) => (state.displays.get(resource.code)?.opacity ?? 0) > 0
  );
}

/**
 * 画面里画出来的资源和取值：键是资源这一年的数据源（ADR 0195，几年各自一项），值是画出的要素的取值键；统一符号的资源是空集合，
 * 没画出要素（或者只画出改色的点）的资源不在里面
 */
export type RenderedClasses = ReadonlyMap<string, ReadonlySet<string>>;

/** 画面里画出来的叠加项：键是资源这一年的数据源，值是画出了图层的叠加项 id；没画出叠加项的资源不在里面 */
export type RenderedOverlays = ReadonlyMap<string, ReadonlySet<string>>;

/** 整屏查一次得到的：画出来的取值和叠加项 */
export interface RenderedLegend {
  readonly classes: RenderedClasses;
  readonly overlays: RenderedOverlays;
}

export interface PrintLegendInput {
  readonly state: ResourceLayersState;
  readonly invalid: ReadonlyMap<string, unknown>;
  readonly overrideOf: SymbolOverrideOf;
  readonly zoom: number;
  /** 叠加项的登记；不传时是 value-overlays.ts 的登记，参数留给测试 */
  readonly overlaysOf?: ValueOverlaysOf;
  /** 按年份配的样式（ADR 0195），同地图和右侧图例；不传时没有按年份的样式，年份轮廓照样有（ADR 0196） */
  readonly yearOptions?: YearLegendOptions;
}

// 识别目标那一年画出来的覆盖：同地图（ADR 0195 第 3 节）
function targetOverride(
  { overrideOf, yearOptions = {} }: PrintLegendInput,
  { resource, year }: PickResource
): ResourceSymbolOverride | undefined {
  const { yearOverrideOf = noYearOverride } = yearOptions;
  return yearSymbolOverride(resource, year, overrideOf, yearOverrideOf);
}

export interface RenderedClassesInput extends PrintLegendInput {
  readonly view: Pick<ToolView, 'queryRendered' | 'pick'>;
  /** 地图的 CSS 尺寸：整屏查询 */
  readonly size: { readonly width: number; readonly height: number };
  /** 区划裁剪的范围：只算范围里的要素（同点选、框选，ADR 0051）；没有时为 null */
  readonly scope: RegionScope | null;
  /** 三维里拉伸的面（拥有者的 extrudedInScene）：按立体形状查到，足迹在画面以外、楼身露出来的也算，只看足迹在不在区划里 */
  readonly extruded?: (code: string) => boolean;
  /** 卷帘时按分隔条位置（0～1）与年份所属一侧裁剪查询范围，只统计画在对应半屏里的要素 */
  readonly swipe?: { readonly position: number; readonly sideOf: SwipeSideOf } | null;
}

// 外包框的四角，首尾相接
function boxRing([west, south, east, north]: readonly number[]): number[][] {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
  ];
}

// 要素的外包矩形；都没有几何时为 null
function featureBounds(features: readonly RenderedFeature[]): Polygon | null {
  const geometries = features.flatMap(({ geometry }) => (geometry ? [geometry] : []));
  if (geometries.length === 0) {
    return null;
  }
  return { type: 'Polygon', coordinates: [boxRing(bbox({ type: 'GeometryCollection', geometries }))] };
}

// 区划在画面里的部分（同框选的 planBox），之后每个要素只和画面里的边界求交。画面是四角拾取到的地面；三维里有一角是天空时
// 用查到的要素的外包矩形，要素都在矩形里，结果相同。区划整个在画面里时不裁：精确求交整个区划要近 200 毫秒（南京市界），
// 画面是凸四边形，区划的外包矩形四角都在里面就整个在里面
function scopeInView(
  scope: RegionScope,
  box: ScreenBox,
  view: Pick<ToolView, 'pick'>,
  features: readonly RenderedFeature[]
): RegionScope | null {
  const screen = screenBoxPolygon(box, at => view.pick(at, { ground: true })) ?? featureBounds(features);
  if (!screen) {
    return null;
  }
  const whole = boxRing(bbox(scope)).every(corner => booleanPointInPolygon(corner, screen));
  return whole ? scope : clipToScope(screen, scope);
}

// 要素的几何和范围相交；没有范围时都算
const within =
  (bounds: RegionScope | null) =>
  ({ geometry }: RenderedFeature): boolean =>
    bounds === null || (geometry !== undefined && intersectsScope(geometry, bounds));

// 点的改色：叠加项的 id 和要素命不命中，按登记的先后
interface DrawnTint {
  readonly id: string;
  readonly matches: (properties: Readonly<Record<string, unknown>>) => boolean;
}

// 一个资源画出来的取值和叠加项，都只算范围里的；已经有了的不再求交。叠加项按自己的图层认（描边、衬底、徽标、点的小标），这些图层上的
// 要素不算取值。改色的点没有自己的图层：本体图层上
// 命中改色的点算画出了这一项，同地图的 case 只算登记在前的一项；命中改色的点画成改过的颜色，在哪个图层上都不算它的取值
// （标注图层、框选的批量高亮和资源共用数据源，也会查到，这些图层上的要素不算取值）。keys 为 null 是没有画出来、没改色的要素，统一符号的资源画出来时是空集合
function drawnOf(
  code: string,
  features: readonly RenderedFeature[],
  inside: (feature: RenderedFeature) => boolean,
  keyOf: ClassKeyOf | null,
  tints: readonly DrawnTint[]
): { readonly keys: ReadonlySet<string> | null; readonly overlays: ReadonlySet<string> } {
  const overlays = new Set<string>();
  const keys = new Set<string>();
  let drawn = false;
  for (const feature of features) {
    const layerOverlay = overlayIdOfLayer(code, feature.layerId);
    if (layerOverlay !== null) {
      if (!overlays.has(layerOverlay) && inside(feature)) {
        overlays.add(layerOverlay);
      }
      continue;
    }
    const tint = tints.find(({ matches }) => matches(feature.properties));
    if (tint) {
      if (isResourceBodyLayer(code, feature.layerId) && !overlays.has(tint.id) && inside(feature)) {
        overlays.add(tint.id);
      }
      continue;
    }
    if (!isResourceBodyLayer(code, feature.layerId)) {
      continue;
    }
    if (!keyOf) {
      drawn = drawn || inside(feature);
      continue;
    }
    const key = keyOf(feature.properties);
    if (!keys.has(key) && inside(feature)) {
      keys.add(key);
    }
  }
  const shown = keyOf ? keys.size > 0 : drawn;
  return { keys: shown ? keys : null, overlays };
}

/**
 * 整屏查一次各资源画出来的要素，求出取值和画出来的叠加项。有区划范围时只算范围里的：先把区划裁到画面里，每个要素先求取值，
 * 已经有了的取值不再求交，统一符号的资源找到一个范围里的要素就停（三维里拉伸的面和整个区划求交，同框选）。点的改色按命中条件认，
 * 命中的点不算它的取值
 */
export function renderedLegend(input: RenderedClassesInput): RenderedLegend {
  const {
    view,
    state,
    invalid,
    zoom,
    size,
    scope,
    extruded = () => false,
    overlaysOf = valueOverlaysOf,
    swipe = null
  } = input;
  const fullBox: ScreenBox = { from: { x: 0, y: 0 }, to: { x: size.width, y: size.height } };
  const dividerX = swipe ? Math.min(Math.max(swipe.position, 0), 1) * size.width : null;
  const queried = printedResources(state, invalid, zoom).map(target => {
    const side: SwipeSide = swipe ? swipe.sideOf(target.resource.code, target.year) : 'both';
    const box = swipe && dividerX !== null ? clipBoxToSwipe(fullBox, side, dividerX) : fullBox;
    const features = box ? view.queryRendered(box, { sources: [target.sourceId], withGeometry: scope !== null }) : [];
    return { target, side, box, features };
  });
  const classes = new Map<string, ReadonlySet<string>>();
  const overlays = new Map<string, ReadonlySet<string>>();
  const areas = new Map<SwipeSide, RegionScope | null>();
  const areaFor = (side: SwipeSide, box: ScreenBox): RegionScope | null => {
    if (!scope) {
      return null;
    }
    const cached = areas.get(side);
    if (cached !== undefined) {
      return cached;
    }
    const sideFeatures = queried.filter(item => item.side === side).flatMap(({ features }) => features);
    const resolved = scopeInView(scope, box, view, sideFeatures);
    areas.set(side, resolved);
    return resolved;
  };
  const inScope = within(scope);
  for (const { target, side, box, features } of queried) {
    if (!box || features.length === 0) {
      continue;
    }
    const area = areaFor(side, box);
    if (scope && !area) {
      continue;
    }
    const { resource } = target;
    const inside = extruded(resource.code) ? inScope : within(area);
    const tints = overlaysOf(resource.code)
      .filter(overlay => drawsTint(resource.geometry, overlay))
      .map(overlay => ({ id: overlay.id, matches: overlayMatcher(overlay) }));
    const keyOf = classKeyOf(resource, zoom, targetOverride(input, target));
    const { keys, overlays: drawnOverlays } = drawnOf(resource.code, features, inside, keyOf, tints);
    if (drawnOverlays.size > 0) {
      overlays.set(target.sourceId, drawnOverlays);
    }
    if (keys) {
      classes.set(target.sourceId, keys);
    }
  }
  return { classes, overlays };
}

/** 打印图例里的一个取值 */
export interface PrintItem {
  readonly key: string;
  readonly label: string;
  /** 年份轮廓那一行只画轮廓，没有符号 */
  readonly swatch: LegendSwatch | null;
  /** 叠在符号上的年份轮廓（ADR 0196） */
  readonly yearOutline?: YearOutlineLook;
  readonly geometry?: ResourceGeometry;
}

/**
 * 打印图例里的一个资源：统一符号是一行；按属性配色的是一组，只有画面里出现的取值，次序同右侧图例。不写过滤条件
 * （用户 2026-11-24）：画出来的要素已经按条件过滤，类别只列画面里出现的。画面里有叠加项时接在类别后面；
 * 统一符号的资源这时也是一组，第一行是资源名
 */
export type PrintEntry =
  | {
      readonly kind: 'symbol';
      readonly code: string;
      readonly title: string;
      readonly opacity: number;
      readonly swatch: LegendSwatch;
      /** 叠在符号上的年份轮廓（ADR 0196） */
      readonly yearOutline?: YearOutlineLook;
    }
  | {
      readonly kind: 'classes';
      readonly code: string;
      readonly title: string;
      /** 跨列时下一列开头的标题 */
      readonly continued: string;
      readonly opacity: number;
      readonly items: readonly PrintItem[];
    };

const NO_RENDERED_OVERLAYS: RenderedOverlays = new Map();

// 统一符号的资源有叠加项时那一组的第一行（资源本身）的键
const UNIFORM_ITEM = '$uniform';

// 按属性配色的资源画着几年时，年份轮廓单独一行的键
const YEAR_OUTLINE_ITEM = '$year-outline';

/**
 * 打印图例里的资源（纯数据）：符号同右侧图例的推导（legendEntry），按分类过滤时只有勾着的类别；名称后面带年份。
 * 叠加项只列画面里画出来的；画面里只有改色的点时只列叠加项
 */
export function printEntries(
  input: PrintLegendInput,
  rendered: RenderedClasses,
  renderedOverlays: RenderedOverlays = NO_RENDERED_OVERLAYS
): PrintEntry[] {
  const { state, invalid, zoom, overlaysOf = valueOverlaysOf } = input;
  return printedResources(state, invalid, zoom).flatMap((target): PrintEntry[] => {
    const { resource, year, filter, sourceId } = target;
    const present = rendered.get(sourceId);
    const drawnOverlays = renderedOverlays.get(sourceId);
    if (!present && !drawnOverlays) {
      return [];
    }
    const { code, name } = resource;
    const opacity = state.displays.get(code)?.opacity ?? 1;
    const title = `${name}（${year}）`;
    const continued = `${name}（${year}，续）`;
    const entry = legendEntry(resource, year, targetOverride(input, target), filter, overlaysOf);
    const yearOutline = resourceYearOutline(state.displays.get(code), year, input.overrideOf(code)) ?? undefined;
    const outlined = yearOutline ? { yearOutline } : {};
    const geometry = resource.geometry;
    const overlays: PrintItem[] = (entry.overlays ?? [])
      .filter(({ id, excluded }) => !excluded && drawnOverlays?.has(id) === true)
      .map(({ id, label, swatch }) => ({ key: id, label, swatch }));
    if (entry.kind === 'symbol' || entry.mode === 'uniform') {
      if (overlays.length === 0) {
        return present ? [{ kind: 'symbol', code, title, opacity, swatch: entry.swatch, ...outlined }] : [];
      }
      // 画面里只有改色的点时不列资源本身那一行
      const own = present ? [{ key: UNIFORM_ITEM, label: name, swatch: entry.swatch, geometry, ...outlined }] : [];
      return [{ kind: 'classes', code, title, continued, opacity, items: [...own, ...overlays] }];
    }
    let items: PrintItem[];
    if (entry.kind === 'values') {
      // 图例条目列出全部类别（过滤掉的在右侧图例里淡显，ADR 0175）；打印只列画在地图上的：没过滤掉、画面里出现的
      items = entry.values.filter(({ key, excluded }) => !excluded && present?.has(key) === true);
    } else {
      const { swatches, excluded } = entry;
      const shown = new Map([...swatches].filter(([key]) => !excluded.has(key) && present?.has(key) === true));
      items = landuseLegendItems('', shown).flatMap(item => {
        const swatch = swatches.get(item.key);
        return swatch ? [{ key: item.key, label: landuseItemLabel(item), swatch }] : [];
      });
    }
    if (items.length === 0 && overlays.length === 0) {
      return [];
    }
    // 年份轮廓：按类别的各行不叠，组前单独一行
    const outlineRow: PrintItem[] = yearOutline
      ? [{ key: YEAR_OUTLINE_ITEM, label: '年份轮廓', swatch: null, yearOutline, geometry }]
      : [];
    return [{ kind: 'classes', code, title, continued, opacity, items: [...outlineRow, ...items, ...overlays] }];
  });
}

/** 打印图例里资源的几组（ADR 0174）：符号按图层的透明度变淡，同右侧图例 */
export function resourcePrintBlocks(entries: readonly PrintEntry[]): PrintLegendBlock[] {
  return entries.map((entry): PrintLegendBlock => {
    const row = (
      label: string,
      swatch: LegendSwatch | null,
      outline?: YearOutlineLook,
      geometry: ResourceGeometry | undefined = swatch?.geometry
    ): PrintLegendRow => ({
      label,
      drawSwatch: (context, box) => {
        if (swatch) {
          drawLegendSwatch(context, swatch, box, entry.opacity);
        }
        if (outline && geometry) {
          drawYearOutline(context, geometry, outline, box, entry.opacity);
        }
      }
    });
    if (entry.kind === 'symbol') {
      return { title: null, rows: [row(entry.title, entry.swatch, entry.yearOutline)] };
    }
    const { title, continued, items } = entry;
    return { title, continued, rows: items.map(item => row(item.label, item.swatch, item.yearOutline, item.geometry)) };
  });
}
