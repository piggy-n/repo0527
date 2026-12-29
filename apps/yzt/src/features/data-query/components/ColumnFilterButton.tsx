import { Search, Setting } from '@element-plus/icons-vue';
import { useEventListener } from '@vueuse/core';
import { ElButton, ElCheckbox, ElInput, ElPopover, ElTooltip } from 'element-plus';
import { computed, defineComponent, type PropType, ref } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import {
  type ColumnFilter,
  type ColumnPreset,
  columnPresetOptions,
  DEFAULT_COLUMN_FILTER,
  invertColumns,
  selectAllColumns,
  toggleColumn,
  visiblePropSet
} from '../column-filter';
import type { ResultColumn } from '../resource-fields';
import styles from './ColumnFilterButton.module.scss';

/**
 * 结果表格的列显示设置：图标按钮点开浮层，支持快捷筛选（全部 / 重要 / 已启用 / 已命名）与单列勾选、全选、反选
 */
export const ColumnFilterButton = defineComponent({
  name: 'ColumnFilterButton',
  props: {
    columns: { type: Array as PropType<readonly ResultColumn[]>, required: true },
    filter: { type: Object as PropType<ColumnFilter>, required: true }
  },
  emits: {
    update: (next: ColumnFilter) => typeof next === 'object'
  },
  setup(props, { emit }) {
    // ElPopover 不支持受控 visible 兼顾点击外部关闭，开关交由组件内部管理，这里仅同步记录展开态（同 HeaderMessages）
    const popover = ref<InstanceType<typeof ElPopover>>();
    const triggerRef = ref<HTMLElement>();
    const open = ref(false);
    const keyword = ref('');

    useEventListener(document, 'keydown', (event: KeyboardEvent) => {
      if (open.value && event.key === 'Escape') {
        event.preventDefault();
        popover.value?.hide();
        triggerRef.value?.querySelector('button')?.focus();
      }
    });

    const visibleSet = computed(() => visiblePropSet(props.columns, props.filter));
    const filtered = computed(() => props.columns.length > 0 && visibleSet.value.size < props.columns.length);
    const presets = computed(() => columnPresetOptions(props.columns));

    const matchedColumns = computed(() => {
      const word = keyword.value.trim().toLowerCase();
      if (word === '') {
        return props.columns;
      }
      return props.columns.filter(
        column => column.label.toLowerCase().includes(word) || column.prop.toLowerCase().includes(word)
      );
    });

    const allMatchedChecked = computed(
      () =>
        matchedColumns.value.length > 0 && matchedColumns.value.every(column => visibleSet.value.has(column.prop))
    );

    const choosePreset = (preset: ColumnPreset) => {
      emit('update', { kind: 'preset', preset });
    };

    const renderContent = () => {
      const matched = matchedColumns.value;
      const visible = visibleSet.value;
      const searching = keyword.value.trim() !== '';
      return (
        <div class={styles.body} data-column-filter-popover>
          <div class={styles.head}>
            <span class={styles.title}>列设置</span>
            <span class={styles.count} data-column-filter-count>
              {visible.size} / {props.columns.length}
            </span>
            <button
              type="button"
              class={styles.textBtn}
              disabled={!filtered.value}
              onClick={() => emit('update', DEFAULT_COLUMN_FILTER)}
            >
              重置
            </button>
          </div>
          <div class={styles.presets} role="group" aria-label="快捷筛选">
            {presets.value.map(item => {
              const active = props.filter.kind === 'preset' && props.filter.preset === item.id;
              const disabled = item.id !== 'all' && item.count === 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  class={[styles.preset, active && styles.presetActive]}
                  aria-pressed={active}
                  disabled={disabled}
                  data-column-preset={item.id}
                  onClick={() => choosePreset(item.id)}
                >
                  <span>{item.label}</span>
                  <span class={styles.presetCount}>{item.count}</span>
                </button>
              );
            })}
          </div>
          <ElInput
            modelValue={keyword.value}
            size="small"
            clearable
            prefixIcon={Search}
            placeholder="搜索字段名或代码"
            aria-label="搜索列"
            onUpdate:modelValue={(value: string) => (keyword.value = value)}
          />
          <div class={styles.actions} data-column-filter-actions>
            <span class={styles.actionsHint}>{searching ? `匹配 ${matched.length} 项` : '自定义显隐'}</span>
            <div class={styles.actionsButtons}>
              <button
                type="button"
                class={styles.textBtn}
                disabled={matched.length === 0 || allMatchedChecked.value}
                onClick={() => emit('update', selectAllColumns(props.columns, props.filter, matched))}
              >
                全选
              </button>
              <span class={styles.divider} aria-hidden="true" />
              <button
                type="button"
                class={styles.textBtn}
                disabled={matched.length === 0}
                onClick={() => emit('update', invertColumns(props.columns, props.filter, matched))}
              >
                反选
              </button>
            </div>
          </div>
          <ul class={styles.list} aria-label="表格列列表">
            {matched.map(column => (
              <li key={column.prop} class={styles.item}>
                <ElCheckbox
                  class={styles.checkbox}
                  modelValue={visible.has(column.prop)}
                  onUpdate:modelValue={() => emit('update', toggleColumn(props.columns, props.filter, column.prop))}
                >
                  <span class={styles.itemContent}>
                    {column.important && (
                      <span class={styles.star} role="img" aria-label="重要字段" title="重要字段">
                        <SvgIcon name="star-filled" size={12} />
                      </span>
                    )}
                    <span class={[styles.colName, column.important && styles.colImportant]} title={column.label}>
                      {column.label}
                    </span>
                    {column.named && (
                      <span class={styles.colCode} title={column.prop}>
                        {column.prop}
                      </span>
                    )}
                  </span>
                </ElCheckbox>
              </li>
            ))}
            {matched.length === 0 && <li class={styles.empty}>没有匹配的字段</li>}
          </ul>
        </div>
      );
    };

    return () => {
      const disabled = props.columns.length === 0;
      const tip = disabled
        ? '暂无可筛选的列'
        : filtered.value
          ? `列设置（已显示 ${visibleSet.value.size} / ${props.columns.length} 列）`
          : '列设置';
      return (
        <ElPopover
          ref={popover}
          role="dialog"
          trigger="click"
          placement="top-end"
          width={300}
          disabled={disabled}
          popperClass={styles.popper}
          onBefore-enter={() => {
            keyword.value = '';
            open.value = true;
          }}
          onBefore-leave={() => {
            open.value = false;
          }}
        >
          {{
            reference: () => (
              <span ref={triggerRef} class={styles.trigger}>
                <ElTooltip {...MAP_TOOLTIP_PROPS} content={tip} placement="top" disabled={open.value}>
                  <span class={styles.trigger}>
                    <ElButton
                      link
                      class={filtered.value && styles.active}
                      icon={Setting}
                      aria-label="列设置"
                      aria-expanded={open.value}
                      disabled={disabled}
                    />
                  </span>
                </ElTooltip>
              </span>
            ),
            default: renderContent
          }}
        </ElPopover>
      );
    };
  }
});
