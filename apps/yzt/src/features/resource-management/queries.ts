import { type Query, type QueryClient, skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, type MaybeRefOrGetter, toValue } from 'vue';
import { useSessionGuard } from '@/shared/auth/session-guard';
import type { TransferProgress } from '@/shared/http/client';
import {
  bindResourceFieldDictionary,
  changeResourceDirectory,
  createDataApplication,
  type DataApplication,
  type DirectoryResource,
  fetchDirectoryResources,
  fetchResourceConfig,
  fetchResourceCount,
  fetchResourceDetail,
  fetchResourceDirectory,
  fetchResourcePage,
  fetchResourceYears,
  fetchTransferTree,
  importResourceExcel,
  type ResourceDetail,
  type ResourceDirectoryChange,
  type ResourceExcelImport,
  type ResourceFieldConfig,
  type ResourcePage,
  type ResourcePageParams,
  renameResource,
  sortDirectoryResources,
  setResourceFieldImportant,
  setResourceFieldStatus,
  setResourceStatus,
  type TransferDirectory,
  transferResources,
  updateResourceFieldName
} from './api';
import { arrange } from './resource-order';

/** 带上所属请求的一页结果，见 useResourcePageQuery 的 select */
export interface ResourcePageEntry {
  params: ResourcePageParams | null;
  page: ResourcePage;
}

type ResourcePageQuery = Query<ResourcePage, Error, ResourcePage, ReturnType<typeof resourceManagementKeys.page>>;

/** 资源管理的 query key 只在这里拼；和现状底图的资源目录、文件管理的缓存互不影响 */
export const resourceManagementKeys = {
  all: ['resource-management'] as const,
  directory: () => [...resourceManagementKeys.all, 'directory'] as const,
  years: () => [...resourceManagementKeys.all, 'years'] as const,
  pages: () => [...resourceManagementKeys.all, 'page'] as const,
  page: (params: ResourcePageParams | null) => [...resourceManagementKeys.pages(), params] as const,
  details: () => [...resourceManagementKeys.all, 'detail'] as const,
  detail: (id: string | null) => [...resourceManagementKeys.details(), id] as const,
  configs: () => [...resourceManagementKeys.all, 'config'] as const,
  config: (id: string | null) => [...resourceManagementKeys.configs(), id] as const,
  transferTrees: () => [...resourceManagementKeys.all, 'transfer-tree'] as const,
  transferTree: (targetId: string | null) => [...resourceManagementKeys.transferTrees(), targetId] as const,
  counts: () => [...resourceManagementKeys.all, 'count'] as const,
  count: (id: string | null) => [...resourceManagementKeys.counts(), id] as const,
  resourceLists: () => [...resourceManagementKeys.all, 'resources'] as const,
  resourceList: (id: string | null) => [...resourceManagementKeys.resourceLists(), id] as const
};

/** 资源目录；当前选中的目录由列表的拥有者从缓存推导 */
export function useResourceDirectoryQuery() {
  return useQuery({
    queryKey: resourceManagementKeys.directory(),
    queryFn: ({ signal }) => fetchResourceDirectory(signal)
  });
}

/** 年份和目录分开加载：年份加载失败时仍能查看不限年份的列表 */
export function useResourceYearsQuery() {
  return useQuery({
    queryKey: resourceManagementKeys.years(),
    queryFn: ({ signal }) => fetchResourceYears(signal)
  });
}

/** 没有选中资源节点时不请求；同一目录内换条件、翻页时保留上一次的数据，换目录时不保留 */
export function useResourcePageQuery(params: MaybeRefOrGetter<ResourcePageParams | null>) {
  const queryClient = useQueryClient();
  const query = useQuery(computed(() => {
    const current = toValue(params);
    return {
      queryKey: resourceManagementKeys.page(current),
      queryFn: current ? ({ signal }: { signal: AbortSignal }) => fetchResourcePage(current, signal) : skipToken,
      placeholderData: (previous: ResourcePage | undefined, previousQuery: ResourcePageQuery | undefined) => {
        // 这组条件失败过、又没有缓存：重试时不再拿别的页占位，否则失败提示下面显示的是另一页
        const state = queryClient.getQueryState(resourceManagementKeys.page(current));
        if (state && state.data === undefined && state.errorUpdatedAt > 0) {
          return undefined;
        }
        const previousParams = previousQuery?.queryKey[2];
        const sameDirectory = current !== null && previousParams?.resource === current.resource;
        return sameDirectory ? previous : undefined;
      },
      // key 变化后 data 要到下一轮调度才换成新 key 的结果；标上所属请求，旧结果不能修正新目录的页码和总数
      select: (page: ResourcePage): ResourcePageEntry => ({ params: current, page })
    };
  }));

  /** 后端把越界的页码修正到最后一页时，把这页结果登记到修正后的 key 下：切过去时直接显示，不再请求一次 */
  function rememberPage(current: ResourcePageParams, page: ResourcePage) {
    queryClient.setQueryData(resourceManagementKeys.page(current), page);
  }

  return { ...query, rememberPage };
}

