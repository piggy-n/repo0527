import { bboxClip } from '@turf/bbox-clip';
import type { BBox, Polygon } from 'geojson';
import type { LngLat, PickResult, RenderedFeature, ScreenBox, ScreenPoint, ToolView } from '@mx/map-core';
import type { AnchorFrame } from '@/shared/map/polygon-anchor';
import {
  clipToScope,
  type RegionScope,
  scopeContains,
  type ScopeEdge,
  scopeEdgesNear
} from '@/shared/map/region/region-scope';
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

// 屏幕上线段离一点最近的地方
function closestOnSegment(point: ScreenPoint, a: ScreenPoint, b: ScreenPoint): ScreenPoint {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const squared = dx * dx + dy * dy;
  const t = squared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / squared));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

/** 线段（经纬度）裁到矩形里（Liang–Barsky）；不经过矩形时为 null */
export function clipEdge([[x1 = 0, y1 = 0], [x2 = 0, y2 = 0]]: ScopeEdge, [west, south, east, north]: BBox) {
  const [dx, dy] = [x2 - x1, y2 - y1];
  let [enter, leave] = [0, 1];
  const sides = [
    [-dx, x1 - west],
    [dx, east - x1],
    [-dy, y1 - south],
    [dy, north - y1]
  ] as const;
  for (const [step, room] of sides) {
    if (step === 0) {
      if (room < 0) {
        return null;
      }
      continue;
    }
    const t = room / step;
    if (step < 0) {
      enter = Math.max(enter, t);
    } else {
      leave = Math.min(leave, t);
    }
    if (enter > leave) {
      return null;
    }
  }
  const at = (t: number): LngLat => [x1 + t * dx, y1 + t * dy];
  return [at(enter), at(leave)] as const;
}

const SQUARE_CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1]
] as const;

// 屏幕上最近的区划边：离多远、最近的地方；附近没有边时为 null
interface EdgeClearance {
  readonly distance: number;
  readonly from: ScreenPoint;
}

