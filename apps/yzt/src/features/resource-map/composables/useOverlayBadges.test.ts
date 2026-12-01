import {
  type CameraState,
  type LngLat,
  NO_SOURCE_ACTIVITY,
  type PickResult,
  type RenderedFeature,
  type RenderedQueryOptions,
  type ScreenBox,
  type SourceActivities,
  type ViewKind
} from '@mx/map-core';
import type { MapContext, MapViewport } from '@mx/map-vue';
import type { Polygon } from 'geojson';
import { intersect } from '@turf/intersect';
import { describe, expect, it, vi } from 'vitest';
import { computed, effectScope, nextTick, shallowRef } from 'vue';
import { useMapPrint } from '@/shared/map/print/useMapPrint';
import { required } from '@/shared/testing/required';
import { buildCatalog } from '../catalog';
import { NO_ANCHORS, ROUND_BUDGET_MS } from '../overlay-badges';
import { BADGE_INSET } from '../rendered-badges';
import { EMPTY_RESOURCE_LAYERS, mergeDisplayState, resourceSourceId, withAdded } from '../resource-layers';
import { testOverlaysOf, VACANT } from '../test-overlays';
import { useOverlayBadges } from './useOverlayBadges';

// 求交的次数：看得见的范围和区划、地块和看得见的范围（polygon-anchor、region-scope 都用它）
vi.mock('@turf/intersect', async importOriginal => {
  const actual = await importOriginal<typeof import('@turf/intersect')>();
  return { ...actual, intersect: vi.fn<typeof actual.intersect>(actual.intersect) };
});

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

