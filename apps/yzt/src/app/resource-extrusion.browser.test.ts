import type { GeoJSONSourceSpecification, LayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import {
  type CameraState,
  type LngLat,
  MapLibreView,
  MapSession,
  type PickOptions,
  type PickResult,
  type RenderedQueryOptions,
  type ScreenBox,
  type ScreenPoint,
  type StyleGroup
} from '@mx/map-core';
import type { Feature, FeatureCollection, Polygon } from 'geojson';
import { Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { extrusionHeight } from '@/features/resource-map/extrusion';
import { drawnTargets, type IdentifyTask, planBox, planIdentify } from '@/features/resource-map/feature-query';
import { paletteColor } from '@/features/resource-map/palette';
import {
  EMPTY_RESOURCE_LAYERS,
  mergeDisplayState,
  type ResourceLayersState,
  resourceSourceId,
  resourcesGroup
} from '@/features/resource-map/resource-layers';
import type { ResourceSymbolOverride } from '@/features/resource-map/resource-symbols';
import { selectionGroup } from '@/features/resource-map/selection-style';
import { EXTRUDED_CODE, EXTRUDED_COLORS, EXTRUDED_STYLE } from '@/features/resource-map/test-extrusion';
import type { RegionScope } from '@/shared/map/region/region-scope';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';

// 三维里拉伸的面画在真实 MapLibre 上（SwiftShader）：用推导出的分组，数据换成内联 GeoJSON。放在 app 里：
// 要等渲染完成、查画出的要素、读画面，只有 app 和 MapLibre 适配器能导入 maplibre-gl

// 测试里登记的拉伸：test_extruded（test-extrusion.ts），别的资源照登记表
vi.mock('@/features/resource-map/style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/resource-map/style-registry')>();
  const { testExtrudedStyle } = await import('@/features/resource-map/test-extrusion');
  return { ...actual, resourceStyle: (code: string) => testExtrudedStyle(code) ?? actual.resourceStyle(code) };
});

const WAIT_TIMEOUT = 15_000;
// 平面的面资源（没有登记）：盖在楼上、垫在楼下的用例用
const FLAT_CODE = 'test_flat';
const MAIN = resourceSourceId(EXTRUDED_CODE, 2026);

// 画面中心；米换成经纬度按这个纬度
const CENTER: [number, number] = [120.3, 31.5];
const METERS_PER_LAT = 110_900;
const METERS_PER_LNG = 111_320 * Math.cos((CENTER[1] * Math.PI) / 180);

// 中心往东 east 米、往北 north 米，边长 size 米的正方形
function square(east: number, north: number, size: number): Polygon {
  const [lng, lat] = [CENTER[0] + east / METERS_PER_LNG, CENTER[1] + north / METERS_PER_LAT];
  const [dx, dy] = [size / 2 / METERS_PER_LNG, size / 2 / METERS_PER_LAT];
  return {
    type: 'Polygon',
    coordinates: [
      [
        [lng - dx, lat - dy],
        [lng + dx, lat - dy],
        [lng + dx, lat + dy],
        [lng - dx, lat + dy],
        [lng - dx, lat - dy]
      ]
    ]
  };
}

const lngLatOf = (east: number, north: number): [number, number] => [
  CENTER[0] + east / METERS_PER_LNG,
  CENTER[1] + north / METERS_PER_LAT
];

// 视线上的两栋（相机在南边往北看）：前面的高楼 60 米（甲类）挡住后面的矮楼 6 米（乙类）；
// 东边一栋又大又矮的（8 米、边长 120 米，甲类）：它中心的地面点看上去正是屋顶
// guid 是 32 位十六进制，点选才认
const TALL = { guid: '1'.repeat(32), east: 0, north: -40 };
const SHORT = { guid: '2'.repeat(32), east: 0, north: 20 };
const ROOF = { guid: '3'.repeat(32), east: 200, north: 0 };

