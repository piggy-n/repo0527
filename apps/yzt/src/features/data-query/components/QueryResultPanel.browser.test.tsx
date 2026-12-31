import 'element-plus/dist/index.css';
import type { Point } from 'geojson';
import type { CameraState, StyleGroup } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, ref, shallowRef } from 'vue';
import type { FeatureField } from '@/shared/map/feature-detail/api';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import { required } from '@/shared/testing/required';
import type { ResultRecord, TableFieldMeta } from '../api';
import type { QueryExport } from '../composables/useQueryExport';
import type { LayerRun, QueryResults } from '../composables/useQueryResults';
import type { LocatedFeature, ResultDetailStatus, ResultFeatureDetail } from '../composables/useResultFeatureDetail';
import type { ResultStatistics, StatViewState } from '../composables/useResultStatistics';
import { buildResultColumns } from '../resource-fields';
import type { StatAggregateResult, StatIndicatorCode, StatMethod } from '../stat-api';
import { composeChartPngBlob } from '../stat-chart-export';
import type { CustomChartType } from '../stat-chart-options';
import { type LanduseStatLevel, toggleStatMethods } from '../stat-model';
import { deriveCustomRegionScope } from '../stat-region';
import { QueryFeatureDetail } from './QueryFeatureDetail';
import { QueryResultPanel, type ResultView } from './QueryResultPanel';
import { CUSTOM_STAT_LOADING_COPY, type StatLoadingPhase, StatLoadingPanel } from './StatLoadingPanel';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };

function assertVerticalAxisAligned(card: HTMLElement, badgeSvg: SVGSVGElement, title: HTMLElement) {
  const cardRect = card.getBoundingClientRect();
  const hero = required(badgeSvg.parentElement?.parentElement, 'hero 容器');
  const badgeRect = badgeSvg.getBoundingClientRect();
  const titleRect = title.getBoundingClientRect();
  const midStep = required(card.querySelector<HTMLElement>('[data-timeline-step="2"]'), '中间步骤节点');
  const midStepRect = midStep.getBoundingClientRect();
  const cancelBtn = required(card.querySelector<HTMLElement>('[data-stat-loading-cancel]'), '取消按钮');
  const cardCenterX = cardRect.left + cardRect.width / 2;

  // 图标与文字上下各占一行，与下方中间步骤共享同一中轴线且无裁剪溢出
  expect(getComputedStyle(hero).flexDirection).toBe('column');
  expect(badgeRect.bottom).toBeLessThanOrEqual(titleRect.top);
  expect(Math.abs(badgeRect.left + badgeRect.width / 2 - cardCenterX)).toBeLessThanOrEqual(1);
  expect(Math.abs(titleRect.left + titleRect.width / 2 - cardCenterX)).toBeLessThanOrEqual(1);
  expect(Math.abs(midStepRect.left + midStepRect.width / 2 - cardCenterX)).toBeLessThanOrEqual(1);
  expect(card.scrollHeight).toBeLessThanOrEqual(card.clientHeight + 2);
  expect(cancelBtn.getBoundingClientRect().bottom).toBeLessThanOrEqual(cardRect.bottom + 1);
}
const EMPTY_GROUP: StyleGroup = { sources: {}, layers: [] };
const GUID_A = '0000007508924045a3420bf70c036cbb';
const GUID_B = '0000007508924045a3420bf70c036cbc';
const POINT: Point = { type: 'Point', coordinates: [118.8, 32.05] };

const THEME_CSS = `
@font-face {
  font-family: 'Alibaba PuHuiTi';
  font-style: normal;
  font-weight: 400;
  src: url('/fonts/AlibabaPuHuiTi-3-55-Regular.woff2') format('woff2');
}
@font-face {
  font-family: 'Alibaba PuHuiTi';
  font-style: normal;
  font-weight: 600;
  src: url('/fonts/AlibabaPuHuiTi-3-75-SemiBold.woff2') format('woff2');
}
*,
*::before,
*::after {
  box-sizing: border-box;
}
:root {
  --color-primary: #597ef7;
  --color-primary-hover: #466be6;
  --color-primary-border: #c9d4fb;
  --color-primary-border-hover: #9fb3ff;
  --color-primary-bg: #eef3ff;
  --color-primary-bg-light: #f3f6ff;
  --color-primary-bg-lighter: #fbfcff;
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
  --color-border-dashed: #e0e6f0;
  --color-divider: #edf1f7;
  --color-neutral-bg: #eef1f5;
  --color-neutral-bg-light: #f1f4f8;
  --color-bg-page: #f5f7fb;
  --color-bg-container: #ffffff;
  --color-bg-mask: rgba(255, 255, 255, 0.96);
  --color-danger: #e64b4b;
  --color-danger-bg-solid: #fef0f0;
  --color-warning: #f0a020;
  --color-warning-bg: #fff7e8;
  --color-warning-text: #b46b00;
  --font-family-base: 'Alibaba PuHuiTi', 'Microsoft YaHei', sans-serif;
  --font-size-xs: 12px;
  --font-size-base: 14px;
  --font-size-lg: 16px;
  --font-size-xl: 18px;
  --font-size-xxl: 20px;
  --font-weight-regular: 400;
  --font-weight-semibold: 600;
  --line-height-tag: 16px;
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
.el-table {
  --el-table-header-text-color: var(--color-text-title);
  --el-table-header-bg-color: var(--color-neutral-bg);
  --el-table-row-hover-bg-color: var(--color-primary-bg-light);
}
.el-table--enable-row-transition .el-table__body td.el-table__cell {
  transition: none;
}
.el-table__body .cell:empty::before {
  content: '-';
  color: var(--color-text-placeholder);
}
`;

const ALL_FIELDS: readonly TableFieldMeta[] = [
  { code: 'DLBM', name: '地类编码', important: true, enabled: true },
  { code: 'DLMC', name: '地类名称', important: true, enabled: true },
  { code: 'QSXZ', name: '权属性质', important: true, enabled: true },
  { code: 'TBMJ', name: '图斑面积', important: true, enabled: true },
  { code: 'BSM', name: '标识码', important: false, enabled: false },
  { code: 'TBBH', name: '图斑编号', important: false, enabled: true },
  { code: 'QSDWMC', name: '权属单位名称', important: false, enabled: false },
  { code: 'ZLDWMC', name: '坐落单位名称', important: false, enabled: false },
  { code: 'TBXHMC', name: '图斑细化名称', important: false, enabled: false },
  { code: 'SJNF', name: '数据年份', important: false, enabled: true },
  { code: 'WYBM', name: null, important: false, enabled: false },
  { code: 'BZ', name: '备注', important: false, enabled: false }
];

