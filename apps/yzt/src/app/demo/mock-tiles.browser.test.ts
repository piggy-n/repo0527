import { type CameraState, MapLibreView, MapSession, type StyleGroup } from '@mx/map-core';
import type { AxiosAdapter } from 'axios';
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson';
import { addProtocol, type MapGeoJSONFeature, Map as MapLibreMap, MercatorCoordinate } from 'maplibre-gl';
import { createPinia, setActivePinia } from 'pinia';
import polylabel from 'polylabel';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchResourceTree } from '@/features/resource-map/api';
import { buildCatalog, type ResourceCatalog } from '@/features/resource-map/catalog';
import { ENTERPRISE_NORMAL } from '@/features/resource-map/class-dictionaries';
import { OTHER_ITEM, type RangeColorRule } from '@/features/resource-map/classification';
import { extrusionHeight } from '@/features/resource-map/extrusion';
import { type FeatureFilter, featurePasses } from '@/features/resource-map/feature-filter';
import { bandKeysOf } from '@/features/resource-map/range-bands';
import {
  EMPTY_RESOURCE_LAYERS,
  isResourceBodyLayer,
  mergeDisplayState,
  type ResourceLayersState,
  resourceSourceId,
  resourcesGroup,
  resourceTileBase
} from '@/features/resource-map/resource-layers';
import type { SymbolOverrideOf } from '@/features/resource-map/resource-symbols';
import { selectionGroup } from '@/features/resource-map/selection-style';
import { resourceStyle, themeStyle } from '@/features/resource-map/style-registry';
import { overlaySuffix } from '@/features/resource-map/value-overlays';
import { appConfig } from '@/shared/config/app-config';
import { configureHttp } from '@/shared/http/configure';
import { backendTransformRequest } from '@/shared/map/backend-request';
import { required } from '@/shared/testing/required';
import type { DemoBuilding } from './building-data';
import { loadDemoBuildings } from './buildings';
import { DEMO_BUILDING_RESOURCE } from './demo-resources';
import type { DemoEnterprise } from './enterprise-data';
import { DEMO_ENTERPRISE_CODE, DEMO_ENTERPRISE_TILESET } from './enterprise-resource';
import { loadDemoEnterprises } from './enterprises';
import { DEMO_HTTP_MOCK, installDemoTiles } from './install';
import { createDemoAdapter } from './mock-backend';

// 演示资源经自定义协议画在真实 MapLibre 上：Mock 往资源树里插入企业点和单体建筑、资源图层的推导、后端瓦片地址的改写、
// 协议在主线程编码、Worker 解码和画出来，照生产的路走一遍；不登录、不请求后端，数据是入库的 enterprises.json、buildings.json。
// 单体建筑按登记的分档上色、三维里拉伸和顶盖，用读出的像素核对

const WAIT_TIMEOUT = 20_000;

type Properties = DemoEnterprise['properties'];

// 真实的资源树换成只有产业点的一棵（不请求后端）
const TREE = {
  code: 200,
  msg: '操作成功',
  data: [
    {
      code: null,
      name: '基础库',
      children: [
        {
          code: null,
          name: '城市细化监测',
          children: [{ code: 'csxhjctb_cyp', name: '产业点', geoType: 'Point', yearList: [2026] }]
        }
      ]
    }
  ]
};

