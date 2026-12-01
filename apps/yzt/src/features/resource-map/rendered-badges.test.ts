// @vitest-environment node
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { BBox, Polygon } from 'geojson';
import { describe, expect, it } from 'vitest';
import type { LngLat, PickResult, RenderedFeature, RenderedQueryOptions, ScreenBox, ScreenPoint } from '@mx/map-core';
import { required } from '@/shared/testing/required';
import { type BadgeTarget, NO_ANCHORS, unionBudget } from './overlay-badges';
import { BADGE_INSET, badgeFrame, clipEdge, renderedBadgeAnchors } from './rendered-badges';

const ZOOM = 15;
const DEGREES_PER_PIXEL = 360 / (512 * 2 ** ZOOM);
const COS = Math.cos((33.93 * Math.PI) / 180);

function rectangle(west: number, south: number, east: number, north: number): Polygon {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south]
      ]
    ]
  };
}

const SOURCE = 'resources-test_parcel';
const HIT = `${SOURCE}-overlay-vacant-hit`;
const OTHER_HIT = `${SOURCE}-overlay-idle-hit`;

const TARGET: BadgeTarget = {
  code: 'test_parcel',
  sourceId: SOURCE,
  hitLayerIds: [HIT, OTHER_HIT],
  key: 'test_parcel_2026/test_parcel',
  minzoom: undefined
};

// 承载层上的一块地，在画面中间偏左
const PARCEL: RenderedFeature = {
  sourceId: SOURCE,
  layerId: HIT,
  properties: { guid: 'a'.repeat(32) },
  geometry: rectangle(118.3, 33.93, 118.31, 33.93 + 0.01 * COS)
};

// 屏幕上的一点换成经纬度
const at = (x: number, y: number): LngLat => [118.29 + x * DEGREES_PER_PIXEL, 33.94 - y * COS * DEGREES_PER_PIXEL];

// 平面的视图：左上角 (118.29, 33.94)，15 级每像素的经度跨度；horizon 以上拾取不到（三维上方是天空），为 Infinity 时
// 哪里都拾取不到
function flatView(features: readonly RenderedFeature[] = [], horizon = -Infinity) {
  const queries: [ScreenPoint | ScreenBox, RenderedQueryOptions][] = [];
  return {
    queries,
    view: {
      project: ([lng, lat]: LngLat): ScreenPoint => ({
        x: (lng - 118.29) / DEGREES_PER_PIXEL,
        y: (33.94 - lat) / COS / DEGREES_PER_PIXEL
      }),
      pick: ({ x, y }: ScreenPoint): PickResult =>
        y < horizon ? { kind: 'miss' } : { kind: 'hit', surface: 'map', lngLat: at(x, y) },
      queryRendered: (area: ScreenPoint | ScreenBox, options: RenderedQueryOptions) => {
        queries.push([area, options]);
        return features;
      }
    }
  };
}

const SIZE = { width: 1000, height: 600 };

// 盖住整个画面的外包框：看得见的范围不裁
const WHOLE: BBox = [117, 33, 119, 35];