const building = (guid: string, geometry: Feature['geometry'], properties: Record<string, unknown>): Feature => ({
  type: 'Feature',
  properties: { guid, ...properties },
  geometry
});

const BUILDINGS: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    building(TALL.guid, square(TALL.east, TALL.north, 30), { kind: 'a', top: 60 }),
    building(SHORT.guid, square(SHORT.east, SHORT.north, 30), { kind: 'b', top: '6' }),
    building(ROOF.guid, square(ROOF.east, ROOF.north, 120), { kind: 'a', top: -9999, levels: 2 })
  ]
};

// 平面资源盖住大矮楼的整块地面
const FLAT: FeatureCollection = {
  type: 'FeatureCollection',
  features: [building('flat', square(ROOF.east, ROOF.north, 160), {})]
};

const DATA: ReadonlyMap<string, FeatureCollection> = new Map([
  [MAIN, BUILDINGS],
  [resourceSourceId(FLAT_CODE, 2026), FLAT]
]);

const CATALOG = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [
      { code: FLAT_CODE, name: '平面', geoType: 'Polygon', yearList: [2026] },
      { code: EXTRUDED_CODE, name: '拉伸', geoType: 'Polygon', yearList: [2026] }
    ]
  }
]);

// 都加入并显示，order 从上到下（默认楼在平面上面）
function stateOf(order: readonly string[] = [EXTRUDED_CODE, FLAT_CODE]): ResourceLayersState {
  const state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);
  const displays = new Map(
    [...state.displays].map(([code, display]) => [code, { ...display, added: true, checked: true }])
  );
  return { ...state, displays, order: [...order] };
}

// 平面资源统一涂成不透明的绿色
const GREEN = '#00FF00';
const FLAT_GREEN: ResourceSymbolOverride = {
  mode: 'uniform',
  uniform: { fillColor: GREEN, outlineColor: GREEN }
};

// GeoJSON 数据源的图层不能有瓦片图层名
const withoutSourceLayers = (layers: readonly LayerSpecification[]) =>
  layers.map(
    layer => Object.fromEntries(Object.entries(layer).filter(([key]) => key !== 'source-layer')) as LayerSpecification
  );

