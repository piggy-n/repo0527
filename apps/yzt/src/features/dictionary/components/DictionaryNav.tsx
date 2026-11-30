import { Plus, Search } from '@element-plus/icons-vue';
import { useEventListener } from '@vueuse/core';
import { ElButton, ElInput, ElMessage, ElMessageBox, ElTree, type TreeInstance } from 'element-plus';
import {
  computed,
  defineComponent,
  nextTick,
  onBeforeUnmount,
  type PropType,
  reactive,
  ref,
  type SlotsType,
  type VNodeChild,
  watch
} from 'vue';
import { useDictionaryStore } from '@/shared/dictionary/store';
import { revealInScroll } from '@/shared/map/layer-panel/scroll';
import { TreeAction, TreeRow } from '@/shared/tree-row/TreeRow';
import type { useDictionaryEditor } from '../composables/useDictionaryEditor';
import styles from './Dictionary.module.scss';

/** 导航树的节点：分类下面是字典，字典是末级，带字典项的个数 */
interface NavNode {
  id: string;
  name: string;
  kind: 'category' | 'dictionary';
  count?: number;
  children?: NavNode[];
}

// 树行上的按键，在 Element 的树之前接住（捕获阶段）：
// - Element 只在有复选框时响应回车、空格：这里回车、空格同点击（选字典、展开收起分类）
// - Element 的左右键直接点这一行：字典行上左右键不换字典，左键回到所在分类；分类行照旧展开收起
function onTreeKeydown(event: KeyboardEvent) {
  const target = event.target;
  if (event.isComposing || !(target instanceof HTMLElement) || !target.classList.contains('el-tree-node')) {
    return;
  }
  const category = target.parentElement?.closest<HTMLElement>('.el-tree-node');
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    event.stopPropagation();
    const content = target.querySelector(':scope > .el-tree-node__content');
    if (content instanceof HTMLElement) {
      content.click();
    }
  } else if (category && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'ArrowLeft') {
      category.focus();
    }
  }
}

// Element 只在挂载时给第一行 tabindex=0，换数据重建的行都是 -1：没有时补上（当前节点露在外面就用它，否则第一行），
// 否则键盘 Tab 进不了树
function keepTabStop(root: unknown) {
  if (!(root instanceof HTMLElement)) {
    return;
  }
  const items = [...root.querySelectorAll<HTMLElement>('.el-tree-node[role="treeitem"]')];
  if (items.some(item => item.tabIndex === 0)) {
    return;
  }
  const current = items.find(
    item => item.classList.contains('is-current') && !item.parentElement?.closest('.el-tree-node:not(.is-expanded)')
  );
  (current ?? items[0])?.setAttribute('tabindex', '0');
}

// 树节点的外层元素（Element 在上面写了 data-key）
function nodeElement(root: unknown, id: string): HTMLElement | undefined {
  if (!(root instanceof HTMLElement)) {
    return undefined;
  }
  return [...root.querySelectorAll<HTMLElement>('.el-tree-node')].find(node => node.dataset.key === id);
}

/**
 * 字典项管理左侧的导航：搜索、新增分类、分类 → 字典两级树。分类行悬停出现新增字典、重命名、删除；
 * 字典行尾是字典项个数，悬停换成重命名、删除。点字典选中，点分类只展开收起；选中由外面持有（selected）
 */
