import { defineComponent, type PropType, ref } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import styles from './SwipeDivider.module.scss';

// 方向键一次挪的比例
const KEY_STEP = 0.02;

/**
 * 卷帘的分隔条（ADR 0195）：按住拖动，方向键微调；位置是在地图宽度上的比例，由页面持有。
 * 拖柄左右写这一侧对比的年份，没有就不写
 */
export const SwipeDivider = defineComponent({
  name: 'SwipeDivider',
  props: {
    position: { type: Number, required: true },
    leftYears: { type: Array as PropType<readonly number[]>, default: () => [] },
    rightYears: { type: Array as PropType<readonly number[]>, default: () => [] }
  },
  emits: {
    'update:position': (position: number) => Number.isFinite(position)
  },
  setup(props, { emit }) {
    const root = ref<HTMLElement>();
    const dragging = ref(false);

    const moveTo = (clientX: number) => {
      const box = root.value?.parentElement?.getBoundingClientRect();
      if (box && box.width > 0) {
        emit('update:position', Math.min(Math.max((clientX - box.left) / box.width, 0), 1));
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      dragging.value = true;
    };
    const onPointerMove = (event: PointerEvent) => {
      if (dragging.value) {
        moveTo(event.clientX);
      }
    };
    const onPointerUp = () => {
      dragging.value = false;
    };
    const onKeydown = (event: KeyboardEvent) => {
      const step = event.key === 'ArrowLeft' ? -KEY_STEP : event.key === 'ArrowRight' ? KEY_STEP : 0;
      if (step !== 0) {
        event.preventDefault();
        emit('update:position', Math.min(Math.max(props.position + step, 0), 1));
      }
    };

    return () => (
      <div
        ref={root}
        class={[styles.divider, dragging.value && styles.dragging]}
        style={{ left: `${props.position * 100}%` }}
        role="separator"
        aria-orientation="vertical"
        aria-label="卷帘"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(props.position * 100)}
        tabindex={0}
        data-swipe-divider
        onPointerdown={onPointerDown}
        onPointermove={onPointerMove}
        onPointerup={onPointerUp}
        onPointercancel={onPointerUp}
        onKeydown={onKeydown}
      >
        {props.leftYears.length > 0 && (
          <span class={[styles.tag, styles.left]} data-swipe-tag="left">
            {props.leftYears.join('、')}
          </span>
        )}
        {props.rightYears.length > 0 && (
          <span class={[styles.tag, styles.right]} data-swipe-tag="right">
            {props.rightYears.join('、')}
          </span>
        )}
        <span class={styles.handle}>
          <SvgIcon name="compare-swipe" size={16} />
        </span>
      </div>
    );
  }
});
