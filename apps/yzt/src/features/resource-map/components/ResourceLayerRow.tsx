import { Loading } from '@element-plus/icons-vue';
import { ElCheckbox, ElIcon, ElOption, ElSelect, ElTooltip } from 'element-plus';
import { computed, defineComponent, type PropType, ref } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import rowStyles from '@/shared/map/layer-panel/layer-row.module.scss';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { ResourceLayers } from '../composables/useResourceLayers';
import type { ResourceSymbols } from '../composables/useResourceSymbols';
import { filterText, isFiltering } from '../feature-filter';
import { legendEntry } from '../legend';
import { RESOURCE_STATUS_KINDS, type ResourceStatusKind, resourceStatuses } from '../resource-status';
import { LegendPreview } from './LegendPreview';
import { ResourceStatusIcon } from './ResourceStatusIcon';
import styles from './ResourceLayerRow.module.scss';

// "盖住模型"（ADR 0161 的 S4）：图标的提示和读屏名称是同一句；提示在悬停和键盘聚焦时都显示
const COVER_TIP = '盖住模型：调低透明度可以透出模型';
const COVER_TRIGGERS: ('hover' | 'focus')[] = ['hover', 'focus'];
// 年份框里只剩一年时那一项的提示
const LAST_YEAR_TIP = '至少保留一个年份';

/**
 * 当前图层里一个资源的行内容（ADR 0157），放在图层列表的手柄、复选框后面：符号（点了选中并打开图例）、名称、
 * 紧跟名称的状态（过滤着时一个主色的漏斗，点了打开过滤，ADR 0173；会把模型盖住时一个橙色的图标，ADR 0161；
 * 瓦片加载超过 0.4 秒时转圈，ADR 0158；状态图标，ADR 0059）、
 * 年份（多年份是不带箭头的小下拉，选项是复选框、顶上有全选，选了几年时写"已选N年"、悬停列出各年，各年是下面的子行，ADR 0195）、移除。
 * 拥有者里没有这个资源时不显示
 */
