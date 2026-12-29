import { Download } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { useEventListener } from '@vueuse/core';
import { ElButton, ElCheckbox, ElCheckboxGroup, ElPopover, ElTooltip } from 'element-plus';
import { defineComponent, type PropType, ref, watch } from 'vue';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { ExportFormat } from '../api';
import type { QueryExport } from '../composables/useQueryExport';
import styles from './ExportButton.module.scss';

const FORMATS: readonly { readonly id: ExportFormat; readonly label: string }[] = [
  { id: 'excel', label: 'Excel' },
  { id: 'shp', label: 'SHP' },
  { id: 'gdb', label: 'GDB' }
];

/**
 * 结果面板的导出：图标按钮点开下拉浮层（Popover）勾选格式，确认后下载；
 * 顶部采用带浅灰底色的 MxTitle，不能导出时禁用按钮并悬停提示原因
 */
export const ExportButton = defineComponent({
  name: 'ExportButton',
  props: {
    exporter: { type: Object as PropType<QueryExport>, required: true },
    /** 当前导出的对象名称（资源名 年份） */
    target: { type: String, default: undefined },
    /** 当前导出的对象颜色（来自 RESULT_COLORS） */
    targetColor: { type: String, default: undefined },
    /** 条件已改动尚未重新查询 */
    stale: { type: Boolean, default: false }
  },
  setup(props) {
    // ElPopover 不支持受控 visible 兼顾点击外部关闭，开关交由组件内部管理，这里仅同步记录展开态（同 HeaderMessages）
    const popover = ref<InstanceType<typeof ElPopover>>();
    const triggerRef = ref<HTMLElement>();
    const open = ref(false);
    // 初始与每次打开均从上一次确认的格式开始，取消不保存
    const pending = ref<ExportFormat[]>([...props.exporter.formats.value]);

    const close = () => popover.value?.hide();

    watch(
      () => props.exporter.blocked.value,
      blocked => {
        if (blocked !== null && open.value) {
          close();
        }
      }
    );

    useEventListener(document, 'keydown', (event: KeyboardEvent) => {
      if (open.value && event.key === 'Escape') {
        event.preventDefault();
        close();
        triggerRef.value?.querySelector('button')?.focus();
      }
    });

    const confirm = () => {
      if (pending.value.length === 0) {
        return;
      }
      close();
      void props.exporter.run(pending.value);
    };

    const renderContent = () => (
      <div class={styles.panel} data-export-popover>
        <div class={styles.head}>
          <MxTitle level="section" class={styles.title}>
            导出
          </MxTitle>
          {props.target && (
            <span class={styles.target} title={props.target}>
              {props.targetColor && (
                <i class={styles.targetDot} style={{ backgroundColor: props.targetColor }} aria-hidden="true" />
              )}
              <span class={styles.targetName}>{props.target}</span>
            </span>
          )}
        </div>
        <div class={styles.body}>
          <ElCheckboxGroup
            class={styles.formats}
            modelValue={pending.value}
            aria-label="导出格式"
            onUpdate:modelValue={(value: (string | number | boolean)[]) =>
              (pending.value = FORMATS.filter(format => value.includes(format.id)).map(({ id }) => id))
            }
          >
            {FORMATS.map(format => (
              <ElCheckbox key={format.id} class={styles.formatItem} value={format.id}>
                {format.label}
              </ElCheckbox>
            ))}
          </ElCheckboxGroup>
          {props.stale && <p class={styles.staleHint}>条件已改动尚未重新查询，本次导出上次查询结果</p>}
          <div class={styles.footer}>
            <ElButton size="small" onClick={close}>
              取消
            </ElButton>
            <ElButton size="small" type="primary" disabled={pending.value.length === 0} onClick={confirm}>
              导出
            </ElButton>
          </div>
        </div>
      </div>
    );

    return () => {
      const blocked = props.exporter.blocked.value;
      const disabled = blocked !== null;
      return (
        <ElPopover
          ref={popover}
          role="dialog"
          trigger="click"
          placement="bottom-end"
          width={248}
          disabled={disabled}
          popperClass={styles.popper}
          onBefore-enter={() => {
            pending.value = [...props.exporter.formats.value];
            open.value = true;
          }}
          onBefore-leave={() => {
            open.value = false;
          }}
        >
          {{
            reference: () => (
              <span ref={triggerRef} class={styles.trigger}>
                <ElTooltip {...MAP_TOOLTIP_PROPS} content={blocked ?? '导出'} placement="top" disabled={open.value}>
                  <span class={styles.trigger}>
                    <ElButton
                      link
                      class={open.value && styles.active}
                      icon={Download}
                      aria-label="导出"
                      aria-expanded={open.value}
                      loading={props.exporter.exporting.value}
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
