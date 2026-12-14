import { ElCheckbox, ElDatePicker, ElInput, ElInputNumber, ElOption, ElSelect, ElTreeSelect } from 'element-plus';
import { computed, defineComponent, type PropType, ref } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import type { AttributeField, FieldOption } from '../api';
import {
  type FieldValue,
  JOIN_LABELS,
  OPERATOR_LABELS,
  TEXT_OPERATORS,
  type TextItem,
  type TextOperator
} from '../conditions';
import styles from './ConditionForm.module.scss';

const TREE_PROPS = { value: 'key', label: 'name', children: 'children' } as const;

// 字典树节点：给重复的 code 分配唯一内部 key，避免父子或空代码重名时 ElTreeSelect 键冲突
interface TreeOption {
  readonly key: string;
  readonly code: string;
  readonly name: string;
  readonly children: readonly TreeOption[];
}

interface TreeModel {
  readonly nodes: readonly TreeOption[];
  readonly byKey: ReadonlyMap<string, TreeOption>;
  readonly leafKeysByCode: ReadonlyMap<string, readonly string[]>;
  readonly allLeaves: readonly string[];
}

function collectLeafCodes(option: TreeOption): string[] {
  return option.children.length === 0 ? [option.code] : option.children.flatMap(collectLeafCodes);
}

function buildTreeModel(options: readonly FieldOption[]): TreeModel {
  const seenKeys = new Set<string>();
  const byKey = new Map<string, TreeOption>();
  const leafKeysByCode = new Map<string, string[]>();
  const leafCodes: string[] = [];
  let duplicateId = 1;

  const visit = (items: readonly FieldOption[]): TreeOption[] =>
    items.map(item => {
      let key = item.code;
      while (seenKeys.has(key)) {
        key = `${item.code}\0${duplicateId++}`;
      }
      seenKeys.add(key);
      const children = visit(item.children);
      const node: TreeOption = { key, code: item.code, name: item.name, children };
      byKey.set(key, node);
      if (children.length === 0) {
        const list = leafKeysByCode.get(item.code) ?? [];
        list.push(key);
        leafKeysByCode.set(item.code, list);
        leafCodes.push(item.code);
      }
      return node;
    });

  return { nodes: visit(options), byKey, leafKeysByCode, allLeaves: [...new Set(leafCodes)] };
}

// 收起的 +N 悬停列出其余选项：限宽限高、里面滚动，不横跨整屏
const TAG_TOOLTIP = { popperClass: styles.tagTooltip } as const;

// 字典树按名称搜索：命中的节点显示，ElTree 会连带显示它的上级
const matchesName = (keyword: string, data: Record<string, unknown>) =>
  keyword === '' || String(data.name).includes(keyword);

// ElTreeSelect 从树上转出的方法里用到的
interface TreeFilter {
  readonly filter?: (keyword: string) => void;
}

const isRange = (value: unknown): value is [string, string] =>
  Array.isArray(value) && value.length === 2 && value.every(item => typeof item === 'string');

