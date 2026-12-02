import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import type { FeatureCollection } from 'geojson';
import { SOURCE_MAXZOOM, sourceLayerOf } from '@/features/resource-map/style-registry';
import { type DemoData, type DemoFeature, demoFeatureSources } from './demo-features';
import { demoResourceOf, parseDemoTile } from './demo-resources';

// 演示资源的瓦片（docs/demo/industry-space.md）：MapLibre 的自定义协议，在主线程按要的瓦片现切现编码。
// 每个瓦片集第一次请求时读自己的数据、建索引（企业点 3500 个点约几毫秒，单体建筑 8737 个面约 30 毫秒），之后每块瓦片约几毫秒

/** 瓦片的范围，同后端的矢量瓦片 */
const EXTENT = 4096;

/** 处理函数：结构上和 maplibre-gl 的 AddProtocolAction 兼容，可以直接交给 addProtocol */
export type DemoTileProtocol = (
  request: { readonly url: string },
  abortController: AbortController
) => Promise<{ data: ArrayBuffer }>;

const EMPTY = () => ({ data: new ArrayBuffer(0) });

function indexOf(features: readonly DemoFeature[]): GeoJSONVT {
  const collection: FeatureCollection = {
    type: 'FeatureCollection',
    features: features.map(({ geometry, properties }) => ({
      type: 'Feature',
      geometry,
      properties: { ...properties }
    }))
  };
  return new GeoJSONVT(collection, { maxZoom: SOURCE_MAXZOOM, indexMaxZoom: 5, extent: EXTENT, buffer: 64 });
}

// 第一次调用时读数据、建索引，之后共用；读不到数据时下一块瓦片重新读
function indexOnce(load: () => Promise<readonly DemoFeature[]>): () => Promise<GeoJSONVT> {
  let index: Promise<GeoJSONVT> | undefined;
  return () => {
    if (!index) {
      const started = load().then(indexOf);
      index = started;
      started.catch(() => {
        if (index === started) {
          index = undefined;
        }
      });
    }
    return index;
  };
}

/**
 * 演示资源瓦片的协议：z0～15 照常切，更高的级别不请求（数据源的 maxzoom）；没有要素的瓦片是 0 字节，
 * 不是演示资源的地址以错误结束；跟着瓦片的取消信号，取消后不再编码
 */
export function createDemoTileProtocol(data: DemoData): DemoTileProtocol {
  const indexes = new Map([...demoFeatureSources(data)].map(([tileset, load]) => [tileset, indexOnce(load)]));

  return async ({ url }, abortController) => {
    const tile = parseDemoTile(url);
    const resource = tile ? demoResourceOf(tile.tileset) : undefined;
    const index = tile ? indexes.get(tile.tileset) : undefined;
    if (!tile || !resource || !index) {
      throw new Error(`不是演示资源的瓦片：${url}`);
    }
    const built = await index();
    abortController.signal.throwIfAborted();
    if (tile.z > SOURCE_MAXZOOM) {
      return EMPTY();
    }
    const found = built.getTile(tile.z, tile.x, tile.y);
    if (!found || found.features.length === 0) {
      return EMPTY();
    }
    const sourceLayer = sourceLayerOf(resource.code, resource.year);
    const bytes = fromGeojsonVt({ [sourceLayer]: found }, { version: 2, extent: EXTENT });
    return { data: bytes.slice().buffer };
  };
}
