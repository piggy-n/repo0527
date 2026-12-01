import { type ShallowRef, shallowReadonly, shallowRef } from 'vue';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { type Condition, newCondition } from '../conditions';
import type { ConditionField } from '../layer-fields';
import {
  hasLayer,
  type MoveTarget,
  moveIndex,
  newEntry,
  type QueryLayerEntry,
  selectionOf,
  withAdded,
  withMoved,
  withRemoved,
  withUpdated,
  type YearSelection
} from '../query-layers';
import { layerCodeOf, resourceFieldsOf } from '../resource-fields';

/** 条件里能改的部分 */
export type ConditionPatch = Partial<Pick<Condition, 'value' | 'operator' | 'link'>>;

/** 资源目录里能看到的部分：代码和年份 */
export type ResourceYears = Pick<Resource, 'code' | 'years'>;

/** 数据查询的图层列表（ADR 0176 第 3～5 节）：加入、移出、排序、显隐和每个图层的筛选条件 */
export interface QueryLayers {
  /** 从上到下；最上面的画在最上面、结果页签排在最前 */
  readonly entries: Readonly<ShallowRef<readonly QueryLayerEntry[]>>;
  /** 选中的行：工具栏的移动对着它；新加入的选中最上面那个，移出时取消 */
  readonly selected: Readonly<ShallowRef<string | null>>;
  readonly has: (code: string, year: number) => boolean;
  readonly selectionOf: (resource: ResourceYears) => YearSelection;
  /** 点年份标签：没加入时加入（放在最上面，带上这个资源默认显示的条件），加入了的移出 */
  readonly toggleYear: (code: string, year: number) => void;
  /** 资源的复选框：没全选时把缺的年份整批放到最上面（新的年份在前），全选时全部移出 */
  readonly toggleAll: (resource: ResourceYears) => void;
  readonly select: (key: string | null) => void;
  readonly setVisible: (key: string, visible: boolean) => void;
  readonly moveTo: (key: string, to: number) => void;
  /** 工具栏的上移、下移、置顶、置底；到头时不动 */
  readonly move: (key: string, target: MoveTarget) => void;
  readonly canMove: (key: string, target: MoveTarget) => boolean;
  readonly remove: (key: string) => void;
  /** 资源登记的全部条件字段；没登记时为空 */
  readonly fieldsOf: (key: string) => readonly ConditionField[];
  /** 还能加的字段：已经加过的不再出现 */
  readonly remainingFields: (key: string) => readonly ConditionField[];
  readonly addCondition: (key: string, field: string) => void;
  readonly removeCondition: (key: string, condition: number) => void;
  readonly updateCondition: (key: string, condition: number, patch: ConditionPatch) => void;
  /** 清空列表（重置） */
  readonly clear: () => void;
}

const descending = (years: readonly number[]) => years.toSorted((a, b) => b - a);

const fieldsOfCode = (code: string) => resourceFieldsOf(code)?.fields ?? [];

export function useQueryLayers(): QueryLayers {
  const entries = shallowRef<readonly QueryLayerEntry[]>([]);
  const selected = shallowRef<string | null>(null);
  let nextCondition = 1;

  const defaultConditions = (code: string) =>
    fieldsOfCode(code)
      .filter(field => 'shown' in field && field.shown === true)
      .map(field => newCondition(field, nextCondition++));

  const commit = (next: readonly QueryLayerEntry[]) => {
    entries.value = next;
    if (selected.value !== null && !next.some(entry => entry.key === selected.value)) {
      selected.value = null;
    }
  };

  const entryOf = (key: string) => {
    const entry = entries.value.find(item => item.key === key);
    if (!entry) {
      throw new Error(`图层列表里没有 ${key}`);
    }
    return entry;
  };

  const add = (code: string, years: readonly number[]) => {
    const fresh = years.filter(year => !hasLayer(entries.value, code, year));
    const first = fresh[0];
    if (first === undefined) {
      return;
    }
    commit(withAdded(entries.value, fresh.map(year => newEntry(code, year, defaultConditions(code)))));
    selected.value = layerCodeOf(code, first);
  };

  const setConditions = (key: string, conditions: readonly Condition[]) => {
    commit(withUpdated(entries.value, key, { conditions }));
  };

  return {
    entries: shallowReadonly(entries),
    selected: shallowReadonly(selected),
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
    select: key => {
      selected.value = key !== null && entries.value.some(entry => entry.key === key) ? key : null;
    },
    setVisible: (key, visible) => commit(withUpdated(entries.value, key, { visible })),
    moveTo: (key, to) => commit(withMoved(entries.value, key, to)),
    move: (key, target) => {
      const to = moveIndex(entries.value, key, target);
      if (to !== null) {
        commit(withMoved(entries.value, key, to));
      }
    },
    canMove: (key, target) => moveIndex(entries.value, key, target) !== null,
    remove: key => commit(withRemoved(entries.value, new Set([key]))),
    fieldsOf: key => fieldsOfCode(entryOf(key).code),
    remainingFields: key => {
      const entry = entryOf(key);
      const used = new Set(entry.conditions.map(({ field }) => field.field));
      return fieldsOfCode(entry.code).filter(({ field }) => !used.has(field));
    },
    addCondition: (key, code) => {
      const entry = entryOf(key);
      const field = fieldsOfCode(entry.code).find(item => item.field === code);
      if (!field) {
        throw new Error(`${key} 没有字段 ${code}`);
      }
      setConditions(key, [...entry.conditions, newCondition(field, nextCondition++)]);
    },
    removeCondition: (key, condition) => {
      setConditions(key, entryOf(key).conditions.filter(item => item.key !== condition));
    },
    updateCondition: (key, condition, patch) => {
      const { conditions } = entryOf(key);
      const index = conditions.findIndex(item => item.key === condition);
      const current = conditions[index];
      if (current) {
        setConditions(key, conditions.with(index, { ...current, ...patch }));
      }
    },
    clear: () => {
      commit([]);
    }
  };
}
