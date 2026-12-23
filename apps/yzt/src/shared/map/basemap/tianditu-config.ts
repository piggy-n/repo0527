import type { InjectionKey } from 'vue';
import type { TiandituConfig } from '../../config/runtime-config';
import type { ServerBasemaps } from './server-basemaps';

// 地图页运行时的底图配置与注入键：入口包里的 app/map-framework 也导入它，不导入 map-core 等有分量的模块（ADR 0198）

/** 地图页加载前确定的底图运行时：公网时带天地图配置、不探测服务器底图；内网时 tianditu 为 null、带探测结果 */
export interface MapBasemapRuntime {
  readonly tianditu: TiandituConfig | null;
  readonly servers: ServerBasemaps;
}

/** 地图页的加载函数读一次运行时配置，由 app 提供给页面，useBasemap 注入；未注入时默认 null（内网安全态） */
export const TIANDITU_CONFIG: InjectionKey<TiandituConfig | null> = Symbol('tianditu-config');
