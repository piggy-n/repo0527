import { Search } from '@element-plus/icons-vue';
import { ElButton, ElInput, ElTooltip } from 'element-plus';
import { computed, defineComponent, nextTick, type PropType, ref, type SlotsType, type VNode } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import { CurrentLayerList } from '@/shared/map/layer-panel/CurrentLayerList';
import { LayerPanelShell, type PanelFloatingContext } from '@/shared/map/layer-panel/LayerPanelShell';
import rowStyles from '@/shared/map/layer-panel/layer-row.module.scss';
import { type PanelToolItem, PanelToolbar } from '@/shared/map/layer-panel/PanelToolbar';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { ResourceCatalog } from '@/shared/resource-catalog/catalog';
import type { QueryLayers } from '../composables/useQueryLayers';
import type { MoveTarget } from '../query-layers';
import { ResourceYearTree } from './ResourceYearTree';
import styles from './QueryLayerPanel.module.scss';

const MOVES: readonly { readonly target: MoveTarget; readonly icon: IconName; readonly label: string }[] = [
  { target: 'up', icon: 'move-up', label: '上移' },
  { target: 'down', icon: 'move-down', label: '下移' },
  { target: 'top', icon: 'move-top', label: '置顶' },
  { target: 'bottom', icon: 'move-bottom', label: '置底' }
];

/** 浮层插槽的参数：外壳给的面板和列表，加上筛选条件对着的行 */
export interface QueryFloatingContext extends PanelFloatingContext {
  readonly anchor: () => HTMLElement | null;
}

/**
 * 数据查询的资源图层面板（ADR 0176）：外壳同现状底图（资源、可拖动的分割线、图层），上段是搜索和年份标签的资源目录，
 * 下段是图层列表和排序的工具栏，每行是名称、年份、筛选条件和移除；筛选条件的浮层、空间选择方式和查询按钮由页面经插槽给出
 */
