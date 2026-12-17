import { ElButton, ElColorPicker, ElOption, ElRadioButton, ElRadioGroup, ElSelect, ElSwitch } from 'element-plus';
import { defineComponent, onUnmounted, type PropType, watch } from 'vue';
import type { ResourceSymbols } from '../composables/useResourceSymbols';
import { COLOR_PRESETS } from '../palette';
import { colorLabel, LINE_DASH_NAMES, LINE_DASHES } from '../symbols';
import { YEAR_OUTLINE_WIDTH_NAMES, YEAR_OUTLINE_WIDTHS } from '../year-styles';
import styles from './ResourceLegend.module.scss';
import editorStyles from './SymbolEditor.module.scss';

const PREDEFINE = [...COLOR_PRESETS];

/**
 * 年份轮廓的设置（ADR 0196、0197）：一块浅灰框，同叠加项；开关在名称一行，关掉时颜色、线型、线宽灰着。
 * 传了 year 时改这一年（单独设置，不再跟着资源），没传时改资源的；颜色拖动时预览、确认才保存，没选过时是年份色
 */
export const YearOutlineSettings = defineComponent({
  name: 'YearOutlineSettings',
  props: {
    symbols: { type: Object as PropType<ResourceSymbols>, required: true },
    code: { type: String, required: true },
    year: { type: Number as PropType<number | undefined>, default: undefined },
    /** 没选过颜色时取色器显示的颜色：这一年的年份色；资源的设置管着几年时为 null，写"年份色" */
    defaultColor: { type: String as PropType<string | null>, default: null }
  },
  setup(props) {
    // 编辑器卸载、换了资源或年份时丢弃自己的预览（ADR 0044 第 6 节）
    watch(
      () => [props.code, props.year] as const,
      (_, [previous]) => props.symbols.clearYearOutlinePreview(previous)
    );
    onUnmounted(() => props.symbols.clearYearOutlinePreview(props.code));

    return () => {
      const { symbols, code, year } = props;
      const outline = symbols.yearOutlineOf(code, year);
      const off = !outline.visible;
      const color = outline.color ?? props.defaultColor;
      return (
        <section class={[editorStyles.editor, styles.overlaySettings]} aria-label="年份轮廓" data-year-outline-settings>
          <div class={[styles.overlayName, styles.yearOutlineName]}>
            <span>年份轮廓</span>
            <ElSwitch
              size="small"
              ariaLabel="显示年份轮廓"
              modelValue={outline.visible}
              onUpdate:modelValue={(value: unknown) => symbols.setYearOutline(code, { visible: value === true }, year)}
            />
          </div>
          <div class={editorStyles.row}>
            <span class={editorStyles.label}>颜色</span>
            <div class={editorStyles.control}>
              <ElColorPicker
                size="small"
                modelValue={color}
                predefine={PREDEFINE}
                clearable={false}
                disabled={off}
                ariaLabel="年份轮廓的颜色"
                onActiveChange={(value: string | null) => {
                  if (value) {
                    symbols.previewYearOutlineColor(code, value, year, props.defaultColor);
                  } else {
                    symbols.clearYearOutlinePreview(code);
                  }
                }}
                onChange={(value: string | null) => {
                  if (value) {
                    symbols.setYearOutline(code, { color: value }, year);
                  }
                }}
              />
              <span class={editorStyles.hex} data-year-outline-color>
                {color === null ? '年份色' : colorLabel(color)}
              </span>
            </div>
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
                  symbols.setYearOutline(code, { dash }, year);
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
                  symbols.setYearOutline(code, { width }, year);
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
              disabled={!symbols.hasYearOutlineOverride(code, year)}
              onClick={() => symbols.resetYearOutline(code, year)}
            >
              恢复年份轮廓的默认
            </ElButton>
          </div>
        </section>
      );
    };
  }
});
