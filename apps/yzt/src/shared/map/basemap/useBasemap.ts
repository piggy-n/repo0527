import type { StyleGroup, ViewKind } from '@mx/map-core';
import { computed, type ComputedRef, hasInjectionContext, inject, shallowRef } from 'vue';
import type { TiandituConfig } from '../../config/runtime-config';
import type { PreferenceScope } from '../../storage/preference-scope';
import { usePreference } from '../../storage/use-preference';
import {
  restoredBasemapState,
  storedBasemapLabelsSchema,
  storedBasemapSchema,
  storedBasemapTerrainSchema
} from './basemap-preference';
import {
  type BasemapId,
  type BasemapOption,
  basemapOptions,
  type BasemapState,
  type BasemapThumbnail,
  basemapThumbnails,
  createBasemapStyles,
  defaultBasemap,
  initialBasemapState,
  initialLabelsVisible
} from './basemap-style';
import { NO_SERVER_BASEMAPS, SERVER_BASEMAPS, type ServerBasemaps } from './server-basemaps';
import { TIANDITU_CONFIG } from './tianditu-config';

export interface UseBasemapOptions {
  /** 默认注入地图页读取的运行时天地图配置（ADR 0198），没有注入时为 null（不请求天地图）；测试、开发页时传入 */
  readonly tianditu?: TiandituConfig | null;
  /** 这台服务器有的服务器底图（ADR 0165）：默认注入地图页加载时探测的结果，没有注入时（测试、开发页）没有 */
  readonly servers?: ServerBasemaps;
  /** 页面提供时记住上次的底图、透明度、标注和地形（ADR 0042、0146、0193），各有开关；不提供时不读不写 */
  readonly preferences?: PreferenceScope | null;
}

/** 底图的拥有者（ADR 0031）：状态随页面，面板通过 props 拿到它，页面把两个推导函数绑定到分组；函数都是闭包，可以直接取出来传递 */
export interface Basemap {
  /** 可选的底图，按天地图配置和服务器底图的探测结果得出 */
  readonly options: readonly BasemapOption[];
  /** 各种底图的缩略图（面板和底图卡用）；无底图、这个部署没有的底图为 null */
  readonly thumbnails: Readonly<Record<BasemapId, BasemapThumbnail | null>>;
  readonly selected: ComputedRef<BasemapId>;
  /** 当前底图的透明度（0～1），无底图时为 null */
  readonly opacity: ComputedRef<number | null>;
  /** 选择底图；不可用的底图直接抛错 */
  readonly select: (id: BasemapId) => void;
  /**
   * 切换二三维后选默认的底图（ADR 0078 第 2 节、ADR 0165 第 1 节）：三维选影像，二维选二维的默认（公网矢量，
   * 内网有标准时标准、没有时静态）；没有影像时两个方向都不变
   */
  readonly selectForDimension: (kind: ViewKind) => void;
  /** 修改当前底图的透明度；不在 0～1 之间、或者无底图时直接抛错 */
  readonly setOpacity: (value: number) => void;
  /** 标注是否显示：所有底图共用一个，切换底图、二三维时沿用（ADR 0146）；无底图也叠静态底图的地名 */
  readonly labelsVisible: ComputedRef<boolean>;
  readonly setLabelsVisible: (visible: boolean) => void;
  /** 三维的地形开着没有（ADR 0193）：默认开，只在三维里起作用；页面交给画布和点选 */
  readonly terrainVisible: ComputedRef<boolean>;
  readonly setTerrainVisible: (visible: boolean) => void;
  /** 绑定到 basemap 分组 */
  readonly deriveGroup: () => StyleGroup;
  /** 绑定到 basemap-labels 分组 */
  readonly deriveLabelsGroup: () => StyleGroup;
}

