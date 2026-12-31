// 距离优先的自适应远景显存保护（ADR 0200）：
// 缓存吃紧时先加码远景动态 SSE 衰减（在全局 ErrorScale 之前释放远景显存）并按相机姿态单调锁定，
// 保护近景建筑清晰度并杜绝同一视角下“先清后糊”来回振荡
import { type BudgetPose, movedAway } from './error-scale';

/** 这一帧的距离自适应输入 */
export interface DistancePressure {
  readonly refused: number;
  readonly cachedBytes: number;
  readonly pinnedBytes: number;
  readonly loading: number;
  readonly culled: number;
}

const FRAME_MS = 1000 / 60;
const MAX_ELAPSED_MS = 100;
// 额外加码的远景衰减上限（叠加在档位基础系数之上）
const MAX_EXTRA_FACTOR = 4;
// 仍在加载且缓存越过 82% 时提前收紧远景，早于 88% 全局软水位触发
const HIGH_WATER_RATIO = 0.82;
// 离开锁定姿态且视锥在用字节回落到 65% 以下后平缓恢复远景精细度
const LOW_WATER_RATIO = 0.65;
const RAISE_STEP_PER_FRAME = 0.3;
const LOWER_STEP_RATIO = 0.35;

/** 按缓存上限推导默认的远景衰减基础系数：2 GB 及以下取 3.5（紧显存零回退），以上取 2 */
export function defaultDynamicSseFactor(cacheLimitBytes: number): number {
  const twoGigabytes = 2 * 1024 * 1024 * 1024;
  return cacheLimitBytes <= twoGigabytes ? 3.5 : 2;
}

/** 距离优先自适应预算控制器：不碰瓦片库与 Three，纯状态机便于单元测试 */
export class DistanceBudget {
  #hardBytes: number;
  #baseFactor: number;
  #extra = 0;
  #floor = 0;
  #lockedAt: BudgetPose | null = null;

  constructor(hardBytes: number, baseFactor: number) {
    this.#hardBytes = hardBytes;
    this.#baseFactor = baseFactor;
  }

  /** 当前生效的总远景动态 SSE 衰减系数（基础值 + 自适应加码） */
  get factor(): number {
    return this.#baseFactor + this.#extra;
  }

  get baseFactor(): number {
    return this.#baseFactor;
  }

  get extra(): number {
    return this.#extra;
  }

  /** 远景让步已达上限：若显存仍超载，再交由全局 ErrorScale 兜底 */
  get saturated(): boolean {
    return this.#extra >= MAX_EXTRA_FACTOR;
  }

  get locked(): boolean {
    return this.#lockedAt !== null;
  }

  setBudget(hardBytes: number, baseFactor: number): void {
    this.#hardBytes = hardBytes;
    this.#baseFactor = baseFactor;
    this.release();
  }

  /** 内容变化或切换预算时解锁并归零额外衰减 */
  release(): void {
    this.#extra = 0;
    this.#floor = 0;
    this.#lockedAt = null;
  }

  /** 一帧更新；返回 true 表示衰减系数仍在变化，渲染器应继续重画 */
  update(pressure: DistancePressure, pose: BudgetPose, elapsedMs: number): boolean {
    if (this.#lockedAt && movedAway(this.#lockedAt, pose)) {
      this.#lockedAt = null;
      this.#floor = 0;
    }
    const cacheRatio = this.#hardBytes > 0 ? pressure.cachedBytes / this.#hardBytes : 0;
    const pinnedRatio = this.#hardBytes > 0 ? pressure.pinnedBytes / this.#hardBytes : 0;
    const step = RAISE_STEP_PER_FRAME * (Math.min(elapsedMs, MAX_ELAPSED_MS) / FRAME_MS);
    const underLoad =
      pressure.refused > 0 || (cacheRatio > HIGH_WATER_RATIO && (pressure.loading > 0 || pressure.culled > 0));
    if (underLoad) {
      this.#lockedAt = pose;
      if (this.#extra < MAX_EXTRA_FACTOR) {
        this.#extra = Math.min(MAX_EXTRA_FACTOR, this.#extra + step);
        this.#floor = this.#extra;
        return true;
      }
      this.#floor = MAX_EXTRA_FACTOR;
      return false;
    }
    if (this.#extra > this.#floor && pinnedRatio < LOW_WATER_RATIO && pressure.refused === 0) {
      this.#extra = Math.max(this.#floor, this.#extra - step * LOWER_STEP_RATIO);
      return true;
    }
    return false;
  }
}
