import 'element-plus/dist/index.css';
import type { CameraState, StyleGroup } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, ref, shallowRef } from 'vue';
import type { QueryExport } from '@/features/data-query/composables/useQueryExport';
import type { LayerRun, QueryResults } from '@/features/data-query/composables/useQueryResults';
import type { ResultStatistics, StatViewState } from '@/features/data-query/composables/useResultStatistics';
import { QueryResultPanel, type ResultView } from '@/features/data-query/components/QueryResultPanel';
import type { StatAggregateResult } from '@/features/data-query/stat-api';
import { deriveCustomRegionScope } from '@/features/data-query/stat-region';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import { required } from '@/shared/testing/required';
import pageStyles from './DataQueryPage.module.scss';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };
const EMPTY_GROUP: StyleGroup = { sources: {}, layers: [] };
const ignore = () => undefined;

const THEME_CSS = `
*,
*::before,
*::after {
  box-sizing: border-box;
}
:root {
  --color-primary: #597ef7;
  --color-primary-border: #c9d4fb;
  --color-primary-border-hover: #9fb3ff;
  --color-primary-bg: #eef3ff;
  --color-primary-bg-light: #f3f6ff;
  --color-primary-bg-lighter: #fbfcff;
  --color-success: #22c55e;
  --color-success-bg: #dcfce7;
  --color-success-bg-solid: #f0fdf4;
  --color-success-text: #15803d;
  --color-info-bg: rgba(89, 126, 247, 0.14);
  --color-primary-alpha-28: rgba(89, 126, 247, 0.28);
  --color-text-title: #1f2937;
  --color-text-strong: #2f3a4f;
  --color-text-primary: #333333;
  --color-text-regular: #4b5563;
  --color-text-secondary: #8a94a6;
  --color-text-placeholder: #9aa5b8;
  --color-text-disabled: #c7ced9;
  --color-text-inverse: #ffffff;
  --color-border: #e6ebf3;
  --color-border-light: #edf1f7;
  --color-divider: #edf1f7;
  --color-neutral-bg: #eef1f5;
  --color-neutral-bg-light: #f1f4f8;
  --color-bg-page: #f5f7fb;
  --color-bg-container: #ffffff;
  --color-bg-mask: rgba(255, 255, 255, 0.96);
  --font-family-base: 'Microsoft YaHei', sans-serif;
  --font-size-xs: 12px;
  --font-size-base: 14px;
  --font-size-lg: 16px;
  --font-size-xl: 18px;
  --font-size-xxl: 20px;
  --font-weight-regular: 400;
  --font-weight-medium: 500;
  --font-weight-semibold: 600;
  --line-height-compact: 18px;
  --line-height-base: 22px;
  --space-xs: 4px;
  --space-sm: 8px;
  --space-md: 12px;
  --space-lg: 16px;
  --space-xl: 24px;
  --radius-xs: 2px;
  --radius-sm: 4px;
  --radius-md: 8px;
  --shadow-sm: 0 4px 16px rgba(25, 55, 110, 0.08);
  --shadow-md: 0 6px 18px rgba(20, 52, 105, 0.16);
  --el-font-family: var(--font-family-base);
  --el-font-size-base: var(--font-size-base);
  --el-color-primary: var(--color-primary);
  font-family: var(--font-family-base);
  font-size: var(--font-size-base);
}
`;

const CUSTOM_DATA: StatAggregateResult = {
  layerCode: 'bgdc_dltb_2025',
  property: 'BGDC_DLTB',
  year: 2025,
  xzqdm: '320000',
  dimension: 'QSXZ',
  dimensionName: '权属性质',
  indicator: 'TBMJ',
  indicatorName: '图斑面积',
  unit: '公顷',
  categoryCount: 4,
  totalCount: 1_000_000,
  totalSum: 500_000,
  avgPerCategory: 125_000,
  maxName: '集体土地所有权',
  maxSum: 300_000,
  maxRatio: 60,
  minName: '国有土地所有权',
  minSum: 50_000,
  minRatio: 10,
  overview: '概况',
  items: [
    { code: '30', name: '集体土地所有权', count: 600_000, sum: 300_000, avg: 0.5, ratio: 60 },
    { code: '20', name: '国有土地使用权', count: 200_000, sum: 100_000, avg: 0.5, ratio: 20 },
    { code: '31', name: '村民小组', count: 100_000, sum: 50_000, avg: 0.5, ratio: 10 },
    { code: '10', name: '国有土地所有权', count: 100_000, sum: 50_000, avg: 0.5, ratio: 10 }
  ]
};

