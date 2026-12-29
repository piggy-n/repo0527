import type { MapInputEvent, MapPointerEvent, MapTool, ToolView } from '@mx/map-core';
import type { MapContext } from '@mx/map-vue';
import {
  computed,
  type ComputedRef,
  getCurrentScope,
  type ShallowRef,
  shallowReadonly,
  shallowRef,
  watch
} from 'vue';
import { FEATURE_PICK_TOOL } from '@/shared/map/toolbar/toolbar-items';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { type PickedQueryFeature, pickQueryResults, queryPickTargets } from '../query-pick';
import type { QueryResults } from './useQueryResults';
import type { ResultFeatureDetail } from './useResultFeatureDetail';

/** 一次地图点选命中多个重叠要素时的候选列表 */
export interface QueryPickList {
  /** 列表身份：每次新点选递增，用于把滚动位置重置到顶部 */
  readonly id: number;
  readonly items: readonly PickedQueryFeature[];
}

export interface QueryFeaturePickOptions {
  readonly map: Pick<MapContext, 'activeTool' | 'releaseTool'>;
  readonly results: Pick<QueryResults, 'runs' | 'active' | 'page' | 'revision'>;
  readonly detail: Pick<ResultFeatureDetail, 'selected' | 'inspect' | 'close'>;
  readonly resourceOf: (code: string) => Resource | undefined;
}

/** 数据查询结果点选的拥有者：仅在存在查询结果且切入点选工具时拾取结果层，支持单要素直达详情与多要素候选列表 */
export interface QueryFeaturePick {
  /** 是否有查询结果可供点选 */
  readonly enabled: ComputedRef<boolean>;
  /** 当前是否处于点选模式 */
  readonly active: ComputedRef<boolean>;
  /** 当前正在展示的候选列表（选中单要素进入详情后为 null；点「返回列表」恢复） */
  readonly candidates: ComputedRef<QueryPickList | null>;
  /** 当前详情是否来自候选列表（为 true 时显示「返回列表」） */
  readonly canGoBack: ComputedRef<boolean>;
  /** 每次地图点选命中时递增，页面据此展开详情卡并切换窄屏焦点 */
  readonly revision: Readonly<ShallowRef<number>>;
  /** 交给 map.registerTools */
  readonly tools: Readonly<Record<typeof FEATURE_PICK_TOOL, MapTool>>;
  /** 从候选列表选定一条要素进入详情（不自动缩放飞行，仅高亮闪烁） */
  readonly choose: (item: PickedQueryFeature) => void;
  /** 从详情返回候选列表并清除单要素高亮 */
  readonly back: () => void;
  /** 清除候选列表（表格主动定位时调用，避免残留「返回列表」） */
  readonly clearList: () => void;
  /** 关闭候选列表与当前要素详情 */
  readonly close: () => void;
}

export function useQueryFeaturePick({
  map,
  results,
  detail,
  resourceOf
}: QueryFeaturePickOptions): QueryFeaturePick {
  if (!getCurrentScope()) {
    throw new Error('useQueryFeaturePick 只能在组件的 setup 或 effectScope 中调用');
  }

  let nextListId = 1;
  // 保留最近一次多命中列表：viewing 为 true 时显示列表，为 false 时显示选中的详情并允许返回
  const storedList = shallowRef<QueryPickList | null>(null);
  const viewingList = shallowRef(false);
  const revision = shallowRef(0);

  const enabled = computed(() => results.runs.value.length > 0);
  const active = computed(() => enabled.value && map.activeTool.value === FEATURE_PICK_TOOL);
  const candidates = computed(() => (viewingList.value ? storedList.value : null));
  const canGoBack = computed(() => !viewingList.value && storedList.value !== null && detail.selected.value !== null);

  const clearList = () => {
    storedList.value = null;
    viewingList.value = false;
  };

  const close = () => {
    clearList();
    detail.close();
  };

  const recordOf = (layerCode: string, guid: string) => {
    if (results.active.value?.key !== layerCode) {
      return undefined;
    }
    return results.page.value?.list.find(row => row.guid === guid);
  };

  const handleClick = (event: MapPointerEvent, view: ToolView): boolean => {
    if (event.button !== 0 || event.clickCount !== 1 || !enabled.value) {
      return false;
    }
    const targets = queryPickTargets(results.runs.value, results.active.value?.key ?? null, resourceOf);
    const hits = pickQueryResults(event.point, view, targets, recordOf);
    // 点在空白处保持现状不误关详情（确认 4.A）
    if (hits.length === 0) {
      return true;
    }
    revision.value += 1;
    if (hits.length === 1) {
      const [only] = hits;
      clearList();
      if (only) {
        detail.inspect(only);
      }
      return true;
    }
    detail.close();
    storedList.value = { id: nextListId++, items: hits };
    viewingList.value = true;
    return true;
  };

  const handleInput = (event: MapInputEvent, view: ToolView): boolean => {
    if (event.type === 'click') {
      return handleClick(event, view);
    }
    if (event.type === 'key' && event.key === 'Escape') {
      if (detail.selected.value !== null || storedList.value !== null) {
        close();
      } else {
        map.releaseTool(FEATURE_PICK_TOOL);
      }
      return true;
    }
    return false;
  };

  // 常驻模式、十字光标，保留拖动平移与缩放手势方便浏览结果图斑；退出工具不误关已打开的详情
  const pickTool: MapTool = {
    persistent: true,
    cursor: 'crosshair',
    handleInput
  };

  const choose = (item: PickedQueryFeature) => {
    const current = storedList.value;
    if (!viewingList.value || !current || !current.items.includes(item)) {
      throw new Error('只能选择当前候选列表里的要素');
    }
    viewingList.value = false;
    detail.inspect(item);
  };

  const back = () => {
    if (!canGoBack.value) {
      return;
    }
    viewingList.value = true;
    detail.close();
  };

  // 新提交查询时清空旧候选列表；结果全部清空时同步退出点选工具
  watch(results.revision, () => {
    clearList();
  });

  watch(results.runs, runs => {
    if (runs.length === 0) {
      clearList();
      map.releaseTool(FEATURE_PICK_TOOL);
      return;
    }
    const current = storedList.value;
    if (!current) {
      return;
    }
    const alive = new Set(runs.map(run => run.key));
    const kept = current.items.filter(item => alive.has(item.layerCode));
    if (kept.length === 0) {
      clearList();
    } else if (kept.length !== current.items.length) {
      storedList.value = { id: current.id, items: kept };
    }
  });

  // 详情从外部关闭（如点击 ×）时一并清理非展示中的历史候选列表
  watch(detail.selected, selected => {
    if (selected === null && !viewingList.value) {
      storedList.value = null;
    }
  });

  return {
    enabled,
    active,
    candidates,
    canGoBack,
    revision: shallowReadonly(revision),
    tools: { [FEATURE_PICK_TOOL]: pickTool },
    choose,
    back,
    clearList,
    close
  };
}