describe('badgeFrame', () => {
  it('离画布边不到 BADGE_INSET 的点看不见；有区划时还要在区划里', () => {
    const { view } = flatView();
    const frame = badgeFrame(view, { size: SIZE, zoom: ZOOM, scope: null });
    expect(frame.visible(at(500, 300))).toBe(true);
    expect(frame.visible(at(BADGE_INSET - 1, 300))).toBe(false);
    expect(frame.visible(at(500, SIZE.height - BADGE_INSET + 1))).toBe(false);

    const scope = rectangle(...at(0, 600), ...at(400, 0));
    const scoped = badgeFrame(view, { size: SIZE, zoom: ZOOM, scope });
    expect(scoped.visible(at(200, 300))).toBe(true);
    expect(scoped.visible(at(600, 300))).toBe(false);
    // 看得见的范围是内缩框和区划的交集
    const area = required(scoped.visibleArea(WHOLE), '看得见的范围');
    expect(booleanPointInPolygon([...at(200, 300)], area)).toBe(true);
    expect(booleanPointInPolygon([...at(600, 300)], area)).toBe(false);
  });

  it('离区划边不到 BADGE_INSET 的点也看不见（徽标会有一部分压在区划外的遮罩下面），斜的边按屏幕上的距离算', () => {
    const { view } = flatView();
    const scoped = badgeFrame(view, { size: SIZE, zoom: ZOOM, scope: rectangle(...at(0, 600), ...at(400, 0)) });
    expect(scoped.visible(at(400 - BADGE_INSET - 1, 300))).toBe(true);
    expect(scoped.visible(at(400 - BADGE_INSET + 2, 300))).toBe(false);

    // 区划是屏幕上 x + y < 600 的三角形，边是 45° 的斜线
    const corners = [at(0, 600), at(0, 0), at(600, 0), at(0, 600)].map(([lng, lat]) => [lng, lat]);
    const triangle: Polygon = { type: 'Polygon', coordinates: [corners] };
    const slanted = badgeFrame(view, { size: SIZE, zoom: ZOOM, scope: triangle });
    // 离斜边 14 / √2 ≈ 9.9 像素
    expect(slanted.visible(at(293, 293))).toBe(true);
    // 离斜边 12 / √2 ≈ 8.5 像素：左右上下各偏 BADGE_INSET 的点都还在区划里
    expect(slanted.visible(at(294, 294))).toBe(false);
  });

  it('画布小于两倍内缩时什么都看不见；下边也拾取不到地面时看得见的范围为空', () => {
    const narrow = { width: 2 * BADGE_INSET, height: 600 };
    const tiny = badgeFrame(flatView().view, { size: narrow, zoom: ZOOM, scope: null });
    expect(tiny.visible(at(BADGE_INSET, 300))).toBe(false);
    expect(tiny.visibleArea(WHOLE)).toBeNull();
    const sky = badgeFrame(flatView([], Infinity).view, { size: SIZE, zoom: ZOOM, scope: null });
    expect(sky.visibleArea(WHOLE)).toBeNull();
  });

  it('看得见的范围只取给的外包框附近（三维看到地平线时地面很大，不整个和区划求交）', () => {
    const frame = badgeFrame(flatView().view, { size: SIZE, zoom: ZOOM, scope: null });
    const [west, north] = at(100, 100);
    const [east, south] = at(200, 200);
    const area = required(frame.visibleArea([west, south, east, north]), '看得见的范围');
    expect(booleanPointInPolygon([...at(150, 150)], area)).toBe(true);
    expect(booleanPointInPolygon([...at(300, 300)], area)).toBe(false);
    // 外包框整个在画面外
    expect(frame.visibleArea([100, 10, 101, 11])).toBeNull();
  });

  it('区划的边伸到相机背后：先裁到这一点附近再投影，按画出来的边量距离', () => {
    // 区划是屏幕上 x < 302.5 的一大块，右边是竖直的长边，南端伸到屏幕 y = 5000；屏幕 y > 3000 的点在相机背后，
    // 投影给的是替代点（MapLibre 6.12 墨卡托的做法），整条边按端点连线量，离 (300, 560) 远得多
    const { view } = flatView();
    const behind: typeof view = {
      ...view,
      project: lngLat => {
        const point = view.project(lngLat);
        return point.y > 3000 ? { x: -468.6, y: 1200 } : point;
      }
    };
    const scope = rectangle(...at(-1000, 5000), ...at(302.5, -1000));
    const frame = badgeFrame(behind, { size: SIZE, zoom: ZOOM, scope });
    expect(frame.visible(at(300, 560))).toBe(false);
    expect(frame.visible(at(290, 560))).toBe(true);
  });

  it('三维上方是天空：看得见的范围从两边往下第一个拾取得到地面的点起，再和区划求交', () => {
    const scope = rectangle(...at(0, 600), ...at(400, 0));
    const frame = badgeFrame(flatView([], 200).view, { size: SIZE, zoom: ZOOM, scope });
    const area = required(frame.visibleArea(WHOLE), '看得见的范围');
    expect(booleanPointInPolygon([...at(200, 300)], area)).toBe(true);
    expect(booleanPointInPolygon([...at(200, 198)], area)).toBe(false);
    expect(booleanPointInPolygon([...at(600, 300)], area)).toBe(false);
  });
});

