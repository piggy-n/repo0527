import { Loading } from '@element-plus/icons-vue';
import { ElIcon, ElTooltip } from 'element-plus';
import { defineComponent, type PropType, type SlotsType, type VNodeChild } from 'vue';
import { type IconName, SvgIcon } from '../icons/SvgIcon';
import { MAP_TOOLTIP_PROPS } from '../map/tooltip';
import styles from './TreeRow.module.scss';

/** 树节点插槽里的一行：图标、名称（放不下时省略，悬停显示全名）、行尾操作（悬停或键盘焦点时出现） */
export const TreeRow = defineComponent({
  name: 'TreeRow',
  props: {
    name: { type: String, required: true },
    icon: String as PropType<IconName>,
    // 行尾的数量（灰底胶囊），悬停或键盘焦点时换成行尾操作；和操作的最后一个按钮右对齐
    count: Number,
    // 行尾操作保持显示（如菜单开着）
    open: Boolean
  },
  slots: Object as SlotsType<{ actions?: () => VNodeChild }>,
  setup(props, { slots }) {
    return () => (
      <span class={[styles.row, props.open && styles.open]}>
        {props.icon && <SvgIcon class={styles.icon} name={props.icon} size={18} />}
        <span class={styles.name} title={props.name}>
          {props.name}
        </span>
        {slots.actions && <span class={styles.actions}>{slots.actions()}</span>}
        {props.count !== undefined && (
          <span class={styles.end}>
            <span class={styles.count}>{props.count}</span>
          </span>
        )}
      </span>
    );
  }
});

/**
 * 行尾的操作按钮：只有图标，悬停提示写操作名（label），读屏用 ariaLabel（带上节点名称）。
 * 提示同现状底图的图标（MAP_TOOLTIP_PROPS：不淡入，移出立即关闭，用户 2026-12-01）。
 * 点击不冒泡，不会同时选中或展开节点；提示不接回车、空格，键盘按下去就是点按钮。
 * busy 时图标换成转圈、点了不响应，但仍能拿到焦点（查询配置改名保存中，焦点留在这个按钮上）
 */
export const TreeAction = defineComponent({
  name: 'TreeAction',
  props: {
    icon: { type: String as PropType<IconName>, required: true },
    label: { type: String, required: true },
    ariaLabel: { type: String, required: true },
    danger: Boolean,
    disabled: Boolean,
    busy: Boolean
  },
  emits: {
    click: () => true
  },
  setup(props, { emit }) {
    return () => (
      <ElTooltip {...MAP_TOOLTIP_PROPS} content={props.label} placement="top" triggerKeys={[]}>
        <span class={styles.tip}>
          <button
            type="button"
            class={[styles.action, props.danger && styles.danger]}
            disabled={props.disabled}
            aria-label={props.ariaLabel}
            aria-disabled={props.busy || undefined}
            onClick={(event: MouseEvent) => {
              event.stopPropagation();
              if (!props.busy) {
                emit('click');
              }
            }}
          >
            {props.busy ? (
              <ElIcon class={['is-loading', styles.busy]} size={14}>
                <Loading />
              </ElIcon>
            ) : (
              <SvgIcon name={props.icon} size={16} />
            )}
          </button>
        </span>
      </ElTooltip>
    );
  }
});
