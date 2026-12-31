import { type ComputedRef, onScopeDispose, readonly, type Ref, ref, watch } from 'vue';
import type { StatLoadingPhase } from '../components/StatLoadingPanel';
import type { StatViewState } from './useResultStatistics';

// 统一 Loading 过渡面板各阶段时长（ms）：起始 → 加载中 → 完成打勾 → 柔和淡出
const STARTING_DURATION_MS = 220;
const MIN_LOADING_DURATION_MS = 180;
const COMPLETING_HOLD_MS = 460;
const EXITING_DURATION_MS = 180;
const ELAPSED_TICK_MS = 100;

export interface StatLoadingTransitionOptions {
  /** 当前视图状态机（仅读取 kind 驱动过渡，供统计图表、自定义统计与属性表格共用） */
  readonly state: ComputedRef<{ readonly kind: StatViewState['kind'] }>;
  /** 聚合请求是否正在进行（含 refetch） */
  readonly fetching: ComputedRef<boolean>;
  /** 当前是否允许展示统一 Loading 面板（如自定义统计等待元数据阶段为 false） */
  readonly enabled: ComputedRef<boolean>;
  /** 主动触发序号（递增时重新启动 4 阶段过渡） */
  readonly triggerId: ComputedRef<number>;
  /** 当前查询对象标识（切换对象时清理上一对象的过渡计时器） */
  readonly targetKey: ComputedRef<string | null>;
}

export interface StatLoadingTransition {
  /** 当前处于过渡面板时的阶段；null 表示不展示过渡面板 */
  readonly phase: Readonly<Ref<StatLoadingPhase | null>>;
  /** 完成打勾后的淡出态 */
  readonly exiting: Readonly<Ref<boolean>>;
  /** 本轮计算已持续耗时（ms） */
  readonly elapsedMs: Readonly<Ref<number>>;
  /** 是否在本次过渡刚结束时为结果区施加轻盈上浮入场 */
  readonly revealAnimated: Readonly<Ref<boolean>>;
  /** 立即中止当前过渡动画与计时器，并在当次请求彻底落定前抑制重复弹出 */
  readonly cancel: () => void;
}

/**
 * 统计图表与自定义统计共用的 4 阶段 Loading 过渡控制器：
 * 保证跨 starting → loading → completing 期间复用同一常驻面板不重绘闪烁，并在组件卸载或切对象时清理计时器
 */
export function useStatLoadingTransition({
  state,
  fetching,
  enabled,
  triggerId,
  targetKey
}: StatLoadingTransitionOptions): StatLoadingTransition {
  const phase = ref<StatLoadingPhase | null>(null);
  const exiting = ref(false);
  const elapsedMs = ref(0);
  const revealAnimated = ref(false);
  let phaseTimers: ReturnType<typeof setTimeout>[] = [];
  let elapsedTimer: ReturnType<typeof setInterval> | null = null;
  let runStartedAt = 0;
  let loadingEnteredAt = 0;
  let completionScheduled = false;
  let suppressedUntilIdle = false;

  function clearPhaseTimers(): void {
    for (const timer of phaseTimers) {
      clearTimeout(timer);
    }
    phaseTimers = [];
    if (elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  function resetTransition(): void {
    clearPhaseTimers();
    phase.value = null;
    exiting.value = false;
    elapsedMs.value = 0;
    completionScheduled = false;
  }

  function scheduleTimer(callback: () => void, delayMs: number): void {
    const id = setTimeout(() => {
      phaseTimers = phaseTimers.filter(item => item !== id);
      callback();
    }, delayMs);
    phaseTimers.push(id);
  }

  function maybeCompleteTransition(): void {
    if (phase.value === null) {
      return;
    }
    const current = state.value;
    const isFetching = fetching.value;
    if (
      current.kind === 'error' ||
      current.kind === 'idle' ||
      current.kind === 'scope-error' ||
      current.kind === 'unsupported-layer' ||
      current.kind === 'no-conditions' ||
      current.kind === 'no-fields' ||
      current.kind === 'no-indicators'
    ) {
      if (current.kind !== 'error' || !isFetching) {
        resetTransition();
      }
      return;
    }
    if ((current.kind !== 'ready' && current.kind !== 'empty') || isFetching) {
      return;
    }
    if (phase.value !== 'loading' || completionScheduled) {
      return;
    }
    completionScheduled = true;
    const remaining = Math.max(0, MIN_LOADING_DURATION_MS - (Date.now() - loadingEnteredAt));
    scheduleTimer(() => {
      if (elapsedTimer !== null) {
        clearInterval(elapsedTimer);
        elapsedTimer = null;
      }
      phase.value = 'completing';
      scheduleTimer(() => {
        exiting.value = true;
      }, COMPLETING_HOLD_MS);
      scheduleTimer(() => {
        phase.value = null;
        exiting.value = false;
        elapsedMs.value = 0;
        completionScheduled = false;
        revealAnimated.value = true;
      }, COMPLETING_HOLD_MS + EXITING_DURATION_MS);
    }, remaining);
  }

  function beginLoadingTransition(): void {
    clearPhaseTimers();
    suppressedUntilIdle = false;
    phase.value = 'starting';
    exiting.value = false;
    elapsedMs.value = 0;
    completionScheduled = false;
    revealAnimated.value = false;
    runStartedAt = Date.now();
    loadingEnteredAt = runStartedAt;
    scheduleTimer(() => {
      phase.value = 'loading';
      loadingEnteredAt = Date.now();
      elapsedTimer = setInterval(() => {
        elapsedMs.value = Math.max(0, Date.now() - runStartedAt);
      }, ELAPSED_TICK_MS);
      maybeCompleteTransition();
    }, STARTING_DURATION_MS);
  }

  function cancel(): void {
    resetTransition();
    revealAnimated.value = false;
    suppressedUntilIdle = fetching.value || state.value.kind === 'loading';
  }

  // 切换查询对象时清理上一对象的过渡计时器；同一对象下主动触发序号递增时立即归零从 0.0s 重启 4 阶段过渡
  watch([targetKey, triggerId], ([nextKey, nextTrigger], [prevKey, prevTrigger]) => {
    if (nextKey !== prevKey) {
      suppressedUntilIdle = false;
      resetTransition();
      revealAnimated.value = false;
      if (enabled.value && (state.value.kind === 'loading' || fetching.value)) {
        beginLoadingTransition();
      }
      return;
    }
    if (nextTrigger > prevTrigger && nextTrigger > 0 && enabled.value) {
      beginLoadingTransition();
    }
  });

  watch(
    [state, fetching, enabled],
    ([current, isFetching, isEnabled]) => {
      if (!isEnabled) {
        suppressedUntilIdle = false;
        if (phase.value !== null) {
          resetTransition();
        }
        return;
      }
      if (suppressedUntilIdle) {
        if (!isFetching && current.kind !== 'loading') {
          suppressedUntilIdle = false;
        }
        return;
      }
      if (phase.value === 'completing' && (current.kind === 'loading' || isFetching)) {
        beginLoadingTransition();
        return;
      }
      if (phase.value !== null) {
        maybeCompleteTransition();
        return;
      }
      if (current.kind === 'loading' || isFetching) {
        beginLoadingTransition();
      }
    },
    { immediate: true }
  );

  onScopeDispose(clearPhaseTimers);

  return {
    phase: readonly(phase),
    exiting: readonly(exiting),
    elapsedMs: readonly(elapsedMs),
    revealAnimated: readonly(revealAnimated),
    cancel
  };
}
