import { Plus, Search } from '@element-plus/icons-vue';
import { useEventListener } from '@vueuse/core';
import { ElAlert, ElButton, ElInput, ElMessage, ElMessageBox, ElTree, type TreeInstance } from 'element-plus';
import {
  computed,
  defineComponent,
  nextTick,
  onBeforeUnmount,
  onScopeDispose,
  type PropType,
  reactive,
  ref,
  type SlotsType,
  type VNodeChild,
  watch
} from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import type { DictionaryCategory } from '@/shared/dictionary/api';
import { useDeleteDictionaryNodeMutation, useDictionaryTreeQuery } from '@/shared/dictionary/queries';
import { findDictionary } from '@/shared/dictionary/tree';
import { EXCEL_ACCEPT } from '@/shared/file-transfer/excel';
import { ApiError } from '@/shared/http/errors';
import { revealInScroll } from '@/shared/map/layer-panel/scroll';
import { defaultExpandedKeys } from '@/shared/tree/default-expanded';
import { TreeAction, TreeRow } from '@/shared/tree-row/TreeRow';
import type { useDictionaryEditor } from '../composables/useDictionaryEditor';
import { useDictionaryImport } from '../composables/useDictionaryImport';
import styles from './Dictionary.module.scss';

/** 导航树的节点：分类下面是字典，字典是末级 */
interface NavNode {
  id: string;
  name: string;
  kind: 'category' | 'dictionary';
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
 * 字典项管理左侧的导航：搜索（直连后端 /zd-category/tree?keyword=）、新增分类、分类 → 字典两级树。
 * 点字典选中，点分类只展开收起；选中由外面持有（selected）
 */
export const DictionaryNav = defineComponent({
  name: 'DictionaryNav',
  props: {
    categories: { type: Array as PropType<readonly DictionaryCategory[]>, required: true },
    owner: { type: Object as PropType<ReturnType<typeof useDictionaryEditor>>, required: true },
    selected: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    select: (_id: string) => true,
    // 删掉了选中的字典：neighbor 是同分类里相邻的字典，没有时是 null
    removed: (_id: string, _neighbor: string | null) => true
  },
  // after：树下面的内容（单栏、一个字典都没有时放"暂无字典"和新增字典）
  slots: Object as SlotsType<{ after?: () => VNodeChild }>,
  setup(props, { emit, expose, slots }) {
    const sessionGuard = useSessionGuard();
    const session = useSessionStore();
    const deleteMutation = useDeleteDictionaryNodeMutation();
    const tree = ref<TreeInstance>();
    const scroll = ref<HTMLElement>();
    const query = ref('');
    const removing = ref(false);
    // 换了会话（含同一账号在别的标签页重新登录）时旧的删除不再清这个标志，这里清
    watch(
      () => session.token,
      () => {
        removing.value = false;
      },
      { flush: 'sync' }
    );
    const importer = useDictionaryImport();
    const fileInput = ref<HTMLInputElement>();
    // 点了导入、等着选文件的分类
    let importTarget: string | null = null;
    // 在 Element 的树之前接住树行上的按键
    useEventListener(scroll, 'keydown', onTreeKeydown, { capture: true });
    const keyword = computed(() => query.value.trim());
    // 非空搜索词防抖 300ms 后再走后端 /zd-category/tree?keyword=；清空时立即恢复全量分类树
    const searchKeyword = ref('');
    let searchTimer: ReturnType<typeof setTimeout> | null = null;
    function cancelSearchTimer() {
      if (searchTimer !== null) {
        clearTimeout(searchTimer);
        searchTimer = null;
      }
    }
    onScopeDispose(cancelSearchTimer);
    watch(keyword, value => {
      cancelSearchTimer();
      if (!value) {
        searchKeyword.value = '';
        return;
      }
      searchTimer = setTimeout(() => {
        searchTimer = null;
        searchKeyword.value = value;
      }, 300);
    });
    const searching = computed(() => searchKeyword.value !== '');
    const searchQuery = useDictionaryTreeQuery(searchKeyword, searching);
    // 不搜索时记展开的分类，默认只有选中的字典所在的（没有选中时是第一个有字典的）；
    // 搜索时全部展开、另记收起的，换关键字或清空时丢掉，清空后恢复搜索前的展开
    const opened = reactive(new Set<string>());
    let initialized = false;
    watch(
      [() => props.categories, () => props.selected],
      ([categories, selected], [, previous]) => {
        if (!initialized && categories.length > 0) {
          initialized = true;
          defaultExpandedKeys<DictionaryCategory | DictionaryCategory['dictionaries'][number]>(
            categories,
            { keyOf: node => node.id, childrenOf: node => ('dictionaries' in node ? node.dictionaries : undefined) },
            node => node.id === selected
          ).forEach(id => opened.add(id));
        } else if (selected && selected !== previous) {
          // 换了选中（删除后改选、地址里带来的）：露出它所在的分类
          const location = findDictionary(categories, selected);
          if (location) {
            opened.add(location.category.id);
          }
        }
      },
      { immediate: true }
    );
    const searchCollapsed = reactive(new Set<string>());
    watch(searchKeyword, () => searchCollapsed.clear());

    // 搜索结果到了才算；请求中显示的还是全量树，展开照旧
    const showingResult = computed(() => searching.value && searchQuery.data.value !== undefined);
    const activeCategories = computed(() => {
      if (!searching.value) {
        return props.categories;
      }
      if (searchQuery.data.value !== undefined) {
        return searchQuery.data.value;
      }
      // 首次搜索请求尚未返回时暂用全量树占位，避免请求中闪现"无匹配字典"；请求失败时不把全量树当搜索结果
      return searchQuery.isError.value ? [] : props.categories;
    });
    const nodes = computed<NavNode[]>(() =>
      activeCategories.value.map(category => ({
        id: category.id,
        name: category.name,
        kind: 'category' as const,
        children: category.dictionaries.map<NavNode>(dictionary => ({
          id: dictionary.id,
          name: dictionary.name,
          kind: 'dictionary'
        }))
      }))
    );
    const expandedKeys = computed(() =>
      nodes.value
        .filter(node => (showingResult.value ? !searchCollapsed.has(node.id) : opened.has(node.id)))
        .map(node => node.id)
    );
    function setOpen(id: string, open: boolean) {
      // 搜索时记的是收起的，平时记的是展开的
      const [set, add] = showingResult.value ? [searchCollapsed, !open] : [opened, open];
      if (add) {
        set.add(id);
      } else {
        set.delete(id);
      }
    }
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
      const location = findDictionary(props.categories, id);
      if (location) {
        opened.add(location.category.id);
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
      const hidden = findDictionary(props.categories, id) ? !visible(id) : !nodes.value.some(node => node.id === id);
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

    // 换了选中（点选、删除后改选、新增后选中）：让它露出来；不清空搜索，被滤掉时不留高亮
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
      const category = props.categories.find(entry => entry.id === id);
      // 正在往这个分类导入时不能删
      if (
        confirmingRemoval ||
        removing.value ||
        !category ||
        category.dictionaries.length > 0 ||
        importer.isImporting(id)
      ) {
        return;
      }
      const token = sessionGuard.capture();
      const message = `确定删除分类「${category.name}」吗？删除后不能恢复。`;
      if (!(await confirmRemoval('删除分类', message)) || !sessionGuard.isCurrent(token)) {
        return;
      }
      const index = props.categories.findIndex(entry => entry.id === id);
      const next = props.categories[index + 1] ?? props.categories[index - 1];
      removing.value = true;
      try {
        await deleteMutation.mutateAsync({ id, token });
        if (unmounted || !sessionGuard.isCurrent(token)) {
          return;
        }
        opened.delete(id);
        ElMessage.success('分类已删除');
        if (next) {
          void focusRow(next.id);
        }
      } catch (cause) {
        if (!unmounted && sessionGuard.isCurrent(token)) {
          ElMessage.error(cause instanceof ApiError ? cause.message : '删除失败，请重试');
        }
      } finally {
        if (sessionGuard.isCurrent(token)) {
          removing.value = false;
        }
      }
    }

    async function removeDictionary(id: string) {
      const before = findDictionary(props.categories, id);
      if (confirmingRemoval || removing.value || !before) {
        return;
      }
      const token = sessionGuard.capture();
      // 后端删除字典不级联：若下有字典项会返回「该分类下存在字典项，无法删除」，在下方错误提示展示
      const message = `确定删除字典「${before.dictionary.name}」吗？删除后不能恢复。`;
      if (!(await confirmRemoval('删除字典', message)) || !sessionGuard.isCurrent(token)) {
        return;
      }
      const location = findDictionary(props.categories, id);
      const siblings = location?.category.dictionaries ?? [];
      const index = siblings.findIndex(dictionary => dictionary.id === id);
      const neighbor = siblings[index + 1] ?? siblings[index - 1];
      const wasSelected = id === props.selected;
      removing.value = true;
      try {
        await deleteMutation.mutateAsync({
          id,
          token,
          onWritten: () => {
            if (!unmounted && wasSelected) {
              emit('removed', id, neighbor?.id ?? null);
            }
          }
        });
        if (unmounted || !sessionGuard.isCurrent(token)) {
          return;
        }
        ElMessage.success('字典已删除');
        const focus = neighbor && visible(neighbor.id) ? neighbor.id : location?.category.id;
        if (focus) {
          void focusRow(focus);
        }
      } catch (cause) {
        if (!unmounted && sessionGuard.isCurrent(token)) {
          ElMessage.error(cause instanceof ApiError ? cause.message : '删除失败，请重试');
        }
      } finally {
        if (sessionGuard.isCurrent(token)) {
          removing.value = false;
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

    function pickImportFile(categoryId: string) {
      importTarget = categoryId;
      fileInput.value?.click();
    }

    // 选好文件马上上传；清空输入框，同一个文件可以再选
    async function onImportFile(event: Event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) {
        return;
      }
      const file = input.files?.[0];
      const categoryId = importTarget;
      input.value = '';
      importTarget = null;
      if (!file || categoryId === null) {
        return;
      }
      const result = await importer.start(categoryId, file);
      if (result?.kind === 'done') {
        // 展开这个分类，导入的字典露出来
        opened.add(categoryId);
        searchCollapsed.delete(categoryId);
        ElMessage.success('导入成功');
      } else if (result?.kind === 'error') {
        ElMessage.error(result.message);
      }
    }

    function renderNode({ data }: { data: NavNode }) {
      const disabled = removing.value || props.owner.pending.value;
      if (data.kind === 'dictionary') {
        return (
          <TreeRow name={data.name}>
            {{
              actions: () => [
                <TreeAction
                  key="rename"
                  icon="tree-node-edit"
                  label="重命名"
                  ariaLabel={`重命名${data.name}`}
                  disabled={disabled}
                  onClick={() => props.owner.open('rename-dictionary', data.id)}
                />,
                <TreeAction
                  key="remove"
                  icon="trash"
                  label="删除"
                  ariaLabel={`删除${data.name}`}
                  danger
                  disabled={disabled}
                  onClick={() => void removeDictionary(data.id)}
                />
              ]
            }}
          </TreeRow>
        );
      }
      // 后端将分类与字典存在同一张表且不级联删除（有下级字典时返回「请先删除子分类」），有下级字典时不显示删除按钮，同资源目录树
      const hasChildren = (props.categories.find(entry => entry.id === data.id)?.dictionaries.length ?? 0) > 0;
      // 导入中操作一直显示，鼠标在系统的选择文件窗口里移走后也能看到转圈
      const importing = importer.isImporting(data.id);
      return (
        <TreeRow name={data.name} icon="menu-dictionary" open={importing}>
          {{
            actions: () => [
              <TreeAction
                key="add"
                icon="tree-node-add"
                label="新增字典"
                ariaLabel={`在${data.name}新增字典`}
                disabled={disabled}
                onClick={() => props.owner.open('add-dictionary', data.id)}
              />,
              <TreeAction
                key="import"
                icon="file-upload"
                label="导入"
                ariaLabel={`导入到${data.name}`}
                busy={importing}
                disabled={disabled}
                onClick={() => pickImportFile(data.id)}
              />,
              <TreeAction
                key="rename"
                icon="tree-node-edit"
                label="重命名"
                ariaLabel={`重命名${data.name}`}
                disabled={disabled}
                onClick={() => props.owner.open('rename-category', data.id)}
              />,
              !hasChildren && (
                <TreeAction
                  key="remove"
                  icon="trash"
                  label="删除"
                  ariaLabel={`删除${data.name}`}
                  danger
                  disabled={disabled || importing}
                  onClick={() => void removeCategory(data.id)}
                />
              )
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
          <ElButton
            type="primary"
            icon={Plus}
            disabled={removing.value || props.owner.pending.value}
            onClick={() => props.owner.open('add-category')}
          >
            新增分类
          </ElButton>
        </div>
        {searching.value && searchQuery.isError.value && (
          <ElAlert class={styles.notice} type="error" closable={false}>
            搜索失败
            <ElButton link type="primary" onClick={() => void searchQuery.refetch()}>
              重试
            </ElButton>
          </ElAlert>
        )}
        <input
          ref={fileInput}
          hidden
          type="file"
          accept={EXCEL_ACCEPT}
          aria-label="导入字典的 Excel 文件"
          onChange={(event: Event) => void onImportFile(event)}
        />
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
              onNode-collapse={(node: NavNode) => setOpen(node.id, false)}
              onNode-expand={(node: NavNode) => setOpen(node.id, true)}
            >
              {{ default: renderNode }}
            </ElTree>,
            slots.after && <div key="after">{slots.after()}</div>
          ] : (
            !(searching.value && searchQuery.isError.value) && (
              <p key="none" class={styles.navNone}>
                无匹配字典
              </p>
            )
          )}
        </div>
      </div>
    );
  }
});
