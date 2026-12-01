import {
  type AxiosAdapter,
  type AxiosResponse,
  CanceledError,
  type InternalAxiosRequestConfig
} from 'axios';
import { z } from 'zod';
import type { DemoEnterprise } from './enterprise-data';
import {
  DEMO_ENTERPRISE_CODE,
  DEMO_ENTERPRISE_NAME,
  DEMO_ENTERPRISE_TILESET,
  DEMO_ENTERPRISE_YEAR
} from './enterprise-resource';

// 演示的 Mock 后端（docs/demo/industry-space.md）：axios 的适配器，只回答企业点的几个接口，其余交给默认的适配器。
// 资源树先取真实的再插入企业点；属性、几何查询只认前端会发的条件，认不出的回失败信封，误用时暴露出来

/** 资源树里企业点插在哪个资源后面：先找产业点，没有时找产业面，都没有就不插 */
const ANCHOR_CODES = ['csxhjctb_cyp', 'csxhjctb_cya'];

const TREE_URL = '/resource-map/base/tree';
const ATTRIBUTES_URL = '/api/query/attr/page';
const GEOMETRIES_URL = '/api/query/scope/geojson';
const PAGED_GEOMETRIES_URL = '/api/query/scope/geojson/page';

// PageHelper 的默认页大小、导航页数
const DEFAULT_PAGE_SIZE = 10;
const NAVIGATE_PAGES = 8;

/** 企业点在资源树里的节点 */
export const DEMO_ENTERPRISE_NODE = Object.freeze({
  code: DEMO_ENTERPRISE_CODE,
  name: DEMO_ENTERPRISE_NAME,
  geoType: 'Point',
  yearList: [DEMO_ENTERPRISE_YEAR]
});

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

/** 资源树（带信封的返回体）里插入企业点；树里已经有这个编码、找不到插的位置、不是成功的返回体时原样返回 */
export function withDemoResources(body: unknown): unknown {
  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) {
    return body;
  }
  const tree = envelope.data.data;
  if (containsCode(tree, DEMO_ENTERPRISE_CODE)) {
    console.warn(`[demo] 资源树里已经有 ${DEMO_ENTERPRISE_CODE}，不再插入演示的企业点`);
    return body;
  }
  for (const anchor of ANCHOR_CODES) {
    const inserted = insertAfter(tree, anchor, DEMO_ENTERPRISE_NODE);
    if (inserted) {
      return { ...envelope.data, data: inserted };
    }
  }
  return body;
}

/** 一个查询条件：字段和比较方式只有前端会发的几种 */
export type DemoCondition =
  | { readonly field: 'guid' | 'uscc'; readonly equals: string }
  | { readonly field: 'qymc'; readonly contains: string };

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

const CLAUSE = /^"(guid|qymc|uscc)"\s*(=|LIKE)\s*'((?:[^']|'')*)'$/i;
const CONTAINS = /^%([^%_]*)%$/;

/** 解析查询条件：只认 "guid" = '…'、"uscc" = '…'、"qymc" LIKE '%…%' 和 AND，没有条件是全部；认不出时为 null */
export function parseConditions(text: string): DemoCondition[] | null {
  const conditions: DemoCondition[] = [];
  if (text.trim() === '') {
    return conditions;
  }
  for (const clause of splitClauses(text)) {
    const match = CLAUSE.exec(clause);
    if (!match) {
      return null;
    }
    const [, field, operator = '', quoted = ''] = match;
    const value = quoted.replaceAll("''", "'");
    const like = operator.toUpperCase() === 'LIKE';
    if (field === 'qymc' && like) {
      const contains = CONTAINS.exec(value)?.[1];
      if (contains === undefined) {
        return null;
      }
      conditions.push({ field, contains });
    } else if ((field === 'guid' || field === 'uscc') && !like) {
      conditions.push({ field, equals: value });
    } else {
      return null;
    }
  }
  return conditions;
}

function matches(enterprise: DemoEnterprise, condition: DemoCondition): boolean {
  const value = String(enterprise.properties[condition.field] ?? '');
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

export interface DemoBackendOptions {
  /** 企业点的数据 */
  readonly enterprises: () => Promise<readonly DemoEnterprise[]>;
  /** 不归 Mock 的请求交给它，进度和取消照常 */
  readonly fallback: AxiosAdapter;
}

/** Mock 后端的适配器 */
export function createDemoAdapter({ enterprises, fallback }: DemoBackendOptions): AxiosAdapter {
  const answer = async (config: InternalAxiosRequestConfig, params: QueryParams, route: string): Promise<unknown> => {
    if (route === PAGED_GEOMETRIES_URL) {
      return failure('Mock 没有实现企业点的范围查询');
    }
    const conditions = parseConditions(params.conditions ?? '');
    if (conditions === null) {
      return failure(`Mock 不认识的查询条件：${params.conditions ?? ''}`);
    }
    const all = await enterprises();
    if (config.signal?.aborted) {
      throw new CanceledError(undefined, undefined, config);
    }
    const found = all.filter(enterprise => conditions.every(condition => matches(enterprise, condition)));
    // 几何接口的 geom 是 GeoJSON 字符串
    if (route === GEOMETRIES_URL) {
      return found.map(({ guid, lngLat }) => ({ guid, geom: JSON.stringify({ type: 'Point', coordinates: lngLat }) }));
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
    const params = queryParamsSchema.safeParse(config.params ?? {});
    const mocked =
      params.success &&
      params.data.layerCode === DEMO_ENTERPRISE_TILESET &&
      (route === ATTRIBUTES_URL || route === GEOMETRIES_URL || route === PAGED_GEOMETRIES_URL);
    if (!mocked || !route) {
      return fallback(config);
    }
    return respond(config, await answer(config, params.data, route));
  };
}
