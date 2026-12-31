import type { StyleGroup } from '@mx/map-core';
import type { MapContext } from '@mx/map-vue';
import { computed, type ComputedRef, type Ref, ref, type ShallowRef, shallowReadonly, shallowRef, watch } from 'vue';
import { appConfig } from '@/shared/config/app-config';
import { isFeatureGuid } from '@/shared/map/feature-detail/api';
import { useRegionCatalogQuery } from '@/shared/map/region/queries';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import type { RegionBoundaryLoader } from '@/shared/map/region/region-geometry';
import type { Resource, ResourceCatalog } from '@/shared/resource-catalog/catalog';
import { useResourceCatalogQuery } from '@/shared/resource-catalog/queries';
import type { PreferenceScope } from '@/shared/storage/preference-scope';
import type { AttributeField, QueryRequest, ResultRecord, TableFieldMeta } from '../api';
import { conditionClauses, conditionsSql, hasFilledCondition, invalidConditionReason, quoteValue } from '../conditions';
import type { NaturalRule } from '../natural-language';
import { useAttributeFieldsQueries } from '../queries';
import { newEntry, type QueryLayerEntry } from '../query-layers';
import {
  cloneConditions,
  countFilledConditions,
  type PresetObject,
  type PresetScope,
  type QueryPresetPayload,
  type SavedQueryPreset
} from '../query-presets';
import { layerCodeOf } from '../resource-fields';
import {
  type LayerShape,
  type MapLayer,
  previewGroup,
  type PreviewLayer,
  queryTileBase,
  RESULT_COLORS
} from '../result-layers';
import { type NaturalLanguage, useNaturalLanguage } from './useNaturalLanguage';
import { type QueryExport, useQueryExport } from './useQueryExport';
import { type QueryFeaturePick, useQueryFeaturePick } from './useQueryFeaturePick';
import { type QueryLabels, useQueryLabels } from './useQueryLabels';
import { type QueryLayers, useQueryLayers } from './useQueryLayers';
import { type QueryPresets, useQueryPresets } from './useQueryPresets';
import { type LayerRun, type QueryResults, useQueryResults } from './useQueryResults';
import { PROVINCE_NAME, type QueryScopeOwner, type ScopeTarget, useQueryScope } from './useQueryScope';
import { type ResultFeatureDetail, useResultFeatureDetail } from './useResultFeatureDetail';

/** 面板的两个页签 */
export type QueryMode = 'query' | 'ai';

/** 点"查询"的结果，页面据此提示 */
export type SubmitResult =
  | { readonly kind: 'submitted' }
  | { readonly kind: 'invalid'; readonly reason: string }
  | { readonly kind: 'canceled' };

/** 查询对象的字段：加载中、失败或到了 */
export type FieldsState =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly fields: readonly AttributeField[] };

/** 摘要里点了一个条件：回到对应对象表单里的这个字段；每次一个新对象 */
export interface FieldFocus {
  readonly key: string;
  readonly field: string;
}

/** 回填一条查询方案或历史记录的结果 */
export type ApplyPresetResult =
  | { readonly ok: true; readonly skipped: number }
  | { readonly ok: false; readonly reason: string };

export interface DataQueryOptions {
  readonly map: Pick<
    MapContext,
    'beginCameraOperation' | 'select' | 'useCamera' | 'view' | 'pointer' | 'activeTool' | 'activateTool' | 'releaseTool'
  >;
  /** 测试时传入 */
  readonly loader?: RegionBoundaryLoader;
  /** 页面提供的偏好范围，用于本地查询方案与历史查询持久化 */
  readonly preferences?: PreferenceScope | null;
}

/** 数据查询（docs/modules/data-query.md）：查询对象、范围、属性条件、结果和导出，在页面的 setup 中调用；全部点查询才查 */
/** 随对象移出而去掉的结果：各对象的名称（资源名 年份） */
export interface RemovedResults {
  readonly labels: readonly string[];
}

// 查询的身份：勾着的对象各自的条件 SQL 和范围的签名
interface QuerySignature {
  readonly objects: ReadonlyMap<string, string>;
  readonly scope: string;
}

function sameSignature(a: QuerySignature, b: QuerySignature): boolean {
  if (a.scope !== b.scope || a.objects.size !== b.objects.size) {
    return false;
  }
  return [...a.objects].every(([key, sql]) => b.objects.get(key) === sql);
}

