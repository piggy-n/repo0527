import { type ShallowRef, shallowReadonly, shallowRef } from 'vue';
import type { Resource } from '@/shared/resource-catalog/catalog';
import type { ObjectConditions } from '../conditions';
import {
  hasLayer,
  newEntry,
  type QueryLayerEntry,
  selectionOf,
  withAdded,
  withChecked,
  withConditions,
  withMoved,
  withRemoved,
  withReplaced,
  type YearSelection
} from '../query-layers';
import { layerCodeOf } from '../resource-fields';
import { MAX_QUERY_OBJECTS } from '../result-layers';

/** 资源目录里能看到的部分：代码和年份 */
export type ResourceYears = Pick<Resource, 'code' | 'years'>;

/** 点年份、资源这一行的结果：加入、移出了，或加入后会超过上限、整批没加（ADR 0188） */
export type LayerToggle = 'done' | 'full';

/** 查询对象（docs/modules/data-query.md）：加入、移出、拖动排序、当前对象和每个对象的属性条件 */
export interface QueryLayers {
  /** 从上到下；最上面的画在最上面 */
  readonly entries: Readonly<ShallowRef<readonly QueryLayerEntry[]>>;
  /** 当前对象：属性条件和结果区跟着它；新加入的成为当前，移出当前时换成第一个 */
  readonly current: Readonly<ShallowRef<string | null>>;
  readonly has: (code: string, year: number) => boolean;
  readonly selectionOf: (resource: ResourceYears) => YearSelection;
  /** 点年份标签：没加入时加入（放在最上面），加入了的移出 */
  readonly toggleYear: (code: string, year: number) => LayerToggle;
  /** 资源这一行：没全选时把缺的年份整批放到最上面（新的年份在前），全选时全部移出 */
  readonly toggleAll: (resource: ResourceYears) => LayerToggle;
  readonly setCurrent: (key: string) => void;
  /** 勾上或取消：只管预览和查询，不换当前对象 */
  readonly setChecked: (key: string, checked: boolean) => void;
  readonly moveTo: (key: string, to: number) => void;
  readonly remove: (key: string) => void;
  readonly setConditions: (key: string, conditions: ObjectConditions) => void;
  /** 用方案回填整批查询对象（可为仍留在结果中的对象保留原配色，上限按 MAX_QUERY_OBJECTS 截断） */
  readonly replace: (
    entries: readonly QueryLayerEntry[],
    currentKey?: string | null,
    preservedColors?: ReadonlyMap<string, string>
  ) => void;
  /** 清空列表 */
  readonly clear: () => void;
}

const descending = (years: readonly number[]) => years.toSorted((a, b) => b - a);

export function useQueryLayers(): QueryLayers {
  const entries = shallowRef<readonly QueryLayerEntry[]>([]);
  const current = shallowRef<string | null>(null);

  const commit = (next: readonly QueryLayerEntry[]) => {
    entries.value = next;
    if (!next.some(entry => entry.key === current.value)) {
      current.value = next[0]?.key ?? null;
    }
  };

  // 加入后超过上限时整批不加，不只加前几个（ADR 0188）
  const add = (code: string, years: readonly number[]): LayerToggle => {
    const fresh = years.filter(year => !hasLayer(entries.value, code, year));
    const first = fresh[0];
    if (first === undefined) {
      return 'done';
    }
    if (entries.value.length + fresh.length > MAX_QUERY_OBJECTS) {
      return 'full';
    }
    commit(withAdded(entries.value, fresh.map(year => newEntry(code, year))));
    current.value = layerCodeOf(code, first);
    return 'done';
  };

  return {
    entries: shallowReadonly(entries),
    current: shallowReadonly(current),
    has: (code, year) => hasLayer(entries.value, code, year),
    selectionOf: resource => selectionOf(entries.value, resource.code, resource.years),
    toggleYear: (code, year) => {
      if (hasLayer(entries.value, code, year)) {
        commit(withRemoved(entries.value, new Set([layerCodeOf(code, year)])));
        return 'done';
      }
      return add(code, [year]);
    },
    toggleAll: resource => {
      if (selectionOf(entries.value, resource.code, resource.years) === 'all') {
        commit(withRemoved(entries.value, new Set(resource.years.map(year => layerCodeOf(resource.code, year)))));
        return 'done';
      }
      return add(resource.code, descending(resource.years));
    },
    setCurrent: key => {
      if (entries.value.some(entry => entry.key === key)) {
        current.value = key;
      }
    },
    setChecked: (key, checked) => commit(withChecked(entries.value, key, checked)),
    moveTo: (key, to) => commit(withMoved(entries.value, key, to)),
    remove: key => commit(withRemoved(entries.value, new Set([key]))),
    setConditions: (key, conditions) => commit(withConditions(entries.value, key, conditions)),
    replace: (items, preferredCurrent = null, preservedColors) => {
      const next = withReplaced(items.slice(0, MAX_QUERY_OBJECTS), preservedColors);
      entries.value = next;
      current.value =
        preferredCurrent !== null && next.some(entry => entry.key === preferredCurrent)
          ? preferredCurrent
          : (next[0]?.key ?? null);
    },
    clear: () => commit([])
  };
}