// 推导出的分组，矢量数据源换成内联 GeoJSON，图层去掉瓦片图层名
function groupOf(
  extruded: boolean,
  { state = stateOf(), overrides = {} }: {
    readonly state?: ResourceLayersState;
    readonly overrides?: Readonly<Record<string, ResourceSymbolOverride>>;
  } = {}
): StyleGroup {
  const derived = resourcesGroup({
    state,
    invalid: new Map(),
    tileBase: 'http://localhost/',
    overrideOf: code => overrides[code] ?? (code === FLAT_CODE ? FLAT_GREEN : undefined),
    extruded
  });
  const sources = Object.fromEntries(
    Object.keys(derived.sources).map((id): [string, GeoJSONSourceSpecification] => [
      id,
      { type: 'geojson', data: required(DATA.get(id), `数据源 ${id} 的数据`) }
    ])
  );
  return { ...derived, sources, layers: withoutSourceLayers(derived.layers) };
}

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${WAIT_TIMEOUT} ms 内没有等到${label}`)), WAIT_TIMEOUT);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// 下一次渲染完成；在触发变化之前调用
function nextIdle(map: MapLibreMap, label: string): Promise<void> {
  let settle: (() => void) | undefined;
  const settled = new Promise<void>(resolve => {
    settle = () => resolve();
    map.once('idle', settle);
  });
  return withTimeout(settled, label).finally(() => {
    if (settle) {
      map.off('idle', settle);
    }
  });
}

// 16 级、俯角 60°、朝北，对着画面中心
const TILTED: CameraState = { center: CENTER, zoom: 16, bearing: 0, pitch: 60 };

function setup(group: StyleGroup, camera: CameraState = TILTED) {
  const container = document.body.appendChild(document.createElement('div'));
  container.style.width = '800px';
  container.style.height = '600px';
  const session = new MapSession({ groups: ['resources', 'selection'], camera });
  session.style.setGroup('resources', group);
  // 渲染中途抛出的错误没有经过视图，只能在窗口上收集
  const uncaught: string[] = [];
  const onUncaught = (event: ErrorEvent) => {
    uncaught.push(event.message);
    event.preventDefault();
  };
  window.addEventListener('error', onUncaught);
  const errors: unknown[] = [];
  let created: MapLibreMap | undefined;
  const view = new MapLibreView({
    session,
    container,
    mapOptions: { fadeDuration: 0 },
    createMap: options => (created = new MapLibreMap(options)),
    onError: error => errors.push(error)
  });
  const map = required(created, '地图');
  const loaded = nextIdle(map, '首次渲染完成');
  return {
    session,
    view,
    map,
    errors,
    uncaught,
    loaded,
    [Symbol.dispose]() {
      window.removeEventListener('error', onUncaught);
      view[Symbol.dispose]();
      session[Symbol.dispose]();
      container.remove();
    }
  };
}

type Context = ReturnType<typeof setup>;

// 换一个分组，等画完
async function render(ctx: Context, group: StyleGroup, name: 'resources' | 'selection' = 'resources'): Promise<void> {
  const done = nextIdle(ctx.map, '换分组后渲染完成');
  ctx.session.style.setGroup(name, group);
  await done;
}

// 地面上一点（往东、往北的米数）在画面上的位置（CSS 像素）
function screenOf(map: MapLibreMap, { east, north }: { readonly east: number; readonly north: number }): ScreenPoint {
  const { x, y } = map.project(lngLatOf(east, north));
  return { x, y };
}

// 下一帧这几处（CSS 像素）的 RGB：在 render 事件里读，还没交给页面合成，不需要 preserveDrawingBuffer
function pixelsAt(map: MapLibreMap, points: readonly ScreenPoint[]): Promise<number[][]> {
  const gl = required(map.getCanvas().getContext('webgl2'), '地图的 WebGL2 上下文');
  const read = new Promise<number[][]>(resolve => {
    map.once('render', () => {
      const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
      resolve(
        points.map(({ x, y }) => {
          const pixel = new Uint8Array(4);
          const row = gl.drawingBufferHeight - 1 - Math.floor(y * ratio);
          gl.readPixels(Math.floor(x * ratio), row, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          return [...pixel.subarray(0, 3)];
        })
      );
    });
  });
  map.triggerRepaint();
  return withTimeout(read, '读出像素');
}

// "#RRGGBB" 的三个通道
const channels = (hex: string) => [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16));

// 色相（度）和明度（最大的通道）
function hueAndValue([r = 0, g = 0, b = 0]: readonly number[]): { readonly hue: number; readonly value: number } {
  const value = Math.max(r, g, b);
  const delta = value - Math.min(r, g, b);
  if (delta === 0) {
    return { hue: 0, value };
  }
  const sector = value === r ? (g - b) / delta : value === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { hue: (sector * 60 + 360) % 360, value };
}

/**
 * 读出的颜色和登记的颜色比：拉伸有光照，屋顶比原色亮一些、侧面暗一些，色相不变。给出色相差（度）和明度之比；
 * 颜色预乘了透明度却没去掉时（统一样式的 0.35）明度之比约 0.5
 */
function compare(actual: readonly number[], hex: string): { readonly hue: number; readonly value: number } {
  const [seen, wanted] = [hueAndValue(actual), hueAndValue(channels(hex))];
  const difference = Math.abs(seen.hue - wanted.hue);
  return { hue: Math.min(difference, 360 - difference), value: Number((seen.value / wanted.value).toFixed(2)) };
}

// 屋顶的颜色：色相差不超过 10°，明度是原色的 0.85～1.4 倍
function expectRoof(actual: readonly number[], hex: string): void {
  const { hue, value } = compare(actual, hex);
  expect(hue, `${actual.join(',')} 和 ${hex} 的色相差`).toBeLessThanOrEqual(10);
  expect(value, `${actual.join(',')} 和 ${hex} 的明度之比`).toBeGreaterThanOrEqual(0.85);
  expect(value, `${actual.join(',')} 和 ${hex} 的明度之比`).toBeLessThanOrEqual(1.4);
}

// 点选里拉伸的资源（画在地图上的那一份）
const TARGET = required(drawnTargets(stateOf(), new Map(), EXTRUDED_CODE)[0], '拉伸的资源');

// 只包住矮楼、不包住高楼的区划：往北 0～100 米
const SHORT_ONLY: RegionScope = square(0, 50, 100);

// 点选拉伸的资源，front 时只取最前面一个
const identify = (ctx: Context, point: ScreenPoint, scope: RegionScope | null, front: boolean) =>
  planIdentify([TARGET], point, 16, ctx.view, scope, () => null, () => false, () => false, () => front);

// 渲染要素任务的候选 guid
const guidsOf = (tasks: readonly IdentifyTask[] | null) =>
  (tasks ?? []).flatMap(task => (task.kind === 'rendered' ? task.candidates.map(({ guid }) => guid) : []));

const HIGHLIGHT = '#F5222D';
const BLUE = '#2278BE';
const BLUE_A: ResourceSymbolOverride = { items: { a: { fillColor: BLUE } } };
// 顶盖的楼高同拉伸
const CAP = extrusionHeight(required(EXTRUDED_STYLE.extrusion, '测试登记的拉伸'));

// 选中一栋楼的 selection 分组：完整几何和属性同楼的数据
function selectedGroup(guid: string): StyleGroup {
  const feature = required(
    BUILDINGS.features.find(({ properties }) => properties?.guid === guid),
    `楼 ${guid}`
  );
  return selectionGroup({ feature, point: null, cap: CAP }, false);
}

// 框选几栋楼的 selection 分组：画在资源的数据源上
function batchGroup(guids: readonly string[]): StyleGroup {
  const group = selectionGroup(null, false, {
    sourceId: MAIN,
    sourceLayer: EXTRUDED_CODE,
    minzoom: undefined,
    guids,
    point: null,
    cap: CAP
  });
  return { ...group, layers: withoutSourceLayers(group.layers) };
}

describe('三维里拉伸的面（fill-extrusion）', () => {
  it('同 ID 换成 fill-extrusion：屋顶是这一类的颜色；切回二维变回 fill，画在地面上', async () => {
    using ctx = setup(groupOf(true));
    await ctx.loaded;
    const [roof] = await pixelsAt(ctx.map, [screenOf(ctx.map, ROOF)]);

    expect(ctx.map.getLayer(MAIN)?.type).toBe('fill-extrusion');
    expectRoof(required(roof, '屋顶的像素'), EXTRUDED_COLORS.a);

    await render(ctx, groupOf(false));
    const drawn = ctx.map.queryRenderedFeatures({ layers: [MAIN] }).map(({ properties }) => String(properties.guid));

    expect(ctx.map.getLayer(MAIN)?.type).toBe('fill');
    expect(new Set(drawn)).toStrictEqual(new Set([TALL.guid, SHORT.guid, ROOF.guid]));
    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.uncaught).toStrictEqual([]);
  });

  it('统一样式：屋顶是不透明的主色，不是统一样式默认 0.35 的填充画出的暗色', async () => {
    using ctx = setup(groupOf(true, { overrides: { [EXTRUDED_CODE]: { mode: 'uniform' } } }));
    await ctx.loaded;
    const [roof] = await pixelsAt(ctx.map, [screenOf(ctx.map, ROOF)]);
    const { index } = required(CATALOG.resources.get(EXTRUDED_CODE), '拉伸的资源');

    expectRoof(required(roof, '屋顶的像素'), paletteColor(index));
    expect(ctx.errors).toStrictEqual([]);
  });

  it('前面的高楼挡住后面的矮楼：点在矮楼地面的中心，看到的、查到的第一个都是高楼', async () => {
    using ctx = setup(groupOf(true));
    await ctx.loaded;
    const point = screenOf(ctx.map, SHORT);
    const [pixel] = await pixelsAt(ctx.map, [point]);
    const found = ctx.view.queryRendered(point, { sources: [MAIN] }).map(({ properties }) => String(properties.guid));

    expect(found).toStrictEqual([TALL.guid, SHORT.guid]);
    expect(compare(required(pixel, '矮楼中心的像素'), EXTRUDED_COLORS.a).hue).toBeLessThanOrEqual(15);
    expect(ctx.errors).toStrictEqual([]);
  });

  it('排在楼上面的平面资源整块盖在楼上（拉伸之后的二维图层不做深度测试）；排在下面的被楼挡住', async () => {
    using ctx = setup(groupOf(true, { state: stateOf([FLAT_CODE, EXTRUDED_CODE]) }));
    await ctx.loaded;
    const point = screenOf(ctx.map, ROOF);
    const [above] = await pixelsAt(ctx.map, [point]);

    await render(ctx, groupOf(true));
    const [below] = await pixelsAt(ctx.map, [point]);

    expect(required(above, '平面在上时的像素')).toStrictEqual(channels(GREEN));
    expectRoof(required(below, '平面在下时的像素'), EXTRUDED_COLORS.a);
    expect(ctx.errors).toStrictEqual([]);
  });

  it('点选只取最前面一个：点在矮楼地面的中心，候选只有挡在前面的高楼；不按拉伸取时两栋都在', async () => {
    using ctx = setup(groupOf(true));
    await ctx.loaded;
    const point = screenOf(ctx.map, SHORT);

    expect(guidsOf(identify(ctx, point, null, true))).toStrictEqual([TALL.guid]);
    expect(guidsOf(identify(ctx, point, null, false))).toStrictEqual([TALL.guid, SHORT.guid]);
  });

  it('区划只包住矮楼时：先取最前面的高楼再看区划，高楼在区划外，这一次没有结果，不换成被挡住的矮楼', async () => {
    using ctx = setup(groupOf(true));
    await ctx.loaded;
    const point = screenOf(ctx.map, SHORT);

    expect(identify(ctx, point, SHORT_ONLY, true)).toStrictEqual([]);
    expect(guidsOf(identify(ctx, point, SHORT_ONLY, false))).toStrictEqual([SHORT.guid]);
  });

  it('框选只框住高楼的楼身、不框它的足迹：区划包住所有楼时结果和没有区划时一样，高楼在里面', async () => {
    using ctx = setup(groupOf(true));
    await ctx.loaded;
    // 高楼足迹的上沿（离相机远的一边），框取在它上面 5～50 像素，框的地面不碰足迹
    const { x, y } = screenOf(ctx.map, { east: TALL.east, north: TALL.north + 15 });
    const box = { from: { x: x - 8, y: y - 50 }, to: { x: x + 8, y: y - 5 } };
    const [wall] = await pixelsAt(ctx.map, [{ x, y: y - 27.5 }]);
    const boxed = (scope: RegionScope | null) =>
      (planBox([TARGET], box, 16, ctx.view, scope, () => true) ?? []).flatMap(task =>
        task.kind === 'rendered' ? task.candidates.map(({ guid }) => guid) : []
      );

    expect(compare(required(wall, '框中心的像素'), EXTRUDED_COLORS.a).hue).toBeLessThanOrEqual(10);
    expect(boxed(null)).toContain(TALL.guid);
    expect(boxed(square(0, 0, 2000))).toStrictEqual(boxed(null));
  });

  it('点到模型、楼排在模型下面时查模型脚下：取足迹包含命中点的矮楼，不取去脚下的视线上挡在前面的高楼', async () => {
    using ctx = setup(groupOf(true));
    await ctx.loaded;
    // 矮楼上放着模型，点在模型上：命中点在矮楼中心的正上方，只打地面的拾取照旧打地面
    const hit = lngLatOf(SHORT.east, SHORT.north);
    const view = {
      kind: ctx.view.kind,
      pick: (at: ScreenPoint, options?: PickOptions): PickResult =>
        options?.ground ? ctx.view.pick(at, options) : { kind: 'hit', surface: 'model', lngLat: hit, height: 30 },
      project: (lngLat: LngLat) => ctx.view.project(lngLat),
      queryRendered: (area: ScreenPoint | ScreenBox, options: RenderedQueryOptions) =>
        ctx.view.queryRendered(area, options)
    };
    const point = screenOf(ctx.map, SHORT);
    const footing = ctx.view.queryRendered(point, { sources: [MAIN] }).map(({ properties }) => String(properties.guid));
    const plan = (front: boolean) =>
      planIdentify([TARGET], point, 16, view, null, () => null, () => false, () => false, () => front);

    expect(footing).toStrictEqual([TALL.guid, SHORT.guid]);
    expect(guidsOf(plan(true))).toStrictEqual([SHORT.guid]);
    expect(guidsOf(plan(false))).toStrictEqual([TALL.guid, SHORT.guid]);
  });

  it('选中、框选的楼顶画红色顶盖：屋顶从这一类的颜色变成高亮色；顶盖是 fill-extrusion', async () => {
    // 甲类涂成蓝色，和红色的顶盖分得开
    using ctx = setup(groupOf(true, { overrides: { [EXTRUDED_CODE]: BLUE_A } }));
    await ctx.loaded;
    const point = screenOf(ctx.map, ROOF);
    const [before] = await pixelsAt(ctx.map, [point]);

    await render(ctx, selectedGroup(ROOF.guid), 'selection');
    const [selected] = await pixelsAt(ctx.map, [point]);
    await render(ctx, batchGroup([ROOF.guid, TALL.guid]), 'selection');
    const [batched] = await pixelsAt(ctx.map, [point]);

    expectRoof(required(before, '没选中时屋顶的像素'), BLUE);
    expectRoof(required(selected, '选中时屋顶的像素'), HIGHLIGHT);
    expectRoof(required(batched, '框选时屋顶的像素'), HIGHLIGHT);
    expect(ctx.map.getLayer('selection-batch-cap')?.type).toBe('fill-extrusion');
    expect(ctx.map.getLayer('selection-batch-fill')).toBeUndefined();
    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.uncaught).toStrictEqual([]);
  });

  // MapLibre 6.12 在地球段（12 级以下）查拉伸的渲染要素什么也查不到（实测整个画面都是空的，12.5 级起照常），
  // 这里只断言画得出、查询不报错；点选、框选、打印图例在这一段查不到拉伸的面，记在已知不足
  it('地球投影的过渡段（11.5 级）照样画出屋顶，查询不报错', async () => {
    using ctx = setup(groupOf(true), { center: CENTER, zoom: 11.5, bearing: 0, pitch: 45 });
    await ctx.loaded;
    const projected = nextIdle(ctx.map, '换成地球后渲染完成');
    ctx.map.setProjection({ type: 'globe' });
    await projected;
    const center = screenOf(ctx.map, ROOF);
    const [roof] = await pixelsAt(ctx.map, [center]);
    const query = () =>
      ctx.view.queryRendered(
        { from: { x: center.x - 40, y: center.y - 40 }, to: { x: center.x + 40, y: center.y + 40 } },
        { sources: [MAIN] }
      );

    expect(ctx.map.getProjection()?.type).toBe('globe');
    expect(ctx.map.getLayer(MAIN)?.type).toBe('fill-extrusion');
    expectRoof(required(roof, '屋顶的像素'), EXTRUDED_COLORS.a);
    expect(query).not.toThrow();
    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.uncaught).toStrictEqual([]);
  });
});