/** 一个字段的控件：选择框（字典项，可以选一组）、输入框（几项，或 / 且）、面积型（最小~最大）、日期型（起止） */
export const FieldControl = defineComponent({
  name: 'FieldControl',
  props: {
    field: { type: Object as PropType<AttributeField>, required: true },
    value: { type: Object as PropType<FieldValue>, required: true }
  },
  emits: {
    update: (value: FieldValue) => typeof value === 'object'
  },
  setup(props, { emit }) {
    const tree = ref<TreeFilter>();
    const keyword = ref('');
    const treeModel = computed(() => buildTreeModel(props.field.options));
    const search = (value: string) => {
      keyword.value = value;
      tree.value?.filter?.(value.trim());
    };
    const emitCodes = (codes: readonly string[]) => emit('update', { control: 'SELECT', values: codes });
    const selectedKeys = (values: readonly string[]) =>
      values.flatMap(code => treeModel.value.leafKeysByCode.get(code) ?? [code]);
    // 多个末级节点共享同一个 code 时，任意一个被取消勾选（点复选框或标签 ×）即取消该 code，避免立即弹回
    const updateFromKeys = (nextKeys: readonly string[], previousValues: readonly string[]) => {
      const nextSet = new Set(nextKeys);
      const removedCodes = new Set<string>();
      const { byKey, leafKeysByCode } = treeModel.value;
      for (const code of previousValues) {
        const leafKeys = leafKeysByCode.get(code);
        if (leafKeys && leafKeys.length > 1 && leafKeys.some(key => !nextSet.has(key))) {
          removedCodes.add(code);
        }
      }
      const result = nextKeys.flatMap(key => {
        const node = byKey.get(key);
        return node ? collectLeafCodes(node) : [key];
      });
      emitCodes([...new Set(result)].filter(code => !removedCodes.has(code)));
    };

    const renderSelectHeader = (values: readonly string[]) => {
      const { allLeaves } = treeModel.value;
      const total = allLeaves.length;
      const chosenSet = new Set(values);
      const chosen = allLeaves.filter(code => chosenSet.has(code)).length;
      return (
        <div class={styles.dictHead}>
          <ElInput
            modelValue={keyword.value}
            size="small"
            clearable
            placeholder="搜索"
            aria-label={`搜索${props.field.name}`}
            onUpdate:modelValue={search}
          />
          <ElCheckbox
            modelValue={total > 0 && chosen === total}
            indeterminate={chosen > 0 && chosen < total}
            aria-label={`全选${props.field.name}`}
            onUpdate:modelValue={(checked: string | number | boolean) => emitCodes(checked === true ? allLeaves : [])}
          >
            全选
          </ElCheckbox>
        </div>
      );
    };

    const renderInput = (items: readonly TextItem[], join: 'AND' | 'OR') => {
      const label = props.field.name;
      const setItems = (next: readonly TextItem[]) => emit('update', { control: 'INPUT', items: next, join });
      const setItem = (index: number, patch: Partial<TextItem>) => {
        const item = items[index];
        if (item) {
          setItems(items.with(index, { ...item, ...patch }));
        }
      };
      // 且 / 或画在这一项下面的空隙里：几项的正中间，单数时偏上一格，不压住哪一项的连线
      const joinAfter = Math.floor(items.length / 2) - 1;
      return (
        <div class={[styles.multi, items.length > 1 && styles.group]}>
          {items.map((item, index) => [
            <div key={`item-${index}`} class={styles.row}>
              {/* 同一字段的几项只有一个且 / 或，整组一起（不混用，免得要加括号分先后）；只画一个，放在竖线中间的那道空隙上（用户 2026-12-09） */}
              {items.length > 1 && index === joinAfter && (
                <button
                  key="join"
                  type="button"
                  class={styles.join}
                  aria-label={`${label}的几项之间：${JOIN_LABELS[join]}，点击切换`}
                  onClick={() => emit('update', { control: 'INPUT', items, join: join === 'OR' ? 'AND' : 'OR' })}
                >
                  {JOIN_LABELS[join]}
                </button>
              )}
              <ElInput
                class={styles.input}
                modelValue={item.text}
                clearable
                placeholder="请输入"
                aria-label={label}
                onUpdate:modelValue={(text: string) => setItem(index, { text })}
              >
                {{
                  prepend: () => (
                    <ElSelect
                      class={styles.operator}
                      modelValue={item.operator}
                      aria-label={`${label}的运算`}
                      onUpdate:modelValue={(operator: TextOperator) => setItem(index, { operator })}
                    >
                      {TEXT_OPERATORS.map(operator => (
                        <ElOption key={operator} value={operator} label={OPERATOR_LABELS[operator]} />
                      ))}
                    </ElSelect>
                  )
                }}
              </ElInput>
              {items.length > 1 && (
                <button
                  type="button"
                  class={styles.itemRemove}
                  aria-label={`删除${label}的第 ${index + 1} 项`}
                  onClick={() => setItems(items.filter((_, other) => other !== index))}
                >
                  <SvgIcon name="close" size={12} />
                </button>
              )}
            </div>
          ])}
          <button
            type="button"
            class={styles.itemAdd}
            onClick={() => setItems([...items, { operator: 'LIKE', text: '' }])}
          >
            + 再加一项
          </button>
        </div>
      );
    };

    return () => {
      const { field, value } = props;
      switch (value.control) {
        case 'SELECT':
          return (
            <ElTreeSelect
              ref={tree}
              class={styles.control}
              popperClass={styles.dictPopper}
              modelValue={selectedKeys(value.values)}
              data={treeModel.value.nodes as unknown as Record<string, unknown>[]}
              props={TREE_PROPS}
              nodeKey="key"
              multiple
              showCheckbox
              filterNodeMethod={matchesName}
              clearable
              collapseTags
              collapseTagsTooltip
              tagTooltip={TAG_TOOLTIP}
              maxCollapseTags={2}
              placeholder="请选择"
              aria-label={field.name}
              // ElTreeSelect 的类型没有声明这个事件
              {...{
                'onUpdate:modelValue': (keys: unknown) =>
                  updateFromKeys(Array.isArray(keys) ? keys.map(String) : [], value.values),
                // 关上时清掉搜索，下次打开是整棵树
                onVisibleChange: (visible: boolean) => {
                  if (!visible && keyword.value !== '') {
                    search('');
                  }
                }
              }}
            >
              {{ header: () => renderSelectHeader(value.values) }}
            </ElTreeSelect>
          );
        case 'INPUT':
          return renderInput(value.items, value.join);
        case 'AREA':
          return (
            <div class={styles.range}>
              <ElInputNumber
                modelValue={value.min ?? undefined}
                min={0}
                controls={false}
                placeholder="最小"
                aria-label={`${field.name}最小`}
                onUpdate:modelValue={(min: number | undefined | null) =>
                  emit('update', { ...value, min: min ?? null })
                }
              />
              <span class={styles.dash}>~</span>
              <ElInputNumber
                modelValue={value.max ?? undefined}
                min={0}
                controls={false}
                placeholder="最大"
                aria-label={`${field.name}最大`}
                onUpdate:modelValue={(max: number | undefined | null) =>
                  emit('update', { ...value, max: max ?? null })
                }
              />
            </div>
          );
        case 'DATE':
          break;
      }
      return (
        <ElDatePicker
          class={styles.control}
          modelValue={value.range ? [...value.range] : null}
          type="daterange"
          valueFormat="YYYY-MM-DD"
          rangeSeparator="~"
          startPlaceholder="开始日期"
          endPlaceholder="结束日期"
          aria-label={field.name}
          onUpdate:modelValue={(range: unknown) =>
            emit('update', { control: 'DATE', range: isRange(range) ? [range[0], range[1]] : null })
          }
        />
      );
    };
  }
});