const treeOnly: AxiosAdapter = config =>
  config.url === '/resource-map/base/tree'
    ? Promise.resolve({ data: TREE, status: 200, statusText: 'OK', headers: {}, config })
    : Promise.reject(new Error(`不该请求后端：${config.url ?? ''}`));

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${WAIT_TIMEOUT} ms 内没有等到${label}`)), WAIT_TIMEOUT);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// 这个资源加入地图并显示，过滤照第一次出现时的默认条件（给了 filter 时换成它），其余资源照默认
function resourceShown(catalog: ResourceCatalog, code: string, filter?: FeatureFilter): ResourceLayersState {
  const merged = mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalog);
  const shown = { added: true, checked: true, ...(filter ? { filter } : {}) };
  const displays = new Map(
    [...merged.displays].map(([key, display]) => [
      key,
      key === code ? { ...display, ...shown } : display
    ])
  );
  return { ...merged, displays };
}

const enterpriseShown = (catalog: ResourceCatalog, filter?: FeatureFilter) =>
  resourceShown(catalog, DEMO_ENTERPRISE_CODE, filter);

// 装上 Mock 的接口和瓦片协议，取到插入了企业点的目录
async function demoCatalog(): Promise<ResourceCatalog> {
  setActivePinia(createPinia());
  const adapter = createDemoAdapter({
    enterprises: loadDemoEnterprises,
    buildings: loadDemoBuildings,
    districtCodeAt: () => Promise.reject(new Error('不该判断所在的区县')),
    fallback: treeOnly
  });
  configureHttp({ mock: { adapter, mapUrl: DEMO_HTTP_MOCK.mapUrl } });
  installDemoTiles(addProtocol, true);
  return buildCatalog(await fetchResourceTree());
}

// 这个过滤条件下显示的第一家（满足 extra 的）企业：视图对着它
async function firstShown(state: ResourceLayersState, extra: (properties: Properties) => boolean = () => true) {
  const { filter } = required(state.displays.get(DEMO_ENTERPRISE_CODE), '企业点的显示状态');
  return required(
    (await loadDemoEnterprises()).find(
      ({ properties }) => featurePasses(DEMO_ENTERPRISE_CODE, filter, properties) && extra(properties)
    ),
    '过滤后显示的企业'
  );
}

// 画出来的企业点：主图层的、某个图层的
function drawnOn(map: MapLibreMap, layer?: string): MapGeoJSONFeature[] {
  return map
    .queryRenderedFeatures(layer === undefined ? undefined : { layers: [layer] })
    .filter(
      feature =>
        feature.sourceLayer === DEMO_ENTERPRISE_TILESET &&
        (layer !== undefined || isResourceBodyLayer(DEMO_ENTERPRISE_CODE, feature.layer.id))
    );
}

const guidsOf = (features: readonly MapGeoJSONFeature[]) =>
  [...new Set(features.map(({ properties }) => String(properties.guid)))].toSorted();

// 点离画面边 20 像素以上：靠边的点和它右上角的小标可能一个在画面里、一个在外面
function inner(map: MapLibreMap, features: readonly MapGeoJSONFeature[]): MapGeoJSONFeature[] {
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  return features.filter(({ geometry }) => {
    if (geometry.type !== 'Point') {
      return false;
    }
    const [lng = 0, lat = 0] = geometry.coordinates;
    const { x, y } = map.project([lng, lat]);
    return x >= 20 && x <= width - 20 && y >= 20 && y <= height - 20;
  });
}

// extruded 时资源按三维推导（登记了拉伸的面换成 fill-extrusion）
function setup(
  state: ResourceLayersState,
  camera: CameraState,
  { overrideOf, extruded = false }: { readonly overrideOf?: SymbolOverrideOf; readonly extruded?: boolean } = {}
) {
  const resources = resourcesGroup({
    state,
    invalid: new Map(),
    tileBase: resourceTileBase(appConfig.apiBaseUrl, window.location.origin),
    overrideOf,
    extruded
  });
  const container = document.body.appendChild(document.createElement('div'));
  container.style.width = '800px';
  container.style.height = '600px';
  const session = new MapSession({ groups: ['resources', 'selection'], camera });
  session.style.setGroups({ resources });
  const requested: string[] = [];
  const errors: unknown[] = [];
  let created: MapLibreMap | undefined;
  const view = new MapLibreView({
    session,
    container,
    mapOptions: {
      fadeDuration: 0,
      transformRequest: url => {
        const request = backendTransformRequest(url);
        requested.push(request.url);
        return request;
      }
    },
    createMap: options => (created = new MapLibreMap(options)),
    onError: error => errors.push(error)
  });
  if (!created) {
    throw new Error('地图没有创建');
  }
  return {
    session,
    map: created,
    requested,
    errors,
    [Symbol.dispose]() {
      view[Symbol.dispose]();
      session[Symbol.dispose]();
      container.remove();
    }
  };
}

// 渲染完成、这个资源（默认企业点）的瓦片都到了；在创建地图之后马上登记
function rendered(map: MapLibreMap, code = DEMO_ENTERPRISE_CODE): Promise<void> {
  const sourceId = resourceSourceId(code);
  let check: (() => void) | undefined;
  const loaded = new Promise<void>(resolve => {
    check = () => {
      if (map.isSourceLoaded(sourceId)) {
        resolve();
      }
    };
    map.on('idle', check);
  });
  return withTimeout(loaded, `${code} 画完`).finally(() => {
    if (check) {
      map.off('idle', check);
    }
  });
}

afterEach(() => {
  configureHttp({});
});

describe('演示的企业点瓦片（yzt-demo 协议）', () => {
  it('画出企业点：资源树里有企业点，瓦片地址改成协议、不请求后端，画出来的要素带着企业的属性', async () => {
    const catalog = await demoCatalog();
    const state = enterpriseShown(catalog);
    // 视图对着默认过滤下显示的第一家企业，13 级：重新生成数据后，第一家可能是异常或登记状态为空、被藏掉的
    const first = await firstShown(state);
    using page = setup(state, { center: [...first.lngLat], zoom: 13, bearing: 0, pitch: 0 });

    await rendered(page.map);
    const features = page.map
      .queryRenderedFeatures()
      .filter(feature => feature.sourceLayer === DEMO_ENTERPRISE_TILESET);
    const backendRequests = performance
      .getEntriesByType('resource')
      .map(entry => entry.name)
      .filter(name => name.includes(`${appConfig.apiBaseUrl}/`));

    const enterprise = catalog.resources.get(DEMO_ENTERPRISE_CODE);
    const drawn = features.find(feature => feature.properties.guid === first.guid);

    expect([enterprise?.name, enterprise?.geometry, enterprise?.years]).toStrictEqual(['企业点', 'circle', [2026]]);
    expect(page.errors).toStrictEqual([]);
    expect(page.requested.some(url => url.startsWith(`yzt-demo://tiles/${DEMO_ENTERPRISE_TILESET}/13/`))).toBe(true);
    expect(page.requested.filter(url => url.includes(`${appConfig.apiBaseUrl}/`))).toStrictEqual([]);
    expect(backendRequests).toStrictEqual([]);
    expect(features.length).toBeGreaterThan(5);
    // 瓦片里的属性和数据里的一样（MapLibre 给的属性对象原型不同，只比内容）
    expect(drawn?.properties).toEqual(first.properties);
  });

  it('优质企业的小标画在协议瓦片上：小标图层查到的正是画出来的、有标签的企业，都是正常经营', async () => {
    const state = enterpriseShown(await demoCatalog());
    const first = await firstShown(state, ({ yzqybq }) => yzqybq !== undefined);
    using page = setup(state, { center: [...first.lngLat], zoom: 13, bearing: 0, pitch: 0 });

    await rendered(page.map);
    const badges = drawnOn(page.map, `${resourceSourceId(DEMO_ENTERPRISE_CODE)}-${overlaySuffix('quality', 'badge')}`);
    const tagged = drawnOn(page.map).filter(({ properties }) => properties.yzqybq !== undefined);

    expect(page.errors).toStrictEqual([]);
    expect(guidsOf(badges)).toContain(first.guid);
    expect(badges.filter(({ properties }) => properties.djzt !== ENTERPRISE_NORMAL)).toStrictEqual([]);
    expect(guidsOf(inner(page.map, tagged))).toContain(first.guid);
    expect(guidsOf(inner(page.map, badges))).toStrictEqual(guidsOf(inner(page.map, tagged)));
  });

  it('参保人数按档过滤：只勾"10～49 人"时画出来的企业人数都在 [10, 50)', async () => {
    const state = enterpriseShown(await demoCatalog(), { djzt: [ENTERPRISE_NORMAL], cbrs_num: ['10-50'] });
    const first = await firstShown(state);
    using page = setup(state, { center: [...first.lngLat], zoom: 13, bearing: 0, pitch: 0 });

    await rendered(page.map);
    const drawn = drawnOn(page.map);
    const outside = drawn.filter(({ properties }) => {
      const count = Number(properties.cbrs_num);
      return !(count >= 10 && count < 50);
    });

    expect(page.errors).toStrictEqual([]);
    expect(guidsOf(drawn)).toContain(first.guid);
    expect(outside.map(({ properties }) => String(properties.cbrs_num))).toStrictEqual([]);
  });
});

