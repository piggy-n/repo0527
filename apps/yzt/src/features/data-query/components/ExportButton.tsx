import { Download } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { ElButton, ElCheckbox, ElCheckboxGroup, ElDialog, ElMessage, ElTooltip } from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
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
 * 结果面板的导出：图标按钮，点开弹框选格式（可多选），确定后下载（用户 2026-12-09）；
 * 不能导出时按钮禁用，悬停看原因
 */
export const ExportButton = defineComponent({
  name: 'ExportButton',
  props: {
    exporter: { type: Object as PropType<QueryExport>, required: true },
    /** 当前导出的对象名称（资源名 年份） */
    target: { type: String, default: undefined },
    /** 条件已改动尚未重新查询 */
    stale: { type: Boolean, default: false }
  },
  setup(props) {
    const open = ref(false);
    // 打开时从上一次确认的格式开始，取消不保存
    const pending = ref<ExportFormat[]>([]);

    const show = () => {
      pending.value = [...props.exporter.formats.value];
      open.value = true;
    };

    const confirm = () => {
      if (pending.value.length === 0) {
        ElMessage.warning({ message: '请至少选择一种导出格式', grouping: true });
        return;
      }
      open.value = false;
      void props.exporter.run(pending.value);
    };

    const renderDialog = () => (
      <ElDialog
        class="dialog-panel-header"
        modelValue={open.value}
        width={320}
        appendToBody
        onUpdate:modelValue={(visible: boolean) => (open.value = visible)}
      >
        {{
          header: () => <MxTitle level="panel">导出</MxTitle>,
          default: () => (
            <div class={styles.body} data-export-dialog>
              {props.target && <p class={styles.target}>{props.target}</p>}
              <ElCheckboxGroup
                class={styles.formats}
                modelValue={pending.value}
                aria-label="导出格式"
                onUpdate:modelValue={(value: (string | number | boolean)[]) =>
                  (pending.value = FORMATS.filter(format => value.includes(format.id)).map(({ id }) => id))
                }
              >
                {FORMATS.map(format => (
                  <ElCheckbox key={format.id} value={format.id}>
                    {format.label}
                  </ElCheckbox>
                ))}
              </ElCheckboxGroup>
              <p class={styles.hint}>选多种格式时打包为一个 zip</p>
              {props.stale && <p class={styles.staleHint}>条件已改动尚未重新查询，本次导出上次查询结果</p>}
            </div>
          ),
          footer: () => (
            <>
              <ElButton onClick={() => (open.value = false)}>取消</ElButton>
              <ElButton type="primary" onClick={confirm}>
                导出
              </ElButton>
            </>
          )
        }}
      </ElDialog>
    );

    return () => {
      const blocked = props.exporter.blocked.value;
      const button = (
        <ElButton
          link
          icon={Download}
          aria-label="导出"
          loading={props.exporter.exporting.value}
          disabled={blocked !== null}
          onClick={show}
        />
      );
      // 禁用的按钮不触发提示，外面包一层接收悬停
      return (
        <>
          <ElTooltip {...MAP_TOOLTIP_PROPS} content={blocked ?? '导出'} placement="top">
            <span class={styles.trigger}>{button}</span>
          </ElTooltip>
          {renderDialog()}
        </>
      );
    };
  }
});
