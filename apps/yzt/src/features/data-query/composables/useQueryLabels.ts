import type { StyleGroup } from '@mx/map-core';
import { computed, type Ref, type ShallowRef, shallowReadonly, shallowRef, watch } from 'vue';
import {
  codeDefaultLabel,
  LABEL_PLACEMENT_NAMES,
  LABEL_PLACEMENTS,
  type LabelOverride,
  nextLabelOverride,
  PLACEMENTS_OF,
  type ResourceLabel,
  resolveLabel
} from '@/shared/map/label/label-layers';
import {
  checkLabelStylePatch,
  type LabelColorField,
  type LabelEditPatch,
  type LabelEditTarget,
  normalizeColor
} from '@/shared/map/label-style';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { labelFieldsOf } from '@/shared/resource-catalog/label-fields';
import type { QueryLayerEntry } from '../query-layers';
import {
  type QueryLabelAvailability,
  queryLabelAvailability,
  type QueryLabelEmphasis,
  type QueryLabelEntry,
  type QueryLabelPreview,
  queryLabelsGroup,
  type QueryLabelsState,
  queryLabelTargets,
  querySelectionLabelsGroup
} from '../query-labels';
import type { QueryMode } from './useDataQuery';
import type { QueryLayers } from './useQueryLayers';
import type { QueryResults } from './useQueryResults';
import type { ResultFeatureDetail } from './useResultFeatureDetail';

export interface QueryLabelsOptions {
  readonly mode: Readonly<Ref<QueryMode>>;
  readonly layers: Pick<QueryLayers, 'entries' | 'current'>;
  readonly results: Pick<QueryResults, 'runs'>;
  readonly detail: Pick<ResultFeatureDetail, 'selected'>;
  readonly resourceOf: (code: string) => Resource | undefined;
}

/** 数据查询图层标注的会话内拥有者（一期：仅支持预览与属性查询 MVT，不持久化） */
export interface QueryLabels {
  readonly state: Readonly<ShallowRef<QueryLabelsState>>;
  readonly availabilityOf: (entry: QueryLayerEntry) => QueryLabelAvailability;
  readonly targetOf: (key: string) => LabelEditTarget;
  readonly setLabeled: (key: string, labeled: boolean) => void;
  readonly setLabel: (key: string, patch: LabelEditPatch) => void;
  readonly previewColor: (key: string, field: LabelColorField, color: string) => void;
  readonly clearPreview: (key: string) => void;
  readonly resetLabel: (key: string) => void;
  /** 绑定到 query-labels 分组 */
  readonly deriveLabelsGroup: () => StyleGroup;
  /** 绑定到 selection-labels 分组 */
  readonly deriveSelectionLabelsGroup: () => StyleGroup;
}

function sameOverride(a: LabelOverride, b: LabelOverride): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) {
    return false;
  }
  return keysA.every(key => a[key as keyof LabelOverride] === b[key as keyof LabelOverride]);
}