// 单体建筑的视角：对着这栋 11 层、35 米的楼 16 级，四档层数、四档高度都有楼在画面里（重新生成数据后要重挑）
const BUILDING_VIEW_GUID = '16a91147c7e447f6bb035f585fe85a8e';

// 楼的各环（几个面时取第一个面），每个点换成 toPoint 给的坐标
function ringsOf<T>(geometry: Polygon | MultiPolygon, toPoint: (position: Position) => T): T[][] {
  const rings = geometry.type === 'Polygon' ? geometry.coordinates : (geometry.coordinates[0] ?? []);
  return rings.map(ring => ring.map(toPoint));
}

const lngLatOf = ([lng = 0, lat = 0]: Position): [number, number] => [lng, lat];

// 对着视角那栋楼的不可达极点，16 级、朝北
async function buildingCamera(pitch: number): Promise<CameraState> {
  const { buildings } = await loadDemoBuildings();
  const center = required(buildings.find(({ guid }) => guid === BUILDING_VIEW_GUID), '视角对着的楼');
  const [lng = 0, lat = 0] = polylabel(ringsOf(center.geometry, lngLatOf), 1e-6);
  return { center: [lng, lat], zoom: 16, bearing: 0, pitch };
}

// 单体建筑换到这个专题（undefined 是基本专题地上层数）
function themed(theme: string | undefined): SymbolOverrideOf {
  return target => (target === DEMO_BUILDING_RESOURCE.code && theme !== undefined ? { theme } : undefined);
}

