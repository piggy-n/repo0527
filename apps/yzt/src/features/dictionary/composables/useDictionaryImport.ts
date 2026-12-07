import { onScopeDispose, shallowRef, watch } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import { useSessionStore } from '@/shared/auth/session-store';
import { useImportDictionaryItemsMutation } from '@/shared/dictionary/queries';
import { validateExcelFile } from '@/shared/file-transfer/excel';
import { ApiError } from '@/shared/http/errors';

/** 一次导入的结果；null 表示没有开始（这个分类已在导入），或页面销毁、换会话后不再报告 */
export type DictionaryImportResult = { kind: 'done' } | { kind: 'error'; message: string } | null;

// 这几种失败不知道服务端有没有执行（请求可能已经到达），不能直接说失败
const UNCERTAIN_FAILURES: ReadonlySet<ApiError['kind']> = new Set([
  'network',
  'timeout',
  'canceled',
  'invalid-response'
]);

function failureMessage(cause: unknown): string {
  if (!(cause instanceof ApiError)) {
    return '导入失败，请重试';
  }
  return UNCERTAIN_FAILURES.has(cause.kind) ? '导入结果未确认，请刷新后核对' : cause.message;
}

/**
 * 字典分类的 Excel 导入（服务端写操作）：按分类防重复，不随页面销毁取消；不渲染、不提示，结果交给组件。
 * 选的文件不合格时不发请求，直接给出原因
 */
export function useDictionaryImport() {
  const mutation = useImportDictionaryItemsMutation();
  const session = useSessionStore();
  const sessionGuard = useSessionGuard();
  // 正在导入的分类 ID；整体替换，界面跟着更新
  const importing = shallowRef<ReadonlySet<string>>(new Set());
  let disposed = false;

  function mark(categoryId: string, active: boolean) {
    const next = new Set(importing.value);
    if (active) {
      next.add(categoryId);
    } else {
      next.delete(categoryId);
    }
    importing.value = next;
  }

  // 换会话：旧会话的导入不再显示进行中
  watch(
    () => session.token,
    () => {
      importing.value = new Set();
    },
    { flush: 'sync' }
  );
  onScopeDispose(() => {
    disposed = true;
  });

  async function start(categoryId: string, file: File): Promise<DictionaryImportResult> {
    if (disposed || importing.value.has(categoryId)) {
      return null;
    }
    const invalid = validateExcelFile(file);
    if (invalid) {
      return { kind: 'error', message: invalid };
    }
    const token = sessionGuard.capture();
    const isCurrent = () => !disposed && sessionGuard.isCurrent(token);
    // 未登录时不开始：否则收尾时核对不过，这个分类会一直显示导入中
    if (!isCurrent()) {
      return null;
    }
    mark(categoryId, true);
    try {
      await mutation.mutateAsync({ categoryId, file, token });
      return isCurrent() ? { kind: 'done' } : null;
    } catch (cause) {
      return isCurrent() ? { kind: 'error', message: failureMessage(cause) } : null;
    } finally {
      if (isCurrent()) {
        mark(categoryId, false);
      }
    }
  }

  return {
    isImporting: (categoryId: string) => importing.value.has(categoryId),
    start
  };
}
