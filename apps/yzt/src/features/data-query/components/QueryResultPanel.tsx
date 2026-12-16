import { ArrowDown, ArrowUp, Close, FullScreen, ScaleToOriginal, Warning } from '@element-plus/icons-vue';
import { useMapOverlay } from '@mx/map-vue';
import { MxPanel, MxTitle } from '@mx/ui';
import {
  ElButton,
  ElIcon,
  ElPagination,
  ElRadioButton,
  ElRadioGroup,
  ElTable,
  ElTableColumn,
  ElTooltip,
  vLoading
} from 'element-plus';
import { computed, defineComponent, type PropType, ref, shallowRef, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { isFeatureGuid } from '@/shared/map/feature-detail/api';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import { TableLoadError } from '@/shared/table/TableLoadError';
import { TableSkeleton } from '@/shared/table/TableSkeleton';
import type { ResultRecord } from '../api';
import {
  type ColumnFilter,
  DEFAULT_COLUMN_FILTER,
  filterResultColumns
} from '../column-filter';
import type { QueryExport } from '../composables/useQueryExport';
import { type LayerRun, type QueryResults, RESULT_PAGE_SIZE } from '../composables/useQueryResults';
import { formatResultCell, type ResultColumn } from '../resource-fields';
import { sentenceHead } from '../conditions';
import { ColumnFilterButton } from './ColumnFilterButton';
import { ConditionSentence } from './ConditionSentence';
import { ExportButton } from './ExportButton';
import { ObjectTabs } from './ObjectTabs';
import styles from './QueryResultPanel.module.scss';

/** 结果面板的大小：收起只留标题栏，最大化占满所在的列（同旧页面的收起、展开、最大化） */
export type ResultView = 'collapsed' | 'expanded' | 'maximized';

// 空值与 -9999 / -999 占位值转为空串，交给全局表格空值样式统一显示 "-"
const cellFormatter = ({ prop }: ResultColumn) => (row: ResultRecord) => formatResultCell(row[prop]);

/**
 * 查询结果（地图底部、查询面板右边）：标题是当前对象（资源名 年份），查了几个对象时是各对象的页签（带结果颜色）；
 * 后面是条数和查询时的范围和条件写成的一句话，改了还没再查时标出来。表格按资源登记的列显示，分页每页 100 条；
 * 导出当前对象，右上角能关掉
 */
export const QueryResultPanel = defineComponent({
  name: 'QueryResultPanel',
  directives: { loading: vLoading },
  props: {
    result: { type: Object as PropType<QueryResults>, required: true },
    exporter: { type: Object as PropType<QueryExport>, required: true },
    view: { type: String as PropType<ResultView>, required: true },
    /** 条件查询改了对象、范围或条件，还没再查 */
    stale: { type: Boolean, default: false },
    /** 摘要里的字段名是否能点回条件表单（智能问数和已移出列表的对象不可点） */
    focusable: { type: Boolean, default: true }
  },
  emits: {
    'update:view': (view: ResultView) => typeof view === 'string',
    /** 换了页签 */
    select: (key: string) => typeof key === 'string',
    /** 点了摘要里的条件 */
    focus: (key: string, field: string) => typeof key === 'string' && typeof field === 'string',
    /** 点击结果行操作列的定位 */
    locate: (row: ResultRecord) => typeof row === 'object',
    close: () => true
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    useMapOverlay(element, 'bottom');
    const showSkeleton = useDelayedFlag(() => props.result.initialLoading.value);
    const showMask = useDelayedFlag(() => props.result.refreshing.value);
    // 按结果对象独立保存列显示过滤状态，默认全部字段；对象被移出或清空结果时同步清理
    const columnFilters = shallowRef<ReadonlyMap<string, ColumnFilter>>(new Map());
    watch(
      () => props.result.runs.value,
      runs => {
        const alive = new Set(runs.map(item => item.key));
        const next = new Map([...columnFilters.value].filter(([key]) => alive.has(key)));
        if (next.size !== columnFilters.value.size) {
          columnFilters.value = next;
        }
      }
    );
    const currentFilter = computed((): ColumnFilter => {
      const key = props.result.active.value?.key;
      return key ? (columnFilters.value.get(key) ?? DEFAULT_COLUMN_FILTER) : DEFAULT_COLUMN_FILTER;
    });
    const visibleColumns = computed(() => filterResultColumns(props.result.columns.value, currentFilter.value));
    const updateColumnFilter = (nextFilter: ColumnFilter) => {
      const key = props.result.active.value?.key;
      if (!key) {
        return;
      }
      const next = new Map(columnFilters.value);
      next.set(key, nextFilter);
      columnFilters.value = next;
    };

    const renderEmpty = () => {
      if (showSkeleton.value) {
        return <TableSkeleton />;
      }
      if (props.result.initialLoading.value) {
        return '';
      }
      if (props.result.isError.value) {
        return <TableLoadError onRetry={() => void props.result.refresh()} />;
      }
      if (props.result.columns.value.length > 0 && visibleColumns.value.length === 0) {
        return '已隐藏全部列，请在列设置中重新勾选';
      }
      return '没有符合条件的数据';
    };

    const renderActionCell = ({ row }: { row: ResultRecord }) => {
      if (isFeatureGuid(row.guid)) {
        return (
          <ElButton link type="primary" onClick={() => emit('locate', row)}>
            定位
          </ElButton>
        );
      }
      return (
        <ElTooltip {...MAP_TOOLTIP_PROPS} content="该结果缺少要素标识，暂不支持定位" placement="left">
          <span class={styles.disabledAction}>
            <ElButton link type="primary" disabled>
              定位
            </ElButton>
          </span>
        </ElTooltip>
      );
    };

    const renderTable = () => {
      const columns = visibleColumns.value;
      const rows = columns.length === 0 && props.result.columns.value.length > 0 ? [] : (props.result.page.value?.list ?? []);
      return (
        <div class={styles.table}>
          <ElTable data={rows} height="100%" v-loading={showMask.value}>
            {{
              default: () => [
                ...columns.map(column => (
                  <ElTableColumn
                    key={column.prop}
                    prop={column.prop}
                    label={column.label}
                    minWidth={140}
                    sortable
                    showOverflowTooltip
                    formatter={cellFormatter(column)}
                  />
                )),
                columns.length > 0 && (
                  <ElTableColumn key="__actions" label="操作" width="80" align="center" fixed="right">
                    {{ default: renderActionCell }}
                  </ElTableColumn>
                )
              ],
              empty: renderEmpty
            }}
          </ElTable>
        </div>
      );
    };

    // 分页栏和表格底线隔开，上下留白相同，分页垂直居中（用户 2026-12-15）
    const renderPagination = () => (
      <div class={styles.pagination}>
        <ElPagination
          layout="total, prev, pager, next, jumper"
          total={props.result.total.value}
          pageSize={RESULT_PAGE_SIZE}
          currentPage={props.result.pageNum.value}
          onUpdate:current-page={(page: number) => props.result.setPage(page)}
        />
      </div>
    );

    // 查询时的范围和条件写成一句（之后改了表单也不变）；对象在标题里，这里从范围写起
    const renderSummary = (run: LayerRun) => {
      const { scope, clauses, match } = run.summary;
      return (
        <div class={styles.summary} data-query-summary>
          <ConditionSentence
            head={sentenceHead(scope.text, clauses, match)}
            clauses={clauses}
            inline
            focusable={props.focusable && run.source === 'query'}
            onFocus={(field: string) => emit('focus', run.key, field)}
          />
        </div>
      );
    };

    return () => {
      const { view } = props;
      const collapsed = view === 'collapsed';
      const loading = props.result.initialLoading.value;
      const run = props.result.active.value;
      const runs = props.result.runs.value;
      return (
        <div ref={element} class={[styles.root, styles[view]]} data-query-result>
          <MxPanel floating flush headerTone="muted" class={styles.panel}>
            {{
              // 标题栏：查询结果、当前对象的条数、统计图表 | 属性表格（统计图表还没做，置灰；用户 2026-12-09）
              header: () => (
                <div class={styles.header}>
                  <MxTitle level="panel">查询结果</MxTitle>
                  {/* 条数在前、过时图标在后：图标出现、消失时标题和条数都不动（用户 2026-12-09） */}
                  <span class={styles.meta}>
                    {!loading && !props.result.isError.value && (
                      <span key="count" data-query-count>
                        {props.result.total.value} 条
                      </span>
                    )}
                    {props.stale && (
                      <ElTooltip key="stale" {...MAP_TOOLTIP_PROPS} content="条件已改动，点查询更新" placement="top">
                        <span class={styles.stale} role="img" aria-label="条件已改动" tabindex={0} data-query-stale>
                          <ElIcon>
                            <Warning />
                          </ElIcon>
                        </span>
                      </ElTooltip>
                    )}
                  </span>
                  <ElRadioGroup class={styles.views} size="small" modelValue="table" aria-label="结果的展示方式">
                    <ElRadioButton value="chart" disabled>
                      统计图表
                    </ElRadioButton>
                    <ElRadioButton value="table">属性表格</ElRadioButton>
                  </ElRadioGroup>
                </div>
              ),
              // 标题栏下面：各对象的页签（带结果颜色），后面是过时标记和查询条件
              subheader: collapsed || !run ? undefined : () => (
                <div class={styles.bar}>
                  <ObjectTabs
                    class={styles.tabs}
                    label="查询结果的对象"
                    tabs={runs.map(item => ({ key: item.key, label: item.label, color: item.color }))}
                    current={run.key}
                    onSelect={(key: string) => emit('select', key)}
                  />
                  <span class={styles.summaryLabel}>查询条件：</span>
                  {renderSummary(run)}
                </div>
              ),
              // 右上角图标按钮同尺寸、同间距：列设置、导出、收起、最大化、关闭
              actions: () => (
                <div class={styles.tools}>
                  {!collapsed && (
                    <ColumnFilterButton
                      key="columns"
                      columns={props.result.columns.value}
                      filter={currentFilter.value}
                      onUpdate={updateColumnFilter}
                    />
                  )}
                  <ExportButton key="export" exporter={props.exporter} target={run?.label} stale={props.stale} />
                  <ElButton
                    key="collapse"
                    link
                    icon={collapsed ? ArrowUp : ArrowDown}
                    aria-label={collapsed ? '展开查询结果' : '收起查询结果'}
                    aria-expanded={!collapsed}
                    onClick={() => emit('update:view', collapsed ? 'expanded' : 'collapsed')}
                  />
                  {!collapsed && (
                    <ElButton
                      key="maximize"
                      link
                      icon={view === 'maximized' ? ScaleToOriginal : FullScreen}
                      aria-label={view === 'maximized' ? '还原查询结果' : '最大化查询结果'}
                      onClick={() => emit('update:view', view === 'maximized' ? 'expanded' : 'maximized')}
                    />
                  )}
                  <ElButton key="close" link icon={Close} aria-label="关闭查询结果" onClick={() => emit('close')} />
                </div>
              ),
              default: () => (collapsed ? null : renderTable()),
              footer: collapsed ? undefined : renderPagination
            }}
          </MxPanel>
        </div>
      );
    };
  }
});
