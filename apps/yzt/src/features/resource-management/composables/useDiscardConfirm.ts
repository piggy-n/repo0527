import { onScopeDispose, readonly, ref } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';

interface DiscardConfirmOptions {
  /** 有没有未保存的修改 */
  dirty: () => boolean;
  /** 进行中的写入（保存、导入）期间不能离开 */
  busy: () => boolean;
}

/**
 * 离开编辑前的确认：有未保存的修改时等用户回答，确认框由页面显示（DiscardChangesDialog），回答经 answerDiscard 交回。
 * 同一时间只有一个确认，后来的离开请求直接不允许，不共用前一次的回答；作用域销毁或换了会话都算不放弃
 */
export function useDiscardConfirm(options: DiscardConfirmOptions) {
  const sessionGuard = useSessionGuard();
  // 正在等用户回答是否放弃修改
  const confirming = ref(false);
  let resolveDiscard: ((discard: boolean) => void) | undefined;
  let disposed = false;

  function answerDiscard(discard: boolean) {
    confirming.value = false;
    resolveDiscard?.(discard);
    resolveDiscard = undefined;
  }

  onScopeDispose(() => {
    disposed = true;
    answerDiscard(false);
  });

  /** 能否离开当前编辑：没有未保存的修改时直接允许 */
  async function allowLeave(): Promise<boolean> {
    if (disposed || options.busy() || confirming.value) {
      return false;
    }
    if (!options.dirty()) {
      return true;
    }
    const token = sessionGuard.capture();
    confirming.value = true;
    const discard = await new Promise<boolean>(resolve => {
      resolveDiscard = resolve;
    });
    return discard && !disposed && sessionGuard.isCurrent(token);
  }

  return { confirming: readonly(confirming), allowLeave, answerDiscard };
}
