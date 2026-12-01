import type {
  CameraState,
  LngLat,
  PickResult,
  RenderedFeature,
  RenderedQueryOptions,
  ScreenBox,
  ViewKind
} from '@mx/map-core';
import type { MapContext, MapViewport } from '@mx/map-vue';
import type { Polygon } from 'geojson';
import { describe, expect, it, vi } from 'vitest';
import { computed, effectScope, nextTick, shallowRef } from 'vue';
import { useMapPrint } from '@/shared/map/print/useMapPrint';
import { required } from '@/shared/testing/required';
import { buildCatalog } from '../catalog';
import { NO_ANCHORS, ROUND_BUDGET_MS } from '../overlay-badges';
import { EMPTY_RESOURCE_LAYERS, mergeDisplayState, resourceSourceId, withAdded } from '../resource-layers';
import { testOverlaysOf, VACANT } from '../test-overlays';
import { useOverlayBadges } from './useOverlayBadges';

const CODE = 'test_parcel';
const SOURCE = resourceSourceId(CODE);
const HIT = `${SOURCE}-overlay-vacant-hit`;
const overlaysOf = testOverlaysOf({ [CODE]: [VACANT] });

const CATALOG = buildCatalog([
  { code: null, name: '测试', children: [{ code: CODE, name: '地块', geoType: 'Polygon', yearList: [2026] }] }
]);
const STATE = withAdded(mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG), [CODE]);

// 画面：左上角 (118.29, 33.94)，15 级每像素的经度跨度，纬度按 1/cos 放大；画布 1000 × 600
const DEGREES_PER_PIXEL = 360 / (512 * 2 ** 15);
const COS = Math.cos((33.93 * Math.PI) / 180);
const [LEFT, TOP] = [118.29, 33.94];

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

const PARCEL = rectangle(118.3, 33.935, 118.305, 33.935 + 0.005 * COS);
const OTHER_PARCEL = rectangle(118.31, 33.935, 118.315, 33.935 + 0.005 * COS);
const guid = (digit: string) => digit.repeat(32);
const ON_HIT: RenderedFeature = { sourceId: SOURCE, layerId: HIT, properties: { guid: guid('a') }, geometry: PARCEL };

const project = ([lng, lat]: LngLat) => ({
  x: (lng - LEFT) / DEGREES_PER_PIXEL,
  y: (TOP - lat) / COS / DEGREES_PER_PIXEL
});

function fakeViewport(features: { value: readonly RenderedFeature[] }) {
  const queries: [ScreenBox, RenderedQueryOptions][] = [];
  const viewport: MapViewport = {
    kind: '2d',
    pick: ({ x, y }): PickResult => ({
      kind: 'hit',
      surface: 'map',
      lngLat: [LEFT + x * DEGREES_PER_PIXEL, TOP - y * COS * DEGREES_PER_PIXEL]
    }),
    project,
    queryRendered: (area, options) => {
      if (!('from' in area)) {
        throw new Error('只整屏查');
      }
      queries.push([area, options]);
      return features.value;
    },
    eyeHeight: () => null,
    heading: () => null,
    snapshot: () => {
      throw new Error('不截图');
    },
    size: () => ({ width: 1000, height: 600 })
  };
  return { viewport, queries };
}

interface Wait {
  readonly resolve: () => void;
  readonly signal: AbortSignal | undefined;
}