const ROWS: readonly ResultRecord[] = [
  {
    guid: GUID_A,
    region_code: '320321',
    dlbm: '旱地',
    dlmc: '旱地',
    qsxz: '集体土地所有权',
    tbmj: 155.19,
    bsm: '320321211000214758',
    tbbh: '21401158',
    qsdwmc: '欢口镇常庄村',
    zldwmc: '欢口镇常庄村',
    tbxhmc: '',
    sjnf: 2022,
    wybm: 'W001',
    bz: -9999
  },
  {
    guid: GUID_B,
    region_code: '320105',
    dlbm: '内陆滩涂',
    dlmc: '内陆滩涂',
    qsxz: '国有土地使用权',
    tbmj: 17568.4,
    bsm: '320614211006150602',
    tbbh: '154',
    qsdwmc: '建邺区兴隆街道',
    zldwmc: '建邺区兴隆街道',
    tbxhmc: '',
    sjnf: 2022,
    wybm: '',
    bz: ''
  },
  {
    region_code: '320102',
    dlbm: '水田',
    dlmc: '水田',
    qsxz: '集体土地所有权',
    tbmj: 320.5,
    bsm: '320102211000214799',
    tbbh: '21401199',
    qsdwmc: '玄武区孝陵卫街道',
    zldwmc: '玄武区孝陵卫街道',
    tbxhmc: '',
    sjnf: 2022,
    wybm: '',
    bz: ''
  }
];

const DETAIL_FIELDS: readonly FeatureField[] = [
  ...ALL_FIELDS.map(({ code, name, important }) => ({ code: code.toLowerCase(), name, important })),
  ...Array.from({ length: 12 }, (_, index) => ({
    code: `ext_${index + 1}`,
    name: `扩展属性${index + 1}`,
    important: false
  }))
];

const DETAIL_PROPERTIES: ResultRecord = {
  ...ROWS[0],
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`ext_${index + 1}`, `属性内容 ${index + 1}`]))
};

const ignore = () => undefined;