/** 资源详情；不借用其他资源的数据占位，结果标上所属 ID（同 useResourcePageQuery 的 select） */
export function useResourceDetailQuery(id: MaybeRefOrGetter<string | null>) {
  return useQuery(computed(() => {
    const current = toValue(id);
    return {
      queryKey: resourceManagementKeys.detail(current),
      queryFn: current ? ({ signal }: { signal: AbortSignal }) => fetchResourceDetail(current, signal) : skipToken,
      select: (detail: ResourceDetail) => ({ id: current, detail })
    };
  }));
}

/** 资源查询字段配置；不借用其他资源的数据占位，结果标上所属 ID（同 useResourceDetailQuery 的 select） */
export function useResourceConfigQuery(id: MaybeRefOrGetter<string | null>) {
  return useQuery(computed(() => {
    const current = toValue(id);
    return {
      queryKey: resourceManagementKeys.config(current),
      queryFn: current ? ({ signal }: { signal: AbortSignal }) => fetchResourceConfig(current, signal) : skipToken,
      select: (fields: ResourceFieldConfig[]) => ({ id: current, fields })
    };
  }));
}

/**
 * 调入资源的可选树，只在弹窗打开时读取；关了不留缓存（gcTime 0），再打开时重新读，不先显示别人可能已经调走的资源。
 * 结果标上所属目标（同 useResourcePageQuery 的 select）
 */
export function useTransferTreeQuery(targetId: MaybeRefOrGetter<string | null>) {
  return useQuery(computed(() => {
    const current = toValue(targetId);
    return {
      queryKey: resourceManagementKeys.transferTree(current),
      queryFn: current ? ({ signal }: { signal: AbortSignal }) => fetchTransferTree(current, signal) : skipToken,
      gcTime: 0,
      select: (tree: TransferDirectory[]) => ({ targetId: current, tree })
    };
  }));
}

/**
 * 资源节点下的资源条数（按目录 ID，同列表），决定目录行尾显示哪些操作；不是资源节点时传 null，不请求。
 * 结果标上所属目录 ID（同 useResourcePageQuery 的 select），切换节点当轮不把旧节点的条数当成新节点的
 */
export function useResourceCountQuery(id: MaybeRefOrGetter<string | null>) {
  return useQuery(computed(() => {
    const current = toValue(id);
    return {
      queryKey: resourceManagementKeys.count(current),
      queryFn: current === null ? skipToken : ({ signal }: { signal: AbortSignal }) => fetchResourceCount(current, signal),
      select: (count: number) => ({ id: current, count })
    };
  }));
}

/** 资源节点下的资源（目录设置里排序、改名）；不是资源节点时传 null。结果标上所属目录 ID（同 useResourcePageQuery 的 select） */
export function useDirectoryResourcesQuery(id: MaybeRefOrGetter<string | null>) {
  return useQuery(computed(() => {
    const current = toValue(id);
    return {
      queryKey: resourceManagementKeys.resourceList(current),
      queryFn: current === null ? skipToken : ({ signal }: { signal: AbortSignal }) => fetchDirectoryResources(current, signal),
      select: (resources: DirectoryResource[]) => ({ id: current, resources })
    };
  }));
}

/** 别处查到的资源条数（删除前的检查）写进目录设置用的缓存，删除按钮马上跟着变，不留着一个点了就报错的按钮 */
export function useResourceCountCache() {
  const queryClient = useQueryClient();
  return (id: string, count: number) => {
    queryClient.setQueryData(resourceManagementKeys.count(id), count);
  };
}

// 下面的写操作都不传 signal：请求发出后后端就会执行，组件卸载也不取消。
// 参数都带上提交时的会话（useSessionGuard 的 capture）：发请求前确认没换会话，旧会话的结果不刷新新会话的缓存

interface DirectorySubmission {
  change: ResourceDirectoryChange;
  token: string | undefined;
}

