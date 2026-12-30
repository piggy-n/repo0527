import { useQueryClient } from '@tanstack/vue-query';
import type { Feature, Geometry } from 'geojson';
import type { FitBoundsOptions, StyleGroup } from '@mx/map-core';
import type { CameraOperation, MapContext } from '@mx/map-vue';
import {
  computed,
  type ComputedRef,
  getCurrentScope,
  nextTick,
  onScopeDispose,
  type ShallowRef,
  shallowReadonly,
  shallowRef,
  watch
} from 'vue';
import { type FeatureDetail, isFeatureGuid } from '@/shared/map/feature-detail/api';
import { featureBounds } from '@/shared/map/feature-detail/fields';
import { featureHighlightGroup, SELECTION_GROUP } from '@/shared/map/feature-detail/highlight';
import { featureDetailKey, type FeatureKey, useFeatureDetailQuery } from '@/shared/map/feature-detail/queries';
import type { ResultRecord } from '../api';

// 定位最多放大到 17 级，四边自动避让已登记的悬浮元素（同现状底图 ADR 0047 第 5 节）
const FIT_OPTIONS: FitBoundsOptions = { maxZoom: 17 };

// 等详情卡片渲染并登记右侧避让后再执行飞行定位，保证居中避开左侧面板、底部表格与右侧详情卡
function fitAfterMount(operation: CameraOperation, geometry: Geometry): void {
  const bounds = featureBounds(geometry);
  void nextTick(() => {
    if (!operation.signal.aborted) {
      operation.run(control => control.fitBounds(bounds, FIT_OPTIONS));
    }
  });
}

/** 从查询结果表中定位选中的要素 */
export interface LocatedFeature {
  /** 图层表名（资源代码_年份），用于调用 attr/byId 与 scope/geojson */
  readonly layerCode: string;
  /** 资源代码 */
  readonly resourceCode: string;
  /** 资源名称（详情副标题展示） */
  readonly resourceName: string;
  /** 年份（详情副标题展示） */
  readonly year: number;
  /** 32 位要素主键 */
  readonly guid: string;
  /** 表格行记录（详情加载完成前用于展示标题） */
  readonly record: Readonly<ResultRecord>;
}

/** 要素详情的加载状态 */
export type ResultDetailStatus =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly detail: FeatureDetail }
  | { readonly kind: 'failed'; readonly error: unknown };

/** 结果行定位与地图点选详情的拥有者：管理选中要素、attr/byId + 完整几何加载、飞行定位与静态稳定高亮 */
export interface ResultFeatureDetail {
  readonly selected: Readonly<ShallowRef<LocatedFeature | null>>;
  readonly status: ComputedRef<ResultDetailStatus | null>;
  /** 选中并定位到指定行要素：拉取详情与完整几何，就绪后飞行并稳定高亮；guid 不合法时抛错 */
  readonly locate: (target: LocatedFeature) => void;
  /** 地图点选查看指定要素：拉取详情与完整几何，就绪后稳定高亮、不自动缩放飞行；guid 不合法时抛错 */
  readonly inspect: (target: LocatedFeature) => void;
  /** 重新定位到当前选中的要素；尚未拿到完整几何时什么也不做 */
  readonly relocate: () => void;
  /** 详情加载失败时重试，并在成功后按原触发方式处理（定位飞行、点选保持视角） */
  readonly retry: () => void;
  /** 关闭详情卡片并清除地图高亮 */
  readonly close: () => void;
  /** 绑定到 selection 分组 */
  readonly deriveGroup: () => StyleGroup;
}

export function useResultFeatureDetail(
  map: Pick<MapContext, 'beginCameraOperation' | 'select'>
): ResultFeatureDetail {
  if (!getCurrentScope()) {
    throw new Error('useResultFeatureDetail 只能在组件的 setup 或 effectScope 中调用');
  }

  const queryClient = useQueryClient();
  const selected = shallowRef<LocatedFeature | null>(null);
  let pendingLocate: CameraOperation | null = null;
  let lastFly = true;

  const detailKey = computed((): FeatureKey | null => {
    const current = selected.value;
    return current ? { layerCode: current.layerCode, guid: current.guid } : null;
  });

  const query = useFeatureDetailQuery(detailKey);

  const status = computed((): ResultDetailStatus | null => {
    const key = detailKey.value;
    if (!key) {
      return null;
    }
    // 换了要素后 query.data 要到下一轮调度才切过来，按 feature 核对归属
    const entry = query.data.value;
    if (entry?.feature.layerCode === key.layerCode && entry.feature.guid === key.guid) {
      return { kind: 'ready', detail: entry.detail };
    }
    return query.isError.value ? { kind: 'failed', error: query.error.value } : { kind: 'loading' };
  });

  const selectedFeature = computed((): Feature | null => {
    const current = status.value;
    return current?.kind === 'ready' ? { type: 'Feature', properties: {}, geometry: current.detail.geometry } : null;
  });

  watch(selected, current => {
    map.select(current ? [{ sourceId: SELECTION_GROUP, featureId: current.guid }] : []);
  });

  watch(status, current => {
    const operation = pendingLocate;
    if (!operation || current?.kind === 'loading') {
      return;
    }
    pendingLocate = null;
    if (current?.kind === 'ready') {
      fitAfterMount(operation, current.detail.geometry);
    }
  });

  onScopeDispose(() => {
    pendingLocate = null;
  });

  const selectTarget = (target: LocatedFeature, fly: boolean) => {
    const rawGuid: unknown = target.guid;
    if (!isFeatureGuid(rawGuid)) {
      throw new Error(`要素主键格式不对：${target.guid}`);
    }
    lastFly = fly;
    const operation = fly ? map.beginCameraOperation() : null;
    const current = selected.value;
    const same = current !== null && current.layerCode === target.layerCode && current.guid === target.guid;
    if (same) {
      selected.value = target;
      const currentStatus = status.value;
      if (currentStatus?.kind === 'ready') {
        pendingLocate = null;
        if (operation) {
          fitAfterMount(operation, currentStatus.detail.geometry);
        }
        return;
      }
      pendingLocate = operation;
      if (currentStatus?.kind === 'failed') {
        void query.refetch();
      }
      return;
    }
    pendingLocate = operation;
    selected.value = target;
  };

  const locate = (target: LocatedFeature) => selectTarget(target, true);
  const inspect = (target: LocatedFeature) => selectTarget(target, false);

  const relocate = () => {
    const current = status.value;
    if (current?.kind !== 'ready') {
      return;
    }
    fitAfterMount(map.beginCameraOperation(), current.detail.geometry);
  };

  const retry = () => {
    if (!selected.value) {
      return;
    }
    pendingLocate = lastFly ? map.beginCameraOperation() : null;
    void query.refetch();
  };

  const close = () => {
    const current = selected.value;
    if (current) {
      void queryClient.cancelQueries(
        { queryKey: featureDetailKey(current.layerCode, current.guid), exact: true },
        { revert: true }
      );
    }
    pendingLocate = null;
    selected.value = null;
  };

  return {
    selected: shallowReadonly(selected),
    status,
    locate,
    inspect,
    relocate,
    retry,
    close,
    deriveGroup: () => featureHighlightGroup(selectedFeature.value, false)
  };
}
