import type { FitBoundsOptions, StyleGroup } from '@mx/map-core';
import type { MapContext } from '@mx/map-vue';
import { LatestController } from '@mx/utils';
import { computed, type ComputedRef, getCurrentScope, onScopeDispose, type ShallowRef, shallowReadonly, shallowRef } from 'vue';
import { resolveRegionBoundaryLoader, useRegionCatalogQuery } from './queries';
import type { Region, RegionCatalog } from './region-catalog';
import type { RegionBoundary, RegionBoundaryLoader } from './region-geometry';
import { regionGroup } from './region-style';

/** 选中区划的边界：全省没有边界；加载失败时记下原因，可以重试 */
export type RegionBoundaryStatus =
  | { readonly kind: 'none' }
  /** previous 是换选之前加载好的边界，加载期间沿用它（从全省、失败开始时为 null） */
  | { readonly kind: 'loading'; readonly previous: RegionBoundary | null }
  | { readonly kind: 'ready'; readonly boundary: RegionBoundary }
  | { readonly kind: 'failed'; readonly error: unknown };

export interface RegionLocateState {
  /** 选中的市或区县；null 是全省 */
  readonly selected: Region | null;
  readonly boundary: RegionBoundaryStatus;
}

/** 区划定位的拥有者（ADR 0036）：页面绑定 region 分组，面板通过 props 拿到它 */
export interface RegionLocate {
  readonly state: Readonly<ShallowRef<RegionLocateState>>;
  /** 区划目录（来自轻量目录接口，加载中或失败时为 null） */
  readonly catalog: ComputedRef<RegionCatalog | null>;
  readonly catalogStatus: ComputedRef<'loading' | 'ready' | 'failed'>;
  /** 目录加载失败后重试 */
  readonly retryCatalog: () => void;
  /** 选择市或区县并定位；null 回到全省。选的就是当前的区划时什么也不做，不认识的代码抛错 */
  readonly select: (code: string | null) => void;
  /** 边界加载失败后重新加载；其他时候什么也不做 */
  readonly retry: () => void;
  /** 绑定到 region 分组 */
  readonly deriveGroup: () => StyleGroup;
}

export interface RegionLocateOptions {
  /** 从市或区县回到全省时调用，现状底图传入 useDefaultView 的 goToDefaultView */
  readonly goToDefaultView: () => void;
  /** 默认在有查询缓存时走区划几何接口，脱离插件环境沿用本地共享加载器；测试时注入 */
  readonly loader?: Pick<RegionBoundaryLoader, 'load'>;
  /** 测试时注入固定目录；默认通过轻量目录接口加载 */
  readonly catalog?: RegionCatalog;
}

// 与旧项目一致；四边的留白由登记的悬浮元素决定（ADR 0029），俯角归零（ADR 0036 第 3 条）
const FIT_OPTIONS: FitBoundsOptions = { duration: 1100, maxZoom: 14.5, pitch: 0 };

const NONE: RegionLocateState = Object.freeze({ selected: null, boundary: Object.freeze({ kind: 'none' }) });

/**
 * 生效的边界：选中市或区县、边界加载成功时是它；区划轮廓、裁剪的遮罩和查询范围都用它（ADR 0051 第 1 节）。
 * 从一个区划换到另一个时，新边界加载期间仍是上一个：不先撤掉遮罩、闪出全部区划（2026-10-16 用户发现）
 */
export function readyBoundary({ boundary }: RegionLocateState): RegionBoundary | null {
  if (boundary.kind === 'ready') {
    return boundary.boundary;
  }
  return boundary.kind === 'loading' ? boundary.previous : null;
}

/**
 * 面板上点击一个区划后要选择的代码（同旧项目）：再点已选中的区县回到所在的市；
 * 选中市或它的区县时这个市都算选中，再点它回到全省
 */
export function nextRegionSelection(selected: Region | null, clicked: Region): string | null {
  if (clicked.level === 'city') {
    return selected?.cityCode === clicked.code ? null : clicked.code;
  }
  return selected?.code === clicked.code ? clicked.cityCode : clicked.code;
}

/** 创建区划定位的拥有者，在 provideMap 所在组件的 setup 中调用；作用域销毁后晚到的结果不写入、不定位 */
export function useRegionLocate(
  map: Pick<MapContext, 'beginCameraOperation'>,
  options: RegionLocateOptions
): RegionLocate {
  if (!getCurrentScope()) {
    throw new Error('useRegionLocate 只能在组件的 setup 或 effectScope 中调用');
  }
  const loader = options.loader ?? resolveRegionBoundaryLoader();
  const catalogQuery = options.catalog ? null : useRegionCatalogQuery();
  const catalog = computed(() => options.catalog ?? catalogQuery?.catalog.value ?? null);
  const catalogStatus = computed((): 'loading' | 'ready' | 'failed' =>
    options.catalog ? 'ready' : (catalogQuery?.status.value ?? 'loading')
  );
  const retryCatalog = () => {
    catalogQuery?.retry();
  };
  const state = shallowRef<RegionLocateState>(NONE);
  // 每次选择一个信号：换选、回到全省、作用域销毁时中止，晚到的结果不写入状态
  const selections = new LatestController();

  const locate = async (region: Region, signal: AbortSignal) => {
    // 选择区划是一次相机操作，之前没完成的定位作废；之后又有了新的操作（拖动、缩放、默认视角、坐标定位）时，
    // 边界到位后只高亮，不覆盖当前视角（ADR 0038）
    const operation = map.beginCameraOperation();
    state.value = { selected: region, boundary: { kind: 'loading', previous: readyBoundary(state.value) } };
    let boundary: RegionBoundary;
    try {
      boundary = await loader.load(region);
    } catch (error) {
      if (!signal.aborted) {
        state.value = { selected: region, boundary: { kind: 'failed', error } };
      }
      return;
    }
    if (signal.aborted) {
      return;
    }
    state.value = { selected: region, boundary: { kind: 'ready', boundary } };
    // 视图没就绪时等到就绪再定位；有了新的相机操作时不定位，高亮照常显示（ADR 0039）
    operation.run(camera => camera.fitBounds(boundary.bounds, FIT_OPTIONS));
  };

  const select = (code: string | null) => {
    const region = code === null ? null : catalog.value?.find(code);
    if (region === undefined) {
      throw new Error(`区划目录里没有 ${code}`);
    }
    const previous = state.value.selected;
    if (region?.code === previous?.code) {
      return;
    }
    const signal = selections.next();
    if (region) {
      void locate(region, signal);
      return;
    }
    state.value = NONE;
    options.goToDefaultView();
  };

  const retry = () => {
    const { selected, boundary } = state.value;
    if (selected && boundary.kind === 'failed') {
      void locate(selected, selections.next());
    }
  };

  onScopeDispose(() => selections[Symbol.dispose]());

  return {
    state: shallowReadonly(state),
    catalog,
    catalogStatus,
    retryCatalog,
    select,
    retry,
    deriveGroup: () => regionGroup(readyBoundary(state.value))
  };
}
