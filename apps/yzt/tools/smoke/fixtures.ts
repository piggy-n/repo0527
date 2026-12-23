import { readFileSync } from 'node:fs';
import { expect, test as base } from 'playwright/test';
import { encodePngRgb } from '../terrain-tiles/png.ts';
import { terrariumRgb } from '../terrain-tiles/tiles.ts';

// 冒烟不导入应用源码，直接读取仓库边界 JSON 组装与真实接口结构一致的区划树与全量几何响应（无信封数组）
interface SmokePolygonGeometry {
  readonly type: 'Polygon' | 'MultiPolygon';
  readonly coordinates: unknown[];
}
interface SmokeFeature {
  readonly properties: { readonly code: string; readonly name: string };
  readonly geometry: SmokePolygonGeometry;
}
interface SmokeCitySeed {
  readonly code: string;
  readonly name: string;
  readonly districts: readonly { readonly code: string; readonly name: string }[];
}

const boundaryCode = (code: string) => (code.length === 9 && code.startsWith('156') ? code.slice(3) : code).slice(0, 6);

function mergePolygons(features: readonly SmokeFeature[]): Map<string, SmokePolygonGeometry> {
  const grouped = new Map<string, unknown[]>();
  for (const { properties, geometry } of features) {
    const code = boundaryCode(properties.code);
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    grouped.set(code, [...(grouped.get(code) ?? []), ...polygons]);
  }
  return new Map(
    [...grouped].map(([code, polygons]) => [
      code,
      polygons.length === 1
        ? { type: 'Polygon', coordinates: polygons[0] as unknown[] }
        : { type: 'MultiPolygon', coordinates: polygons }
    ])
  );
}

function readSmokeJson(relative: string): unknown {
  return JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8')) as unknown;
}

let cachedRegionTreeBody: Buffer | undefined;
let cachedRegionGeometryBody: Buffer | undefined;

function smokeRegionFixtures() {
  if (!cachedRegionTreeBody || !cachedRegionGeometryBody) {
    const regions = readSmokeJson('../../src/shared/map/region/data/jiangsu-regions.json') as SmokeCitySeed[];
    const province = readSmokeJson('../../src/shared/map/boundary/data/jiangsu-province.json') as {
      features: SmokeFeature[];
    };
    const cities = readSmokeJson('../../src/shared/map/boundary/data/jiangsu-city.json') as {
      features: SmokeFeature[];
    };
    const counties = readSmokeJson('../../src/shared/map/boundary/data/jiangsu-county.json') as {
      features: SmokeFeature[];
    };
    const provincePolygons = province.features.flatMap(({ geometry }) =>
      geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
    );
    const cityMap = mergePolygons(cities.features);
    const countyMap = mergePolygons(counties.features);
    cachedRegionTreeBody = Buffer.from(
      JSON.stringify([
        {
          code: '320000',
          name: '江苏省',
          children: regions.map(city => ({
            code: city.code,
            name: city.name,
            children: city.districts.map(district => ({ code: district.code, name: district.name, children: [] }))
          }))
        }
      ]),
      'utf8'
    );
    cachedRegionGeometryBody = Buffer.from(
      JSON.stringify([
        {
          code: '320000',
          name: '江苏省',
          geometry: { type: 'MultiPolygon', coordinates: provincePolygons },
          children: regions.map(city => ({
            code: city.code,
            name: city.name,
            geometry: cityMap.get(city.code) ?? null,
            children: city.districts.map(district => ({
              code: district.code,
              name: district.name,
              geometry: countyMap.get(district.code) ?? null,
              children: []
            }))
          }))
        }
      ]),
      'utf8'
    );
  }
  return { tree: cachedRegionTreeBody, geometry: cachedRegionGeometryBody };
}

// 测试 JWT 的头部和载荷共用 Base64URL 编码
const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

/** 固定账号的测试 JWT，签名只作占位，前端照常检查有效期 */
export function sessionToken(): string {
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({ sub: 'smoke', exp: Math.floor(Date.now() / 1000) + 3600 });
  return `${header}.${payload}.signature`;
}

/** 冒烟给的地形：TileJSON 和瓦片都在 /terrain/smoke/ 下，部署配置写的 TileJSON 地址也回这一份 */
export const SMOKE_TERRAIN_TILE = /^\/terrain\/smoke\/\d+\/\d+\/\d+\.png$/;

