import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import type { FeatureCollection, Point } from 'geojson';
import { SOURCE_MAXZOOM, sourceLayerOf } from '@/features/resource-map/style-registry';
import type { DemoEnterprise } from './enterprise-data';
import {
  DEMO_ENTERPRISE_CODE,
  DEMO_ENTERPRISE_TILESET,
  DEMO_ENTERPRISE_YEAR,
  parseDemoTile
} from './enterprise-resource';

// 演示的企业点瓦片（docs/demo/industry-space.md）：MapLibre 的自定义协议，在主线程按要的瓦片现切现编码。
// 第一次请求时读数据、建索引（3500 个点），之后每块瓦片约几毫秒

/** 瓦片的范围，同后端的矢量瓦片 */
const EXTENT = 4096;

/** 处理函数：结构上和 maplibre-gl 的 AddProtocolAction 兼容，可以直接交给 addProtocol */
export type DemoTileProtocol = (
  request: { readonly url: string },
  abortController: AbortController
) => Promise<{ data: ArrayBuffer }>;

const EMPTY = () => ({ data: new ArrayBuffer(0) });

function indexOf(enterprises: readonly DemoEnterprise[]): GeoJSONVT {
  const collection: FeatureCollection<Point> = {
    type: 'FeatureCollection',
    features: enterprises.map(({ lngLat: [lng, lat], properties }) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lng, lat] },
      properties: { ...properties }
    }))
  };
  return new GeoJSONVT(collection, { maxZoom: SOURCE_MAXZOOM, indexMaxZoom: 5, extent: EXTENT, buffer: 64 });
}

/**
 * 企业点瓦片的协议：z0～15 照常切，更高的级别不请求（数据源的 maxzoom）；没有要素的瓦片是 0 字节，
 * 不是企业点的地址以错误结束；跟着瓦片的取消信号，取消后不再编码
 */
export function createDemoTileProtocol(load: () => Promise<readonly DemoEnterprise[]>): DemoTileProtocol {
  let index: Promise<GeoJSONVT> | undefined;
  const indexOnce = () => {
    if (!index) {
      const started = load().then(indexOf);
      index = started;
      // 读不到数据时下一块瓦片重新读
      started.catch(() => {
        if (index === started) {
          index = undefined;
        }
      });
    }
    return index;
  };
  const sourceLayer = sourceLayerOf(DEMO_ENTERPRISE_CODE, DEMO_ENTERPRISE_YEAR);

  return async ({ url }, abortController) => {
    const tile = parseDemoTile(url);
    if (tile?.tileset !== DEMO_ENTERPRISE_TILESET) {
      throw new Error(`不是演示的企业点瓦片：${url}`);
    }
    const built = await indexOnce();
    abortController.signal.throwIfAborted();
    if (tile.z > SOURCE_MAXZOOM) {
      return EMPTY();
    }
    const found = built.getTile(tile.z, tile.x, tile.y);
    if (!found || found.features.length === 0) {
      return EMPTY();
    }
    const bytes = fromGeojsonVt({ [sourceLayer]: found }, { version: 2, extent: EXTENT });
    return { data: bytes.slice().buffer };
  };
}
