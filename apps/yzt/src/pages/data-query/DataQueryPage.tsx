import { BROWSE_TOOL } from '@mx/map-core';
import { useEventListener } from '@vueuse/core';
import { MapCanvas, provideMap, usePageActive } from '@mx/map-vue';
import { BoxSelectOverlay } from '@mx/map-tools';
import { computed, defineComponent, ref, shallowRef, watch } from 'vue';
import type { ResultRecord } from '@/features/data-query/api';
import { DataQueryPanel } from '@/features/data-query/components/DataQueryPanel';
import { type DetailPager, QueryFeatureDetail } from '@/features/data-query/components/QueryFeatureDetail';
import {
  notifyDrawn,
  notifyRemovedResults,
  notifySubmit
} from '@/features/data-query/components/query-messages';
import { QueryResultPanel, type ResultView } from '@/features/data-query/components/QueryResultPanel';
import { useDataQuery } from '@/features/data-query/composables/useDataQuery';
import { QUERY_LABELS_GROUP, SELECTION_LABELS_GROUP } from '@/features/data-query/query-labels';
import { PREVIEW_GROUP, RESULT_GROUP } from '@/features/data-query/result-layers';
import { JIANGSU_MAP_OPTIONS } from '@/shared/map/backend-request';
import { BasemapCard } from '@/shared/map/basemap/BasemapCard';
import { useBasemap } from '@/shared/map/basemap/useBasemap';
import { useBoundaries } from '@/shared/map/boundary/useBoundaries';
import { isFeatureGuid } from '@/shared/map/feature-detail/api';
import { SELECTION_GROUP } from '@/shared/map/feature-detail/highlight';
import { JIANGSU_CAMERA, JIANGSU_ZOOM_RANGE } from '@/shared/map/jiangsu';
import { MapStatusNotice } from '@/shared/map/MapStatusNotice';
import { useSideExclusion } from '@/shared/map/panel-group/useSideExclusion';
import { FEATURE_PICK_TOOL } from '@/shared/map/toolbar/toolbar-items';
import { useDefaultView } from '@/shared/map/useDefaultView';
import { MapViewControls } from '@/shared/map/view-controls/MapViewControls';
import { SCROLL_ZOOM_RATES } from '@/shared/map/view-controls/zoom';
import { usePreferenceScope } from '@/shared/storage/preference-scope';
import styles from './DataQueryPage.module.scss';

/**
 * 数据查询（ADR 0176，四个专题合成一个页面）：左边查询面板（查询对象、查询范围、属性条件，资源目录贴着面板浮出；
 * 智能问数），面板右边贴底的查询结果，右上地图控制和底图卡（2026-10-30）
 */
