import { MxTitle } from '@mx/ui';
import { ElAlert, ElButton } from 'element-plus';
import { computed, defineComponent, nextTick, type PropType, ref, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { useSortableList } from '@/shared/composables/useSortableList';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { PanelToolbar, type PanelToolItem } from '@/shared/map/layer-panel/PanelToolbar';
import { RESOURCE_NAME_MAX_LENGTH, type useDirectoryResources } from '../composables/useDirectoryResources';
import type { ResourceMoveAction } from '../resource-order';
import { FieldNameCell } from './FieldNameCell';
import styles from './DirectoryResourceList.module.scss';

const MOVES: readonly { key: ResourceMoveAction; icon: ResourceMoveAction; label: string; tip: string }[] = [
  { key: 'move-up', icon: 'move-up', label: '资源上移', tip: '上移' },
  { key: 'move-down', icon: 'move-down', label: '资源下移', tip: '下移' },
  { key: 'move-top', icon: 'move-top', label: '资源置顶', tip: '置顶' },
  { key: 'move-bottom', icon: 'move-bottom', label: '资源置底', tip: '置底' }
];

const isMove = (key: string): key is ResourceMoveAction => MOVES.some(move => move.key === key);

/**
 * 目录设置里的资源：同现状底图的图层列表，按住手柄拖、上面一排上移下移置顶置底（作用于选中的行，Alt+↑↓ 同上移下移），
 * 名称后面的编辑按钮就地改名；都由拥有者（useDirectoryResources）即时写入
 */
export const DirectoryResourceList = defineComponent({
  name: 'DirectoryResourceList',
  props: {
    owner: { type: Object as PropType<ReturnType<typeof useDirectoryResources>>, required: true },
    disabled: Boolean
  },
  setup(props) {
    const list = ref<HTMLElement>();
    const selected = ref<string | null>(null);
    const showLoading = useDelayedFlag(() => props.owner.query.isLoading.value);
    const showSorting = useDelayedFlag(() => props.owner.sorting.value);
    const items = computed(() => props.owner.items.value);

    // 换了节点（或资源被调走）：选中的不在了就不选
    watch(items, current => {
      if (selected.value !== null && !current?.some(item => item.code === selected.value)) {
        selected.value = null;
      }
    });

    useSortableList(list, {
      handle: '[data-handle]',
      draggable: '[data-code]',
      disabled: () => props.disabled,
      onMove: (from, to) => {
        const code = items.value?.[from]?.code;
        props.owner.drop(from, to);
        if (code !== undefined) {
          selected.value = code;
        }
      }
    });

    const tools = computed((): PanelToolItem[] =>
      MOVES.map(move => ({
        key: move.key,
        icon: move.icon,
        label: move.label,
        tip: move.tip,
        disabled: props.disabled || !props.owner.canMove(selected.value, move.key)
      }))
    );

    // 移动以后选中的行留在看得见的地方、焦点跟着
    function moveSelected(action: ResourceMoveAction, code = selected.value) {
      if (code === null || props.disabled || !props.owner.canMove(code, action)) {
        return;
      }
      props.owner.move(code, action);
      selected.value = code;
      void nextTick(() => {
        const row = list.value?.querySelector<HTMLElement>(`[data-code="${CSS.escape(code)}"]`);
        row?.scrollIntoView({ block: 'nearest' });
      });
    }

    function onRowKeydown(event: KeyboardEvent, code: string) {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
        return;
      }
      // 改名的输入框里不算
      if (event.target instanceof HTMLInputElement) {
        return;
      }
      event.preventDefault();
      moveSelected(event.key === 'ArrowUp' ? 'move-up' : 'move-down', code);
      void nextTick(() => list.value?.querySelector<HTMLElement>(`[data-code="${CSS.escape(code)}"]`)?.focus());
    }

    function renderBody() {
      const { owner } = props;
      const current = items.value;
      if (!current) {
        if (owner.query.isError.value) {
          return (
            <ElAlert key="error" class={styles.notice} type="error" closable={false}>
              资源加载失败
              <ElButton link type="primary" onClick={() => void owner.query.refetch()}>
                重试
              </ElButton>
            </ElAlert>
          );
        }
        return (
          <div key="state" class={styles.state}>
            {showLoading.value ? '正在加载资源…' : ''}
          </div>
        );
      }
      if (current.length === 0) {
        return (
          <div key="state" class={styles.state}>
            暂无资源
          </div>
        );
      }
      return (
        <ol key="list" ref={list} class={styles.list} aria-label="资源">
          {current.map((item, index) => (
            <li
              key={item.code}
              class={[styles.row, selected.value === item.code && styles.selected]}
              data-code={item.code}
              data-name-row
              tabindex={0}
              aria-selected={selected.value === item.code}
              onClick={() => {
                selected.value = item.code;
              }}
              onKeydown={(event: KeyboardEvent) => onRowKeydown(event, item.code)}
            >
              <button
                type="button"
                class={styles.handle}
                data-handle
                aria-label={`拖动排序${item.name}`}
                disabled={props.disabled}
                onKeydown={(event: KeyboardEvent) => {
                  // 手柄上的上下方向键同上移下移（ADR 0054）
                  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    moveSelected(event.key === 'ArrowUp' ? 'move-up' : 'move-down', item.code);
                    void nextTick(() =>
                      list.value
                        ?.querySelector<HTMLElement>(`[data-code="${CSS.escape(item.code)}"] [data-handle]`)
                        ?.focus());
                  }
                }}
              >
                <SvgIcon name="drag-handle" size={16} />
              </button>
              <span class={styles.index}>{index + 1}</span>
              <span class={styles.name}>
                <FieldNameCell
                  name={item.name}
                  code={item.code}
                  noun="资源名称"
                  maxlength={RESOURCE_NAME_MAX_LENGTH}
                  saving={owner.renaming.value.has(item.code)}
                  disabled={props.disabled}
                  onCommit={(value: string) => void owner.rename(item.code, value)}
                />
              </span>
            </li>
          ))}
        </ol>
      );
    }

    return () => (
      <section class={styles.root}>
        <div class={styles.head}>
          <MxTitle class={styles.title}>资源</MxTitle>
          {items.value && <span class={styles.count}>{items.value.length}</span>}
          {showSorting.value && <span class={styles.saving}>正在保存</span>}
          <PanelToolbar
            class={styles.tools}
            items={tools.value}
            label="资源排序"
            onAction={(key: string) => {
              if (isMove(key)) {
                moveSelected(key);
              }
            }}
          />
        </div>
        {renderBody()}
      </section>
    );
  }
});
