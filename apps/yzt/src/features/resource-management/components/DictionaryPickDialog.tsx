import { Search } from '@element-plus/icons-vue';
import { MxSection, MxTitle } from '@mx/ui';
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElRadio,
  ElTable,
  ElTableColumn,
  ElTree,
  type TreeInstance
} from 'element-plus';
import { computed, defineComponent, nextTick, type PropType, ref, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { dictionaryItemTree } from '@/shared/dictionary/item-tree';
import { useDictionaryItemsQuery, useDictionaryTreeQuery } from '@/shared/dictionary/queries';
import { findDictionary } from '@/shared/dictionary/tree';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { revealInScroll } from '@/shared/map/layer-panel/scroll';
import { matchesNameOrAncestor } from '@/shared/tree/match-name';
import { useTreeExpansion } from '@/shared/tree/useTreeExpansion';
import type { useQueryConfig } from '../composables/useQueryConfig';
import styles from './DictionaryPickDialog.module.scss';

/** 树的节点：分类下面是字典，只有字典能选 */
interface PickNode {
  id: string;
  name: string;
  kind: 'category' | 'dictionary';
  children?: PickNode[];
}

/**
 * 给字段关联字典：弹窗打开时按需读取分类树与字典项预览；所有已关联字段均可点"解除关联"。
 * 确认或解除后调用后端 bind-dict 接口，由后端同步更新控件类型与字典名称
 */
export const DictionaryPickDialog = defineComponent({
  name: 'DictionaryPickDialog',
  props: {
    owner: { type: Object as PropType<ReturnType<typeof useQueryConfig>>, required: true }
  },
  setup(props) {
    const tree = ref<TreeInstance>();
    const chosen = ref<string | null>(null);
    const open = computed(() => props.owner.linking.value !== null);
    const row = computed(() => props.owner.linkingRow.value);

    // 弹窗打开时才读取分类树与字典项，关闭时不发请求
    const treeQuery = useDictionaryTreeQuery(undefined, open);
    const categories = computed(() => treeQuery.data.value ?? []);
    const itemsQuery = useDictionaryItemsQuery(() => (open.value ? chosen.value : null));
    const showTreeLoading = useDelayedFlag(() => treeQuery.isLoading.value);
    const showItemsLoading = useDelayedFlag(() => itemsQuery.isLoading.value);
    const showSubmitting = useDelayedFlag(() => props.owner.linkPending.value);

    const nodes = computed<PickNode[]>(() =>
      categories.value.map(category => ({
        id: category.id,
        name: category.name,
        kind: 'category',
        children: category.dictionaries.map(dictionary => ({
          id: dictionary.id,
          name: dictionary.name,
          kind: 'dictionary'
        }))
      }))
    );
    const keyword = ref('');
    // 默认展开当前关联的字典所在的分类，没有关联时展开第一个
    const expansion = useTreeExpansion<PickNode>({
      tree,
      nodes: () => nodes.value,
      keyOf: node => node.id,
      childrenOf: node => node.children,
      isChosen: node => node.id === chosen.value,
      keyword: () => keyword.value.trim()
    });
    const preview = computed(() => (chosen.value ? findDictionary(categories.value, chosen.value)?.dictionary : undefined));
    const previewItems = computed(() =>
      itemsQuery.data.value?.categoryId === chosen.value ? itemsQuery.data.value.items : []
    );
    // 预览按级缩进、全部展开（只读，不记收起）
    const previewRows = computed(() => dictionaryItemTree(previewItems.value));
    const title = computed(() => `${row.value?.name || row.value?.code || ''}关联字典`);

    const opened = ref(false);
    let revealed = false;

    // 打开时预选当前关联的字典，从空的搜索、默认的展开开始
    watch(
      () => props.owner.linking.value,
      linking => {
        revealed = false;
        if (linking !== null) {
          chosen.value = row.value?.dictionaryId ?? null;
          keyword.value = '';
          expansion.reset();
        } else {
          opened.value = false;
        }
      }
    );

    function choose(node: PickNode) {
      if (node.kind === 'dictionary' && !props.owner.linkPending.value) {
        chosen.value = node.id;
      }
    }

    // 打开动画结束且分类树渲染后，把当前关联的字典滚到看得见；冷启动时接口可能晚于动画结束
    function revealChosen() {
      if (revealed || !opened.value || nodes.value.length === 0) {
        return;
      }
      const root: unknown = tree.value?.$el;
      const checked = root instanceof HTMLElement ? root.querySelector('.el-radio.is-checked') : null;
      if (checked instanceof HTMLElement) {
        revealed = true;
        revealInScroll(checked);
      }
    }

    watch(
      () => [opened.value, nodes.value.length, props.owner.linking.value] as const,
      ([isOpened, count, linking]) => {
        if (isOpened && count > 0 && linking !== null && !revealed) {
          void nextTick(revealChosen);
        }
      }
    );

    async function confirm(dictionaryId: string | null) {
      if (await props.owner.finishLink(dictionaryId)) {
        ElMessage.success(dictionaryId === null ? '已解除关联' : '已关联字典');
      }
    }

    function renderNode({ data }: { data: PickNode }) {
      if (data.kind === 'category') {
        return (
          <span class={styles.nodeRow}>
            <SvgIcon class={styles.nodeIcon} name="menu-dictionary" size={18} />
            <span class={styles.nodeName} title={data.name}>
              {data.name}
            </span>
          </span>
        );
      }
      return (
        <ElRadio
          class={styles.radio}
          modelValue={chosen.value ?? ''}
          value={data.id}
          disabled={props.owner.linkPending.value}
          onUpdate:modelValue={() => choose(data)}
        >
          <span title={data.name}>{data.name}</span>
        </ElRadio>
      );
    }

    function renderTreeArea() {
      if (treeQuery.isError.value && nodes.value.length === 0) {
        return (
          <ElAlert class={styles.notice} type="error" closable={false}>
            字典加载失败
            <ElButton link type="primary" onClick={() => void treeQuery.refetch()}>
              重试
            </ElButton>
          </ElAlert>
        );
      }
      if (nodes.value.length > 0) {
        return (
          <>
            {treeQuery.isError.value && (
              <ElAlert class={styles.notice} type="error" closable={false}>
                字典刷新失败，当前显示上次结果
                <ElButton link type="primary" onClick={() => void treeQuery.refetch()}>
                  重试
                </ElButton>
              </ElAlert>
            )}
            <ElInput
              key="search"
              class={styles.search}
              modelValue={keyword.value}
              onUpdate:modelValue={(value: string) => (keyword.value = value)}
              placeholder="搜索分类、字典"
              aria-label="搜索分类、字典"
              prefixIcon={Search}
              clearable
            />
            <ElTree
              key="tree"
              ref={tree}
              class={styles.tree}
              data={nodes.value}
              props={{ label: 'name', children: 'children' }}
              nodeKey="id"
              defaultExpandedKeys={expansion.keys.value}
              autoExpandParent={false}
              filterNodeMethod={matchesNameOrAncestor}
              emptyText="没有匹配的字典"
              onNode-click={choose}
              onNode-expand={expansion.onExpand}
              onNode-collapse={expansion.onCollapse}
            >
              {{ default: renderNode }}
            </ElTree>
          </>
        );
      }
      return (
        <p key="empty" class={styles.state}>
          {showTreeLoading.value ? '正在加载字典…' : treeQuery.isLoading.value ? '' : '暂无字典'}
        </p>
      );
    }

    function renderPreviewEmpty() {
      if (!preview.value) {
        return '请选择字典';
      }
      if (showItemsLoading.value) {
        return '正在加载字典项…';
      }
      return itemsQuery.isLoading.value ? '' : '暂无字典项';
    }

    function renderBody() {
      return (
        <>
          {props.owner.linkError.value && (
            <ElAlert class={styles.notice} type="error" closable={false} title={props.owner.linkError.value} />
          )}
          <div class={styles.body}>
            <MxSection class={styles.box} title="字典分类">
              {renderTreeArea()}
            </MxSection>
            <MxSection class={styles.box} title="字典项预览">
              {itemsQuery.isError.value && (
                <ElAlert class={styles.notice} type="error" closable={false}>
                  字典项加载失败
                  <ElButton link type="primary" onClick={() => void itemsQuery.refetch()}>
                    重试
                  </ElButton>
                </ElAlert>
              )}
              <ElTable
                class={styles.table}
                height="100%"
                data={previewRows.value}
                rowKey="id"
                indent={24}
                defaultExpandAll
                emptyText={renderPreviewEmpty()}
              >
                <ElTableColumn prop="name" label="字典项名称" minWidth="140" showOverflowTooltip />
                <ElTableColumn prop="code" label="字典项代码" minWidth="110" showOverflowTooltip />
                <ElTableColumn prop="remark" label="备注" minWidth="140" showOverflowTooltip />
              </ElTable>
            </MxSection>
          </div>
        </>
      );
    }

    function renderFooter() {
      const { owner } = props;
      const pending = owner.linkPending.value;
      return (
        <div class={styles.footer}>
          {owner.canUnlink.value && (
            <ElButton class={styles.unlink} disabled={pending} onClick={() => void confirm(null)}>
              解除关联
            </ElButton>
          )}
          <ElButton disabled={pending} onClick={owner.cancelLink}>
            取消
          </ElButton>
          <ElButton
            type="primary"
            disabled={!preview.value || pending}
            loading={showSubmitting.value}
            onClick={() => preview.value && void confirm(preview.value.id)}
          >
            确定关联
          </ElButton>
        </div>
      );
    }

    return () => {
      const pending = props.owner.linkPending.value;
      return (
        <ElDialog
          class={[styles.dialog, 'dialog-panel-header']}
          modelValue={open.value}
          title={title.value}
          appendToBody
          destroyOnClose
          closeOnClickModal={false}
          closeOnPressEscape={!pending}
          showClose={!pending}
          onOpened={() => {
            opened.value = true;
          }}
          onClosed={() => {
            opened.value = false;
            revealed = false;
          }}
          onUpdate:modelValue={(visible: boolean) => {
            if (!visible) {
              props.owner.cancelLink();
            }
          }}
        >
          {{
            header: () => <MxTitle level="panel">{title.value}</MxTitle>,
            default: renderBody,
            footer: renderFooter
          }}
        </ElDialog>
      );
    };
  }
});
