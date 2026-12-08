import { ArrowDown, ArrowUp, Close } from '@element-plus/icons-vue';
import { useMapOverlay } from '@mx/map-vue';
import { MxPanel } from '@mx/ui';
import { ElButton } from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
import type { FeaturePick } from '../composables/useFeaturePick';
import type { RelatedSummary } from '../composables/useRelatedSummary';
import { type DetailSpecOf, detailSpecOf } from '../detail-fields';
import { FeatureDetailPanel } from './FeatureDetailPanel';
import styles from './FeatureDetailWindow.module.scss';

/** 独立的查询结果外壳，收起保留内容，关闭由页面清除查询与高亮 */
export const FeatureDetailWindow = defineComponent({
  name: 'FeatureDetailWindow',
  props: {
    pick: { type: Object as PropType<FeaturePick>, required: true },
    visible: { type: Boolean, default: true },
    collapsed: { type: Boolean, default: false },
    /** 详情字段的登记，按 code；不传时用登记表，开发页的样例传自己的 */
    specOf: { type: Function as PropType<DetailSpecOf>, default: detailSpecOf },
    /** 挂接的汇总，交给面板 */
    related: { type: Object as PropType<RelatedSummary | null>, default: null }
  },
  emits: {
    close: () => true,
    activate: () => true,
    'update:collapsed': (value: boolean) => typeof value === 'boolean'
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    useMapOverlay(element, 'right');
    return () => (
      <div
        ref={element}
        class={[styles.window, props.collapsed && styles.collapsed]}
        style={props.visible ? undefined : { display: 'none' }}
        data-feature-detail-window
        onPointerdown={() => !props.collapsed && emit('activate')}
      >
        <MxPanel floating headerTone="muted" flush={props.collapsed} title="资源详情" class={styles.shell}>
          {{
            actions: () => [
              <ElButton
                link
                icon={props.collapsed ? ArrowDown : ArrowUp}
                aria-label={props.collapsed ? '展开资源详情' : '收起资源详情'}
                aria-expanded={!props.collapsed}
                onClick={() => emit('update:collapsed', !props.collapsed)}
              />,
              <ElButton link icon={Close} aria-label="关闭资源详情" onClick={() => emit('close')} />
            ],
            default: () => [
              <div class={styles.content} style={props.collapsed ? { display: 'none' } : undefined}>
                <FeatureDetailPanel pick={props.pick} specOf={props.specOf} related={props.related} />
              </div>
            ]
          }}
        </MxPanel>
      </div>
    );
  }
});
