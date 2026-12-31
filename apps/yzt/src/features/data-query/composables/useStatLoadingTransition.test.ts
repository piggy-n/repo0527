// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, effectScope, nextTick, ref } from 'vue';
import type { StatViewState } from './useResultStatistics';
import { useStatLoadingTransition } from './useStatLoadingTransition';

describe('useStatLoadingTransition 过渡与计时器重置', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('前一次查询尚未返回时再次触发新查询（triggerId 递增），耗时立即归零重新从 0.0s 计时', async () => {
    const scope = effectScope();
    const state = ref<{ readonly kind: StatViewState['kind'] }>({ kind: 'loading' });
    const fetching = ref(true);
    const enabled = ref(true);
    const triggerId = ref(1);
    const targetKey = ref<string | null>('bgdc_dltb_2025');

    const transition = scope.run(() =>
      useStatLoadingTransition({
        state: computed(() => state.value),
        fetching: computed(() => fetching.value),
        enabled: computed(() => enabled.value),
        triggerId: computed(() => triggerId.value),
        targetKey: computed(() => targetKey.value)
      })
    );
    expect(transition).toBeDefined();
    if (!transition) {
      return;
    }

    try {
      // 第一次查询跑了 1.6s
      vi.advanceTimersByTime(1600);
      expect(transition.phase.value).toBe('loading');
      expect(transition.elapsedMs.value).toBeGreaterThanOrEqual(1500);

      // 未返回时再次发起新查询：耗时立即归零，不继续从 1.6s 累加
      triggerId.value = 2;
      await nextTick();
      expect(transition.phase.value).toBe('starting');
      expect(transition.elapsedMs.value).toBe(0);

      vi.advanceTimersByTime(500);
      expect(transition.phase.value).toBe('loading');
      expect(transition.elapsedMs.value).toBeLessThan(700);
      expect(transition.elapsedMs.value).toBeGreaterThanOrEqual(400);
    } finally {
      scope.stop();
    }
  });

  it('处于 completing 完成过渡阶段时新请求到来，立即取消旧完成定时器并归零重启加载计时', async () => {
    const scope = effectScope();
    const state = ref<{ readonly kind: StatViewState['kind'] }>({ kind: 'loading' });
    const fetching = ref(true);
    const enabled = ref(true);
    const triggerId = ref(0);
    const targetKey = ref<string | null>('bgdc_dltb_2025');

    const transition = scope.run(() =>
      useStatLoadingTransition({
        state: computed(() => state.value),
        fetching: computed(() => fetching.value),
        enabled: computed(() => enabled.value),
        triggerId: computed(() => triggerId.value),
        targetKey: computed(() => targetKey.value)
      })
    );
    if (!transition) {
      return;
    }

    try {
      // 第一次查询完成进入 completing 阶段
      vi.advanceTimersByTime(800);
      expect(transition.elapsedMs.value).toBeGreaterThanOrEqual(700);
      state.value = { kind: 'ready' };
      fetching.value = false;
      await nextTick();
      vi.advanceTimersByTime(0);
      expect(transition.phase.value).toBe('completing');

      // 在 completing 640ms 动画尚未结束时发起第二次请求（无 triggerId 递增，如直接切维度）
      vi.advanceTimersByTime(100);
      state.value = { kind: 'loading' };
      fetching.value = true;
      await nextTick();
      expect(transition.phase.value).toBe('starting');
      expect(transition.elapsedMs.value).toBe(0);

      // 超过旧 completing 剩余时间后不应被旧定时器误清为 null，且耗时从 0 重新累积
      vi.advanceTimersByTime(600);
      expect(transition.phase.value).toBe('loading');
      expect(transition.elapsedMs.value).toBeGreaterThanOrEqual(500);
      expect(transition.elapsedMs.value).toBeLessThan(700);
    } finally {
      scope.stop();
    }
  });

  it('enabled 切为 false 时立即停止并归零后台计时器；重新启用后从 0.0s 重新计时', async () => {
    const scope = effectScope();
    const state = ref<{ readonly kind: StatViewState['kind'] }>({ kind: 'loading' });
    const fetching = ref(true);
    const enabled = ref(true);
    const triggerId = ref(1);
    const targetKey = ref<string | null>('bgdc_dltb_2025');

    const transition = scope.run(() =>
      useStatLoadingTransition({
        state: computed(() => state.value),
        fetching: computed(() => fetching.value),
        enabled: computed(() => enabled.value),
        triggerId: computed(() => triggerId.value),
        targetKey: computed(() => targetKey.value)
      })
    );
    if (!transition) {
      return;
    }

    try {
      vi.advanceTimersByTime(1500);
      expect(transition.elapsedMs.value).toBeGreaterThanOrEqual(1400);

      // 面板收起或切离视图（enabled -> false）：计时器立即停止并归零，后台经过 5 秒也不累加
      enabled.value = false;
      await nextTick();
      expect(transition.phase.value).toBeNull();
      expect(transition.elapsedMs.value).toBe(0);

      vi.advanceTimersByTime(5000);
      expect(transition.elapsedMs.value).toBe(0);

      // 重新展开并仍在加载：从 0.0s 重新计时
      enabled.value = true;
      await nextTick();
      expect(transition.phase.value).toBe('starting');
      expect(transition.elapsedMs.value).toBe(0);

      vi.advanceTimersByTime(500);
      expect(transition.phase.value).toBe('loading');
      expect(transition.elapsedMs.value).toBeLessThan(700);
    } finally {
      scope.stop();
    }
  });

  it('切换至已就绪的新对象页签时，即使目标对象 triggerId 更大也不误播加载动画', async () => {
    const scope = effectScope();
    const state = ref<{ readonly kind: StatViewState['kind'] }>({ kind: 'ready' });
    const fetching = ref(false);
    const enabled = ref(true);
    const triggerId = ref(1);
    const targetKey = ref<string | null>('layer_a');

    const transition = scope.run(() =>
      useStatLoadingTransition({
        state: computed(() => state.value),
        fetching: computed(() => fetching.value),
        enabled: computed(() => enabled.value),
        triggerId: computed(() => triggerId.value),
        targetKey: computed(() => targetKey.value)
      })
    );
    if (!transition) {
      return;
    }

    try {
      expect(transition.phase.value).toBeNull();

      // 切到已缓存就绪且历史 runId 更大的对象 B
      targetKey.value = 'layer_b';
      triggerId.value = 5;
      await nextTick();
      expect(transition.phase.value).toBeNull();
    } finally {
      scope.stop();
    }
  });
});
