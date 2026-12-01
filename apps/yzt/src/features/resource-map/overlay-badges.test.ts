// @vitest-environment node
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { Polygon } from 'geojson';
import { describe, expect, it } from 'vitest';
import type { RenderedFeature } from '@mx/map-core';
import type { AnchorFrame } from '@/shared/map/polygon-anchor';
import { required } from '@/shared/testing/required';
import {
  type BadgeAnchors,
  type BadgeTarget,
  nextBadgeAnchors,
  NO_ANCHORS,
  ROUND_BUDGET_MS,
  unionBudget
} from './overlay-badges';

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

// 一块地：从 west 起，经度跨 0.01°（约 466 像素），墨卡托下见方
const plot = (west: number) => rectangle(west, 33.93, west + 0.01, 33.93 + 0.01 * COS);
// 被瓦片边切成的两片：边在 1/4 处，各伸过去 20 像素
function pieces(west: number): [Polygon, Polygon] {
  const edge = west + 0.0025;
  const buffer = 20 * DEGREES_PER_PIXEL;
  return [
    rectangle(west, 33.93, edge + buffer, 33.93 + 0.01 * COS),
    rectangle(edge - buffer, 33.93, west + 0.01, 33.93 + 0.01 * COS)
  ];
}

const guid = (digit: string) => digit.repeat(32);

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

const on = (layerId: string, geometry: Polygon, properties: Record<string, unknown>): RenderedFeature => ({
  sourceId: SOURCE,
  layerId,
  properties,
  geometry
});

// 整个画面都看得见
function frameOf(zoom = ZOOM): AnchorFrame {
  return {
    zoom,
    visible: () => true,
    screenDistance: (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) / COS) / DEGREES_PER_PIXEL,
    visibleArea: () => rectangle(117, 33, 119, 35)
  };
}

const round = (previous: BadgeAnchors, features: readonly RenderedFeature[], targets = [TARGET], frame = frameOf()) =>
  nextBadgeAnchors({ previous, targets, features, frame });

const pointsOf = (anchors: BadgeAnchors, code = TARGET.code) => required(anchors.get(code), '资源的锚点').data.features;

// 点上的 guid
const guidsOf = (anchors: BadgeAnchors) =>
  pointsOf(anchors).map(({ properties }) => (properties ?? {})['guid'] as unknown);

