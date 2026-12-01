import type { MouseScheme } from '@mx/map-core';
import { LAYER_HINTS, type LayerHint } from './layer-hints';

function required(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`缺少环境变量 ${name}，请检查 apps/yzt 下的 .env 文件`);
  }
  return value;
}

function matching(name: string, value: string | undefined, pattern: RegExp, problem: string): string {
  const text = required(name, value);
  if (!pattern.test(text)) {
    throw new Error(`环境变量 ${name} ${problem}`);
  }
  return text;
}

// 只接受小写的 true、false，拼错时报错，不按"非空即真"处理
function flag(name: string, value: string | undefined): boolean {
  const text = required(name, value);
  if (text === 'true') {
    return true;
  }
  if (text === 'false') {
    return false;
  }
  throw new Error(`环境变量 ${name} 只能是 true 或 false，当前是 "${text}"`);
}

// 未压缩格式的 SM2 公钥：04 加上 x、y 坐标各 64 位十六进制
const SM2_PUBLIC_KEY_PATTERN = /^04[0-9a-f]{128}$/i;
const TIANDITU_KEY_PATTERN = /^[0-9a-f]{32}$/i;

// 鼠标的操作方式只能是这两种（ADR 0168）
function mouseScheme(name: string, value: string | undefined): MouseScheme {
  const text = required(name, value);
  if (text === 'maplibre' || text === 'cesium') {
    return text;
  }
  throw new Error(`环境变量 ${name} 只能是 maplibre 或 cesium，当前是 "${text}"`);
}

/** 天地图的配置；关闭天地图（内网部署）时 appConfig.tianditu 为 null */
export interface TiandituConfig {
  /** 浏览器端 key，会写在每个瓦片地址里 */
  readonly key: string;
}

// 开关和 key 合成一个值：关闭时不读 key，开启时 key 必须有效（ADR 0031）
function tianditu(enabled: string | undefined, key: string | undefined): TiandituConfig | null {
  if (!flag('VITE_TIANDITU_ENABLED', enabled)) {
    return null;
  }
  return { key: matching('VITE_TIANDITU_KEY', key, TIANDITU_KEY_PATTERN, '不是有效的天地图 key（应为 32 位十六进制）') };
}

/** 三维的地形（ADR 0170）：none 是没有地形，tianditu 是天地图的三维地形服务 */
export type SceneTerrain = 'none' | 'tianditu';

// 天地图的地形要开着天地图：内网没有天地图，写成 tianditu 时启动就报错，不悄悄当成没有地形（ADR 0031）
function sceneTerrain(value: string | undefined, tiandituConfig: TiandituConfig | null): SceneTerrain {
  const name = 'VITE_SCENE_TERRAIN';
  const text = required(name, value);
  if (text === 'none') {
    return text;
  }
  if (text !== 'tianditu') {
    throw new Error(`环境变量 ${name} 只能是 none 或 tianditu，当前是 "${text}"`);
  }
  if (!tiandituConfig) {
    throw new Error(`环境变量 ${name} 是 tianditu，但 VITE_TIANDITU_ENABLED 关着天地图`);
  }
  return text;
}

// 总开关和分项开关都为 true 才生效；总开关关闭时分项开关照样校验，拼错了不等到打开时才发现（ADR 0140）
function preferenceSwitches() {
  const enabled = flag('VITE_PREFERENCES_ENABLED', import.meta.env.VITE_PREFERENCES_ENABLED);
  const item = (name: string, value: string | undefined) => {
    const on = flag(name, value);
    return enabled && on;
  };
  return {
    basemap: item('VITE_PREFERENCE_BASEMAP', import.meta.env.VITE_PREFERENCE_BASEMAP),
    'basemap-labels': item('VITE_PREFERENCE_BASEMAP_LABELS', import.meta.env.VITE_PREFERENCE_BASEMAP_LABELS),
    boundaries: item('VITE_PREFERENCE_BOUNDARIES', import.meta.env.VITE_PREFERENCE_BOUNDARIES),
    'resource-layers': item('VITE_PREFERENCE_RESOURCE_LAYERS', import.meta.env.VITE_PREFERENCE_RESOURCE_LAYERS),
    'resource-symbols': item('VITE_PREFERENCE_RESOURCE_SYMBOLS', import.meta.env.VITE_PREFERENCE_RESOURCE_SYMBOLS),
    'resource-panel': item('VITE_PREFERENCE_RESOURCE_PANEL', import.meta.env.VITE_PREFERENCE_RESOURCE_PANEL),
    'scene-models': item('VITE_PREFERENCE_SCENE_MODELS', import.meta.env.VITE_PREFERENCE_SCENE_MODELS),
    'current-layers': item('VITE_PREFERENCE_CURRENT_LAYERS', import.meta.env.VITE_PREFERENCE_CURRENT_LAYERS)
  };
}