describe('QueryResultPanel 动态全量表头、固定操作列与详情卡布局（浏览器）', () => {
  it('全量列支持横向滚动且操作列固定在最右侧；支持列设置快捷筛选与单列勾选；点击定位展开详情卡不压住底部结果表', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    host.style.position = 'relative';
    host.style.width = '1200px';
    host.style.height = '760px';
    host.style.background = '#e8eef5';
    const style = host.appendChild(document.createElement('style'));
    style.textContent = THEME_CSS;

    const run: LayerRun = {
      key: 'bgdc_dltb_2022',
      code: 'bgdc_dltb',
      year: 2022,
      resourceName: '地类图斑',
      source: 'query',
      label: '地类图斑 2022',
      fileName: '地类图斑-2022',
      shape: 'polygon',
      color: '#1677FF',
      request: { kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' },
      summary: { scope: { option: 'region', text: '江苏省' }, match: 'AND', clauses: [] }
    };

    const selected = shallowRef<LocatedFeature | null>(null);
    const detailStatus = shallowRef<ResultDetailStatus | null>(null);
    const view = ref<ResultView>('expanded');
    const detailCollapsed = ref(false);
    const relocated = vi.fn<() => void>();

    const result: QueryResults = {
      runs: shallowRef([run]),
      active: computed(() => run),
      columns: computed(() => buildResultColumns(ALL_FIELDS, ROWS)),
      page: computed(() => ({ total: ROWS.length, pageNum: 1, pages: 1, list: [...ROWS] })),
      total: computed(() => ROWS.length),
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

    const detailOwner: ResultFeatureDetail = {
      selected,
      status: computed(() => detailStatus.value),
      locate: target => {
        selected.value = target;
        detailStatus.value = {
          kind: 'ready',
          detail: { properties: DETAIL_PROPERTIES, fields: DETAIL_FIELDS, geometry: POINT }
        };
      },
      inspect: ignore,
      relocate: relocated,
      retry: ignore,
      close: () => {
        selected.value = null;
        detailStatus.value = null;
      },
      deriveGroup: () => EMPTY_GROUP
    };

    const Host = defineComponent({
      setup() {
        provideMap({ groups: [], camera: CAMERA });
        return () => (
          <div
            style={{
              position: 'absolute',
              inset: '16px',
              display: 'grid',
              gridTemplateRows: 'minmax(0, 1fr) auto',
              gridTemplateColumns: '320px minmax(0, 1fr)',
              gap: '12px'
            }}
          >
            <div
              style={{
                gridRow: '1 / -1',
                gridColumn: '1',
                borderRadius: '8px',
                background: 'rgba(255,255,255,0.85)',
                border: '1px solid #e6ebf3'
              }}
            />
            <div
              style={{
                gridRow: '1',
                gridColumn: '2',
                display: 'flex',
                justifyContent: 'flex-end',
                alignItems: 'flex-start',
                gap: '12px',
                minWidth: '0',
                minHeight: '0'
              }}
            >
              {selected.value && (
                <div style={{ display: 'flex', maxHeight: '100%', minWidth: '0' }}>
                  <QueryFeatureDetail
                    detail={detailOwner}
                    collapsed={detailCollapsed.value}
                    pager={{
                      index: selected.value.guid === GUID_A ? 1 : 2,
                      total: 2,
                      hasPrev: selected.value.guid !== GUID_A,
                      hasNext: selected.value.guid === GUID_A
                    }}
                    onNext={() => {
                      const nextRow = ROWS[1];
                      if (nextRow && typeof nextRow.guid === 'string') {
                        detailOwner.locate({
                          layerCode: run.key,
                          resourceCode: run.code,
                          resourceName: run.resourceName,
                          year: run.year,
                          guid: nextRow.guid,
                          record: nextRow
                        });
                      }
                    }}
                    onUpdate:collapsed={(next: boolean) => (detailCollapsed.value = next)}
                    onClose={detailOwner.close}
                  />
                </div>
              )}
              <div
                style={{
                  width: '80px',
                  height: '180px',
                  flex: 'none',
                  borderRadius: '8px',
                  background: 'rgba(255,255,255,0.85)',
                  border: '1px solid #e6ebf3'
                }}
                data-mock-tools
              />
            </div>
            <div style={{ gridRow: '2', gridColumn: '2', minWidth: '0', minHeight: '0' }}>
              <QueryResultPanel
                result={result}
                exporter={exporter}
                view={view.value}
                locatedGuid={selected.value?.guid ?? null}
                onUpdate:view={(next: ResultView) => (view.value = next)}
                onLocate={(row: ResultRecord) => {
                  if (typeof row.guid === 'string') {
                    detailOwner.locate({
                      layerCode: run.key,
                      resourceCode: run.code,
                      resourceName: run.resourceName,
                      year: run.year,
                      guid: row.guid,
                      record: row
                    });
                  }
                }}
              />
            </div>
          </div>
        );
      }
    });

    const wrapper = mount(Host, { attachTo: host });
    try {
      await document.fonts.ready;
      await nextTick();

      const resultPanel = required(host.querySelector<HTMLElement>('[data-query-result]'), '结果面板');
      // 紧凑分页栏：和表格底线隔开 8，在底栏里上下留白相同（垂直居中），整体高约 40
      const footer = required(resultPanel.querySelector<HTMLElement>('footer'), '底栏');
      const pager = required(footer.querySelector<HTMLElement>('.el-pagination'), '分页').getBoundingClientRect();
      const tableBox = required(resultPanel.querySelector<HTMLElement>('.el-table'), '表格').getBoundingClientRect();
      const footerBox = footer.getBoundingClientRect();
      expect(Math.round(pager.top - tableBox.bottom)).toBe(8);
      expect(Math.round(pager.top - footerBox.top)).toBe(Math.round(footerBox.bottom - pager.bottom));
      expect(Math.round(footerBox.height)).toBeLessThanOrEqual(42);
      const summaryBox = required(resultPanel.querySelector<HTMLElement>('[data-query-summary]'), '查询条件摘要盒').getBoundingClientRect();
      expect(Math.round(summaryBox.height)).toBe(28);
      // 无属性条件时「统计图表」置灰禁用不可切入，且悬停展示清晰禁用原因提示、按钮圆角保持完整
      const disabledChartRadio = required(
        [...resultPanel.querySelectorAll<HTMLElement>('label.el-radio-button')].find(el => el.textContent?.trim() === '统计图表'),
        '统计图表按钮'
      );
      expect(disabledChartRadio.classList.contains('is-disabled')).toBe(true);
      const disabledChartInner = required(
        disabledChartRadio.querySelector<HTMLElement>('.el-radio-button__inner'),
        '统计图表按钮内容'
      );
      expect(getComputedStyle(disabledChartInner).borderTopRightRadius).not.toBe('0px');
      disabledChartRadio.click();
      await nextTick();
      expect(resultPanel.getAttribute('data-display-mode')).toBe('table');
      disabledChartRadio.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      await vi.waitFor(() => {
        const tip = document.querySelector<HTMLElement>('.el-popper[role="tooltip"]');
        expect(tip?.textContent).toContain('请先添加至少一项属性条件后查看统计图表');
      });
      disabledChartRadio.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
      // 全量表头超出容器宽时产生横向滚动，且最右侧固定操作列始终贴右可见
      const scrollWrap = required(resultPanel.querySelector<HTMLElement>('.el-scrollbar__wrap'), '表格滚动容器');
      expect(scrollWrap.scrollWidth).toBeGreaterThan(scrollWrap.clientWidth);

      const headerTexts = [...resultPanel.querySelectorAll<HTMLElement>('.el-table__header th .cell')].map(el =>
        el.textContent?.trim()
      );
      expect(headerTexts).toContain('地类编码');
      expect(headerTexts).toContain('wybm');
      expect(headerTexts).not.toContain('guid');
      expect(headerTexts).not.toContain('region_code');
      expect(headerTexts.at(-1)).toBe('操作');

      const actionHeader = required(
        [...resultPanel.querySelectorAll<HTMLElement>('.el-table__header th')].at(-1),
        '操作列头'
      );
      expect(actionHeader.classList.contains('el-table-fixed-column--right')).toBe(true);
      expect(Math.abs(actionHeader.getBoundingClientRect().right - resultPanel.getBoundingClientRect().right)).toBeLessThanOrEqual(4);

      const locateButtons = [...resultPanel.querySelectorAll<HTMLButtonElement>('button')].filter(
        button => button.textContent?.trim() === '定位'
      );
      expect(locateButtons).toHaveLength(3);
      expect(locateButtons[0]?.disabled).toBe(false);
      expect(locateButtons[1]?.disabled).toBe(false);
      expect(locateButtons[2]?.disabled).toBe(true);

      // 数值列 17568.4 千分位格式化为 17,568.4 并带原值标记
      expect(resultPanel.querySelector('[data-raw-value="17568.4"]')?.textContent).toBe('17,568.4');

      // 点击第一行定位：打开详情卡片，表格第一行高亮且详情卡展示 1 / 2 翻页器，默认仅显示 4 个重要字段
      locateButtons[0]?.click();
      await nextTick();
      const detailWin = required(host.querySelector<HTMLElement>('[data-query-detail-window]'), '详情卡片');
      const tools = required(host.querySelector<HTMLElement>('[data-mock-tools]'), '右侧地图控制');
      expect(detailWin.querySelectorAll('dt')).toHaveLength(4);
      expect(detailWin.querySelector('[data-detail-pager-count]')?.textContent?.trim()).toBe('1 / 2');
      const firstRowCell = required(resultPanel.querySelector<HTMLElement>('.el-table__body tbody tr td'), '首行单元格');
      expect(getComputedStyle(firstRowCell).backgroundColor).toBe('rgb(238, 243, 255)');
      expect(getComputedStyle(firstRowCell).boxShadow).toContain('3px 0px 0px 0px inset');
      // 详情卡位于地图控制左侧、底部结果表上方，互不重叠
      expect(detailWin.getBoundingClientRect().right).toBeLessThanOrEqual(tools.getBoundingClientRect().left + 1);
      expect(detailWin.getBoundingClientRect().bottom).toBeLessThanOrEqual(resultPanel.getBoundingClientRect().top + 1);

      // 点击详情翻页器「下一条」：切到 2 / 2 并同步高亮表格第二行
      required(detailWin.querySelector<HTMLButtonElement>('button[aria-label="下一条"]'), '下一条按钮').click();
      await nextTick();
      expect(detailWin.querySelector('[data-detail-pager-count]')?.textContent?.trim()).toBe('2 / 2');
      const bodyRows = [...resultPanel.querySelectorAll<HTMLElement>('.el-table__body tbody tr')];
      expect(bodyRows[1]?.className).toContain('locatedRow');

      // 点击“显示全部”：展示全部字段并在卡片内部滚动，滚动到底部时「只显示重要字段」按钮下方仍保留 16px 留白，且不压住底部结果表
      const showAllBtn = required(
        [...detailWin.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.trim() === '显示全部'),
        '显示全部按钮'
      );
      showAllBtn.click();
      await nextTick();
      const detailBody = required(detailWin.querySelector<HTMLElement>('[data-query-feature-detail]'), '详情内容');
      const scrollBox = required(detailBody.parentElement, '详情滚动容器');
      expect(detailWin.querySelectorAll('dt')).toHaveLength(DETAIL_FIELDS.length);
      expect(detailWin.getBoundingClientRect().bottom).toBeLessThanOrEqual(resultPanel.getBoundingClientRect().top + 1);
      expect(scrollBox.scrollHeight).toBeGreaterThan(scrollBox.clientHeight);
      scrollBox.scrollTop = scrollBox.scrollHeight;
      const collapseBtn = required(
        [...detailWin.querySelectorAll<HTMLButtonElement>('button')].find(
          btn => btn.textContent?.trim() === '只显示重要字段'
        ),
        '只显示重要字段按钮'
      );
      expect(Math.round(scrollBox.getBoundingClientRect().bottom - collapseBtn.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(15);

      // 打开列设置浮层：默认全部 12 列，切“重要字段”仅保留 4 列 + 操作列
      const colBtn = required(resultPanel.querySelector<HTMLButtonElement>('button[aria-label="列设置"]'), '列设置按钮');
      colBtn.click();
      const popover = await vi.waitFor(() =>
        required(document.querySelector<HTMLElement>('[data-column-filter-popover]'), '列设置浮层')
      );
      expect(popover.querySelector('[data-column-filter-count]')?.textContent).toBe('12 / 12');
      required(popover.querySelector<HTMLButtonElement>('[data-column-preset="important"]'), '重要字段预设').click();
      await vi.waitFor(() => {
        const headers = [...resultPanel.querySelectorAll<HTMLElement>('.el-table__header th .cell')].map(el =>
          el.textContent?.trim()
        );
        expect(headers).toStrictEqual(['地类编码', '地类名称', '权属性质', '图斑面积', '操作']);
      });
    } finally {
      wrapper.unmount();
      host.remove();
    }
  });

  it('统计图表与自定义统计真实渲染 ECharts：切到自定义统计自动扩至 504px，加载面板与结果区等高，概况支持收起展开且图表画布正常绘制', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    host.style.position = 'relative';
    host.style.width = '1440px';
    host.style.height = '900px';
    host.style.background = '#e8eef5';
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
      color: '#1677FF',
      request: {
        kind: 'attribute',
        layerCode: 'bgdc_dltb_2025',
        xzqdm: '320000',
        conditions: "DLBM IN ('0101','1101','0702','0301') AND QSXZ IN ('30','10') AND TBMJ >= 10"
      },
      summary: {
        scope: { option: 'region', text: '江苏省' },
        match: 'AND',
        clauses: [
          {
            join: '',
            field: 'DLBM',
            control: 'SELECT',
            tokens: [
              { kind: 'field', text: '地类编码', field: 'DLBM' },
              { kind: 'operator', text: '属于' },
              { kind: 'value', text: '水田、河流水面 等4项' }
            ]
          },
          {
            join: '且',
            field: 'QSXZ',
            control: 'SELECT',
            tokens: [
              { kind: 'field', text: '权属性质', field: 'QSXZ' },
              { kind: 'operator', text: '属于' },
              { kind: 'value', text: '集体土地所有权、国有土地所有权' }
            ]
          },
          {
            join: '且',
            field: 'TBMJ',
            control: 'AREA',
            tokens: [
              { kind: 'field', text: '图斑面积', field: 'TBMJ' },
              { kind: 'operator', text: '不小于' },
              { kind: 'value', text: '10' }
            ]
          }
        ]
      }
    };

    const overviewData: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'DLBM',
      dimensionName: '地类编码',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 4,
      totalCount: 18_658_551,
      totalSum: 10_642_871.61,
      avgPerCategory: 2_660_717.9,
      maxName: '水田',
      maxSum: 4_274_270.13,
      maxRatio: 40.16,
      minName: '乔木林地',
      minSum: 836_100,
      minRatio: 7.86,
      overview: '概况',
      items: [
        { code: '0101', name: '水田', count: 6_320_093, sum: 4_274_270.13, avg: 0.68, ratio: 40.16 },
        { code: '1101', name: '河流水面', count: 3_600_000, sum: 2_488_700, avg: 0.69, ratio: 23.38 },
        { code: '0702', name: '农村宅基地', count: 2_250_743, sum: 903_016.61, avg: 0.4, ratio: 8.48 },
        { code: '0301', name: '乔木林地', count: 2_097_979, sum: 836_100, avg: 0.4, ratio: 7.86 }
      ]
    };

    const customData: StatAggregateResult = {
      layerCode: 'bgdc_dltb_2025',
      property: 'BGDC_DLTB',
      year: 2025,
      xzqdm: '320000',
      dimension: 'QSXZ',
      dimensionName: '权属性质',
      indicator: 'TBMJ',
      indicatorName: '图斑面积',
      unit: '公顷',
      categoryCount: 8,
      totalCount: 18_658_551,
      totalSum: 10_642_871.64,
      avgPerCategory: 1_330_358.96,
      maxName: '集体土地所有权',
      maxSum: 4_815_440.56,
      maxRatio: 45.25,
      minName: '其它农民集体经济组织',
      minSum: 1258.94,
      minRatio: 0.01,
      overview: '概况',
      items: [
        { code: '30', name: '集体土地所有权', count: 11_381_802, sum: 4_815_440.56, avg: 0.42, ratio: 45.25 },
        { code: '10', name: '国有土地所有权', count: 836_137, sum: 1_881_610.12, avg: 2.25, ratio: 17.68 },
        { code: '20', name: '国有土地使用权', count: 1_243_205, sum: 1_640_498.39, avg: 1.32, ratio: 15.41 },
        { code: '31', name: '村民小组', count: 2_905_465, sum: 1_298_630.29, avg: 0.45, ratio: 12.2 },
        { code: '32', name: '村集体经济组织', count: 2_151_207, sum: 931_777.02, avg: 0.43, ratio: 8.75 },
        { code: '33', name: '乡集体经济组织', count: 114_745, sum: 64_021.2, avg: 0.56, ratio: 0.6 },
        { code: '40', name: '集体土地使用权', count: 21_407, sum: 9635.12, avg: 0.45, ratio: 0.09 },
        { code: '34', name: '其它农民集体经济组织', count: 4583, sum: 1258.94, avg: 0.27, ratio: 0.01 }
      ]
    };

    const landuseLevel = ref<LanduseStatLevel>('primary');
    const overviewDimension = ref<string>('DLBM');
    const indicator = ref<StatIndicatorCode>('TBMJ');
    const methods = ref<readonly StatMethod[]>(['sum', 'avg']);
    const chartType = ref<CustomChartType>('bar');
    const overviewCollapsed = ref(false);
    const customRegions = ref<readonly string[]>([]);
    const selectedSeries = shallowRef<readonly string[] | null>(null);
    const customState = shallowRef<StatViewState>({ kind: 'idle' });
    const customFetching = ref(false);
    const customRunId = ref(0);
    const customRegionScope = computed(() => deriveCustomRegionScope(run, LOCAL_REGION_CATALOG));
    const stats: ResultStatistics = {
      isLanduse: computed(() => true),
      supportsArea: computed(() => true),
      overviewFields: computed(() => [
        { code: 'DLBM', name: '地类编码', fieldType: 'Char', selectable: true, dict: 'd2' },
        { code: 'QSXZ', name: '权属性质', fieldType: 'Char', selectable: true, dict: 'd1' }
      ]),
      overviewDimension: computed(() => overviewDimension.value),
      selectableFields: computed(() => [
        { code: 'QSXZ', name: '权属性质', fieldType: 'Char', selectable: true, dict: 'd1' },
        { code: 'DLBM', name: '地类编码', fieldType: 'Char', selectable: true, dict: 'd2' }
      ]),
      indicators: computed(() => [
        { code: 'TBMJ', name: '图斑面积', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' },
        { code: 'COUNT', name: '图斑数量', unit: '个', label: '图斑数量（COUNT）· 个' }
      ]),
      landuseLevel: computed(() => landuseLevel.value),
      dimension: computed(() => 'QSXZ'),
      indicator: computed(() => indicator.value),
      methods: computed(() => methods.value),
      appliedMethods: computed(() => methods.value),
      chartType: computed(() => chartType.value),
      topN: computed(() => '15'),
      customRegionScope,
      customRegions: computed(() => customRegions.value),
      isMultiRegionDraft: computed(() => customRegions.value.length >= 2),
      selectedSeries: computed(() => selectedSeries.value),
      canResetCustom: computed(() => customRegions.value.length > 0),
      overviewCollapsed,
      overviewState: computed(
        (): StatViewState => ({
          kind: 'ready',
          data: overviewDimension.value === 'QSXZ' ? customData : overviewData
        })
      ),
      overviewFetching: computed(() => false),
      overviewRunId: computed(() => 0),
      customState: computed(() => customState.value),
      customFetching: computed(() => customFetching.value),
      customRunId: computed(() => customRunId.value),
      exportingReport: ref(false),
      setLanduseLevel: next => {
        landuseLevel.value = next;
      },
      setOverviewDimension: next => {
        overviewDimension.value = next;
      },
      setDimension: ignore,
      setIndicator: next => {
        indicator.value = next;
      },
      toggleMethod: method => {
        methods.value = toggleStatMethods(methods.value, method, indicator.value, customRegions.value.length >= 2);
      },
      setChartType: next => {
        chartType.value = next;
      },
      setTopN: ignore,
      setCustomRegions: next => {
        customRegions.value = next;
      },
      setSelectedSeries: next => {
        selectedSeries.value = next;
      },
      startCustomStat: () => {
        customRunId.value += 1;
        customFetching.value = true;
        customState.value = { kind: 'loading' };
      },
      cancelCustomStat: ignore,
      cancelOverviewStat: () => true,
      resetCustom: () => {
        customRegions.value = [];
      },
      setOverviewCollapsed: next => {
        overviewCollapsed.value = next;
      },
      retry: ignore,
      exportReport: () => Promise.resolve(true)
    };

    const result: QueryResults = {
      runs: shallowRef([run]),
      active: computed(() => run),
      columns: computed(() => buildResultColumns(ALL_FIELDS, ROWS)),
      page: computed(() => ({ total: ROWS.length, pageNum: 1, pages: 1, list: [...ROWS] })),
      total: computed(() => 18_658_551),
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

    const panelWidth = ref(1076);
    const panelView = ref<ResultView>('expanded');
    const Host = defineComponent({
      setup() {
        provideMap({ groups: [], camera: CAMERA });
        return () => (
          <div style={{ position: 'absolute', inset: '16px', display: 'flex', alignItems: 'flex-end' }}>
            <div
              style={{
                width: `${panelWidth.value}px`,
                height: panelView.value === 'maximized' ? '100%' : undefined,
                maxHeight: '100%'
              }}
            >
              <QueryResultPanel
                result={result}
                exporter={exporter}
                stats={stats}
                view={panelView.value}
                onUpdate:view={(next: ResultView) => (panelView.value = next)}
              />
            </div>
          </div>
        );
      }
    });

    const wrapper = mount(Host, { attachTo: host });
    try {
      await document.fonts.ready;
      await nextTick();
      const shortScreen = window.innerHeight < 820;
      const expectedBaseHeight = shortScreen ? 296 : 320;
      const expectedCustomHeight = shortScreen ? 488 : 504;
      const resultPanel = required(host.querySelector<HTMLElement>('[data-query-result]'), '结果面板');
      expect(Math.round(resultPanel.getBoundingClientRect().height)).toBe(expectedBaseHeight);
      expect(resultPanel.querySelector('[data-query-count]')?.textContent?.trim()).toBe('18,658,551 条');

      // 切到统计图表：高度保持默认展开高度（方案 B 副栏维度下拉零高度增量），渲染环形图与柱状图两块 ECharts 画布，无列设置按钮
      const chartRadio = required(
        [...resultPanel.querySelectorAll<HTMLElement>('label.el-radio-button')].find(el => el.textContent?.trim() === '统计图表'),
        '统计图表按钮'
      );
      chartRadio.click();
      await vi.waitFor(() => {
        const canvases = resultPanel.querySelectorAll<HTMLCanvasElement>('[data-stat-chart-view] canvas');
        expect(canvases.length).toBeGreaterThanOrEqual(2);
        expect(canvases[0]?.getBoundingClientRect().width).toBeGreaterThan(80);
        expect(canvases[1]?.getBoundingClientRect().width).toBeGreaterThan(200);
      });
      expect(resultPanel.querySelector('button[aria-label="列设置"]')).toBeNull();
      expect(resultPanel.querySelector('button[aria-label="导出"]')).toBeNull();
      expect(Math.round(resultPanel.getBoundingClientRect().height)).toBe(expectedBaseHeight);

      // 方案 B 副栏右侧紧凑维度下拉：高 28px 与左侧查询条件盒严格等高，常规底部态向上展开防裁切，点击切维度实时更新图表
      const dimTrigger = required(resultPanel.querySelector<HTMLButtonElement>('[data-overview-dim-trigger]'), '统计维度下拉触发器');
      const summaryBox = required(resultPanel.querySelector<HTMLElement>('[data-query-summary]'), '查询条件盒').getBoundingClientRect();
      expect(Math.round(dimTrigger.getBoundingClientRect().height)).toBe(28);
      expect(Math.round(dimTrigger.getBoundingClientRect().height)).toBe(Math.round(summaryBox.height));
      dimTrigger.click();
      const dimPop = await vi.waitFor(() =>
        required(document.querySelector<HTMLElement>('[data-overview-dim-popover]'), '统计维度下拉浮层')
      );
      expect(dimPop.getBoundingClientRect().bottom).toBeLessThanOrEqual(dimTrigger.getBoundingClientRect().top + 2);
      // 极简下拉：标题为「切换维度」，列表项含字段代码，选中项以浅蓝底 + 蓝字区分、无勾号图标与多余灰字
      expect(dimPop.textContent).toContain('切换维度');
      expect(dimPop.querySelectorAll('[role="option"] svg')).toHaveLength(0);
      const activeDimOpt = required(
        dimPop.querySelector<HTMLElement>('[data-overview-dim-option="DLBM"]'),
        '当前选中维度项'
      );
      expect(activeDimOpt.textContent?.trim()).toBe('地类编码 (DLBM)');
      expect(getComputedStyle(activeDimOpt).backgroundColor).toBe('rgb(238, 243, 255)');
      expect(getComputedStyle(required(activeDimOpt.querySelector('span'), '维度标题')).color).toBe('rgb(89, 126, 247)');
      required(dimPop.querySelector<HTMLButtonElement>('[data-overview-dim-option="QSXZ"]'), '权属性质维度选项').click();
      await vi.waitFor(() => {
        expect(resultPanel.querySelector('[data-overview-dim-current]')?.textContent).toBe('权属性质');
        expect(resultPanel.querySelector('[data-stat-donut-card]')?.textContent).toContain('权属性质面积构成');
      });
      // 切回地类编码以便后续验证地类全屏布局
      dimTrigger.click();
      const dimPop2 = await vi.waitFor(() =>
        required(document.querySelector<HTMLElement>('[data-overview-dim-popover]'), '统计维度下拉浮层')
      );
      required(dimPop2.querySelector<HTMLButtonElement>('[data-overview-dim-option="DLBM"]'), '地类编码维度选项').click();
      await vi.waitFor(() => {
        expect(resultPanel.querySelector('[data-overview-dim-current]')?.textContent).toBe('地类编码');
      });
      const statChartView = required(resultPanel.querySelector<HTMLElement>('[data-stat-chart-view]'), '统计图表容器');
      expect(statChartView.scrollHeight).toBeLessThanOrEqual(statChartView.clientHeight + 2);
      const kpiCards = [...statChartView.querySelectorAll<HTMLElement>('[data-kpi-card]')];
      expect(kpiCards).toHaveLength(3);
      const panelBottom = resultPanel.getBoundingClientRect().bottom;
      for (const card of kpiCards) {
        expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(panelBottom + 1);
      }

      // 全屏展开统计图表（方案 B）：顶部 3 张 KPI 横排定高不拉伸，中卡环形图与下卡宽幅柱状图上下全宽排布且无溢出
      required(resultPanel.querySelector<HTMLButtonElement>('button[aria-label="最大化查询结果"]'), '全屏按钮').click();
      await nextTick();
      await vi.waitFor(() => {
        expect(statChartView.getAttribute('data-stat-maximized')).toBe('true');
        const maxKpis = [...statChartView.querySelectorAll<HTMLElement>('[data-kpi-card]')];
        expect(maxKpis).toHaveLength(3);
        const firstTop = maxKpis[0]?.getBoundingClientRect().top ?? 0;
        for (const card of maxKpis) {
          const rect = card.getBoundingClientRect();
          expect(Math.abs(rect.top - firstTop)).toBeLessThanOrEqual(1);
          expect(rect.height).toBeLessThanOrEqual(90);
        }
        const donutCard = required(
          statChartView.querySelector<HTMLElement>('[data-stat-donut-card]'),
          '环形图卡'
        ).getBoundingClientRect();
        const barCard = required(
          statChartView.querySelector<HTMLElement>('[data-stat-bar-card]'),
          '柱状图卡'
        ).getBoundingClientRect();
        expect(barCard.top).toBeGreaterThanOrEqual(donutCard.bottom - 1);
        expect(Math.abs(barCard.width - donutCard.width)).toBeLessThanOrEqual(2);
        expect(barCard.width).toBeGreaterThan(barCard.height * 1.8);
        expect(statChartView.querySelectorAll('[data-legend-val]').length).toBeGreaterThan(0);
        expect(statChartView.scrollHeight).toBeLessThanOrEqual(statChartView.clientHeight + 2);
      });

      // 全屏态维度下拉向下展开（bottom-end），不超出视口顶部裁切
      const maxDimTrigger = required(resultPanel.querySelector<HTMLButtonElement>('[data-overview-dim-trigger]'), '全屏维度触发器');
      maxDimTrigger.click();
      const maxDimPop = await vi.waitFor(() => {
        const pops = [...document.querySelectorAll<HTMLElement>('[data-overview-dim-popover]')].filter(
          el => el.getBoundingClientRect().height > 0
        );
        return required(pops.at(-1), '全屏统计维度下拉浮层');
      });
      expect(maxDimPop.getBoundingClientRect().top).toBeGreaterThanOrEqual(maxDimTrigger.getBoundingClientRect().bottom - 2);
      maxDimTrigger.click();
      await nextTick();

      // 还原后切回常规展开态
      required(resultPanel.querySelector<HTMLButtonElement>('button[aria-label="还原查询结果"]'), '还原按钮').click();
      await nextTick();
      expect(statChartView.getAttribute('data-stat-maximized')).toBeNull();

      // 切到自定义统计：尚未点击「开始统计」时面板高度自动收紧贴合统计配置卡片底部，不保留大块空白
      const overviewPngBtn = required(
        resultPanel.querySelector<HTMLButtonElement>('[data-stat-overview-export-png]'),
        '统计图表总览下载 PNG 图标按钮'
      );
      expect(overviewPngBtn.disabled).toBe(false);
      expect(overviewPngBtn.textContent?.trim()).toBe('');
      expect(overviewPngBtn.getAttribute('aria-label')).toBe('下载 PNG');
      // 一级类点击联动下钻到耕地二级类，再点面包屑返回
      required(resultPanel.querySelector<HTMLButtonElement>('[data-stat-legend-item="01"]'), '耕地一级类').click();
      await nextTick();
      expect(resultPanel.querySelector('[data-stat-breadcrumb-current]')?.textContent?.trim()).toBe('耕地');
      required(resultPanel.querySelector<HTMLButtonElement>('[data-stat-breadcrumb-root]'), '返回全部一级类').click();
      await nextTick();
      expect(resultPanel.querySelector('[data-stat-breadcrumb]')).toBeNull();

      const customToggle = required(
        resultPanel.querySelector<HTMLButtonElement>('button[data-view-mode="custom"]'),
        '自定义统计按钮'
      );
      expect(customToggle.textContent?.trim()).toBe('自定义统计');
      customToggle.click();
      await nextTick();
      const toolbar = required(resultPanel.querySelector<HTMLElement>('[data-custom-stat-toolbar]'), '统计配置区');
      const idlePanelRect = resultPanel.getBoundingClientRect();
      const idleToolbarRect = toolbar.getBoundingClientRect();
      expect(idlePanelRect.height).toBeLessThan(240);
      expect(Math.round(idlePanelRect.bottom - idleToolbarRect.bottom)).toBeLessThanOrEqual(16);

      // 行政区划选中 1 项与 3 项时均保持单行 32px 紧凑展示，与右侧下拉框严格等高不撑高
      const regionSelectHost = required(toolbar.querySelector<HTMLElement>('[data-custom-region-select]'), '行政区划同级多选');
      const dimSelect = required(toolbar.querySelector<HTMLElement>('.el-select__wrapper'), '统计维度下拉');
      customRegions.value = ['320100'];
      await nextTick();
      expect(Math.abs(regionSelectHost.getBoundingClientRect().height - dimSelect.getBoundingClientRect().height)).toBeLessThanOrEqual(1);
      customRegions.value = ['320100', '320200', '320500'];
      await nextTick();
      expect(Math.abs(regionSelectHost.getBoundingClientRect().height - dimSelect.getBoundingClientRect().height)).toBeLessThanOrEqual(1);
      customRegions.value = [];
      await nextTick();

      // 点击「开始统计」后展开至 504px（矮屏 488px）：Loading 面板与结果态面板高度严格一致且无纵向裁切
      const startBtn = required(toolbar.querySelector<HTMLButtonElement>('[data-custom-stat-start]'), '开始统计按钮');
      expect(startBtn.textContent?.trim()).toBe('开始统计');
      expect(startBtn.querySelector('svg')).toBeNull();
      startBtn.click();
      await nextTick();
      const loadingCard = required(resultPanel.querySelector<HTMLElement>('[data-stat-loading]'), 'Loading 面板');
      const loadingCancelBtn = required(
        loadingCard.querySelector<HTMLButtonElement>('[data-stat-loading-cancel]'),
        'Loading 取消按钮'
      );
      const loadingHeight = Math.round(resultPanel.getBoundingClientRect().height);
      expect(loadingHeight).toBe(expectedCustomHeight);
      expect(loadingCard.scrollHeight).toBeLessThanOrEqual(loadingCard.clientHeight + 2);
      expect(loadingCancelBtn.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        loadingCard.getBoundingClientRect().bottom + 1
      );

      // 接口完成后过渡到结果区，高度与 Loading 面板保持完全一致并正常渲染 ECharts 图表画布
      customFetching.value = false;
      customState.value = { kind: 'ready', data: customData };
      await vi.waitFor(
        () => {
          expect(Math.round(resultPanel.getBoundingClientRect().height)).toBe(expectedCustomHeight);
          const canvas = resultPanel.querySelector<HTMLCanvasElement>('[data-custom-stat-view] canvas');
          expect(canvas?.getBoundingClientRect().height).toBeGreaterThan(140);
        },
        { timeout: 3000 }
      );
      expect(Math.round(resultPanel.getBoundingClientRect().height)).toBe(loadingHeight);

      expect(resultPanel.querySelector('button[aria-label="导出"]')).toBeNull();
      expect(toolbar.querySelector('[data-custom-region-select]')).not.toBeNull();
      expect(toolbar.textContent).toContain('统计配置');
      expect(toolbar.textContent).toContain('重置');
      expect(resultPanel.textContent).not.toContain('二次筛选');
      expect(resultPanel.textContent).not.toContain('二次统计');
      expect(resultPanel.textContent).not.toContain('二次分析');

      // 桌面宽度下 4 项配置控件与最右侧纯文字「开始统计」按钮排在同一行不换行，且「图斑面积（公顷）」完整展示不截断
      const ctrlLabels = [...toolbar.querySelectorAll<HTMLElement>('span')].filter(el =>
        ['行政区划', '统计维度', '统计指标', '计算方法'].includes(el.textContent?.trim() ?? '')
      );
      expect(ctrlLabels).toHaveLength(4);
      const firstTop = ctrlLabels[0]?.getBoundingClientRect().top ?? 0;
      for (const label of ctrlLabels) {
        expect(Math.abs(label.getBoundingClientRect().top - firstTop)).toBeLessThanOrEqual(2);
      }
      expect(Math.abs(startBtn.getBoundingClientRect().top + 4 - firstTop)).toBeLessThanOrEqual(6);
      const indicatorPlaceholder = required(
        [...toolbar.querySelectorAll<HTMLElement>('.el-select__selected-item span')].find(
          el => el.textContent?.trim() === '图斑面积（公顷）'
        ),
        '统计指标已选文案'
      );
      expect(indicatorPlaceholder.scrollWidth).toBeLessThanOrEqual(indicatorPlaceholder.clientWidth + 1);

      // 1366px 办公屏宽度（结果面板 996px）：容器查询紧凑档生效，4 项配置与「开始统计」按钮仍在同一行且「图斑面积（公顷）」不截断
      panelWidth.value = 996;
      await nextTick();
      const compactTop = ctrlLabels[0]?.getBoundingClientRect().top ?? 0;
      for (const label of ctrlLabels) {
        expect(Math.abs(label.getBoundingClientRect().top - compactTop)).toBeLessThanOrEqual(2);
      }
      expect(Math.abs(startBtn.getBoundingClientRect().top + 4 - compactTop)).toBeLessThanOrEqual(6);
      expect(indicatorPlaceholder.scrollWidth).toBeLessThanOrEqual(indicatorPlaceholder.clientWidth + 1);
      panelWidth.value = 1076;
      await nextTick();

      const scrollEl = required(resultPanel.querySelector<HTMLElement>('[data-custom-stat-scroll]'), '自定义统计滚动区');
      expect(scrollEl.scrollHeight).toBeLessThanOrEqual(scrollEl.clientHeight + 2);

      // 点击收起概况：概况变矮且不报错
      const overviewBefore = required(resultPanel.querySelector<HTMLElement>('[data-stat-overview]'), '概况卡').getBoundingClientRect().height;
      required(resultPanel.querySelector<HTMLButtonElement>('[data-overview-toggle]'), '收起概况按钮').click();
      await nextTick();
      const overviewAfter = required(resultPanel.querySelector<HTMLElement>('[data-stat-overview]'), '概况卡').getBoundingClientRect().height;
      expect(overviewAfter).toBeLessThan(overviewBefore);

      // 多区划对比态：切换为多区划响应后真实渲染 ECharts 柱折组合图、展示「筛选分类」浮层与「导出 Excel」按钮
      overviewCollapsed.value = false;
      customRegions.value = ['320100', '320200', '320500'];
      methods.value = ['sum'];
      customState.value = {
        kind: 'ready',
        data: {
          ...customData,
          xzqdm: '320100,320200,320500',
          groupedByRegion: true,
          xaxisType: 'REGION',
          xaxis: [
            { code: '320100', name: '南京市' },
            { code: '320200', name: '无锡市' },
            { code: '320500', name: '苏州市' }
          ],
          regions: [
            { xzqdm: '320100', xzqmc: '南京市', totalCount: 1_182_399, totalSum: 666_796.72, avgPerCategory: 95_256.67, items: [] },
            { xzqdm: '320200', xzqmc: '无锡市', totalCount: 830_727, totalSum: 654_456.03, avgPerCategory: 81_807, items: [] },
            { xzqdm: '320500', xzqmc: '苏州市', totalCount: 1_247_121, totalSum: 955_815.85, avgPerCategory: 119_476.98, items: [] }
          ],
          series: customData.items.map(item => ({
            code: item.code,
            name: item.name,
            totalCount: item.count,
            totalSum: item.sum,
            values: [
              { code: '320100', name: '南京市', count: Math.round(item.count * 0.3), sum: Number((item.sum * 0.3).toFixed(2)), avg: item.avg, ratio: item.ratio },
              { code: '320200', name: '无锡市', count: Math.round(item.count * 0.25), sum: Number((item.sum * 0.25).toFixed(2)), avg: item.avg, ratio: item.ratio },
              { code: '320500', name: '苏州市', count: Math.round(item.count * 0.45), sum: Number((item.sum * 0.45).toFixed(2)), avg: item.avg, ratio: item.ratio }
            ]
          }))
        }
      };
      await nextTick();
      await vi.waitFor(() => {
        expect(resultPanel.querySelector('[data-stat-category-count]')?.textContent?.trim()).toBe('5/8');
        expect(resultPanel.querySelector('[data-custom-stat-export]')?.textContent?.trim()).toBe('导出 Excel');
        const comboCanvas = resultPanel.querySelector<HTMLCanvasElement>('[data-custom-stat-view] canvas');
        expect(comboCanvas?.getBoundingClientRect().height).toBeGreaterThan(140);
      });
      // 点开「筛选分类」浮层并点「全选」：计数立即切到 8/8
      required(resultPanel.querySelector<HTMLButtonElement>('[data-stat-category-filter-trigger]'), '筛选分类按钮').click();
      const catPop = await vi.waitFor(() =>
        required(document.querySelector<HTMLElement>('[data-stat-category-filter-popover]'), '分类筛选浮层')
      );
      required(catPop.querySelector<HTMLButtonElement>('[data-stat-cat-preset="all"]'), '全选分类').click();
      await nextTick();
      expect(resultPanel.querySelector('[data-stat-category-count]')?.textContent?.trim()).toBe('8/8');

      // 真实浏览器 2D Canvas 合成带标题 PNG：验证导出位图包含标题区与留白，尺寸严格大于原 ECharts 画布
      const comboCanvas = required(
        resultPanel.querySelector<HTMLCanvasElement>('[data-custom-stat-view] canvas'),
        '多区划组合图画布'
      );
      const composedBlob = await composeChartPngBlob(comboCanvas.toDataURL('image/png'), {
        title: '按权属性质多区划对比图斑面积',
        subtitle: '地类图斑 2025',
        pixelRatio: 2
      });
      const bitmap = await createImageBitmap(composedBlob);
      try {
        expect(bitmap.width).toBeGreaterThanOrEqual(comboCanvas.width + 80);
        expect(bitmap.height).toBeGreaterThanOrEqual(comboCanvas.height + 160);
      } finally {
        bitmap.close();
      }
    } finally {
      wrapper.unmount();
      host.remove();
    }
  });

  it('StatLoadingPanel 全视图统一上下居中排布（含非全屏 296/320px 展开态），计时零晃动且完成图标居中无裁切', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    host.style.position = 'relative';
    host.style.width = '960px';
    host.style.background = '#eef2f7';
    const style = host.appendChild(document.createElement('style'));
    style.textContent = THEME_CSS;

    const boxHeight = ref(220);
    const phase = ref<StatLoadingPhase>('loading');
    const elapsedMs = ref(400);

    const Host = defineComponent({
      setup() {
        return () => (
          <div style={{ width: '960px', height: `${boxHeight.value}px`, display: 'flex' }}>
            <StatLoadingPanel
              phase={phase.value}
              elapsedMs={elapsedMs.value}
              copy={CUSTOM_STAT_LOADING_COPY}
              compact
              cancelable
            />
          </div>
        );
      }
    });

    const wrapper = mount(Host, { attachTo: host });
    try {
      await document.fonts.ready;
      await nextTick();

      const assertNoJitterAndCenteredComplete = async (height: number, expectedDirection: 'column' | 'row') => {
        boxHeight.value = height;
        phase.value = 'loading';
        elapsedMs.value = 400;
        await nextTick();

        const card = required(host.querySelector<HTMLElement>('[data-stat-loading]'), 'Loading 卡片');
        const title = required(card.querySelector<HTMLElement>('[data-loading-title]'), 'Loading 标题');
        const elapsed = required(card.querySelector<HTMLElement>('[data-loading-elapsed]'), '耗时徽章');
        const badgeSvg = required(card.querySelector<SVGSVGElement>('svg'), 'Loading 圆环');
        const checkSvg = required(card.querySelectorAll<SVGSVGElement>('svg')[1], '完成打勾图标');

        const baseTitleLeft = title.getBoundingClientRect().left;
        const baseBadgeLeft = badgeSvg.getBoundingClientRect().left;
        const baseElapsedWidth = elapsed.getBoundingClientRect().width;

        const checkTick = async (ms: number) => {
          elapsedMs.value = ms;
          await nextTick();
          expect(Math.abs(elapsed.getBoundingClientRect().width - baseElapsedWidth)).toBeLessThan(0.5);
          expect(Math.abs(title.getBoundingClientRect().left - baseTitleLeft)).toBeLessThan(0.5);
          expect(Math.abs(badgeSvg.getBoundingClientRect().left - baseBadgeLeft)).toBeLessThan(0.5);
        };

        // 耗时从 0.4s → 1.1s → 3.8s → 12.8s 递增：耗时徽章宽度锁死，图标与标题 0px 位移
        await checkTick(1100);
        await checkTick(3800);
        await checkTick(12800);

        // 切入 completing 完成态：打勾图标在圆环正中心
        phase.value = 'completing';
        await nextTick();
        expect(getComputedStyle(card).flexDirection).toBe(expectedDirection);
        const badgeRect = badgeSvg.getBoundingClientRect();
        const checkRect = checkSvg.getBoundingClientRect();
        const badgeCenterX = badgeRect.left + badgeRect.width / 2;
        const badgeCenterY = badgeRect.top + badgeRect.height / 2;
        const checkCenterX = checkRect.left + checkRect.width / 2;
        const checkCenterY = checkRect.top + checkRect.height / 2;
        expect(Math.abs(checkCenterX - badgeCenterX)).toBeLessThanOrEqual(1);
        expect(Math.abs(checkCenterY - badgeCenterY)).toBeLessThanOrEqual(1);
        return { card, badgeSvg, title };
      };

      // 验证常规高度（280px）、320px 面板对应高度（220px）、296px 矮屏面板对应高度（200px）均保持上下居中无裁切，极矮（150px）兜底横排
      const normal = await assertNoJitterAndCenteredComplete(280, 'column');
      assertVerticalAxisAligned(normal.card, normal.badgeSvg, normal.title);
      const expanded320 = await assertNoJitterAndCenteredComplete(220, 'column');
      assertVerticalAxisAligned(expanded320.card, expanded320.badgeSvg, expanded320.title);
      const expanded296 = await assertNoJitterAndCenteredComplete(200, 'column');
      assertVerticalAxisAligned(expanded296.card, expanded296.badgeSvg, expanded296.title);
      await assertNoJitterAndCenteredComplete(150, 'row');
    } finally {
      wrapper.unmount();
      host.remove();
    }
  });
});