// 整个画布的像素（设备像素，从下往上），在下一次 render 事件里读
function framePixels(map: MapLibreMap): Promise<{ pixels: Uint8Array; width: number; height: number }> {
  const gl = map.getCanvas().getContext('webgl2');
  if (!gl) {
    throw new Error('地图没有 WebGL2 上下文');
  }
  const read = new Promise<{ pixels: Uint8Array; width: number; height: number }>(resolve => {
    map.once('render', () => {
      const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      resolve({ pixels, width, height });
    });
  });
  map.triggerRepaint();
  return withTimeout(read, '读出像素');
}

type Frame = Awaited<ReturnType<typeof framePixels>>;

// 画面上一点（CSS 像素）的 RGB
function pixelAt(map: MapLibreMap, { pixels, width, height }: Frame, x: number, y: number): number[] {
  const ratio = width / map.getCanvas().clientWidth;
  const offset = ((height - 1 - Math.floor(y * ratio)) * width + Math.floor(x * ratio)) * 4;
  return [...pixels.subarray(offset, offset + 3)];
}

// "#RRGGBB" 的三个通道
const channels = (hex: string) => [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16));

// 有一个通道差得比 tolerance 多
const differs = (actual: readonly number[], expected: readonly number[], tolerance: number) =>
  actual.some((channel, index) => Math.abs(channel - (expected[index] ?? 0)) > tolerance);

// 极点离楼的边至少这么多 CSS 像素才看：边上有抗锯齿和描边
const MIN_INNER = 4;

// 单体建筑一个专题（undefined 是地上层数）的分档规则
function rangeRuleOf(theme: string | undefined): RangeColorRule {
  const rule = required(themeStyle(resourceStyle(DEMO_BUILDING_RESOURCE.code), theme), '专题').color;
  if (rule?.kind !== 'ranges') {
    throw new Error('单体建筑不是按数值分档配色');
  }
  return rule;
}

// 楼按数值该落的档：数字、不小于 0 时取最后一个下限不大于它的档，否则是"没有值"
function bandOf(rule: RangeColorRule, properties: DemoBuilding['properties']): { key: string; color: string } {
  const value = properties[rule.property];
  const bands = bandKeysOf(rule.bands);
  const band = typeof value === 'number' && value >= 0 ? bands.findLast(({ min }) => value >= min) : undefined;
  return band ?? { key: OTHER_ITEM, color: rule.fallback };
}

