import { createTileTerrain, type MapTerrain } from '@mx/map-core';
import { appConfig } from '@/shared/config/app-config';

let terrain: MapTerrain | null | undefined;

/**
 * 部署配置的三维地形（ADR 0170、0183）：静态瓦片，地址按页面解析成绝对地址；没有地形时为 null。
 * 一个页面一个，贴地取高度的瓦片缓存跟着它。
 * 只由地图页的运行时（map-runtime-provider）导入，map-core 不进入口包；测量工具导入的 map-runtime 不读 appConfig，所以不放在那里
 */
export function pageTerrain(): MapTerrain | null {
  if (terrain === undefined) {
    const { sceneTerrain } = appConfig;
    terrain = sceneTerrain ? createTileTerrain({ url: new URL(sceneTerrain.url, location.href).href }) : null;
  }
  return terrain;
}
