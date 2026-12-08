import { defineComponent, type PropType } from 'vue';
import type { LegendOverlay } from '../legend';
import { LegendSwatchIcon } from './LegendSwatchIcon';
import styles from './ValueLegend.module.scss';

/**
 * 资源下面的叠加项（如"空置"）：一行一项，符号按几何画（面是透明的面、叠加的描边、中间的徽标，点是改过颜色的点或小标），样子同子图例的一类；
 * 点击交给上层打开样式设置、聚焦这一项。过滤把命中的取值都滤掉时淡显，同过滤掉的类别
 */
export const OverlayLegend = defineComponent({
  name: 'OverlayLegend',
  props: {
    overlays: { type: Array as PropType<readonly LegendOverlay[]>, required: true }
  },
  emits: {
    edit: (id: string) => typeof id === 'string'
  },
  setup(props, { emit }) {
    return () => (
      <ul class={styles.values}>
        {props.overlays.map(overlay => (
          <li key={overlay.id} data-overlay={overlay.id}>
            <button
              type="button"
              class={[styles.row, overlay.excluded && styles.excluded]}
              title={overlay.excluded ? `${overlay.label}（已过滤）` : overlay.label}
              aria-label={`编辑${overlay.label}样式${overlay.excluded ? '（已过滤）' : ''}`}
              data-excluded={overlay.excluded || undefined}
              onClick={() => emit('edit', overlay.id)}
            >
              <LegendSwatchIcon swatch={overlay.swatch} size="item" />
              <span class={styles.label}>{overlay.label}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  }
});