// 出现过的档，按规则的先后（最后是"没有值"）
function bandsSeen(rule: RangeColorRule, keys: Iterable<string>): string[] {
  const seen = new Set(keys);
  return [...bandKeysOf(rule.bands).map(({ key }) => key), OTHER_ITEM].filter(key => seen.has(key));
}

/**
 * 单体建筑加入地图、按专题（undefined 是地上层数）画出来以后，画面里内部够宽的每栋楼在不可达极点处的像素：
 * 和它按数值该落的那一档的颜色差得多的列进 wrong，看过几栋（checked）、落在哪几档（bands）
 */
async function bandColors(theme: string | undefined) {
  const { code } = DEMO_BUILDING_RESOURCE;
  const rule = rangeRuleOf(theme);
  const { buildings } = await loadDemoBuildings();
  const state = resourceShown(await demoCatalog(), code);
  using page = setup(state, await buildingCamera(0), { overrideOf: themed(theme) });

  await rendered(page.map, code);
  const frame = await framePixels(page.map);
  const { clientWidth, clientHeight } = page.map.getCanvas();
  const wrong: string[] = [];
  const seen: string[] = [];
  for (const { guid, geometry, properties } of buildings) {
    const rings = ringsOf(geometry, (position): [number, number] => {
      const point = page.map.project(lngLatOf(position));
      return [point.x, point.y];
    });
    const pole = polylabel(rings, 0.5);
    const [x = 0, y = 0] = pole;
    const inside = x >= MIN_INNER && y >= MIN_INNER && x <= clientWidth - MIN_INNER && y <= clientHeight - MIN_INNER;
    if (!inside || pole.distance < MIN_INNER) {
      continue;
    }
    const band = bandOf(rule, properties);
    const [actual, expected] = [pixelAt(page.map, frame, x, y), channels(band.color)];
    seen.push(band.key);
    if (differs(actual, expected, 2)) {
      wrong.push(`${guid} ${String(properties[rule.property])}：${actual.join(',')}，应为 ${expected.join(',')}`);
    }
  }
  return { errors: page.errors, wrong, checked: seen.length, bands: bandsSeen(rule, seen) };
}

// 三维的俯角
const PITCH = 60;
// 顶盖的厚度（米）和颜色，同 selection-style.ts
const CAP_THICKNESS = 1.5;
const HIGHLIGHT = '#F5222D';

// 列优先的 4 × 4 矩阵乘四维向量
function transformed(matrix: ArrayLike<number>, vector: readonly number[]): number[] {
  return [0, 1, 2, 3].map(row =>
    vector.reduce((sum, value, column) => sum + (matrix[column * 4 + row] ?? 0) * value, 0)
  );
}

/**
 * 地面上一点抬高 meters 米在画面上的位置（CSS 像素），在相机后面时 null。map.project 只投到地面，
 * 这里照它的算法（墨卡托、没有地形）把高度一起乘进 MapLibre 的投影矩阵
 */
function screenAt(map: MapLibreMap, position: Position, meters: number): [number, number] | null {
  // oxlint-disable-next-line no-underscore-dangle -- MapLibre 6.12 只在 _camera 上提供相机的变换（同 maplibre-view.ts）
  const { worldSize, modelViewProjectionMatrix, clipSpaceToPixelsMatrix } = map._camera.transform;
  const { x, y } = MercatorCoordinate.fromLngLat(lngLatOf(position));
  const clip = transformed(modelViewProjectionMatrix, [x * worldSize, y * worldSize, meters, 1]);
  const [screenX = 0, screenY = 0, , w = 0] = transformed(clipSpaceToPixelsMatrix, clip);
  return w > 0 ? [screenX / w, screenY / w] : null;
}

// 上面的投影和 map.project 在地面上差几像素：MapLibre 改了投影的算法时这里先查出来
function groundDrift(map: MapLibreMap, position: Position): number {
  const [x, y] = required(screenAt(map, position, 0), '地面点的位置');
  const projected = map.project(lngLatOf(position));
  return Math.hypot(x - projected.x, y - projected.y);
}

