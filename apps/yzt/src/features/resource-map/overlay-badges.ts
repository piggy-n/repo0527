import type { Feature, FeatureCollection, Point } from 'geojson';
import type { LngLat, RenderedFeature } from '@mx/map-core';
import {
  type AnchorFrame,
  combineSignatures,
  type MergedPolygon,
  mergePieces,
  pieceSignature,
  placeAnchor,
  type PolygonShape,
  stillValid
} from '@/shared/map/polygon-anchor';
import { isFeatureGuid } from './api';

// 叠加项徽标的锚点（value-overlays.ts）：画面稳定后整屏查到的承载层要素按 guid 合并各片，每块地一个点（纯函数），
// 拥有者 useOverlayBadges 持有状态；几何见 shared/map/polygon-anchor.ts，整屏查询和画面见 rendered-badges.ts。
// 不导入 resource-layers.ts（它导入这里），不成环；也不导入 @mx/map-tools，资源图层的纯逻辑测试能在 node 环境跑

/** 要放徽标的资源 */
export interface BadgeTarget {
  readonly code: string;
  /** 资源的矢量数据源 */
  readonly sourceId: string;
  /** 画徽标的叠加项的承载层 */
  readonly hitLayerIds: readonly string[];
  /** 锚点的键（瓦片集和瓦片图层名）：换了年份就作废 */
  readonly key: string;
  readonly minzoom: number | undefined;
}

/** 一块地的锚点 */
export interface BadgeAnchor {
  readonly merged: MergedPolygon;
  /** 看不见时为 null */
  readonly at: LngLat | null;
  /** 交给徽标数据源的点，属性是图斑的属性；看不见时为 null */
  readonly feature: Feature<Point> | null;
}

/** 一个资源的锚点 */
export interface ResourceBadges {
  readonly key: string;
  /** 按 guid；没有 guid 的片各算一块，按 "piece:" 加片的签名 */
  readonly anchors: ReadonlyMap<string, BadgeAnchor>;
  /** 交给会话的数据，点按键排序；不原地修改 */
  readonly data: FeatureCollection<Point>;
}

/** 各资源的锚点，按 code */
export type BadgeAnchors = ReadonlyMap<string, ResourceBadges>;

export const NO_ANCHORS: BadgeAnchors = new Map();

/** 没有锚点时徽标数据源的数据：同一个对象，数据源一直留着，不反复增删 */
export const NO_POINTS: FeatureCollection<Point> = { type: 'FeatureCollection', features: [] };

/** 一轮最多求这么多次并集，超出的先取最大的一片，下一轮再算 */
export const MAX_UNIONS = 200;

export interface BadgeAnchorsInput {
  /** 上一轮的结果：没变的部分沿用同一个对象 */
  readonly previous: BadgeAnchors;
  /** previous 是在哪个画面里放的：和 frame 是同一个对象时，合并结果没变的地块沿用锚点、不再放置；没有时为 null */
  readonly placedIn?: AnchorFrame | null;
  /** 要放徽标的资源，从上到下 */
  readonly targets: readonly BadgeTarget[];
  /** 整屏查到的承载层要素，带几何 */
  readonly features: readonly RenderedFeature[];
  readonly frame: AnchorFrame;
  /** 这一轮求并集的预算；参数留给测试 */
  readonly unions?: number;
}

// 一块地：属性取第一片的，片按签名去重（同一片在几个承载层上各出现一次）
interface Plot {
  readonly properties: Readonly<Record<string, unknown>>;
  readonly pieces: Map<string, PolygonShape>;
}

// 这个资源承载层上的面，按块分好
function plotsOf(target: BadgeTarget, features: readonly RenderedFeature[]): Map<string, Plot> {
  const hit = new Set(target.hitLayerIds);
  const plots = new Map<string, Plot>();
  for (const { sourceId, layerId, properties, geometry } of features) {
    if (
      sourceId !== target.sourceId ||
      !hit.has(layerId) ||
      (geometry?.type !== 'Polygon' && geometry?.type !== 'MultiPolygon')
    ) {
      continue;
    }
    const signature = pieceSignature(geometry);
    const { guid } = properties;
    const key = isFeatureGuid(guid) ? guid : `piece:${signature}`;
    const plot = plots.get(key) ?? { properties, pieces: new Map<string, PolygonShape>() };
    plot.pieces.set(signature, geometry);
    plots.set(key, plot);
  }
  return plots;
}