/** 新增、改名、删除目录；成功后先刷新目录（选中的目录可能已不存在），再刷新列表和详情 */
export function useResourceDirectoryMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ change, token }: DirectorySubmission) => {
      sessionGuard.assertCurrent(token);
      return changeResourceDirectory(change);
    },
    onSuccess: async (_data, { token }) => {
      if (!sessionGuard.isCurrent(token)) {
        return;
      }
      await queryClient.invalidateQueries({ queryKey: resourceManagementKeys.directory() });
      // 等待目录刷新期间也可能换了会话
      if (!sessionGuard.isCurrent(token)) {
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: resourceManagementKeys.pages() }),
        queryClient.invalidateQueries({ queryKey: resourceManagementKeys.details() })
      ]);
    }
  });
}

interface StatusSubmission {
  id: string;
  enabled: boolean;
  token: string | undefined;
}

/**
 * 单字段写入成功后原地改查询配置的缓存；在途的重读（如关联字典后的重拉）是写入以前发出的，晚到会把改动冲回去：
 * 先取消它、改缓存，再重新读一次。取消的等待期间换了会话就不写
 */
async function patchFieldConfig(
  queryClient: QueryClient,
  layerId: string,
  attrId: string,
  patch: Partial<ResourceFieldConfig>,
  isCurrent: () => boolean
) {
  const queryKey = resourceManagementKeys.config(layerId);
  const fetching = queryClient.isFetching({ queryKey }) > 0;
  if (fetching) {
    await queryClient.cancelQueries({ queryKey });
    if (!isCurrent()) {
      return;
    }
  }
  queryClient.setQueryData<ResourceFieldConfig[]>(queryKey, fields =>
    fields?.map(field => (field.attrId === attrId ? { ...field, ...patch } : field))
  );
  if (fetching) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

interface FieldNameSubmission {
  layerId: string;
  attrId: string;
  /** 清空时为 null，发送时转为空串 */
  name: string | null;
  token: string | undefined;
}

/** 修改单个字段名称，不同字段可并发；成功后原地更新查询配置缓存（避免重拉导致行序跳动）并在后台刷新详情 */
export function useFieldNameMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ attrId, name, token }: FieldNameSubmission) => {
      sessionGuard.assertCurrent(token);
      return updateResourceFieldName(attrId, name);
    },
    onSuccess: async (_data, { layerId, attrId, name, token }) => {
      if (!sessionGuard.isCurrent(token)) {
        return;
      }
      void queryClient.invalidateQueries({ queryKey: resourceManagementKeys.detail(layerId) });
      await patchFieldConfig(queryClient, layerId, attrId, { name }, () => sessionGuard.isCurrent(token));
    }
  });
}

interface FieldStatusSubmission {
  layerId: string;
  attrId: string;
  enabled: boolean;
  token: string | undefined;
}

/** 字段启用或禁用，不同字段可并发；成功后原地更新该行缓存状态，避免整表重拉时受后端顺序漂移影响 */
export function useFieldStatusMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ attrId, enabled, token }: FieldStatusSubmission) => {
      sessionGuard.assertCurrent(token);
      return setResourceFieldStatus(attrId, enabled);
    },
    onSuccess: async (_data, { layerId, attrId, enabled, token }) => {
      if (sessionGuard.isCurrent(token)) {
        await patchFieldConfig(queryClient, layerId, attrId, { enabled }, () => sessionGuard.isCurrent(token));
      }
    }
  });
}

interface FieldImportantSubmission {
  layerId: string;
  attrId: string;
  important: boolean;
  token: string | undefined;
}

/** 设为或取消重要字段，不同字段可并发；成功后原地更新该行缓存，同启停 */
export function useFieldImportantMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ attrId, important, token }: FieldImportantSubmission) => {
      sessionGuard.assertCurrent(token);
      return setResourceFieldImportant(attrId, important);
    },
    onSuccess: async (_data, { layerId, attrId, important, token }) => {
      if (sessionGuard.isCurrent(token)) {
        await patchFieldConfig(queryClient, layerId, attrId, { important }, () => sessionGuard.isCurrent(token));
      }
    }
  });
}

interface BindDictionarySubmission {
  layerId: string;
  attrId: string;
  dictionaryId: string | null;
  token: string | undefined;
}

/** 字段关联或取消关联字典；成功后重新读取该资源的查询配置（后端同步更新 control 与 dictName） */
export function useBindFieldDictionaryMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ attrId, dictionaryId, token }: BindDictionarySubmission) => {
      sessionGuard.assertCurrent(token);
      return bindResourceFieldDictionary(attrId, dictionaryId);
    },
    onSuccess: async (_data, { layerId, token }) => {
      if (sessionGuard.isCurrent(token)) {
        await queryClient.invalidateQueries({ queryKey: resourceManagementKeys.config(layerId) });
      }
    }
  });
}

