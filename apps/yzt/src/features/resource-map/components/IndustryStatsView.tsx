import { MxSection } from '@mx/ui';
import { vLoading } from 'element-plus';
import { computed, defineComponent, type PropType, ref, type VNode, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import type { RegionCatalog } from '@/shared/map/region/region-catalog';
import {
  barShare,
  floorAreaShares,
  formatCount,
  formatRatio,
  formatTenThousand,
  type IndustryRow,
  type IndustryStats,
  type IndustryStatsState,
  listedIndustries,
  rankIndustries,
  scopeName,
  spaceDensities,
  TOP_INDUSTRIES,
  totalDensity
} from '../industry-stats';
import styles from './IndustryStatsView.module.scss';
import { errorMessage, PanelNotice, PanelState } from './PanelNotice';

// 数和单位：只在两者之间折行，数字和单位各自不断开
const measure = (value: string, unit: string): VNode => (
  <span class={styles.measure}>
    <span>{value}</span> <span>{unit}</span>
  </span>
);

const percentOf = (share: number) => `${share * 100}%`;

// 行业一行的悬停提示：名称写全，带上数
function industryTitle(row: IndustryRow, enterprises: boolean): string {
  const parts = [`${formatTenThousand(row.area)} 公顷`, `${formatCount(row.parcels)} 块`];
  if (enterprises) {
    parts.push(`企业 ${formatCount(row.enterprises)} 家`);
  }
  return `${row.name}：${parts.join('，')}`;
}

// 概况：没有企业、建筑数据时那几格不出现
function renderOverview(stats: IndustryStats) {
  const { parcels, enterprises, buildings } = stats;
  return (
    <dl key="overview" class={styles.overview}>
      <div class={styles.tile}>
        <dt>产业用地</dt>
        <dd class={styles.figure}>
          <span class={styles.value}>{formatCount(parcels.count)}</span>
          <span class={styles.unit}>块</span>
        </dd>
        <dd class={styles.secondary}>{measure(formatTenThousand(parcels.area), '公顷')}</dd>
      </div>
      {enterprises !== null && (
        <div key="enterprises" class={styles.tile}>
          <dt>企业</dt>
          <dd class={styles.figure}>
            <span class={styles.value}>{formatCount(enterprises)}</span>
            <span class={styles.unit}>家</span>
          </dd>
        </div>
      )}
      {buildings !== null && [
        <div key="buildings" class={styles.tile}>
          <dt>建筑</dt>
          <dd class={styles.figure}>
            <span class={styles.value}>{formatCount(buildings.count)}</span>
            <span class={styles.unit}>栋</span>
          </dd>
          <dd class={styles.secondary}>{measure(formatTenThousand(buildings.floorArea), '万平方米')}</dd>
        </div>,
        <div key="density" class={styles.tile}>
          <dt>建筑密度</dt>
          <dd class={styles.figure}>
            <span class={styles.value}>{formatRatio(totalDensity(stats.spaces))}</span>
          </dd>
        </div>
      ]}
    </dl>
  );
}

// 建筑面积构成：一根按比例分段的条，下面每类一行；没有建筑数据或面积都是 0 时没有这一块
function renderComposition(stats: IndustryStats) {
  const shares = floorAreaShares(stats.spaces);
  if (stats.buildings === null || shares.length === 0) {
    return null;
  }
  const label = shares.map(share => `${share.label} ${formatRatio(share.share)}`).join('，');
  return (
    <MxSection key="composition" title="建筑面积构成">
      <div class={styles.composition}>
        <div class={styles.stack} role="img" aria-label={`建筑面积构成：${label}`}>
          {shares.map(share => (
            <span
              key={share.code}
              title={`${share.label} ${formatRatio(share.share)}`}
              style={{ flexGrow: share.share, backgroundColor: share.color }}
            />
          ))}
        </div>
        <ul class={styles.list}>
          {shares.map(share => (
            <li key={share.code} class={styles.item}>
              <div class={styles.line}>
                <span class={styles.swatch} style={{ backgroundColor: share.color }} />
                <span class={styles.name}>{share.label}</span>
                <span class={styles.amount}>{formatRatio(share.share)}</span>
              </div>
              <div class={[styles.meta, styles.indented]}>{measure(formatTenThousand(share.floorArea), '万平方米')}</div>
            </li>
          ))}
        </ul>
      </div>
    </MxSection>
  );
}

// 建筑密度：合计一行，有地块的空间类型各一行，条的底是 100%
function renderDensity(stats: IndustryStats) {
  if (stats.buildings === null) {
    return null;
  }
  const rows = [
    { code: null, label: '合计', color: null, density: totalDensity(stats.spaces) },
    ...spaceDensities(stats.spaces)
  ];
  return (
    <MxSection key="density" title="建筑密度">
      <ul class={styles.list}>
        {rows.map(({ code, label, color, density }) => (
          <li key={code ?? '$total'} class={styles.item}>
            <div class={styles.line}>
              <span class={styles.name}>{label}</span>
              <span class={styles.amount}>{formatRatio(density)}</span>
            </div>
            <div class={styles.meter} aria-hidden="true">
              {density !== null && density > 0 && (
                <span
                  class={color === null && styles.total}
                  style={{ width: percentOf(Math.min(density, 1)), backgroundColor: color ?? undefined }}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
    </MxSection>
  );
}

/**
 * 产业统计的内容（docs/modules/industry-stats.md）：范围、概况、行业排行、建筑面积构成、建筑密度，都是 HTML 的条；
 * 只显示，状态从 props 来，重试发出 retry；标题、关闭、滚动由功能组的外壳负责（ADR 0070）
 */
export const IndustryStatsView = defineComponent({
  name: 'IndustryStatsView',
  directives: { loading: vLoading },
  props: {
    state: { type: Object as PropType<IndustryStatsState>, required: true },
    catalog: { type: Object as PropType<RegionCatalog | null>, default: null }
  },
  emits: { retry: () => true },
  setup(props, { emit }) {
    // 很快回来的不转圈、不出遮罩；遮罩只在显示着上一个区划的数据时有（docs/modules/table.md）
    const loading = useDelayedFlag(() => props.state.kind === 'loading');
    const updating = useDelayedFlag(() => props.state.kind === 'ready' && props.state.stale);
    const expanded = ref(false);
    const shown = computed(() => (props.state.kind === 'ready' ? props.state.stats : null));
    const ranked = computed(() => rankIndustries(shown.value?.industries ?? []));
    // 换了区划的数据从前几个看起
    watch(
      () => shown.value?.xzqdm,
      () => {
        expanded.value = false;
      }
    );

    const renderIndustries = (stats: IndustryStats) => {
      const rows = ranked.value;
      if (rows.length === 0) {
        return null;
      }
      const max = rows[0]?.area ?? 0;
      const enterprises = stats.enterprises !== null;
      return (
        <MxSection key="industries" title="行业">
          <ul class={styles.list} aria-label="行业">
            {listedIndustries(rows, expanded.value).map(row => (
              <li key={row.name} class={styles.item} title={industryTitle(row, enterprises)}>
                <div class={styles.line}>
                  <span class={styles.name}>{row.name}</span>
                  <span class={styles.amount}>{measure(formatTenThousand(row.area), '公顷')}</span>
                </div>
                <div class={styles.bar} aria-hidden="true">
                  {row.area > 0 && <span style={{ width: percentOf(barShare(row.area, max)) }} />}
                </div>
                <div class={styles.meta}>
                  {formatCount(row.parcels)} 块{enterprises && ` · 企业 ${formatCount(row.enterprises)} 家`}
                </div>
              </li>
            ))}
          </ul>
          {rows.length > TOP_INDUSTRIES && (
            <div class={styles.more}>
              <button
                type="button"
                class={styles.link}
                aria-expanded={expanded.value ? 'true' : 'false'}
                onClick={() => (expanded.value = !expanded.value)}
              >
                {expanded.value ? '收起' : `全部 ${rows.length} 个`}
              </button>
            </div>
          )}
        </MxSection>
      );
    };

    const renderStats = (stats: IndustryStats, stale: boolean) => (
      <div key="stats" class={styles.body} v-loading={updating.value} aria-busy={stale}>
        <p class={styles.scope}>
          {scopeName(stats.xzqdm, props.catalog ?? undefined)} · {stats.year}
        </p>
        {stats.parcels.count === 0 ? (
          <PanelState key="empty" text="没有产业用地" />
        ) : (
          [
            renderOverview(stats),
            <div key="sections" class={styles.sections}>
              {renderIndustries(stats)}
              {renderComposition(stats)}
              {renderDensity(stats)}
            </div>
          ]
        )}
      </div>
    );

    return () => {
      const { state } = props;
      return (
        <div class={styles.panel} data-industry-stats>
          {state.kind === 'loading' && loading.value && <PanelState key="loading" text="正在统计…" loading />}
          {state.kind === 'failed' && (
            <PanelNotice
              key="failed"
              tone="error"
              text={`统计失败：${errorMessage(state.error)}`}
              action="重试"
              onAction={() => emit('retry')}
            />
          )}
          {state.kind === 'ready' && renderStats(state.stats, state.stale)}
        </div>
      );
    };
  }
});
