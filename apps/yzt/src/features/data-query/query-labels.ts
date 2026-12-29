import type { StyleGroup } from '@mx/map-core';
import {
  buildEmphasisLabelLayer,
  buildSymbolLabelLayer,
  codeDefaultLabel,
  LABEL_GEOMETRY_FILTERS,
  LABEL_GEOMETRY_ORDER,
  type LabelOverride,
  resolveLabel,
  SELECTION_LABELS_GROUP,
  type SymbolLabelTarget
} from '@/shared/map/label/label-layers';
import type { LabelColorField } from '@/shared/map/label-style';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { labelFieldsOf } from '@/shared/resource-catalog/label-fields';
import type { LayerRun } from './composables/useQueryResults';
import type { QueryLayerEntry } from './query-layers';
import { PREVIEW_GROUP, RESULT_GROUP } from './result-layers';

export { SELECTION_LABELS_GROUP };

/** 数据查询图层标注的分组：画在查询结果、高亮和绘制范围之上 */
export const QUERY_LABELS_GROUP = 'query-labels';

const EMPTY_GROUP: StyleGroup = Object.freeze({ sources: Object.freeze({}), layers: Object.freeze([]) });

/** 单个查询对象的会话内标注状态 */
export interface QueryLabelEntry {
  readonly labeled: boolean;
  readonly override: LabelOverride;
}

/** 查询对象的标注状态表，键为查询对象表名（资源代码_年份） */
export type QueryLabelsState = ReadonlyMap<string, QueryLabelEntry>;

/** 取色器拖动时的临时预览颜色 */
export type QueryLabelPreview = Partial<Record<LabelColorField, string>>;

/** 行尾标注入口的可用状态与简短提示 */
export type QueryLabelAvailability =
  | { readonly kind: 'available'; readonly labeled: boolean; readonly tip: string }
  | { readonly kind: 'paused'; readonly labeled: boolean; readonly tip: string }
  | { readonly kind: 'unavailable'; readonly tip: string };

/** 判定查询对象当前是否允许设置和显示标注（一期仅支持预览与属性查询 MVT） */
export function queryLabelAvailability(
  entry: Pick<QueryLayerEntry, 'code' | 'checked'>,
  resource: Resource | undefined,
  run: Pick<LayerRun, 'request'> | undefined,
  labelEntry: QueryLabelEntry | undefined
): QueryLabelAvailability {
  if (!resource || labelFieldsOf(entry.code).length === 0) {
    return { kind: 'unavailable', tip: '没有可标注的字段' };
  }
  if (!entry.checked) {
    return { kind: 'unavailable', tip: '勾选后可设置标注' };
  }
  const labeled = labelEntry?.labeled === true;
  if (run !== undefined && run.request.kind !== 'attribute') {
    return { kind: 'paused', labeled, tip: '空间查询结果暂不支持标注' };
  }
  return { kind: 'available', labeled, tip: labeled ? '标注（已开启）' : '标注' };
}

/** 数据查询标注图层推导用的目标项 */
export interface QueryLabelTarget extends SymbolLabelTarget {
  /** 查询对象表名（资源代码_年份） */
  readonly key: string;
}

/** 正在详情卡中定位查看的要素（用于渲染加强标注） */
export interface QueryLabelEmphasis {
  readonly key: string;
  readonly guid: string;
}

export interface QueryLabelsInput {
  readonly entries: readonly QueryLayerEntry[];
  readonly runs: readonly LayerRun[];
  readonly currentKey: string | null;
  readonly resourceOf: (code: string) => Resource | undefined;
  readonly labels: QueryLabelsState;
  readonly previews?: ReadonlyMap<string, QueryLabelPreview>;
  /** 切到智能问数时为 false，隐藏条件查询对象的标注 */
  readonly active?: boolean;
}