describe('nextBadgeAnchors', () => {
  it('跨瓦片、跨承载层的同一个 guid 合成一个点，放在整块的中间；资源自己的图层、别的数据源不算', () => {
    const [left, right] = pieces(118.3);
    const properties = { guid: guid('a'), status: '空置', name: '甲' };
    const features = [
      on(HIT, left, properties),
      on(HIT, right, properties),
      on(OTHER_HIT, right, properties),
      on(SOURCE, plot(118.32), { guid: guid('b') }),
      { ...on(HIT, plot(118.34), { guid: guid('c') }), sourceId: 'resources-other' }
    ];

    const anchors = round(NO_ANCHORS, features);
    const points = pointsOf(anchors);

    expect(points).toHaveLength(1);
    const [point] = points;
    const [lng = 0, lat = 0] = point?.geometry.coordinates ?? [];
    expect(booleanPointInPolygon([lng, lat], plot(118.3))).toBe(true);
    // 整块的中间，不是大的那一片的中间（差 1/8 边长，约 58 像素）
    expect(Math.abs(lng - 118.305) / DEGREES_PER_PIXEL).toBeLessThan(20);
    // 点上带着图斑的属性
    expect(point?.properties).toStrictEqual(properties);
    expect(anchors.get(TARGET.code)?.anchors.get(guid('a'))?.merged.partial).toBeNull();
  });

  it('没有 guid 的片各算一块；再来一轮、输入相同时返回上一轮本身', () => {
    const [left, right] = pieces(118.3);
    const features = [on(HIT, left, { bsm: '1' }), on(HIT, right, { bsm: '1' })];

    const first = round(NO_ANCHORS, features);
    expect(pointsOf(first)).toHaveLength(2);
    const second = round(first, features);
    expect(second).toBe(first);
  });

  it('点按键排序；只变了一个资源时只换它，别的资源还是原来的对象', () => {
    const other: BadgeTarget = { ...TARGET, code: 'test_other', sourceId: 'resources-test_other', hitLayerIds: ['h'] };
    const otherFeature = { ...on('h', plot(118.4), { guid: guid('9') }), sourceId: 'resources-test_other' };
    const features = [
      on(HIT, plot(118.32), { guid: guid('b') }),
      on(HIT, plot(118.3), { guid: guid('a') }),
      otherFeature
    ];

    const first = round(NO_ANCHORS, features, [TARGET, other]);
    expect(guidsOf(first)).toStrictEqual([guid('a'), guid('b')]);

    const moved = [on(HIT, plot(118.32), { guid: guid('b') }), otherFeature];
    const second = round(first, moved, [TARGET, other]);
    expect(second).not.toBe(first);
    expect(second.get('test_other')).toBe(first.get('test_other'));
    expect(guidsOf(second)).toStrictEqual([guid('b')]);
    // 留下的那块地的点还是原来的对象
    expect(pointsOf(second)[0]).toBe(pointsOf(first)[1]);
  });

  it('低于资源的最小级别时原样保留上一轮；换了键（年份）就作废，不沿用', () => {
    const features = [on(HIT, plot(118.3), { guid: guid('a') })];
    const first = round(NO_ANCHORS, features);
    const minzoomed = { ...TARGET, minzoom: 16 };

    expect(round(first, [], [minzoomed], frameOf(ZOOM))).toBe(first);
    // 到了最小级别，画面里没有就清掉
    expect(round(first, [], [minzoomed], frameOf(16)).size).toBe(0);

    const nextYear = { ...TARGET, key: 'test_parcel_2027/test_parcel' };
    const renewed = round(first, features, [nextYear]);
    expect(renewed.get(TARGET.code)?.key).toBe(nextYear.key);
    expect(pointsOf(renewed)[0]).not.toBe(pointsOf(first)[0]);
    // 低于最小级别时也不沿用别的键
    expect(round(first, [], [{ ...nextYear, minzoom: 16 }]).size).toBe(0);
  });

  it('并集的预算按时间：一轮至少求一次，超出的先取最大的一片、记下留到下一轮，下一轮接着算', () => {
    const [a1, a2] = pieces(118.3);
    const [b1, b2] = pieces(118.32);
    const features = [
      on(HIT, a1, { guid: guid('a') }),
      on(HIT, a2, { guid: guid('a') }),
      on(HIT, b1, { guid: guid('b') }),
      on(HIT, b2, { guid: guid('b') })
    ];
    const partialOf = (anchors: BadgeAnchors) =>
      [...(anchors.get(TARGET.code)?.anchors.values() ?? [])].map(({ merged }) => merged.partial);

    // 每看一次钟过去一整个预算
    const clock = { now: 0 };
    const tick = () => (clock.now += ROUND_BUDGET_MS);
    const budget = unionBudget(ROUND_BUDGET_MS, tick);
    const first = nextBadgeAnchors({ previous: NO_ANCHORS, targets: [TARGET], features, frame: frameOf(), budget });
    expect(partialOf(first)).toStrictEqual([null, 'budget']);
    expect(budget.deferred()).toBe(true);

    const again = unionBudget(ROUND_BUDGET_MS, tick);
    const second = nextBadgeAnchors({ previous: first, targets: [TARGET], features, frame: frameOf(), budget: again });
    expect(partialOf(second)).toStrictEqual([null, null]);
    expect(again.deferred()).toBe(false);
    // 合并了的那一块沿用，不再算
    expect(second.get(TARGET.code)?.anchors.get(guid('a'))).toBe(first.get(TARGET.code)?.anchors.get(guid('a')));
  });

  it('单片的地块不看预算；不限预算时一轮算完', () => {
    const [a1, a2] = pieces(118.3);
    const [b1, b2] = pieces(118.32);
    const features = [
      on(HIT, plot(118.34), { guid: guid('c') }),
      on(HIT, a1, { guid: guid('a') }),
      on(HIT, a2, { guid: guid('a') }),
      on(HIT, b1, { guid: guid('b') }),
      on(HIT, b2, { guid: guid('b') })
    ];
    const clock = { now: 0 };
    const budget = unionBudget(Infinity, () => (clock.now += 1000));
    const anchors = nextBadgeAnchors({ previous: NO_ANCHORS, targets: [TARGET], features, frame: frameOf(), budget });
    expect([...(anchors.get(TARGET.code)?.anchors.values() ?? [])].map(({ merged }) => merged.partial)).toStrictEqual([
      null,
      null,
      null
    ]);
    expect(budget.deferred()).toBe(false);
  });

  it('上一轮在同一个画面里放过、合并结果没变：沿用锚点，不再放置（放不下的也不再求交）；换了画面才重新放', () => {
    const features = [on(HIT, plot(118.3), { guid: guid('a') })];
    const asked = { count: 0 };
    const frame: AnchorFrame = {
      ...frameOf(),
      visible: () => {
        asked.count += 1;
        return false;
      },
      visibleArea: () => {
        asked.count += 1;
        return null;
      }
    };
    const first = nextBadgeAnchors({ previous: NO_ANCHORS, placedIn: null, targets: [TARGET], features, frame });
    const placed = asked.count;
    expect(placed).toBeGreaterThan(0);

    expect(nextBadgeAnchors({ previous: first, placedIn: frame, targets: [TARGET], features, frame })).toBe(first);
    expect(asked.count).toBe(placed);

    nextBadgeAnchors({ previous: first, placedIn: frame, targets: [TARGET], features, frame: { ...frame } });
    expect(asked.count).toBeGreaterThan(placed);
  });

  it('看不见的地块没有点，锚点留着合并结果', () => {
    const features = [on(HIT, plot(118.3), { guid: guid('a') })];
    const hidden: AnchorFrame = { ...frameOf(), visible: () => false, visibleArea: () => null };

    const anchors = round(NO_ANCHORS, features, [TARGET], hidden);
    expect(pointsOf(anchors)).toStrictEqual([]);
    expect(anchors.get(TARGET.code)?.anchors.get(guid('a'))?.merged.pole).not.toBeNull();
  });
});
