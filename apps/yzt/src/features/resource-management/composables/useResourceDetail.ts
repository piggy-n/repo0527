import { computed, readonly, shallowRef, watch } from 'vue';
import { useSessionStore } from '@/shared/auth/session-store';
import type { ResourceRecord } from '../api';
import { useResourceDetailQuery } from '../queries';

/** 正在查看的资源：从列表打开时的行，标题在详情加载前就能显示 */
interface DetailTarget {
  id: string;
  name: string;
  year: number | null;
}

/** 资源详情（只读）：读取由查询负责，这里只记正在看哪个资源；不渲染、不提示 */
export function useResourceDetail() {
  const session = useSessionStore();
  const target = shallowRef<DetailTarget | null>(null);
  const query = useResourceDetailQuery(() => target.value?.id ?? null);
  // 换资源的当轮查询还是旧资源的结果，按 ID 核对后才显示
  const detail = computed(() => (query.data.value?.id === target.value?.id ? query.data.value?.detail : undefined));

  // 换会话时不保留上一个会话正在看的资源
  watch(
    () => session.token,
    () => {
      target.value = null;
    },
    { flush: 'sync' }
  );

  function open(row: ResourceRecord) {
    target.value = { id: row.id, name: row.name, year: row.year };
  }

  /** 返回列表 */
  function close() {
    target.value = null;
  }

  return { target: readonly(target), detail, query, open, close };
}
