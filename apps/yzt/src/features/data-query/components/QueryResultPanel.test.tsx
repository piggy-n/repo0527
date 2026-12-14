import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, ref, shallowRef } from 'vue';
import type { ResultRecord } from '../api';
import type { QueryExport } from '../composables/useQueryExport';
import type { LayerRun, QueryResults, RunSource } from '../composables/useQueryResults';
import { QueryResultPanel } from './QueryResultPanel';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };
const VALID_GUID = '0000007508924045a3420bf70c036cbb';

function makeRun(source: RunSource): LayerRun {
  return {
    key: 'bgdc_dltb_2022',
    code: 'bgdc_dltb',
    year: 2022,
    resourceName: '地类图斑',
    source,
    label: '地类图斑 2022',
    color: '#1677FF',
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
  rows: readonly ResultRecord[] = [{ guid: VALID_GUID, dlmc: '水田', bz: -9999 }]
) {
  const run = makeRun(source);
  const focused: [string, string][] = [];
  const located: ResultRecord[] = [];
  const result: QueryResults = {
    runs: shallowRef([run]),
    active: computed(() => run),
    columns: computed(() => [
      { prop: 'dlmc', label: '地类名称', important: true, enabled: true, named: true },
      { prop: 'tbmj', label: '图斑面积', important: false, enabled: true, named: true },
      { prop: 'bz', label: '备注', important: false, enabled: false, named: true },
      { prop: 'wybm', label: 'wybm', important: false, enabled: false, named: false }
    ]),
    page: computed(() => ({ total: rows.length, pageNum: 1, pages: 1, list: [...rows] })),
    total: computed(() => rows.length),
    pageNum: ref(1),
    initialLoading: computed(() => false),
    refreshing: computed(() => false),
    spatialLoading: computed(() => false),
    isError: ref(false),
    drawn: shallowRef(null),
    revision: ref(1),
    submit: () => undefined,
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
          view="expanded"
          stale={stale}
          focusable={focusable}
          onFocus={(key: string, field: string) => focused.push([key, field])}
          onLocate={(row: ResultRecord) => located.push(row)}
        />
      );
    }
  });
  return { wrapper: mount(Host, { attachTo: document.body }), focused, located };
}

describe('QueryResultPanel 摘要跳转与导出弹框', () => {
  // jsdom 没有 scrollIntoView：对象页签把当前的滚到看得见时会调用
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn<() => void>();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('条件查询且对象仍在列表中时，字段可点击并带上对象 key 和字段代码', async () => {
    const { wrapper, focused } = mountPanel('query', true);
    const button = wrapper.get('[data-query-summary] button');
    expect(button.text()).toBe('地类编码');
    await button.trigger('click');
    expect(focused).toStrictEqual([['bgdc_dltb_2022', 'DLBM']]);
  });

  it('智能问数或对象已移出列表（focusable 为 false）时，摘要中的字段名不可点击', () => {
    const ai = mountPanel('ai', true);
    expect(ai.wrapper.find('[data-query-summary] button').exists()).toBe(false);
    expect(ai.wrapper.get('[data-query-summary]').text()).toContain('地类编码');

    const removed = mountPanel('query', false);
    expect(removed.wrapper.find('[data-query-summary] button').exists()).toBe(false);
  });

  it('导出弹框标明当前对象名称，结果过时时给出说明', async () => {
    const { wrapper } = mountPanel('query', true, true);
    await wrapper.get('button[aria-label="导出"]').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[data-export-dialog]')).not.toBeNull());
    const text = document.querySelector('[data-export-dialog]')?.textContent ?? '';
    expect(text).toContain('地类图斑 2022');
    expect(text).toContain('本次导出上次查询结果');
  });

  it('固定操作列：带合法 guid 的行可点击定位并回传行数据；缺少 guid 的行禁用定位；-9999 清洗为空串交给空值样式', async () => {
    const firstRow: ResultRecord = { guid: VALID_GUID, dlmc: '水田', bz: -9999 };
    const missingGuidRow: ResultRecord = { dlmc: '旱地', bz: '' };
    const { wrapper, located } = mountPanel('query', true, false, [firstRow, missingGuidRow]);
    await vi.waitFor(() =>
      expect(wrapper.findAll('button').filter(button => button.text() === '定位')).toHaveLength(2)
    );
    const locateButtons = wrapper.findAll('button').filter(button => button.text() === '定位');
    expect(locateButtons).toHaveLength(2);
    expect(locateButtons[0]?.attributes('disabled')).toBeUndefined();
    expect(locateButtons[1]?.attributes('disabled')).toBeDefined();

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
      isError: ref(false),
      drawn: shallowRef(null),
      revision: ref(1),
      submit: () => undefined,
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
});
