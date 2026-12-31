// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { defaultDynamicSseFactor, DistanceBudget } from './distance-budget';
import type { BudgetPose } from './error-scale';

const GB = 1024 * 1024 * 1024;
const FRAME = 1000 / 60;
const POSE: BudgetPose = { position: [0, 500, 0], direction: [0, -1, 0], height: 500 };

describe('DistanceBudget（距离优先自适应远景保护）', () => {
  it('默认基础系数：2 GB 及以下为 3.5，高于 2 GB 为 2', () => {
    expect(defaultDynamicSseFactor(GB)).toBe(3.5);
    expect(defaultDynamicSseFactor(2 * GB)).toBe(3.5);
    expect(defaultDynamicSseFactor(6 * GB)).toBe(2);
    expect(defaultDynamicSseFactor(12 * GB)).toBe(2);
  });

  it('已加载完毕且无拒绝时即使缓存占到 90% 也不盲目加码远景衰减', () => {
    const budget = new DistanceBudget(2 * GB, 3.5);
    const changing = budget.update(
      { refused: 0, cachedBytes: 1.8 * GB, pinnedBytes: 1.8 * GB, loading: 0, culled: 0 },
      POSE,
      FRAME
    );
    expect(changing).toBe(false);
    expect(budget.factor).toBe(3.5);
    expect(budget.locked).toBe(false);
  });

  it('仍在加载且缓存超 82% 时逐步加码远景衰减并锁定姿态，离开姿态且视锥在用回落才放松', () => {
    const budget = new DistanceBudget(2 * GB, 2);
    expect(
      budget.update({ refused: 0, cachedBytes: 1.7 * GB, pinnedBytes: 1.7 * GB, loading: 5, culled: 0 }, POSE, FRAME)
    ).toBe(true);
    expect(budget.factor).toBeCloseTo(2.3, 5);
    expect(budget.locked).toBe(true);

    // 同一姿态下即使在用降到 50% 也不收紧，防止先清后糊振荡
    const raised = budget.factor;
    expect(
      budget.update({ refused: 0, cachedBytes: 1.0 * GB, pinnedBytes: 1.0 * GB, loading: 0, culled: 0 }, POSE, FRAME)
    ).toBe(false);
    expect(budget.factor).toBe(raised);

    // 相机离开超过高度 25% 且视锥在用低于 65% 后平滑回落
    const moved: BudgetPose = { ...POSE, position: [200, 500, 0] };
    expect(
      budget.update({ refused: 0, cachedBytes: 1.0 * GB, pinnedBytes: 1.0 * GB, loading: 0, culled: 0 }, moved, FRAME)
    ).toBe(true);
    expect(budget.factor).toBeLessThan(raised);
    expect(budget.locked).toBe(false);
  });

  it('工作站档 LRU 下限占硬上限 75% 时，离开密集区后按视锥在用字节正常回落而不锁死高衰减', () => {
    const budget = new DistanceBudget(12 * GB, 2);
    expect(
      budget.update({ refused: 0, cachedBytes: 10.5 * GB, pinnedBytes: 10 * GB, loading: 4, culled: 0 }, POSE, FRAME)
    ).toBe(true);
    const raised = budget.factor;
    expect(raised).toBeGreaterThan(2);

    // 飞离密集区：LRU 保留 minBytesSize = 9 GB（75%），但视锥实际在用 pinnedBytes 已降到 2 GB（16.7%）
    const moved: BudgetPose = { ...POSE, position: [200, 500, 0] };
    expect(
      budget.update({ refused: 0, cachedBytes: 9 * GB, pinnedBytes: 2 * GB, loading: 0, culled: 0 }, moved, FRAME)
    ).toBe(true);
    expect(budget.factor).toBeLessThan(raised);
    expect(budget.locked).toBe(false);
  });

  it('加码达到上限 +4 后标记 saturated，停止请求重画并交给全局 ErrorScale 兜底', () => {
    const budget = new DistanceBudget(2 * GB, 2);
    let changing = true;
    for (let frame = 0; frame < 30 && changing; frame++) {
      changing = budget.update(
        { refused: 3, cachedBytes: 1.9 * GB, pinnedBytes: 1.9 * GB, loading: 5, culled: 0 },
        POSE,
        FRAME
      );
    }
    expect(budget.saturated).toBe(true);
    expect(budget.factor).toBe(6);
    expect(
      budget.update({ refused: 3, cachedBytes: 1.9 * GB, pinnedBytes: 1.9 * GB, loading: 5, culled: 0 }, POSE, FRAME)
    ).toBe(false);
  });
});
