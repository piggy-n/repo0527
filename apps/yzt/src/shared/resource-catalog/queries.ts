import { useQuery } from '@tanstack/vue-query';
import { fetchResourceMinZooms, fetchResourceTree } from './api';
import { buildCatalog } from './catalog';
import type { ResourceMinZooms } from './min-zooms';

/** 资源目录的 query key 只在这里拼；现状底图和数据查询共用一份缓存 */
export const resourceCatalogKeys = {
  all: ['resource-catalog'] as const,
  tree: () => [...resourceCatalogKeys.all, 'tree'] as const
};

interface CatalogSources {
  readonly tree: Awaited<ReturnType<typeof fetchResourceTree>>;
  readonly minZooms: ResourceMinZooms;
}

const catalogOf = ({ tree, minZooms }: CatalogSources) => buildCatalog(tree, minZooms);

/**
 * 资源目录：查询缓存保存接口树和部署的最小显示级别（ADR 0137），`select` 由它们得出目录。引用不变时不重新得出，
 * 后台刷新的内容没变时，结构共享会保留原来的数据，使用方拿到的还是同一个目录
 */
export function useResourceCatalogQuery() {
  return useQuery({
    queryKey: resourceCatalogKeys.tree(),
    queryFn: async ({ signal }): Promise<CatalogSources> => {
      const [tree, minZooms] = await Promise.all([fetchResourceTree(signal), fetchResourceMinZooms(signal)]);
      return { tree, minZooms };
    },
    select: catalogOf
  });
}
