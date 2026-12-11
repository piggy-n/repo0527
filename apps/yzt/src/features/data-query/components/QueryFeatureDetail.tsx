import { ArrowDown, ArrowUp, Close, Loading } from '@element-plus/icons-vue';
import { useMapOverlay } from '@mx/map-vue';
import { MxPanel, MxTitle } from '@mx/ui';
import { ElButton, ElIcon } from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import {
  canShowAllFields,
  detailRowsOf,
  detailTitleOf,
  type FeatureRow
} from '@/shared/map/feature-detail/fields';
import type { LocatedFeature, ResultFeatureDetail } from '../composables/useResultFeatureDetail';
import styles from './QueryFeatureDetail.module.scss';

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : '未知错误');

const renderRow = ({ key, label, value }: FeatureRow) => (
  <div key={key} class={styles.row}>
    <dt title={label ?? key}>{label ?? <span class={styles.code}>{key}</span>}</dt>
    <dd class={value === null ? styles.dim : undefined} data-empty={value === null || undefined}>
      {value ?? '-'}
    </dd>
  </div>
);

/** 数据查询结果的要素详情卡片：外壳、字段展示与“默认重要字段 + 展开全部”规则同现状底图资源详情 */
export const QueryFeatureDetail = defineComponent({
  name: 'QueryFeatureDetail',
  props: {
    detail: { type: Object as PropType<ResultFeatureDetail>, required: true },
    collapsed: { type: Boolean, default: false }
  },
  emits: {
    close: () => true,
    'update:collapsed': (value: boolean) => typeof value === 'boolean'
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    useMapOverlay(element, 'right');
    const loading = useDelayedFlag(() => props.detail.status.value?.kind === 'loading');
    // 有重要字段时默认只列重要字段；切到显示全部后换要素仍保持，关闭卡片销毁时恢复默认
    const showAll = ref(false);

    const renderBody = (target: LocatedFeature) => {
      const current = props.detail.status.value;
      const properties = current?.kind === 'ready' ? current.detail.properties : target.record;
      const title = detailTitleOf(target.resourceCode, properties, target.resourceName);
      return (
        <div class={styles.body} data-query-feature-detail>
          <div class={styles.heading}>
            <MxTitle>
              {{
                default: () => <span title={title}>{title}</span>,
                extra: () => (
                  <button
                    type="button"
                    class={styles.iconButton}
                    disabled={current?.kind !== 'ready'}
                    aria-label="定位到要素"
                    title="定位到要素"
                    onClick={props.detail.relocate}
                  >
                    <SvgIcon name="focus" size={16} />
                  </button>
                )
              }}
            </MxTitle>
            <div class={styles.meta}>
              <span class={styles.metaText}>
                {target.resourceName} · {target.year}
              </span>
            </div>
          </div>
          {current?.kind === 'ready' && (
            <>
              <dl class={styles.rows}>
                {detailRowsOf(current.detail.properties, current.detail.fields, showAll.value).map(renderRow)}
              </dl>
              {canShowAllFields(current.detail.fields) && (
                <div class={styles.more}>
                  <button type="button" class={styles.link} onClick={() => (showAll.value = !showAll.value)}>
                    {showAll.value ? '只显示重要字段' : '显示全部'}
                  </button>
                </div>
              )}
            </>
          )}
          {current?.kind === 'loading' && loading.value && (
            <div class={styles.state}>
              <ElIcon class={['is-loading', styles.spinner]}>
                <Loading />
              </ElIcon>
              <span>正在加载详情…</span>
            </div>
          )}
          {current?.kind === 'failed' && (
            <div class={styles.error} role="alert" data-detail-error>
              <SvgIcon class={styles.errorIcon} name="warning" size={14} />
              <span class={styles.errorText}>详情加载失败：{errorMessage(current.error)}</span>
              <button type="button" class={styles.link} onClick={props.detail.retry}>
                重试
              </button>
            </div>
          )}
        </div>
      );
    };

    return () => {
      const target = props.detail.selected.value;
      if (!target) {
        return null;
      }
      return (
        <div
          ref={element}
          class={[styles.window, props.collapsed && styles.collapsed]}
          data-query-detail-window
        >
          <MxPanel floating headerTone="muted" flush={props.collapsed} title="资源详情" class={styles.shell}>
            {{
              actions: () => [
                <ElButton
                  key="fold"
                  link
                  icon={props.collapsed ? ArrowDown : ArrowUp}
                  aria-label={props.collapsed ? '展开资源详情' : '收起资源详情'}
                  aria-expanded={!props.collapsed}
                  onClick={() => emit('update:collapsed', !props.collapsed)}
                />,
                <ElButton key="close" link icon={Close} aria-label="关闭资源详情" onClick={() => emit('close')} />
              ],
              default: () => (props.collapsed ? null : renderBody(target))
            }}
          </MxPanel>
        </div>
      );
    };
  }
});
