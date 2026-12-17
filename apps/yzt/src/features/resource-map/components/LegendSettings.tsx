import { ArrowLeft } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { ElButton, ElOption, ElRadioButton, ElRadioGroup, ElSelect } from 'element-plus';
import { defineComponent, type PropType } from 'vue';
import type { ResourceLayers } from '../composables/useResourceLayers';
import type { ResourceSymbols } from '../composables/useResourceSymbols';
import { type LegendEntry, type LegendOverlay, landuseItemLabel, landuseLegendItems, swatchOf } from '../legend';
import type { SymbolMode, SymbolTarget } from '../resource-symbols';
import { listedClassItems, resourceStyle, themeStyle } from '../style-registry';
import type { ColorField } from '../symbols';
import { drawnYears } from '../resource-layers';
import { OVERLAY_FIELDS } from '../value-overlays';
import { yearColor } from '../year-styles';
import { LegendSwatchIcon } from './LegendSwatchIcon';
import styles from './ResourceLegend.module.scss';
import { SymbolEditor } from './SymbolEditor';
import editorStyles from './SymbolEditor.module.scss';
import { YearOutlineSettings } from './YearOutlineSettings';

const MODES: readonly { readonly value: SymbolMode; readonly label: string }[] = [
  { value: 'classified', label: '按类别配色' },
  { value: 'uniform', label: '统一配色' }
];

// 地类的平铺目录，按编码排好；下拉里只留资源实际有的
const LANDUSE_ITEMS = landuseLegendItems();

// 叠加项的徽标是点，填充色就是徽标的颜色
const BADGE_LABELS: Partial<Record<ColorField, string>> = { fillColor: '徽标色' };

// 点的小标：填充色就是小标的颜色
const POINT_BADGE_LABELS: Partial<Record<ColorField, string>> = { fillColor: '小标色' };

interface Choice {
  readonly key: string;
  readonly name: string;
  readonly label: string;
}

// 选类别的下拉：当前专题里资源实际有的全部类别（地类按规则的 only），不跟着要素过滤（ADR 0173）：过滤掉的类别在图例里淡显，
// 也能从这里选来改。原来地类列全表，选到资源没有的一类时编辑器是空的（2026-11-24 审查）
function choicesOf(entry: LegendEntry): Choice[] {
  if (entry.kind === 'symbol') {
    return [];
  }
  const style = themeStyle(resourceStyle(entry.code), entry.theme);
  const rule = style?.color;
  if (!style || !rule) {
    return [];
  }
  const items = listedClassItems(style, rule);
  if (entry.kind === 'landuse') {
    const keys = new Set(items.map(item => item.key));
    return LANDUSE_ITEMS.filter(item => keys.has(item.key)).map(item => ({
      key: item.key,
      name: item.name,
      label: landuseItemLabel(item)
    }));
  }
  return items.map(item => ({ key: item.key, name: item.label, label: item.label }));
}

/**
 * 一个资源的样式设置（ADR 0044、0175）：标题和"返回图例"（图层浮层没有这一行）、显示方式（单一符号没有）、符号编辑器
 * （按类别配色时灰框的第一行选类别）、恢复整个图层默认。显示方式只在这里切换（用户 2026-11-24 去掉了图例上的快捷切换）。
 * 右侧的"图例"页和图层的图例浮层共用；要改的类别由上层保管，点了子图例的一类进来时就是它。
 * 条目带 styleYear 时改这一年（ADR 0195 第 3 节），多一个"恢复这一年的默认"
 */
