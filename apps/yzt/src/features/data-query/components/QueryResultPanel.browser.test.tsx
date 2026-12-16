import 'element-plus/dist/index.css';
import type { Point } from 'geojson';
import type { CameraState, StyleGroup } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, ref, shallowRef } from 'vue';
import type { FeatureField } from '@/shared/map/feature-detail/api';
import { required } from '@/shared/testing/required';
import type { ResultRecord, TableFieldMeta } from '../api';
import type { QueryExport } from '../composables/useQueryExport';
import type { LayerRun, QueryResults } from '../composables/useQueryResults';
import type { LocatedFeature, ResultDetailStatus, ResultFeatureDetail } from '../composables/useResultFeatureDetail';
import { buildResultColumns } from '../resource-fields';
import { QueryFeatureDetail } from './QueryFeatureDetail';
import { QueryResultPanel, type ResultView } from './QueryResultPanel';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };
const EMPTY_GROUP: StyleGroup = { sources: {}, layers: [] };
const GUID_A = '0000007508924045a3420bf70c036cbb';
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
:root {
  --color-primary: #597ef7;
  --color-primary-hover: #466be6;
  --color-primary-border: #c9d4fb;
  --color-primary-border-hover: #9fb3ff;
  --color-primary-bg: #eef3ff;
  --color-primary-bg-light: #f3f6ff;
  --color-text-title: #1f2937;
  --color-text-strong: #2f3a4f;
  --color-text-primary: #333333;
  --color-text-regular: #4b5563;
  --color-text-secondary: #8a94a6;
  --color-text-placeholder: #9aa5b8;
  --color-text-disabled: #c7ced9;
  --color-border: #e6ebf3;
  --color-border-light: #edf1f7;
  --color-divider: #edf1f7;
  --color-neutral-bg: #eef1f5;
  --color-neutral-bg-light: #f1f4f8;
  --color-bg-container: #ffffff;
  --color-bg-mask: rgba(255, 255, 255, 0.96);
  --color-danger: #e64b4b;
  --color-danger-bg-solid: #fef0f0;
  --color-warning: #f0a020;
  --font-family-base: 'Alibaba PuHuiTi', 'Microsoft YaHei', sans-serif;
  --font-size-xs: 12px;
  --font-size-base: 14px;
  --font-size-lg: 16px;
  --font-weight-semibold: 600;
  --line-height-compact: 18px;
  --line-height-base: 20px;
  --space-xs: 4px;
  --space-sm: 8px;
  --space-md: 12px;
  --space-lg: 16px;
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
      isError: ref(false),
      drawn: shallowRef(null),
      revision: ref(1),
      submit: ignore,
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
      // 分页栏和表格底线隔开 16，在底栏里上下留白相同（垂直居中）
      const footer = required(resultPanel.querySelector<HTMLElement>('footer'), '底栏');
      const pager = required(footer.querySelector<HTMLElement>('.el-pagination'), '分页').getBoundingClientRect();
      const tableBox = required(resultPanel.querySelector<HTMLElement>('.el-table'), '表格').getBoundingClientRect();
      const footerBox = footer.getBoundingClientRect();
      expect(Math.round(pager.top - tableBox.bottom)).toBe(16);
      expect(Math.round(pager.top - footerBox.top)).toBe(Math.round(footerBox.bottom - pager.bottom));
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
      expect(locateButtons).toHaveLength(2);
      expect(locateButtons[0]?.disabled).toBe(false);
      expect(locateButtons[1]?.disabled).toBe(true);

      // 点击第一行定位：打开详情卡片，默认仅显示 4 个重要字段
      locateButtons[0]?.click();
      await nextTick();
      const detailWin = required(host.querySelector<HTMLElement>('[data-query-detail-window]'), '详情卡片');
      const tools = required(host.querySelector<HTMLElement>('[data-mock-tools]'), '右侧地图控制');
      expect(detailWin.querySelectorAll('dt')).toHaveLength(4);
      // 详情卡位于地图控制左侧、底部结果表上方，互不重叠
      expect(detailWin.getBoundingClientRect().right).toBeLessThanOrEqual(tools.getBoundingClientRect().left + 1);
      expect(detailWin.getBoundingClientRect().bottom).toBeLessThanOrEqual(resultPanel.getBoundingClientRect().top + 1);

      // 点击“显示全部”：展示全部字段并在卡片内部滚动，仍不压住底部结果表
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
});