// 以这一点为中心、边长两倍 BADGE_INSET 的方框四角拾取地面，外包框里的区划边先裁到外包框里（裁掉的部分可能在相机背后，
// MapLibre 投影相机背后的点给的是替代点），再投影到屏幕上量距离。有一角是天空、端点投影不到时算压在边上（距离 0）
function edgeClearance(
  view: Pick<ToolView, 'project' | 'pick'>,
  scope: RegionScope,
  point: ScreenPoint
): EdgeClearance | null {
  const corners = SQUARE_CORNERS.map(([dx, dy]) =>
    groundAt(at => view.pick(at, { ground: true }), { x: point.x + dx * BADGE_INSET, y: point.y + dy * BADGE_INSET })
  );
  if (corners.some(corner => corner === null)) {
    return { distance: 0, from: point };
  }
  const lngs = corners.map(corner => corner?.[0] ?? 0);
  const lats = corners.map(corner => corner?.[1] ?? 0);
  const box: BBox = [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
  let nearest: EdgeClearance | null = null;
  for (const edge of scopeEdgesNear(scope, box)) {
    const clipped = clipEdge(edge, box);
    if (!clipped) {
      continue;
    }
    const [a, b] = [view.project(clipped[0]), view.project(clipped[1])];
    if (!a || !b) {
      return { distance: 0, from: point };
    }
    const from = closestOnSegment(point, a, b);
    const distance = Math.hypot(point.x - from.x, point.y - from.y);
    if (!nearest || distance < nearest.distance) {
      nearest = { distance, from };
    }
  }
  return nearest;
}

// 区划的边在屏幕上离这一点不近于 BADGE_INSET
function clearOfEdges(view: Pick<ToolView, 'project' | 'pick'>, scope: RegionScope, point: ScreenPoint): boolean {
  const clearance = edgeClearance(view, scope, point);
  return clearance === null || clearance.distance >= BADGE_INSET;
}

// 离区划的边太近时最多挪几次：直边一次，角上两次（离开一条，再跳到两条边内移线的交点），再多是几条边挤在一起
const CLEAR_STEPS = 4;

// 挪开后离边的距离：BADGE_INSET 再多半个像素
const CLEAR_DISTANCE = BADGE_INSET + 0.5;

// 一条区划边往区划里内移 CLEAR_DISTANCE 的线（屏幕上）：单位法向从边指向区划里面，线上的点 q 满足 n · q = offset
interface OffsetLine {
  readonly nx: number;
  readonly ny: number;
  readonly offset: number;
}

// 两条内移线的交点；两条边平行（中间是一条缝）时为 null
function crossing(a: OffsetLine, b: OffsetLine): ScreenPoint | null {
  const determinant = a.nx * b.ny - a.ny * b.nx;
  if (Math.abs(determinant) < 1e-6) {
    return null;
  }
  return {
    x: (a.offset * b.ny - a.ny * b.offset) / determinant,
    y: (a.nx * b.offset - a.offset * b.nx) / determinant
  };
}

// 看得见的地面裁到一块地附近；什么都不剩时为 null
function groundNear(ground: Polygon, near: BBox): Polygon | null {
  const { geometry } = bboxClip(ground, near);
  return geometry.type === 'Polygon' && geometry.coordinates.length > 0 ? geometry : null;
}

/**
 * 这一刻的画面：投影在内缩 BADGE_INSET 的画布里、在区划里并且离区划的边不近于 BADGE_INSET（徽标不压到区划外的遮罩下面）
 * 的点看得见，按点的对象记下；看得见的范围是内缩框里拾取到的地面（visibleGround，只算一次），裁到给的那块地附近再和区划求交
 * （三维看到地平线时地面能有上百公里宽，整个和区划求交要上百毫秒）；离区划的边太近的点往区划里挪开（clear）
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
  const ground = once(() => {
    if (!fits) {
      return null;
    }
    const inner: ScreenBox = {
      from: { x: BADGE_INSET, y: BADGE_INSET },
      to: { x: width - BADGE_INSET, y: height - BADGE_INSET }
    };
    return visibleGround(inner, at => view.pick(at, { ground: true }));
  });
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
    visibleArea: near => {
      const whole = ground();
      const area = whole && groundNear(whole, near);
      if (!area) {
        return null;
      }
      return scope ? clipToScope(area, scope) : area;
    },
    clear: lngLat => {
      if (scope === null) {
        return lngLat;
      }
      const point = project(lngLat);
      if (point === null) {
        return null;
      }
      // 离开最近的那条边，挪到离它 CLEAR_DISTANCE；刚离开一条又近了另一条（区划的角上，锐角时来回挪收敛得很慢）时，
      // 直接跳到两条边内移线的交点，离两条边都是 CLEAR_DISTANCE。每次挪完都再量一次
      let current = point;
      let left: OffsetLine | null = null;
      for (let step = 0; step <= CLEAR_STEPS; step++) {
        const clearance = edgeClearance(view, scope, current);
        if (clearance === null || clearance.distance >= BADGE_INSET) {
          return step === 0 ? lngLat : groundAt(at => view.pick(at, { ground: true }), current);
        }
        const { distance, from } = clearance;
        if (step === CLEAR_STEPS || distance === 0) {
          return null;
        }
        const [nx, ny] = [(current.x - from.x) / distance, (current.y - from.y) / distance];
        const line: OffsetLine = { nx, ny, offset: nx * from.x + ny * from.y + CLEAR_DISTANCE };
        const away = { x: from.x + nx * CLEAR_DISTANCE, y: from.y + ny * CLEAR_DISTANCE };
        current = (left && crossing(left, line)) ?? away;
        left = line;
      }
      return null;
    }
  };
}

/**
 * 整屏查一次承载层画出的命中图斑，带几何（只查承载层，MapLibre 不解码别的图层的要素）；没有要放徽标的资源时不查，是空的
 */
export function queryHitFeatures(
  view: Pick<ToolView, 'queryRendered'>,
  targets: readonly BadgeTarget[],
  { width, height }: CanvasSize
): readonly RenderedFeature[] {
  if (targets.length === 0) {
    return [];
  }
  return view.queryRendered(
    { from: { x: 0, y: 0 }, to: { x: width, y: height } },
    {
      sources: [...new Set(targets.map(({ sourceId }) => sourceId))],
      layers: targets.flatMap(({ hitLayerIds }) => hitLayerIds),
      withGeometry: true
    }
  );
}

/** 整屏查一次承载层（queryHitFeatures），求出下一轮的锚点；没有要放徽标的资源时不查，是 NO_ANCHORS */
export function renderedBadgeAnchors(
  view: Pick<ToolView, 'queryRendered'>,
  input: RenderedBadgesInput
): BadgeAnchors {
  const { previous, placedIn, targets, size, frame, budget } = input;
  if (targets.length === 0) {
    return NO_ANCHORS;
  }
  const features = queryHitFeatures(view, targets, size);
  return nextBadgeAnchors({ previous, placedIn, targets, features, frame, ...(budget ? { budget } : {}) });
}
