import {
  type AxiosAdapter,
  type AxiosResponse,
  CanceledError,
  type InternalAxiosRequestConfig
} from 'axios';
import { z } from 'zod';
import { type DemoData, type DemoFeature, demoFeatureSources } from './demo-features';
import {
  DEMO_BUILDING_RESOURCE,
  DEMO_ENTERPRISE_RESOURCE,
  DEMO_RESOURCES,
  type DemoResource,
  demoResourceOf
} from './demo-resources';
import type { DistrictCodeAt } from './industry-stats-mock';
import { lazily } from './lazily';

// 演示的 Mock 后端（docs/demo/industry-space.md）：axios 的适配器，只回答演示资源表里的资源的几个接口和产业统计，
// 其余交给默认的适配器。资源树先取真实的再按表插入；属性、几何查询只认前端会发的条件，认不出的回失败信封，误用时暴露出来

const TREE_URL = '/resource-map/base/tree';
const ATTRIBUTES_URL = '/api/query/attr/page';
const GEOMETRIES_URL = '/api/query/scope/geojson';
const PAGED_GEOMETRIES_URL = '/api/query/scope/geojson/page';
const QUERY_URLS: ReadonlySet<string> = new Set([ATTRIBUTES_URL, GEOMETRIES_URL, PAGED_GEOMETRIES_URL]);
const STATISTICS_URL = '/api/statistics/industry-space';

// PageHelper 的默认页大小、导航页数
const DEFAULT_PAGE_SIZE = 10;
const NAVIGATE_PAGES = 8;

// 演示资源在资源树里的节点
function nodeOf({ code, name, geoType, year }: DemoResource) {
  return Object.freeze({ code, name, geoType, yearList: [year] });
}

/** 企业点在资源树里的节点 */
export const DEMO_ENTERPRISE_NODE = nodeOf(DEMO_ENTERPRISE_RESOURCE);

/** 单体建筑在资源树里的节点 */
export const DEMO_BUILDING_NODE = nodeOf(DEMO_BUILDING_RESOURCE);

const nodeSchema = z.looseObject({ code: z.string().nullish(), children: z.array(z.unknown()).optional() });
const envelopeSchema = z.looseObject({ code: z.literal(200), data: z.array(z.unknown()) });

function codeOf(node: unknown): string | null {
  return nodeSchema.safeParse(node).data?.code ?? null;
}

function containsCode(nodes: readonly unknown[], code: string): boolean {
  return nodes.some(node => {
    const parsed = nodeSchema.safeParse(node);
    return parsed.data?.code === code || containsCode(parsed.data?.children ?? [], code);
  });
}

// 插在同一层里最后一个 anchor 节点的后面（后端按"图层 × 年份"逐条返回，同一个编码可能有几条）；这一层没有时往下找
function insertAfter(nodes: readonly unknown[], anchor: string, node: unknown): unknown[] | null {
  const last = nodes.findLastIndex(item => codeOf(item) === anchor);
  if (last >= 0) {
    return nodes.toSpliced(last + 1, 0, node);
  }
  for (const [index, item] of nodes.entries()) {
    const parsed = nodeSchema.safeParse(item);
    const children = parsed.data?.children;
    const inserted = children ? insertAfter(children, anchor, node) : null;
    if (parsed.data && inserted) {
      return nodes.with(index, { ...parsed.data, children: inserted });
    }
  }
  return null;
}

// 插在 after 里第一个找到的资源后面；都没有时为 null
function insertResource(tree: readonly unknown[], resource: DemoResource): unknown[] | null {
  for (const anchor of resource.after) {
    const inserted = insertAfter(tree, anchor, nodeOf(resource));
    if (inserted) {
      return inserted;
    }
  }
  return null;
}

/**
 * 资源树（带信封的返回体）里按演示资源表依次插入：树里已经有这个编码的不插、在控制台警告，找不到插的位置的不插；
 * 一个都没插、不是成功的返回体时原样返回
 */
export function withDemoResources(body: unknown): unknown {
  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) {
    return body;
  }
  let tree = envelope.data.data;
  for (const resource of DEMO_RESOURCES) {
    if (containsCode(tree, resource.code)) {
      console.warn(`[demo] 资源树里已经有 ${resource.code}，不再插入演示的${resource.name}`);
    } else {
      tree = insertResource(tree, resource) ?? tree;
    }
  }
  return tree === envelope.data.data ? body : { ...envelope.data, data: tree };
}