// 图层行内提示（ADR 0167）：总开关和每一类的开关都为 true 才显示；总开关关闭时分项照样校验，拼错了不等到打开时才发现
function layerHintSwitches(): ReadonlySet<LayerHint> {
  const enabled = flag('VITE_LAYER_HINTS_ENABLED', import.meta.env.VITE_LAYER_HINTS_ENABLED);
  const items: Readonly<Record<LayerHint, boolean>> = {
    loading: flag('VITE_LAYER_HINT_LOADING', import.meta.env.VITE_LAYER_HINT_LOADING),
    failed: flag('VITE_LAYER_HINT_FAILED', import.meta.env.VITE_LAYER_HINT_FAILED),
    done: flag('VITE_LAYER_HINT_DONE', import.meta.env.VITE_LAYER_HINT_DONE),
    'config-error': flag('VITE_LAYER_HINT_CONFIG_ERROR', import.meta.env.VITE_LAYER_HINT_CONFIG_ERROR),
    minzoom: flag('VITE_LAYER_HINT_MINZOOM', import.meta.env.VITE_LAYER_HINT_MINZOOM),
    covering: flag('VITE_LAYER_HINT_COVERING', import.meta.env.VITE_LAYER_HINT_COVERING)
  };
  return new Set(LAYER_HINTS.filter(hint => enabled && items[hint]));
}

const tiandituConfig = tianditu(import.meta.env.VITE_TIANDITU_ENABLED, import.meta.env.VITE_TIANDITU_KEY);

/** 校验过的应用配置；自定义环境变量只在这里读取 */
export const appConfig = {
  /** 系统名称 */
  title: required('VITE_APP_TITLE', import.meta.env.VITE_APP_TITLE),
  /** 接口基础地址 */
  apiBaseUrl: required('VITE_API_BASE_URL', import.meta.env.VITE_API_BASE_URL),
  /** 登录密码加密用的 SM2 公钥 */
  loginPublicKey: matching(
    'VITE_LOGIN_PUBLIC_KEY',
    import.meta.env.VITE_LOGIN_PUBLIC_KEY,
    SM2_PUBLIC_KEY_PATTERN,
    '不是有效的 SM2 公钥（应为 04 开头的 130 位十六进制）'
  ),
  /** 天地图；为 null 时不能向天地图发任何请求 */
  tianditu: tiandituConfig,
  /** AI 对话后端的基础地址，与 apiBaseUrl 是两个服务 */
  aiApiBaseUrl: required('VITE_AI_API_BASE_URL', import.meta.env.VITE_AI_API_BASE_URL),
  /** 离开页面后重置：为 true 时不缓存页面，每次进入都是初始状态（ADR 0114）；不影响偏好（ADR 0140） */
  pageStateReset: flag('VITE_PAGE_STATE_RESET', import.meta.env.VITE_PAGE_STATE_RESET),
  /** 各项偏好是否生效，已经合并了总开关；为 false 的不读不写（ADR 0140） */
  preferences: preferenceSwitches(),
  /** 图层行内提示显示哪几类：关掉的在图层行内、状态栏的条目和数据加载的明细里都不显示（ADR 0167） */
  layerHints: layerHintSwitches(),
  /** 二维、三维各用哪种鼠标操作：maplibre 是右键拖旋转和倾斜，cesium 是右键拖缩放、中键拖旋转和倾斜（ADR 0168） */
  mapMouse: Object.freeze({
    '2d': mouseScheme('VITE_MAP_MOUSE_2D', import.meta.env.VITE_MAP_MOUSE_2D),
    '3d': mouseScheme('VITE_MAP_MOUSE_3D', import.meta.env.VITE_MAP_MOUSE_3D)
  }),
  /**
   * 现状底图的二维、三维各自一套已添加的资源（ADR 0169）：为 true 时互相隔离，二维的资源目录不列出三维模型、没有"全部、二维资源、
   * 三维模型"的标签；为 false 时二三维共用一套
   */
  layersPerDimension: flag('VITE_LAYERS_PER_DIMENSION', import.meta.env.VITE_LAYERS_PER_DIMENSION),
  /** 资源的最小显示级别：为 false 时不限制，各级都请求瓦片（ADR 0132） */
  resourceMinZoomEnabled: flag('VITE_RESOURCE_MIN_ZOOM_ENABLED', import.meta.env.VITE_RESOURCE_MIN_ZOOM_ENABLED),
  /**
   * 三维模型贴地（ADR 0170）：为 true 时清单写了地面点的模型整体竖直平移，地面落到引擎的表面上（没有地形时是 0 米，
   * 有地形时是那里的地形高度）；为 false 时按真实高度摆
   */
  sceneGroundClamp: flag('VITE_SCENE_GROUND_CLAMP', import.meta.env.VITE_SCENE_GROUND_CLAMP),
  /** 三维的地形（ADR 0170）：tianditu 要开着天地图；只在三维、不在漫游时显示 */
  sceneTerrain: sceneTerrain(import.meta.env.VITE_SCENE_TERRAIN, tiandituConfig),
  /** 演示的 Mock（只在演示分支，docs/demo/industry-space.md）：为 true 时企业点的接口和瓦片由页面里的 Mock 回答 */
  demoMock: flag('VITE_DEMO_MOCK', import.meta.env.VITE_DEMO_MOCK)
} as const;

/** 偏好的名称：新增偏好先在 preferenceSwitches 登记开关，否则 usePreference 的 name 通不过类型检查 */
export type PreferenceName = keyof typeof appConfig.preferences;