/**
 * 朝上的面（屋顶、顶盖）画出的颜色：MapLibre 拉伸默认的光（强度 0.5，从头顶偏 30°），同 fill_extrusion.vertex.glsl，
 * 颜色加 0.03 的环境光、乘按亮度调过的方向光
 */
function roofColor(hex: string): number[] {
  const color = channels(hex).map(channel => channel / 255);
  const [r = 0, g = 0, b = 0] = color;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const facing = Math.min(1.15 * Math.cos(Math.PI / 6), 1);
  const directional = 0.5 * (1 - facing) + Math.max(1.5 - luminance, 1) * facing;
  return color.map(channel => Math.round(Math.min((channel + 0.03) * directional, 1) * 255));
}

// 画面上看得见的屋顶：不可达极点的位置（CSS 像素），离屋顶的边几像素
interface Roof {
  readonly building: DemoBuilding;
  readonly x: number;
  readonly y: number;
  readonly inner: number;
}

// 极点和它周围 2 像素的八个点（CSS 像素的偏移）：前面那栋楼的边离极点不到一个像素时，极点查到的是它，读出的像素却是前面那栋
const AROUND_POLE: readonly (readonly [number, number])[] = [
  [0, 0],
  [2, 0],
  [-2, 0],
  [0, 2],
  [0, -2],
  [1.5, 1.5],
  [1.5, -1.5],
  [-1.5, 1.5],
  [-1.5, -1.5]
];

/**
 * 三维里看得见屋顶的楼：按楼的高度（再加 lift 米，顶盖用）把屋顶投到画面上，不可达极点在画面里、离屋顶的边够远，
 * 而且极点和它周围查到的第一栋都是它（没被前面的楼挡住）；先后同 buildings
 */
function visibleRoofs(map: MapLibreMap, buildings: readonly DemoBuilding[], lift = 0): Roof[] {
  const { clientWidth, clientHeight } = map.getCanvas();
  const layer = resourceSourceId(DEMO_BUILDING_RESOURCE.code);
  return buildings.flatMap(building => {
    const top = Number(building.properties.height) + lift;
    const rings: [number, number][][] = [];
    for (const ring of ringsOf(building.geometry, position => screenAt(map, position, top))) {
      if (!ring.every(point => point !== null)) {
        return [];
      }
      rings.push(ring);
    }
    const onScreen = rings[0]?.some(([px, py]) => px >= 0 && py >= 0 && px <= clientWidth && py <= clientHeight);
    if (!onScreen) {
      return [];
    }
    const pole = polylabel(rings, 0.5);
    const [x = 0, y = 0] = pole;
    const inside = x >= MIN_INNER && y >= MIN_INNER && x <= clientWidth - MIN_INNER && y <= clientHeight - MIN_INNER;
    if (!inside || pole.distance < MIN_INNER) {
      return [];
    }
    const visible = AROUND_POLE.every(([dx, dy]) => {
      const [first] = map.queryRenderedFeatures([x + dx, y + dy], { layers: [layer] });
      return first?.properties.guid === building.guid;
    });
    return visible ? [{ building, x, y, inner: pole.distance }] : [];
  });
}

// 屋顶处读出的颜色和 colorOf 给的颜色朝上一面的光照差得多（某个通道差 3 以上）的，列成"guid：读出的，应为"
function wrongRoofs(
  map: MapLibreMap,
  frame: Frame,
  roofs: readonly Roof[],
  colorOf: (building: DemoBuilding) => string
): string[] {
  return roofs.flatMap(({ building, x, y }) => {
    const [actual, expected] = [pixelAt(map, frame, x, y), roofColor(colorOf(building))];
    return differs(actual, expected, 3) ? [`${building.guid}：${actual.join(',')}，应为 ${expected.join(',')}`] : [];
  });
}

/**
 * 单体建筑在三维里按专题（undefined 是地上层数）拉伸，对着视角那栋楼俯角 60° 画出来以后：主图层的类型（layer），
 * 看得见的屋顶（checked 栋）读出的颜色和它那一档的颜色朝上一面的光照差得多的列进 wrong，落在哪几档（bands）；
 * 算屋顶位置的投影和 map.project 在地面上差几像素（drift）
 */
