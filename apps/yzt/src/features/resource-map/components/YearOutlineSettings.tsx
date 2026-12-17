import { ElButton, ElOption, ElRadioButton, ElRadioGroup, ElSelect, ElSwitch } from 'element-plus';
import { defineComponent, type PropType } from 'vue';
import type { ResourceSymbols } from '../composables/useResourceSymbols';
import { LINE_DASH_NAMES, LINE_DASHES } from '../symbols';
import { DEFAULT_YEAR_OUTLINE, YEAR_OUTLINE_WIDTH_NAMES, YEAR_OUTLINE_WIDTHS } from '../year-styles';
import styles from './ResourceLegend.module.scss';
import editorStyles from './SymbolEditor.module.scss';

/**
 * 年份轮廓的设置（ADR 0196）：一块浅灰框，同叠加项；开关在名称一行，关掉时线型、线宽灰着。颜色按年份固定，没有取色。
 * 按资源记，选了两年以上的资源才有这一块
 */
export const YearOutlineSettings = defineComponent({
  name: 'YearOutlineSettings',
  props: {
    symbols: { type: Object as PropType<ResourceSymbols>, required: true },
    code: { type: String, required: true }
  },
  setup(props) {
    return () => {
      const { symbols, code } = props;
      const outline = symbols.yearOutlineOf(code);
      const off = !outline.visible;
      return (
        <section class={[editorStyles.editor, styles.overlaySettings]} aria-label="年份轮廓" data-year-outline-settings>
          <div class={[styles.overlayName, styles.yearOutlineName]}>
            <span>年份轮廓</span>
            <ElSwitch
              size="small"
              ariaLabel="显示年份轮廓"
              modelValue={outline.visible}
              onUpdate:modelValue={(value: unknown) => symbols.setYearOutline(code, { visible: value === true })}
            />
          </div>
          <div class={editorStyles.row}>
            <span class={editorStyles.label}>线型</span>
            <ElSelect
              class={editorStyles.select}
              size="small"
              disabled={off}
              ariaLabel="年份轮廓的线型"
              modelValue={outline.dash}
              onUpdate:modelValue={(value: unknown) => {
                const dash = LINE_DASH_NAMES.find(item => item === value);
                if (dash) {
                  symbols.setYearOutline(code, { dash });
                }
              }}
            >
              {LINE_DASH_NAMES.map(dash => (
                <ElOption key={dash} value={dash} label={LINE_DASHES[dash].label} />
              ))}
            </ElSelect>
          </div>
          <div class={editorStyles.row}>
            <span class={editorStyles.label}>线宽</span>
            <ElRadioGroup
              size="small"
              disabled={off}
              ariaLabel="年份轮廓的线宽"
              modelValue={outline.width}
              onUpdate:modelValue={(value: unknown) => {
                const width = YEAR_OUTLINE_WIDTH_NAMES.find(item => item === value);
                if (width) {
                  symbols.setYearOutline(code, { width });
                }
              }}
            >
              {YEAR_OUTLINE_WIDTH_NAMES.map(width => (
                <ElRadioButton key={width} value={width}>
                  {YEAR_OUTLINE_WIDTHS[width].label}
                </ElRadioButton>
              ))}
            </ElRadioGroup>
          </div>
          <div class={editorStyles.footer}>
            <ElButton
              link
              type="primary"
              size="small"
              disabled={!symbols.hasYearOutlineOverride(code)}
              onClick={() => symbols.setYearOutline(code, DEFAULT_YEAR_OUTLINE)}
            >
              恢复年份轮廓的默认
            </ElButton>
          </div>
        </section>
      );
    };
  }
});
