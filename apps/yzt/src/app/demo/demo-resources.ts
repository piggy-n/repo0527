import {
  DEMO_ENTERPRISE_CODE,
  DEMO_ENTERPRISE_NAME,
  DEMO_ENTERPRISE_TILESET,
  DEMO_ENTERPRISE_YEAR
} from './enterprise-resource';

// 演示资源表（docs/demo/industry-space.md）：Mock 回答的资源各一行，资源树、接口和瓦片都按它认。
// 由 install.ts 静态导入、跟着 app/http.ts 进入口包，所以只放常量和小函数，处理函数和数据都按需动态导入

/** 一个演示资源 */
export interface DemoResource {
  readonly code: string;
  readonly name: string;
  /** 资源树里的几何类型 */
  readonly geoType: 'Point' | 'Polygon';
  readonly year: number;
  /** 瓦片集名，同 style-registry.ts 的 tilesetOf；也是接口的 layerCode 和瓦片里的图层名（测试保证） */
  readonly tileset: string;
  /** 资源树里插在哪个资源后面：依次找，插在第一个找到的后面，都没有时不插 */
  readonly after: readonly string[];
  /** 属性、几何查询认的条件：按等于查的字段 */
  readonly equals: readonly string[];
  /** 按包含查（LIKE '%…%'）的字段 */
  readonly contains: readonly string[];
}

export const DEMO_ENTERPRISE_RESOURCE: DemoResource = {
  code: DEMO_ENTERPRISE_CODE,
  name: DEMO_ENTERPRISE_NAME,
  geoType: 'Point',
  year: DEMO_ENTERPRISE_YEAR,
  tileset: DEMO_ENTERPRISE_TILESET,
  after: ['csxhjctb_cyp', 'csxhjctb_cya'],
  equals: ['guid', 'uscc'],
  contains: ['qymc']
};

export const DEMO_BUILDING_RESOURCE: DemoResource = {
  code: 'csxhjctb_jdz',
  name: '单体建筑',
  geoType: 'Polygon',
  year: 2026,
  tileset: 'csxhjctb_jdz_2026',
  after: [DEMO_ENTERPRISE_CODE, 'csxhjctb_cyp', 'csxhjctb_cya'],
  // cya_guid：产业面详情里汇总挂接的楼
  equals: ['guid', 'cya_guid'],
  contains: []
};

/** 按这个先后插进资源树：后面的可以插在前面刚插入的后面 */
export const DEMO_RESOURCES: readonly DemoResource[] = [DEMO_ENTERPRISE_RESOURCE, DEMO_BUILDING_RESOURCE];

/** 瓦片集（接口的 layerCode）对应的演示资源；不是演示资源时为 undefined */
export function demoResourceOf(tileset: string): DemoResource | undefined {
  return DEMO_RESOURCES.find(resource => resource.tileset === tileset);
}

/** 演示资源的瓦片走的自定义协议，由地图页的运行时注册 */
export const DEMO_TILE_PROTOCOL = 'yzt-demo';

const BACKEND_TILE = new RegExp(
  `/api/tiles/(${DEMO_RESOURCES.map(({ tileset }) => tileset).join('|')})/(\\d+)/(\\d+)/(\\d+)\\.pbf(?:[?#].*)?$`
);
const PROTOCOL_TILE = new RegExp(`^${DEMO_TILE_PROTOCOL}://tiles/([a-z0-9_]+)/(\\d+)/(\\d+)/(\\d+)$`);

/** 一块瓦片 */
export interface DemoTile {
  readonly tileset: string;
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

/** 后端的瓦片地址换成协议的地址；不是演示资源的瓦片时为 null（HttpMock 的 mapUrl） */
export function demoTileUrl(url: string): string | null {
  const match = BACKEND_TILE.exec(url);
  if (!match) {
    return null;
  }
  const [, tileset, z, x, y] = match;
  return `${DEMO_TILE_PROTOCOL}://tiles/${tileset}/${z}/${x}/${y}`;
}

/** 协议的地址拆成瓦片集和 z/x/y；不是协议的地址时为 null */
export function parseDemoTile(url: string): DemoTile | null {
  const match = PROTOCOL_TILE.exec(url);
  if (!match) {
    return null;
  }
  const [, tileset = '', z, x, y] = match;
  return { tileset, z: Number(z), x: Number(x), y: Number(y) };
}