const samePoint = (a: LngLat | null, b: LngLat | null) =>
  a === b || (a !== null && b !== null && a[0] === b[0] && a[1] === b[1]);

// 锚点：合并结果和位置都没变时是原来的对象；位置没变时沿用原来的点
function anchorOf(
  cached: BadgeAnchor | undefined,
  merged: MergedPolygon,
  at: LngLat | null,
  properties: Readonly<Record<string, unknown>>
): BadgeAnchor {
  if (cached && samePoint(cached.at, at)) {
    return cached.merged === merged ? cached : { ...cached, merged };
  }
  const feature: Feature<Point> | null = at && {
    type: 'Feature',
    properties: { ...properties },
    geometry: { type: 'Point', coordinates: [...at] }
  };
  return { merged, at, feature };
}

function sameEntries<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): boolean {
  return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

const byKey = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

// 一个资源这一轮的锚点；画面里没有它的地块时为 null。samePlace：上一轮也是在这个画面里放的
function resourceBadges(
  target: BadgeTarget,
  features: readonly RenderedFeature[],
  frame: AnchorFrame,
  samePlace: boolean,
  own: ResourceBadges | undefined,
  budget: { left: number }
): ResourceBadges | null {
  const anchors = new Map<string, BadgeAnchor>();
  for (const [key, { properties, pieces }] of plotsOf(target, features)) {
    const signature = combineSignatures(pieces.keys());
    const cached = own?.anchors.get(key);
    let merged: MergedPolygon;
    if (cached && stillValid(cached.merged, signature, frame.zoom)) {
      ({ merged } = cached);
    } else {
      const union = budget.left > 0;
      merged = mergePieces([...pieces.values()], { zoom: frame.zoom, union });
      // 真的求了并集才算进预算：一片、太小的不算
      if (union && pieces.size > 1 && merged.partial !== 'small') {
        budget.left -= 1;
      }
    }
    // 同一个画面、同样的合并结果放出来的位置相同（placeAnchor 对自己的结果不再移动），放不下的也不再求交
    if (samePlace && cached?.merged === merged) {
      anchors.set(key, cached);
      continue;
    }
    anchors.set(key, anchorOf(cached, merged, placeAnchor(merged, frame, cached?.at ?? null), properties));
  }
  if (anchors.size === 0) {
    return null;
  }
  if (own && sameEntries(own.anchors, anchors)) {
    return own;
  }
  const points = [...anchors].toSorted(byKey).flatMap(([, { feature }]) => (feature ? [feature] : []));
  // 点都没变（锚点只换了合并结果）时数据还是原来的对象，会话不重新解析
  const previousPoints = own?.data.features;
  const unchanged =
    previousPoints?.length === points.length && previousPoints.every((feature, index) => feature === points[index]);
  const data: FeatureCollection<Point> =
    own && unchanged ? own.data : { type: 'FeatureCollection', features: points };
  return { key: target.key, anchors, data };
}

/**
 * 下一轮的锚点：每个资源按承载层上的地块，每块地一个点。上一轮的键不同时不沿用；当前级别低于资源的最小级别时原样保留上一轮
 * （图层的 minzoom 把徽标藏起来了，放大回来立即有）；片没变（签名相同）时沿用合并结果，超出预算的下一轮再算；
 * 位置的规则见 placeAnchor，上一轮在同一个画面里放过、合并结果没变的沿用。都没变时返回 previous 本身，只变了一个资源时只换它
 */
export function nextBadgeAnchors({
  previous,
  placedIn = null,
  targets,
  features,
  frame,
  unions = MAX_UNIONS
}: BadgeAnchorsInput): BadgeAnchors {
  const budget = { left: unions };
  const samePlace = placedIn === frame;
  const next = new Map<string, ResourceBadges>();
  for (const target of targets) {
    const kept = previous.get(target.code);
    const own = kept?.key === target.key ? kept : undefined;
    if (target.minzoom !== undefined && frame.zoom < target.minzoom) {
      if (own) {
        next.set(target.code, own);
      }
      continue;
    }
    const badges = resourceBadges(target, features, frame, samePlace, own, budget);
    if (badges) {
      next.set(target.code, badges);
    }
  }
  return sameEntries(previous, next) ? previous : next;
}