describe('DataQueryPage 非全屏自定义统计面板与右侧地图工具条间距（浏览器）', () => {
  it('不同页面高度下结果面板动态让出右侧底图卡与地图工具条间距，Loading 态与结果态等高且不裁切', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    host.style.width = '1440px';
    const style = host.appendChild(document.createElement('style'));
    style.textContent = THEME_CSS;

    const run: LayerRun = {
      key: 'bgdc_dltb_2025',
      code: 'bgdc_dltb',
      year: 2025,
      resourceName: '地类图斑',
      source: 'query',
      label: '地类图斑 2025',
      fileName: '地类图斑-2025',
      shape: 'polygon',
      color: '#00A6A6',
      request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm: '320000', conditions: '' },
      summary: { scope: { option: 'region', text: '江苏省' }, match: 'AND', clauses: [] }
    };

    const customState = shallowRef<StatViewState>({ kind: 'idle' });
    const customFetching = ref(false);
    const customRunId = ref(0);
    const stats: ResultStatistics = {
      isLanduse: computed(() => true),
      supportsArea: computed(() => true),
      overviewFields: computed(() => []),
      overviewDimension: computed(() => null),
      selectableFields: computed(() => [{ code: 'QSXZ', name: '权属性质', fieldType: 'Char', selectable: true, dict: 'd1' }]),
      indicators: computed(() => [{ code: 'TBMJ', name: '图斑面积', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' }]),
      landuseLevel: computed(() => 'primary'),
      dimension: computed(() => 'QSXZ'),
      indicator: computed(() => 'TBMJ'),
      methods: computed(() => ['sum']),
      appliedMethods: computed(() => ['sum']),
      chartType: computed(() => 'bar'),
      topN: computed(() => '15'),
      customRegionScope: computed(() => deriveCustomRegionScope(run, LOCAL_REGION_CATALOG)),
      customRegions: computed(() => []),
      isMultiRegionDraft: computed(() => false),
      selectedSeries: computed(() => null),
      canResetCustom: computed(() => false),
      overviewCollapsed: ref(false),
      overviewState: computed((): StatViewState => ({ kind: 'ready', data: CUSTOM_DATA })),
      overviewFetching: computed(() => false),
      overviewRunId: computed(() => 0),
      customState: computed(() => customState.value),
      customFetching: computed(() => customFetching.value),
      customRunId: computed(() => customRunId.value),
      exportingReport: ref(false),
      setLanduseLevel: ignore,
      setOverviewDimension: ignore,
      setDimension: ignore,
      setIndicator: ignore,
      toggleMethod: ignore,
      setChartType: ignore,
      setTopN: ignore,
      setCustomRegions: ignore,
      setSelectedSeries: ignore,
      startCustomStat: () => {
        customRunId.value += 1;
        customFetching.value = true;
        customState.value = { kind: 'loading' };
      },
      cancelCustomStat: ignore,
      cancelOverviewStat: () => true,
      resetCustom: ignore,
      setOverviewCollapsed: ignore,
      retry: ignore,
      exportReport: () => Promise.resolve(true)
    };

    const result: QueryResults = {
      runs: shallowRef([run]),
      active: computed(() => run),
      columns: computed(() => []),
      page: computed(() => ({ total: 10, pageNum: 1, pages: 1, list: [] })),
      total: computed(() => 10),
      pageNum: ref(1),
      initialLoading: computed(() => false),
      refreshing: computed(() => false),
      spatialLoading: computed(() => false),
      submitting: computed(() => false),
      isError: ref(false),
      drawn: shallowRef(null),
      revision: ref(1),
      cancelRevision: ref(0),
      submit: ignore,
      cancel: () => false,
      clear: ignore,
      drop: ignore,
      reorder: ignore,
      setActive: ignore,
      setPage: ignore,
      refresh: () => Promise.resolve(),
      deriveGroup: () => EMPTY_GROUP
    };

    const exporter: QueryExport = {
      exporting: ref(false),
      blocked: computed(() => null),
      formats: shallowRef(['excel']),
      run: () => Promise.resolve(false)
    };

    const pageHeight = ref(772);
    const panelView = ref<ResultView>('expanded');

    const Harness = defineComponent({
      setup() {
        provideMap({ groups: [], camera: CAMERA });
        return () => (
          <div style={{ height: `${pageHeight.value}px`, width: '100%' }}>
            <div class={pageStyles.root}>
              <div
                class={[
                  pageStyles.overlay,
                  panelView.value !== 'maximized' && pageStyles.withResults,
                  panelView.value === 'maximized' && pageStyles.resultsMaximized
                ]}
              >
                <div class={pageStyles.left}>
                  <div style={{ width: '320px', height: '100%' }} />
                </div>
                <div class={pageStyles.upper} v-show={panelView.value !== 'maximized'}>
                  {/* 与真实页面右侧工具条完全等高：56px 底图卡 + 12px 间距 + 264px 地图控制 = 332px */}
                  <div class={pageStyles.tools} data-mock-right-tools>
                    <div style={{ width: '56px', height: '56px' }} />
                    <div style={{ width: '40px', height: '264px' }} />
                  </div>
                </div>
                <div class={[pageStyles.results, panelView.value === 'maximized' && pageStyles.maximized]}>
                  <QueryResultPanel
                    result={result}
                    exporter={exporter}
                    stats={stats}
                    view={panelView.value}
                    onUpdate:view={(next: ResultView) => (panelView.value = next)}
                  />
                </div>
              </div>
            </div>
          </div>
        );
      }
    });

    const wrapper = mount(Harness, { attachTo: host });
    try {
      await nextTick();
      const tools = required(host.querySelector<HTMLElement>('[data-mock-right-tools]'), '右侧地图工具条');
      const resultPanel = required(host.querySelector<HTMLElement>('[data-query-result]'), '结果面板');
      expect(Math.round(tools.getBoundingClientRect().height)).toBe(332);

      // 切到自定义统计并点击「开始统计」进入 Loading 态
      required(resultPanel.querySelector<HTMLButtonElement>('button[data-view-mode="custom"]'), '自定义统计').click();
      await nextTick();
      required(resultPanel.querySelector<HTMLButtonElement>('[data-custom-stat-start]'), '开始统计').click();
      await nextTick();

      // 场景 0：页面高 896px（浮层 864px，高分辨率视口）→ 面板按默认高度展开（504px / 矮屏 488px），与右侧工具条保持充裕间距
      pageHeight.value = 896;
      await nextTick();
      const shortScreen = window.innerHeight < 820;
      const expectedDefaultHeight = shortScreen ? 488 : 504;
      const loadingCard = required(resultPanel.querySelector<HTMLElement>('[data-stat-loading]'), 'Loading 面板');
      const cancelBtn = required(
        loadingCard.querySelector<HTMLButtonElement>('[data-stat-loading-cancel]'),
        'Loading 取消按钮'
      );
      const loadingRect864 = resultPanel.getBoundingClientRect();
      expect(Math.round(loadingRect864.height)).toBe(expectedDefaultHeight);
      expect(Math.round(loadingRect864.top - tools.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(12);
      expect(loadingCard.scrollHeight).toBeLessThanOrEqual(loadingCard.clientHeight + 2);
      expect(cancelBtn.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        loadingCard.getBoundingClientRect().bottom + 1
      );

      // 场景 1：页面高 860px（浮层 828px，常见 1080p 视口）→ 面板占满至距右侧工具条标准 12px 间距（484px），空间尽量还给图表
      pageHeight.value = 860;
      await nextTick();
      const loadingRect828 = resultPanel.getBoundingClientRect();
      expect(Math.round(loadingRect828.height)).toBe(484);
      expect(Math.round(loadingRect828.top - tools.getBoundingClientRect().bottom)).toBe(12);
      expect(loadingCard.scrollHeight).toBeLessThanOrEqual(loadingCard.clientHeight + 2);
      expect(cancelBtn.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        loadingCard.getBoundingClientRect().bottom + 1
      );

      // 场景 2：页面高 680px（浮层 648px，如 125% 缩放办公屏）→ 面板动态收紧至 304px，保持 12px 间距，Loading 卡片切横排无裁切
      pageHeight.value = 680;
      await nextTick();
      const loadingRect648 = resultPanel.getBoundingClientRect();
      expect(Math.round(loadingRect648.height)).toBe(304);
      expect(Math.round(loadingRect648.top - tools.getBoundingClientRect().bottom)).toBe(12);
      expect(getComputedStyle(loadingCard).flexDirection).toBe('row');
      expect(loadingCard.scrollHeight).toBeLessThanOrEqual(loadingCard.clientHeight + 2);
      expect(cancelBtn.getBoundingClientRect().right).toBeLessThanOrEqual(
        loadingCard.getBoundingClientRect().right + 1
      );
      expect(cancelBtn.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        loadingCard.getBoundingClientRect().bottom + 1
      );

      // 恢复到 860px（1080p 视口）并等待过渡完成进入结果态：结果态与 Loading 态高度严格一致（484px）、保持 12px 间距且图表画布充足
      pageHeight.value = 860;
      customFetching.value = false;
      customState.value = { kind: 'ready', data: CUSTOM_DATA };
      await vi.waitFor(
        () => {
          expect(resultPanel.querySelector('[data-stat-loading]')).toBeNull();
          const canvas = resultPanel.querySelector<HTMLCanvasElement>('[data-custom-stat-view] canvas');
          expect(canvas?.getBoundingClientRect().height).toBeGreaterThan(140);
        },
        { timeout: 3000 }
      );
      const readyRect828 = resultPanel.getBoundingClientRect();
      expect(Math.round(readyRect828.height)).toBe(Math.round(loadingRect828.height));
      expect(Math.round(readyRect828.top - tools.getBoundingClientRect().bottom)).toBe(12);

      // 场景 3：最大化时解除非全屏最大高度限制，占满浮层全高（828px）
      panelView.value = 'maximized';
      await nextTick();
      expect(Math.round(resultPanel.getBoundingClientRect().height)).toBe(828);
    } finally {
      wrapper.unmount();
      host.remove();
    }
  });
});