/** 创建底图的拥有者，在页面的 setup 中调用；先用默认值，存下的偏好读到后替换一次（ADR 0042 第 5 节） */
export function useBasemap({
  tianditu = injectedTiandituConfig(),
  servers = injectedServerBasemaps(),
  preferences
}: UseBasemapOptions = {}): Basemap {
  const options = basemapOptions(tianditu, servers);
  const thumbnails = basemapThumbnails(tianditu, servers);
  const styles = createBasemapStyles(tianditu, servers);
  const available = (id: BasemapId) => options.some(option => option.id === id);
  // 二维的默认底图：进入页面、三维切回二维时都是它
  const default2d = defaultBasemap(tianditu, servers);
  // 状态不可变，变化时整体替换；推导只依赖它
  const state = shallowRef<BasemapState>(initialBasemapState(tianditu, servers));
  // 用户自己选的底图：偏好只存它，切换二三维时自动换的底图不写进去（ADR 0114），否则重新进入页面时二维也是影像
  const chosen = shallowRef<BasemapId>(state.value.selected);
  // 和底图的状态分开：两项偏好各读各的，一项恢复时不能让另一项以为用户已经操作过
  const labels = shallowRef(initialLabelsVisible(tianditu));
  const terrain = shallowRef(true);

  if (preferences) {
    usePreference(preferences, {
      name: 'basemap',
      // 版本 1 里内网只能存"无底图"，不算用户的选择，不能盖住默认的静态底图（ADR 0133）
      version: 2,
      schema: storedBasemapSchema,
      snapshot: () => ({ ...state.value, selected: chosen.value }),
      restore: stored => {
        if (stored) {
          state.value = restoredBasemapState(stored, state.value, options);
          chosen.value = state.value.selected;
        }
      }
    });
    usePreference(preferences, {
      name: 'basemap-labels',
      version: 1,
      schema: storedBasemapLabelsSchema,
      snapshot: () => labels.value,
      restore: stored => {
        if (stored !== null) {
          labels.value = stored;
        }
      }
    });
    usePreference(preferences, {
      name: 'basemap-terrain',
      version: 1,
      schema: storedBasemapTerrainSchema,
      snapshot: () => terrain.value,
      restore: stored => {
        if (stored !== null) {
          terrain.value = stored;
        }
      }
    });
  }

  const selected = computed(() => state.value.selected);
  const opacity = computed(() => {
    const current = state.value;
    return current.selected === 'none' ? null : current.opacity[current.selected];
  });

  // 不合法的调用是编程错误：界面只提供可用的操作。在操作里抛错，不进入推导和 computed
  const select = (id: BasemapId) => {
    if (!available(id)) {
      throw new Error(`底图 ${id} 不可用`);
    }
    chosen.value = id;
    if (id !== state.value.selected) {
      state.value = { ...state.value, selected: id };
    }
  };

  // 只换显示的底图，不算用户的选择；没有影像的部署上一直是用户选的（ADR 0133、0165）
  const selectForDimension = (kind: ViewKind) => {
    if (!available('imagery')) {
      return;
    }
    const id = kind === '3d' ? 'imagery' : default2d;
    if (id !== state.value.selected) {
      state.value = { ...state.value, selected: id };
    }
  };

  const setOpacity = (value: number) => {
    const current = state.value;
    if (current.selected === 'none') {
      throw new Error('无底图时没有透明度');
    }
    if (!(Number.isFinite(value) && value >= 0 && value <= 1)) {
      throw new RangeError(`底图的透明度应在 0～1 之间，收到 ${value}`);
    }
    // 滑块拖动时会重复给出相同的值，不替换状态就不会重新推导
    if (value !== current.opacity[current.selected]) {
      state.value = { ...current, opacity: { ...current.opacity, [current.selected]: value } };
    }
  };

  return {
    options,
    thumbnails,
    selected,
    opacity,
    select,
    selectForDimension,
    setOpacity,
    labelsVisible: computed(() => labels.value),
    setLabelsVisible: visible => {
      labels.value = visible;
    },
    terrainVisible: computed(() => terrain.value),
    setTerrainVisible: visible => {
      terrain.value = visible;
    },
    deriveGroup: () => styles.basemapGroup(state.value),
    deriveLabelsGroup: () => styles.labelsGroup(state.value, labels.value)
  };
}

// 地图页由 app 提供运行时配置和探测结果；在组件外（测试的 effectScope）调用时没有注入上下文，不调 inject，免得 Vue 警告
function injectedTiandituConfig(): TiandituConfig | null {
  return hasInjectionContext() ? inject(TIANDITU_CONFIG, null) : null;
}

function injectedServerBasemaps(): ServerBasemaps {
  return hasInjectionContext() ? inject(SERVER_BASEMAPS, NO_SERVER_BASEMAPS) : NO_SERVER_BASEMAPS;
}