export const ResourceLayerRow = defineComponent({
  name: 'ResourceLayerRow',
  props: {
    layers: { type: Object as PropType<ResourceLayers>, required: true },
    symbols: { type: Object as PropType<Pick<ResourceSymbols, 'overrideOf'>>, required: true },
    code: { type: String, required: true },
    /** 当前的缩放级别（整数），判断是否到了最小显示级别 */
    level: { type: Number, required: true },
    /** 瓦片在加载、已经超过 0.4 秒：和状态栏的请求状态用同一份（ADR 0158） */
    loading: { type: Boolean, default: false },
    /** 这一轮加载结束、有瓦片失败：和状态栏的请求状态用同一份（ADR 0167） */
    tileFailed: { type: Boolean, default: false },
    /** 三维里画在模型上面、接近不透明的面：名称后面一个"盖住模型"的图标（ADR 0161），由页面判断 */
    covering: { type: Boolean, default: false },
    /** 显示哪几种状态图标：部署时在 .env 里关掉的不显示（ADR 0167） */
    statusKinds: {
      type: Array as PropType<readonly ResourceStatusKind[]>,
      default: () => RESOURCE_STATUS_KINDS
    }
  },
  emits: {
    legend: () => true,
    /** 点了名称后面的漏斗：打开过滤（ADR 0173） */
    filter: () => true,
    remove: () => true
  },
  setup(props, { emit }) {
    const resource = computed(() => props.layers.state.value.catalog?.resources.get(props.code));
    const display = computed(() => props.layers.state.value.displays.get(props.code));

    // 年份的下拉开着时不显示悬停的年份列表：会盖住选项
    const yearsOpen = ref(false);

    // 全选：没全选时选上全部；全选了再点只留最上面的一年（一个资源至少一年，ADR 0195）
    const toggleAll = (all: readonly number[], selected: readonly number[]) => {
      const first = selected[0];
      setYears(selected, selected.length === all.length && first !== undefined ? [first] : all);
    };

    // 年份框里勾、去掉年份（ADR 0195）：最后一年去不掉，移除资源用行尾的移除
    const setYears = (previous: readonly number[], next: readonly number[]) => {
      for (const year of next.filter(item => !previous.includes(item))) {
        props.layers.addYear(props.code, year);
      }
      for (const year of previous.filter(item => !next.includes(item))) {
        if ((display.value?.years.length ?? 0) > 1) {
          props.layers.removeYear(props.code, year);
        }
      }
    };

    return () => {
      const item = resource.value;
      const shown = display.value;
      if (!item || !shown) {
        return null;
      }
      const { name } = item;
      const statuses = resourceStatuses({
        checked: shown.checked,
        configError: props.layers.configErrors.value.has(props.code),
        tileError: props.tileFailed,
        minzoom: props.layers.minzoomOf(props.code),
        zoom: props.level
      }).filter(status => props.statusKinds.includes(status.kind));
      const years = item.years.toReversed();
      const selected = shown.years.map(({ year }) => year);
      // 只选一年时符号同那一年；几年时是资源的样式
      const entry = selected.length > 1 ? legendEntry(item, selected[0], props.symbols.overrideOf(props.code), shown.filter) : props.layers.legendOf(props.code);
      return [
        <ElTooltip {...MAP_TOOLTIP_PROPS} content="图例" placement="top">
          <button
            type="button"
            class={rowStyles.symbol}
            aria-label={`${name}的图例`}
            data-row-symbol
            onClick={() => emit('legend')}
          >
            {entry && <LegendPreview entry={entry} small />}
          </button>
        </ElTooltip>,
        <span class={rowStyles.name} title={name} data-row-text>
          {name}
        </span>,
        <span class={rowStyles.status}>
          {isFiltering(shown.filter) && (
            <ElTooltip
              {...MAP_TOOLTIP_PROPS}
              content={`已过滤：${filterText(props.code, shown.filter)}`}
              placement="top"
            >
              <button
                type="button"
                class={rowStyles.filtered}
                aria-label={`${name}已过滤：${filterText(props.code, shown.filter)}。打开过滤`}
                data-row-filtered
                onClick={() => emit('filter')}
              >
                <SvgIcon name="layer-filter" size={16} />
              </button>
            </ElTooltip>
          )}
          {props.covering && (
            <ElTooltip {...MAP_TOOLTIP_PROPS} content={COVER_TIP} placement="top" trigger={COVER_TRIGGERS}>
              <span class={rowStyles.cover} tabindex={0} role="img" aria-label={COVER_TIP} data-row-cover>
                <SvgIcon name="model-covered" size={16} />
              </span>
            </ElTooltip>
          )}
          {props.loading && (
            <ElIcon class={['is-loading', rowStyles.spinner]} aria-label="加载中">
              <Loading />
            </ElIcon>
          )}
          <ResourceStatusIcon statuses={statuses} />
        </span>,
        <span class={rowStyles.fill} />,
        years.length > 1 ? (
          <ElTooltip
            {...MAP_TOOLTIP_PROPS}
            content={selected.join('、')}
            placement="top"
            disabled={selected.length < 2 || yearsOpen.value}
          >
            <ElSelect
              class={[rowStyles.trail, styles.years, 'select-no-arrow', 'select-compact']}
              popperClass="select-dropdown-checkbox"
              size="small"
              multiple
              modelValue={selected}
              aria-label={`${name}的年份`}
              data-row-years
              onUpdate:modelValue={(next: number[]) => setYears(selected, next)}
              onVisible-change={(open: boolean) => {
                yearsOpen.value = open;
              }}
            >
              {{
                header: () => (
                  <ElCheckbox
                    modelValue={selected.length === years.length}
                    indeterminate={selected.length < years.length}
                    data-years-all
                    onUpdate:modelValue={() => toggleAll(years, selected)}
                  >
                    全选
                  </ElCheckbox>
                ),
                default: () =>
                  years.map(year => {
                    // 只剩这一年时灰着、悬停说明（用户 2026-12-17）：去掉资源用行尾的移除
                    const last = selected.length === 1 && selected[0] === year;
                    // 提示挂在整个选项上：选项里的复选框不接鼠标
                    return (
                      <ElTooltip
                        key={year}
                        {...MAP_TOOLTIP_PROPS}
                        content={LAST_YEAR_TIP}
                        placement="right"
                        disabled={!last}
                      >
                        <ElOption label={String(year)} value={year} disabled={last}>
                          <ElCheckbox modelValue={selected.includes(year)} disabled={last} tabindex={-1}>
                            {year}
                          </ElCheckbox>
                        </ElOption>
                      </ElTooltip>
                    );
                  }),
                tag: () => (
                  <span class={styles.yearsText} data-row-text>
                    {selected.length > 1 ? `已选${selected.length}年` : selected[0]}
                  </span>
                )
              }}
            </ElSelect>
          </ElTooltip>
        ) : (
          <span class={[rowStyles.trail, rowStyles.trailText]} data-row-text>
            {selected[0]}
          </span>
        ),
        <ElTooltip {...MAP_TOOLTIP_PROPS} content="移除" placement="top">
          <button type="button" class={rowStyles.remove} aria-label={`移除：${name}`} onClick={() => emit('remove')}>
            <SvgIcon name="layer-remove" size={16} />
          </button>
        </ElTooltip>
      ];
    };
  }
});
