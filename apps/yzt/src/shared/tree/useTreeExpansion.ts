import type { TreeInstance } from 'element-plus';
import { computed, nextTick, type Ref, shallowRef, watch } from 'vue';
import { defaultExpandedKeys, expandableKeys, type TreeAccess } from './default-expanded';

export interface TreeExpansionOptions<T> extends TreeAccess<T> {
  readonly tree: Readonly<Ref<TreeInstance | undefined>>;
  readonly nodes: () => readonly T[];
  /** 选中的、已添加的节点：只在定默认展开时读 */
  readonly isChosen?: (node: T) => boolean;
  /** 搜索的文字（去掉首尾空白）；有搜索的树要给 ElTree 传 filterNodeMethod */
  readonly keyword?: () => string;
}

/**
 * ElTree 的展开状态：节点第一次到达时按 defaultExpandedKeys 定，之后由用户决定，换数据重建节点后照旧；
 * 搜索时的展开、收起不记，清空搜索后回到原来的样子。
 * ElTree 要接 defaultExpandedKeys、autoExpandParent={false}、onNode-expand 和 onNode-collapse
 */
export function useTreeExpansion<T>(options: TreeExpansionOptions<T>) {
  const { tree, nodes, keyOf } = options;
  const keyword = () => options.keyword?.() ?? '';
  // null：节点还没到，没有定过
  const opened = shallowRef<ReadonlySet<string> | null>(null);
  const keys = computed(() => {
    const current = opened.value;
    return current ? expandableKeys(nodes(), options).filter(key => current.has(key)) : [];
  });

  function ensure() {
    if (opened.value === null && nodes().length > 0) {
      opened.value = new Set(defaultExpandedKeys(nodes(), options, options.isChosen));
    }
  }

  // 让树和记下的一致：Element 换数据、搜索时自己展开的也收回去
  function apply() {
    const current = opened.value;
    if (!tree.value || !current) {
      return;
    }
    for (const key of expandableKeys(nodes(), options)) {
      const node = tree.value.getNode(key);
      if (current.has(key)) {
        // 第二个参数为 false：不顺带展开上级
        node?.expand(null, false);
      } else {
        node?.collapse();
      }
    }
  }

  function sync() {
    const value = keyword();
    if (value !== '') {
      tree.value?.filter(value);
    } else {
      apply();
    }
  }

  watch(
    nodes,
    () => {
      ensure();
      void nextTick(sync);
    },
    { immediate: true }
  );
  watch(
    keyword,
    value => {
      tree.value?.filter(value);
      if (value === '') {
        apply();
      }
    },
    { flush: 'post' }
  );

  function change(key: string, open: boolean) {
    if (keyword() !== '' || !opened.value || opened.value.has(key) === open) {
      return;
    }
    const next = new Set(opened.value);
    if (open) {
      next.add(key);
    } else {
      next.delete(key);
    }
    opened.value = next;
  }

  return {
    /** 给 ElTree 的 defaultExpandedKeys */
    keys,
    onExpand: (node: T) => change(keyOf(node), true),
    onCollapse: (node: T) => change(keyOf(node), false),
    /** 另外展开这些分类，如新选中的节点的上级 */
    reveal: (added: readonly string[]) => {
      if (opened.value && added.some(key => !opened.value?.has(key))) {
        opened.value = new Set([...opened.value, ...added]);
        void nextTick(sync);
      }
    },
    /** 重新按默认展开，如弹窗每次打开时 */
    reset: () => {
      opened.value = null;
      ensure();
      void nextTick(sync);
    }
  };
}