describe('clipEdge', () => {
  const box: BBox = [0, 0, 10, 10];

  it('穿过矩形的裁到矩形边上，在矩形里的不变', () => {
    expect(clipEdge([[-5, 5], [15, 5]], box)).toStrictEqual([
      [0, 5],
      [10, 5]
    ]);
    expect(clipEdge([[2, 2], [3, 8]], box)).toStrictEqual([
      [2, 2],
      [3, 8]
    ]);
    expect(clipEdge([[5, -10], [5, 20]], box)).toStrictEqual([
      [5, 0],
      [5, 10]
    ]);
  });

  it('不经过矩形的为 null，包括从矩形一角外擦过的', () => {
    expect(clipEdge([[11, 0], [11, 10]], box)).toBeNull();
    expect(clipEdge([[5, 16], [16, 5]], box)).toBeNull();
  });
});

// 第一轮：在这一刻的画面里放
function firstRound(view: ReturnType<typeof flatView>['view'], targets: readonly BadgeTarget[], scope: Polygon | null) {
  const frame = badgeFrame(view, { size: SIZE, zoom: ZOOM, scope });
  // 不限预算：结果不随机器快慢变
  const budget = unionBudget(Infinity);
  return renderedBadgeAnchors(view, { previous: NO_ANCHORS, placedIn: null, targets, size: SIZE, frame, budget });
}

