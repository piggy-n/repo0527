import type { ViewBounds } from '@mx/map-core';
import { z } from 'zod';
import { fetchFile } from '@/shared/file-transfer';
import { http } from '@/shared/http/client';
import { configuredFieldName } from '@/shared/map/feature-detail/api';
import { geometryTextSchema } from '@/shared/map/geometry-schema';

// 查询接口成功时没有信封，失败时返回信封（ADR 0047 第 8 节）；结构按 2026-10-28 实测确定（docs/archive/migration.md）

/** 结果表的一行：字段按图层不同，由列配置按需读取 */
const recordSchema = z.record(z.string(), z.unknown());

export type ResultRecord = z.infer<typeof recordSchema>;

// 分页插件（PageHelper）的返回，还有 startRow、navigatepageNums 等字段，用不到
const pageSchema = z.object({ total: z.number(), pageNum: z.number(), pages: z.number(), list: z.array(recordSchema) });

export type ResultPage = z.infer<typeof pageSchema>;

/** 空间查询命中的要素：只有主键和几何 */
const featuresSchema = z.array(z.object({ guid: z.string(), geom: geometryTextSchema }));

export type ResultFeatures = z.infer<typeof featuresSchema>;

/**
 * 一个图层的一次查询（ADR 0176 第 7 节）：全省、行政区按区划代码查属性接口，画的范围、上传的 shp 查空间接口；
 * 都带这个图层的条件（接口的 conditions，没有条件时是空字符串）
 */
export type QueryRequest =
  | {
      readonly kind: 'attribute';
      readonly layerCode: string;
      readonly xzqdm: string;
      readonly conditions: string;
    }
  | {
      readonly kind: 'geometry';
      readonly layerCode: string;
      /** GeoJSON 几何的字符串 */
      readonly geometry: string;
      /** 几何的外包框，定位用 */
      readonly bounds: ViewBounds;
      readonly conditions: string;
    }
  | {
      readonly kind: 'shp';
      readonly layerCode: string;
      /** 每选一次文件加 1；查询缓存按它区分不同的文件（File 序列化后都是空对象） */
      readonly fileId: number;
      readonly file: File;
      readonly conditions: string;
    };

/** 条件的控件：选择框、输入框、面积型、日期型 */
export type FieldControl = 'SELECT' | 'INPUT' | 'AREA' | 'DATE';

/** 字典项：code 拼进条件，name 显示；有下级时是一组 */
export interface FieldOption {
  readonly code: string;
  readonly name: string;
  readonly children: readonly FieldOption[];
}

/** 资源某一年能设条件的字段（启用的），重要的在前 */
export interface AttributeField {
  readonly code: string;
  readonly name: string;
  readonly control: FieldControl;
  readonly important: boolean;
  /** 关联的字典的项；没有关联时为空 */
  readonly options: readonly FieldOption[];
}

/** 资源某一年全量表头字段配置（来自 attribute-dict，含未启用项） */
export interface TableFieldMeta {
  readonly code: string;
  /** 后端配置的有效名称；未配置、为"-"或与字段编码相同时为 null */
  readonly name: string | null;
  readonly important: boolean;
  readonly enabled: boolean;
}

/** 资源某一年 attribute-dict 解析结果：启用的条件字段 + 全量表头元数据 */
export interface LayerFieldsCatalog {
  readonly fields: readonly AttributeField[];
  readonly allFields: readonly TableFieldMeta[];
}

// 2026-12-08 实测 attribute-dict：字典项同字典管理的 /zd-item（mc 名称、dm 代码、xh 序号），按 children 成树
interface RawOption {
  readonly mc: string;
  readonly dm?: string | null | undefined;
  readonly xh?: number | null | undefined;
  readonly children?: readonly RawOption[] | null | undefined;
}

const rawOptionSchema: z.ZodType<RawOption> = z.lazy(() =>
  z.object({
    mc: z.string(),
    dm: z.string().nullish(),
    xh: z.number().nullish(),
    children: z.array(rawOptionSchema).nullish()
  })
);

// 代码为空的拼名称
function optionsOf(items: readonly RawOption[]): FieldOption[] {
  return items
    .toSorted((a, b) => (a.xh ?? 0) - (b.xh ?? 0))
    .map(item => ({ code: item.dm?.trim() || item.mc, name: item.mc, children: optionsOf(item.children ?? []) }));
}

// 同 /layer/config 的一行（resource-management 的 resourceFieldConfigSchema），多一个 dictItems；
// 2026-12-08 实测：enableImportant 可能没有，没起名的字段 name 是 "-"
const attributeFieldSchema = z.object({
  name: z.string().nullable(),
  code: z.string(),
  enable: z.enum(['true', 'false']),
  enableImportant: z.enum(['true', 'false']).nullish(),
  control: z.enum(['SELECT', 'INPUT', 'AREA', 'DATE']),
  dict: z.string().nullable(),
  dictItems: z.array(rawOptionSchema).nullish()
});

const fieldName = (name: string | null, code: string) => {
  const trimmed = name?.trim();
  return trimmed && trimmed !== '-' ? trimmed : code;
};

