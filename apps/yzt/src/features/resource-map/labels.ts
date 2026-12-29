import type { SymbolLayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { StyleGroup } from '@mx/map-core';
import {
  buildEmphasisLabelLayer,
  buildSymbolLabelLayer,
  LABEL_GEOMETRY_ORDER,
  type PointReachStop,
  SELECTION_LABELS_GROUP,
  type SymbolLabelTarget
} from '@/shared/map/label/label-layers';
import { type PointShape, shapeReach } from './point-shapes';
import { sizeStops, type SymbolSize } from './symbols';

export {
  codeDefaultLabel,
  compactLabel,
  LABEL_KEYS,
  LABEL_PLACEHOLDER,
  LABEL_PLACEMENT_NAMES,
  LABEL_PLACEMENTS,
  type LabelField,
  type LabelOverride,
  type LabelPlacement,
  labelText,
  nextLabelOverride,
  PLACEMENTS_OF,
  type PointReachStop,
  type ResourceLabel,
  resolveLabel,
  SELECTION_LABELS_GROUP
} from '@/shared/map/label/label-layers';

// 资源的标注（ADR 0160）：公共模型与图层构建已抽至 shared/map/label/label-layers，
// 本模块保留现状底图分组名、点符号避让曲线（pointReach）与分组推导

/** 资源标注的分组：在 selection 和 region-clip 之间，三维里画在模型上面，区划外被遮罩盖住 */
export const RESOURCE_LABELS_GROUP = 'resource-labels';

/** 点图层里的一种符号：形状、大小和描边 */
export interface PointLook {
  readonly shape: PointShape;
  readonly size: SymbolSize;
  readonly strokeWidth: number;
}

/** 点资源用到的符号在各级伸出多远：各类取最大，断点同点的大小曲线 */
export function pointReach(looks: readonly PointLook[]): readonly PointReachStop[] {
  const zooms = sizeStops('circle', 'M').map(([zoom]) => zoom);
  return zooms.map((zoom, index) => {
    const extents = looks.map(({ shape, size, strokeWidth }) => {
      const radius = sizeStops('circle', size)[index]?.[1] ?? 0;
      const reach = shapeReach(shape);
      return {
        up: reach.up * radius + strokeWidth,
        down: reach.down * radius + strokeWidth,
        side: reach.side * radius + strokeWidth
      };
    });
    return {
      zoom,
      up: Math.max(0, ...extents.map(extent => extent.up)),
      down: Math.max(0, ...extents.map(extent => extent.down)),
      side: Math.max(0, ...extents.map(extent => extent.side))
    };
  });
}

/** 推导一个资源的标注图层要用的：数据源、瓦片图层名、几何过滤和级别来自资源，样式来自标注 */
export interface LabelTarget extends SymbolLabelTarget {
  readonly code: string;
  /** 标注所属年份（用于按年份核对加强标注与卷帘分侧） */
  readonly year?: number;
  readonly reach: readonly PointReachStop[] | null;
}

/** 资源的标注图层 ID */
export function resourceLabelLayerId(code: string): string {
  return `${RESOURCE_LABELS_GROUP}-${code}`;
}

/** 标注图层（资源的和加强的）：点到文字时这个要素也是点选的候选，框选的估数不算它们 */
export function isLabelLayer(layerId: string): boolean {
  return layerId.startsWith(`${RESOURCE_LABELS_GROUP}-`) || layerId.startsWith(`${SELECTION_LABELS_GROUP}-`);
}

/**
 * 资源的标注图层：和资源共用数据源，文字的透明度跟着图层（SDF 低于 10% 不画，同点）。
 * hidden 是正在加强标注的要素的 guid，这里滤掉它，和加强标注同一轮提交
 */
export function resourceLabelLayer(target: LabelTarget, hidden: string | null = null): SymbolLayerSpecification {
  return buildSymbolLabelLayer(resourceLabelLayerId(target.code), target, hidden);
}

/**
 * 查询详情里正在看的要素的加强标注（ADR 0160）：和资源的标注同样的字段、放置和级别，压在所有标注上面、始终显示，
 * 文字不跟着图层的透明度；不加倾斜（普惠体没有斜体）
 */
export function emphasisLabelLayer(target: LabelTarget, guid: string): SymbolLayerSpecification {
  return buildEmphasisLabelLayer(`${SELECTION_LABELS_GROUP}-${target.code}`, target, guid);
}

/** 正在加强标注的要素：资源、年份和 guid */
export interface LabelEmphasis {
  readonly code: string;
  readonly year?: number;
  readonly guid: string;
}

/**
 * resource-labels 分组：targets 是开着标注的资源，按面板从上到下；emphasis 所在资源的标注滤掉这个要素。
 * 只引用资源分组的数据源，没有自己的数据源
 */
export function labelsGroupOf(targets: readonly LabelTarget[], emphasis: LabelEmphasis | null): StyleGroup {
  const bottomUp = targets.toReversed();
  const layers = LABEL_GEOMETRY_ORDER.flatMap(geometry =>
    bottomUp
      .filter(target => target.geometry === geometry)
      .map(target => {
        const sameTarget =
          emphasis?.code === target.code &&
          (emphasis.year === undefined || target.year === undefined || emphasis.year === target.year);
        return resourceLabelLayer(target, sameTarget ? emphasis.guid : null);
      })
  );
  return { sources: {}, layers };
}

/** selection-labels 分组：加强标注一个要素；没有时是空分组 */
export function selectionLabelsGroup(target: LabelTarget | null, guid: string | null): StyleGroup {
  return { sources: {}, layers: target && guid !== null ? [emphasisLabelLayer(target, guid)] : [] };
}