// 0 米的平地：三维的画面和没有地形时一样，各用例的截图判断不受影响
const FLAT_TERRAIN_TILE = encodePngRgb(256, 256, terrariumRgb(new Float32Array(256 * 256)));
const SMOKE_TERRAIN_JSON = {
  tilejson: '3.0.0',
  tiles: ['/terrain/smoke/{z}/{x}/{y}.png'],
  minzoom: 5,
  maxzoom: 12,
  bounds: [115, 30, 122, 36],
  encoding: 'terrarium',
  tileSize: 256
};

/** 现状底图的地址：总带着三维档位的参数，新的浏览器上下文没有本浏览器的设定，是 default（ADR 0166） */
export const CURRENT_MAP_URL = /\/current-map\?scene-tier=default$/;

/** 每例使用独立上下文，所有业务接口在浏览器中拦截，不访问后端或公网 */
export const test = base.extend<{ localBackend: undefined }>({
  localBackend: [async ({ context, page, baseURL }, use) => {
    const unexpected: string[] = [];
    const unhandled: string[] = [];
    page.on('pageerror', error => unhandled.push(error.message));
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== baseURL) {
        unexpected.push(`外部请求：${url.origin}${url.pathname}`);
        await route.abort('blockedbyclient');
        return;
      }
      // 服务器底图（ADR 0165）默认这台没有：同线上没配的前缀回 404。预览服务器会回落成 index.html，
      // 设了 YZT_BASEMAP_PROXY 时还会转到真的服务器，用例不依赖这些；要服务器底图的用例自己用 page.route 提供
      if (url.pathname.startsWith('/basemap/')) {
        await route.fulfill({ status: 404, body: '' });
        return;
      }
      // 地形瓦片（ADR 0183）不进产物，预览服务器没有：内网配置开着地形时三维会读，这里给一份平地
      if (url.pathname.startsWith('/terrain/')) {
        if (url.pathname.endsWith('.json')) {
          await route.fulfill({ json: SMOKE_TERRAIN_JSON });
        } else if (SMOKE_TERRAIN_TILE.test(url.pathname)) {
          await route.fulfill({ body: FLAT_TERRAIN_TILE, contentType: 'image/png' });
        } else {
          await route.fulfill({ status: 404, body: '' });
        }
        return;
      }
      if (!url.pathname.startsWith('/backend/')) {
        await route.continue();
        return;
      }
      if (url.pathname === '/backend/api/query/region/tree' && request.method() === 'GET') {
        await route.fulfill({ contentType: 'application/json', body: smokeRegionFixtures().tree });
        return;
      }
      if (url.pathname === '/backend/api/query/region/tree/geometry' && request.method() === 'GET') {
        await route.fulfill({ contentType: 'application/json', body: smokeRegionFixtures().geometry });
        return;
      }
      let data: unknown;
      if (url.pathname === '/backend/user/login' && request.method() === 'POST') {
        data = { token: sessionToken(), loginName: 'smoke', realName: '冒烟测试', roleCode: 'user' };
      } else if (url.pathname === '/backend/resource-map/base/tree' && request.method() === 'GET') {
        // 空目录不请求业务瓦片，地图仍用真实引擎和构建内的省界 GeoJSON
        data = [];
      } else if (url.pathname === '/backend/api/message/list' && request.method() === 'POST') {
        // 顶栏的消息按钮进入应用就取未读数；没有消息时不显示角标
        data = [];
      } else if (url.pathname === '/backend/file/page' && request.method() === 'GET') {
        data = { content: [], pageNo: 1, pageSize: 10, totalElements: 0, totalPages: 0 };
      } else {
        unexpected.push(`未模拟接口：${request.method()} ${url.pathname}`);
        await route.abort('blockedbyclient');
        return;
      }
      await route.fulfill({ json: { code: 200, data } });
    });
    await use(undefined);
    expect(unexpected, '不得访问后端、公网或未声明的接口').toEqual([]);
    expect(unhandled, '不得出现未处理的异常或 Promise 拒绝').toEqual([]);
  }, { auto: true }]
});

export { expect } from 'playwright/test';