// 地图上下文：whenSettled、whenComplete 由用例放行；切换二三维像上下文一样先作废绑定在旧租约上的等待，视图入口不变
function setup({
  hidden = false,
  onError = vi.fn<(error: unknown) => void>(),
  region = null,
  now = () => 0
}: {
  hidden?: boolean;
  onError?: (error: unknown) => void;
  region?: Polygon | null;
  now?: () => number;
} = {}) {
  const features = { value: [ON_HIT] as readonly RenderedFeature[] };
  const { viewport, queries } = fakeViewport(features);
  const view = shallowRef<MapViewport | null>(viewport);
  const dimension = shallowRef<ViewKind>('2d');
  const camera = shallowRef<CameraState>({ center: [118.3, 33.94], zoom: 15, bearing: 0, pitch: 0 });
  const projectionRevision = shallowRef(0);
  let lease = new AbortController();
  const waits: Wait[] = [];
  const completions: Wait[] = [];
  const waitIn = (list: Wait[]) => (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const fail = () => reject(new DOMException('等待已作废', 'AbortError'));
      signal?.addEventListener('abort', fail);
      lease.signal.addEventListener('abort', fail);
      list.push({ resolve, signal });
    });
  const map = {
    view,
    dimension,
    whenSettled: waitIn(waits),
    whenComplete: waitIn(completions),
    useCamera: () => camera,
    projectionRevision
  };
  const resources = {
    state: shallowRef(STATE),
    configErrors: computed(() => new Map<string, readonly string[]>()),
    hiddenInScene: computed(() => hidden)
  };
  const scope = effectScope();
  const badges = required(
    scope.run(() => useOverlayBadges(map, resources, { overlaysOf, onError, scope: () => region, now })),
    '徽标的拥有者'
  );
  const switchDimension = (kind: ViewKind) => {
    lease.abort();
    lease = new AbortController();
    dimension.value = kind;
  };
  // 放行最近一次等待：画面稳定了一次
  const settle = async () => {
    waits.at(-1)?.resolve();
    await flush();
  };
  // MapLibre 空闲了一次：同一次 idle 里先放行稳定（视图创建时就登记的监听），再放行画面完整（每次调用时才登记）；
  // 已经放行过的再放行一次没有作用
  const idle = async () => {
    for (const { resolve } of [...waits, ...completions]) {
      resolve();
    }
    await flush();
  };
  return {
    badges,
    queries,
    features,
    map,
    view,
    viewport,
    waits,
    completions,
    switchDimension,
    projectionRevision,
    settle,
    idle,
    scope,
    onError
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const pointsOf = (badges: ReturnType<typeof setup>['badges']) => badges.state.value.get(CODE)?.data.features ?? [];

// 各块地合并的情况，按 guid 排
const partialsOf = (badges: ReturnType<typeof setup>['badges']) =>
  [...(badges.state.value.get(CODE)?.anchors ?? [])]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([, { merged }]) => merged.partial);

// 被瓦片边切成两片的一块地：从 west 起，经度跨 0.005°，边在中间，两片各伸过去 20 像素
function split(west: number, digit: string): RenderedFeature[] {
  const [east, north] = [west + 0.005, 33.935 + 0.005 * COS];
  const [edge, buffer] = [west + 0.0025, 20 * DEGREES_PER_PIXEL];
  const properties = { guid: guid(digit) };
  return [
    { sourceId: SOURCE, layerId: HIT, properties, geometry: rectangle(west, 33.935, edge + buffer, north) },
    { sourceId: SOURCE, layerId: HIT, properties, geometry: rectangle(edge - buffer, 33.935, east, north) }
  ];
}