/** 一个查询条件：字段是这个资源认的，比较方式只有前端会发的两种 */
export type DemoCondition =
  | { readonly field: string; readonly equals: string }
  | { readonly field: string; readonly contains: string };

const AND = /^\s+AND\s+/i;

// 按 AND 拆开，引号里的不算；单引号里的两个单引号是一个
function splitClauses(text: string): string[] {
  const clauses: string[] = [];
  let quoted = false;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const separator = quoted ? undefined : AND.exec(text.slice(index))?.[0];
    if (text[index] === "'") {
      quoted = !quoted;
    } else if (separator) {
      clauses.push(text.slice(start, index));
      start = index + separator.length;
      index = start - 1;
    }
  }
  clauses.push(text.slice(start));
  return clauses.map(clause => clause.trim());
}

const CLAUSE = /^"([a-z0-9_]+)"\s*(=|LIKE)\s*'((?:[^']|'')*)'$/i;
const CONTAINS = /^%([^%_]*)%$/;

/**
 * 解析查询条件：只认这个资源按等于查的字段（如 "guid" = '…'）、按包含查的字段（如 "qymc" LIKE '%…%'）和 AND，
 * 没有条件是全部；认不出时为 null
 */
export function parseConditions(
  text: string,
  { equals, contains: containing }: Pick<DemoResource, 'equals' | 'contains'>
): DemoCondition[] | null {
  const conditions: DemoCondition[] = [];
  if (text.trim() === '') {
    return conditions;
  }
  for (const clause of splitClauses(text)) {
    const match = CLAUSE.exec(clause);
    if (!match) {
      return null;
    }
    const [, field = '', operator = '', quoted = ''] = match;
    const value = quoted.replaceAll("''", "'");
    const like = operator.toUpperCase() === 'LIKE';
    if (like && containing.includes(field)) {
      const contains = CONTAINS.exec(value)?.[1];
      if (contains === undefined) {
        return null;
      }
      conditions.push({ field, contains });
    } else if (!like && equals.includes(field)) {
      conditions.push({ field, equals: value });
    } else {
      return null;
    }
  }
  return conditions;
}

function matches(feature: DemoFeature, condition: DemoCondition): boolean {
  const value = String(feature.properties[condition.field] ?? '');
  return 'equals' in condition ? value === condition.equals : value.includes(condition.contains);
}

const queryParamsSchema = z.looseObject({
  layerCode: z.string().optional(),
  conditions: z.string().optional(),
  pageNum: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional()
});

type QueryParams = z.infer<typeof queryParamsSchema>;

/** PageHelper 的分页结构（2026-12-01 实测 180 的 attr/page 的字段） */
export function pageOf<T>(items: readonly T[], pageNum: number, pageSize: number) {
  const total = items.length;
  const pages = Math.ceil(total / pageSize);
  const list = items.slice((pageNum - 1) * pageSize, pageNum * pageSize);
  const startRow = list.length > 0 ? (pageNum - 1) * pageSize + 1 : 0;
  const navigateFirstPage = Math.max(1, Math.min(pageNum - NAVIGATE_PAGES / 2, pages - NAVIGATE_PAGES + 1));
  const navigateLastPage = Math.min(pages, navigateFirstPage + NAVIGATE_PAGES - 1);
  const navigatepageNums = Array.from(
    { length: Math.max(0, navigateLastPage - navigateFirstPage + 1) },
    (_, index) => navigateFirstPage + index
  );
  return {
    total,
    list,
    pageNum,
    pageSize,
    size: list.length,
    startRow,
    endRow: list.length > 0 ? startRow + list.length - 1 : 0,
    pages,
    prePage: pageNum > 1 ? pageNum - 1 : 0,
    nextPage: pageNum < pages ? pageNum + 1 : 0,
    isFirstPage: pageNum === 1,
    isLastPage: pageNum >= pages,
    hasPreviousPage: pageNum > 1,
    hasNextPage: pageNum < pages,
    navigatePages: NAVIGATE_PAGES,
    navigatepageNums,
    navigateFirstPage: navigatepageNums.length > 0 ? navigateFirstPage : 0,
    navigateLastPage: navigatepageNums.length > 0 ? navigateLastPage : 0
  };
}