// 预览圆点半径 4 + 描边 1；结果圆点非当前 5 + 2、当前 6 + 2，同 result-layers.ts
const PREVIEW_POINT_REACH = 5;
const RESULT_POINT_REACH = 7;
const CURRENT_RESULT_POINT_REACH = 8;

const pointExtent = (pixels: number) => ({ up: pixels, down: pixels, side: pixels });

/**
 * 推导当前应渲染的标注目标（从下到上排，当前对象放最上）：
 * 未查询对象绑定 query-preview 数据源；属性查询结果绑定 query-result 数据源；空间查询结果跳过
 */
export function queryLabelTargets({
  entries,
  runs,
  currentKey,
  resourceOf,
  labels,
  previews,
  active = true
}: QueryLabelsInput): QueryLabelTarget[] {
  if (!active) {
    return [];
  }
  const runByKey = new Map(runs.map(run => [run.key, run]));
  const bottomUp = entries.toReversed();
  const ordered = [
    ...bottomUp.filter(entry => entry.key !== currentKey),
    ...bottomUp.filter(entry => entry.key === currentKey)
  ];
  const targets: QueryLabelTarget[] = [];
  for (const entry of ordered) {
    if (!entry.checked) {
      continue;
    }
    const labelState = labels.get(entry.key);
    if (!labelState?.labeled) {
      continue;
    }
    const resource = resourceOf(entry.code);
    const defaults = resource ? codeDefaultLabel(resource) : null;
    if (!resource || !defaults) {
      continue;
    }
    const run = runByKey.get(entry.key);
    if (run !== undefined && run.request.kind !== 'attribute') {
      continue;
    }
    const source = run ? `${RESULT_GROUP}-${entry.key}` : `${PREVIEW_GROUP}-${entry.key}`;
    const preview = previews?.get(entry.key);
    const override: LabelOverride = preview ? { ...labelState.override, ...preview } : labelState.override;
    const label = resolveLabel(resource, defaults, override);
    const isCurrent = entry.key === currentKey;
    const reachPx = run ? (isCurrent ? CURRENT_RESULT_POINT_REACH : RESULT_POINT_REACH) : PREVIEW_POINT_REACH;
    targets.push({
      key: entry.key,
      geometry: resource.geometry,
      source,
      sourceLayer: entry.key,
      filter: LABEL_GEOMETRY_FILTERS[resource.geometry],
      minzoom: resource.minzoom,
      label,
      reach: resource.geometry === 'circle' ? pointExtent(reachPx) : null,
      opacity: 1
    });
  }
  return targets;
}

/**
 * query-labels 分组：按几何碰撞优先级（点 > 线 > 面）排序，同几何按从下到上、当前对象最上；
 * 仅引用预览或结果分组的矢量数据源，没有自己的数据源
 */
export function queryLabelsGroup(
  targets: readonly QueryLabelTarget[],
  emphasis: QueryLabelEmphasis | null = null
): StyleGroup {
  if (targets.length === 0) {
    return EMPTY_GROUP;
  }
  const layers = LABEL_GEOMETRY_ORDER.flatMap(geometry =>
    targets
      .filter(target => target.geometry === geometry)
      .map(target =>
        buildSymbolLabelLayer(
          `${QUERY_LABELS_GROUP}-${target.key}`,
          target,
          emphasis?.key === target.key ? emphasis.guid : null
        )
      )
  );
  return { sources: {}, layers };
}

/** selection-labels 分组：结果定位详情中正在查看要素的加强标注（仅所属图层开启标注时显示） */
export function querySelectionLabelsGroup(
  targets: readonly QueryLabelTarget[],
  emphasis: QueryLabelEmphasis | null
): StyleGroup {
  if (!emphasis) {
    return EMPTY_GROUP;
  }
  const target = targets.find(item => item.key === emphasis.key);
  if (!target) {
    return EMPTY_GROUP;
  }
  return {
    sources: {},
    layers: [buildEmphasisLabelLayer(`${SELECTION_LABELS_GROUP}-${target.key}`, target, emphasis.guid)]
  };
}
