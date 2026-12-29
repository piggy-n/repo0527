import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Close, Loading } from '@element-plus/icons-vue';
import { useMapOverlay } from '@mx/map-vue';
import { MxPanel, MxTitle } from '@mx/ui';
import { ElButton, ElIcon, ElTooltip } from 'element-plus';
import { defineComponent, type PropType, ref, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { FeatureDetailRows } from '@/shared/map/feature-detail/FeatureDetailRows';
import {
  canShowAllFields,
  detailRowsOf,
  detailTitleOf
} from '@/shared/map/feature-detail/fields';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { QueryPickList } from '../composables/useQueryFeaturePick';
import type { LocatedFeature, ResultFeatureDetail } from '../composables/useResultFeatureDetail';
import type { PickedQueryFeature } from '../query-pick';
import styles from './QueryFeatureDetail.module.scss';

/** 当页可定位要素的连续翻页信息（自动跳过无 guid 的行） */
export interface DetailPager {
  /** 当前要素在当页可定位记录中的 1-based 序号 */
  readonly index: number;
  /** 当页可定位记录总数 */
  readonly total: number;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : '未知错误');

/** 数据查询结果的要素详情卡片：外壳、字段展示与“默认重要字段 + 展开全部”规则同现状底图资源详情 */
export const QueryFeatureDetail = defineComponent({
  name: 'QueryFeatureDetail',
  props: {
    detail: { type: Object as PropType<ResultFeatureDetail>, required: true },
    collapsed: { type: Boolean, default: false },
    /** 当页可定位记录的连续核查翻页信息（总计 > 1 条时在标题栏右侧显示） */
    pager: { type: Object as PropType<DetailPager | null>, default: null },
    /** 地图点选命中多个重叠要素时的候选列表 */
    candidates: { type: Object as PropType<QueryPickList | null>, default: null },
    /** 当前详情是否从候选列表进入（为 true 时显示返回列表按钮） */
    canGoBack: { type: Boolean, default: false }
  },
  emits: {
    close: () => true,
    prev: () => true,
    next: () => true,
    choose: (item: PickedQueryFeature) => typeof item === 'object',
    back: () => true,
    'update:collapsed': (value: boolean) => typeof value === 'boolean'
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    const candidateScroller = ref<HTMLElement>();
    useMapOverlay(element, 'right');
    const loading = useDelayedFlag(() => props.detail.status.value?.kind === 'loading');
    // 有重要字段时默认只列重要字段；切到显示全部后换要素仍保持，关闭卡片销毁时恢复默认
    const showAll = ref(false);

    // 每次新的多要素点选把候选列表滚回顶部
    watch(
      () => props.candidates?.id,
      () => {
        candidateScroller.value?.scrollTo(0, 0);
      },
      { flush: 'post' }
    );

    const renderCandidates = (list: QueryPickList) => {
      const layers = new Set(list.items.map(item => item.layerCode));
      const multiLayer = layers.size > 1;
      const first = list.items[0];
      const title = !multiLayer && first ? first.resourceName : '命中要素';
      const meta = !multiLayer && first ? `${first.year} · 共 ${list.items.length} 个` : `共 ${list.items.length} 个`;
      return (
        <div class={styles.body} data-query-pick-candidates>
          <div class={styles.heading}>
            <MxTitle>{title}</MxTitle>
            <div class={styles.meta}>
              <span class={styles.metaText}>{meta}</span>
            </div>
          </div>
          <div ref={candidateScroller} class={styles.candidateScroller}>
            <ul class={styles.candidates}>
              {list.items.map((item, index) => {
                // 空间查询或无业务标题属性时附带尾段短标识区分同名候选（真实 guid 前缀常相同，取末 6 位）
                const named = detailTitleOf(item.resourceCode, item.record, '');
                const itemTitle = named !== '' ? named : `${item.resourceName} #${item.guid.slice(-6)}`;
                return (
                  <li key={item.key}>
                    <button
                      type="button"
                      class={styles.candidate}
                      data-pick-candidate={item.guid}
                      onClick={() => emit('choose', item)}
                    >
                      <span class={styles.candidateIndex}>{index + 1}</span>
                      {multiLayer && (
                        <span
                          class={styles.candidateDot}
                          style={{ backgroundColor: item.color }}
                          aria-hidden="true"
                        />
                      )}
                      <span class={styles.candidateName} title={itemTitle}>
                        {itemTitle}
                      </span>
                      {multiLayer && (
                        <span class={styles.candidateLayer} title={`${item.resourceName} ${item.year}`}>
                          {item.resourceName} {item.year}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      );
    };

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
                  <div class={styles.titleActions}>
                    {props.canGoBack && (
                      <button type="button" class={styles.link} onClick={() => emit('back')}>
                        <SvgIcon name="arrow-left" size={12} />
                        返回列表
                      </button>
                    )}
                    <ElTooltip {...MAP_TOOLTIP_PROPS} content="定位到要素" placement="top">
                      <button
                        type="button"
                        class={styles.iconButton}
                        disabled={current?.kind !== 'ready'}
                        aria-label="定位到要素"
                        onClick={props.detail.relocate}
                      >
                        <SvgIcon name="focus" size={16} />
                      </button>
                    </ElTooltip>
                  </div>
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
              <FeatureDetailRows rows={detailRowsOf(current.detail.properties, current.detail.fields, showAll.value)} />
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
      const candidateList = target ? null : props.candidates;
      if (!target && (!candidateList || candidateList.items.length === 0)) {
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
              actions: () => {
                const showPager =
                  !props.collapsed &&
                  candidateList === null &&
                  !props.canGoBack &&
                  props.pager !== null &&
                  props.pager.total > 1;
                return [
                  showPager && props.pager && (
                    <div key="pager" class={styles.pager} role="group" aria-label="切换定位要素" data-detail-pager>
                      <button
                        type="button"
                        class={styles.pagerBtn}
                        disabled={!props.pager.hasPrev}
                        aria-label="上一条"
                        title="上一条"
                        onClick={() => emit('prev')}
                      >
                        <ElIcon>
                          <ArrowLeft />
                        </ElIcon>
                      </button>
                      <span class={styles.pagerCount} data-detail-pager-count>
                        {props.pager.index} / {props.pager.total}
                      </span>
                      <button
                        type="button"
                        class={styles.pagerBtn}
                        disabled={!props.pager.hasNext}
                        aria-label="下一条"
                        title="下一条"
                        onClick={() => emit('next')}
                      >
                        <ElIcon>
                          <ArrowRight />
                        </ElIcon>
                      </button>
                    </div>
                  ),
                  showPager && <span key="pager-divider" class={styles.actionDivider} aria-hidden="true" />,
                  <ElButton
                    key="fold"
                    link
                    icon={props.collapsed ? ArrowDown : ArrowUp}
                    aria-label={props.collapsed ? '展开资源详情' : '收起资源详情'}
                    aria-expanded={!props.collapsed}
                    onClick={() => emit('update:collapsed', !props.collapsed)}
                  />,
                  <ElButton key="close" link icon={Close} aria-label="关闭资源详情" onClick={() => emit('close')} />
                ];
              },
              default: () => {
                if (props.collapsed) {
                  return null;
                }
                return target ? renderBody(target) : candidateList ? renderCandidates(candidateList) : null;
              }
            }}
          </MxPanel>
        </div>
      );
    };
  }
});