async function extrudedRoofs(theme: string | undefined) {
  const { code } = DEMO_BUILDING_RESOURCE;
  const rule = rangeRuleOf(theme);
  const { buildings } = await loadDemoBuildings();
  const state = resourceShown(await demoCatalog(), code);
  const camera = await buildingCamera(PITCH);
  using page = setup(state, camera, { overrideOf: themed(theme), extruded: true });

  await rendered(page.map, code);
  const frame = await framePixels(page.map);
  const roofs = visibleRoofs(page.map, buildings);
  return {
    errors: page.errors,
    layer: page.map.getLayer(resourceSourceId(code))?.type,
    drift: groundDrift(page.map, [...camera.center]),
    wrong: wrongRoofs(page.map, frame, roofs, ({ properties }) => bandOf(rule, properties).color),
    checked: roofs.length,
    bands: bandsSeen(rule, roofs.map(({ building }) => bandOf(rule, building.properties).key))
  };
}

// 换掉 selection 分组，等画完
async function select(page: ReturnType<typeof setup>, group: StyleGroup): Promise<void> {
  const done = rendered(page.map, DEMO_BUILDING_RESOURCE.code);
  page.session.style.setGroup('selection', group);
  await done;
}

const featureOf = ({ geometry, properties }: DemoBuilding): Feature => ({
  type: 'Feature',
  geometry,
  properties: { ...properties }
});