/** 失败信封，同后端出错时的返回体 */
export function failure(msg: string) {
  return { success: false, code: 500, data: null, msg };
}

function respond(config: InternalAxiosRequestConfig, data: unknown): AxiosResponse {
  return { data, status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, config };
}

function tryJson(data: unknown): unknown {
  if (typeof data !== 'string') {
    return data;
  }
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

// 只看相对地址：接口函数传的是 /api/... 这样的路径，绝对地址（如部署的 JSON 文件）不归 Mock
function routeOf(config: InternalAxiosRequestConfig): string | null {
  return (config.method ?? 'get').toLowerCase() === 'get' && config.url?.startsWith('/') ? config.url : null;
}

const statisticsParamsSchema = z.looseObject({ xzqdm: z.string() });

export interface DemoBackendOptions extends DemoData {
  /** 产业统计判断企业在哪个区县 */
  readonly districtCodeAt: DistrictCodeAt;
  /** 不归 Mock 的请求交给它，进度和取消照常 */
  readonly fallback: AxiosAdapter;
}

/** Mock 后端的适配器：各资源的数据在第一次查它时才读，产业统计的汇总在第一次统计时才加载 */
export function createDemoAdapter({ fallback, districtCodeAt, ...data }: DemoBackendOptions): AxiosAdapter {
  const sources = demoFeatureSources(data);
  const statistics = lazily(() =>
    import('./industry-stats-mock').then(({ createIndustryStats }) => createIndustryStats({ ...data, districtCodeAt }))
  );

  // 带信封，同后端的统计接口；区划目录里没有的代码回失败信封
  const answerStatistics = async (config: InternalAxiosRequestConfig): Promise<unknown> => {
    const xzqdm = statisticsParamsSchema.safeParse(config.params ?? {}).data?.xzqdm ?? '';
    const stats = await (await statistics())(xzqdm);
    if (config.signal?.aborted) {
      throw new CanceledError(undefined, undefined, config);
    }
    return stats ? { code: 200, msg: '操作成功', data: stats } : failure(`Mock 不认识的区划代码：${xzqdm}`);
  };

  const answer = async (
    config: InternalAxiosRequestConfig,
    resource: DemoResource,
    params: QueryParams,
    route: string
  ): Promise<unknown> => {
    if (route === PAGED_GEOMETRIES_URL) {
      return failure(`Mock 没有实现${resource.name}的范围查询`);
    }
    const features = sources.get(resource.tileset);
    if (!features) {
      return failure(`Mock 没有${resource.name}的数据`);
    }
    const conditions = parseConditions(params.conditions ?? '', resource);
    if (conditions === null) {
      return failure(`Mock 不认识的查询条件：${params.conditions ?? ''}`);
    }
    const all = await features();
    if (config.signal?.aborted) {
      throw new CanceledError(undefined, undefined, config);
    }
    const found = all.filter(feature => conditions.every(condition => matches(feature, condition)));
    // 几何接口的 geom 是 GeoJSON 字符串
    if (route === GEOMETRIES_URL) {
      return found.map(({ guid, geometry }) => ({ guid, geom: JSON.stringify(geometry) }));
    }
    const records = found.map(({ properties }) => properties);
    return pageOf(records, params.pageNum ?? 1, params.pageSize ?? DEFAULT_PAGE_SIZE);
  };

  return async config => {
    const route = routeOf(config);
    if (route === TREE_URL) {
      const response = await fallback(config);
      return { ...response, data: withDemoResources(tryJson(response.data)) };
    }
    if (route === STATISTICS_URL) {
      return respond(config, await answerStatistics(config));
    }
    const params = queryParamsSchema.safeParse(config.params ?? {});
    const resource = params.success ? demoResourceOf(params.data.layerCode ?? '') : undefined;
    if (!route || !QUERY_URLS.has(route) || !params.success || !resource) {
      return fallback(config);
    }
    return respond(config, await answer(config, resource, params.data, route));
  };
}
