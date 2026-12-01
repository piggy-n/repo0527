import { ElMessage } from 'element-plus';
import type { SubmitResult } from '../composables/useDataQuery';
import type { DrawOutcome } from '../composables/useQueryResults';

// 提示的文案沿用旧页面；同样的提示合并显示
const options = (message: string) => ({ message, grouping: true });

/** 点"查询"或选好范围后的提示：不能查询的原因、选好了范围还没有勾着的图层 */
export function notifySubmit(result: SubmitResult): void {
  switch (result.kind) {
    case 'invalid':
      ElMessage.warning(options(result.reason));
      break;
    case 'scoped':
      ElMessage.success(options('范围已选好，请在资源里选择图层后点击查询'));
      break;
    case 'submitted':
      break;
  }
}

/** 空间类的查询画完了：报画了几个；失败的由结果面板显示 */
export function notifyDrawn(outcome: DrawOutcome): void {
  if (outcome.status !== 'success') {
    return;
  }
  if (outcome.total > 0) {
    ElMessage.success(options(`空间查询成功，已绘制 ${outcome.total} 个结果`));
  } else {
    ElMessage.warning(options('查询成功，但没有可绘制的空间结果'));
  }
}