const attributeFieldsSchema = z.array(attributeFieldSchema).transform((rows): LayerFieldsCatalog => {
  const all = rows.map(
    (row): TableFieldMeta => ({
      code: row.code,
      name: configuredFieldName(row.code, row.name),
      important: row.enableImportant === 'true',
      enabled: row.enable === 'true'
    })
  );
  const enabled = rows
    .filter(row => row.enable === 'true')
    .map((row): AttributeField => {
      const linked = Boolean(row.dict?.trim());
      // 关联了字典的是选择框；选择框取消了关联时退回输入框
      let control: FieldControl = row.control === 'SELECT' ? 'INPUT' : row.control;
      if (linked) {
        control = 'SELECT';
      }
      return {
        code: row.code,
        name: fieldName(row.name, row.code),
        control,
        important: row.enableImportant === 'true',
        options: linked ? optionsOf(row.dictItems ?? []) : []
      };
    });
  return {
    fields: [...enabled.filter(field => field.important), ...enabled.filter(field => !field.important)],
    allFields: [...all.filter(field => field.important), ...all.filter(field => !field.important)]
  };
});

/** 资源某一年能设条件的字段及全量表头元数据 */
export function fetchAttributeFields(code: string, year: number, signal?: AbortSignal) {
  return http.get('/resource-management/layer/attribute-dict', {
    query: { property: code, year },
    schema: attributeFieldsSchema,
    signal,
    silent: true
  });
}

export interface PageParams {
  readonly pageNum: number;
  readonly pageSize: number;
}

// shp 查询：文件放在正文里，其余参数放在地址里（同旧页面）
function shpForm(file: File): FormData {
  const form = new FormData();
  form.append('file', file);
  return form;
}

/** 结果表的一页；失败由结果面板显示并重试，不弹全局提示 */
export function fetchResultPage(request: QueryRequest, { pageNum, pageSize }: PageParams, signal?: AbortSignal) {
  const options = { schema: pageSchema, envelope: false, silent: true, signal } as const;
  if (request.kind === 'attribute') {
    const { layerCode, xzqdm, conditions } = request;
    return http.get('/api/query/attr/page', { ...options, query: { layerCode, xzqdm, conditions, pageNum, pageSize } });
  }
  if (request.kind === 'geometry') {
    const { layerCode, geometry, conditions } = request;
    return http.get('/api/query/scope/geojson/page', {
      ...options,
      query: { layerCode, geometry, conditions, pageNum, pageSize }
    });
  }
  const query = { layerCode: request.layerCode, conditions: request.conditions, pageNum, pageSize };
  return http.post('/api/query/scope/shp/page', shpForm(request.file), { ...options, query });
}

/** 空间查询命中的全部要素，画在地图上；属性类的结果在地图上用 MVT，不用这个接口 */
export function fetchResultFeatures(
  request: Extract<QueryRequest, { kind: 'geometry' | 'shp' }>,
  signal?: AbortSignal
) {
  const options = { schema: featuresSchema, envelope: false, signal } as const;
  if (request.kind === 'geometry') {
    const { layerCode, geometry, conditions } = request;
    return http.get('/api/query/scope/geojson', { ...options, query: { layerCode, geometry, conditions } });
  }
  const query = { layerCode: request.layerCode, conditions: request.conditions };
  return http.post('/api/query/scope/shp', shpForm(request.file), { ...options, query });
}

/** 导出格式，直接对应接口的 format；多选时用逗号连接，后端打包成一个 zip */
export type ExportFormat = 'excel' | 'shp' | 'gdb';

/** 导出的文件名（后端没有给出时用）：沿用旧页面的规则 */
export function exportFileName(baseName: string, formats: readonly ExportFormat[]): string {
  const [only] = formats;
  if (formats.length > 1 || only === undefined) {
    return `${baseName}.zip`;
  }
  return only === 'excel' ? `${baseName}.xlsx` : `${baseName}_${only}.zip`;
}

/** 导出一个图层最后一次成功的查询 */
export function exportResult(
  request: QueryRequest,
  formats: readonly ExportFormat[],
  baseName: string,
  signal?: AbortSignal
) {
  const format = formats.join(',');
  const fallbackName = exportFileName(baseName, formats);
  const options = { fallbackName, method: 'post', signal } as const;
  if (request.kind === 'attribute') {
    const { layerCode, xzqdm, conditions } = request;
    const body = { layerCode, xzqdm, relation: '', conditions, format, fileName: baseName };
    return fetchFile('/api/export/region', { ...options, body });
  }
  if (request.kind === 'geometry') {
    const { layerCode, geometry, conditions } = request;
    const body = { layerCode, geometry, relation: 'INTERSECTS', conditions, format, fileName: baseName };
    return fetchFile('/api/export/geojson', { ...options, body });
  }
  // shp 的导出要把上传的文件再传一次（同旧页面）
  const body = shpForm(request.file);
  body.append('layerCode', request.layerCode);
  body.append('relation', 'INTERSECTS');
  body.append('conditions', request.conditions);
  body.append('format', format);
  body.append('fileName', baseName);
  return fetchFile('/api/export/shp', { ...options, body });
}
