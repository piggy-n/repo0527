import { type CameraState, MapLibreView, MapSession } from '@mx/map-core';
import type { AxiosAdapter } from 'axios';
import { addProtocol, type MapGeoJSONFeature, Map as MapLibreMap } from 'maplibre-gl';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchResourceTree } from '@/features/resource-map/api';
import { buildCatalog, type ResourceCatalog } from '@/features/resource-map/catalog';
import { ENTERPRISE_NORMAL } from '@/features/resource-map/class-dictionaries';
import { type FeatureFilter, featurePasses } from '@/features/resource-map/feature-filter';
import {
  EMPTY_RESOURCE_LAYERS,
  isResourceBodyLayer,
  mergeDisplayState,
  type ResourceLayersState,
  resourceSourceId,
  resourcesGroup,
  resourceTileBase
} from '@/features/resource-map/resource-layers';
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
// 协议在主线程编码、Worker 解码和画出来，照生产的路走一遍；不登录、不请求后端，数据是入库的 enterprises.json、buildings.json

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

function setup(state: ResourceLayersState, camera: CameraState) {
  const resources = resourcesGroup({
    state,
    invalid: new Map(),
    tileBase: resourceTileBase(appConfig.apiBaseUrl, window.location.origin)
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
});
