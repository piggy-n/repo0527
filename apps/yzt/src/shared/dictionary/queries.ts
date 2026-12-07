import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, type MaybeRefOrGetter, toValue } from 'vue';
import { useSessionGuard } from '../auth/session-guard';
import {
  addDictionaryItem,
  addDictionaryNode,
  deleteDictionaryItem,
  deleteDictionaryNode,
  type DictionaryCategory,
  type DictionaryItem,
  type DictionaryItemAddInput,
  type DictionaryItemEditInput,
  type DictionaryNodeAddInput,
  type DictionaryNodeEditInput,
  editDictionaryItem,
  editDictionaryNode,
  fetchDictionaryItems,
  fetchDictionaryTree,
  importDictionaryItems
} from './api';

/** 字典模块的 query key 只在这里拼；字典项管理和资源查询配置共用缓存 */
export const dictionaryKeys = {
  all: ['dictionary'] as const,
  trees: () => [...dictionaryKeys.all, 'tree'] as const,
  tree: (keyword: string | null = '') => [...dictionaryKeys.trees(), keyword] as const,
  itemsAll: () => [...dictionaryKeys.all, 'items'] as const,
  items: (categoryId: string | null) => [...dictionaryKeys.itemsAll(), categoryId] as const
};

/** 分类/字典树；keyword 为空时复用全量树缓存，非空时传给后端 keyword 搜索；enabled 为 false 时使用独立 null key 避免与活跃查询冲突 */
export function useDictionaryTreeQuery(
  keyword?: MaybeRefOrGetter<string>,
  enabled: MaybeRefOrGetter<boolean> = true
) {
  return useQuery(computed(() => {
    const active = toValue(enabled);
    const current = toValue(keyword)?.trim() ?? '';
    return {
      queryKey: dictionaryKeys.tree(active ? current : null),
      queryFn: active ? ({ signal }: { signal: AbortSignal }) => fetchDictionaryTree(current || undefined, signal) : skipToken,
      // 搜索关键词变化时保留上次结果，避免树闪空
      placeholderData: (previous: DictionaryCategory[] | undefined) => (active ? previous : undefined)
    };
  }));
}

/** 字典项列表；没有选字典时不请求，结果标上所属字典 ID 防止切换当轮读到旧字典的项 */
export function useDictionaryItemsQuery(categoryId: MaybeRefOrGetter<string | null>) {
  return useQuery(computed(() => {
    const current = toValue(categoryId);
    return {
      queryKey: dictionaryKeys.items(current),
      queryFn: current ? ({ signal }: { signal: AbortSignal }) => fetchDictionaryItems(current, signal) : skipToken,
      select: (items: DictionaryItem[]) => ({ categoryId: current, items })
    };
  }));
}

interface SessionSubmission<T> {
  input: T;
  token: string | undefined;
}

/** 新增分类或字典；成功后刷新全部树查询（含搜索结果） */
export function useAddDictionaryNodeMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ input, token }: SessionSubmission<DictionaryNodeAddInput>) => {
      sessionGuard.assertCurrent(token);
      return addDictionaryNode(input);
    },
    onSuccess: async (_data, { token }) => {
      if (sessionGuard.isCurrent(token)) {
        await queryClient.invalidateQueries({ queryKey: dictionaryKeys.trees() });
      }
    }
  });
}

/** 编辑分类或字典；成功后刷新全部树查询 */
export function useEditDictionaryNodeMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ input, token }: SessionSubmission<DictionaryNodeEditInput>) => {
      sessionGuard.assertCurrent(token);
      return editDictionaryNode(input);
    },
    onSuccess: async (_data, { token }) => {
      if (sessionGuard.isCurrent(token)) {
        await queryClient.invalidateQueries({ queryKey: dictionaryKeys.trees() });
      }
    }
  });
}

interface DeleteNodeSubmission {
  id: string;
  token: string | undefined;
  /** 写操作成功后、刷新树之前调用（如提前把选中切到相邻字典，避免树刷新时被默认选第一个抢跑） */
  onWritten?: () => void;
}

/** 删除分类或字典；成功后刷新全部树查询和字典项缓存 */
export function useDeleteDictionaryNodeMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ id, token }: DeleteNodeSubmission) => {
      sessionGuard.assertCurrent(token);
      return deleteDictionaryNode(id);
    },
    onSuccess: async (_data, { token, onWritten }) => {
      if (sessionGuard.isCurrent(token)) {
        onWritten?.();
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: dictionaryKeys.trees() }),
          queryClient.invalidateQueries({ queryKey: dictionaryKeys.itemsAll() })
        ]);
      }
    }
  });
}

/** 新增字典项；成功后刷新该字典的字典项列表 */
export function useAddDictionaryItemMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ input, token }: SessionSubmission<DictionaryItemAddInput>) => {
      sessionGuard.assertCurrent(token);
      return addDictionaryItem(input);
    },
    onSuccess: async (_data, { input, token }) => {
      if (sessionGuard.isCurrent(token)) {
        await queryClient.invalidateQueries({ queryKey: dictionaryKeys.items(input.categoryId) });
      }
    }
  });
}

/** 编辑字典项；成功后刷新该字典的字典项列表 */
export function useEditDictionaryItemMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ input, token }: SessionSubmission<DictionaryItemEditInput>) => {
      sessionGuard.assertCurrent(token);
      return editDictionaryItem(input);
    },
    onSuccess: async (_data, { input, token }) => {
      if (sessionGuard.isCurrent(token)) {
        await queryClient.invalidateQueries({ queryKey: dictionaryKeys.items(input.categoryId) });
      }
    }
  });
}

interface DeleteItemSubmission {
  id: string;
  categoryId: string;
  token: string | undefined;
}

/** 删除字典项；成功后刷新该字典的字典项列表 */
export function useDeleteDictionaryItemMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ id, token }: DeleteItemSubmission) => {
      sessionGuard.assertCurrent(token);
      return deleteDictionaryItem(id);
    },
    onSuccess: async (_data, { categoryId, token }) => {
      if (sessionGuard.isCurrent(token)) {
        await queryClient.invalidateQueries({ queryKey: dictionaryKeys.items(categoryId) });
      }
    }
  });
}

interface ImportSubmission {
  categoryId: string;
  file: File;
  token: string | undefined;
}

/** 把 Excel 导入到一个分类；成功后刷新全部树和字典项列表（导入可能新增字典，也可能改已有字典的项） */
export function useImportDictionaryItemsMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ categoryId, file, token }: ImportSubmission) => {
      sessionGuard.assertCurrent(token);
      return importDictionaryItems(categoryId, file);
    },
    onSuccess: async (_data, { token }) => {
      if (sessionGuard.isCurrent(token)) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: dictionaryKeys.trees() }),
          queryClient.invalidateQueries({ queryKey: dictionaryKeys.itemsAll() })
        ]);
      }
    }
  });
}
