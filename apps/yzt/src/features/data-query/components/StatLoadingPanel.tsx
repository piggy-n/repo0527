import { ElButton } from 'element-plus';
import { defineComponent, type PropType, useId } from 'vue';
import styles from './StatLoadingPanel.module.scss';

/** 统一统计过渡面板的三阶段状态：起始 → 加载中 → 完成打勾 */
export type StatLoadingPhase = 'starting' | 'loading' | 'completing';

/** 统一统计过渡面板的文案配置（供自定义统计、统计图表与属性表格按场景微调描述） */
export interface StatLoadingCopy {
  readonly titles: Readonly<Record<StatLoadingPhase, string>>;
  readonly steps: readonly [string, string, string];
  /** 步骤进度条的无障碍标签，默认「统计进度」 */
  readonly progressLabel?: string;
}

export const CUSTOM_STAT_LOADING_COPY: StatLoadingCopy = {
  titles: {
    starting: '开始计算',
    loading: '正在聚合统计数据',
    completing: '统计完成'
  },
  steps: ['准备条件', '聚合计算', '生成图表'],
  progressLabel: '统计进度'
};

export const OVERVIEW_STAT_LOADING_COPY: StatLoadingCopy = {
  titles: {
    starting: '正在读取结果',
    loading: '正在生成统计图表',
    completing: '图表已就绪'
  },
  steps: ['读取结果', '汇总指标', '绘制图表'],
  progressLabel: '统计进度'
};

export const TABLE_QUERY_LOADING_COPY: StatLoadingCopy = {
  titles: {
    starting: '开始查询',
    loading: '正在加载属性数据',
    completing: '查询完成'
  },
  steps: ['解析条件', '检索数据', '加载表格'],
  progressLabel: '查询进度'
};

type StepStatus = 'pending' | 'active' | 'done';
type ConnectorState = 'idle' | 'flowing' | 'done';

function stepStatusesOf(phase: StatLoadingPhase): readonly [StepStatus, StepStatus, StepStatus] {
  if (phase === 'starting') {
    return ['active', 'pending', 'pending'];
  }
  if (phase === 'loading') {
    return ['done', 'active', 'pending'];
  }
  return ['done', 'done', 'done'];
}

function connectorStatesOf(phase: StatLoadingPhase): readonly [ConnectorState, ConnectorState] {
  if (phase === 'starting') {
    return ['idle', 'idle'];
  }
  if (phase === 'loading') {
    return ['flowing', 'idle'];
  }
  return ['done', 'done'];
}

/**
 * 统计图表与自定义统计共用的统一 Loading 过渡面板（方案 A）：
 * 跨 starting → loading → completing 复用同一常驻 DOM 节点，仅原地切换属性与样式过渡，
 * 避免阶段推进时整卡重绘闪烁或旋转动画跳帧
 */
export const StatLoadingPanel = defineComponent({
  name: 'StatLoadingPanel',
  props: {
    phase: { type: String as PropType<StatLoadingPhase>, required: true },
    exiting: { type: Boolean, default: false },
    elapsedMs: { type: Number, default: 0 },
    /** 按视图场景定制标题与三步标签，默认使用自定义统计文案 */
    copy: { type: Object as PropType<StatLoadingCopy>, default: () => CUSTOM_STAT_LOADING_COPY },
    /** 较矮容器（如统计图表常规展开态）启用紧凑竖向留白 */
    compact: { type: Boolean, default: false },
    /** 是否在加载阶段显示取消按钮（完成打勾阶段自动隐去，不引起纵向跳动） */
    cancelable: { type: Boolean, default: false },
    /** 取消按钮文案 */
    cancelLabel: { type: String, default: '取消' }
  },
  emits: {
    cancel: () => true
  },
  setup(props, { emit }) {
    const gradId = `stat-ring-${useId()}`;

    return () => {
      const { phase, exiting, elapsedMs, copy, compact, cancelable, cancelLabel } = props;
      const steps = stepStatusesOf(phase);
      const connectors = connectorStatesOf(phase);
      const showElapsed = phase === 'loading' && elapsedMs >= 400;
      const hideCancel = phase === 'completing';

      return (
        <div class={styles.wrap} data-stat-loading-wrap>
          <div
            class={[styles.card, compact && styles.compact, exiting && styles.exiting]}
            role="status"
            aria-live="polite"
            data-stat-loading
            data-phase={phase}
          >
            <div class={styles.hero}>
              <div class={styles.badgeStage} aria-hidden="true">
                <span class={styles.rippleStart} />
                <span class={styles.rippleDone} />
                <svg class={styles.badgeSvg} viewBox="0 0 58 58">
                  <defs>
                    <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stop-color="currentColor" stop-opacity="0.12" />
                      <stop offset="65%" stop-color="currentColor" stop-opacity="0.9" />
                      <stop offset="100%" stop-color="currentColor" stop-opacity="1" />
                    </linearGradient>
                  </defs>
                  <circle class={styles.ringTrack} cx="29" cy="29" r="26" />
                  <g class={styles.ringSpinnerGroup}>
                    <circle class={styles.ringSpinnerArc} cx="29" cy="29" r="26" stroke={`url(#${gradId})`} />
                  </g>
                  <circle class={styles.ringDoneCircle} cx="29" cy="29" r="26" />
                </svg>
                <div class={styles.miniBars}>
                  <span class={styles.miniBar} />
                  <span class={styles.miniBar} />
                  <span class={styles.miniBar} />
                </div>
                <svg class={styles.checkSvg} viewBox="0 0 26 26">
                  <path class={styles.checkPath} d="M6.2 13.4 L10.8 18 L19.8 8.2" />
                </svg>
              </div>
              <div class={styles.titleAnchor}>
                <span class={styles.title} data-loading-title>
                  {copy.titles[phase]}
                </span>
                <span class={[styles.elapsed, showElapsed && styles.elapsedVisible]} data-loading-elapsed>
                  {(elapsedMs / 1000).toFixed(1)}s
                </span>
              </div>
            </div>

            <div class={styles.timeline} role="list" aria-label={copy.progressLabel ?? '统计进度'}>
              {copy.steps.map((label, index) => [
                <div
                  key={`step-${index}`}
                  class={styles.step}
                  role="listitem"
                  data-timeline-step={index + 1}
                  data-status={steps[index]}
                >
                  <span class={styles.node}>
                    <span class={styles.num}>{index + 1}</span>
                    <svg class={styles.nodeCheck} viewBox="0 0 14 14" aria-hidden="true">
                      <path d="M2.6 7.3 L5.6 10.3 L11.4 3.8" />
                    </svg>
                  </span>
                  <span class={styles.stepLabel}>{label}</span>
                </div>,
                index < 2 ? (
                  <div
                    key={`conn-${index}`}
                    class={styles.connector}
                    data-timeline-connector={index + 1}
                    data-state={connectors[index]}
                    aria-hidden="true"
                  >
                    <span class={styles.connectorFill} />
                    <span class={styles.connectorSheen} />
                  </div>
                ) : null
              ])}
            </div>
            {cancelable && (
              <div
                class={[styles.actions, hideCancel && styles.actionsHidden]}
                aria-hidden={hideCancel ? 'true' : undefined}
              >
                <ElButton
                  size="small"
                  class={styles.cancelBtn}
                  disabled={hideCancel}
                  data-stat-loading-cancel
                  onClick={() => emit('cancel')}
                >
                  {cancelLabel}
                </ElButton>
              </div>
            )}
          </div>
        </div>
      );
    };
  }
});