export interface DataQuery {
  readonly catalog: ComputedRef<ResourceCatalog | null>;
  readonly catalogStatus: ComputedRef<'ready' | 'loading' | 'failed'>;
  readonly retryCatalog: () => void;
  readonly mode: Readonly<Ref<QueryMode>>;
  readonly setMode: (mode: QueryMode) => void;
  readonly layers: QueryLayers;
  readonly labels: QueryLabels;
  readonly scope: QueryScopeOwner;
  readonly presets: QueryPresets;
  readonly results: QueryResults;
  readonly detail: ResultFeatureDetail;
  readonly pick: QueryFeaturePick;
  readonly exporter: QueryExport;
  readonly natural: NaturalLanguage;
  /** 采集当前左侧配置快照（供保存方案预览与写入使用，本地 SHP 降级为全省） */
  readonly presetSnapshot: () => QueryPresetPayload;
  /** 将当前左侧查询对象、范围与属性条件保存为常用方案 */
  readonly savePreset: (name: string) => SavedQueryPreset | null;
  /** 仅回填左侧表单（对象、范围含框选/多边形几何、属性条件），不自动提交查询 */
  readonly applyPreset: (target: QueryPresetPayload) => ApplyPresetResult;
  readonly resourceOf: (code: string) => Resource | undefined;
  readonly fieldsOf: (key: string) => FieldsState;
  readonly retryFields: (key: string) => void;
  /** 条件查询的结果和现在的对象、范围、条件对不上：要再点查询 */
  readonly stale: ComputedRef<boolean>;
  /** 查询按钮转圈：刚提交的查询还没有结果 */
  readonly busy: ComputedRef<boolean>;
  /** 本次主动提交的查询仍在拉取（不含普通翻页，驱动左侧取消查询入口） */
  readonly submitting: ComputedRef<boolean>;
  readonly focus: Readonly<ShallowRef<FieldFocus | null>>;
  readonly focusField: (key: string, field: string) => void;
  /** 每个查询对象一次请求，带各自的条件 */
  readonly submit: () => SubmitResult;
  /** 取消在途的条件查询或智能问数，并回退至提交前结果与过时状态 */
  readonly cancelSubmit: () => void;
  /** 智能问数：模拟解析后查询 */
  readonly ask: () => Promise<SubmitResult>;
  /** 移出了查过的对象、它们的结果随之去掉：页面据此提示；一次移出几个是一个对象 */
  readonly removedResults: Readonly<ShallowRef<RemovedResults | null>>;
  /** 结果栏换页签：结果区换到这个对象，它还在列表里时 ① ③ 的当前对象跟着换 */
  readonly showResult: (key: string) => void;
  /** 点击结果页签上的 × 移除：条件查询对象与 ① 行尾移除完全一致（同步移对象、底图图层与结果并提示）；智能问数只移出该结果 */
  readonly removeResult: (key: string) => void;
  /** 点击结果表某行的定位：拉取详情与完整几何，飞行至该要素并高亮显示详情卡 */
  readonly locateRow: (row: ResultRecord) => void;
  /** 清空查询对象：画的范围、shp 一起清掉，免得没有对象时地图上还留着范围（用户 2026-12-09）；行政区保留 */
  readonly clearObjects: () => void;
  /** 关掉结果（结果栏的关闭、底部的清空结果）：结果区和地图上的结果都清掉，也不再标过时，下次点查询再查 */
  readonly closeResults: () => void;
  /** 绑定到 query-preview 分组：全部查询对象 */
  readonly derivePreview: () => StyleGroup;
}

const shapeOf = (resource: Resource | undefined): LayerShape => (resource?.geometry === 'circle' ? 'point' : 'polygon');

function requestOf(layerCode: string, conditions: string, target: ScopeTarget): QueryRequest {
  if (target.kind === 'attribute') {
    return { kind: 'attribute', layerCode, xzqdm: target.xzqdm, conditions };
  }
  if (target.kind === 'geometry') {
    return { kind: 'geometry', layerCode, geometry: target.geometry, bounds: target.bounds, conditions };
  }
  return { kind: 'shp', layerCode, fileId: target.file.id, file: target.file.file, conditions };
}

