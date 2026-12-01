// 演示的企业点资源（docs/demo/industry-space.md）：编码、名称、年份和瓦片地址的改写。
// 由 install.ts 静态导入、跟着 app/http.ts 进入口包，所以只放常量和小函数，处理函数和数据都按需动态导入

export const DEMO_ENTERPRISE_CODE = 'csxhjctb_qyjy';
export const DEMO_ENTERPRISE_NAME = '企业点';
export const DEMO_ENTERPRISE_YEAR = 2026;

/** 瓦片集名，同 style-registry.ts 的 tilesetOf；瓦片里的图层名也是它（测试保证和 sourceLayerOf 一致） */
export const DEMO_ENTERPRISE_TILESET = `${DEMO_ENTERPRISE_CODE}_${DEMO_ENTERPRISE_YEAR}`;

/** 企业点的瓦片走的自定义协议，由地图页的运行时注册 */
export const DEMO_TILE_PROTOCOL = 'yzt-demo';

const BACKEND_TILE = new RegExp(`/api/tiles/(${DEMO_ENTERPRISE_TILESET})/(\\d+)/(\\d+)/(\\d+)\\.pbf(?:[?#].*)?$`);
const PROTOCOL_TILE = new RegExp(`^${DEMO_TILE_PROTOCOL}://tiles/([a-z0-9_]+)/(\\d+)/(\\d+)/(\\d+)$`);

/** 一块瓦片 */
export interface DemoTile {
  readonly tileset: string;
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

/** 后端的瓦片地址换成协议的地址；不是企业点的瓦片时为 null（HttpMock 的 mapUrl） */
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
