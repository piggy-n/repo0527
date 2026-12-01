import type { BBox, Polygon } from 'geojson';
import type { LngLat, PickResult, ScreenBox, ScreenPoint, ToolView } from '@mx/map-core';
import type { AnchorFrame } from '@/shared/map/polygon-anchor';
import { clipToScope, type RegionScope, scopeContains, scopeEdgesNear } from '@/shared/map/region/region-scope';
import { type BadgeAnchors, type BadgeTarget, nextBadgeAnchors, NO_ANCHORS, type UnionBudget } from './overlay-badges';
import { BADGE_RADIUS } from './value-overlays';

// 叠加项徽标的整屏查询和这一刻的画面（纯函数）：拥有者 useOverlayBadges 在画面稳定后调用，锚点的推导见 overlay-badges.ts

/** 离画布边这么近（徽标的半径加 1 像素）的点算看不见：徽标会被画布边切掉 */
export const BADGE_INSET = BADGE_RADIUS + 1;

/** 画布的 CSS 尺寸 */
export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

/** 这一刻的画面（badgeFrame）的输入 */
export interface BadgeFrameInput {
  readonly size: CanvasSize;
  readonly zoom: number;
  /** 区划范围（同 region-clip 的输入）：徽标只放在区划里看得见的部分；没有时为 null */
  readonly scope: RegionScope | null;
  /** 点在不在区划里；不给时直接判断，拥有者按点的对象记下结果 */
  readonly contains?: (scope: RegionScope, lngLat: LngLat) => boolean;
}

/** 整屏求锚点：上一轮的结果、要放徽标的资源和这一刻的画面 */
export interface RenderedBadgesInput {
  readonly previous: BadgeAnchors;
  /** previous 是在哪个画面里放的；见 nextBadgeAnchors */
  readonly placedIn: AnchorFrame | null;
  readonly targets: readonly BadgeTarget[];
  readonly size: CanvasSize;
  /** 这一刻的画面（badgeFrame）：投影、画布尺寸、区划都没变时拥有者给同一个对象 */
  readonly frame: AnchorFrame;
  /** 这一轮求并集的预算；不给时从现在起 ROUND_BUDGET_MS */
  readonly budget?: UnionBudget;
}

// 只算一次的值
function once<T>(compute: () => T): () => T {
  let cached: { readonly value: T } | null = null;
  return () => (cached ??= { value: compute() }).value;
}

type GroundPick = (point: ScreenPoint) => PickResult;

function groundAt(pick: GroundPick, point: ScreenPoint): LngLat | null {
  const result = pick(point);
  return result.kind === 'hit' ? result.lngLat : null;
}

// 竖边上从上往下第一个拾取得到地面的点（上端是天空时二分到 1 像素以内）；below 是下端拾取到的地面
function firstGround(pick: GroundPick, x: number, top: number, bottom: number, below: LngLat): LngLat {
  const upper = groundAt(pick, { x, y: top });
  if (upper) {
    return upper;
  }
  let [sky, ground, found] = [top, bottom, below];
  while (ground - sky > 1) {
    const middle = (sky + ground) / 2;
    const hit = groundAt(pick, { x, y: middle });
    if (hit) {
      [ground, found] = [middle, hit];
    } else {
      sky = middle;
    }
  }
  return found;
}

/**
 * 屏幕矩形（from 是左上角）里看得见的地面（经纬度，左上起顺时针）：四角都拾取得到时就是四角；三维上方是天空时，左右两边
 * 各从上往下找第一个拾取得到地面的点，和下面两角拼成四边形（地平线在屏幕上是直线）。下面两角拾取不到时为 null
 */
export function visibleGround({ from, to }: ScreenBox, pick: GroundPick): Polygon | null {
  const bottomRight = groundAt(pick, to);
  const bottomLeft = groundAt(pick, { x: from.x, y: to.y });
  if (!bottomRight || !bottomLeft) {
    return null;
  }
  const topLeft = firstGround(pick, from.x, from.y, to.y, bottomLeft);
  const topRight = firstGround(pick, to.x, from.y, to.y, bottomRight);
  const ring = [topLeft, topRight, bottomRight, bottomLeft, topLeft].map(([lng, lat]) => [lng, lat]);
  return { type: 'Polygon', coordinates: [ring] };
}