export function useDataQuery({ map, loader, preferences }: DataQueryOptions): DataQuery {
  const catalogQuery = useResourceCatalogQuery();
  const regionCatalog = useRegionCatalogQuery();
  const catalog = computed(() => catalogQuery.data.value ?? null);
  const catalogStatus = computed(() => {
    if (catalog.value) {
      return 'ready';
    }
    return catalogQuery.isError.value ? 'failed' : 'loading';
  });
  const mode = ref<QueryMode>('query');
  const layers = useQueryLayers();
  const scope = useQueryScope(map);
  const presets = useQueryPresets({ preferences });
  const results = useQueryResults({
    map,
    ...(loader && { loader }),
    allFieldsOf: key => allFieldsOf(key)
  });
  const detail = useResultFeatureDetail(map);
  const exporter = useQueryExport(results);
  const natural = useNaturalLanguage();
  const tileBase = queryTileBase(appConfig.apiBaseUrl, window.location.origin);
  // 合并条件查询对象与当前结果对象（含智能问数），共享 attribute-dict 缓存用于条件表单与动态全量表头
  const fieldTargets = computed(() => {
    const mapByKey = new Map<string, { readonly key: string; readonly code: string; readonly year: number }>();
    for (const entry of layers.entries.value) {
      mapByKey.set(entry.key, { key: entry.key, code: entry.code, year: entry.year });
    }
    for (const run of results.runs.value) {
      if (!mapByKey.has(run.key)) {
        mapByKey.set(run.key, { key: run.key, code: run.code, year: run.year });
      }
    }
    return [...mapByKey.values()];
  });
  const fieldQueries = useAttributeFieldsQueries(fieldTargets);

  function allFieldsOf(key: string): readonly TableFieldMeta[] {
    return fieldQueries.value.find(query => query.data?.key === key)?.data?.allFields ?? [];
  }

  const resourceOf = (code: string) => catalog.value?.resources.get(code);
  const pick = useQueryFeaturePick({ map, results, detail, resourceOf });
  const labels = useQueryLabels({ mode, layers, results, detail, resourceOf });
  const mapLayerOf = (key: string, code: string): MapLayer => {
    const resource = resourceOf(code);
    const minzoom = resource?.minzoom;
    return { key, shape: shapeOf(resource), ...(minzoom === undefined ? {} : { minzoom }) };
  };
  // 预览用对象的颜色画浅的（ADR 0188）
  const previewLayerOf = (entry: QueryLayerEntry): PreviewLayer => {
    const layer: PreviewLayer = { key: entry.key, shape: shapeOf(resourceOf(entry.code)), color: entry.color };
    const minzoom = resourceOf(entry.code)?.minzoom;
    return minzoom === undefined ? layer : { ...layer, minzoom };
  };
  const namesOf = (code: string, year: number) => {
    const resourceName = resourceOf(code)?.name ?? code;
    return { resourceName, label: `${resourceName} ${year}`, fileName: `${resourceName}-${year}` };
  };

  // 按身份取：换了顺序后结果到下一轮才跟上；失败的没有数据可标，按位置取（最多错一轮）
  const fieldsOf = (key: string): FieldsState => {
    const ready = fieldQueries.value.find(query => query.data?.key === key)?.data;
    if (ready) {
      return { status: 'ready', fields: ready.fields };
    }
    const index = fieldTargets.value.findIndex(entry => entry.key === key);
    return fieldQueries.value[index]?.isError ? { status: 'failed' } : { status: 'loading' };
  };
  const readyFields = (key: string) => {
    const state = fieldsOf(key);
    return state.status === 'ready' ? state.fields : [];
  };

  // 勾着的对象：画预览、参与查询
  const checkedEntries = computed(() => layers.entries.value.filter(entry => entry.checked));

  // 查询的身份：勾着的对象（不计先后）各自的条件 SQL，加上范围；和最后一次条件查询时的不同就是过时
  const signature = computed(
    (): QuerySignature => ({
      objects: new Map(
        checkedEntries.value.map(entry => [entry.key, conditionsSql(readyFields(entry.key), entry.conditions)])
      ),
      scope: scope.signature.value
    })
  );
  const submitted = shallowRef<QuerySignature | null>(null);
  const stale = computed(() => submitted.value !== null && !sameSignature(submitted.value, signature.value));
  let pendingSubmitRollback: { readonly submitted: QuerySignature | null } | null = null;
  let pendingHistory: QueryPresetPayload | null = null;

  // 提交查询无取消落定后，清理回滚快照并将成功的可持久化条件记入历史查询
  watch(
    [results.revision, results.submitting],
    ([, isSubmitting]) => {
      if (isSubmitting) {
        return;
      }
      pendingSubmitRollback = null;
      if (pendingHistory !== null) {
        const payload = pendingHistory;
        pendingHistory = null;
        if (results.runs.value.length > 0 && !results.isError.value) {
          presets.recordHistory(payload);
        }
      }
    },
    { flush: 'post' }
  );

  // 移出了查过的对象：它的结果从结果区和地图上去掉，过时也不再算它；一次移出几个合并成一次（用户 2026-12-09）。
  // 拖动调顺序时同步重排条件查询的结果页签和地图结果层，并在移除当前对象时直接切到新的 current，避免多发一次分页请求
  const removedResults = shallowRef<RemovedResults | null>(null);
  watch(
    () => layers.entries.value.map(entry => entry.key),
    keys => {
      const kept = new Set(keys);
      const dropped = results.runs.value.filter(run => run.source === 'query' && !kept.has(run.key));
      if (dropped.length > 0) {
        const droppedKeys = new Set(dropped.map(run => run.key));
        results.drop(droppedKeys, layers.current.value);
        const last = submitted.value;
        if (last) {
          const objects = new Map([...last.objects].filter(([key]) => !droppedKeys.has(key)));
          submitted.value = objects.size === 0 ? null : { ...last, objects };
        }
        removedResults.value = { labels: dropped.map(run => run.label) };
      }
      results.reorder(keys);
    }
  );

  const runOf = (entry: QueryLayerEntry, target: ScopeTarget): LayerRun => {
    const fields = readyFields(entry.key);
    const { conditions } = entry;
    return {
      ...mapLayerOf(entry.key, entry.code),
      code: entry.code,
      year: entry.year,
      source: 'query',
      color: entry.color,
      ...namesOf(entry.code, entry.year),
      request: requestOf(entry.key, conditionsSql(fields, conditions), target),
      summary: {
        scope: scope.summary.value,
        match: conditions.match,
        clauses: conditionClauses(fields, conditions)
      }
    };
  };

  // 换了当前对象，结果区跟着换（只在它查过时）
  watch(layers.current, key => {
    if (key !== null && mode.value === 'query') {
      results.setActive(key);
    }
  });

  // 提交新一轮查询或移出/清空详情所属图层的结果时，关闭旧要素详情与地图高亮
  watch(results.revision, () => {
    detail.close();
  });
  watch(results.runs, runs => {
    const selected = detail.selected.value;
    if (selected && !runs.some(run => run.key === selected.layerCode)) {
      detail.close();
    }
  });

  const presetScopeOf = (): PresetScope => {
    const current = scope.scope.value;
    if (current === null || current.kind === 'shp') {
      return { kind: 'province' };
    }
    if (current.kind === 'region') {
      return { kind: 'region', code: current.code, label: scope.summary.value.text };
    }
    return { kind: 'shape', shape: current.shape };
  };

  const presetObjectOf = (entry: QueryLayerEntry): PresetObject => {
    const state = fieldsOf(entry.key);
    const conditionCount =
      state.status === 'ready'
        ? conditionClauses(state.fields, entry.conditions).length
        : countFilledConditions(entry.conditions);
    return {
      code: entry.code,
      year: entry.year,
      name: resourceOf(entry.code)?.name ?? entry.code,
      checked: entry.checked,
      conditions: entry.conditions,
      conditionCount
    };
  };

  const presetSnapshot = (): QueryPresetPayload => ({
    objects: layers.entries.value.map(presetObjectOf),
    currentKey: layers.current.value,
    scope: presetScopeOf()
  });

  const savePreset = (name: string): SavedQueryPreset | null => {
    if (layers.entries.value.length === 0) {
      return null;
    }
    return presets.save(name, presetSnapshot());
  };

  const applyPreset = (target: QueryPresetPayload): ApplyPresetResult => {
    const available = catalog.value;
    const restored: QueryLayerEntry[] = [];
    let skipped = 0;
    for (const item of target.objects) {
      if (available) {
        const resource = available.resources.get(item.code);
        if (!resource || !resource.years.includes(item.year)) {
          skipped += 1;
          continue;
        }
      }
      restored.push({
        ...newEntry(item.code, item.year),
        checked: item.checked,
        conditions: cloneConditions(item.conditions)
      });
    }
    if (restored.length === 0) {
      return { ok: false, reason: '该方案中的资源在当前目录中均不可用' };
    }
    setMode('query');
    const preservedColors = new Map(results.runs.value.map(run => [run.key, run.color]));
    layers.replace(restored, target.currentKey, preservedColors);
    // 同步清理已不在方案里的条件查询结果并对齐顺序，避免下轮 watcher 再弹“已移除结果”冲突提示
    const nextKeys = layers.entries.value.map(entry => entry.key);
    const kept = new Set(nextKeys);
    const dropped = results.runs.value.filter(run => run.source === 'query' && !kept.has(run.key));
    if (dropped.length > 0) {
      const droppedKeys = new Set(dropped.map(run => run.key));
      results.drop(droppedKeys, layers.current.value);
      const last = submitted.value;
      if (last) {
        const objects = new Map([...last.objects].filter(([key]) => !droppedKeys.has(key)));
        submitted.value = objects.size === 0 ? null : { ...last, objects };
      }
    }
    results.reorder(nextKeys);
    if (target.scope.kind === 'province') {
      scope.setRegion(null);
    } else if (target.scope.kind === 'region') {
      scope.setRegion(target.scope.code);
    } else {
      scope.setShape(target.scope.shape);
    }
    return { ok: true, skipped };
  };

  function submit(): SubmitResult {
    if (layers.entries.value.length === 0) {
      return { kind: 'invalid', reason: '请先选择资源' };
    }
    const entries = checkedEntries.value;
    if (entries.length === 0) {
      return { kind: 'invalid', reason: '请勾选要查询的资源' };
    }
    const check = scope.check();
    if (!check.ok) {
      return { kind: 'invalid', reason: check.reason };
    }
    for (const entry of entries) {
      const state = fieldsOf(entry.key);
      if (state.status !== 'ready') {
        if (hasFilledCondition(entry.conditions)) {
          return {
            kind: 'invalid',
            reason: state.status === 'failed' ? '属性字段加载失败，请重试后再查询' : '属性字段加载中，请稍后再试'
          };
        }
        continue;
      }
      const invalid = invalidConditionReason(state.fields, entry.conditions);
      if (invalid !== null) {
        return { kind: 'invalid', reason: invalid };
      }
    }
    natural.cancel();
    if (!results.submitting.value) {
      pendingSubmitRollback = { submitted: submitted.value };
    }
    // 历史查询延后至本次提交无取消落定后写入（本地 SHP 二进制文件无法持久化，不伪装成全省记录）
    pendingHistory =
      check.target.kind === 'shp'
        ? null
        : {
            objects: entries.map(presetObjectOf),
            currentKey: layers.current.value,
            scope: presetScopeOf()
          };
    // 顺序同列表（地图上的上下），结果区直接看当前对象；若当前对象未勾选，左侧焦点同步切到本次查询的第一个对象
    results.submit(
      entries.map(entry => runOf(entry, check.target)),
      check.target,
      layers.current.value
    );
    const activeRun = results.active.value;
    if (activeRun && activeRun.key !== layers.current.value) {
      layers.setCurrent(activeRun.key);
    }
    submitted.value = signature.value;
    return { kind: 'submitted' };
  }

  function cancelSubmit(): void {
    natural.cancel();
    const rollback = pendingSubmitRollback;
    pendingSubmitRollback = null;
    pendingHistory = null;
    const canceled = results.cancel();
    if (canceled && rollback) {
      submitted.value = rollback.submitted;
    }
  }

  const aiRunOf = (rule: NaturalRule): LayerRun => {
    // 目录中已加载该资源且不含规则写死的年份时，对齐到目录中实际存在的最新年份
    const resource = resourceOf(rule.code);
    const year =
      resource && resource.years.length > 0 && !resource.years.includes(rule.year)
        ? (resource.years.at(-1) ?? rule.year)
        : rule.year;
    const key = layerCodeOf(rule.code, year);
    const condition = rule.condition;
    const activeRegions = regionCatalog.catalog.value ?? LOCAL_REGION_CATALOG;
    const region = activeRegions.find(rule.region);
    return {
      ...mapLayerOf(key, rule.code),
      code: rule.code,
      year,
      source: 'ai',
      color: RESULT_COLORS[0],
      ...namesOf(rule.code, year),
      request: {
        kind: 'attribute',
        layerCode: key,
        xzqdm: rule.region,
        conditions: condition ? `${condition.field} IN (${condition.values.map(quoteValue).join(',')})` : ''
      },
      summary: {
        scope: { option: 'region', text: region ? activeRegions.pathOf(region) : PROVINCE_NAME },
        match: 'AND',
        clauses: condition
          ? [
              {
                join: '',
                field: condition.field,
                control: 'SELECT',
                valueText: condition.values.join('、'),
                tokens: [
                  { kind: 'field', text: condition.label, field: condition.field },
                  { kind: 'operator', text: '属于' },
                  { kind: 'value', text: condition.values.join('、') }
                ]
              }
            ]
          : []
      }
    };
  };

  const focus = shallowRef<FieldFocus | null>(null);
  const setMode = (next: QueryMode) => {
    if (next !== mode.value) {
      mode.value = next;
      scope.draw.stop();
      natural.cancel();
    }
  };

  return {
    catalog,
    catalogStatus,
    retryCatalog: () => void catalogQuery.refetch(),
    mode: shallowReadonly(mode),
    setMode,
    layers,
    labels,
    scope,
    presets,
    results,
    detail,
    pick,
    exporter,
    natural,
    presetSnapshot,
    savePreset,
    applyPreset,
    resourceOf,
    fieldsOf,
    retryFields: key => {
      const index = fieldTargets.value.findIndex(entry => entry.key === key);
      void fieldQueries.value[index]?.refetch();
    },
    stale,
    busy: computed(
      () =>
        results.active.value !== null &&
        (results.initialLoading.value || results.refreshing.value || results.spatialLoading.value)
    ),
    submitting: results.submitting,
    focus: shallowReadonly(focus),
    focusField: (key, field) => {
      if (!layers.entries.value.some(entry => entry.key === key)) {
        return;
      }
      layers.setCurrent(key);
      setMode('query');
      focus.value = { key, field };
    },
    submit,
    cancelSubmit,
    ask: async () => {
      const parsed = await natural.parse();
      if (parsed.kind === 'canceled') {
        return { kind: 'canceled' };
      }
      if (parsed.rule === null) {
        return { kind: 'invalid', reason: '没有识别出查询条件，请换个说法' };
      }
      if (!results.submitting.value) {
        pendingSubmitRollback = { submitted: submitted.value };
      }
      pendingHistory = null;
      results.submit([aiRunOf(parsed.rule)], { kind: 'attribute', xzqdm: parsed.rule.region });
      submitted.value = null;
      return { kind: 'submitted' };
    },
    removedResults: shallowReadonly(removedResults),
    showResult: key => {
      if (mode.value === 'query' && layers.entries.value.some(entry => entry.key === key)) {
        layers.setCurrent(key);
      }
      results.setActive(key);
    },
    removeResult: key => {
      const run = results.runs.value.find(item => item.key === key);
      if (run?.source === 'query' && layers.entries.value.some(entry => entry.key === key)) {
        layers.remove(key);
        return;
      }
      if (run) {
        results.drop(new Set([key]));
        removedResults.value = { labels: [run.label] };
      }
    },
    locateRow: row => {
      const activeRun = results.active.value;
      if (!activeRun || !isFeatureGuid(row.guid)) {
        return;
      }
      pick.clearList();
      detail.locate({
        layerCode: activeRun.key,
        resourceCode: activeRun.code,
        resourceName: activeRun.resourceName,
        year: activeRun.year,
        guid: row.guid,
        record: row
      });
    },
    clearObjects: () => {
      layers.clear();
      scope.clearDrawn();
    },
    closeResults: () => {
      pendingSubmitRollback = null;
      pendingHistory = null;
      pick.close();
      results.clear();
      submitted.value = null;
    },
    // 切到智能问数隐藏条件查询预览层；已查出结果的对象跳过浅色预览，避免与结果层叠放过绘与重复拉取瓦片
    derivePreview: () => {
      if (mode.value === 'ai') {
        return previewGroup([], tileBase);
      }
      const queried = new Set(results.runs.value.map(run => run.key));
      return previewGroup(
        checkedEntries.value.filter(entry => !queried.has(entry.key)).map(previewLayerOf),
        tileBase
      );
    }
  };
}
