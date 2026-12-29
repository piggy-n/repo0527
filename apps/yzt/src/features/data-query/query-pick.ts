import type { LngLat, RenderedFeature, ScreenPoint, ToolView } from '@mx/map-core';
import { isFeatureGuid } from '@/shared/map/feature-detail/api';
import { PICK_TOLERANCES, screenDistance, toleranceBox } from '@/shared/map/feature-detail/pick-geometry';
import type { Resource, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { ResultRecord } from './api';
import type { LayerRun } from './composables/useQueryResults';
import type { LocatedFeature } from './composables/useResultFeatureDetail';
import { QUERY_LABELS_GROUP, SELECTION_LABELS_GROUP } from './query-labels';
import { RESULT_GROUP } from './result-layers';

/** 一次结果点选的待查图层 */
export interface QueryPickTarget {
  readonly run: LayerRun;
  readonly sourceId: string;
  /** 属性 MVT 按资源几何类型取容差；空间结果 GeoJSON 同时含点、线、面，记为 mixed */
  readonly geometry: ResourceGeometry | 'mixed';
}

/** 地图上点选命中的一个结果要素 */
export interface PickedQueryFeature extends LocatedFeature {
  /** 候选唯一键（图层编码 + guid） */
  readonly key: string;
  /** 所属查询结果对象的地图颜色 */
  readonly color: string;
  /** 到点击位置的屏幕距离（像素） */
  readonly distance: number;
}

/** 属于数据查询结果标注或加强标注的图层 ID */
export function isQueryLabelLayer(layerId: string): boolean {
  return layerId.startsWith(`${QUERY_LABELS_GROUP}-`) || layerId.startsWith(`${SELECTION_LABELS_GROUP}-`);
}

/**
 * 推导可点选的查询结果图层（仅结果层，不含预览层）：当前结果页签最优先，其余按对象列表顺序自上而下
 */
export function queryPickTargets(
  runs: readonly LayerRun[],
  activeKey: string | null,
  resourceOf: (code: string) => Resource | undefined
): QueryPickTarget[] {
  const ordered = [
    ...runs.filter(run => run.key === activeKey),
    ...runs.filter(run => run.key !== activeKey)
  ];
  return ordered.map(run => {
    const geometry: ResourceGeometry | 'mixed' =
      run.request.kind === 'attribute'
        ? (resourceOf(run.code)?.geometry ?? (run.shape === 'point' ? 'circle' : 'fill'))
        : 'mixed';
    return { run, sourceId: `${RESULT_GROUP}-${run.key}`, geometry };
  });
}

function buildPicked(
  target: QueryPickTarget,
  guid: string,
  properties: Readonly<Record<string, unknown>>,
  distance: number,
  recordOf?: (layerCode: string, guid: string) => Readonly<ResultRecord> | undefined
): PickedQueryFeature {
  const { run } = target;
  const pageRecord = recordOf?.(run.key, guid);
  return {
    key: JSON.stringify([run.key, guid]),
    layerCode: run.key,
    resourceCode: run.code,
    resourceName: run.resourceName,
    year: run.year,
    guid,
    color: run.color,
    distance,
    record: pageRecord ? { ...properties, ...pageRecord } : properties
  };
}

function dedupeByGuid(
  target: QueryPickTarget,
  entries: readonly { readonly feature: RenderedFeature; readonly distance: number }[],
  recordOf?: (layerCode: string, guid: string) => Readonly<ResultRecord> | undefined
): PickedQueryFeature[] {
  const nearest = new Map<string, PickedQueryFeature>();
  for (const { feature, distance } of entries) {
    const { guid } = feature.properties;
    if (feature.sourceId !== target.sourceId || !isFeatureGuid(guid)) {
      continue;
    }
    const previous = nearest.get(guid);
    if (!previous || distance < previous.distance) {
      nearest.set(guid, buildPicked(target, guid, feature.properties, distance, recordOf));
    }
  }
  return [...nearest.values()].toSorted((a, b) => a.distance - b.distance);
}

// 点在结果标注文字上时直接取最上层文字对应的结果图层与要素
function pickLabelHits(
  point: ScreenPoint,
  view: Pick<ToolView, 'queryRendered'>,
  targets: readonly QueryPickTarget[],
  recordOf?: (layerCode: string, guid: string) => Readonly<ResultRecord> | undefined
): PickedQueryFeature[] {
  const sources = targets.map(target => target.sourceId);
  const hits = view
    .queryRendered(point, { sources })
    .filter(({ layerId }) => isQueryLabelLayer(layerId));
  const top = hits[0];
  if (!top) {
    return [];
  }
  const target = targets.find(item => item.sourceId === top.sourceId);
  if (!target) {
    return [];
  }
  return dedupeByGuid(
    target,
    hits.filter(feature => feature.sourceId === target.sourceId).map(feature => ({ feature, distance: 0 })),
    recordOf
  );
}

function pickTargetBody(
  target: QueryPickTarget,
  point: ScreenPoint,
  view: Pick<ToolView, 'queryRendered' | 'project'>,
  recordOf?: (layerCode: string, guid: string) => Readonly<ResultRecord> | undefined
): PickedQueryFeature[] {
  const project = (lngLat: LngLat) => view.project(lngLat);
  const { sourceId, geometry } = target;
  if (geometry === 'mixed') {
    const polygonHits = view
      .queryRendered(point, { sources: [sourceId] })
      .filter(({ layerId }) => layerId.endsWith('-fill'))
      .map(feature => ({ feature, distance: 0 }));
    const pointLineHits: { readonly feature: RenderedFeature; readonly distance: number }[] = [];
    const near = view
      .queryRendered(toleranceBox(point, PICK_TOLERANCES.circle), { sources: [sourceId], withGeometry: true })
      .filter(({ layerId }) => layerId.endsWith('-point') || layerId.endsWith('-line'));
    for (const feature of near) {
      // -line 图层同时画纯线和面轮廓；面要素已由上面的 -fill 在点击点严格拾取，这里跳过面轮廓避免面外 10px 误命中
      if (
        feature.layerId.endsWith('-line') &&
        (feature.geometry?.type === 'Polygon' || feature.geometry?.type === 'MultiPolygon')
      ) {
        continue;
      }
      const distance = screenDistance(feature.geometry, point, project);
      const limit = feature.layerId.endsWith('-point') ? PICK_TOLERANCES.circle : PICK_TOLERANCES.line;
      if (distance <= limit) {
        pointLineHits.push({ feature, distance });
      }
    }
    return dedupeByGuid(target, [...pointLineHits, ...polygonHits], recordOf);
  }

  const tolerance = PICK_TOLERANCES[geometry];
  const area = tolerance > 0 ? toleranceBox(point, tolerance) : point;
  const rendered = view
    .queryRendered(area, { sources: [sourceId], withGeometry: tolerance > 0 })
    .filter(({ layerId }) => !isQueryLabelLayer(layerId));
  const accepted: { readonly feature: RenderedFeature; readonly distance: number }[] = [];
  for (const feature of rendered) {
    const distance = tolerance > 0 ? screenDistance(feature.geometry, point, project) : 0;
    if (tolerance === 0 || distance <= tolerance) {
      accepted.push({ feature, distance });
    }
  }
  return dedupeByGuid(target, accepted, recordOf);
}

/**
 * 在当前查询结果图层上拾取点击位置的要素：
 * 1. 先检查点击是否落在结果标注文字上，命中时直接返回该文字对应的要素；
 * 2. 否则按图层优先级（当前对象优先、其余自上而下）汇总全部命中要素，图层内按屏幕距离由近到远排序；
 * 3. 无有效 guid 的渲染要素自动跳过
 */
export function pickQueryResults(
  point: ScreenPoint,
  view: Pick<ToolView, 'queryRendered' | 'project'>,
  targets: readonly QueryPickTarget[],
  recordOf?: (layerCode: string, guid: string) => Readonly<ResultRecord> | undefined
): PickedQueryFeature[] {
  if (targets.length === 0) {
    return [];
  }
  const labelHits = pickLabelHits(point, view, targets, recordOf);
  if (labelHits.length > 0) {
    return labelHits;
  }
  const results: PickedQueryFeature[] = [];
  for (const target of targets) {
    results.push(...pickTargetBody(target, point, view, recordOf));
  }
  return results;
}