export const QueryLayerPanel = defineComponent({
  name: 'QueryLayerPanel',
  props: {
    catalog: { type: Object as PropType<ResourceCatalog | null>, default: null },
    status: { type: String as PropType<'ready' | 'loading' | 'failed'>, required: true },
    layers: { type: Object as PropType<QueryLayers>, required: true },
    collapsed: { type: Boolean, default: false },
    /** 开着筛选条件的图层；没有时为 null */
    conditionsOf: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    retry: () => true,
    'update:collapsed': (collapsed: boolean) => typeof collapsed === 'boolean',
    /** 点了某行的"筛选条件"：页面开关浮层 */
    conditions: (key: string) => typeof key === 'string'
  },
  slots: Object as SlotsType<{
    floating: (context: QueryFloatingContext) => VNode[];
    footer: () => VNode[];
  }>,
  setup(props, { emit, slots }) {
    const keyword = ref('');
    // 分割线的位置不记偏好：数据查询每次进来都从这里开始
    const ratio = ref(0.4);
    const listElement = ref<HTMLElement | null>(null);

    const nameOf = (key: string) => {
      const entry = props.layers.entries.value.find(item => item.key === key);
      const resource = entry && props.catalog?.resources.get(entry.code);
      return resource && entry ? `${resource.name}-${entry.year}` : key;
    };
    const entryOf = (key: string) => props.layers.entries.value.find(item => item.key === key);
    const rowElement = (key: string) =>
      listElement.value?.querySelector<HTMLElement>(`[data-current-row="${CSS.escape(key)}"]`) ?? null;

    const moveTools = computed((): PanelToolItem[] => {
      const key = props.layers.selected.value;
      return MOVES.map(({ target, icon, label }) =>
        key === null
          ? { key: target, icon, label, disabled: true, tip: `${label}：先选中一个图层` }
          : { key: target, icon, label, disabled: !props.layers.canMove(key, target) }
      );
    });

    const onMoveTool = (action: string) => {
      const key = props.layers.selected.value;
      const move = MOVES.find(item => item.target === action);
      if (key !== null && move) {
        props.layers.move(key, move.target);
        void nextTick(() => rowElement(key)?.focus());
      }
    };

    const renderRow = (key: string): VNode[] => {
      const entry = entryOf(key);
      if (!entry) {
        return [];
      }
      const resource = props.catalog?.resources.get(entry.code);
      const name = resource?.name ?? entry.code;
      const fields = props.layers.fieldsOf(key);
      const open = props.conditionsOf === key;
      const button = (
        <ElButton
          size="small"
          class={styles.conditions}
          type={open ? 'primary' : 'default'}
          plain={open}
          disabled={fields.length === 0}
          aria-pressed={open}
          aria-label={`${name}${entry.year}的筛选条件`}
          onClick={() => {
            props.layers.select(key);
            emit('conditions', key);
          }}
        >
          筛选条件
        </ElButton>
      );
      return [
        <span class={rowStyles.name} title={name} data-row-text>
          {name}
        </span>,
        <span class={rowStyles.fill} />,
        <span class={[rowStyles.trail, rowStyles.trailText]} data-row-text>
          {entry.year}
        </span>,
        fields.length === 0 ? (
          <ElTooltip {...MAP_TOOLTIP_PROPS} content="这个资源没有可筛选的字段" placement="top">
            <span class={styles.disabledWrap}>{button}</span>
          </ElTooltip>
        ) : (
          button
        ),
        <ElTooltip {...MAP_TOOLTIP_PROPS} content="移除" placement="top">
          <button
            type="button"
            class={rowStyles.remove}
            aria-label={`移除：${name}${entry.year}`}
            onClick={() => props.layers.remove(key)}
          >
            <SvgIcon name="layer-remove" size={16} />
          </button>
        </ElTooltip>
      ];
    };

    const renderCurrent = (): VNode[] => {
      const keys = props.layers.entries.value.map(entry => entry.key);
      if (keys.length === 0) {
        return [<div class={styles.empty}>可以在资源列表中选择多个图层查询</div>];
      }
      const selected = props.layers.selected.value;
      return [
        <div ref={listElement} class={styles.list}>
          <CurrentLayerList
            label="图层"
            keys={keys}
            selected={selected}
            tabbable={selected ?? keys[0] ?? null}
            visibleOf={(key: string) => entryOf(key)?.visible ?? false}
            nameOf={nameOf}
            dragTip="拖动调整叠放顺序（上层优先显示）"
            onSelect={(key: string) => props.layers.select(key)}
            onStep={(key: string, delta: number) => {
              const next = keys[Math.min(keys.length - 1, Math.max(0, keys.indexOf(key) + delta))];
              if (next !== undefined) {
                props.layers.select(next);
                void nextTick(() => rowElement(next)?.focus());
              }
            }}
            onVisible={(key: string, visible: boolean) => props.layers.setVisible(key, visible)}
            onMove={(key: string, to: number) => props.layers.moveTo(key, to)}
            onActivate={(key: string) => {
              if (props.layers.fieldsOf(key).length > 0) {
                emit('conditions', key);
              }
            }}
            onRemove={(key: string) => props.layers.remove(key)}
          >
            {{ row: ({ key }: { key: string }) => renderRow(key) }}
          </CurrentLayerList>
        </div>
      ];
    };

    return () => (
      <LayerPanelShell
        title="资源图层"
        status={props.status}
        collapsed={props.collapsed}
        ratio={ratio.value}
        onRetry={() => emit('retry')}
        onUpdate:collapsed={(collapsed: boolean) => emit('update:collapsed', collapsed)}
        onUpdate:ratio={(value: number) => (ratio.value = value)}
      >
        {{
          catalogTools: () => [],
          catalogFilter: () => [
            <ElInput
              class={styles.search}
              modelValue={keyword.value}
              clearable
              prefixIcon={Search}
              placeholder="搜索资源"
              ariaLabel="搜索资源"
              onUpdate:modelValue={(value: string) => (keyword.value = value)}
            />
          ],
          catalog: () =>
            props.catalog ? [<ResourceYearTree catalog={props.catalog} layers={props.layers} search={keyword.value} />] : [],
          currentTools: () => [<PanelToolbar items={moveTools.value} label="图层的操作" onAction={onMoveTool} />],
          current: renderCurrent,
          footer: slots.footer && (() => slots.footer?.() ?? []),
          floating: (context: PanelFloatingContext) =>
            slots.floating?.({
              ...context,
              anchor: () => (props.conditionsOf === null ? null : rowElement(props.conditionsOf))
            }) ?? []
        }}
      </LayerPanelShell>
    );
  }
});
