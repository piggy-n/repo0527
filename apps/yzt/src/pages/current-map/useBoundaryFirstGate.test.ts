import type { SourceActivities, SourceActivity, ViewKind } from '@mx/map-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, shallowRef } from 'vue';
import { EMPTY_RESOURCE_LAYERS, type ResourceLayersState } from '@/features/resource-map/resource-layers';
import type { BoundaryState } from '@/shared/map/boundary/boundary-style';
import type { BoundaryLoadStatus } from '@/shared/map/boundary/useBoundaries';
import { useBoundaryFirstGate } from './useBoundaryFirstGate';

const LOADING_ACTIVITY: SourceActivity = { requested: 2, loaded: 0, failed: 0, startedAt: 10, finishedAt: null };
const DONE_ACTIVITY: SourceActivity = { requested: 2, loaded: 2, failed: 0, startedAt: 10, finishedAt: 90 };

function createFixture(overrides?: {
  status?: BoundaryLoadStatus;
  visible?: BoundaryState['visible'];
  viewReady?: boolean;
  dimension?: ViewKind;
  interacted?: boolean;
  maxWaitMs?: number;
  paintGraceMs?: number;
}) {
  const status = ref<BoundaryLoadStatus>(overrides?.status ?? 'loading');
  const visible = shallowRef<BoundaryState['visible']>(
    overrides?.visible ?? { province: true, city: false, county: false }
  );
  const viewReady = ref(overrides?.viewReady ?? false);
  const dimension = ref<ViewKind>(overrides?.dimension ?? '2d');
  const interacted = ref(overrides?.interacted ?? false);
  const sourceActivity = shallowRef<SourceActivities>(new Map());
  const resourcesState = shallowRef<ResourceLayersState>(EMPTY_RESOURCE_LAYERS);
  const scope = effectScope();
  const gate = scope.run(() =>
    useBoundaryFirstGate({
      boundaries: { status, visible },
      sourceActivity,
      viewReady: () => viewReady.value,
      dimension,
      resourcesState,
      interacted: () => interacted.value,
      maxWaitMs: overrides?.maxWaitMs,
      paintGraceMs: overrides?.paintGraceMs
    })
  );
  if (!gate) {
    throw new Error('未能创建闸门');
  }
  return { scope, gate, status, visible, viewReady, dimension, interacted, sourceActivity, resourcesState };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('useBoundaryFirstGate', () => {
  it('边界加载期间暂缓业务图层，边界切片完成并绘制两帧后自动放行且不再重新关闭', async () => {
    vi.useFakeTimers();
    const fixture = createFixture();
    expect(fixture.gate.holding.value).toBe(true);

    // 视图就绪但边界尚未返回：继续等待
    fixture.viewReady.value = true;
    await nextTick();
    expect(fixture.gate.holding.value).toBe(true);

    // 边界数据到达，MapLibre 开始切片（未完成）：继续等待且不触发无事件兜底
    fixture.status.value = 'ready';
    await nextTick();
    fixture.sourceActivity.value = new Map([['boundaries-province', LOADING_ACTIVITY]]);
    await nextTick();
    vi.advanceTimersByTime(500);
    expect(fixture.gate.holding.value).toBe(true);

    // 边界切片完成：等两帧合成后放行
    fixture.sourceActivity.value = new Map([['boundaries-province', DONE_ACTIVITY]]);
    await nextTick();
    expect(fixture.gate.holding.value).toBe(true);
    vi.advanceTimersByTime(40);
    expect(fixture.gate.holding.value).toBe(false);

    // 一次性闸门：放行后即使边界切回加载中也不再暂缓
    fixture.status.value = 'loading';
    await nextTick();
    expect(fixture.gate.holding.value).toBe(false);
    fixture.scope.stop();
  });

  it('无切片事件（如单测假地图）时，在边界与视图均就绪后经短兜底与两帧自动放行', async () => {
    vi.useFakeTimers();
    const fixture = createFixture({ paintGraceMs: 120 });

    fixture.viewReady.value = true;
    fixture.status.value = 'ready';
    await nextTick();
    expect(fixture.gate.holding.value).toBe(true);

    vi.advanceTimersByTime(119);
    expect(fixture.gate.holding.value).toBe(true);

    vi.advanceTimersByTime(50);
    expect(fixture.gate.holding.value).toBe(false);
    fixture.scope.stop();
  });

  it('多级边界中某一级无切片事件（如命中缓存）或切换显示级别时，经短兜底放行而非卡满 maxWaitMs', async () => {
    vi.useFakeTimers();
    const multi = createFixture({
      visible: { province: true, city: true, county: false },
      paintGraceMs: 120,
      maxWaitMs: 1500
    });
    multi.viewReady.value = true;
    multi.status.value = 'ready';
    await nextTick();
    // 省界产生加载与完成事件，市界始终无切片事件
    multi.sourceActivity.value = new Map([['boundaries-province', LOADING_ACTIVITY]]);
    await nextTick();
    vi.advanceTimersByTime(300);
    expect(multi.gate.holding.value).toBe(true);

    multi.sourceActivity.value = new Map([['boundaries-province', DONE_ACTIVITY]]);
    await nextTick();
    vi.advanceTimersByTime(119);
    expect(multi.gate.holding.value).toBe(true);
    vi.advanceTimersByTime(60);
    expect(multi.gate.holding.value).toBe(false);
    multi.scope.stop();

    // 省界加载期间偏好切为仅市界且市界无事件：不锁死到 maxWaitMs
    const switched = createFixture({ paintGraceMs: 120, maxWaitMs: 1500 });
    switched.viewReady.value = true;
    switched.status.value = 'ready';
    await nextTick();
    switched.sourceActivity.value = new Map([['boundaries-province', LOADING_ACTIVITY]]);
    await nextTick();
    switched.visible.value = { province: false, city: true, county: false };
    await nextTick();
    vi.advanceTimersByTime(180);
    expect(switched.gate.holding.value).toBe(false);
    switched.scope.stop();
  });

  it('弱网超时到达保护上限时自动放行，不让业务图层无限期等待边界', () => {
    vi.useFakeTimers();
    const fixture = createFixture({ maxWaitMs: 1500 });
    expect(fixture.gate.holding.value).toBe(true);

    vi.advanceTimersByTime(1499);
    expect(fixture.gate.holding.value).toBe(true);

    vi.advanceTimersByTime(1);
    expect(fixture.gate.holding.value).toBe(false);
    fixture.scope.stop();
  });

  it('边界加载失败或全部隐藏时立即放行', async () => {
    const failed = createFixture();
    failed.status.value = 'failed';
    await nextTick();
    expect(failed.gate.holding.value).toBe(false);
    failed.scope.stop();

    const hidden = createFixture();
    hidden.visible.value = { province: false, city: false, county: false };
    await nextTick();
    expect(hidden.gate.holding.value).toBe(false);
    hidden.scope.stop();

    const initiallyHidden = createFixture({ visible: { province: false, city: false, county: false } });
    expect(initiallyHidden.gate.holding.value).toBe(false);
    initiallyHidden.scope.stop();
  });

  it('首次目录合并保持等待，但后续用户操作图层、切三维或触发交互时立即放行', async () => {
    const catalog = { categories: [], resources: new Map(), problems: [] };
    const byLayer = createFixture();
    // 首次目录到达不打断边界优先
    byLayer.resourcesState.value = { catalog, displays: new Map(), order: [] };
    await nextTick();
    expect(byLayer.gate.holding.value).toBe(true);
    // 用户再次修改图层状态立即放行
    byLayer.resourcesState.value = { catalog, displays: new Map(), order: ['bgdc_dltb'] };
    await nextTick();
    expect(byLayer.gate.holding.value).toBe(false);
    byLayer.scope.stop();

    const by3d = createFixture();
    by3d.dimension.value = '3d';
    await nextTick();
    expect(by3d.gate.holding.value).toBe(false);
    by3d.scope.stop();

    const byInteraction = createFixture();
    byInteraction.interacted.value = true;
    await nextTick();
    expect(byInteraction.gate.holding.value).toBe(false);
    byInteraction.scope.stop();
  });

  it('作用域销毁时清理等待定时器，不再触发状态变更', () => {
    vi.useFakeTimers();
    const fixture = createFixture({ maxWaitMs: 1500 });
    expect(fixture.gate.holding.value).toBe(true);

    fixture.scope.stop();
    vi.advanceTimersByTime(2000);
    expect(fixture.gate.holding.value).toBe(true);
  });
});
