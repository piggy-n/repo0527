import type { LngLat, ScreenBox, ToolView } from '@mx/map-core';
import { screenBoxPolygon } from '@mx/map-tools';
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

/**
 * 这一刻的画面：投影在内缩 BADGE_INSET 的画布里、在区划里的点看得见；看得见的范围是内缩框四角只打地面拾取到的地面，
 * 再和区划求交（只在要用时算，三维有一角是天空时算不出）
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
      const ground = screenBoxPolygon(inner, at => view.pick(at, { ground: true }));
      if (!ground) {
        return undefined;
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