// 地图上下文：whenSettled、whenComplete 由用例放行；切换二三维像上下文一样先作废绑定在旧租约上的等待，视图入口不变，
// 投影的修订号加 1
function setup({
  hidden: hiddenAtStart = false,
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
  const sourceActivity = shallowRef<SourceActivities>(NO_SOURCE_ACTIVITY);
  const hidden = shallowRef(hiddenAtStart);
  const regionRef = shallowRef(region);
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
    projectionRevision,
    sourceActivity
  };
  const resources = {
    state: shallowRef(STATE),
    configErrors: computed(() => new Map<string, readonly string[]>()),
    hiddenInScene: computed(() => hidden.value)
  };
  const scope = effectScope();
  const badges = required(
    scope.run(() => useOverlayBadges(map, resources, { overlaysOf, onError, scope: () => regionRef.value, now })),
    '徽标的拥有者'
  );
  const switchDimension = (kind: ViewKind) => {
    lease.abort();
    lease = new AbortController();
    dimension.value = kind;
    projectionRevision.value += 1;
  };
  // 承载层的数据源又到了一张瓦片
  const tileArrived = () => {
    const loaded = (sourceActivity.value.get(SOURCE)?.loaded ?? 0) + 1;
    sourceActivity.value = new Map([
      [SOURCE, { requested: loaded, loaded, failed: 0, startedAt: 0, finishedAt: loaded }]
    ]);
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
    resources,
    hidden,
    regionRef,
    tileArrived,
    settle,
    idle,
    scope,
    onError
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

// 推进几轮宏任务：让出主线程的链有几轮走几轮
async function flushTimes(times: number) {
  for (let index = 0; index < times; index++) {
    // oxlint-disable-next-line no-await-in-loop -- 一轮一轮地推进
    await flush();
  }
}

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

// 区划是画面左边一条：地块（118.3～118.305）只有 0.0002° 在区划里，约 3 像素宽，挪开后出了这块地，放不下
const SLIVER = rectangle(LEFT, 33.9, 118.30006, TOP);
// 区划盖住整块地
const COVERING = rectangle(LEFT, 33.9, 118.32, TOP);

// 让出主线程的空隙：只跑微任务，不跑宏任务
const microtasks = async () => {
  for (let index = 0; index < 20; index++) {
    // oxlint-disable-next-line no-await-in-loop -- 一个一个微任务地推进
    await Promise.resolve();
  }
};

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

  it('什么都没变时再稳定（三维里模型加载时每帧一次）：不再查，状态不换对象，refresh 返回 false；变了时返回 true', async () => {
    const { badges, settle, features, queries } = setup();
    await flush();
    await settle();
    const first = badges.state.value;

    await settle();
    await settle();
    expect(queries).toHaveLength(1);
    expect(badges.state.value).toBe(first);
    expect(badges.refresh()).toBe(false);

    features.value = [];
    expect(badges.refresh()).toBe(true);
    expect(badges.state.value.size).toBe(0);
  });

  it('承载层的数据源到了新瓦片、资源的显示状态换了、区划换了：再稳定时重新查', async () => {
    const { settle, queries, tileArrived, resources, regionRef } = setup();
    await flush();
    await settle();
    expect(queries).toHaveLength(1);

    tileArrived();
    await settle();
    expect(queries).toHaveLength(2);

    resources.state.value = { ...resources.state.value };
    await settle();
    expect(queries).toHaveLength(3);

    regionRef.value = COVERING;
    await settle();
    expect(queries).toHaveLength(4);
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
    const { badges, features, map, viewport, completions, idle, scope, tileArrived } = setup();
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
    tileArrived();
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

  it('没有目标了：状态清空，画面上还是之前的徽标，refresh 返回 true', async () => {
    const { badges, settle, hidden } = setup();
    await flush();
    await settle();
    // 稳定时画出来的是开始等之前的状态（还没有徽标）；徽标的提交要等下一次稳定才算画出来
    await settle();
    expect(pointsOf(badges)).toHaveLength(1);
    expect(badges.refresh()).toBe(false);

    hidden.value = true;
    expect(badges.refresh()).toBe(true);
    expect(badges.state.value.size).toBe(0);
  });

  it('放好的锚点在同一个画面里沿用：瓦片到了重新查，合并结果没变的地块不再放置，放不下的也不再求交；区划换了才重新放', async () => {
    const { badges, settle, tileArrived, regionRef } = setup({ region: SLIVER });
    await flush();
    await settle();
    expect(badges.state.value.get(CODE)?.anchors.get(guid('a'))?.at).toBeNull();
    const counted = vi.mocked(intersect);
    const placed = counted.mock.calls.length;
    expect(placed).toBeGreaterThan(0);

    tileArrived();
    await settle();
    expect(counted.mock.calls.length).toBe(placed);

    regionRef.value = COVERING;
    await settle();
    expect(badges.state.value.get(CODE)?.anchors.get(guid('a'))?.at).not.toBeNull();
  });

  it('一轮求并集超出预算：剩下的先取最大的一片，让出主线程后用同一次查到的要素接着算，不等下一次稳定', async () => {
    // 每看一次钟过去一整个预算：一轮只求一次并集
    const clock = { now: 0 };
    const { badges, settle, features, queries } = setup({ now: () => (clock.now += ROUND_BUDGET_MS) });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();

    await settle();
    await flushTimes(3);
    expect(partialsOf(badges)).toStrictEqual([null, null]);
    expect(queries).toHaveLength(1);
  });

  it('让出主线程的空隙里又稳定了一次（画布缩小，同步发出空闲）：接得住，按新的画面重算', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, queries, projectionRevision } = setup({
      now: () => (clock.now += ROUND_BUDGET_MS)
    });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    // 空隙里画布缩小：投影变了，地图同步空闲一次
    projectionRevision.value += 1;
    features.value = [...features.value, { ...ON_HIT, properties: { guid: guid('c') }, geometry: OTHER_PARCEL }];
    await settle();
    await flushTimes(5);
    expect(queries).toHaveLength(2);
    expect(pointsOf(badges)).toHaveLength(3);
  });

  it('分轮途中又稳定了一次、输入都没变（三维里模型加载时每帧都稳定）：不重查，让还在算的接着算完', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, queries, waits } = setup({ now: () => (clock.now += ROUND_BUDGET_MS) });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    waits.at(-1)?.resolve();
    await microtasks();
    expect(queries).toHaveLength(1);
    await flushTimes(3);
    expect(partialsOf(badges)).toStrictEqual([null, null]);
    expect(queries).toHaveLength(1);
  });

  it('分轮途中相机动了一下又停下：当场按停下时的画面重新查；之后相机再动，不在动着的画面上查', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, viewport, projectionRevision, waits } = setup({
      now: () => (clock.now += ROUND_BUDGET_MS)
    });
    const queried = vi.fn<(revision: number) => void>();
    const query = viewport.queryRendered.bind(viewport);
    vi.spyOn(viewport, 'queryRendered').mockImplementation((area, options) => {
      queried(projectionRevision.value);
      return query(area, options);
    });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    projectionRevision.value += 1;
    waits.at(-1)?.resolve();
    await microtasks();
    expect(queried.mock.calls).toStrictEqual([[0], [1]]);

    projectionRevision.value += 1;
    await flushTimes(5);
    expect(queried.mock.calls).toStrictEqual([[0], [1]]);
  });

  it('分轮途中新的瓦片到了、又稳定了一次：作废的那一次不会接着用旧的要素把新到的地块算掉', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, waits, tileArrived } = setup({ now: () => (clock.now += ROUND_BUDGET_MS) });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    features.value = [...features.value, { ...ON_HIT, properties: { guid: guid('c') }, geometry: OTHER_PARCEL }];
    tileArrived();
    waits.at(-1)?.resolve();
    await flushTimes(5);
    expect(pointsOf(badges)).toHaveLength(3);
  });

  it('分轮开始时承载层的瓦片还在请求，途中又稳定了：读到的瓦片请求还没变也重新查，算上刚到的地块', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, waits, map } = setup({ now: () => (clock.now += ROUND_BUDGET_MS) });
    map.sourceActivity.value = new Map([
      [SOURCE, { requested: 3, loaded: 2, failed: 0, startedAt: 0, finishedAt: null }]
    ]);
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    // 最后一张瓦片画出来的那次稳定：上下文还没更新瓦片请求
    features.value = [...features.value, { ...ON_HIT, properties: { guid: guid('c') }, geometry: OTHER_PARCEL }];
    waits.at(-1)?.resolve();
    await flushTimes(5);
    expect(pointsOf(badges)).toHaveLength(3);
  });

  it('分轮途中显示状态换了（过滤放宽、露出新的地块）又稳定：目标换了，不接着算，当场重新查', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, queries, resources, waits } = setup({
      now: () => (clock.now += ROUND_BUDGET_MS)
    });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    resources.state.value = { ...resources.state.value };
    features.value = [...features.value, { ...ON_HIT, properties: { guid: guid('c') }, geometry: OTHER_PARCEL }];
    waits.at(-1)?.resolve();
    await microtasks();
    expect(queries).toHaveLength(2);
    await flushTimes(5);
    expect(pointsOf(badges)).toHaveLength(3);
  });

  it('分轮途中视图暂停后恢复（同一个视图）又稳定：还在算的已经作废，不当成接着算，重新开始并算完', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, queries, view, viewport, waits } = setup({
      now: () => (clock.now += ROUND_BUDGET_MS)
    });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    // 中间不能有宏任务：旧的那一次醒来就会退出、清掉记录
    view.value = null;
    await nextTick();
    view.value = viewport;
    await nextTick();
    waits.at(-1)?.resolve();
    await microtasks();
    expect(queries).toHaveLength(2);
    await flushTimes(5);
    expect(partialsOf(badges)).toStrictEqual([null, null]);
  });

  it('分轮途中资源的显示状态换了：照样用这次的要素算完（样式没变时不会再稳定）', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, queries, resources } = setup({ now: () => (clock.now += ROUND_BUDGET_MS) });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    resources.state.value = { ...resources.state.value };
    await flushTimes(3);
    expect(partialsOf(badges)).toStrictEqual([null, null]);
    expect(queries).toHaveLength(1);
  });

  it('稳定时承载层的瓦片还在请求（上下文晚一帧才算上刚到的瓦片）：算了也不记成算完，下一次稳定照样查', async () => {
    const { badges, settle, features, queries, map } = setup();
    map.sourceActivity.value = new Map([
      [SOURCE, { requested: 2, loaded: 1, failed: 0, startedAt: 0, finishedAt: null }]
    ]);
    await flush();
    await settle();
    expect(pointsOf(badges)).toHaveLength(1);

    // 最后一张瓦片画出来的那次稳定：上下文还没更新瓦片请求
    features.value = [ON_HIT, { ...ON_HIT, properties: { guid: guid('b') }, geometry: OTHER_PARCEL }];
    await settle();
    expect(queries).toHaveLength(2);
    expect(pointsOf(badges)).toHaveLength(2);

    // 这一轮请求完了：记成算完，再稳定不查
    map.sourceActivity.value = new Map([[SOURCE, { requested: 2, loaded: 2, failed: 0, startedAt: 0, finishedAt: 1 }]]);
    await settle();
    await settle();
    expect(queries).toHaveLength(3);
  });

  it('接着算之前投影变了（相机在动）：停下，等下一次稳定再算', async () => {
    const clock = { now: 0 };
    const { badges, settle, features, queries, projectionRevision } = setup({
      now: () => (clock.now += ROUND_BUDGET_MS)
    });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();
    await settle();
    await microtasks();
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    projectionRevision.value += 1;
    await flushTimes(3);
    expect(queries).toHaveLength(1);
    expect(partialsOf(badges)).toStrictEqual([null, 'budget']);

    await settle();
    await flushTimes(3);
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

  it('算的时候出错：交给 onError，保留上一次的锚点；同样的输入再稳定不重试，输入变了再算', async () => {
    const { badges, settle, viewport, onError, queries, tileArrived } = setup();
    await flush();
    await settle();
    const kept = badges.state.value;
    const broken = vi.spyOn(viewport, 'queryRendered').mockImplementation(() => {
      throw new Error('查询失败');
    });

    tileArrived();
    await settle();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: '查询失败' }));
    expect(badges.state.value).toBe(kept);
    await settle();
    expect(onError).toHaveBeenCalledTimes(1);

    broken.mockRestore();
    tileArrived();
    await settle();
    expect(queries).toHaveLength(2);
    expect(badges.state.value).toBe(kept);
  });

  it('一轮里有地块留到下一轮之后又出错：这次稳定就此结束，不在让出的空隙里一轮一轮重来', async () => {
    const clock = { now: 0 };
    const { settle, features, queries, viewport, onError } = setup({ now: () => (clock.now += ROUND_BUDGET_MS) });
    // b 留到下一轮（取最大的一片），放它的时候投影出错
    vi.spyOn(viewport, 'project').mockImplementation(lngLat => {
      if (lngLat[0] > 118.31) {
        throw new Error('投影失败');
      }
      return project(lngLat);
    });
    features.value = [...split(118.3, 'a'), ...split(118.31, 'b')];
    await flush();

    await settle();
    await flushTimes(10);
    expect(queries).toHaveLength(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe('useOverlayBadges 的区划', () => {
  it('区划的边离锚点不到 BADGE_INSET 时往区划里挪开', async () => {
    // 区划的右边落在地块中间偏左，离地块左边 BADGE_INSET + 4 像素
    const edge = 118.3 + (BADGE_INSET + 4) * DEGREES_PER_PIXEL;
    const { badges, settle } = setup({ region: rectangle(LEFT, 33.9, edge, TOP) });
    await flush();
    await settle();
    const [point] = pointsOf(badges);
    const [lng = 0] = required(point, '徽标').geometry.coordinates;
    expect(lng).toBeGreaterThanOrEqual(118.3);
    expect((edge - lng) / DEGREES_PER_PIXEL).toBeGreaterThanOrEqual(BADGE_INSET);
  });
});
