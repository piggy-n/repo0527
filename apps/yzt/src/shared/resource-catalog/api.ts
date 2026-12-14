import { z } from 'zod';
import { appConfig } from '../config/app-config';
import { http } from '../http/client';
import { builtInMinZooms, type ResourceMinZooms, resourceMinZoomsSchema } from './min-zooms';

// 结构按 2026-10-09、10-11 实测的返回确定（docs/archive/migration.md）；resource（所属分类名）与分类路径重复，不声明
const resourceLayerSchema = z.object({
  code: z.string(),
  name: z.string(),
  geoType: z.enum(['Polygon', 'Line', 'Point']),
  // 升序，至少一年；后端按"图层 × 年份"逐条返回，同一个 code 会重复出现
  yearList: z.array(z.number().int()).nonempty()
});

export type ResourceTreeLayer = z.infer<typeof resourceLayerSchema>;

/** 分类节点：都带 children（可能为空），图层节点没有；有的分类 code 是 null */
export interface ResourceTreeCategory {
  readonly code: string | null;
  readonly name: string;
  readonly children: readonly ResourceTreeNode[];
}

export type ResourceTreeNode = ResourceTreeCategory | ResourceTreeLayer;

const resourceCategorySchema: z.ZodType<ResourceTreeCategory> = z.object({
  code: z.string().nullable(),
  name: z.string(),
  // 有没有 children 区分分类和图层：先按分类解析，没有 children 的才是图层
  get children() {
    return z.array(z.union([resourceCategorySchema, resourceLayerSchema]));
  }
});

// 只用来分出分类和图层，字段由上面的 schema 校验
const rawNodesSchema = z.array(z.unknown());
const rawNodeSchema = z.looseObject({ children: rawNodesSchema.optional() });

// 去掉校验不过的图层节点，记进 dropped；分类节点、不是对象的节点原样留给 schema，结构不对时整棵树仍然不合格
function dropInvalidLayers(nodes: readonly unknown[], dropped: unknown[]): unknown[] {
  return nodes.flatMap(node => {
    const raw = rawNodeSchema.safeParse(node);
    if (!raw.success) {
      return [node];
    }
    if (raw.data.children !== undefined) {
      return [{ ...raw.data, children: dropInvalidLayers(raw.data.children, dropped) }];
    }
    if (resourceLayerSchema.safeParse(node).success) {
      return [node];
    }
    dropped.push(node);
    return [];
  });
}

// 后端登记不全的图层（2026-11-18 192.168.1.180 上 bgdc_dltb_czc 的 geoType 是 null）只跳过这一个，不让整棵树失败
const resourceTreeSchema = z.preprocess((data: unknown) => {
  const nodes = rawNodesSchema.safeParse(data);
  if (!nodes.success) {
    return data;
  }
  const dropped: unknown[] = [];
  const tree = dropInvalidLayers(nodes.data, dropped);
  if (dropped.length > 0) {
    console.warn('[resource-catalog] 资源树里有登记不全的图层，先不显示', dropped);
  }
  return tree;
}, z.array(resourceCategorySchema));

/** 资源树（ADR 0041，现状底图和数据查询共用）：顶层是基础库、公共库、主题库、三区三线四个分组；失败由使用方显示并重试，不弹全局提示 */
export function fetchResourceTree(signal?: AbortSignal) {
  return http.get('/resource-map/base/tree', { schema: resourceTreeSchema, signal, silent: true });
}

/**
 * 部署的最小显示级别（ADR 0137）：文件读不到或不合法时用构建带上的层级，不让一个配置文件拦住地图；
 * 带上时间戳绕过缓存，换了文件刷新就生效，不用改 nginx
 */
export async function fetchResourceMinZooms(signal?: AbortSignal): Promise<ResourceMinZooms> {
  if (!appConfig.resourceMinZoomEnabled) {
    return {};
  }
  const url = new URL(`${import.meta.env.BASE_URL}resource-min-zooms.json`, window.location.href);
  url.searchParams.set('t', String(Date.now()));
  try {
    return await http.get(url.href, { schema: resourceMinZoomsSchema, envelope: false, signal, silent: true });
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    console.warn('[resource-catalog] 读不到部署的最小显示级别，用构建带上的层级', error);
    return builtInMinZooms();
  }
}