describe('renderedBadgeAnchors', () => {
  it('整屏查一次，只查承载层、数据源去重，带几何；没有目标时不查', () => {
    const { view, queries } = flatView([PARCEL]);
    const twin: BadgeTarget = { ...TARGET, code: 'test_twin', hitLayerIds: ['twin-hit'] };

    const anchors = firstRound(view, [TARGET, twin], null);
    expect(queries).toStrictEqual([
      [
        { from: { x: 0, y: 0 }, to: { x: 1000, y: 600 } },
        { sources: [SOURCE], layers: [HIT, OTHER_HIT, 'twin-hit'], withGeometry: true }
      ]
    ]);
    expect(required(anchors.get(TARGET.code), '资源的锚点').data.features).toHaveLength(1);

    expect(firstRound(view, [], null)).toBe(NO_ANCHORS);
    expect(queries).toHaveLength(1);
  });

  it('三维上方是天空、整块的极点在区划外：放在区划里看得见的那部分，不放回看不见的极点', () => {
    // 区划是画面左边 400 像素，地块横跨 320～520，整块的极点在区划外
    const scope = rectangle(...at(0, 600), ...at(400, 0));
    const straddling: RenderedFeature = { ...PARCEL, geometry: rectangle(...at(320, 450), ...at(520, 250)) };
    const { view } = flatView([straddling], 200);

    const anchors = firstRound(view, [TARGET], scope);
    const [point] = required(anchors.get(TARGET.code), '资源的锚点').data.features;
    const [lng = 0, lat = 0] = required(point, '徽标').geometry.coordinates;
    const { x, y } = view.project([lng, lat]);
    expect(x).toBeLessThan(400);
    expect(x).toBeGreaterThan(320);
    expect(y).toBeGreaterThan(250);
  });

  it('区划里只露出窄窄一条（15 像素宽）：交集的极点离区划边太近，往区划里挪开后放下', () => {
    const scope = rectangle(...at(0, 600), ...at(400, 0));
    const straddling: RenderedFeature = { ...PARCEL, geometry: rectangle(...at(385, 450), ...at(600, 250)) };
    const { view } = flatView([straddling]);

    const anchors = firstRound(view, [TARGET], scope);
    const [point] = required(anchors.get(TARGET.code), '资源的锚点').data.features;
    const [lng = 0, lat = 0] = required(point, '徽标').geometry.coordinates;
    const { x } = view.project([lng, lat]);
    expect(x).toBeGreaterThanOrEqual(385);
    expect(x).toBeLessThanOrEqual(400 - BADGE_INSET);
  });

  it('区划的凸角上露出 15 × 15 像素：两条边都太近，挪开一条再挪另一条，放在离两条边都不近于 BADGE_INSET 的地方', () => {
    // 区划是屏幕上 x ≤ 400、y ≥ 200，地块是 x 385～600、y 50～215
    const scope = rectangle(...at(0, 600), ...at(400, 200));
    const corner: RenderedFeature = { ...PARCEL, geometry: rectangle(...at(385, 215), ...at(600, 50)) };
    const { view } = flatView([corner]);

    const [point] = required(firstRound(view, [TARGET], scope).get(TARGET.code), '资源的锚点').data.features;
    const [lng = 0, lat = 0] = required(point, '徽标').geometry.coordinates;
    const { x, y } = view.project([lng, lat]);
    expect(x).toBeGreaterThanOrEqual(385);
    expect(x).toBeLessThanOrEqual(400 - BADGE_INSET);
    expect(y).toBeGreaterThanOrEqual(200 + BADGE_INSET);
    expect(y).toBeLessThanOrEqual(215);
  });

  it.each([
    [60, 521],
    [45, 530]
  ])('区划的 %i° 锐角卡着地块：跳到两条边内移线的交点，离两条边都不近于 BADGE_INSET', (angle, parcelEast) => {
    // 区划是顶点在屏幕 (500, 300)、向右张开的楔形；地块从 x = 480 到 parcelEast，交集是角尖上的一小块
    const half = ((angle / 2) * Math.PI) / 180;
    const spread = 500 * Math.tan(half);
    const ring = [at(500, 300), at(1000, 300 - spread), at(1000, 300 + spread), at(500, 300)].map(([lng, lat]) => [
      lng,
      lat
    ]);
    const wedge: Polygon = { type: 'Polygon', coordinates: [ring] };
    const parcel: RenderedFeature = { ...PARCEL, geometry: rectangle(...at(480, 350), ...at(parcelEast, 250)) };
    const { view } = flatView([parcel]);

    const [point] = required(firstRound(view, [TARGET], wedge).get(TARGET.code), '资源的锚点').data.features;
    const [lng = 0, lat = 0] = required(point, '徽标').geometry.coordinates;
    const { x, y } = view.project([lng, lat]);
    expect(x).toBeLessThanOrEqual(parcelEast);
    // 离两条边都不近于 BADGE_INSET：在角平分线附近，离顶点至少 BADGE_INSET / sin(半角)
    expect(x - 500).toBeGreaterThanOrEqual(BADGE_INSET / Math.sin(half) - 0.01);
    expect(Math.abs(y - 300)).toBeLessThan(1);
  });

  it('区划里露出的不到徽标半径：挪开后出了这块地，不放', () => {
    const scope = rectangle(...at(0, 600), ...at(400, 0));
    const straddling: RenderedFeature = { ...PARCEL, geometry: rectangle(...at(395, 450), ...at(600, 250)) };
    const { view } = flatView([straddling]);

    expect(firstRound(view, [TARGET], scope).get(TARGET.code)?.data.features).toStrictEqual([]);
  });

  it('三维下边也拾取不到地面、整块的极点在区划外：不放', () => {
    const scope = rectangle(...at(0, 600), ...at(400, 0));
    const straddling: RenderedFeature = { ...PARCEL, geometry: rectangle(...at(320, 450), ...at(520, 250)) };
    const { view } = flatView([straddling], Infinity);

    const anchors = firstRound(view, [TARGET], scope);
    expect(anchors.get(TARGET.code)?.data.features).toStrictEqual([]);
  });
});