export const DictionaryNav = defineComponent({
  name: 'DictionaryNav',
  props: {
    owner: { type: Object as PropType<ReturnType<typeof useDictionaryEditor>>, required: true },
    selected: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    select: (_id: string) => true,
    // 删掉了选中的字典（或它所在的分类）：neighbor 是同分类里相邻的字典，没有时是 null
    removed: (_id: string, _neighbor: string | null) => true
  },
  // after：树下面的内容（单栏、一个字典都没有时放"暂无字典"和新增字典）
  slots: Object as SlotsType<{ after?: () => VNodeChild }>,
  setup(props, { emit, expose, slots }) {
    const store = useDictionaryStore();
    const tree = ref<TreeInstance>();
    const scroll = ref<HTMLElement>();
    const query = ref('');
    // 在 Element 的树之前接住树行上的按键
    useEventListener(scroll, 'keydown', onTreeKeydown, { capture: true });
    const keyword = computed(() => query.value.trim().toLowerCase());
    // 收起的分类：不搜索时一份；搜索时另记一份，换关键字或清空时丢掉，清空后恢复搜索前的展开
    const collapsed = reactive(new Set<string>());
    const searchCollapsed = reactive(new Set<string>());
    watch(keyword, () => searchCollapsed.clear());

    // 匹配字典名或分类名；命中分类名时列出它的全部字典
    const nodes = computed<NavNode[]>(() => {
      const word = keyword.value;
      return store.categories.flatMap(category => {
        const categoryHit = word !== '' && category.name.toLowerCase().includes(word);
        const dictionaries = category.dictionaries.filter(
          dictionary => word === '' || categoryHit || dictionary.name.toLowerCase().includes(word)
        );
        if (word !== '' && !categoryHit && dictionaries.length === 0) {
          return [];
        }
        const children = dictionaries.map<NavNode>(dictionary => ({
          id: dictionary.id,
          name: dictionary.name,
          kind: 'dictionary',
          count: dictionary.items.length
        }));
        return [{ id: category.id, name: category.name, kind: 'category' as const, children }];
      });
    });
    const expandedKeys = computed(() =>
      nodes.value
        .filter(node => (keyword.value ? !searchCollapsed.has(node.id) : !collapsed.has(node.id)))
        .map(node => node.id)
    );
    const visible = (id: string) => nodes.value.some(node => node.children?.some(child => child.id === id));

    // 每次增删改、搜索都会换一份数据重建节点：重建后按记下的状态展开、收起，高亮只跟外面的选中走
    function applyTreeState() {
      const instance = tree.value;
      if (!instance) {
        return;
      }
      const keys = new Set(expandedKeys.value);
      for (const data of nodes.value) {
        const node = instance.getNode(data.id);
        if (keys.has(data.id) && !node.expanded) {
          node.expand();
        } else if (!keys.has(data.id) && node.expanded) {
          node.collapse();
        }
      }
      instance.setCurrentKey(props.selected && visible(props.selected) ? props.selected : undefined, false);
      keepTabStop(instance.$el);
    }
    watch([nodes, expandedKeys], () => void nextTick(applyTreeState));

    /** 展开所在分类（搜索时那份收起记录也去掉），只滚动导航自己的滚动区让它露出来；不动搜索 */
    async function show(id: string) {
      const location = store.findDictionary(id);
      if (location) {
        collapsed.delete(location.category.id);
        searchCollapsed.delete(location.category.id);
      }
      await nextTick();
      applyTreeState();
      const content = nodeElement(tree.value?.$el, id)?.querySelector(':scope > .el-tree-node__content');
      if (content instanceof HTMLElement) {
        revealInScroll(content);
      }
    }

    /** 让新增的字典或分类露出来：被搜索滤掉时先清空搜索 */
    function reveal(id: string) {
      const hidden = store.findDictionary(id) ? !visible(id) : !nodes.value.some(node => node.id === id);
      if (hidden) {
        query.value = '';
      }
      return show(id);
    }

    /** 焦点放到导航里的这一行（单栏从字典项"返回"、删除以后），免得焦点随按钮消失 */
    async function focusRow(id: string) {
      await show(id);
      nodeElement(tree.value?.$el, id)?.focus({ preventScroll: true });
    }

    expose({ reveal, focusRow });

    // 换了选中（点选、删除后改选、从查询配置跳来）：让它露出来；不清空搜索，被滤掉时不留高亮
    watch(
      () => props.selected,
      selected => {
        if (selected) {
          void show(selected);
        } else {
          void nextTick(applyTreeState);
        }
      },
      { immediate: true }
    );

    // ElMessageBox 不随组件卸载关闭：卸载时只关掉本组件打开的确认框
    let confirmingRemoval = false;
    let unmounted = false;
    onBeforeUnmount(() => {
      unmounted = true;
      if (confirmingRemoval) {
        ElMessageBox.close();
      }
    });

    async function confirmRemoval(title: string, message: string): Promise<boolean> {
      confirmingRemoval = true;
      try {
        await ElMessageBox.confirm(<p class={styles.confirmText}>{message}</p>, title, {
          type: 'warning',
          confirmButtonText: '删除'
        });
        return !unmounted;
      } catch {
        // 点了取消、关闭，或组件卸载时被关闭
        return false;
      } finally {
        confirmingRemoval = false;
      }
    }

    async function removeCategory(id: string) {
      const category = store.categories.find(entry => entry.id === id);
      if (confirmingRemoval || !category) {
        return;
      }
      const count = category.dictionaries.length;
      const message =
        count > 0
          ? `确定删除分类「${category.name}」吗？其中的 ${count} 个字典和它们的字典项会一起删除，删除后不能恢复。`
          : `确定删除分类「${category.name}」吗？删除后不能恢复。`;
      if (!(await confirmRemoval('删除分类', message))) {
        return;
      }
      const selected = props.selected;
      const hadSelected = selected !== null && store.findDictionary(selected)?.category.id === id;
      // 删完焦点落到后一个分类，没有就前一个，不随删除按钮一起消失
      const index = store.categories.findIndex(entry => entry.id === id);
      const next = store.categories[index + 1] ?? store.categories[index - 1];
      if (store.removeCategory(id)) {
        collapsed.delete(id);
        ElMessage.success('分类已删除');
        if (hadSelected) {
          emit('removed', selected, null);
        }
        if (next) {
          void focusRow(next.id);
        }
      }
    }

    async function removeDictionary(id: string) {
      const before = store.findDictionary(id);
      if (confirmingRemoval || !before) {
        return;
      }
      const count = before.dictionary.items.length;
      const message =
        count > 0
          ? `确定删除字典「${before.dictionary.name}」吗？其中的 ${count} 个字典项会一起删除，删除后不能恢复。`
          : `确定删除字典「${before.dictionary.name}」吗？删除后不能恢复。`;
      if (!(await confirmRemoval('删除字典', message))) {
        return;
      }
      // 等确认的时候字典可能变了，按现在的顺序找相邻的
      const location = store.findDictionary(id);
      const siblings = location?.category.dictionaries ?? [];
      const index = siblings.findIndex(dictionary => dictionary.id === id);
      const neighbor = siblings[index + 1] ?? siblings[index - 1];
      if (store.removeDictionary(id)) {
        ElMessage.success('字典已删除');
        if (id === props.selected) {
          emit('removed', id, neighbor?.id ?? null);
        }
        // 焦点落到相邻的字典（被搜索滤掉时落到所在分类），不随删除按钮一起消失
        const focus = neighbor && visible(neighbor.id) ? neighbor.id : location?.category.id;
        if (focus) {
          void focusRow(focus);
        }
      }
    }

    function selectNode(node: NavNode) {
      if (node.kind === 'dictionary') {
        emit('select', node.id);
      }
      // 点分类只展开收起，高亮留在原来的字典上
      void nextTick(applyTreeState);
    }

    function renderNode({ data }: { data: NavNode }) {
      if (data.kind === 'dictionary') {
        return (
          <TreeRow name={data.name} count={data.count}>
            {{
              actions: () => [
                <TreeAction
                  key="rename"
                  icon="tree-node-edit"
                  label="重命名"
                  ariaLabel={`重命名${data.name}`}
                  onClick={() => props.owner.open('rename-dictionary', data.id)}
                />,
                <TreeAction
                  key="remove"
                  icon="trash"
                  label="删除"
                  ariaLabel={`删除${data.name}`}
                  danger
                  onClick={() => void removeDictionary(data.id)}
                />
              ]
            }}
          </TreeRow>
        );
      }
      return (
        <TreeRow name={data.name} icon="menu-dictionary">
          {{
            actions: () => [
              <TreeAction
                key="add"
                icon="tree-node-add"
                label="新增字典"
                ariaLabel={`在${data.name}新增字典`}
                onClick={() => props.owner.open('add-dictionary', data.id)}
              />,
              <TreeAction
                key="rename"
                icon="tree-node-edit"
                label="重命名"
                ariaLabel={`重命名${data.name}`}
                onClick={() => props.owner.open('rename-category', data.id)}
              />,
              <TreeAction
                key="remove"
                icon="trash"
                label="删除"
                ariaLabel={`删除${data.name}`}
                danger
                onClick={() => void removeCategory(data.id)}
              />
            ]
          }}
        </TreeRow>
      );
    }

    return () => (
      <div class={styles.nav}>
        <div class={styles.navBar}>
          <ElInput
            modelValue={query.value}
            onUpdate:modelValue={(value: string) => {
              query.value = value;
            }}
            placeholder="搜索字典"
            prefixIcon={Search}
            clearable
            aria-label="搜索字典"
          />
          <ElButton type="primary" icon={Plus} onClick={() => props.owner.open('add-category')}>
            新增分类
          </ElButton>
        </div>
        <div ref={scroll} class={styles.navScroll}>
          {nodes.value.length > 0 ? [
            <ElTree
              key="tree"
              class={styles.tree}
              ref={tree}
              data={nodes.value}
              props={{
                label: 'name',
                children: 'children',
                // 没有字典的分类也按分组显示（Element 只给有下级的加粗）
                class: (data: { kind?: unknown }) => (data.kind === 'category' ? styles.categoryNode : '')
              }}
              nodeKey="id"
              defaultExpandedKeys={expandedKeys.value}
              autoExpandParent={false}
              highlightCurrent
              onNode-click={selectNode}
              onNode-collapse={(node: NavNode) => (keyword.value ? searchCollapsed : collapsed).add(node.id)}
              onNode-expand={(node: NavNode) => (keyword.value ? searchCollapsed : collapsed).delete(node.id)}
            >
              {{ default: renderNode }}
            </ElTree>,
            slots.after && <div key="after">{slots.after()}</div>
          ] : (
            <p key="none" class={styles.navNone}>
              无匹配字典
            </p>
          )}
        </div>
      </div>
    );
  }
});