export const LegendSettings = defineComponent({
  name: 'LegendSettings',
  props: {
    layers: { type: Object as PropType<Pick<ResourceLayers, 'state'>>, required: true },
    symbols: { type: Object as PropType<ResourceSymbols>, required: true },
    entry: { type: Object as PropType<LegendEntry>, required: true },
    /** 按类别配色时要改的类别；没有或已经不在类别里时是第一类 */
    selected: { type: String as PropType<string | undefined>, default: undefined },
    /**
     * 标题行（资源名和"返回图例"）：右侧"图例"页有；图层浮层的标题栏已经有名称和按下的"样式设置"，再点它就回到图例，
     * 没有这一行（用户 2026-11-25）
     */
    heading: { type: Boolean, default: true },
    /** 从图例的叠加项进来时是它的 id：这一块标上 data-settings-focus，上层进设置时把焦点给它 */
    focusOverlay: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    back: () => true,
    'update:selected': (key: string) => typeof key === 'string'
  },
  setup(props, { emit }) {
    const selectMode = (value: unknown) => {
      const mode = MODES.find(item => item.value === value);
      if (mode) {
        props.symbols.setMode(props.entry.code, mode.value, props.entry.styleYear);
      }
    };
    // 要改的年份：资源画着两年以上时的年份条目；没有时改资源
    const yearOf = () => {
      const year = props.entry.styleYear;
      return year === undefined ? {} : { year };
    };
    // 分类样式里一类的目标：带上当前专题
    const itemTarget = (item: string): SymbolTarget => {
      const { entry } = props;
      const theme = entry.kind === 'symbol' ? undefined : entry.theme;
      return { code: entry.code, ...yearOf(), item, ...(theme === undefined ? {} : { theme }) };
    };
    const swatchOfItem = (item: string) => {
      const symbol = props.symbols.symbolOf(itemTarget(item));
      return symbol && <LegendSwatchIcon swatch={swatchOf(symbol)} />;
    };
    // 改过的类别在下拉的选项和选中的值后面标一个点（丙方案，用户 2026-12-16）
    const editedMark = (item: string) =>
      props.symbols.hasOverride(itemTarget(item)) && (
        <i class={editorStyles.editedMark} role="img" title="改过样式" aria-label="改过样式" data-edited-mark />
      );

    // 灰框的第一行：选类别，可搜索，选项带符号
    const renderPicker = (choices: readonly Choice[], current: Choice) => (
      <div class={editorStyles.row}>
        <span class={editorStyles.label}>类别</span>
        <ElSelect
          class={editorStyles.select}
          size="small"
          filterable
          ariaLabel="选择要修改的类别"
          modelValue={current.key}
          onUpdate:modelValue={(value: unknown) => {
            if (typeof value === 'string' && choices.some(choice => choice.key === value)) {
              emit('update:selected', value);
            }
          }}
        >
          {{
            prefix: () => swatchOfItem(current.key),
            label: ({ label }: { label: string }) => (
              <span class={editorStyles.selectedLabel}>
                <span class={editorStyles.selectedText}>{label}</span>
                {editedMark(current.key)}
              </span>
            ),
            default: () =>
              choices.map(choice => (
                <ElOption key={choice.key} value={choice.key} label={choice.label}>
                  <span class={editorStyles.option} data-class-option={choice.key}>
                    {swatchOfItem(choice.key)}
                    {choice.label}
                    {editedMark(choice.key)}
                  </span>
                </ElOption>
              ))
          }}
        </ElSelect>
      </div>
    );

    // 一个叠加项一块浅灰框：名称和符号，描边的三行、点的填充色、徽标色（点上叫小标色）（同一个符号编辑器的行和取色预览；
    // 这种几何上不画的部分符号为 null，编辑器什么也不画），最后是恢复这一项的默认
    const renderOverlay = (code: string, overlay: LegendOverlay) => {
      const outline: SymbolTarget = { code, ...yearOf(), overlay: overlay.id, part: 'outline' };
      const tint: SymbolTarget = { code, ...yearOf(), overlay: overlay.id, part: 'tint' };
      const badge: SymbolTarget = { code, ...yearOf(), overlay: overlay.id, part: 'badge' };
      const customized = [outline, tint, badge].some(target => props.symbols.hasOverride(target));
      const point = props.layers.state.value.catalog?.resources.get(code)?.geometry === 'circle';
      return (
        <section
          key={overlay.id}
          class={[editorStyles.editor, styles.overlaySettings]}
          tabindex={-1}
          aria-label={overlay.label}
          data-overlay-settings={overlay.id}
          data-settings-focus={props.focusOverlay === overlay.id || undefined}
        >
          <div class={styles.overlayName}>
            <LegendSwatchIcon swatch={overlay.swatch} size="item" />
            <span>{overlay.label}</span>
          </div>
          <SymbolEditor
            symbols={props.symbols}
            target={outline}
            name={overlay.label}
            fields={OVERLAY_FIELDS.outline}
            bare
          />
          <SymbolEditor
            symbols={props.symbols}
            target={tint}
            name={overlay.label}
            fields={OVERLAY_FIELDS.tint}
            bare
          />
          <SymbolEditor
            symbols={props.symbols}
            target={badge}
            name={overlay.label}
            fields={OVERLAY_FIELDS.badge}
            colorLabels={point ? POINT_BADGE_LABELS : BADGE_LABELS}
            bare
          />
          <div class={editorStyles.footer}>
            <ElButton
              link
              type="primary"
              size="small"
              disabled={!customized}
              onClick={() => props.symbols.resetOverlay(code, overlay.id, props.entry.styleYear)}
            >
              {`恢复${overlay.label}的默认`}
            </ElButton>
          </div>
        </section>
      );
    };

    return () => {
      const { entry } = props;
      const classified = entry.kind !== 'symbol' && entry.mode === 'classified';
      const choices = classified ? choicesOf(entry) : [];
      const current = choices.find(choice => choice.key === props.selected) ?? choices[0];
      const target: SymbolTarget = current ? itemTarget(current.key) : { code: entry.code, ...yearOf() };
      const { styleYear } = entry;
      // 年份轮廓没选过颜色时显示的年份色：这一年的；只画一年的资源是那一年的；资源的设置管着几年时没有
      const drawn = drawnYears(props.layers.state.value.displays.get(entry.code));
      const outlineYear = styleYear ?? (drawn.length === 1 ? drawn[0] : undefined);
      const defaultOutlineColor = outlineYear === undefined ? null : yearColor(outlineYear);
      return (
        <div
          class={styles.configuration}
          // 没有标题行时（图层浮层）进来的焦点放在整块上，读屏报出"样式设置"，下一个 Tab 就是第一项
          role={props.heading ? undefined : 'group'}
          aria-label={props.heading ? undefined : `${entry.name}的样式设置`}
          tabindex={props.heading ? undefined : -1}
          data-legend-settings={entry.code}
          style={{ '--legend-opacity': props.layers.state.value.displays.get(entry.code)?.opacity }}
        >
          {/* 右侧图例进来时焦点放在这一行（读屏报出换了视图），下一个 Tab 就是"返回图例" */}
          {props.heading && (
            <div class={styles.settingsHeading} tabindex={-1} data-settings-heading>
              <MxTitle>{styleYear === undefined ? entry.name : `${entry.name}（${styleYear}）`}</MxTitle>
              <ElButton class={styles.back} link size="small" icon={ArrowLeft} onClick={() => emit('back')}>
                返回图例
              </ElButton>
            </div>
          )}
          {/* 样式方式按维度固定的资源（二维统一、三维按类别）不能切换 */}
          {entry.kind !== 'symbol' && !resourceStyle(entry.code).classifiedInScene && (
            <div class={styles.modeRow}>
              <span class={styles.modeLabel}>显示方式</span>
              <ElRadioGroup size="small" aria-label="图层配色方式" modelValue={entry.mode} onUpdate:modelValue={selectMode}>
                {MODES.map(mode => (
                  <ElRadioButton key={mode.value} value={mode.value}>
                    {mode.label}
                  </ElRadioButton>
                ))}
              </ElRadioGroup>
            </div>
          )}
          <SymbolEditor
            symbols={props.symbols}
            target={target}
            name={current ? current.name : entry.name}
            resetLabel={current ? `恢复${current.name}的默认` : '恢复默认'}
          >
            {{ lead: () => current && renderPicker(choices, current) }}
          </SymbolEditor>
          {entry.overlays?.map(overlay => renderOverlay(entry.code, overlay))}
          {/* 年份轮廓都有，只画一年的资源也能开（ADR 0197） */}
          <YearOutlineSettings
            symbols={props.symbols}
            code={entry.code}
            year={styleYear}
            defaultColor={defaultOutlineColor}
          />
          <div class={styles.resetLayer}>
            {styleYear !== undefined && (
              <ElButton
                link
                type="primary"
                size="small"
                disabled={!props.symbols.isCustomized(entry.code, styleYear)}
                aria-label={`恢复${entry.name}${styleYear}年的默认符号`}
                data-reset-year
                onClick={() => props.symbols.resetYear(entry.code, styleYear)}
              >
                恢复这一年的默认
              </ElButton>
            )}
            <ElButton
              link
              type="primary"
              size="small"
              disabled={!props.symbols.isCustomized(entry.code)}
              aria-label={`恢复${entry.name}整个图层的默认符号`}
              onClick={() => props.symbols.resetResource(entry.code)}
            >
              恢复整个图层默认
            </ElButton>
          </div>
        </div>
      );
    };
  }
});
