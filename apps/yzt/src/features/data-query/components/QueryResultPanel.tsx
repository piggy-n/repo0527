import { ArrowDown, ArrowUp, FullScreen, ScaleToOriginal } from '@element-plus/icons-vue';
import { useMapOverlay } from '@mx/map-vue';
import { MxPanel, MxTitle } from '@mx/ui';
import { ElButton, ElPagination, ElTable, ElTableColumn, vLoading } from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { TableLoadError } from '@/shared/table/TableLoadError';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { TableSkeleton } from '@/shared/table/TableSkeleton';
import type { ResultRecord } from '../api';
import type { QueryExport } from '../composables/useQueryExport';
import { type QueryResults, RESULT_PAGE_SIZE, type RunSummary } from '../composables/useQueryResults';
import type { ResultColumn } from '../resource-fields';
import { ExportButton } from './ExportButton';
import { SCOPE_ICONS } from './ScopeStep';
import styles from './QueryResultPanel.module.scss';

/** 结果面板的大小：收起只留标题栏，最大化占满所在的列（同旧页面的收起、展开、最大化） */
export type ResultView = 'collapsed' | 'expanded' | 'maximized';

// 面积这类数值保留几位小数；其余原样，空值交给表格的全局样式
function formatter({ prop, decimals }: ResultColumn) {
  if (decimals === undefined) {
    return undefined;
  }
  return (row: ResultRecord) => {
    const value = row[prop];
    if (typeof value === 'number') {
      return value.toFixed(decimals);
    }
    return typeof value === 'string' ? value : '';
  };
}

/**
 * 查询结果（地图底部）：标题是当前对象（资源名 年份）和条数，后面是查询时的范围和条件；改了还没再查时标出来。
 * 表格按资源登记的列显示，分页每页 100 条；导出当前对象
 */
export const QueryResultPanel = defineComponent({
  name: 'QueryResultPanel',
  directives: { loading: vLoading },
  props: {
    result: { type: Object as PropType<QueryResults>, required: true },
    exporter: { type: Object as PropType<QueryExport>, required: true },
    view: { type: String as PropType<ResultView>, required: true },
    /** 条件查询改了对象、范围或条件，还没再查 */
    stale: { type: Boolean, default: false }
  },
  emits: {
    'update:view': (view: ResultView) => typeof view === 'string',
    /** 点了摘要里的条件 */
    focus: (field: string) => typeof field === 'string'
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    useMapOverlay(element, 'bottom');
    const showSkeleton = useDelayedFlag(() => props.result.initialLoading.value);
    const showMask = useDelayedFlag(() => props.result.refreshing.value);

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
      return '没有符合条件的数据';
    };

    const renderTable = () => {
      const columns = props.result.columns.value;
      return (
        <div class={styles.table}>
          <ElTable data={props.result.page.value?.list ?? []} height="100%" v-loading={showMask.value}>
            {{
              default: () =>
                columns.map(column => (
                  <ElTableColumn
                    key={column.prop}
                    prop={column.prop}
                    label={column.label}
                    minWidth={140}
                    sortable
                    showOverflowTooltip
                    formatter={formatter(column)}
                  />
                )),
              empty: renderEmpty
            }}
          </ElTable>
        </div>
      );
    };

    const renderPagination = () => (
      <ElPagination
        layout="total, prev, pager, next, jumper"
        total={props.result.total.value}
        pageSize={RESULT_PAGE_SIZE}
        currentPage={props.result.pageNum.value}
        onUpdate:current-page={(page: number) => props.result.setPage(page)}
      />
    );

    // 查询时的范围和条件（之后改了表单也不变）
    const renderSummary = (summary: RunSummary) => (
      <div class={styles.chips} data-query-summary>
        <span class={[styles.chip, styles.scopeChip]}>
          <SvgIcon name={SCOPE_ICONS[summary.scope.option]} size={12} />
          {summary.scope.text}
        </span>
        {summary.match === 'OR' && summary.chips.length > 1 && <span class={styles.match}>任一满足</span>}
        {summary.chips.map(chip => (
          <button
            key={chip.field}
            type="button"
            class={styles.chip}
            title={`${chip.label}：${chip.text}`}
            onClick={() => emit('focus', chip.field)}
          >
            {chip.label}：<b>{chip.text}</b>
          </button>
        ))}
      </div>
    );

    return () => {
      const { view } = props;
      const collapsed = view === 'collapsed';
      const loading = props.result.initialLoading.value;
      const run = props.result.active.value;
      return (
        <div ref={element} class={[styles.root, styles[view]]} data-query-result>
          <MxPanel floating flush headerTone="muted" class={styles.panel}>
            {{
              header: () => (
                <div class={styles.header}>
                  {run && (
                    <SvgIcon
                      class={styles.icon}
                      name={run.shape === 'point' ? 'geometry-point' : 'geometry-polygon'}
                      size={16}
                    />
                  )}
                  <MxTitle level="panel">{run?.label ?? '查询结果'}</MxTitle>
                  {!loading && !props.result.isError.value && (
                    <span class={styles.count}>{props.result.total.value} 条</span>
                  )}
                  {props.stale && <span class={styles.stale}>条件已改动，点查询更新</span>}
                  {run && renderSummary(run.summary)}
                </div>
              ),
              actions: () => [
                <ExportButton key="export" exporter={props.exporter} />,
                <ElButton
                  key="collapse"
                  link
                  icon={collapsed ? ArrowUp : ArrowDown}
                  aria-label={collapsed ? '展开查询结果' : '收起查询结果'}
                  aria-expanded={!collapsed}
                  onClick={() => emit('update:view', collapsed ? 'expanded' : 'collapsed')}
                />,
                !collapsed && (
                  <ElButton
                    key="maximize"
                    link
                    icon={view === 'maximized' ? ScaleToOriginal : FullScreen}
                    aria-label={view === 'maximized' ? '还原查询结果' : '最大化查询结果'}
                    onClick={() => emit('update:view', view === 'maximized' ? 'expanded' : 'maximized')}
                  />
                )
              ],
              default: () => (collapsed ? null : renderTable()),
              footer: collapsed ? undefined : renderPagination
            }}
          </MxPanel>
        </div>
      );
    };
  }
});
