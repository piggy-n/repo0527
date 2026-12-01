import type {
  CameraState,
  LngLat,
  PickResult,
  RenderedFeature,
  RenderedQueryOptions,
  ScreenBox,
  ViewKind
} from '@mx/map-core';
import type { MapViewport } from '@mx/map-vue';
import type { Polygon } from 'geojson';
import { describe, expect, it, vi } from 'vitest';
import { computed, effectScope, nextTick, shallowRef } from 'vue';
import { required } from '@/shared/testing/required';
import { buildCatalog } from '../catalog';
import { NO_ANCHORS } from '../overlay-badges';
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

// 地图上下文：whenSettled 由用例放行；切换二三维像上下文一样先作废绑定在旧租约上的等待，视图入口不变
function setup({ hidden = false, onError = vi.fn<(error: unknown) => void>() } = {}) {
  const features = { value: [ON_HIT] as readonly RenderedFeature[] };
  const { viewport, queries } = fakeViewport(features);
  const view = shallowRef<MapViewport | null>(viewport);
  const dimension = shallowRef<ViewKind>('2d');
  const camera = shallowRef<CameraState>({ center: [118.3, 33.94], zoom: 15, bearing: 0, pitch: 0 });
  let lease = new AbortController();
  const waits: { readonly resolve: () => void; readonly signal: AbortSignal | undefined }[] = [];
  const whenSettled = (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const fail = () => reject(new DOMException('等待已作废', 'AbortError'));
      signal?.addEventListener('abort', fail);
      lease.signal.addEventListener('abort', fail);
      waits.push({ resolve, signal });
    });
  const map = { view, dimension, whenSettled, useCamera: () => camera };
  const resources = {
    state: shallowRef(STATE),
    configErrors: computed(() => new Map<string, readonly string[]>()),
    hiddenInScene: computed(() => hidden)
  };
  const scope = effectScope();
  const badges = required(
    scope.run(() => useOverlayBadges(map, resources, { overlaysOf, onError })),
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
  return { badges, queries, features, view, viewport, waits, switchDimension, settle, scope, onError };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const pointsOf = (badges: ReturnType<typeof setup>['badges']) => badges.state.value.get(CODE)?.data.features ?? [];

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
