import { Download, InfoFilled, Picture, WarningFilled } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { useResizeObserver } from '@vueuse/core';
import type { ECharts } from 'echarts/core';
import { ElButton, ElCascader, ElIcon, ElInput, ElMessage, ElOption, ElSelect, ElTooltip } from 'element-plus';
import { computed, defineComponent, nextTick, onBeforeUnmount, type PropType, ref, shallowRef, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { saveFile } from '@/shared/file-transfer';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { CustomRegionTarget, ResultStatistics, StatTopN } from '../composables/useResultStatistics';
import type { StatIndicatorCode, StatMethod } from '../stat-api';
import {
  buildCustomChartOption,
  computeVisibleSlots,
  CUSTOM_DUAL_AXIS_RESERVED_X,
  CUSTOM_SINGLE_AXIS_RESERVED_X,
  type CustomChartType,
  customSlotWidthOf,
  readChartZoomStart,
  resolveChartXAxisLabelLayout,
  type XAxisLabelLayout
} from '../stat-chart-options';
import { createStatChart } from '../stat-chart-runtime';
import {
  buildStructuredOverview,
  formatIndicatorOptionLabel,
  formatStatInt,
  METHOD_LABELS,
  METHOD_ORDER,
  normalizeStatItems
} from '../stat-model';
import { type CustomRegionScope, validateCustomRegionSelection } from '../stat-region';
import styles from './CustomStatView.module.scss';

function renderFallback(
  tone: 'info' | 'neutral' | 'danger',
  title: string,
  action?: { readonly label: string; readonly onClick: () => void }
) {
  return (
    <div class={styles.stateBox} data-stat-state={tone}>
      <div class={[styles.stateIcon, styles[`icon_${tone}`]]}>
        <ElIcon>{tone === 'danger' ? <WarningFilled /> : <InfoFilled />}</ElIcon>
      </div>
      <p class={styles.stateTitle}>{title}</p>
      {action && (
        <ElButton type="primary" size="small" onClick={action.onClick}>
          {action.label}
        </ElButton>
      )}
    </div>
  );
}

// DataURL 转为 Blob 交由公共 saveFile 保存 PNG
function dataUrlToBlob(dataUrl: string): Blob {
  const [header = '', payload = ''] = dataUrl.split(',');
  const mime = /data:([^;]+)/.exec(header)?.[1] ?? 'image/png';
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

const CUSTOM_REGION_PROPS = { multiple: true, emitPath: false, expandTrigger: 'hover' } as const;

function sameCodeSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const setB = new Set(b);
  return a.every(code => setB.has(code));
}

/**
 * 查询结果「自定义统计」视图：顶部「统计配置」（行政区划多选 | 统计维度 | 统计指标 | 计算方法 | 重置）、
 * 4 列两层高对比「统计概况」（支持收起/展开）以及单/双纵轴水平缩放柱状图/折线图（支持导出 CSV 与下载 PNG）
 */
export const CustomStatView = defineComponent({
  name: 'CustomStatView',
  props: {
    stats: { type: Object as PropType<ResultStatistics>, required: true },
    /** 当前查询对象的显示名称（导出图片命名用） */
    targetLabel: { type: String, default: '查询结果' },
    /** 当前查询对象标识（用于绑定行政区划多选草稿，防止切换页签串写到其他对象） */
    targetKey: { type: String as PropType<string | null>, default: null }
  },
  emits: {
    switchTable: () => true
  },
  setup(props, { emit }) {
    const showSkeleton = useDelayedFlag(() => props.stats.customState.value.kind === 'loading');
    const chartEl = ref<HTMLElement>();
    const chartInstance = shallowRef<ECharts | null>(null);
    const regionResetKey = ref(0);
    // 级联展开期间暂存带归属对象与作用域的勾选草稿，收起、切页签、导出或卸载时提交至原对象
    interface RegionDraft {
      readonly key: string | null;
      readonly scope: CustomRegionScope;
      readonly initialCodes: readonly string[];
      readonly codes: readonly string[];
    }
    const regionDropdownOpen = ref(false);
    const draftRegions = ref<RegionDraft | null>(null);
    const displayedRegions = computed(() => [...(draftRegions.value?.codes ?? props.stats.customRegions.value)]);
    let lastVisibleSlots = -1;
    let lastLabelLayout: XAxisLabelLayout | null = null;
    let labelSyncFrame = 0;

    const isLanduseCode = computed(() => {
      const state = props.stats.customState.value;
      return state.kind === 'ready' && props.stats.isLanduse.value && state.data.dimension.toUpperCase() === 'DLBM';
    });

    const enrichedItems = computed(() => {
      const state = props.stats.customState.value;
      if (state.kind !== 'ready') {
        return [];
      }
      return normalizeStatItems(state.data.items, isLanduseCode.value);
    });

    const displayedItems = computed(() => {
      const all = enrichedItems.value;
      const primary = props.stats.methods.value[0] ?? 'sum';
      // 后端聚合默认按 sum 降序返回；主计算方法为均值时先按 avg 降序排列再按 TopN 截断
      const ordered = primary === 'avg' ? [...all].toSorted((a, b) => b.avg - a.avg || b.sum - a.sum) : all;
      const topN = props.stats.topN.value;
      if (ordered.length <= 15 || topN === 'all') {
        return ordered;
      }
      return ordered.slice(0, Number(topN));
    });

    const structuredOverview = computed(() => {
      const state = props.stats.customState.value;
      if (state.kind !== 'ready') {
        return null;
      }
      return buildStructuredOverview(state.data, props.stats.methods.value, isLanduseCode.value);
    });

    function cancelLabelSync(): void {
      if (labelSyncFrame !== 0) {
        cancelAnimationFrame(labelSyncFrame);
        labelSyncFrame = 0;
      }
    }

    function reservedHorizontalOf(): number {
      return props.stats.methods.value.length > 1 ? CUSTOM_DUAL_AXIS_RESERVED_X : CUSTOM_SINGLE_AXIS_RESERVED_X;
    }

    function syncXAxisLabels(): void {
      const chart = chartInstance.value;
      const host = chartEl.value;
      const total = displayedItems.value.length;
      if (!chart || !host || host.clientWidth <= 0 || total === 0) {
        return;
      }
      const fallbackPlot = Math.max(120, host.clientWidth - reservedHorizontalOf());
      const next = resolveChartXAxisLabelLayout(chart, total, fallbackPlot);
      if (
        lastLabelLayout &&
        lastLabelLayout.interval === next.interval &&
        Math.abs(lastLabelLayout.width - next.width) < 2
      ) {
        return;
      }
      lastLabelLayout = next;
      chart.setOption({ xAxis: { axisLabel: next } });
    }

    function scheduleLabelSync(): void {
      if (labelSyncFrame !== 0) {
        return;
      }
      labelSyncFrame = requestAnimationFrame(() => {
        labelSyncFrame = 0;
        syncXAxisLabels();
      });
    }

    function disposeChart(): void {
      cancelLabelSync();
      chartInstance.value?.dispose();
      chartInstance.value = null;
      lastVisibleSlots = -1;
      lastLabelLayout = null;
    }

    function renderChart(preserveZoom = false): void {
      const state = props.stats.customState.value;
      const host = chartEl.value;
      if (state.kind !== 'ready' || !host || displayedItems.value.length === 0) {
        disposeChart();
        return;
      }
      const items = displayedItems.value;
      const existing = chartInstance.value && chartInstance.value.getDom() === host ? chartInstance.value : null;
      const startValue = preserveZoom ? readChartZoomStart(existing, items.length) : 0;
      if (!existing) {
        cancelLabelSync();
        chartInstance.value?.dispose();
        const chart = createStatChart(host);
        chart.on('datazoom', scheduleLabelSync);
        chartInstance.value = chart;
      }
      const reserved = reservedHorizontalOf();
      const slotWidth = customSlotWidthOf(items);
      const visibleSlots = computeVisibleSlots(host.clientWidth, slotWidth, 6, reserved);
      const plotWidth = host.clientWidth > 0 ? Math.max(120, host.clientWidth - reserved) : undefined;
      lastVisibleSlots = visibleSlots;
      const option = buildCustomChartOption(
        state.data,
        items,
        props.stats.methods.value,
        props.stats.chartType.value,
        visibleSlots,
        slotWidth,
        startValue,
        plotWidth
      );
      const xAxisLabel = (option.xAxis as { axisLabel?: XAxisLabelLayout } | undefined)?.axisLabel;
      lastLabelLayout = xAxisLabel ?? null;
      const activeChart = chartInstance.value;
      activeChart?.setOption(option, true);
      if (activeChart && typeof activeChart.convertToPixel === 'function') {
        syncXAxisLabels();
      }
    }

    watch(
      [
        () => props.stats.customState.value,
        displayedItems,
        () => props.stats.methods.value,
        () => props.stats.chartType.value
      ],
      async () => {
        await nextTick();
        renderChart();
        chartInstance.value?.resize();
      },
      { immediate: true }
    );

    useResizeObserver(chartEl, () => {
      const host = chartEl.value;
      const chart = chartInstance.value;
      if (!chart || !host || displayedItems.value.length === 0) {
        return;
      }
      chart.resize();
      const slotWidth = customSlotWidthOf(displayedItems.value);
      const visibleSlots = computeVisibleSlots(host.clientWidth, slotWidth, 6, reservedHorizontalOf());
      if (visibleSlots !== lastVisibleSlots) {
        renderChart(true);
      } else {
        syncXAxisLabels();
      }
    });

    const commitRegions = (codes: readonly string[], target?: CustomRegionTarget) => {
      const sameTarget = !target || target.key === props.targetKey;
      if (sameTarget && sameCodeSet(codes, props.stats.customRegions.value)) {
        return;
      }
      const result = target ? props.stats.setCustomRegions(codes, target) : props.stats.setCustomRegions(codes);
      if (!result.accepted) {
        ElMessage.warning({ message: result.reason, grouping: true });
        if (sameTarget) {
          regionResetKey.value += 1;
        }
      }
    };

    const flushRegionDraft = () => {
      const pending = draftRegions.value;
      draftRegions.value = null;
      regionDropdownOpen.value = false;
      if (!pending || sameCodeSet(pending.codes, pending.initialCodes)) {
        return;
      }
      const target = pending.key !== null ? { key: pending.key, scope: pending.scope } : undefined;
      commitRegions(pending.codes, target);
    };

    onBeforeUnmount(() => {
      flushRegionDraft();
      disposeChart();
    });

    const downloadPng = () => {
      const chart = chartInstance.value;
      const state = props.stats.customState.value;
      if (!chart || state.kind !== 'ready') {
        return;
      }
      const dataUrl = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#FFFFFF' });
      const fileName = `${props.targetLabel}-${state.data.dimensionName}-${state.data.indicatorName}.png`;
      saveFile({ blob: dataUrlToBlob(dataUrl), fileName });
    };

    const handleMethodClick = (method: StatMethod) => {
      const current = props.stats.methods.value;
      if (current.includes(method) && current.length === 1) {
        ElMessage.warning({ message: '至少保留一种计算方法', grouping: true });
        return;
      }
      props.stats.toggleMethod(method);
    };

    const methodDisabledReason = (method: StatMethod): string | null => {
      const isCount = props.stats.indicator.value === 'COUNT';
      const active = props.stats.methods.value.includes(method);
      if (method === 'avg' && isCount) {
        return '图斑数量无单图斑均值概念';
      }
      if (!active && props.stats.methods.value.length >= 2) {
        return '双纵轴最多同时对比 2 种计算方法，请先取消一项';
      }
      return null;
    };

    watch(
      () => [props.targetKey, props.stats.customRegionScope.value] as const,
      ([nextKey]) => {
        const pending = draftRegions.value;
        regionDropdownOpen.value = false;
        draftRegions.value = null;
        // 切换结果页签时把草稿提交回原对象；同一对象因重新查询导致范围变更时丢弃旧草稿
        if (
          pending &&
          pending.key !== null &&
          pending.key !== nextKey &&
          !sameCodeSet(pending.codes, pending.initialCodes)
        ) {
          commitRegions(pending.codes, { key: pending.key, scope: pending.scope });
        }
      }
    );
    watch(
      () => props.stats.customRegions.value,
      () => {
        if (!regionDropdownOpen.value) {
          draftRegions.value = null;
        }
      }
    );

    const handleRegionsVisibleChange = (visible: boolean) => {
      if (visible) {
        regionDropdownOpen.value = true;
        const current = [...props.stats.customRegions.value];
        draftRegions.value = {
          key: props.targetKey,
          scope: props.stats.customRegionScope.value,
          initialCodes: current,
          codes: current
        };
        return;
      }
      flushRegionDraft();
    };

    const handleRegionsChange = (value: unknown) => {
      const codes = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
      if (regionDropdownOpen.value) {
        const activeScope = draftRegions.value?.scope ?? props.stats.customRegionScope.value;
        const initialCodes = draftRegions.value?.initialCodes ?? props.stats.customRegions.value;
        const checked = validateCustomRegionSelection(activeScope, codes);
        if (!checked.ok) {
          ElMessage.warning({ message: checked.reason, grouping: true });
          // 生成新数组引用驱使级联回退刚勾上的超限项，同时保持下拉面板不关闭
          draftRegions.value = {
            key: draftRegions.value?.key ?? props.targetKey,
            scope: activeScope,
            initialCodes,
            codes: [...(draftRegions.value?.codes ?? props.stats.customRegions.value)]
          };
          return;
        }
        draftRegions.value = {
          key: draftRegions.value?.key ?? props.targetKey,
          scope: activeScope,
          initialCodes,
          codes: checked.selectedCodes
        };
        return;
      }
      draftRegions.value = null;
      commitRegions(codes);
    };

    const handleExportCsv = async () => {
      if (draftRegions.value !== null) {
        flushRegionDraft();
        await nextTick();
      }
      await props.stats.exportCsv();
    };

    const handleReset = () => {
      regionDropdownOpen.value = false;
      draftRegions.value = null;
      props.stats.resetCustom();
    };

    const renderRegionControl = () => {
      const scope = props.stats.customRegionScope.value;
      if (scope.kind === 'locked') {
        return (
          <ElTooltip {...MAP_TOOLTIP_PROPS} content={scope.tooltip} placement="top" disabled={!scope.tooltip}>
            <span class={styles.regionWrap} data-custom-region-locked>
              <ElInput
                class={styles.regionSelect}
                modelValue={scope.label}
                readonly
                disabled
                aria-label="行政区划"
              />
            </span>
          </ElTooltip>
        );
      }
      return (
        <span class={styles.regionWrap} data-custom-region-cascader>
          <ElCascader
            key={`${scope.baseCode}:${regionResetKey.value}`}
            class={styles.regionSelect}
            modelValue={displayedRegions.value}
            options={[...scope.options]}
            props={CUSTOM_REGION_PROPS}
            collapseTags
            collapseTagsTooltip
            maxCollapseTags={1}
            showAllLevels={false}
            filterable
            clearable
            placeholder={scope.placeholder}
            aria-label="行政区划"
            onVisibleChange={handleRegionsVisibleChange}
            onUpdate:modelValue={handleRegionsChange}
          />
        </span>
      );
    };

    const renderToolbar = () => {
      const fields = props.stats.selectableFields.value;
      const indicators = props.stats.indicators.value;
      const supportsArea = props.stats.supportsArea.value;
      const activeMethods = props.stats.methods.value;
      return (
        <section class={styles.configCard} data-custom-stat-toolbar>
          <div class={styles.configHead}>
            <MxTitle level="section">统计配置</MxTitle>
            <ElButton
              class={styles.resetBtn}
              link
              type="primary"
              disabled={!props.stats.canResetCustom.value}
              data-custom-stat-reset
              onClick={handleReset}
            >
              重置
            </ElButton>
          </div>
          <div class={styles.configControls}>
            <div class={styles.ctrlField}>
              <span class={styles.ctrlLabel}>行政区划</span>
              {renderRegionControl()}
            </div>
            <div class={styles.ctrlField}>
              <span class={styles.ctrlLabel}>统计维度</span>
              <ElSelect
                class={[styles.select, styles.dimensionSelect]}
                filterable
                modelValue={props.stats.dimension.value ?? undefined}
                placeholder="选择统计维度"
                aria-label="统计维度"
                onUpdate:modelValue={(value: string) => props.stats.setDimension(value)}
              >
                {fields.map(field => (
                  <ElOption key={field.code} value={field.code} label={field.name} />
                ))}
              </ElSelect>
            </div>
            <div class={styles.ctrlField}>
              <span class={styles.ctrlLabel}>统计指标</span>
              <ElSelect
                class={styles.select}
                filterable
                modelValue={props.stats.indicator.value ?? undefined}
                aria-label="统计指标"
                onUpdate:modelValue={(value: StatIndicatorCode) => props.stats.setIndicator(value)}
              >
                {indicators.map(item => {
                  const disabled = item.code === 'TBMJ' && !supportsArea;
                  const label = formatIndicatorOptionLabel(item);
                  return (
                    <ElOption
                      key={item.code}
                      value={item.code}
                      label={disabled ? `${label} · 不支持` : label}
                      disabled={disabled}
                    />
                  );
                })}
              </ElSelect>
            </div>
            <div class={styles.ctrlField}>
              <span class={styles.ctrlLabel}>计算方法</span>
              <div class={styles.methodGroup} role="group" aria-label="计算方法">
                {METHOD_ORDER.map(method => {
                  const active = activeMethods.includes(method);
                  const reason = methodDisabledReason(method);
                  const button = (
                    <button
                      key={method}
                      type="button"
                      class={[styles.methodBtn, active && styles.methodActive]}
                      aria-pressed={active}
                      disabled={reason !== null}
                      data-stat-method={method}
                      onClick={() => handleMethodClick(method)}
                    >
                      {METHOD_LABELS[method]}
                    </button>
                  );
                  if (reason) {
                    return (
                      <ElTooltip key={method} {...MAP_TOOLTIP_PROPS} content={reason} placement="top">
                        <span class={styles.methodWrap}>{button}</span>
                      </ElTooltip>
                    );
                  }
                  return button;
                })}
              </div>
            </div>
          </div>
        </section>
      );
    };

    const renderTopNSwitch = (total: number) => {
      if (total <= 15) {
        return null;
      }
      const current = props.stats.topN.value;
      const options: readonly { readonly value: StatTopN; readonly label: string }[] = [
        { value: '15', label: '前 15 项' },
        { value: '30', label: '前 30 项' },
        { value: 'all', label: `全部 (${formatStatInt(total)})` }
      ];
      return (
        <div class={styles.miniSegment} role="group" aria-label="展示数量">
          {options.map(option => (
            <button
              key={option.value}
              type="button"
              class={[styles.miniBtn, current === option.value && styles.miniActive]}
              aria-pressed={current === option.value}
              data-stat-topn={option.value}
              onClick={() => props.stats.setTopN(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      );
    };

    const renderChartTypeSwitch = () => {
      const current = props.stats.chartType.value;
      const types: readonly { readonly value: CustomChartType; readonly label: string }[] = [
        { value: 'bar', label: '柱状图' },
        { value: 'line', label: '折线图' }
      ];
      return (
        <div class={styles.miniSegment} role="group" aria-label="图表类型">
          {types.map(item => (
            <button
              key={item.value}
              type="button"
              class={[styles.miniBtn, current === item.value && styles.miniActive]}
              aria-pressed={current === item.value}
              data-chart-type={item.value}
              onClick={() => props.stats.setChartType(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      );
    };

    return () => {
      const state = props.stats.customState.value;
      if (state.kind === 'scope-error') {
        return renderFallback('info', state.message, {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }
      if (state.kind === 'unsupported-layer') {
        return renderFallback('neutral', '当前图层暂不支持统计分析', {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }
      if (state.kind === 'no-conditions') {
        return renderFallback('info', '请先添加属性筛选条件后再使用自定义统计', {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }
      if (state.kind === 'no-fields') {
        return renderFallback('neutral', '当前查询条件下没有可用于统计的维度字段', {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }
      if (state.kind === 'no-indicators') {
        return renderFallback('neutral', '当前图层没有可用于统计的指标', {
          label: '切到属性表格',
          onClick: () => emit('switchTable')
        });
      }

      const showToolbar = props.stats.selectableFields.value.length > 0 && props.stats.indicators.value.length > 0;
      const collapsed = props.stats.overviewCollapsed.value;
      const ov = structuredOverview.value;

      return (
        <div class={styles.root} data-custom-stat-view>
          {showToolbar && renderToolbar()}
          {state.kind === 'loading' ? (
            showSkeleton.value ? (
              <div class={styles.skeleton} data-stat-skeleton>
                <div class={styles.skeletonOverview} />
                <div class={styles.skeletonChart} />
              </div>
            ) : (
              <div class={styles.scroll} />
            )
          ) : state.kind === 'error' ? (
            renderFallback('danger', state.message ?? '统计数据加载失败', {
              label: '重新加载',
              onClick: props.stats.retry
            })
          ) : state.kind === 'empty' ? (
            renderFallback('neutral', '当前查询范围内没有可统计的图斑')
          ) : (
            <div class={styles.scroll} data-custom-stat-scroll>
              {ov && (
                <section class={[styles.overviewCard, collapsed && styles.overviewCollapsed]} data-stat-overview>
                  <div class={styles.overviewHead}>
                    <MxTitle level="section">统计概况</MxTitle>
                    {collapsed && (
                      <div class={styles.overviewBrief}>
                        {ov.brief.map(item => (
                          <span key={item.prefix} class={styles.briefItem}>
                            <span class={styles.briefLabel}>{item.prefix}</span>
                            <strong class={item.tone === 'num' ? styles.briefNum : styles.briefCat}>
                              {item.emphasis}
                            </strong>
                            {item.suffix && <span class={styles.briefUnit}>{item.suffix}</span>}
                            {item.trailingNum && <strong class={styles.briefNum}>{item.trailingNum}</strong>}
                          </span>
                        ))}
                      </div>
                    )}
                    <ElButton
                      class={styles.overviewToggle}
                      link
                      type="primary"
                      aria-expanded={!collapsed}
                      data-overview-toggle
                      onClick={() => props.stats.setOverviewCollapsed(!collapsed)}
                    >
                      {collapsed ? '展开' : '收起'}
                    </ElButton>
                  </div>
                  {!collapsed && (
                    <div class={styles.overviewGrid}>
                      {ov.cells.map(cell => (
                        <div key={cell.label} class={styles.ovCell}>
                          <div class={styles.ovHead}>
                            <span class={styles.ovLabel}>{cell.label}</span>
                            {cell.name && (
                              <span class={styles.ovName} title={cell.name}>
                                {cell.name}
                              </span>
                            )}
                          </div>
                          <div class={styles.ovMain}>
                            <span class={styles.ovVal}>{cell.value}</span>
                            {cell.unit && <span class={styles.ovUnit}>{cell.unit}</span>}
                            {cell.badge && <span class={styles.ovBadge}>{cell.badge}</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              <section class={styles.chartCard}>
                <div class={styles.chartHeader}>
                  <MxTitle level="section">
                    按{state.data.dimensionName}统计{state.data.indicatorName}
                  </MxTitle>
                  <div class={styles.chartActions}>
                    {renderTopNSwitch(enrichedItems.value.length)}
                    {renderChartTypeSwitch()}
                    <ElButton
                      size="small"
                      icon={Download}
                      loading={props.stats.exportingCsv.value}
                      onClick={() => void handleExportCsv()}
                    >
                      导出 CSV
                    </ElButton>
                    <ElButton size="small" type="primary" icon={Picture} onClick={downloadPng}>
                      下载 PNG
                    </ElButton>
                  </div>
                </div>
                <div ref={chartEl} class={styles.chartCanvas} />
              </section>
            </div>
          )}
        </div>
      );
    };
  }
});
