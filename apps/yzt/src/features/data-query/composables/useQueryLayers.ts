import { type ShallowRef, shallowReadonly, shallowRef } from 'vue';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { EMPTY_CONDITIONS, type ObjectConditions } from '../conditions';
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
  type YearSelection
} from '../query-layers';
import { layerCodeOf } from '../resource-fields';

/** 资源目录里能看到的部分：代码和年份 */
export type ResourceYears = Pick<Resource, 'code' | 'years'>;

/** 查询对象（docs/modules/data-query.md）：加入、移出、拖动排序、当前对象和每个对象的属性条件 */
export interface QueryLayers {
  /** 从上到下；最上面的画在最上面 */
  readonly entries: Readonly<ShallowRef<readonly QueryLayerEntry[]>>;
  /** 当前对象：属性条件和结果区跟着它；新加入的成为当前，移出当前时换成第一个 */
  readonly current: Readonly<ShallowRef<string | null>>;
  readonly has: (code: string, year: number) => boolean;
  readonly selectionOf: (resource: ResourceYears) => YearSelection;
  /** 点年份标签：没加入时加入（放在最上面），加入了的移出 */
  readonly toggleYear: (code: string, year: number) => void;
  /** 资源这一行：没全选时把缺的年份整批放到最上面（新的年份在前），全选时全部移出 */
  readonly toggleAll: (resource: ResourceYears) => void;
  readonly setCurrent: (key: string) => void;
  /** 勾上或取消：只管预览和查询，不换当前对象 */
  readonly setChecked: (key: string, checked: boolean) => void;
  readonly moveTo: (key: string, to: number) => void;
  readonly remove: (key: string) => void;
  readonly setConditions: (key: string, conditions: ObjectConditions) => void;
  /** 清掉全部对象的条件（重置） */
  readonly clearConditions: () => void;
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

  const add = (code: string, years: readonly number[]) => {
    const fresh = years.filter(year => !hasLayer(entries.value, code, year));
    const first = fresh[0];
    if (first === undefined) {
      return;
    }
    commit(withAdded(entries.value, fresh.map(year => newEntry(code, year))));
    current.value = layerCodeOf(code, first);
  };

  return {
    entries: shallowReadonly(entries),
    current: shallowReadonly(current),
    has: (code, year) => hasLayer(entries.value, code, year),
    selectionOf: resource => selectionOf(entries.value, resource.code, resource.years),
    toggleYear: (code, year) => {
      if (hasLayer(entries.value, code, year)) {
        commit(withRemoved(entries.value, new Set([layerCodeOf(code, year)])));
      } else {
        add(code, [year]);
      }
    },
    toggleAll: resource => {
      if (selectionOf(entries.value, resource.code, resource.years) === 'all') {
        commit(withRemoved(entries.value, new Set(resource.years.map(year => layerCodeOf(resource.code, year)))));
      } else {
        add(resource.code, descending(resource.years));
      }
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
    clearConditions: () => {
      let next = entries.value;
      for (const entry of entries.value) {
        next = withConditions(next, entry.key, EMPTY_CONDITIONS);
      }
      commit(next);
    },
    clear: () => commit([])
  };
}