export function useQueryLabels({ mode, layers, results, detail, resourceOf }: QueryLabelsOptions): QueryLabels {
  const state = shallowRef<QueryLabelsState>(new Map());
  const previews = shallowRef<ReadonlyMap<string, QueryLabelPreview>>(new Map());

  // 移出查询对象时清理其会话内标注配置与颜色预览
  watch(
    () => layers.entries.value.map(entry => entry.key),
    keys => {
      const kept = new Set(keys);
      if ([...state.value.keys()].some(key => !kept.has(key))) {
        state.value = new Map([...state.value].filter(([key]) => kept.has(key)));
      }
      if ([...previews.value.keys()].some(key => !kept.has(key))) {
        previews.value = new Map([...previews.value].filter(([key]) => kept.has(key)));
      }
    }
  );

  const entryOf = (key: string) => layers.entries.value.find(entry => entry.key === key);

  const resolvedOf = (key: string): { readonly resource: Resource; readonly defaults: ResourceLabel; readonly current: ResourceLabel } | null => {
    const entry = entryOf(key);
    const resource = entry ? resourceOf(entry.code) : undefined;
    const defaults = resource ? codeDefaultLabel(resource) : null;
    if (!entry || !resource || !defaults) {
      return null;
    }
    const current = resolveLabel(resource, defaults, state.value.get(key)?.override);
    return { resource, defaults, current };
  };

  const clearPreview = (key: string) => {
    if (!previews.value.has(key)) {
      return;
    }
    const next = new Map(previews.value);
    next.delete(key);
    previews.value = next;
  };

  const setLabeled = (key: string, labeled: boolean) => {
    const entry = entryOf(key);
    const resource = entry ? resourceOf(entry.code) : undefined;
    if (!entry || !resource || labelFieldsOf(entry.code).length === 0) {
      throw new Error(`查询对象 ${key} 没有可标注的字段`);
    }
    const current = state.value.get(key);
    if ((current?.labeled ?? false) === labeled) {
      return;
    }
    const next = new Map(state.value);
    const override = current?.override ?? {};
    if (!labeled && Object.keys(override).length === 0) {
      next.delete(key);
    } else {
      next.set(key, { labeled, override });
    }
    state.value = next;
    if (!labeled) {
      clearPreview(key);
    }
  };

  const setLabel = (key: string, patch: LabelEditPatch) => {
    const resolved = resolvedOf(key);
    if (!resolved) {
      throw new Error(`查询对象 ${key} 没有可标注的字段`);
    }
    const { resource, defaults, current } = resolved;
    const { field, placement, ...stylePatch } = patch;
    if (field !== undefined && !labelFieldsOf(resource.code).some(option => option.field === field)) {
      throw new Error(`资源 ${resource.code} 没有标注字段 ${field}`);
    }
    const knownPlacement = placement === undefined ? undefined : LABEL_PLACEMENT_NAMES.find(name => name === placement);
    if (placement !== undefined && (knownPlacement === undefined || !PLACEMENTS_OF[resource.geometry].includes(knownPlacement))) {
      throw new RangeError(`几何 ${resource.geometry} 不支持放置方式 ${placement}`);
    }
    checkLabelStylePatch(current, stylePatch);
    const overridePatch: LabelOverride = {
      ...stylePatch,
      ...(field === undefined ? {} : { field }),
      ...(knownPlacement === undefined ? {} : { placement: knownPlacement })
    };
    const existing = state.value.get(key);
    const nextOverride = nextLabelOverride(defaults, existing?.override, overridePatch);
    const labeled = existing?.labeled ?? false;
    if (!sameOverride(existing?.override ?? {}, nextOverride)) {
      const next = new Map(state.value);
      if (!labeled && Object.keys(nextOverride).length === 0) {
        next.delete(key);
      } else {
        next.set(key, { labeled, override: nextOverride });
      }
      state.value = next;
    }
    // 确认颜色写入后清除对应字段的临时预览
    const currentPreview = previews.value.get(key);
    if (currentPreview && (stylePatch.color !== undefined || stylePatch.haloColor !== undefined)) {
      const rest: QueryLabelPreview = {
        ...(stylePatch.color === undefined && currentPreview.color !== undefined ? { color: currentPreview.color } : {}),
        ...(stylePatch.haloColor === undefined && currentPreview.haloColor !== undefined
          ? { haloColor: currentPreview.haloColor }
          : {})
      };
      const next = new Map(previews.value);
      if (Object.keys(rest).length === 0) {
        next.delete(key);
      } else {
        next.set(key, rest);
      }
      previews.value = next;
    }
  };

  const previewColor = (key: string, field: LabelColorField, color: string) => {
    const resolved = resolvedOf(key);
    if (!resolved) {
      return;
    }
    const normalized = normalizeColor(color);
    if (normalized === null) {
      return;
    }
    const confirmed = normalizeColor(resolved.current[field]) ?? resolved.current[field];
    const currentPreview = previews.value.get(key) ?? {};
    const nextEntry: QueryLabelPreview =
      normalized === confirmed
        ? Object.fromEntries(Object.entries(currentPreview).filter(([item]) => item !== field))
        : { ...currentPreview, [field]: normalized };
    const next = new Map(previews.value);
    if (Object.keys(nextEntry).length === 0) {
      next.delete(key);
    } else {
      next.set(key, nextEntry);
    }
    previews.value = next;
  };

  const resetLabel = (key: string) => {
    clearPreview(key);
    const existing = state.value.get(key);
    if (!existing || Object.keys(existing.override).length === 0) {
      return;
    }
    const next = new Map(state.value);
    if (existing.labeled) {
      next.set(key, { labeled: true, override: {} });
    } else {
      next.delete(key);
    }
    state.value = next;
  };

  const availabilityOf = (entry: QueryLayerEntry): QueryLabelAvailability => {
    const run = results.runs.value.find(item => item.key === entry.key);
    return queryLabelAvailability(entry, resourceOf(entry.code), run, state.value.get(entry.key));
  };

  const targetOf = (key: string): LabelEditTarget => {
    const entry = entryOf(key);
    const resource = entry ? resourceOf(entry.code) : undefined;
    const resolved = resolvedOf(key);
    const existing: QueryLabelEntry | undefined = state.value.get(key);
    return {
      key,
      name: resource?.name ?? entry?.code ?? key,
      labeled: existing?.labeled ?? false,
      label: resolved?.current ?? null,
      fields: entry ? labelFieldsOf(entry.code) : [],
      placements: resource
        ? PLACEMENTS_OF[resource.geometry].map(placement => ({ key: placement, name: LABEL_PLACEMENTS[placement] }))
        : [],
      customized: Object.keys(existing?.override ?? {}).length > 0,
      setLabeled: labeled => setLabeled(key, labeled),
      set: patch => setLabel(key, patch),
      preview: (field, color) => previewColor(key, field, color),
      clearPreview,
      reset: () => resetLabel(key)
    };
  };

  const targets = computed(() =>
    queryLabelTargets({
      entries: layers.entries.value,
      runs: results.runs.value,
      currentKey: layers.current.value,
      resourceOf,
      labels: state.value,
      previews: previews.value,
      active: mode.value === 'query'
    })
  );

  const emphasis = computed((): QueryLabelEmphasis | null => {
    const selected = detail.selected.value;
    return selected ? { key: selected.layerCode, guid: selected.guid } : null;
  });

  return {
    state: shallowReadonly(state),
    availabilityOf,
    targetOf,
    setLabeled,
    setLabel,
    previewColor,
    clearPreview,
    resetLabel,
    deriveLabelsGroup: () => queryLabelsGroup(targets.value, emphasis.value),
    deriveSelectionLabelsGroup: () => querySelectionLabelsGroup(targets.value, emphasis.value)
  };
}
