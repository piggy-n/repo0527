// 三维的地形（ADR 0170、0183）：app 按部署的配置注入，视图只在三维、不在漫游时打开；数据是静态的 terrarium 瓦片
import type { RasterDEMSourceSpecification } from '@maplibre/maplibre-gl-style-spec';
import { TerrariumTileReader, type TerrariumTileReaderOptions } from '../tiles/terrarium-tiles';
import type { LngLat } from '../view/view-input';

/** 视图加的地形数据源的 ID：不和会话样式里的数据源重复（拥有者的数据源以分组名为前缀） */
export const TERRAIN_SOURCE_ID = 'view-terrain';

/** 三维的地形：raster-dem 数据源，和贴地用的取高度（不依赖地图加载了哪些瓦片） */
export interface MapTerrain {
  readonly source: RasterDEMSourceSpecification;
  /** 这个经纬度的地形高度（米）；signal 中止时以它的原因结束 */
  heightAt(lngLat: LngLat, signal: AbortSignal): Promise<number>;
}

/**
 * 静态瓦片的地形（ADR 0183）：url 是 TileJSON 的绝对地址，级别、范围、瓦片地址都由它给出，MapLibre 和贴地取高度读同一份；
 * 最细一级以上由 MapLibre 放大，范围以外不请求
 */
export function createTileTerrain(options: TerrariumTileReaderOptions): MapTerrain {
  const reader = new TerrariumTileReader(options);
  return {
    source: { type: 'raster-dem', url: options.url, encoding: 'terrarium' },
    heightAt: ([lng, lat], signal) => reader.heightAt(lng, lat, signal)
  };
}