export const DataQueryPage = defineComponent({
  name: 'DataQueryPage',
  setup() {
    // 预览压在注记下面，结果、选中要素高亮和画的范围在边界上面，业务标注与加强标注在最上面
    const map = provideMap({
      groups: [
        'basemap',
        PREVIEW_GROUP,
        'basemap-labels',
        'boundaries',
        RESULT_GROUP,
        SELECTION_GROUP,
        'draw',
        QUERY_LABELS_GROUP,
        SELECTION_LABELS_GROUP
      ],
      camera: JIANGSU_CAMERA
    });
    const { goToDefaultView } = useDefaultView(map);
    // 底图的标注和其他地图页共用偏好，底图选择按开关记住（ADR 0146）；数据查询方案与历史按账号持久化
    const preferences = usePreferenceScope();
    const basemap = useBasemap({ preferences });
    const boundaries = useBoundaries();
    const query = useDataQuery({ map, preferences });
    const { results } = query;

    map.registerTools(query.scope.draw.tools);
    map.registerTools(query.pick.tools);
    map.bindStyle({
      basemap: basemap.deriveGroup,
      [PREVIEW_GROUP]: query.derivePreview,
      'basemap-labels': basemap.deriveLabelsGroup,
      boundaries: boundaries.deriveGroup,
      [RESULT_GROUP]: results.deriveGroup,
      [SELECTION_GROUP]: query.detail.deriveGroup,
      draw: query.scope.draw.deriveGroup,
      [QUERY_LABELS_GROUP]: query.labels.deriveLabelsGroup,
      [SELECTION_LABELS_GROUP]: query.labels.deriveSelectionLabelsGroup
    });

    const collapsed = ref(false);
    const basemapOpen = ref(false);
    const boundariesOpen = ref(false);
    const resultView = ref<ResultView>('expanded');
    const detailCollapsed = ref(false);
    const resultsElement = ref<HTMLElement>();
    const hasResult = () => results.runs.value.length > 0;
    const isMaximized = computed(() => hasResult() && resultView.value === 'maximized');
    const labelBottomLimit = () => {
      if (!hasResult() || resultView.value === 'maximized') {
        return undefined;
      }
      const top = resultsElement.value?.getBoundingClientRect().top;
      return top !== undefined && top > 0 ? top - 12 : undefined;
    };
    const hasDetail = () => query.detail.selected.value !== null || query.pick.candidates.value !== null;
    // 窄屏时查询面板和其余的（结果、详情、底图、行政区边界）只显示最后操作的一边
    const sides = useSideExclusion({
      leftExpanded: () => !collapsed.value,
      rightOpen: () => basemapOpen.value || boundariesOpen.value || hasResult() || hasDetail()
    });
    watch(hasDetail, open => {
      if (!open) {
        detailCollapsed.value = false;
      }
    });
    watch(query.pick.revision, () => {
      detailCollapsed.value = false;
      sides.activate('right');
    });
    // 结果全屏展开直接覆盖右侧底图卡与工具栏：同步关闭右上浮层并退出点选，防止 body 浮层穿出或残留十字光标
    watch(isMaximized, full => {
      if (full) {
        basemapOpen.value = false;
        boundariesOpen.value = false;
        map.releaseTool(FEATURE_PICK_TOOL);
      }
    });
    // 焦点在详情卡、工具按钮或处于浏览态时，按 Esc 也能关闭已打开的资源详情或退出点选（确认 4.A）
    const pageActive = usePageActive();
    useEventListener(window, 'keydown', (event: KeyboardEvent) => {
      if (!pageActive.value || event.defaultPrevented || event.key !== 'Escape') {
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, .el-select')) {
        return;
      }
      // 非浏览态（点选、框选、多边形等）下画布容器内的 Esc 由 MapLibre 派发给当前工具，避免同一按键触发两次
      if (map.activeTool.value !== BROWSE_TOOL && target?.closest('.maplibregl-canvas-container')) {
        return;
      }
      if (
        basemapOpen.value ||
        boundariesOpen.value ||
        document.querySelector(
          '[data-layer-popover], [data-save-preset-popover], [data-query-presets-popover], .el-overlay-dialog'
        )
      ) {
        return;
      }
      if (hasDetail() && !isMaximized.value) {
        query.pick.close();
      } else if (map.activeTool.value === FEATURE_PICK_TOOL) {
        map.releaseTool(FEATURE_PICK_TOOL);
      }
    });

    // 每次新提交查询都展开结果（同旧页面），窄屏时显示结果；重排或移除单个对象不强行改变当前收起/最大化状态
    watch(results.revision, () => {
      if (results.runs.value.length > 0) {
        resultView.value = 'expanded';
        sides.activate('right');
      }
    });
    // 空间类的查询画完了报画了几个；同一个查询再提交也提示（每次是新的对象）
    watch(
      () => results.drawn.value,
      outcome => {
        if (outcome) {
          notifyDrawn(outcome);
        }
      }
    );

    watch(
      () => query.removedResults.value,
      removed => {
        if (removed) {
          notifyRemovedResults(removed);
        }
      }
    );

    const changeCollapsed = (value: boolean) => {
      collapsed.value = value;
      if (value) {
        query.scope.stopDrawing();
      } else {
        sides.activate('left');
      }
    };
    const changeBasemapOpen = (open: boolean) => {
      basemapOpen.value = open;
      if (open) {
        sides.activate('right');
      }
    };
    const changeBoundariesOpen = (open: boolean) => {
      boundariesOpen.value = open;
      if (open) {
        sides.activate('right');
      }
    };

    const locateRow = (row: ResultRecord) => {
      query.locateRow(row);
      detailCollapsed.value = false;
      if (resultView.value === 'maximized') {
        resultView.value = 'expanded';
      }
      sides.activate('right');
    };

    // 当页可定位要素列表与连续核查翻页状态：与结果表当前排序后的展示顺序严格一致（自动跳过缺少 32 位 guid 的行）
    const orderedRows = shallowRef<readonly ResultRecord[] | null>(null);
    watch(
      () => results.runs.value.length,
      count => {
        if (count === 0) {
          orderedRows.value = null;
        }
      }
    );
    const locatableRows = computed(() =>
      (orderedRows.value ?? results.page.value?.list ?? []).filter(row => isFeatureGuid(row.guid))
    );
    const locatedGuid = computed(() => {
      const selected = query.detail.selected.value;
      const active = results.active.value;
      return selected && active && selected.layerCode === active.key ? selected.guid : null;
    });
    const detailPager = computed((): DetailPager | null => {
      const guid = locatedGuid.value;
      if (!guid) {
        return null;
      }
      const rows = locatableRows.value;
      const index = rows.findIndex(row => row.guid === guid);
      if (index < 0 || rows.length <= 1) {
        return null;
      }
      return { index: index + 1, total: rows.length, hasPrev: index > 0, hasNext: index < rows.length - 1 };
    });
    const stepDetail = (delta: -1 | 1) => {
      const guid = locatedGuid.value;
      if (!guid) {
        return;
      }
      const rows = locatableRows.value;
      const index = rows.findIndex(row => row.guid === guid);
      const nextRow = rows[index + delta];
      if (nextRow) {
        locateRow(nextRow);
      }
    };

    // 都在右上角：底图卡在地图控制的正上方
    const renderTools = () => {
      const visible = sides.right.value && !isMaximized.value;
      const pickReady = hasResult();
      return (
        <div key="tools" class={styles.tools}>
          <div class={styles.basemap}>
            <BasemapCard
              basemap={basemap}
              open={basemapOpen.value}
              visible={visible}
              onUpdate:open={changeBasemapOpen}
            />
          </div>
          <MapViewControls
            goToDefaultView={goToDefaultView}
            zoomRange={JIANGSU_ZOOM_RANGE}
            boundaries={boundaries}
            boundariesOpen={boundariesOpen.value}
            boundariesVisible={visible}
            pickTool={FEATURE_PICK_TOOL}
            pickEnabled={pickReady}
            pickTip={pickReady ? '点选要素' : '查询后可点选结果要素'}
            onUpdate:boundariesOpen={changeBoundariesOpen}
          />
        </div>
      );
    };

    return () => {
      const resultsOpen = hasResult();
      const maximized = isMaximized.value;
      return (
        <div class={styles.root} data-data-query-page>
          <MapCanvas mapOptions={JIANGSU_MAP_OPTIONS} scrollZoomRates={SCROLL_ZOOM_RATES} />
          <BoxSelectOverlay pick={query.scope.draw} />
          <div
            class={[
              styles.overlay,
              resultsOpen && !maximized && styles.withResults,
              maximized && styles.resultsMaximized
            ]}
          >
            {/* 面板在左边一列，结果在它右边、贴底，不压住面板（用户 2026-12-09，取代 2026-10-29 的横跨整页） */}
            <div key="left" class={styles.left}>
              <DataQueryPanel
                query={query}
                collapsed={!sides.left.value}
                labelBottomLimit={labelBottomLimit}
                onSubmit={() => notifySubmit(query.submit())}
                onAsk={() => void query.ask().then(notifySubmit)}
                onUpdate:collapsed={changeCollapsed}
              />
            </div>
            <div key="upper" class={styles.upper} v-show={!maximized}>
              {hasDetail() && !maximized && (
                <div key="detail" class={styles.detail} v-show={sides.right.value}>
                  <QueryFeatureDetail
                    detail={query.detail}
                    candidates={query.pick.candidates.value}
                    canGoBack={query.pick.canGoBack.value}
                    collapsed={detailCollapsed.value}
                    pager={query.pick.canGoBack.value ? null : detailPager.value}
                    onPrev={() => stepDetail(-1)}
                    onNext={() => stepDetail(1)}
                    onChoose={query.pick.choose}
                    onBack={query.pick.back}
                    onUpdate:collapsed={(value: boolean) => (detailCollapsed.value = value)}
                    onClose={query.pick.close}
                  />
                </div>
              )}
              {renderTools()}
            </div>
            {resultsOpen && (
              <div
                key="results"
                ref={resultsElement}
                class={[styles.results, maximized && styles.maximized]}
                v-show={sides.right.value}
              >
                <QueryResultPanel
                  result={results}
                  exporter={query.exporter}
                  view={resultView.value}
                  stale={query.stale.value}
                  focusable={
                    results.active.value !== null &&
                    results.active.value.source === 'query' &&
                    query.layers.entries.value.some(entry => entry.key === results.active.value?.key)
                  }
                  locatedGuid={locatedGuid.value}
                  onUpdate:view={(view: ResultView) => (resultView.value = view)}
                  onFocus={(key: string, field: string) => {
                    changeCollapsed(false);
                    query.focusField(key, field);
                  }}
                  onLocate={locateRow}
                  onOrderedRows={(rows: readonly ResultRecord[]) => (orderedRows.value = rows)}
                  onRefresh={() => notifySubmit(query.submit())}
                  onCancel={query.cancelSubmit}
                  onSelect={query.showResult}
                  onRemove={query.removeResult}
                  onClose={query.closeResults}
                />
              </div>
            )}
          </div>
          <MapStatusNotice />
        </div>
      );
    };
  }
});
