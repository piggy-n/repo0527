import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { ElTable, ElTooltip } from 'element-plus';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, ref, shallowRef } from 'vue';
import type { ResultRecord } from '../api';
import type { QueryExport } from '../composables/useQueryExport';
import type { LayerRun, QueryResults, RunSource } from '../composables/useQueryResults';
import type { ResultStatistics, StatViewState } from '../composables/useResultStatistics';
import type { StatIndicatorCode, StatMethod } from '../stat-api';
import type { CustomChartType } from '../stat-chart-options';
import type { LanduseStatLevel } from '../stat-model';
import type { CustomRegionScope } from '../stat-region';
import { RESULT_COLORS } from '../result-layers';
import { QueryResultPanel } from './QueryResultPanel';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };
const VALID_GUID = '0000007508924045a3420bf70c036cbb';
const visibleTooltips = () =>
  [...document.querySelectorAll<HTMLElement>('.el-popper.is-dark')].filter(el => el.style.display !== 'none');

function makeRun(source: RunSource): LayerRun {
  return {
    key: 'bgdc_dltb_2022',
    code: 'bgdc_dltb',
    year: 2022,
    resourceName: '地类图斑',
    source,
    label: '地类图斑 2022',
    color: RESULT_COLORS[0],
    fileName: '地类图斑-2022',
    shape: 'polygon',
    request: { kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: "DLBM IN ('0101')" },
    summary: {
      scope: { option: 'region', text: '江苏省' },
      match: 'AND',
      clauses: [
        {
          join: '',
          tokens: [
            { kind: 'field', text: '地类编码', field: 'DLBM' },
            { kind: 'operator', text: '属于' },
            { kind: 'value', text: '水田' }
          ]
        }
      ]
    }
  };
}

function mountPanel(
  source: RunSource,
  focusable = true,
  stale = false,
  rows: readonly ResultRecord[] = [{ guid: VALID_GUID, dlmc: '水田', bz: -9999 }],
  totalOverride?: number,
  locatedGuid: string | null = null,
  initialView: 'collapsed' | 'expanded' | 'maximized' = 'expanded'
) {
  const view = ref(initialView);
  const run = makeRun(source);
  const focused: [string, string][] = [];
  const located: ResultRecord[] = [];
  const removed: string[] = [];
  let refreshed = 0;
  const totalCount = totalOverride ?? rows.length;
  const result: QueryResults = {
    runs: shallowRef([run]),
    active: computed(() => run),
    columns: computed(() => [
      { prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true },
      { prop: 'tbmj', label: '图斑面积', important: false, enabled: true, named: true, numeric: true },
      { prop: 'bz', label: '备注', important: false, enabled: false, named: true },
      { prop: 'wybm', label: 'wybm', important: false, enabled: false, named: false }
    ]),
    page: computed(() => ({ total: totalCount, pageNum: 1, pages: 1, list: [...rows] })),
    total: computed(() => totalCount),
    pageNum: ref(1),
    initialLoading: computed(() => false),
    refreshing: computed(() => false),
    spatialLoading: computed(() => false),
    submitting: computed(() => false),
    isError: ref(false),
    drawn: shallowRef(null),
    revision: ref(1),
    cancelRevision: ref(0),
    submit: () => undefined,
    cancel: () => false,
    clear: () => undefined,
    drop: () => undefined,
    reorder: () => undefined,
    setActive: () => undefined,
    setPage: () => undefined,
    refresh: async () => undefined,
    deriveGroup: () => ({ sources: {}, layers: [] })
  };
  const runExport = vi.fn<QueryExport['run']>(async () => true);
  const exporter: QueryExport = {
    exporting: ref(false),
    blocked: computed(() => null),
    formats: shallowRef(['excel']),
    run: runExport
  };
  const Host = defineComponent({
    setup() {
      provideMap({ groups: [], camera: CAMERA });
      return () => (
        <QueryResultPanel
          result={result}
          exporter={exporter}
          view={view.value}
          stale={stale}
          focusable={focusable}
          locatedGuid={locatedGuid}
          onUpdate:view={(next: 'collapsed' | 'expanded' | 'maximized') => (view.value = next)}
          onFocus={(key: string, field: string) => focused.push([key, field])}
          onLocate={(row: ResultRecord) => located.push(row)}
          onRefresh={() => (refreshed += 1)}
          onRemove={(key: string) => removed.push(key)}
        />
      );
    }
  });
  return {
    wrapper: mount(Host, { attachTo: document.body }),
    view,
    focused,
    located,
    removed,
    getRefreshed: () => refreshed,
    runExport
  };
}

