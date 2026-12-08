import { ElButton, ElColorPicker, ElInput, ElOption, ElRadioButton, ElRadioGroup, ElSelect } from 'element-plus';
import { computed, defineComponent, onUnmounted, type PropType, ref, type VNode, watch } from 'vue';
import type { ResourceSymbols } from '../composables/useResourceSymbols';
import { type LegendSwatch, swatchOf } from '../legend';
import { COLOR_PRESETS } from '../palette';
import { POINT_SHAPE_NAMES, POINT_SHAPES } from '../point-shapes';
import { sameTarget, symbolTargetKey, type SymbolTarget } from '../resource-symbols';
import {
  type ColorField,
  colorLabel,
  FILL_STYLE_NAMES,
  FILL_STYLES,
  isFillPattern,
  type LineDash,
  LINE_DASH_NAMES,
  LINE_DASHES,
  outlinePixels,
  parseSize,
  POINT_STROKE_WIDTHS,
  SIZE_LEVELS,
  SIZE_REFERENCES,
  sizePixels,
  type ResourceSymbol,
  type SizeKind,
  type SymbolField,
  type SymbolOverride,
  type SymbolSize
} from '../symbols';
import { LegendSwatchIcon } from './LegendSwatchIcon';
import styles from './SymbolEditor.module.scss';

// Element 的 predefine 要可变数组：模块里复制一份
const PREDEFINE = [...COLOR_PRESETS];
const STROKE_WIDTHS: readonly number[] = POINT_STROKE_WIDTHS;

type SizeKey = 'size' | 'width' | 'outlineWidth';

function sizePatch(key: SizeKey, size: SymbolSize): SymbolOverride {
  if (key === 'size') {
    return { size };
  }
  return key === 'width' ? { width: size } : { outlineWidth: size };
}

type FillValue = Extract<ResourceSymbol, { geometry: 'fill' }>;

// 描边方式里"无描边"的值：只在界面上，存的是宽度 0
const NO_OUTLINE = 'none';

// 自定义输入框接受的最小值：面的描边从一个步长起，0 是"无描边"，在描边方式里选
const customMin = (kind: SizeKind) => (kind === 'outline' ? SIZE_REFERENCES.outline.step : SIZE_REFERENCES[kind].min);

function colorPatch(field: ColorField, color: string): SymbolOverride {
  const patch: Partial<Record<ColorField, string>> = { [field]: color };
  return patch;
}

/**
 * 符号的编辑器（ADR 0044 第 6 节，设计稿 5D.5）：浅灰底的一块，名称在左、控件在右，颜色旁写出色值；
 * 点的形状（ADR 0159）、线型、填充方式的选项带示意，按当前的颜色画。
 * 形状、点选的档位、描边宽度、线型点下就确认；
 * 颜色拖动时预览、确认时写入，取消由取色器报回原来的颜色、拥有者清掉预览；自定义大小回车或失焦时确认，不合法时留在输入框里
 */
