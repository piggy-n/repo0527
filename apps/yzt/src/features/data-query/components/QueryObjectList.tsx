import { ElCheckbox, ElTooltip } from 'element-plus';
import { defineComponent, nextTick, type PropType, ref } from 'vue';
import { useSortableList } from '@/shared/composables/useSortableList';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { QueryLabelAvailability } from '../query-labels';
import type { QueryLayerEntry } from '../query-layers';
import styles from './DataQueryPanel.module.scss';

/** 一行显示的内容，由面板算好 */
export interface ObjectRow {
  readonly entry: QueryLayerEntry;
  readonly name: string;
  readonly geometry: ResourceGeometry;
  /** 填了值的条件数 */
  readonly conditions: number;
  /** 行尾标注入口状态；未传入时不显示标注按钮 */
  readonly label?: QueryLabelAvailability;
}

// 图例：对象的颜色画成预览的样子，面是浅填充加边线，线是一段线，点是圆点（ADR 0188）
const SWATCH_SHAPES: Readonly<Record<ResourceGeometry, string>> = {
  fill: styles.swatchFill ?? '',
  line: styles.swatchLine ?? '',
  circle: styles.swatchPoint ?? ''
};

/** 渲染查询对象几何图例小样，供对象列表行与标注浮层标题共用 */
export const renderObjectSwatch = (geometry: ResourceGeometry, color: string) => (
  <i
    class={[styles.swatch, SWATCH_SHAPES[geometry]]}
    style={{ borderColor: color, backgroundColor: geometry === 'line' ? color : `${color}33` }}
    data-swatch={color}
  />
);

// 上下方向键：上 -1、下 1，其他 0
const arrowStep = (event: KeyboardEvent) => ({ ArrowUp: -1, ArrowDown: 1 })[event.key] ?? 0;

/**
 * ① 查询对象的列表：勾选框 + 图例 + 名称（同现状底图的图层行），勾着的画预览、参与查询；点一行设为当前对象（蓝底），
 * 勾选不改当前对象。手柄拖动或在手柄上按上下方向键排序（上面的画在上面）
 */
export const QueryObjectList = defineComponent({
  name: 'QueryObjectList',
  props: {
    rows: { type: Array as PropType<readonly ObjectRow[]>, required: true },
    current: { type: String as PropType<string | null>, default: null },
    /** 当前正打开标注浮层的查询对象 key */
    labelOpenKey: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    select: (key: string) => typeof key === 'string',
    check: (key: string, checked: boolean) => typeof key === 'string' && typeof checked === 'boolean',
    move: (key: string, to: number) => typeof key === 'string' && Number.isInteger(to),
    toggleLabel: (key: string) => typeof key === 'string',
    remove: (key: string) => typeof key === 'string'
  },
  setup(props, { emit }) {
    const list = ref<HTMLElement>();
    const handle = '[data-drag-handle]';

    useSortableList(list, {
      handle,
      draggable: '>[data-object-row]',
      onMove: (from, to) => {
        const key = props.rows[from]?.entry.key;
        if (key !== undefined) {
          emit('move', key, to);
        }
      }
    });

    const onHandleKeydown = async (event: KeyboardEvent, key: string) => {
      const index = props.rows.findIndex(row => row.entry.key === key);
      const to = index + arrowStep(event);
      if (to === index || to < 0 || to >= props.rows.length) {
        return;
      }
      event.preventDefault();
      emit('move', key, to);
      await nextTick();
      list.value?.querySelector<HTMLElement>(`${handle}[data-key="${CSS.escape(key)}"]`)?.focus();
    };

    return () => (
      <ul ref={list} class={styles.objects} role="listbox" aria-label="查询对象" data-object-list>
        {props.rows.map(row => {
          const { key, year } = row.entry;
          const current = key === props.current;
          const label = row.label;
          const labelOpen = label?.kind === 'available' && props.labelOpenKey === key;
          return (
            <li
              key={key}
              class={[styles.object, current && styles.objectCurrent, !row.entry.checked && styles.objectOff]}
              role="option"
              aria-selected={current}
              tabindex={current ? 0 : -1}
              data-object-row={key}
              onClick={() => emit('select', key)}
              onKeydown={(event: KeyboardEvent) => {
                if (event.target === event.currentTarget && event.key === 'Delete') {
                  emit('remove', key);
                }
              }}
            >
              <button
                type="button"
                class={styles.handle}
                data-drag-handle
                data-key={key}
                aria-label={`调整顺序：${row.name} ${year}`}
                onClick={(event: MouseEvent) => event.stopPropagation()}
                onKeydown={(event: KeyboardEvent) => void onHandleKeydown(event, key)}
              >
                <SvgIcon name="drag-handle" size={14} />
              </button>
              <span class={styles.objectCheck} onClick={(event: MouseEvent) => event.stopPropagation()}>
                <ElCheckbox
                  modelValue={row.entry.checked}
                  aria-label={`查询：${row.name} ${year}`}
                  onUpdate:modelValue={(checked: string | number | boolean) => emit('check', key, checked === true)}
                />
              </span>
              <span class={styles.objectSwatch}>
                {renderObjectSwatch(row.geometry, row.entry.color)}
              </span>
              <span class={styles.objectName} title={row.name}>
                {row.name}
              </span>
              <span class={styles.objectYear}>{year}</span>
              <span class={styles.fill} />
              {row.conditions > 0 && (
                <span class={styles.badge} aria-label={`${row.conditions} 个条件`}>
                  <SvgIcon name="layer-filter" size={12} />
                  {row.conditions}
                </span>
              )}
              <span class={styles.rowActions} onClick={(event: MouseEvent) => event.stopPropagation()}>
                {label && (
                  <ElTooltip {...MAP_TOOLTIP_PROPS} content={label.tip} placement="top">
                    <span class={styles.stepIconWrap}>
                      <button
                        type="button"
                        class={[
                          styles.labelButton,
                          label.kind === 'available' && label.labeled && styles.labelButtonOn,
                          labelOpen && styles.labelButtonOpen,
                          label.kind === 'paused' && label.labeled && styles.labelButtonPaused
                        ]}
                        disabled={label.kind !== 'available'}
                        aria-label={`标注：${row.name} ${year}`}
                        aria-pressed={labelOpen}
                        data-label-trigger={key}
                        onClick={() => emit('toggleLabel', key)}
                      >
                        <SvgIcon name="map-label" size={14} />
                      </button>
                    </span>
                  </ElTooltip>
                )}
                <ElTooltip {...MAP_TOOLTIP_PROPS} content="移除" placement="top">
                  <button
                    type="button"
                    class={styles.iconButton}
                    aria-label={`移除：${row.name} ${year}`}
                    onClick={() => emit('remove', key)}
                  >
                    <SvgIcon name="close" size={14} />
                  </button>
                </ElTooltip>
              </span>
            </li>
          );
        })}
      </ul>
    );
  }
});
