import { type CameraState, MapLibreView, MapSession } from '@mx/map-core';
import type { AxiosAdapter } from 'axios';
import { addProtocol, Map as MapLibreMap } from 'maplibre-gl';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';
import { fetchResourceTree } from '@/features/resource-map/api';
import { buildCatalog, type ResourceCatalog } from '@/features/resource-map/catalog';
import { featurePasses } from '@/features/resource-map/feature-filter';
import {
  EMPTY_RESOURCE_LAYERS,
  mergeDisplayState,
  type ResourceLayersState,
  resourceSourceId,
  resourcesGroup,
  resourceTileBase
} from '@/features/resource-map/resource-layers';
import { appConfig } from '@/shared/config/app-config';
import { configureHttp } from '@/shared/http/configure';
import { backendTransformRequest } from '@/shared/map/backend-request';
import { required } from '@/shared/testing/required';
import { DEMO_ENTERPRISE_CODE, DEMO_ENTERPRISE_TILESET } from './enterprise-resource';
import { loadDemoEnterprises } from './enterprises';
import { DEMO_HTTP_MOCK, installDemoTiles } from './install';
import { createDemoAdapter } from './mock-backend';

// 企业点经自定义协议画在真实 MapLibre 上：Mock 往资源树里插入企业点、资源图层的推导、后端瓦片地址的改写、
// 协议在主线程编码、Worker 解码和画出来，照生产的路走一遍；不登录、不请求后端，数据是入库的 enterprises.json

const WAIT_TIMEOUT = 20_000;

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

// 企业点加入地图并显示，过滤照第一次出现时的默认条件，其余资源照默认
function enterpriseShown(catalog: ResourceCatalog): ResourceLayersState {
  const merged = mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalog);
  const displays = new Map(
    [...merged.displays].map(([code, display]) => [
      code,
      code === DEMO_ENTERPRISE_CODE ? { ...display, added: true, checked: true } : display
    ])
  );
  return { ...merged, displays };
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

// 渲染完成、企业点的瓦片都到了；在创建地图之后马上登记
function rendered(map: MapLibreMap): Promise<void> {
  const sourceId = resourceSourceId(DEMO_ENTERPRISE_CODE);
  let check: (() => void) | undefined;
  const loaded = new Promise<void>(resolve => {
    check = () => {
      if (map.isSourceLoaded(sourceId)) {
        resolve();
      }
    };
    map.on('idle', check);
  });
  return withTimeout(loaded, '企业点画完').finally(() => {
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
    setActivePinia(createPinia());
    const adapter = createDemoAdapter({ enterprises: loadDemoEnterprises, fallback: treeOnly });
    configureHttp({ mock: { adapter, mapUrl: DEMO_HTTP_MOCK.mapUrl } });
    installDemoTiles(addProtocol, true);
    const catalog = buildCatalog(await fetchResourceTree());
    const state = enterpriseShown(catalog);
    const { filter } = required(state.displays.get(DEMO_ENTERPRISE_CODE), '企业点的显示状态');
    // 视图对着默认过滤下显示的第一家企业，13 级：重新生成数据后，第一家可能是异常或登记状态为空、被藏掉的
    const first = required(
      (await loadDemoEnterprises()).find(({ properties }) => featurePasses(DEMO_ENTERPRISE_CODE, filter, properties)),
      '默认过滤下显示的企业'
    );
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
});