describe('useOverlayBadges', () => {
  it('稳定之前不查；稳定后整屏只查承载层，每块地一个点', async () => {
    const { badges, queries, settle } = setup();
    await flush();
    expect(queries).toStrictEqual([]);
    expect(badges.state.value).toBe(NO_ANCHORS);

    await settle();

    expect(queries).toStrictEqual([
      [{ from: { x: 0, y: 0 }, to: { x: 1000, y: 600 } }, { sources: [SOURCE], layers: [HIT], withGeometry: true }]
    ]);
    expect(pointsOf(badges)).toHaveLength(1);
  });

  it('再稳定一次、结果相同时状态不换对象，refresh 返回 false；变了时返回 true', async () => {
    const { badges, settle, features, queries } = setup();
    await flush();
    await settle();
    const first = badges.state.value;

    await settle();
    expect(queries).toHaveLength(2);
    expect(badges.state.value).toBe(first);
    expect(badges.refresh()).toBe(false);

    features.value = [];
    expect(badges.refresh()).toBe(true);
    expect(badges.state.value.size).toBe(0);
  });

  it('视图暂停（view 为 null）时不查，等待作废；恢复后接着查', async () => {
    const { view, viewport, waits, settle, queries, badges } = setup();
    await flush();
    const [pending] = waits;
    view.value = null;
    await flush();
    expect(pending?.signal?.aborted).toBe(true);
    expect(badges.refresh()).toBe(false);
    expect(queries).toStrictEqual([]);

    view.value = viewport;
    await flush();
    await settle();
    expect(queries).toHaveLength(1);
  });

  it('切换二三维：同一个视图换种类，旧的等待以 AbortError 结束，下一次稳定照样重算', async () => {
    const { switchDimension, settle, queries, waits, onError } = setup();
    await flush();
    await settle();
    expect(queries).toHaveLength(1);

    switchDimension('3d');
    await nextTick();
    await flush();
    await settle();
    expect(queries).toHaveLength(2);
    expect(waits.length).toBeGreaterThanOrEqual(3);
    expect(onError).not.toHaveBeenCalled();
  });

  it('作用域销毁后不再查，等待作废', async () => {
    const { scope, waits, settle, queries } = setup();
    await flush();
    scope.stop();
    expect(waits.at(-1)?.signal?.aborted).toBe(true);
    await settle();
    expect(queries).toStrictEqual([]);
  });

  it('三维里不显示资源图层时没有目标，不查，状态是空的', async () => {
    const { badges, settle, queries } = setup({ hidden: true });
    await flush();
    await settle();
    expect(queries).toStrictEqual([]);
    expect(badges.state.value).toBe(NO_ANCHORS);
  });

  it('和打印一起用：同一次空闲里循环先换了徽标，打印的刷新照样返回 true，等它画出来才截图', async () => {
    const { badges, features, map, viewport, completions, idle, scope } = setup();
    const snapshot = vi.spyOn(viewport, 'snapshot').mockReturnValue({
      image: document.createElement('canvas'),
      width: 1000,
      height: 600
    });
    const print = required(
      scope.run(() =>
        useMapPrint(map as unknown as MapContext, {
          name: '现状底图',
          omitGroups: [],
          legend: () => [],
          beforeCapture: badges.refresh
        })
      ),
      '打印'
    );
    await flush();
    await idle();
    expect(pointsOf(badges)).toHaveLength(1);

    // 平移到新的地块：瓦片到齐的那次空闲里，循环先算出两个点
    const capturing = print.capture(false, new AbortController().signal);
    features.value = [ON_HIT, { ...ON_HIT, properties: { guid: guid('b') }, geometry: OTHER_PARCEL }];
    await idle();
    expect(pointsOf(badges)).toHaveLength(2);
    // 新的点还没提交、画出来：再等一次画面完整
    expect(snapshot).not.toHaveBeenCalled();
    expect(completions).toHaveLength(2);

    await idle();
    expect(await capturing).not.toBeNull();
    expect(snapshot).toHaveBeenCalledTimes(1);
    // 稳定过一次，画面上已经是这些点
    expect(badges.refresh()).toBe(false);
  });

  it('等稳定的时候被 refresh 换过：分不清是不是空闲之后才换的，这次稳定不算画出来，下一次才算', async () => {
    const { badges, features, idle } = setup();
    await flush();
    await idle();
    features.value = [ON_HIT, { ...ON_HIT, properties: { guid: guid('b') }, geometry: OTHER_PARCEL }];
    expect(badges.refresh()).toBe(true);

    await idle();
    expect(badges.refresh()).toBe(true);
    await idle();
    expect(badges.refresh()).toBe(false);
  });

  it('投影、画布尺寸、区划都没变时再稳定：沿用画面和放好的锚点，放不下的地块也不再求交；投影变了才重新放', async () => {
    // 区划是画面左边一条，地块在它右边，放不下
    const region = rectangle(LEFT, 33.9, LEFT + 0.005, TOP);
    const { badges, settle, viewport, projectionRevision } = setup({ region });
    const picks = vi.spyOn(viewport, 'pick');
    await flush();
    await settle();
    expect(badges.state.value.get(CODE)?.anchors.get(guid('a'))?.at).toBeNull();
    const placed = picks.mock.calls.length;
    expect(placed).toBeGreaterThan(0);

    await settle();
    expect(picks.mock.calls.length).toBe(placed);

    projectionRevision.value += 1;
    await settle();
    expect(picks.mock.calls.length).toBeGreaterThan(placed);
  });

  it('一轮求并集超出预算：剩下的先取最大的一片，让出主线程后接着算，不等下一次稳定', async () => {
    // 每看一次钟过去一整个预算：一轮只求一次并集
    const clock = { now: 0 };
    const { badges, settle, features, queries } = setup({ now: () => (clock.now += ROUND_BUDGET_MS) });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();

    await settle();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);
    expect(queries).toHaveLength(1);

    await flush();
    expect(partialsOf(badges)).toStrictEqual([null, null]);
    expect(queries).toHaveLength(2);
    // 算完了，不再接着查
    await flush();
    expect(queries).toHaveLength(2);
  });

  it('接着算之前投影变了（相机在动）：停下，等下一次稳定再算', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, queries, projectionRevision } = setup({
      now: () => (clock.now += ROUND_BUDGET_MS)
    });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    projectionRevision.value += 1;
    await flush();
    expect(queries).toHaveLength(1);

    await settle();
    expect(partialsOf(badges)).toStrictEqual([null, null]);
  });

  it('打印截图前的刷新不限预算，一次算完', async () => {
    const clock = { now: 0 };
    const { badges, features } = setup({ now: () => (clock.now += ROUND_BUDGET_MS) });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();

    expect(badges.refresh()).toBe(true);
    expect(partialsOf(badges)).toStrictEqual([null, null]);
  });

  it('算的时候出错：交给 onError，保留上一次的锚点，下一次稳定照常', async () => {
    const { badges, settle, viewport, onError, queries } = setup();
    await flush();
    await settle();
    const kept = badges.state.value;
    const broken = vi.spyOn(viewport, 'queryRendered').mockImplementation(() => {
      throw new Error('查询失败');
    });

    await settle();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: '查询失败' }));
    expect(badges.state.value).toBe(kept);

    broken.mockRestore();
    await settle();
    expect(queries).toHaveLength(2);
    expect(badges.state.value).toBe(kept);
  });
});