describe('QueryResultPanel 摘要跳转与导出弹框', () => {
  // jsdom 没有 scrollIntoView：对象页签把当前的滚到看得见时会调用
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn<() => void>();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('条件查询且对象仍在列表中时，字段可点击并带上对象 key 和字段代码；结果页签 × 触发 remove；总条数使用千分位', async () => {
    const { wrapper, focused, removed } = mountPanel(
      'query',
      true,
      false,
      [{ guid: VALID_GUID, dlmc: '水田', bz: -9999 }],
      18_658_551
    );
    expect(wrapper.get('[data-query-count]').text()).toBe('18,658,551 条');
    expect(wrapper.get('.el-pagination__total').text()).toBe('共 18,658,551 条');
    const button = wrapper.get('[data-query-summary] button');
    expect(button.text()).toBe('地类编码');
    await button.trigger('click');
    expect(focused).toStrictEqual([['bgdc_dltb_2022', 'DLBM']]);

    // 条件查询且有属性条件的结果页签显示筛选微标且不带原生 title 重复提示
    const filterBadge = wrapper.get('[data-object-tab="bgdc_dltb_2022"] [data-tab-filtered]');
    expect(filterBadge.attributes('title')).toBeUndefined();
    expect(wrapper.get('[data-object-tab="bgdc_dltb_2022"]').attributes('title')).toBeUndefined();

    // 右上角收起/展开、全屏/还原、关闭图标按钮均使用无关闭延迟的组件 Tooltip，不混用原生 title
    const readHeaderTips = () =>
      wrapper
        .findAllComponents(ElTooltip)
        .filter(tip => ['收起', '展开', '全屏', '还原', '关闭'].includes(String(tip.props('content'))))
        .map(tip => [tip.props('content'), tip.props('hideAfter')]);
    expect(readHeaderTips()).toStrictEqual([
      ['收起', 0],
      ['全屏', 0],
      ['关闭', 0]
    ]);
    for (const label of ['收起查询结果', '最大化查询结果', '关闭查询结果']) {
      expect(wrapper.get(`button[aria-label="${label}"]`).attributes('title')).toBeUndefined();
    }
    await wrapper.get('button[aria-label="最大化查询结果"]').trigger('click');
    expect(readHeaderTips()).toStrictEqual([
      ['收起', 0],
      ['还原', 0],
      ['关闭', 0]
    ]);
    await wrapper.get('button[aria-label="收起查询结果"]').trigger('click');
    expect(readHeaderTips()).toStrictEqual([
      ['展开', 0],
      ['关闭', 0]
    ]);
    await wrapper.get('button[aria-label="展开查询结果"]').trigger('click');

    await wrapper.get('button[aria-label="移除页签：地类图斑 2022"]').trigger('click');
    expect(removed).toStrictEqual(['bgdc_dltb_2022']);
  });

  it('智能问数或对象已移出列表（focusable 为 false）时，摘要中的字段名不可点击', () => {
    const ai = mountPanel('ai', true);
    expect(ai.wrapper.find('[data-query-summary] button').exists()).toBe(false);
    expect(ai.wrapper.get('[data-query-summary]').text()).toContain('地类编码');

    const removed = mountPanel('query', false);
    expect(removed.wrapper.find('[data-query-summary] button').exists()).toBe(false);
  });

  it('导出改为下拉浮层：带 MxTitle 与对象名称，去掉 zip 灰字，未选格式禁用确定，过时图标可点击触发重新查询', async () => {
    const { wrapper, runExport, getRefreshed } = mountPanel('query', true, true);
    await wrapper.get('button[data-query-stale]').trigger('click');
    expect(getRefreshed()).toBe(1);

    await wrapper.get('button[aria-label="导出"]').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[data-export-popover]')).not.toBeNull());
    expect(document.querySelector('.el-dialog')).toBeNull();
    const popover = document.querySelector<HTMLElement>('[data-export-popover]');
    const text = popover?.textContent ?? '';
    expect(text).toContain('导出');
    expect(text).toContain('地类图斑 2022');
    expect(text).toContain('本次导出上次查询结果');
    expect(text).not.toContain('选多种格式时打包为一个 zip');

    // 取消勾选全部格式时禁用确认导出按钮；重新勾选后恢复并触发导出
    const excelCheckbox = [...(popover?.querySelectorAll<HTMLLabelElement>('label.el-checkbox') ?? [])].find(label =>
      label.textContent?.includes('Excel')
    );
    const confirmBtn = [...(popover?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      button => button.textContent?.trim() === '导出'
    );
    await vi.waitFor(() => expect(confirmBtn?.disabled).toBe(false));
    excelCheckbox?.click();
    await vi.waitFor(() => expect(confirmBtn?.disabled).toBe(true));
    excelCheckbox?.click();
    await vi.waitFor(() => expect(confirmBtn?.disabled).toBe(false));

    confirmBtn?.click();
    expect(runExport).toHaveBeenCalledWith(['excel']);
  });

  it('固定操作列保持统一文案「定位」，定位行高亮显示；数值列千分位整理且仅被整理值带原值提示', async () => {
    const firstRow: ResultRecord = { guid: VALID_GUID, dlmc: '水田', tbmj: 17568.40125, bz: -9999 };
    const missingGuidRow: ResultRecord = { dlmc: '旱地', tbmj: 155.19, bz: '' };
    const { wrapper, located } = mountPanel('query', true, false, [firstRow, missingGuidRow], undefined, VALID_GUID);
    await vi.waitFor(() =>
      expect(wrapper.findAll('button').filter(button => button.text() === '定位')).toHaveLength(2)
    );
    const locateButtons = wrapper.findAll('button').filter(button => button.text() === '定位');
    expect(locateButtons).toHaveLength(2);
    expect(locateButtons[0]?.attributes('disabled')).toBeUndefined();
    expect(locateButtons[1]?.attributes('disabled')).toBeDefined();

    // 当前定位行应用高亮类，第二行不高亮
    const bodyRows = wrapper.findAll('.el-table__body tbody tr');
    expect(bodyRows[0]?.classes().some(name => name.includes('locatedRow'))).toBe(true);
    expect(bodyRows[1]?.classes().some(name => name.includes('locatedRow'))).toBe(false);

    // 17568.40125 被整理为 17,568.4013 并带原值提示；155.19 未被整理不附带原值标记
    const formatted = wrapper.findAll('[data-raw-value]');
    expect(formatted).toHaveLength(1);
    expect(formatted[0]?.text()).toBe('17,568.4013');
    expect(formatted[0]?.attributes('data-raw-value')).toBe('17568.40125');
    expect(wrapper.find('.el-table__body').text()).toContain('155.19');

    await locateButtons[0]?.trigger('click');
    expect(located).toStrictEqual([firstRow]);

    // -9999 占位值不原样渲染到表格单元格里
    expect(wrapper.find('.el-table__body').text()).not.toContain('-9999');
  });

  it('列设置：默认显示全部字段，支持快捷筛选（重要/已启用/已命名）、单列勾选与全选/反选', async () => {
    const { wrapper } = mountPanel('query', true, false, [
      { guid: VALID_GUID, dlmc: '水田', tbmj: 10, bz: '甲', wybm: 'W1' }
    ]);
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th .cell').map(el => el.text())).toStrictEqual([
        '地类名称',
        '图斑面积',
        '备注',
        'wybm',
        '操作'
      ])
    );

    await wrapper.get('button[aria-label="列设置"]').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[data-column-filter-popover]')).not.toBeNull());
    const popover = document.querySelector<HTMLElement>('[data-column-filter-popover]');
    expect(popover?.querySelector('[data-column-filter-count]')?.textContent).toBe('4 / 4');

    // 快捷筛选：重要字段（仅地类名称）
    popover?.querySelector<HTMLButtonElement>('[data-column-preset="important"]')?.click();
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th .cell').map(el => el.text())).toStrictEqual(['地类名称', '操作'])
    );

    // 反选：切到其余 3 列
    const invertBtn = [...(popover?.querySelectorAll<HTMLButtonElement>('[data-column-filter-actions] button') ?? [])].find(
      button => button.textContent === '反选'
    );
    invertBtn?.click();
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th .cell').map(el => el.text())).toStrictEqual([
        '图斑面积',
        '备注',
        'wybm',
        '操作'
      ])
    );

    // 快捷筛选：已启用字段
    popover?.querySelector<HTMLButtonElement>('[data-column-preset="enabled"]')?.click();
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th .cell').map(el => el.text())).toStrictEqual([
        '地类名称',
        '图斑面积',
        '操作'
      ])
    );

    // 勾选“备注”单列：追加到表格
    const bzLabel = [...(popover?.querySelectorAll<HTMLLabelElement>('label.el-checkbox') ?? [])].find(label =>
      label.textContent?.includes('备注')
    );
    bzLabel?.click();
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th .cell').map(el => el.text())).toStrictEqual([
        '地类名称',
        '图斑面积',
        '备注',
        '操作'
      ])
    );

    // 全选：恢复全部 4 列
    const selectAllBtn = [
      ...(popover?.querySelectorAll<HTMLButtonElement>('[data-column-filter-actions] button') ?? [])
    ].find(button => button.textContent === '全选');
    selectAllBtn?.click();
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th .cell').map(el => el.text())).toStrictEqual([
        '地类名称',
        '图斑面积',
        '备注',
        'wybm',
        '操作'
      ])
    );
  });

  it('列设置跨空结果/大小写列定义切换时保持选中列，不误报“已隐藏全部列”', async () => {
    const run = makeRun('query');
    const dynamicColumns = shallowRef([
      { prop: 'DLMC', label: '地类名称', important: true, enabled: true, named: true },
      { prop: 'TBMJ', label: '图斑面积', important: false, enabled: true, named: true }
    ]);
    const dynamicRows = shallowRef<readonly ResultRecord[]>([]);
    const result: QueryResults = {
      runs: shallowRef([run]),
      active: computed(() => run),
      columns: computed(() => dynamicColumns.value),
      page: computed(() => ({ total: dynamicRows.value.length, pageNum: 1, pages: dynamicRows.value.length ? 1 : 0, list: [...dynamicRows.value] })),
      total: computed(() => dynamicRows.value.length),
      pageNum: ref(1),
      initialLoading: computed(() => false),
      refreshing: computed(() => false),
      spatialLoading: computed(() => false),
      submitting: computed(() => false),
      isError: ref(false),
      drawn: shallowRef(null),
      revision: ref(1),
      cancelRevision: ref(0),
      submit: () => undefined,
      cancel: () => false,
      clear: () => undefined,
      drop: () => undefined,
      reorder: () => undefined,
      setActive: () => undefined,
      setPage: () => undefined,
      refresh: async () => undefined,
      deriveGroup: () => ({ sources: {}, layers: [] })
    };
    const exporter: QueryExport = {
      exporting: ref(false),
      blocked: computed(() => null),
      formats: shallowRef(['excel']),
      run: async () => false
    };
    const Host = defineComponent({
      setup() {
        provideMap({ groups: [], camera: CAMERA });
        return () => <QueryResultPanel result={result} exporter={exporter} view="expanded" />;
      }
    });
    const wrapper = mount(Host, { attachTo: document.body });

    // 空结果（大写 prop）时取消勾选“图斑面积”
    await wrapper.get('button[aria-label="列设置"]').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[data-column-filter-popover]')).not.toBeNull());
    const tbmjLabel = [...document.querySelectorAll<HTMLLabelElement>('[data-column-filter-popover] label.el-checkbox')].find(
      label => label.textContent?.includes('图斑面积')
    );
    tbmjLabel?.click();
    await vi.waitFor(() => expect(wrapper.text()).toContain('没有符合条件的数据'));
    expect(wrapper.text()).not.toContain('已隐藏全部列');

    // 再查出数据（小写 prop）后，地类名称列与数据行正常显示
    dynamicColumns.value = [
      { prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true },
      { prop: 'tbmj', label: '图斑面积', important: false, enabled: true, named: true }
    ];
    dynamicRows.value = [{ guid: VALID_GUID, dlmc: '水田', tbmj: 12.5 }];
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th .cell').map(el => el.text())).toStrictEqual(['地类名称', '操作'])
    );
    expect(wrapper.find('.el-table__body').text()).toContain('水田');
    expect(wrapper.text()).not.toContain('已隐藏全部列');
  });

  it('三视图切换：统计图表与自定义统计隐藏列设置与分页，未添加属性条件展示切换引导', async () => {
    const run = makeRun('query');
    const overviewState = shallowRef<StatViewState>({ kind: 'no-conditions' });
    const customState = shallowRef<StatViewState>({ kind: 'error' });
    const overviewCollapsed = ref(false);
    const methods = ref<readonly StatMethod[]>(['sum', 'avg']);
    const indicator = ref<StatIndicatorCode>('TBMJ');
    const chartType = ref<CustomChartType>('bar');
    const landuseLevel = ref<LanduseStatLevel>('primary');
    const retried = vi.fn<() => void>();

    const stats: ResultStatistics = {
      isLanduse: computed(() => true),
      supportsArea: computed(() => true),
      overviewFields: computed(() => [
        { code: 'GDPDJB', name: '耕地坡度级别', fieldType: 'Char', selectable: true, dict: 'd1' }
      ]),
      overviewDimension: computed(() => 'GDPDJB'),
      selectableFields: computed(() => [
        { code: 'GDPDJB', name: '耕地坡度级别', fieldType: 'Char', selectable: true, dict: 'd1' }
      ]),
      indicators: computed(() => [
        { code: 'TBMJ', name: '图斑面积', unit: '公顷', label: '图斑面积（TBMJ）· 公顷' },
        { code: 'COUNT', name: '图斑数量', unit: '个', label: '图斑数量（COUNT）· 个' }
      ]),
      landuseLevel: computed(() => landuseLevel.value),
      dimension: computed(() => 'GDPDJB'),
      indicator: computed(() => indicator.value),
      methods: computed(() => methods.value),
      appliedMethods: computed(() => methods.value),
      chartType: computed(() => chartType.value),
      topN: computed(() => '15'),
      customRegionScope: computed((): CustomRegionScope => ({
        kind: 'selectable',
        baseCode: '320000',
        baseName: '江苏省',
        levelMode: 'two-level',
        options: [],
        cityCodes: new Set(),
        districtCodes: new Set(),
        allowedCodes: new Set(),
        codeToName: new Map(),
        placeholder: '全部（江苏省）'
      })),
      customRegions: computed(() => []),
      isMultiRegionDraft: computed(() => false),
      selectedSeries: computed(() => null),
      canResetCustom: computed(() => false),
      overviewCollapsed,
      overviewState: computed(() => overviewState.value),
      overviewFetching: computed(() => false),
      overviewRunId: computed(() => 0),
      customState: computed(() => customState.value),
      customFetching: computed(() => false),
      customRunId: computed(() => 1),
      exportingReport: ref(false),
      setLanduseLevel: value => {
        landuseLevel.value = value;
      },
      setOverviewDimension: () => undefined,
      setDimension: () => undefined,
      setIndicator: value => {
        indicator.value = value;
      },
      toggleMethod: () => undefined,
      setChartType: value => {
        chartType.value = value;
      },
      setTopN: () => undefined,
      setCustomRegions: () => undefined,
      setSelectedSeries: () => undefined,
      startCustomStat: () => undefined,
      cancelCustomStat: () => undefined,
      cancelOverviewStat: () => true,
      resetCustom: () => undefined,
      setOverviewCollapsed: value => {
        overviewCollapsed.value = value;
      },
      retry: retried,
      exportReport: async () => true
    };

    const result: QueryResults = {
      runs: shallowRef([run]),
      active: computed(() => run),
      columns: computed(() => [{ prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true }]),
      page: computed(() => ({ total: 1, pageNum: 1, pages: 1, list: [{ guid: VALID_GUID, dlmc: '水田' }] })),
      total: computed(() => 1),
      pageNum: ref(1),
      initialLoading: computed(() => false),
      refreshing: computed(() => false),
      spatialLoading: computed(() => false),
      submitting: computed(() => false),
      isError: ref(false),
      drawn: shallowRef(null),
      revision: ref(1),
      cancelRevision: ref(0),
      submit: () => undefined,
      cancel: () => false,
      clear: () => undefined,
      drop: () => undefined,
      reorder: () => undefined,
      setActive: () => undefined,
      setPage: () => undefined,
      refresh: async () => undefined,
      deriveGroup: () => ({ sources: {}, layers: [] })
    };
    const exporter: QueryExport = {
      exporting: ref(false),
      blocked: computed(() => null),
      formats: shallowRef(['excel']),
      run: async () => false
    };
    const Host = defineComponent({
      setup() {
        provideMap({ groups: [], camera: CAMERA });
        return () => <QueryResultPanel result={result} exporter={exporter} view="expanded" stats={stats} />;
      }
    });
    const wrapper = mount(Host, { attachTo: document.body });

    // 默认在属性表格：列设置、导出按钮与分页均存在；顶栏一次结果视图与独立「自定义统计」文字按钮清晰分隔
    expect(wrapper.find('button[aria-label="列设置"]').exists()).toBe(true);
    expect(wrapper.find('button[aria-label="导出"]').exists()).toBe(true);
    expect(wrapper.find('footer').exists()).toBe(true);
    expect(wrapper.findAll('label.el-radio-button').map(el => el.text())).toStrictEqual(['属性表格', '统计图表']);
    const customToggle = wrapper.get('button[data-view-mode="custom"]');
    expect(customToggle.text()).toBe('自定义统计');
    expect(customToggle.find('svg').exists()).toBe(false);

    // 切到统计图表：隐藏列设置、顶栏导出与分页，未加属性条件空态支持一键切回属性表格
    const chartRadio = wrapper.findAll('label.el-radio-button').find(el => el.text() === '统计图表');
    await chartRadio?.trigger('click');
    expect(wrapper.find('button[aria-label="列设置"]').exists()).toBe(false);
    expect(wrapper.find('button[aria-label="导出"]').exists()).toBe(false);
    expect(wrapper.find('footer').exists()).toBe(false);
    expect(wrapper.text()).toContain('请先添加属性筛选条件后再查看统计图表');

    const backBtn = wrapper.findAll('button').find(btn => btn.text() === '切到属性表格');
    await backBtn?.trigger('click');
    expect(wrapper.find('button[aria-label="列设置"]').exists()).toBe(true);
    expect(wrapper.find('button[aria-label="导出"]').exists()).toBe(true);

    // 切到自定义统计：同样隐藏顶栏导出，面板高度切换至自定义统计模式，失败态可点击重新加载
    await customToggle.trigger('click');
    expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('custom');
    expect(wrapper.find('button[aria-label="导出"]').exists()).toBe(false);
    expect(wrapper.find('[data-custom-stat-toolbar]').exists()).toBe(true);
    const retryBtn = wrapper.findAll('button').find(btn => btn.text() === '重新加载');
    await retryBtn?.trigger('click');
    expect(retried).toHaveBeenCalledTimes(1);
  });

  it('提交空间范围查询时保持当前统计视图，清空结果时重置为属性表格视图', async () => {
    const attrRun = makeRun('query');
    const spatialWithConditionRun: LayerRun = {
      ...attrRun,
      request: {
        kind: 'geometry',
        layerCode: 'bgdc_dltb_2022',
        geometry: '{"type":"Polygon","coordinates":[]}',
        bounds: [118, 32, 119, 33],
        conditions: "DLBM IN ('0101')"
      },
      summary: {
        scope: { option: 'rectangle', text: '框选区域' },
        match: 'AND',
        clauses: attrRun.summary.clauses
      }
    };
    const spatialNoConditionRun: LayerRun = {
      ...spatialWithConditionRun,
      request: {
        ...spatialWithConditionRun.request,
        conditions: ''
      },
      summary: { scope: { option: 'rectangle', text: '框选区域' }, match: 'AND', clauses: [] }
    };
    const runs = shallowRef<readonly LayerRun[]>([attrRun]);
    const revision = ref(1);
    const stats: ResultStatistics = {
      isLanduse: computed(() => true),
      supportsArea: computed(() => true),
      overviewFields: computed(() => []),
      overviewDimension: computed(() => null),
      selectableFields: computed(() => []),
      indicators: computed(() => []),
      landuseLevel: computed(() => 'primary'),
      dimension: computed(() => null),
      indicator: computed(() => 'TBMJ'),
      methods: computed(() => ['sum']),
      appliedMethods: computed(() => ['sum']),
      chartType: computed(() => 'bar'),
      topN: computed(() => '15'),
      customRegionScope: computed((): CustomRegionScope => ({
        kind: 'locked',
        reason: 'spatial',
        label: '框选区域',
        tooltip: '空间范围查询暂不支持按行政区划筛选'
      })),
      customRegions: computed(() => []),
      isMultiRegionDraft: computed(() => false),
      selectedSeries: computed(() => null),
      canResetCustom: computed(() => false),
      overviewCollapsed: ref(false),
      overviewState: computed(() => ({ kind: 'loading' })),
      overviewFetching: computed(() => false),
      overviewRunId: computed(() => 0),
      customState: computed(() => ({ kind: 'idle' })),
      customFetching: computed(() => false),
      customRunId: computed(() => 0),
      exportingReport: ref(false),
      setLanduseLevel: () => undefined,
      setOverviewDimension: () => undefined,
      setDimension: () => undefined,
      setIndicator: () => undefined,
      toggleMethod: () => undefined,
      setChartType: () => undefined,
      setTopN: () => undefined,
      setCustomRegions: () => undefined,
      setSelectedSeries: () => undefined,
      startCustomStat: () => undefined,
      cancelCustomStat: () => undefined,
      cancelOverviewStat: () => true,
      resetCustom: () => undefined,
      setOverviewCollapsed: () => undefined,
      retry: () => undefined,
      exportReport: async () => true
    };
    const result: QueryResults = {
      runs,
      active: computed(() => runs.value[0] ?? null),
      columns: computed(() => [{ prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true }]),
      page: computed(() => ({ total: 1, pageNum: 1, pages: 1, list: [{ guid: VALID_GUID, dlmc: '水田' }] })),
      total: computed(() => 1),
      pageNum: ref(1),
      initialLoading: computed(() => false),
      refreshing: computed(() => false),
      spatialLoading: computed(() => false),
      submitting: computed(() => false),
      isError: ref(false),
      drawn: shallowRef(null),
      revision,
      cancelRevision: ref(0),
      submit: () => undefined,
      cancel: () => false,
      clear: () => undefined,
      drop: () => undefined,
      reorder: () => undefined,
      setActive: () => undefined,
      setPage: () => undefined,
      refresh: async () => undefined,
      deriveGroup: () => ({ sources: {}, layers: [] })
    };
    const exporter: QueryExport = {
      exporting: ref(false),
      blocked: computed(() => null),
      formats: shallowRef(['excel']),
      run: async () => false
    };
    const Host = defineComponent({
      setup() {
        provideMap({ groups: [], camera: CAMERA });
        return () => <QueryResultPanel result={result} exporter={exporter} view="expanded" stats={stats} />;
      }
    });
    const wrapper = mount(Host, { attachTo: document.body });

    // 切到统计图表后提交带分类条件的新空间范围查询：保持统计图表视图不回退
    const chartRadio = wrapper.findAll('label.el-radio-button').find(el => el.text() === '统计图表');
    await chartRadio?.trigger('click');
    expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('chart');

    runs.value = [spatialWithConditionRun];
    revision.value += 1;
    await Promise.resolve();
    expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('chart');

    // 提交无属性条件的新查询时自动回退属性表格并禁用统计图表
    runs.value = [spatialNoConditionRun];
    revision.value += 1;
    await vi.waitFor(() =>
      expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('table')
    );

    // 切到自定义统计后提交无属性条件空间查询仍保持在自定义统计；清空结果才重置为属性表格
    await wrapper.get('button[data-view-mode="custom"]').trigger('click');
    expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('custom');

    revision.value += 1;
    await Promise.resolve();
    expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('custom');

    runs.value = [];
    await vi.waitFor(() =>
      expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('table')
    );
  });

  it('无属性条件或仅含非分类条件时禁用统计图表并提示原因，切到无条件对象自动回退表格；多分类条件支持副栏下拉切维度', async () => {
    const withMultiDimsRun: LayerRun = {
      ...makeRun('query'),
      key: 'bgdc_dltb_2025',
      year: 2025,
      label: '地类图斑 2025',
      request: {
        kind: 'attribute',
        layerCode: 'bgdc_dltb_2025',
        xzqdm: '320100',
        conditions: "DLBM IN ('0101','0103') AND QSXZ IN ('10','30') AND TBMJ >= 10"
      },
      summary: {
        scope: { option: 'region', text: '南京市' },
        match: 'AND',
        clauses: [
          {
            join: '',
            field: 'DLBM',
            control: 'SELECT',
            tokens: [
              { kind: 'field', text: '地类编码', field: 'DLBM' },
              { kind: 'operator', text: '属于' },
              { kind: 'value', text: '水田、旱地' }
            ]
          },
          {
            join: '且',
            field: 'QSXZ',
            control: 'SELECT',
            tokens: [
              { kind: 'field', text: '权属性质', field: 'QSXZ' },
              { kind: 'operator', text: '属于' },
              { kind: 'value', text: '国有土地所有权、集体土地所有权' }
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
    const noCondRun: LayerRun = {
      ...makeRun('query'),
      key: 'bgdc_czcdyd_2025',
      code: 'bgdc_czcdyd',
      year: 2025,
      resourceName: '城镇村等用地',
      label: '城镇村等用地 2025',
      request: { kind: 'attribute', layerCode: 'bgdc_czcdyd_2025', xzqdm: '320100', conditions: '' },
      summary: { scope: { option: 'region', text: '南京市' }, match: 'AND', clauses: [] }
    };
    const nonGroupableRun: LayerRun = {
      ...noCondRun,
      key: 'bgdc_area_2025',
      label: '面积筛选 2025',
      request: { kind: 'attribute', layerCode: 'bgdc_area_2025', xzqdm: '320100', conditions: 'TBMJ >= 10' },
      summary: {
        scope: { option: 'region', text: '南京市' },
        match: 'AND',
        clauses: [
          {
            join: '',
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

    const runs = shallowRef<readonly LayerRun[]>([withMultiDimsRun, noCondRun, nonGroupableRun]);
    const activeKey = ref(noCondRun.key);
    const overviewDimension = ref<string>('DLBM');
    const overviewFields = shallowRef([
      { code: 'DLBM', name: '地类编码', fieldType: 'Char', selectable: true, dict: 'd1' },
      { code: 'QSXZ', name: '权属性质', fieldType: 'Char', selectable: true, dict: 'd2' }
    ]);
    const setOverviewDimension = vi.fn<(code: string) => void>(code => {
      overviewDimension.value = code;
    });
    const stats: ResultStatistics = {
      isLanduse: computed(() => true),
      supportsArea: computed(() => true),
      overviewFields: computed(() => overviewFields.value),
      overviewDimension: computed(() => overviewDimension.value),
      selectableFields: computed(() => overviewFields.value),
      indicators: computed(() => []),
      landuseLevel: computed(() => 'primary'),
      dimension: computed(() => null),
      indicator: computed(() => 'TBMJ'),
      methods: computed(() => ['sum']),
      appliedMethods: computed(() => ['sum']),
      chartType: computed(() => 'bar'),
      topN: computed(() => '15'),
      customRegionScope: computed((): CustomRegionScope => ({
        kind: 'locked',
        reason: 'leaf',
        label: '南京市',
        tooltip: ''
      })),
      customRegions: computed(() => []),
      isMultiRegionDraft: computed(() => false),
      selectedSeries: computed(() => null),
      canResetCustom: computed(() => false),
      overviewCollapsed: ref(false),
      overviewState: computed(() => ({
        kind: 'empty',
        data: {
          layerCode: 'bgdc_dltb_2025',
          property: 'BGDC_DLTB',
          year: 2025,
          xzqdm: '320100',
          dimension: overviewDimension.value,
          dimensionName: overviewDimension.value === 'DLBM' ? '地类编码' : '权属性质',
          indicator: 'TBMJ',
          indicatorName: '图斑面积',
          unit: '公顷',
          categoryCount: 0,
          totalCount: 0,
          totalSum: 0,
          avgPerCategory: 0,
          maxName: null,
          maxSum: null,
          maxRatio: null,
          minName: null,
          minSum: null,
          minRatio: null,
          overview: '',
          items: []
        }
      })),
      overviewFetching: computed(() => false),
      overviewRunId: computed(() => 0),
      customState: computed(() => ({ kind: 'idle' })),
      customFetching: computed(() => false),
      customRunId: computed(() => 0),
      exportingReport: ref(false),
      setLanduseLevel: () => undefined,
      setOverviewDimension,
      setDimension: () => undefined,
      setIndicator: () => undefined,
      toggleMethod: () => undefined,
      setChartType: () => undefined,
      setTopN: () => undefined,
      setCustomRegions: () => undefined,
      setSelectedSeries: () => undefined,
      startCustomStat: () => undefined,
      cancelCustomStat: () => undefined,
      cancelOverviewStat: () => true,
      resetCustom: () => undefined,
      setOverviewCollapsed: () => undefined,
      retry: () => undefined,
      exportReport: async () => false
    };
    const result: QueryResults = {
      runs,
      active: computed(() => runs.value.find(item => item.key === activeKey.value) ?? null),
      columns: computed(() => [{ prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true }]),
      page: computed(() => ({ total: 1, pageNum: 1, pages: 1, list: [{ guid: VALID_GUID, dlmc: '水田' }] })),
      total: computed(() => 1),
      pageNum: ref(1),
      initialLoading: computed(() => false),
      refreshing: computed(() => false),
      spatialLoading: computed(() => false),
      submitting: computed(() => false),
      isError: ref(false),
      drawn: shallowRef(null),
      revision: ref(1),
      cancelRevision: ref(0),
      submit: () => undefined,
      cancel: () => false,
      clear: () => undefined,
      drop: () => undefined,
      reorder: () => undefined,
      setActive: key => {
        activeKey.value = key;
      },
      setPage: () => undefined,
      refresh: async () => undefined,
      deriveGroup: () => ({ sources: {}, layers: [] })
    };
    const exporter: QueryExport = {
      exporting: ref(false),
      blocked: computed(() => null),
      formats: shallowRef(['excel']),
      run: async () => false
    };
    const Host = defineComponent({
      setup() {
        provideMap({ groups: [], camera: CAMERA });
        return () => (
          <QueryResultPanel
            result={result}
            exporter={exporter}
            stats={stats}
            view="expanded"
            onSelect={(key: string) => (activeKey.value = key)}
          />
        );
      }
    });
    const wrapper = mount(Host, { global: { stubs: { transition: false } }, attachTo: document.body });

    const findChartTip = () =>
      wrapper
        .findAllComponents(ElTooltip)
        .find(tip => tip.text().includes('统计图表'));
    const chartRadio = () =>
      wrapper.findAll('label.el-radio-button').find(el => el.text() === '统计图表');

    // 场景 1：无属性条件对象 -> 禁用统计图表并配置清晰原因提示，自定义统计仍可用
    expect(chartRadio()?.classes()).toContain('is-disabled');
    expect(findChartTip()?.props('disabled')).toBe(false);
    expect(findChartTip()?.props('content')).toBe('请先添加至少一项属性条件后查看统计图表');
    await chartRadio()?.trigger('click');
    expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('table');
    expect(wrapper.get('button[data-view-mode="custom"]').attributes('disabled')).toBeUndefined();

    // 场景 2：仅含非分类条件（面积区间）-> 同样禁用并提示不含可分组维度
    activeKey.value = nonGroupableRun.key;
    await Promise.resolve();
    expect(chartRadio()?.classes()).toContain('is-disabled');
    expect(findChartTip()?.props('content')).toBe('当前属性条件不含可分组维度');

    // 场景 3：切到带 2 个分类条件 + 1 个面积条件的对象 -> 统计图表解锁，副栏右侧显示紧凑维度下拉
    activeKey.value = withMultiDimsRun.key;
    await Promise.resolve();
    expect(chartRadio()?.classes()).not.toContain('is-disabled');
    expect(findChartTip()?.props('disabled')).toBe(true);

    await chartRadio()?.trigger('click');
    expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('chart');
    expect(wrapper.get('[data-overview-dim-current]').text()).toBe('地类编码');
    expect(wrapper.get('[data-overview-dim-pill]').text()).toBe('1/2');

    // 展开副栏维度下拉：极简标题「切换维度」，列表项展示「中文名 (字段代码)」，无多余灰字/勾号/底部说明区
    await wrapper.get('[data-overview-dim-trigger]').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[data-overview-dim-popover]')).not.toBeNull());
    const popover = document.querySelector<HTMLElement>('[data-overview-dim-popover]');
    expect(popover?.textContent).toContain('切换维度');
    expect(popover?.textContent).not.toContain('个可选');
    expect(popover?.textContent).not.toContain('水田、旱地');
    expect(popover?.textContent).not.toContain('国有土地所有权');
    expect(popover?.textContent).not.toContain('不支持分组统计');
    expect(popover?.querySelectorAll('[role="option"] svg')).toHaveLength(0);
    expect(popover?.querySelector('[data-overview-dim-option="DLBM"]')?.textContent?.trim()).toBe('地类编码 (DLBM)');
    expect(popover?.querySelector('[data-overview-dim-option="QSXZ"]')?.textContent?.trim()).toBe('权属性质 (QSXZ)');
    expect(popover?.querySelector('[data-overview-dim-option="DLBM"]')?.getAttribute('aria-selected')).toBe('true');

    // 点击切到「权属性质」维度
    popover?.querySelector<HTMLButtonElement>('[data-overview-dim-option="QSXZ"]')?.click();
    await vi.waitFor(() => expect(setOverviewDimension).toHaveBeenCalledWith('QSXZ'));
    expect(wrapper.get('[data-overview-dim-current]').text()).toBe('权属性质');
    expect(wrapper.get('[data-overview-dim-pill]').text()).toBe('2/2');

    // 处于统计图表态时切回无属性条件对象页签：自动回退至属性表格并置灰统计图表
    await wrapper.get(`[data-object-tab="${noCondRun.key}"]`).trigger('click');
    await vi.waitFor(() =>
      expect(wrapper.get('[data-query-result]').attributes('data-display-mode')).toBe('table')
    );
    expect(chartRadio()?.classes()).toContain('is-disabled');
    expect(wrapper.find('[data-overview-dim-select]').exists()).toBe(false);

    // 单维度场景：渲染极简只读芯片（仅显示维度名，不含“单维度”灰标签）
    overviewFields.value = [{ code: 'DLBM', name: '地类编码', fieldType: 'Char', selectable: true, dict: 'd1' }];
    activeKey.value = withMultiDimsRun.key;
    await Promise.resolve();
    await chartRadio()?.trigger('click');
    expect(wrapper.find('[data-overview-dim-single]').exists()).toBe(true);
    expect(wrapper.find('[data-overview-dim-trigger]').exists()).toBe(false);
    expect(wrapper.get('[data-overview-dim-single]').text().trim()).toBe('地类编码');
  });

  it('表格列头自定义排序同步重排渲染行并通过 orderedRows 通知外部详情翻页顺序，收起展开后保留排序箭头，翻页或重查时自动重置排序', async () => {
    const run = makeRun('query');
    const pageNum = ref(1);
    const revision = ref(1);
    const view = ref<'collapsed' | 'expanded' | 'maximized'>('expanded');
    const rows: readonly ResultRecord[] = [
      { guid: 'g1', dlmc: '林地', tbmj: 120 },
      { guid: 'g2', dlmc: '未填写', tbmj: -9999 },
      { guid: 'g3', dlmc: '水田', tbmj: 15 }
    ];
    const emittedOrders: (readonly (string | undefined)[])[] = [];
    const result: QueryResults = {
      runs: shallowRef([run]),
      active: computed(() => run),
      columns: computed(() => [
        { prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true },
        { prop: 'tbmj', label: '图斑面积', important: false, enabled: true, named: true, numeric: true }
      ]),
      page: computed(() => ({ total: 3, pageNum: pageNum.value, pages: 2, list: [...rows] })),
      total: computed(() => 3),
      pageNum,
      initialLoading: computed(() => false),
      refreshing: computed(() => false),
      spatialLoading: computed(() => false),
      submitting: computed(() => false),
      isError: ref(false),
      drawn: shallowRef(null),
      revision,
      cancelRevision: ref(0),
      submit: () => undefined,
      cancel: () => false,
      clear: () => undefined,
      drop: () => undefined,
      reorder: () => undefined,
      setActive: () => undefined,
      setPage: () => undefined,
      refresh: async () => undefined,
      deriveGroup: () => ({ sources: {}, layers: [] })
    };
    const exporter: QueryExport = {
      exporting: ref(false),
      blocked: computed(() => null),
      formats: shallowRef(['excel']),
      run: async () => false
    };
    const Host = defineComponent({
      setup() {
        provideMap({ groups: [], camera: CAMERA });
        return () => (
          <QueryResultPanel
            result={result}
            exporter={exporter}
            view={view.value}
            onOrderedRows={(ordered: readonly ResultRecord[]) =>
              emittedOrders.push(ordered.map(item => (typeof item.guid === 'string' ? item.guid : undefined)))
            }
          />
        );
      }
    });
    // 弹框的开关跟着 Element 过渡的钩子，关闭默认过渡替身以验证 Esc 关闭列设置
    const wrapper = mount(Host, { global: { stubs: { transition: false } }, attachTo: document.body });
    expect(emittedOrders.at(-1)).toStrictEqual(['g1', 'g2', 'g3']);

    // 触发按 tbmj 升序排序：15 -> 120 -> -9999（空占位始终在最后）
    const table = wrapper.findComponent(ElTable);
    table.vm.$emit('sort-change', { prop: 'tbmj', order: 'ascending' });
    await vi.waitFor(() => expect(emittedOrders.at(-1)).toStrictEqual(['g3', 'g1', 'g2']));

    // 收起再展开重新挂载表格：保持数据顺序并恢复列头排序箭头（defaultSort）
    view.value = 'collapsed';
    await vi.waitFor(() => expect(wrapper.findComponent(ElTable).exists()).toBe(false));
    view.value = 'expanded';
    await vi.waitFor(() => expect(wrapper.findComponent(ElTable).exists()).toBe(true));
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th').some(th => th.classes().includes('ascending'))).toBe(true)
    );
    expect(emittedOrders.at(-1)).toStrictEqual(['g3', 'g1', 'g2']);

    // 在列设置中隐藏当前排序列 tbmj：同步清除排序并恢复原始行序
    await wrapper.get('button[aria-label="列设置"]').trigger('click');
    await vi.waitFor(() =>
      expect(wrapper.get('button[aria-label="列设置"]').attributes('aria-expanded')).toBe('true')
    );
    const checkboxes = [
      ...document.querySelectorAll<HTMLLabelElement>('[data-column-filter-popover] label.el-checkbox')
    ];
    const tbmjLabel = checkboxes.find(label => label.textContent?.includes('图斑面积'));
    tbmjLabel?.click();
    await vi.waitFor(() => expect(emittedOrders.at(-1)).toStrictEqual(['g1', 'g2', 'g3']));

    // 列设置浮层打开时按 Esc：消费事件（preventDefault）并关闭列设置浮层
    const colEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(colEsc);
    expect(colEsc.defaultPrevented).toBe(true);
    await vi.waitFor(() =>
      expect(wrapper.get('button[aria-label="列设置"]').attributes('aria-expanded')).toBe('false')
    );

    // 恢复列并重新排序，翻页时清空排序并恢复原始行序
    tbmjLabel?.click();
    await vi.waitFor(() =>
      expect(wrapper.findAll('.el-table__header th .cell').map(el => el.text())).toContain('图斑面积')
    );
    wrapper.findComponent(ElTable).vm.$emit('sort-change', { prop: 'tbmj', order: 'ascending' });
    await vi.waitFor(() => expect(emittedOrders.at(-1)).toStrictEqual(['g3', 'g1', 'g2']));
    pageNum.value = 2;
    await vi.waitFor(() => expect(emittedOrders.at(-1)).toStrictEqual(['g1', 'g2', 'g3']));
  });

  it('点击全屏与还原按钮时立即关闭已显示或待显示的提示，不留下 Tooltip 残影', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper, view } = mountPanel('query');

      // 场景 1：悬停超过 showAfter 后提示已打开，点击切换全屏应立即收起
      const maxBtn = () => wrapper.get('button[aria-label="最大化查询结果"]');
      await maxBtn().trigger('mouseenter');
      vi.advanceTimersByTime(250);
      await vi.waitFor(() => {
        expect(visibleTooltips().map(el => el.textContent?.trim())).toContain('全屏');
      });

      await maxBtn().trigger('mousedown');
      await maxBtn().trigger('click');
      expect(view.value).toBe('maximized');
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      expect(visibleTooltips()).toHaveLength(0);

      // 场景 2：悬停未满 200ms 时点击还原，已排队的延迟定时器也被取消，不会滞后弹出残影
      const restoreBtn = wrapper.get('button[aria-label="还原查询结果"]');
      await restoreBtn.trigger('mouseenter');
      vi.advanceTimersByTime(100);
      await restoreBtn.trigger('mousedown');
      await restoreBtn.trigger('click');
      expect(view.value).toBe('expanded');
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      expect(visibleTooltips()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('属性表格加载态采用统一进度 Loading 面板（无骨架屏），支持取消与完成过渡，统计图表顶栏「下载 PNG」为纯图标按钮', async () => {
    vi.useFakeTimers();
    try {
      const run = makeRun('query');
      const initialLoading = ref(true);
      const submitting = ref(true);
      const pageData = shallowRef<{ total: number; pageNum: number; pages: number; list: ResultRecord[] } | undefined>(
        undefined
      );
      const canceled = vi.fn<() => void>();
      const result: QueryResults = {
        runs: shallowRef([run]),
        active: computed(() => run),
        columns: computed(() => [{ prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true }]),
        page: computed(() => pageData.value),
        total: computed(() => pageData.value?.total ?? 0),
        pageNum: ref(1),
        initialLoading: computed(() => initialLoading.value),
        refreshing: computed(() => false),
        spatialLoading: computed(() => false),
        submitting: computed(() => submitting.value),
        isError: ref(false),
        drawn: shallowRef(null),
        revision: ref(1),
        cancelRevision: ref(0),
        submit: () => undefined,
        cancel: () => true,
        clear: () => undefined,
        drop: () => undefined,
        reorder: () => undefined,
        setActive: () => undefined,
        setPage: () => undefined,
        refresh: async () => undefined,
        deriveGroup: () => ({ sources: {}, layers: [] })
      };
      const exporter: QueryExport = {
        exporting: ref(false),
        blocked: computed(() => null),
        formats: shallowRef(['excel']),
        run: async () => false
      };
      const stats: ResultStatistics = {
        isLanduse: computed(() => true),
        supportsArea: computed(() => true),
        overviewFields: computed(() => []),
        overviewDimension: computed(() => null),
        selectableFields: computed(() => []),
        indicators: computed(() => []),
        landuseLevel: computed(() => 'primary'),
        dimension: computed(() => null),
        indicator: computed(() => 'TBMJ'),
        methods: computed(() => ['sum']),
        appliedMethods: computed(() => ['sum']),
        chartType: computed(() => 'bar'),
        topN: computed(() => '15'),
        customRegionScope: computed((): CustomRegionScope => ({
          kind: 'locked',
          reason: 'leaf',
          label: '江苏省',
          tooltip: ''
        })),
        customRegions: computed(() => []),
        isMultiRegionDraft: computed(() => false),
        selectedSeries: computed(() => null),
        canResetCustom: computed(() => false),
        overviewCollapsed: ref(false),
        overviewState: computed(() => ({ kind: 'loading' })),
        overviewFetching: computed(() => false),
        overviewRunId: computed(() => 0),
        customState: computed(() => ({ kind: 'idle' })),
        customFetching: computed(() => false),
        customRunId: computed(() => 0),
        exportingReport: ref(false),
        setLanduseLevel: () => undefined,
        setOverviewDimension: () => undefined,
        setDimension: () => undefined,
        setIndicator: () => undefined,
        toggleMethod: () => undefined,
        setChartType: () => undefined,
        setTopN: () => undefined,
        setCustomRegions: () => undefined,
        setSelectedSeries: () => undefined,
        startCustomStat: () => undefined,
        cancelCustomStat: () => false,
        cancelOverviewStat: () => false,
        resetCustom: () => undefined,
        setOverviewCollapsed: () => undefined,
        retry: () => undefined,
        exportReport: async () => false
      };
      const Host = defineComponent({
        setup() {
          provideMap({ groups: [], camera: CAMERA });
          return () => (
            <QueryResultPanel
              result={result}
              exporter={exporter}
              stats={stats}
              view="expanded"
              onCancel={canceled}
            />
          );
        }
      });
      const wrapper = mount(Host, { attachTo: document.body });
      await Promise.resolve();

      // 首次查询显示表格专属三步进度 Loading 面板，不渲染骨架屏且隐藏底部分页
      expect(wrapper.find('.el-skeleton').exists()).toBe(false);
      expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('starting');
      expect(wrapper.get('[data-loading-title]').text()).toBe('开始查询');
      expect(wrapper.get('[role="list"]').attributes('aria-label')).toBe('查询进度');
      expect(wrapper.get('[data-timeline-step="1"]').text()).toContain('解析条件');
      expect(wrapper.get('[data-timeline-step="2"]').text()).toContain('检索数据');
      expect(wrapper.get('[data-timeline-step="3"]').text()).toContain('加载表格');
      expect(wrapper.find('.el-pagination').exists()).toBe(false);

      vi.advanceTimersByTime(220);
      await Promise.resolve();
      expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('loading');
      expect(wrapper.get('[data-loading-title]').text()).toBe('正在加载属性数据');

      // 点击取消按钮触发 cancel 事件并立即关闭 Loading
      await wrapper.get('[data-stat-loading-cancel]').trigger('click');
      expect(canceled).toHaveBeenCalledTimes(1);

      // 再次进入加载并完成：展示完成打勾态后淡出显示属性表格与分页
      initialLoading.value = false;
      submitting.value = false;
      await Promise.resolve();
      initialLoading.value = true;
      submitting.value = true;
      await Promise.resolve();
      vi.advanceTimersByTime(220);
      await Promise.resolve();
      vi.advanceTimersByTime(200);
      initialLoading.value = false;
      submitting.value = false;
      pageData.value = { total: 1, pageNum: 1, pages: 1, list: [{ guid: VALID_GUID, dlmc: '水田' }] };
      await Promise.resolve();
      vi.advanceTimersByTime(20);
      await Promise.resolve();
      expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('completing');
      expect(wrapper.get('[data-loading-title]').text()).toBe('查询完成');

      vi.advanceTimersByTime(650);
      await Promise.resolve();
      expect(wrapper.find('[data-stat-loading]').exists()).toBe(false);
      expect(wrapper.find('.el-table').exists()).toBe(true);
      expect(wrapper.find('.el-pagination').exists()).toBe(true);

      // 切到统计图表：右上角「下载 PNG」为纯图标按钮（无内联文字），不与视图切换按钮混淆
      const chartRadio = wrapper.findAll('label.el-radio-button').find(el => el.text() === '统计图表');
      await chartRadio?.trigger('click');
      const exportPngBtn = wrapper.get('[data-stat-overview-export-png]');
      expect(exportPngBtn.text().trim()).toBe('');
      expect(exportPngBtn.attributes('aria-label')).toBe('下载 PNG');
    } finally {
      vi.useRealTimers();
    }
  });

  it('左侧面板触发 cancelRevision 取消重查时同步中止 Loading 过渡不误播完成动画；完成态内递增 revision 立即重开加载', async () => {
    vi.useFakeTimers();
    try {
      const run = makeRun('query');
      const initialLoading = ref(false);
      const submitting = ref(false);
      const revision = ref(1);
      const cancelRevision = ref(0);
      const pageData = shallowRef<{
        total: number;
        pageNum: number;
        pages: number;
        list: ResultRecord[];
      }>({ total: 1, pageNum: 1, pages: 1, list: [{ guid: VALID_GUID, dlmc: '水田' }] });
      const result: QueryResults = {
        runs: shallowRef([run]),
        active: computed(() => run),
        columns: computed(() => [{ prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true }]),
        page: computed(() => pageData.value),
        total: computed(() => pageData.value.total),
        pageNum: ref(1),
        initialLoading: computed(() => initialLoading.value),
        refreshing: computed(() => false),
        spatialLoading: computed(() => false),
        submitting: computed(() => submitting.value),
        isError: ref(false),
        drawn: shallowRef(null),
        revision,
        cancelRevision,
        submit: () => undefined,
        cancel: () => true,
        clear: () => undefined,
        drop: () => undefined,
        reorder: () => undefined,
        setActive: () => undefined,
        setPage: () => undefined,
        refresh: async () => undefined,
        deriveGroup: () => ({ sources: {}, layers: [] })
      };
      const exporter: QueryExport = {
        exporting: ref(false),
        blocked: computed(() => null),
        formats: shallowRef(['excel']),
        run: async () => false
      };
      const Host = defineComponent({
        setup() {
          provideMap({ groups: [], camera: CAMERA });
          return () => <QueryResultPanel result={result} exporter={exporter} view="expanded" />;
        }
      });
      const wrapper = mount(Host, { attachTo: document.body });
      await Promise.resolve();

      // 已有结果后重查进入 loading，模拟左侧面板「取消查询」：先递增 cancelRevision 再回滚 submitting
      submitting.value = true;
      revision.value += 1;
      await Promise.resolve();
      vi.advanceTimersByTime(220);
      await Promise.resolve();
      expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('loading');

      cancelRevision.value += 1;
      submitting.value = false;
      await Promise.resolve();
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      expect(wrapper.find('[data-stat-loading]').exists()).toBe(false);
      expect(wrapper.find('.el-table').exists()).toBe(true);

      // 正常完成进入 completing 阶段后，在淡出窗口内再次提交（revision 递增）：立刻切回 starting，不闪回旧表格
      submitting.value = true;
      revision.value += 1;
      await Promise.resolve();
      vi.advanceTimersByTime(420);
      submitting.value = false;
      await Promise.resolve();
      vi.advanceTimersByTime(20);
      await Promise.resolve();
      expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('completing');

      submitting.value = true;
      revision.value += 1;
      await Promise.resolve();
      expect(wrapper.get('[data-stat-loading]').attributes('data-phase')).toBe('starting');
      // 旧完成淡出定时已清理：推进 200ms 仍在加载态，不会中途闪回表格
      vi.advanceTimersByTime(200);
      await Promise.resolve();
      expect(wrapper.find('[data-stat-loading]').exists()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