/** 启用或停用图层，不同图层可以同时进行；成功后重新读取后端的状态，不原地修改列表缓存 */
export function useResourceStatusMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ id, enabled, token }: StatusSubmission) => {
      sessionGuard.assertCurrent(token);
      return setResourceStatus(id, enabled);
    },
    onSuccess: async (_data, { id, token }) => {
      if (sessionGuard.isCurrent(token)) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.pages() }),
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.detail(id) })
        ]);
      }
    }
  });
}

interface ImportSubmission {
  input: ResourceExcelImport;
  token: string | undefined;
  onProgress: (value: TransferProgress) => void;
}

/** 导入 Excel；请求不带图层 ID，影响哪些图层不知道，成功后刷新本模块全部列表、详情、查询配置和年份 */
export function useResourceImportMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ input, token, onProgress }: ImportSubmission) => {
      sessionGuard.assertCurrent(token);
      return importResourceExcel(input, onProgress);
    },
    onSuccess: async (_data, { token }) => {
      if (sessionGuard.isCurrent(token)) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.pages() }),
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.details() }),
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.configs() }),
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.years() })
        ]);
      }
    }
  });
}

interface TransferSubmission {
  targetId: string;
  codes: string[];
  token: string | undefined;
}

/**
 * 调入资源：资源换了所属的资源节点，成功后刷新全部列表（目标和原来所在的目录）、详情（所属资源）和
 * 各节点的资源条数（行尾操作跟着变）；可选树随弹窗关闭丢弃
 */
export function useResourceTransferMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ targetId, codes, token }: TransferSubmission) => {
      sessionGuard.assertCurrent(token);
      return transferResources(targetId, codes);
    },
    onSuccess: async (_data, { token }) => {
      if (sessionGuard.isCurrent(token)) {
        // 条数在后台刷新、不等：每个资源节点一个请求，确定按钮不跟着等，调入的结果看列表就够了
        void queryClient.invalidateQueries({ queryKey: resourceManagementKeys.counts() });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.resourceLists() }),
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.pages() }),
          queryClient.invalidateQueries({ queryKey: resourceManagementKeys.details() })
        ]);
      }
    }
  });
}

interface ResourceSortSubmission {
  menuId: string;
  codes: readonly string[];
  token: string | undefined;
}

/** 提交资源节点下资源的顺序；成功后把这份顺序写进缓存，列表在后台刷新（列表按排序显示） */
export function useResourceSortMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ menuId, codes, token }: ResourceSortSubmission) => {
      sessionGuard.assertCurrent(token);
      return sortDirectoryResources(menuId, codes);
    },
    onSuccess: (_data, { menuId, codes, token }) => {
      if (!sessionGuard.isCurrent(token)) {
        return;
      }
      queryClient.setQueryData<DirectoryResource[]>(resourceManagementKeys.resourceList(menuId), resources =>
        resources && arrange(resources, codes)
      );
      void queryClient.invalidateQueries({ queryKey: resourceManagementKeys.pages() });
    }
  });
}

interface ResourceRenameSubmission {
  menuId: string;
  code: string;
  name: string;
  token: string | undefined;
}

/** 修改资源名称；成功后写进这个目录的缓存，列表、详情、调入的可选树在后台刷新 */
export function useResourceRenameMutation() {
  const queryClient = useQueryClient();
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ code, name, token }: ResourceRenameSubmission) => {
      sessionGuard.assertCurrent(token);
      return renameResource(code, name);
    },
    onSuccess: (_data, { menuId, code, name, token }) => {
      if (!sessionGuard.isCurrent(token)) {
        return;
      }
      queryClient.setQueryData<DirectoryResource[]>(resourceManagementKeys.resourceList(menuId), resources =>
        resources?.map(item => (item.code === code ? { ...item, name } : item))
      );
      void queryClient.invalidateQueries({ queryKey: resourceManagementKeys.pages() });
      void queryClient.invalidateQueries({ queryKey: resourceManagementKeys.details() });
    }
  });
}

export interface ApplicationSubmission {
  application: DataApplication;
  token: string | undefined;
}

/** 提交数据下载申请；本页没有申请列表，成功后不刷新缓存 */
export function useDataApplicationMutation() {
  const sessionGuard = useSessionGuard();
  return useMutation({
    mutationFn: ({ application, token }: ApplicationSubmission) => {
      sessionGuard.assertCurrent(token);
      return createDataApplication(application);
    }
  });
}
