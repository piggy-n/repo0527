import { type CameraState, MapLibreView, MapSession } from '@mx/map-core';
import type { AxiosAdapter } from 'axios';
import type { MultiPolygon, Polygon, Position } from 'geojson';
import { addProtocol, type MapGeoJSONFeature, Map as MapLibreMap } from 'maplibre-gl';
import { createPinia, setActivePinia } from 'pinia';
import polylabel from 'polylabel';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchResourceTree } from '@/features/resource-map/api';
import { buildCatalog, type ResourceCatalog } from '@/features/resource-map/catalog';
import { ENTERPRISE_NORMAL } from '@/features/resource-map/class-dictionaries';
import { OTHER_ITEM } from '@/features/resource-map/classification';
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
import { resourceStyle, themeStyle } from '@/features/resource-map/style-registry';
import { overlaySuffix } from '@/features/resource-map/value-overlays';
import { appConfig } from '@/shared/config/app-config';
import { configureHttp } from '@/shared/http/configure';
import { backendTransformRequest } from '@/shared/map/backend-request';
import { required } from '@/shared/testing/required';
import { loadDemoBuildings } from './buildings';
import { DEMO_BUILDING_RESOURCE } from './demo-resources';
import type { DemoEnterprise } from './enterprise-data';
import { DEMO_ENTERPRISE_CODE, DEMO_ENTERPRISE_TILESET } from './enterprise-resource';
import { loadDemoEnterprises } from './enterprises';
import { DEMO_HTTP_MOCK, installDemoTiles } from './install';
import { createDemoAdapter } from './mock-backend';

// 演示资源经自定义协议画在真实 MapLibre 上：Mock 往资源树里插入企业点和单体建筑、资源图层的推导、后端瓦片地址的改写、
// 协议在主线程编码、Worker 解码和画出来，照生产的路走一遍；不登录、不请求后端，数据是入库的 enterprises.json、buildings.json。
// 单体建筑按登记的分档上色，用读出的像素核对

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

function setup(state: ResourceLayersState, camera: CameraState, overrideOf?: SymbolOverrideOf) {
  const resources = resourcesGroup({
    state,
    invalid: new Map(),
    tileBase: resourceTileBase(appConfig.apiBaseUrl, window.location.origin),
    overrideOf
  });
  const container = document.body.appendChild(document.createElement('div'));
  container.style.width = '800px';
  container.style.height = '600px';
  const session = new MapSession({ groups: ['resources'], camera });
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
function ringsOf(geometry: Polygon | MultiPolygon, toPoint: (position: Position) => [number, number]) {
  const rings = geometry.type === 'Polygon' ? geometry.coordinates : (geometry.coordinates[0] ?? []);
  return rings.map(ring => ring.map(toPoint));
}

const lngLatOf = ([lng = 0, lat = 0]: Position): [number, number] => [lng, lat];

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

// "#RRGGBB" 的三个通道
const channels = (hex: string) => [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16));

// 极点离楼的边至少这么多 CSS 像素才看：边上有抗锯齿和描边
const MIN_INNER = 4;

/**
 * 单体建筑加入地图、按专题（undefined 是地上层数）画出来以后，画面里内部够宽的每栋楼在不可达极点处的像素：
 * 和它按数值该落的那一档的颜色差得多的列进 wrong，看过几栋（checked）、落在哪几档（bands）
 */
async function bandColors(theme: string | undefined) {
  const { code } = DEMO_BUILDING_RESOURCE;
  const style = required(themeStyle(resourceStyle(code), theme), '专题');
  const rule = style.color;
  if (rule?.kind !== 'ranges') {
    throw new Error('单体建筑不是按数值分档配色');
  }
  const bands = bandKeysOf(rule.bands);
  const { buildings } = await loadDemoBuildings();
  const center = required(buildings.find(({ guid }) => guid === BUILDING_VIEW_GUID), '视角对着的楼');
  const [lng = 0, lat = 0] = polylabel(ringsOf(center.geometry, lngLatOf), 1e-6);
  const state = resourceShown(await demoCatalog(), code);
  const overrideOf: SymbolOverrideOf = target => (target === code && theme !== undefined ? { theme } : undefined);
  using page = setup(state, { center: [lng, lat], zoom: 16, bearing: 0, pitch: 0 }, overrideOf);

  await rendered(page.map, code);
  const frame = await framePixels(page.map);
  const { clientWidth, clientHeight } = page.map.getCanvas();
  const ratio = frame.width / clientWidth;
  const wrong: string[] = [];
  const seen = new Set<string>();
  let checked = 0;
  for (const { guid, geometry, properties } of buildings) {
    const rings = ringsOf(geometry, position => {
      const point = page.map.project(lngLatOf(position));
      return [point.x, point.y];
    });
    const pole = polylabel(rings, 0.5);
    const [x = 0, y = 0] = pole;
    const inside = x >= MIN_INNER && y >= MIN_INNER && x <= clientWidth - MIN_INNER && y <= clientHeight - MIN_INNER;
    if (!inside || pole.distance < MIN_INNER) {
      continue;
    }
    const value = properties[rule.property];
    const band = typeof value === 'number' && value >= 0 ? bands.findLast(({ min }) => value >= min) : undefined;
    const expected = channels(band?.color ?? rule.fallback);
    const offset = ((frame.height - 1 - Math.floor(y * ratio)) * frame.width + Math.floor(x * ratio)) * 4;
    const actual = [...frame.pixels.subarray(offset, offset + 3)];
    seen.add(band?.key ?? OTHER_ITEM);
    checked += 1;
    if (actual.some((channel, index) => Math.abs(channel - (expected[index] ?? 0)) > 2)) {
      wrong.push(`${guid} ${String(value)}：${actual.join(',')}，应为 ${expected.join(',')}`);
    }
  }
  const keys = [...bands.map(({ key }) => key), OTHER_ITEM].filter(key => seen.has(key));
  return { errors: page.errors, wrong, checked, bands: keys };
}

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
});
