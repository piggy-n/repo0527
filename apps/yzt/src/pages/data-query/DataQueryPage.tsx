import { MapCanvas, provideMap } from '@mx/map-vue';
import { BoxSelectOverlay } from '@mx/map-tools';
import { defineComponent, ref, watch } from 'vue';
import { DataQueryPanel } from '@/features/data-query/components/DataQueryPanel';
import {
  notifyDrawn,
  notifyRemovedResults,
  notifySubmit
} from '@/features/data-query/components/query-messages';
import { QueryResultPanel, type ResultView } from '@/features/data-query/components/QueryResultPanel';
import { useDataQuery } from '@/features/data-query/composables/useDataQuery';
import { PREVIEW_GROUP, type PreviewStyleOf, RESULT_GROUP } from '@/features/data-query/result-layers';
import { DefaultResourceSwatch } from '@/features/resource-map/components/DefaultResourceSwatch';
import { defaultResourceLayers, resourceTileBase } from '@/features/resource-map/resource-layers';
import { appConfig } from '@/shared/config/app-config';
import { JIANGSU_MAP_OPTIONS } from '@/shared/map/backend-request';
import { BasemapCard } from '@/shared/map/basemap/BasemapCard';
import { useBasemap } from '@/shared/map/basemap/useBasemap';
import { useBoundaries } from '@/shared/map/boundary/useBoundaries';
import { JIANGSU_CAMERA, JIANGSU_ZOOM_RANGE } from '@/shared/map/jiangsu';
import { MapStatusNotice } from '@/shared/map/MapStatusNotice';
import { useSideExclusion } from '@/shared/map/panel-group/useSideExclusion';
import { useDefaultView } from '@/shared/map/useDefaultView';
import { MapViewControls } from '@/shared/map/view-controls/MapViewControls';
import { SCROLL_ZOOM_RATES } from '@/shared/map/view-controls/zoom';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { usePreferenceScope } from '@/shared/storage/preference-scope';
import styles from './DataQueryPage.module.scss';

// 查询对象行首的图例：现状底图的默认符号，统一配色（ADR 0187）
const renderSwatch = (resource: Resource, year: number) => (
  <DefaultResourceSwatch resource={resource} year={year} mode="uniform" />
);

/**
 * 数据查询（ADR 0176，四个专题合成一个页面）：左边查询面板（查询对象、查询范围、属性条件，资源目录贴着面板浮出；
 * 智能问数），面板右边贴底的查询结果，右上地图控制和底图卡（2026-10-30）
 */
export const DataQueryPage = defineComponent({
  name: 'DataQueryPage',
  setup() {
    // 预览压在注记下面，结果和画的范围在边界上面（同旧页面）
    const map = provideMap({
      groups: ['basemap', PREVIEW_GROUP, 'basemap-labels', 'boundaries', RESULT_GROUP, 'draw'],
      camera: JIANGSU_CAMERA
    });
    const { goToDefaultView } = useDefaultView(map);
    // 底图的标注和其他地图页共用偏好，底图选择按开关记住（ADR 0146）；行政区边界不记偏好，默认只显示省界（同旧页面）
    const basemap = useBasemap({ preferences: usePreferenceScope() });
    const boundaries = useBoundaries();
    // 预览和查询对象的图例用现状底图的默认符号，统一配色（ADR 0187，用户 2026-12-09）：页面把两个 feature 接起来，数据查询不依赖现状底图
    const resourceTiles = resourceTileBase(appConfig.apiBaseUrl, window.location.origin);
    const previewStyle: PreviewStyleOf = (resource, year, id) =>
      defaultResourceLayers(resource, year, id, resourceTiles, 'uniform');
    const query = useDataQuery({ map, previewStyle });
    const { results } = query;

    map.registerTools(query.scope.draw.tools);
    map.bindStyle({
      basemap: basemap.deriveGroup,
      [PREVIEW_GROUP]: query.derivePreview,
      'basemap-labels': basemap.deriveLabelsGroup,
      boundaries: boundaries.deriveGroup,
      [RESULT_GROUP]: results.deriveGroup,
      draw: query.scope.draw.deriveGroup
    });

    const collapsed = ref(false);
    const basemapOpen = ref(false);
    const boundariesOpen = ref(false);
    const resultView = ref<ResultView>('expanded');
    const hasResult = () => results.runs.value.length > 0;
    // 窄屏时查询面板和其余的（结果、底图、行政区边界）只显示最后操作的一边
    const sides = useSideExclusion({
      leftExpanded: () => !collapsed.value,
      rightOpen: () => basemapOpen.value || boundariesOpen.value || hasResult()
    });

    // 每次查询都展开结果（同旧页面），窄屏时显示结果
    watch(
      () => results.runs.value,
      runs => {
        if (runs.length > 0) {
          resultView.value = 'expanded';
          sides.activate('right');
        }
      }
    );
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

    // 都在右上角：底图卡在地图控制的正上方
    const renderTools = () => (
      <div key="tools" class={styles.tools}>
        <div class={styles.basemap}>
          <BasemapCard
            basemap={basemap}
            open={basemapOpen.value}
            visible={sides.right.value}
            onUpdate:open={changeBasemapOpen}
          />
        </div>
        <MapViewControls
          goToDefaultView={goToDefaultView}
          zoomRange={JIANGSU_ZOOM_RANGE}
          boundaries={boundaries}
          boundariesOpen={boundariesOpen.value}
          boundariesVisible={sides.right.value}
          onUpdate:boundariesOpen={changeBoundariesOpen}
        />
      </div>
    );

    return () => (
      <div class={styles.root} data-data-query-page>
        <MapCanvas mapOptions={JIANGSU_MAP_OPTIONS} scrollZoomRates={SCROLL_ZOOM_RATES} />
        <BoxSelectOverlay pick={query.scope.draw} />
        <div class={styles.overlay}>
          {/* 面板在左边一列，结果在它右边、贴底，不压住面板（用户 2026-12-09，取代 2026-10-29 的横跨整页） */}
          <div key="left" class={styles.left}>
            <DataQueryPanel
              query={query}
              collapsed={!sides.left.value}
              renderSwatch={renderSwatch}
              onSubmit={() => notifySubmit(query.submit())}
              onAsk={() => void query.ask().then(notifySubmit)}
              onUpdate:collapsed={changeCollapsed}
            />
          </div>
          {hasResult() && (
            <div
              key="results"
              class={[styles.results, resultView.value === 'maximized' && styles.maximized]}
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
                onUpdate:view={(view: ResultView) => (resultView.value = view)}
                onFocus={(key: string, field: string) => {
                  changeCollapsed(false);
                  query.focusField(key, field);
                }}
                onSelect={query.showResult}
                onClose={query.closeResults}
              />
            </div>
          )}
          {renderTools()}
        </div>
        <MapStatusNotice />
      </div>
    );
  }
});