// 屏幕上一点到线段的距离
function segmentDistance(point: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const squared = dx * dx + dy * dy;
  const t = squared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / squared));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

const SQUARE_CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1]
] as const;

// 区划的边在屏幕上离这一点不近于 BADGE_INSET：以它为中心、边长两倍 BADGE_INSET 的方框四角拾取到的地面，外包框里的边
// 投影到屏幕上量距离。有一角是天空、边的端点投影不到时算太近
function clearOfEdges(view: Pick<ToolView, 'project' | 'pick'>, scope: RegionScope, point: ScreenPoint): boolean {
  const corners = SQUARE_CORNERS.map(([dx, dy]) =>
    groundAt(at => view.pick(at, { ground: true }), { x: point.x + dx * BADGE_INSET, y: point.y + dy * BADGE_INSET })
  );
  if (corners.some(corner => corner === null)) {
    return false;
  }
  const lngs = corners.map(corner => corner?.[0] ?? 0);
  const lats = corners.map(corner => corner?.[1] ?? 0);
  const box: BBox = [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
  return scopeEdgesNear(scope, box).every(([[x1 = 0, y1 = 0], [x2 = 0, y2 = 0]]) => {
    const [a, b] = [view.project([x1, y1]), view.project([x2, y2])];
    return a !== null && b !== null && segmentDistance(point, a, b) >= BADGE_INSET;
  });
}

/**
 * 这一刻的画面：投影在内缩 BADGE_INSET 的画布里、在区划里并且离区划的边不近于 BADGE_INSET（徽标不压到区划外的遮罩下面）
 * 的点看得见，按点的对象记下；看得见的范围是内缩框里拾取到的地面（visibleGround），再和区划求交，只在要用时算
 */
export function badgeFrame(
  view: Pick<ToolView, 'project' | 'pick'>,
  { size: { width, height }, zoom, scope, contains = scopeContains }: BadgeFrameInput
): AnchorFrame {
  const fits = width > 2 * BADGE_INSET && height > 2 * BADGE_INSET;
  const project = (lngLat: LngLat) => view.project(lngLat);
  const known = new WeakMap<LngLat, boolean>();
  const visible = (lngLat: LngLat) => {
    const point = fits ? project(lngLat) : null;
    return (
      point !== null &&
      point.x >= BADGE_INSET &&
      point.x <= width - BADGE_INSET &&
      point.y >= BADGE_INSET &&
      point.y <= height - BADGE_INSET &&
      (scope === null || (contains(scope, lngLat) && clearOfEdges(view, scope, point)))
    );
  };
  return {
    zoom,
    visible: lngLat => {
      const cached = known.get(lngLat);
      if (cached !== undefined) {
        return cached;
      }
      const result = visible(lngLat);
      known.set(lngLat, result);
      return result;
    },
    screenDistance: (a, b) => {
      const [from, to] = [project(a), project(b)];
      return from && to ? Math.hypot(to.x - from.x, to.y - from.y) : Infinity;
    },
    visibleArea: once(() => {
      if (!fits) {
        return null;
      }
      const inner: ScreenBox = {
        from: { x: BADGE_INSET, y: BADGE_INSET },
        to: { x: width - BADGE_INSET, y: height - BADGE_INSET }
      };
      const ground = visibleGround(inner, at => view.pick(at, { ground: true }));
      if (!ground) {
        return null;
      }
      return scope ? clipToScope(ground, scope) : ground;
    })
  };
}

/**
 * 整屏查一次承载层画出的命中图斑（只查承载层，MapLibre 不解码别的图层的要素），求出下一轮的锚点；没有要放徽标的资源时
 * 不查，是 NO_ANCHORS
 */
export function renderedBadgeAnchors(
  view: Pick<ToolView, 'queryRendered'>,
  input: RenderedBadgesInput
): BadgeAnchors {
  const { previous, placedIn, targets, size, frame, budget } = input;
  if (targets.length === 0) {
    return NO_ANCHORS;
  }
  const features = view.queryRendered(
    { from: { x: 0, y: 0 }, to: { x: size.width, y: size.height } },
    {
      sources: [...new Set(targets.map(({ sourceId }) => sourceId))],
      layers: targets.flatMap(({ hitLayerIds }) => hitLayerIds),
      withGeometry: true
    }
  );
  return nextBadgeAnchors({ previous, placedIn, targets, features, frame, ...(budget ? { budget } : {}) });
}
