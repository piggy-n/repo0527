import { MxSection, MxTitle } from '@mx/ui';
import { ElButton, ElDialog, ElRadio, ElTable, ElTableColumn, ElTree, type TreeInstance } from 'element-plus';
import { computed, defineComponent, type PropType, ref, watch } from 'vue';
import { dictionaryItemTree } from '@/shared/dictionary/item-tree';
import { useDictionaryStore } from '@/shared/dictionary/store';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { revealInScroll } from '@/shared/map/layer-panel/scroll';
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
 * 给字段关联字典：左边单选字典，右边预览它的字典项；确认后立即生效（useQueryConfig 的 finishLink）。
 * 下拉控件、或改成下拉时弹出的，没有"解除关联"（下拉必须有字典）
 */
export const DictionaryPickDialog = defineComponent({
  name: 'DictionaryPickDialog',
  props: {
    owner: { type: Object as PropType<ReturnType<typeof useQueryConfig>>, required: true }
  },
  setup(props) {
    const store = useDictionaryStore();
    const tree = ref<TreeInstance>();
    // 弹窗里选中的字典，确认前不影响草稿
    const chosen = ref<string | null>(null);
    const row = computed(() => props.owner.linkingRow.value);
    const nodes = computed<PickNode[]>(() =>
      store.categories.map(category => ({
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
    const preview = computed(() => (chosen.value ? store.findDictionary(chosen.value)?.dictionary : undefined));
    // 预览按级缩进、全部展开（只读，不记收起）
    const previewRows = computed(() => dictionaryItemTree(preview.value?.items ?? []));
    const title = computed(() => `${row.value?.name || row.value?.code || ''}关联字典`);

    // 打开时选中当前关联的字典
    watch(
      () => props.owner.linking.value,
      linking => {
        if (linking !== null) {
          chosen.value = row.value?.dictionary?.id ?? null;
        }
      }
    );

    function choose(node: PickNode) {
      if (node.kind === 'dictionary') {
        chosen.value = node.id;
      }
    }

    // 打开动画结束后，把当前关联的字典滚到看得见；字典多时它可能在下面
    function revealChosen() {
      const root: unknown = tree.value?.$el;
      const checked = root instanceof HTMLElement ? root.querySelector('.el-radio.is-checked') : null;
      if (checked instanceof HTMLElement) {
        revealInScroll(checked);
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
          onUpdate:modelValue={() => choose(data)}
        >
          <span title={data.name}>{data.name}</span>
        </ElRadio>
      );
    }

    function renderBody() {
      return (
        <div class={styles.body}>
          <MxSection class={styles.box} title="字典分类">
            {nodes.value.length > 0 ? (
              <ElTree
                key="tree"
                ref={tree}
                class={styles.tree}
                data={nodes.value}
                props={{ label: 'name', children: 'children' }}
                nodeKey="id"
                defaultExpandAll
                onNode-click={choose}
              >
                {{ default: renderNode }}
              </ElTree>
            ) : (
              <p key="empty" class={styles.state}>
                暂无字典
              </p>
            )}
          </MxSection>
          <MxSection class={styles.box} title="字典项预览">
            <ElTable
              class={styles.table}
              height="100%"
              data={previewRows.value}
              rowKey="id"
              indent={24}
              defaultExpandAll
              emptyText={preview.value ? '暂无字典项' : '请选择字典'}
            >
              <ElTableColumn prop="name" label="字典项名称" minWidth="140" showOverflowTooltip />
              <ElTableColumn prop="code" label="字典项代码" minWidth="110" showOverflowTooltip />
              <ElTableColumn prop="remark" label="备注" minWidth="140" showOverflowTooltip />
            </ElTable>
          </MxSection>
        </div>
      );
    }

    function renderFooter() {
      const { owner } = props;
      return (
        <div class={styles.footer}>
          {props.owner.canUnlink.value && (
            <ElButton class={styles.unlink} onClick={() => owner.finishLink(null)}>
              解除关联
            </ElButton>
          )}
          <ElButton onClick={() => owner.finishLink()}>取消</ElButton>
          <ElButton type="primary" disabled={!preview.value} onClick={() => owner.finishLink(preview.value?.id)}>
            确定关联
          </ElButton>
        </div>
      );
    }

    return () => (
      <ElDialog
        class={[styles.dialog, 'dialog-panel-header']}
        modelValue={props.owner.linking.value !== null}
        title={title.value}
        appendToBody
        destroyOnClose
        closeOnClickModal={false}
        onOpened={revealChosen}
        onUpdate:modelValue={(open: boolean) => {
          if (!open) {
            props.owner.finishLink();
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
  }
});
