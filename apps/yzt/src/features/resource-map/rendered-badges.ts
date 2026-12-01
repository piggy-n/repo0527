import type { Polygon } from 'geojson';
import type { LngLat, PickResult, ScreenBox, ScreenPoint, ToolView } from '@mx/map-core';
import type { AnchorFrame } from '@/shared/map/polygon-anchor';
import { clipToScope, type RegionScope, scopeContains } from '@/shared/map/region/region-scope';
import { type BadgeAnchors, type BadgeTarget, nextBadgeAnchors, NO_ANCHORS } from './overlay-badges';
import { BADGE_RADIUS } from './value-overlays';

// 叠加项徽标的整屏查询和这一刻的画面（纯函数）：拥有者 useOverlayBadges 在画面稳定后调用，锚点的推导见 overlay-badges.ts

/** 离画布边这么近（徽标的半径加 1 像素）的点算看不见：徽标会被画布边切掉 */
export const BADGE_INSET = BADGE_RADIUS + 1;

/** 整屏求锚点：上一轮的结果、要放徽标的资源和这一刻的画面 */
export interface RenderedBadgesInput {
  readonly previous: BadgeAnchors;
  readonly targets: readonly BadgeTarget[];
  /** 画布的 CSS 尺寸 */
  readonly size: { readonly width: number; readonly height: number };
  readonly zoom: number;
  /** 区划范围（同 region-clip 的输入）：徽标只放在区划里看得见的部分；没有时为 null */
  readonly scope: RegionScope | null;
  /** 点在不在区划里；不给时直接判断，拥有者按点的对象记下结果 */
  readonly contains?: (scope: RegionScope, lngLat: LngLat) => boolean;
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

/**
 * 这一刻的画面：投影在内缩 BADGE_INSET 的画布里、在区划里的点看得见；看得见的范围是内缩框里拾取到的地面（visibleGround），
 * 再和区划求交，只在要用时算
 */
export function badgeFrame(
  view: Pick<ToolView, 'project' | 'pick'>,
  { size: { width, height }, zoom, scope, contains = scopeContains }: Omit<RenderedBadgesInput, 'previous' | 'targets'>
): AnchorFrame {
  const fits = width > 2 * BADGE_INSET && height > 2 * BADGE_INSET;
  const project = (lngLat: LngLat) => view.project(lngLat);
  return {
    zoom,
    visible: lngLat => {
      const point = fits ? project(lngLat) : null;
      return (
        point !== null &&
        point.x >= BADGE_INSET &&
        point.x <= width - BADGE_INSET &&
        point.y >= BADGE_INSET &&
        point.y <= height - BADGE_INSET &&
        (scope === null || contains(scope, lngLat))
      );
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
  view: Pick<ToolView, 'project' | 'pick' | 'queryRendered'>,
  input: RenderedBadgesInput
): BadgeAnchors {
  const { previous, targets, size } = input;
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
  return nextBadgeAnchors({ previous, targets, features, frame: badgeFrame(view, input) });
}