export const SymbolEditor = defineComponent({
  name: 'SymbolEditor',
  props: {
    symbols: { type: Object as PropType<ResourceSymbols>, required: true },
    /** 资源的统一样式、分类样式（某个专题）里的一个取值，或者叠加项的一个部分 */
    target: { type: Object as PropType<SymbolTarget>, required: true },
    name: { type: String, required: true },
    /** 由调用方区分当前图例与整个图层的恢复范围 */
    resetLabel: { type: String, default: '恢复默认' },
    /** 只显示这些字段的行（叠加项）；不给时是几何的全部字段。面的描边方式一行对应 outlineDash */
    fields: { type: Array as PropType<readonly SymbolField[] | null>, default: null },
    /** 颜色一行的名称，不给时按字段（如徽标的填充色叫"徽标色"） */
    colorLabels: { type: Object as PropType<Partial<Record<ColorField, string>>>, default: () => ({}) },
    /** 只有各行：没有浅灰底和恢复默认，放在调用方的浅灰框里（叠加项） */
    bare: { type: Boolean, default: false }
  },
  setup(props, { slots }) {
    const symbol = computed(() => props.symbols.symbolOf(props.target));
    const set = (patch: SymbolOverride) => props.symbols.setSymbol(props.target, patch);
    const shows = (field: SymbolField) => props.fields === null || props.fields.includes(field);

    // 取色器随编辑器销毁或换了目标时不会再报回确认的颜色：丢弃这个目标没确认的预览，别的编辑器的新预览不动。
    // 上层每次渲染可能给出新的目标对象，按目标的各个字段（资源、专题、取值）比较；卸载时等取色器先卸载完再丢弃
    watch(
      () => props.target,
      (target, previous) => {
        if (!sameTarget(target, previous)) {
          props.symbols.clearPreview(previous);
        }
      }
    );
    onUnmounted(() => props.symbols.clearPreview(props.target));

    // 点的半径、线的线宽、面的描边宽度
    const sizeField = computed(() => {
      const value = symbol.value;
      if (value?.geometry === 'circle') {
        return { kind: 'circle', key: 'size', label: '大小', size: value.size } as const;
      }
      if (value?.geometry === 'line') {
        return { kind: 'line', key: 'width', label: '线宽', size: value.width } as const;
      }
      if (value?.geometry === 'fill') {
        return { kind: 'outline', key: 'outlineWidth', label: '描边宽度', size: value.outlineWidth } as const;
      }
      return null;
    });

    // 自定义大小的输入框是界面状态：进入自定义时取当前大小的像素；大小变化（选档、恢复默认、别处恢复的偏好）、
    // 换了目标（大小可能相同）时跟着更新
    const customizing = ref(false);
    const draft = ref('');
    const invalid = ref(false);
    const resetDraft = () => {
      const field = sizeField.value;
      draft.value = field ? String(sizePixels(field.kind, field.size)) : '';
      invalid.value = false;
    };
    watch(
      [() => sizeField.value?.size, () => symbolTargetKey(props.target)],
      ([size]) => {
        customizing.value = typeof size === 'number';
        resetDraft();
      },
      { immediate: true }
    );

    const selectSize = (value: string | number | boolean | undefined) => {
      const field = sizeField.value;
      const level = SIZE_LEVELS.find(item => item === value);
      if (field && level) {
        customizing.value = false;
        set(sizePatch(field.key, level));
      }
    };

    // 已经在自定义时不动：输入框里还没确认的值不冲掉
    const customize = () => {
      if (!customizing.value) {
        customizing.value = true;
        resetDraft();
      }
    };

    // 只由自定义的输入框调用
    const commitSize = () => {
      const field = sizeField.value;
      if (!field) {
        return;
      }
      const parsed = parseSize(field.kind, draft.value);
      // 面的描边自定义不收 0：关掉描边只走"描边方式"的"无描边"一条路（存储里 0 仍合法）
      const size = parsed !== null && parsed >= customMin(field.kind) ? parsed : null;
      invalid.value = size === null;
      if (size === null) {
        return;
      }
      draft.value = String(size);
      // 和当前大小的像素相同时不提交：档位换成同样像素的自定义值只会多一条覆盖
      if (size !== sizePixels(field.kind, field.size)) {
        set(sizePatch(field.key, size));
      }
    };

    const commitOnEnter = (event: KeyboardEvent | Event) => {
      if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing) {
        commitSize();
      }
    };

    const renderSize = (): VNode[] => {
      const field = sizeField.value;
      if (!field) {
        return [];
      }
      const { max } = SIZE_REFERENCES[field.kind];
      const min = customMin(field.kind);
      // "自定义"紧跟档位，是单选组外面的文字按钮（用户 2026-11-15）：放不下时整个换到下一行。
      // 自定义时档位一项都不选中，没有选中项的单选组由浏览器让第一项能用 Tab 到达
      const rows = [
        <div key="size" class={styles.row}>
          <span class={styles.label}>{field.label}</span>
          <div class={styles.levels} data-size-levels>
            <ElRadioGroup
              size="small"
              modelValue={customizing.value ? undefined : field.size}
              onUpdate:modelValue={selectSize}
            >
              {SIZE_LEVELS.map(level => (
                <ElRadioButton key={level} value={level}>
                  {level}
                </ElRadioButton>
              ))}
            </ElRadioGroup>
            <ElButton
              class="button-inline"
              link
              type="primary"
              size="small"
              aria-label={`自定义${field.label}`}
              aria-pressed={customizing.value}
              onClick={customize}
            >
              自定义
            </ElButton>
          </div>
        </div>
      ];
      if (customizing.value) {
        rows.push(
          <div key="custom" class={styles.row}>
            <span class={styles.label} />
            <div class={styles.custom}>
              <ElInput
                class={styles.number}
                size="small"
                modelValue={draft.value}
                ariaLabel={`自定义${field.label}，${min}～${max} 像素`}
                onUpdate:modelValue={value => {
                  draft.value = value;
                }}
                onKeydown={commitOnEnter}
                onBlur={commitSize}
              />
              <span class={[styles.hint, invalid.value && styles.invalid]}>{`px，${min}～${max}`}</span>
            </div>
          </div>
        );
      }
      return rows;
    };

    const renderColor = (defaultLabel: string, field: ColorField, value: string) => {
      const label = props.colorLabels[field] ?? defaultLabel;
      return (
        <div key={field} class={styles.row}>
          <span class={styles.label}>{label}</span>
          <div class={styles.control}>
            <ElColorPicker
              size="small"
              modelValue={value}
              showAlpha
              predefine={PREDEFINE}
              clearable={false}
              ariaLabel={`${props.name}的${label}`}
              onActiveChange={(color: string | null) => {
                if (color) {
                  props.symbols.previewColor(props.target, field, color);
                }
              }}
              onChange={(color: string | null) => {
                if (color) {
                  set(colorPatch(field, color));
                }
              }}
            />
            <span class={styles.hex}>{colorLabel(value)}</span>
          </div>
        </div>
      );
    };

    // 线型的示意：按当前的颜色和粗细画一段线（面的描边为 0 时按 1 像素画，免得看不见）
    const dashSwatch = (dash: LineDash): LegendSwatch | null => {
      const preview = symbol.value && swatchOf(symbol.value);
      if (preview?.geometry === 'line') {
        return { ...preview, dash: LINE_DASHES[dash].dasharray };
      }
      if (preview?.geometry === 'fill') {
        const width = Math.max(preview.outlineWidth, 1);
        return { geometry: 'line', color: preview.outline, width, dash: LINE_DASHES[dash].dasharray };
      }
      return null;
    };

    const renderDashSwatch = (dash: LineDash) => {
      const swatch = dashSwatch(dash);
      return swatch && <LegendSwatchIcon swatch={swatch} />;
    };

    // 线的线型（面的描边见 renderOutlineStyle）
    const renderDash = (value: LineDash) => (
      <div key="dash" class={styles.row}>
        <span class={styles.label}>线型</span>
        <ElSelect
          class={styles.select}
          size="small"
          modelValue={value}
          ariaLabel={`${props.name}的线型`}
          onUpdate:modelValue={(name: unknown) => {
            const dash = LINE_DASH_NAMES.find(item => item === name);
            if (dash) {
              set({ dash });
            }
          }}>
          {{
            prefix: () => renderDashSwatch(value),
            default: () =>
              LINE_DASH_NAMES.map(dash => (
                <ElOption key={dash} value={dash} label={LINE_DASHES[dash].label}>
                  <span class={styles.option} data-dash={dash}>
                    {renderDashSwatch(dash)}
                    {LINE_DASHES[dash].label}
                  </span>
                </ElOption>
              ))
          }}
        </ElSelect>
      </div>
    );

    // 点的形状（ADR 0159）：选项带预览，按当前的填充色和描边画出这种形状
    const renderShape = (value: Extract<ResourceSymbol, { geometry: 'circle' }>) => (
      <div key="shape" class={styles.row}>
        <span class={styles.label}>形状</span>
        <ElSelect
          class={styles.select}
          size="small"
          modelValue={value.shape}
          ariaLabel={`${props.name}的形状`}
          onUpdate:modelValue={(name: unknown) => {
            const shape = POINT_SHAPE_NAMES.find(item => item === name);
            if (shape) {
              set({ shape });
            }
          }}>
          {{
            prefix: () => <LegendSwatchIcon swatch={swatchOf(value)} />,
            default: () =>
              POINT_SHAPE_NAMES.map(shape => (
                <ElOption key={shape} value={shape} label={POINT_SHAPES[shape]}>
                  <span class={styles.option} data-shape={shape}>
                    <LegendSwatchIcon swatch={swatchOf({ ...value, shape })} />
                    {POINT_SHAPES[shape]}
                  </span>
                </ElOption>
              ))
          }}
        </ElSelect>
      </div>
    );

    // 填充方式：选项带预览，按当前的颜色画出这种填充方式的样子。无描边时不能再选无填充：两样都没有，地图上就看不见
    // 这一类了（用户 2026-11-24）
    const renderFillStyle = (value: FillValue, noOutline: boolean) => (
      <div key="fillStyle" class={styles.row}>
        <span class={styles.label}>填充方式</span>
        <ElSelect
          class={styles.select}
          size="small"
          modelValue={value.fillStyle}
          ariaLabel={`${props.name}的填充方式`}
          onUpdate:modelValue={(name: unknown) => {
            const fillStyle = FILL_STYLE_NAMES.find(item => item === name);
            if (fillStyle) {
              set({ fillStyle });
            }
          }}>
          {{
            prefix: () => <LegendSwatchIcon swatch={swatchOf(value)} />,
            default: () =>
              FILL_STYLE_NAMES.map(fillStyle => {
                const blocked = fillStyle === 'none' && noOutline && value.fillStyle !== 'none';
                return (
                  <ElOption key={fillStyle} value={fillStyle} label={FILL_STYLES[fillStyle]} disabled={blocked}>
                    <span class={styles.option} data-fill-style={fillStyle}>
                      <LegendSwatchIcon swatch={swatchOf({ ...value, fillStyle })} />
                      {FILL_STYLES[fillStyle]}
                      {blocked && <span class={styles.blocked}>需要描边</span>}
                    </span>
                  </ElOption>
                );
              })
          }}
        </ElSelect>
      </div>
    );

    // 关掉描边前的宽度：同一次编辑里再选回线型时恢复；没有就回到 M（发布的默认可能本来就是 0）。只是界面状态，不保存
    const widthsBeforeNone = new Map<string, SymbolSize>();
    const targetKey = () => symbolTargetKey(props.target);

    // 描边方式（用户 2026-11-24）：同填充方式的"无填充"，第一项是"无描边"，写成宽度 0（ADR 0045，存储的格式不变）；
    // 其余是线型。无填充时不能再选无描边；没有填充方式一行时（叠加项的描边本来就不填充）不受限制
    const renderOutlineStyle = (value: FillValue, noOutline: boolean) => {
      const current = noOutline ? NO_OUTLINE : value.outlineDash;
      const choose = (name: unknown) => {
        if (name === NO_OUTLINE) {
          widthsBeforeNone.set(targetKey(), value.outlineWidth);
          set({ outlineWidth: 0 });
          return;
        }
        const dash = LINE_DASH_NAMES.find(item => item === name);
        if (dash) {
          const width = widthsBeforeNone.get(targetKey()) ?? 'M';
          set(noOutline ? { outlineDash: dash, outlineWidth: width } : { outlineDash: dash });
        }
      };
      const blocked = shows('fillStyle') && value.fillStyle === 'none' && !noOutline;
      return (
        <div key="outlineStyle" class={styles.row}>
          <span class={styles.label}>描边方式</span>
          <ElSelect
            class={styles.select}
            size="small"
            modelValue={current}
            ariaLabel={`${props.name}的描边方式`}
            onUpdate:modelValue={choose}>
            {{
              prefix: () => (noOutline ? null : renderDashSwatch(value.outlineDash)),
              default: () => [
                <ElOption key={NO_OUTLINE} value={NO_OUTLINE} label="无描边" disabled={blocked}>
                  <span class={styles.option} data-dash={NO_OUTLINE}>
                    <span class={styles.optionBlank} />
                    无描边
                    {blocked && <span class={styles.blocked}>需要填充</span>}
                  </span>
                </ElOption>,
                ...LINE_DASH_NAMES.map(dash => (
                  <ElOption key={dash} value={dash} label={LINE_DASHES[dash].label}>
                    <span class={styles.option} data-dash={dash}>
                      {renderDashSwatch(dash)}
                      {LINE_DASHES[dash].label}
                    </span>
                  </ElOption>
                ))
              ]
            }}
          </ElSelect>
        </div>
      );
    };

    // 一行按它改的字段决定显不显示（fields）
    const when = (field: SymbolField, render: () => VNode | VNode[]): VNode[] => {
      if (!shows(field)) {
        return [];
      }
      const rows = render();
      return Array.isArray(rows) ? rows : [rows];
    };

    const renderFields = (): VNode[] => {
      const value = symbol.value;
      if (value?.geometry === 'circle') {
        return [
          ...when('shape', () => renderShape(value)),
          ...when('size', renderSize),
          ...when('fillColor', () => renderColor('填充色', 'fillColor', value.fillColor)),
          ...when('strokeColor', () => renderColor('描边色', 'strokeColor', value.strokeColor)),
          ...when('strokeWidth', () => (
            <div key="strokeWidth" class={styles.row}>
              <span class={styles.label}>描边宽度</span>
              <ElRadioGroup
                size="small"
                modelValue={value.strokeWidth}
                onUpdate:modelValue={width => {
                  const strokeWidth = STROKE_WIDTHS.find(item => item === width);
                  if (strokeWidth !== undefined) {
                    set({ strokeWidth });
                  }
                }}>
                {STROKE_WIDTHS.map(width => (
                  <ElRadioButton key={width} value={width}>
                    {width}
                  </ElRadioButton>
                ))}
              </ElRadioGroup>
            </div>
          ))
        ];
      }
      if (value?.geometry === 'line') {
        return [
          ...when('color', () => renderColor('颜色', 'color', value.color)),
          ...when('width', renderSize),
          ...when('dash', () => renderDash(value.dash))
        ];
      }
      if (value?.geometry === 'fill') {
        // 无填充时填充色用不上（保留着，换回来时还是原来的颜色）；有花纹时才有纹理颜色；
        // 无描边时描边色、描边宽度用不上（描边色保留着）
        const noOutline = outlinePixels(value) === 0;
        return [
          ...when('fillStyle', () => renderFillStyle(value, noOutline)),
          ...(value.fillStyle === 'none'
            ? []
            : when('fillColor', () => renderColor('填充色', 'fillColor', value.fillColor))),
          ...(isFillPattern(value.fillStyle)
            ? when('patternColor', () => renderColor('纹理颜色', 'patternColor', value.patternColor))
            : []),
          ...when('outlineDash', () => renderOutlineStyle(value, noOutline)),
          ...(noOutline
            ? []
            : [
                ...when('outlineColor', () => renderColor('描边色', 'outlineColor', value.outlineColor)),
                ...when('outlineWidth', renderSize)
              ])
        ];
      }
      return [];
    };

    // 按目标标出编辑器：取值、统一样式按取值的键或资源（同原来），叠加项按叠加项和部分，免得和统一样式的编辑器重名
    const marks = () => {
      const { target } = props;
      return target.overlay === undefined
        ? { 'data-symbol-editor': target.item ?? target.code, 'data-symbol-theme': target.theme }
        : { 'data-symbol-overlay': target.overlay, 'data-symbol-part': target.part };
    };

    return () => {
      if (!symbol.value) {
        return null;
      }
      if (props.bare) {
        return (
          <div class={styles.fields} {...marks()}>
            {slots.lead?.()}
            {renderFields()}
          </div>
        );
      }
      return (
        <div class={styles.editor} {...marks()}>
          {slots.lead?.()}
          {renderFields()}
          <div class={styles.footer}>
            <ElButton
              link
              type="primary"
              size="small"
              disabled={!props.symbols.hasOverride(props.target)}
              onClick={() => props.symbols.resetSymbol(props.target)}
            >
              {props.resetLabel}
            </ElButton>
          </div>
        </div>
      );
    };
  }
});