describe('演示的单体建筑瓦片（yzt-demo 协议）', () => {
  it('画出单体建筑：资源树里有它，瓦片地址改成协议、不请求后端，画出来的是面、带着楼的属性', async () => {
    const { code, tileset } = DEMO_BUILDING_RESOURCE;
    const catalog = await demoCatalog();
    const state = resourceShown(catalog, code);
    // 视图对着第一栋楼的外环第一个点，15 级
    const [first] = (await loadDemoBuildings()).buildings;
    const target = required(first, '第一栋楼');
    const { geometry } = target;
    const ring = geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates[0]?.[0];
    const [lng = 0, lat = 0] = required(ring?.[0], '第一栋楼的第一个点');
    using page = setup(state, { center: [lng, lat], zoom: 15, bearing: 0, pitch: 0 });

    await rendered(page.map, code);
    const features = page.map.queryRenderedFeatures().filter(feature => feature.sourceLayer === tileset);
    const drawn = features.find(feature => feature.properties.guid === target.guid);
    const building = catalog.resources.get(code);

    expect([building?.name, building?.geometry, building?.years]).toStrictEqual(['单体建筑', 'fill', [2026]]);
    expect(page.errors).toStrictEqual([]);
    expect(page.requested.some(url => url.startsWith(`yzt-demo://tiles/${tileset}/15/`))).toBe(true);
    expect(page.requested.filter(url => url.includes(`${appConfig.apiBaseUrl}/`))).toStrictEqual([]);
    expect(features.every(feature => feature.geometry.type === 'Polygon')).toBe(true);
    expect(features.length).toBeGreaterThan(5);
    expect(drawn?.properties).toEqual(target.properties);
  });

  it('二维按地上层数分档上色：画面里每栋内部够宽的楼，不可达极点处的像素是它那一档的颜色，四档都有', async () => {
    const result = await bandColors(undefined);

    expect(result.errors).toStrictEqual([]);
    expect(result.wrong).toStrictEqual([]);
    expect(result.checked).toBeGreaterThan(50);
    expect(result.bands).toStrictEqual(['0-2', '2-4', '4-7', '7-']);
  });

  it('换到建筑高度专题：按高度分档上色，四档都有', async () => {
    const result = await bandColors('height');

    expect(result.errors).toStrictEqual([]);
    expect(result.wrong).toStrictEqual([]);
    expect(result.checked).toBeGreaterThan(50);
    expect(result.bands).toStrictEqual(['0-6', '6-12', '12-24', '24-']);
  });

  // 按楼的高度算出屋顶在画面上的位置：高度不对时那里是墙、地面或别的楼，颜色或查到的楼对不上
  it('三维俯角 60°：拉伸成 fill-extrusion，按楼的高度立起来；看得见的屋顶是它那一档地上层数的颜色，四档都有', async () => {
    const result = await extrudedRoofs(undefined);

    expect(result.layer).toBe('fill-extrusion');
    expect(result.errors).toStrictEqual([]);
    expect(result.drift).toBeLessThan(0.01);
    expect(result.wrong).toStrictEqual([]);
    expect(result.checked).toBeGreaterThan(50);
    expect(result.bands).toStrictEqual(['0-2', '2-4', '4-7', '7-']);
  });

  it('三维里换到建筑高度专题：屋顶换成高度那一档的颜色，楼的高矮不变，四档都有', async () => {
    const result = await extrudedRoofs('height');

    expect(result.layer).toBe('fill-extrusion');
    expect(result.errors).toStrictEqual([]);
    expect(result.wrong).toStrictEqual([]);
    expect(result.checked).toBeGreaterThan(50);
    expect(result.bands).toStrictEqual(['0-6', '6-12', '12-24', '24-']);
  });

  it('三维里选中、框选：楼顶画红色的顶盖（fill-extrusion，不画地面的填充），选中、框选的屋顶变成高亮色，别的不变', async () => {
    const { code, tileset } = DEMO_BUILDING_RESOURCE;
    const rule = rangeRuleOf(undefined);
    const { buildings } = await loadDemoBuildings();
    const state = resourceShown(await demoCatalog(), code);
    using page = setup(state, await buildingCamera(PITCH), { extruded: true });
    await rendered(page.map, code);
    // 选中视角那栋楼，框选另外几栋屋顶离边远的；顶盖顶面的位置按楼高加顶盖的厚度算
    const roofs = visibleRoofs(page.map, buildings);
    const target = required(roofs.find(({ building }) => building.guid === BUILDING_VIEW_GUID), '视角那栋楼的屋顶');
    const boxed = roofs.filter(roof => roof !== target && roof.inner >= 8).slice(0, 5);
    const chosen = [target, ...boxed].map(({ building }) => building);
    const caps = visibleRoofs(page.map, chosen, CAP_THICKNESS);
    const [targetCap, ...boxedCaps] = caps;
    const cap = extrusionHeight(required(resourceStyle(code).extrusion, '单体建筑的拉伸'));
    const bandColor = ({ properties }: DemoBuilding) => bandOf(rule, properties).color;
    const typeOf = (id: string) => page.map.getLayer(id)?.type;

    await select(page, selectionGroup({ feature: featureOf(target.building), point: null, cap }, false));
    const selected = await framePixels(page.map);
    const selectedLayers = [typeOf('selection-cap'), typeOf('selection-fill')];
    await select(
      page,
      selectionGroup(null, false, {
        sourceId: resourceSourceId(code),
        sourceLayer: tileset,
        minzoom: undefined,
        guids: boxed.map(({ building }) => building.guid),
        point: null,
        cap
      })
    );
    const batched = await framePixels(page.map);
    const batchLayers = [typeOf('selection-batch-cap'), typeOf('selection-batch-fill'), typeOf('selection-cap')];

    expect(boxed).toHaveLength(5);
    expect(caps.map(({ building }) => building.guid)).toStrictEqual(chosen.map(({ guid }) => guid));
    expect(selectedLayers).toStrictEqual(['fill-extrusion', undefined]);
    expect(wrongRoofs(page.map, selected, [required(targetCap, '顶盖的顶面')], () => HIGHLIGHT)).toStrictEqual([]);
    expect(wrongRoofs(page.map, selected, boxed, bandColor)).toStrictEqual([]);
    expect(batchLayers).toStrictEqual(['fill-extrusion', undefined, undefined]);
    expect(wrongRoofs(page.map, batched, boxedCaps, () => HIGHLIGHT)).toStrictEqual([]);
    expect(wrongRoofs(page.map, batched, [target], bandColor)).toStrictEqual([]);
    expect(page.errors).toStrictEqual([]);
  });
});
