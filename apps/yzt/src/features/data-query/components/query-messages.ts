import { ElMessage } from 'element-plus';
import type { RemovedResults, SubmitResult } from '../composables/useDataQuery';
import type { LayerToggle } from '../composables/useQueryLayers';
import type { DrawOutcome } from '../composables/useQueryResults';
import { MAX_QUERY_OBJECTS } from '../result-layers';

// 提示的文案沿用旧页面；同样的提示合并显示
const options = (message: string) => ({ message, grouping: true });

/** 点"查询""提问"的提示：不能查询的原因 */
export function notifySubmit(result: SubmitResult): void {
  if (result.kind === 'invalid') {
    ElMessage.warning(options(result.reason));
  }
}

/** 加入查询对象超过上限，整批没加（ADR 0188） */
export function notifyLayerToggle(result: LayerToggle): void {
  if (result === 'full') {
    ElMessage.warning(options(`最多 ${MAX_QUERY_OBJECTS} 个查询对象，请先移除`));
  }
}

/** 移出了查过的对象：一次一条，几个对象时合并（用户 2026-12-09） */
export function notifyRemovedResults({ labels }: RemovedResults): void {
  const names = labels.length > 2 ? `${labels.slice(0, 2).join('、')} 等 ${labels.length} 个资源` : labels.join('、');
  ElMessage.info(options(`已移除 ${names} 的查询结果`));
}

/** 空间类的查询画完了：报画了几个；部分失败时明确提示失败图层数，全部失败的由结果面板显示 */
export function notifyDrawn(outcome: DrawOutcome): void {
  if (outcome.status === 'error') {
    return;
  }
  if (outcome.status === 'partial') {
    const message =
      outcome.total > 0
        ? `已绘制 ${outcome.total} 个结果，${outcome.failed} 个图层加载失败`
        : `查询完成，${outcome.failed} 个图层加载失败`;
    ElMessage.warning(options(message));
    return;
  }
  if (outcome.total > 0) {
    ElMessage.success(options(`空间查询成功，已绘制 ${outcome.total} 个结果`));
  } else {
    ElMessage.warning(options('查询成功，但没有可绘制的空间结果'));
  }
}
