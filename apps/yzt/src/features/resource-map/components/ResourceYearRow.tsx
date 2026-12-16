import { ElTooltip } from 'element-plus';
import { computed, defineComponent, type PropType } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import rowStyles from '@/shared/map/layer-panel/layer-row.module.scss';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { ResourceLayers } from '../composables/useResourceLayers';
import type { SwipeSide } from '../resource-layers';
import { LegendPreview } from './LegendPreview';
import styles from './ResourceYearRow.module.scss';

/** 卷帘时一侧的名称 */
export const SWIPE_SIDE_NAMES: Readonly<Record<SwipeSide, string>> = { left: '左', right: '右', both: '两侧' };

const NEXT_SIDE: Readonly<Record<SwipeSide, SwipeSide>> = { left: 'right', right: 'both', both: 'left' };

/**
 * 资源的一个年份子行的内容（ADR 0195），放在子行的复选框后面：符号（点了选中并打开这一年的图例）、年份、卷帘时的一侧
 * （点了换下一侧）、移除这一年。资源只选了这一年、拥有者里没有这个资源时不显示
 */
export const ResourceYearRow = defineComponent({
  name: 'ResourceYearRow',
  props: {
    layers: { type: Object as PropType<ResourceLayers>, required: true },
    code: { type: String, required: true },
    year: { type: Number, required: true },
    /** 卷帘时这一年画在哪一侧；叠加时不给 */
    side: { type: String as PropType<SwipeSide>, default: undefined },
    /** 瓦片在加载、已经超过 0.4 秒（ADR 0158） */
    loading: { type: Boolean, default: false }
  },
  emits: {
    legend: () => true,
    side: (side: SwipeSide) => typeof side === 'string'
  },
  setup(props, { emit }) {
    const resource = computed(() => props.layers.state.value.catalog?.resources.get(props.code));
    const display = computed(() => props.layers.state.value.displays.get(props.code));

    return () => {
      const item = resource.value;
      const shown = display.value;
      const year = shown?.years.find(entry => entry.year === props.year);
      if (!item || !shown || !year || shown.years.length < 2) {
        return null;
      }
      const label = `${item.name} ${props.year}`;
      const entry = props.layers.legendOf(props.code, props.year);
      const { side } = props;
      return [
        <ElTooltip {...MAP_TOOLTIP_PROPS} content="图例" placement="top">
          <button
            type="button"
            class={rowStyles.symbol}
            aria-label={`${label}的图例`}
            data-row-symbol
            onClick={() => emit('legend')}
          >
            {entry && <LegendPreview entry={entry} small />}
          </button>
        </ElTooltip>,
        <span class={[rowStyles.name, styles.year]} data-row-text>
          {props.year}
        </span>,
        <span class={rowStyles.fill} />,
        side && year.checked && shown.checked && (
          <button
            type="button"
            class={[rowStyles.trail, styles.side, side === 'both' && styles.both]}
            aria-label={`${label}在卷帘的${SWIPE_SIDE_NAMES[side]}`}
            data-row-side={side}
            onClick={() => emit('side', NEXT_SIDE[side])}
          >
            {SWIPE_SIDE_NAMES[side]}
          </button>
        ),
        <ElTooltip {...MAP_TOOLTIP_PROPS} content="移除" placement="top">
          <button
            type="button"
            class={rowStyles.remove}
            aria-label={`移除：${label}`}
            onClick={() => props.layers.removeYear(props.code, props.year)}
          >
            <SvgIcon name="layer-remove" size={16} />
          </button>
        </ElTooltip>
      ];
    };
  }
});
