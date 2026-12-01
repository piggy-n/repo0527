import type { StyleGroup } from '@mx/map-core';
import type { MapContext } from '@mx/map-vue';
import { computed, type ComputedRef } from 'vue';
import { appConfig } from '@/shared/config/app-config';
import type { RegionBoundaryLoader } from '@/shared/map/region/region-geometry';
import type { Resource, ResourceCatalog } from '@/shared/resource-catalog/catalog';
import { useResourceCatalogQuery } from '@/shared/resource-catalog/queries';
import type { QueryRequest } from '../api';
import { conditionsText } from '../conditions';
import type { QueryLayerEntry } from '../query-layers';
import { resourceFieldsOf } from '../resource-fields';
import { type LayerShape, type MapLayer, previewGroup, queryTileBase } from '../result-layers';
import { type QueryExport, useQueryExport } from './useQueryExport';
import { type QueryLayers, useQueryLayers } from './useQueryLayers';
import { type LayerRun, type QueryResults, useQueryResults } from './useQueryResults';
import { type QueryScopeOwner, type ScopeTarget, useQueryScope } from './useQueryScope';

/** 点"查询"（或选好范围后直接查询）的结果，页面据此提示 */
export type SubmitResult =
  | { readonly kind: 'submitted' }
  | { readonly kind: 'invalid'; readonly reason: string }
  /** 选好了范围，还没有勾着的图层 */
  | { readonly kind: 'scoped' };

export interface DataQueryOptions {
  readonly map: Pick<
    MapContext,
    'beginCameraOperation' | 'useCamera' | 'view' | 'pointer' | 'activeTool' | 'activateTool' | 'releaseTool'
  >;
  /** 选好范围后直接查询的结果（同旧页面画完就查） */
  readonly onScopeSubmit?: (result: SubmitResult) => void;
  /** 测试时传入 */
  readonly loader?: RegionBoundaryLoader;
}

/** 数据查询（ADR 0176）：资源目录、图层列表、范围、结果和导出，在页面的 setup 中调用 */
export interface DataQuery {
  readonly catalog: ComputedRef<ResourceCatalog | null>;
  readonly catalogStatus: ComputedRef<'ready' | 'loading' | 'failed'>;
  readonly retryCatalog: () => void;
  readonly layers: QueryLayers;
  readonly scope: QueryScopeOwner;
  readonly results: QueryResults;
  readonly exporter: QueryExport;
  /** 查询按钮转圈：刚提交的查询还没有结果 */
  readonly busy: ComputedRef<boolean>;
  /** 每个勾着的图层一次请求，都带这个图层的条件 */
  readonly submit: () => SubmitResult;
  /** 清空图层、范围和结果 */
  readonly reset: () => void;
  /** 绑定到 query-preview 分组：勾着的图层 */
  readonly derivePreview: () => StyleGroup;
}

const shapeOf = (resource: Resource | undefined): LayerShape => (resource?.geometry === 'circle' ? 'point' : 'polygon');

function requestOf(entry: QueryLayerEntry, target: ScopeTarget): QueryRequest {
  const conditions = conditionsText(entry.conditions);
  if (target.kind === 'attribute') {
    return { kind: 'attribute', layerCode: entry.key, xzqdm: target.xzqdm, conditions };
  }
  if (target.kind === 'geometry') {
    return { kind: 'geometry', layerCode: entry.key, geometry: target.geometry, bounds: target.bounds, conditions };
  }
  return { kind: 'shp', layerCode: entry.key, fileId: target.file.id, file: target.file.file, conditions };
}

export function useDataQuery({ map, onScopeSubmit, loader }: DataQueryOptions): DataQuery {
  const catalogQuery = useResourceCatalogQuery();
  const catalog = computed(() => catalogQuery.data.value ?? null);
  const catalogStatus = computed(() => {
    if (catalog.value) {
      return 'ready';
    }
    return catalogQuery.isError.value ? 'failed' : 'loading';
  });
  const layers = useQueryLayers();
  const results = useQueryResults({ map, ...(loader && { loader }) });
  const exporter = useQueryExport(results);
  const tileBase = queryTileBase(appConfig.apiBaseUrl, window.location.origin);

  const resourceOf = (entry: QueryLayerEntry) => catalog.value?.resources.get(entry.code);
  const mapLayerOf = (entry: QueryLayerEntry): MapLayer => {
    const resource = resourceOf(entry);
    const minzoom = resource?.minzoom;
    return { key: entry.key, shape: shapeOf(resource), ...(minzoom === undefined ? {} : { minzoom }) };
  };
  const visibleEntries = computed(() => layers.entries.value.filter(entry => entry.visible));

  function submit(): SubmitResult {
    if (layers.entries.value.length === 0) {
      return { kind: 'invalid', reason: '请先在资源里选择图层' };
    }
    if (visibleEntries.value.length === 0) {
      return { kind: 'invalid', reason: '请勾选要查询的图层' };
    }
    const check = scope.check();
    if (!check.ok) {
      return { kind: 'invalid', reason: check.reason };
    }
    const runs = visibleEntries.value.map(
      (entry): LayerRun => ({
        ...mapLayerOf(entry),
        label: `${resourceOf(entry)?.name ?? entry.code}-${entry.year}`,
        columns: resourceFieldsOf(entry.code)?.columns ?? null,
        request: requestOf(entry, check.target)
      })
    );
    results.submit(runs, check.target);
    return { kind: 'submitted' };
  }

  const scope = useQueryScope(map, {
    // 开始选新的范围时，上一次的结果作废（同旧页面）
    onStart: () => results.clear(),
    onReady: () => onScopeSubmit?.(visibleEntries.value.length > 0 ? submit() : { kind: 'scoped' })
  });

  return {
    catalog,
    catalogStatus,
    retryCatalog: () => void catalogQuery.refetch(),
    layers,
    scope,
    results,
    exporter,
    busy: computed(() => results.active.value !== null && results.initialLoading.value),
    submit,
    reset: () => {
      scope.reset();
      layers.clear();
      results.clear();
    },
    derivePreview: () => previewGroup(visibleEntries.value.map(mapLayerOf), tileBase)
  };
}
