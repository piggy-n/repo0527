import { z } from 'zod';
import { http, type TransferProgress } from '@/shared/http/client';

// 按实际目录接口校验；层级不限，children 为 null 或空数组的是资源节点（见 directory-tree.ts）
const resourceDirectorySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  code: z.string().nullish(),
  parentId: z.string().nullish(),
  icon: z.string().nullish(),
  iconSelected: z.string().nullish(),
  sort: z.number().nullish(),
  get children(): z.ZodOptional<z.ZodNullable<z.ZodArray<typeof resourceDirectorySchema>>> {
    return z.array(resourceDirectorySchema).nullable().optional();
  }
});

export type ResourceDirectory = z.infer<typeof resourceDirectorySchema>;

const resourceYearSchema = z.object({ label: z.string(), value: z.string() });

export type ResourceYear = z.infer<typeof resourceYearSchema>;

// 分页接口使用下划线字段名，年份为数字、enable 为字符串；界面只消费校验后的业务字段
const resourceRecordSchema = z.object({
  id: z.string().min(1),
  layer_name: z.string(),
  year: z.number().int().nullable(),
  dataset_name: z.string(),
  resource_name: z.string(),
  layer_code: z.string(),
  dataset_code: z.string(),
  slice: z.boolean(),
  enable: z.enum(['true', 'false'])
}).transform(row => ({
  id: row.id,
  name: row.layer_name,
  year: row.year,
  datasetName: row.dataset_name,
  resourceName: row.resource_name,
  layerCode: row.layer_code,
  datasetCode: row.dataset_code,
  hasSlice: row.slice,
  enabled: row.enable === 'true'
}));

export type ResourceRecord = z.infer<typeof resourceRecordSchema>;

// PageHelper 越界时会修正 pageNum；空列表的 pages 为 0，不能沿用文件管理的分页契约
const resourcePageSchema = z.object({
  list: z.array(resourceRecordSchema),
  total: z.number().int().nonnegative(),
  pageNum: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  pages: z.number().int().nonnegative()
});

export type ResourcePage = z.infer<typeof resourcePageSchema>;

export interface ResourcePageParams {
  /** 资源节点的目录 ID */
  resource: string;
  pageNum: number;
  pageSize: number;
  layerName?: string;
  year?: string;
}

/** 目录顺序由后端决定；加载失败由目录面板展示并重试 */
export function fetchResourceDirectory(signal?: AbortSignal) {
  return http.get('/resource-center/tree', { schema: z.array(resourceDirectorySchema), signal, silent: true });
}

/** 年份保持接口的显示文本、值和顺序，不补造当前年份 */
export function fetchResourceYears(signal?: AbortSignal) {
  return http.get('/resource-center/year/list', { schema: z.array(resourceYearSchema), signal, silent: true });
}

/** POST 是分页读取，支持取消；错误交给列表状态展示，避免重复弹出提示 */
export function fetchResourcePage(params: ResourcePageParams, signal?: AbortSignal) {
  return http.post('/resource-management/layer/page', params, { schema: resourcePageSchema, signal, silent: true });
}

/** 资源节点下的资源条数：按目录 ID 查一条，取总数；决定目录设置里能不能删除，删除前再查一次 */
export function fetchResourceCount(id: string, signal?: AbortSignal) {
  return fetchResourcePage({ resource: id, pageNum: 1, pageSize: 1 }, signal).then(page => page.total);
}

/**
 * 目录写入的业务参数；成功只消费公共信封，不假设尚未确认的 data 形状。
 * parentId 为 null 表示顶层；新增的 sort 决定在同级里的位置（后端按 sort 排序，2026-11-29 实测）
 */
export type ResourceDirectoryChange =
  | { kind: 'add'; parentId: string | null; name: string; sort: number }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'remove'; id: string };

/** 服务端写操作不随页面卸载取消；失败由目录弹窗呈现，401 仍由全局处理 */
export function changeResourceDirectory(change: ResourceDirectoryChange) {
  const options = { schema: z.unknown(), silent: true };
  if (change.kind === 'add') {
    const body = {
      name: change.name,
      code: change.name,
      parentId: change.parentId,
      public: false,
      sort: change.sort,
      children: []
    };
    return http.post('/resource-management/menu/add', body, options);
  }
  if (change.kind === 'rename') {
    return http.post('/resource-management/menu/edit', { id: change.id, name: change.name }, options);
  }
  return http.post('/resource-management/menu/delete', undefined, { ...options, query: { id: change.id } });
}

// 调入资源的可选树（2026-11-30、2026-12-08 实测）：资源是图层（列表里同一图层的各个年份），没有 children；
// code 是小写的"数据集代码_图层代码"，如 bgdc_ccwjq；「未分类」下资源的 resource 为 null（非 optional，保持与缺 resource 的目录区分）；
// 目录有 children，code 可能是 null
const transferResourceSchema = z.object({ code: z.string().min(1), name: z.string(), resource: z.string().nullable() });

const transferDirectorySchema = z.object({
  code: z.string().nullable(),
  name: z.string(),
  get children(): z.ZodArray<z.ZodUnion<[typeof transferDirectorySchema, typeof transferResourceSchema]>> {
    return z.array(z.union([transferDirectorySchema, transferResourceSchema]));
  }
});

export type TransferResource = z.infer<typeof transferResourceSchema>;
export type TransferDirectory = z.infer<typeof transferDirectorySchema>;
export type TransferNode = TransferDirectory | TransferResource;

/** 能调入目标资源节点的资源：后端去掉了目标本身（目标有下级时连同下级），没有资源的目录也在里面 */
export function fetchTransferTree(targetId: string, signal?: AbortSignal) {
  return http.get('/resource-management/select/tree', {
    query: { id: targetId },
    schema: z.array(transferDirectorySchema),
    signal,
    silent: true
  });
}

/**
 * 把资源（可选树里的 code）调到目标资源节点下，同一图层的各个年份一起调。后端按请求参数读取
 * （空正文报"请求参数缺失:id"），按接口文档用表单正文；成功只消费公共信封
 */
export function transferResources(targetId: string, codes: readonly string[]) {
  const body = new URLSearchParams({ id: targetId, codes: codes.join(',') });
  return http.post('/resource-management/select/resource', body, { schema: z.unknown(), silent: true });
}

// 资源节点下的资源（图层），顺序就是后端的排序；code 同调入资源的 code（如 csxhjctb_lctl）
// 实测（2026-12-07）每项还有 sort（排过才有值，返回已按它排好），界面只按返回的顺序，不读它
const directoryResourceSchema = z.object({ code: z.string().min(1), name: z.string() });

export type DirectoryResource = z.infer<typeof directoryResourceSchema>;

/** 资源节点下的资源，按后端的顺序 */
export function fetchDirectoryResources(id: string, signal?: AbortSignal) {
  return http.get('/resource-management/resource/tree', {
    query: { id },
    // 没有资源时 data 是 null
    schema: z.array(directoryResourceSchema).nullable().transform(list => list ?? []),
    signal,
    silent: true
  });
}

/** 提交资源节点下资源的整个顺序，sort 从 1 开始 */
export function sortDirectoryResources(menuId: string, codes: readonly string[]) {
  const body = codes.map((code, index) => ({ code, sort: index + 1 }));
  return http.put(`/resource-management/resource/sort/${encodeURIComponent(menuId)}`, body, {
    schema: z.unknown(),
    silent: true
  });
}

/** 修改资源名称：编码和新名称都在 query 里，没有正文 */
export function renameResource(code: string, name: string) {
  return http.post('/resource-management/resource/name/update', undefined, {
    query: { code, name },
    schema: z.unknown(),
    silent: true
  });
}

// 详情里的属性，只读；name 没配时是 null
const resourceAttributeSchema = z.looseObject({
  attrId: z.string().nullable(),
  name: z.string().nullable(),
  code: z.string(),
  fieldType: z.string(),
  fieldLength: z.string(),
  year: z.number().int().nullable()
});

export type ResourceAttribute = z.infer<typeof resourceAttributeSchema>;

// 2026-10-21、2026-10-22 实测的详情字段；数据来源是 submit_unit（旧页面读的 submitUnit 并不存在，显示为空）
const resourceDetailSchema = z.object({
  id: z.string().min(1),
  resourceName: z.string(),
  datasetName: z.string().nullish(),
  datasetCode: z.string().nullish(),
  // 同一数据集的图层代码，逗号分隔
  datasets: z.string().nullish(),
  year: z.number().int().nullable(),
  submit_unit: z.string().nullish(),
  layerName: z.string().nullish(),
  layerCode: z.string().nullish(),
  elementType: z.string().nullish(),
  layerRecord: z.number().int().nonnegative().nullish(),
  coordinate: z.string().nullish(),
  attributes: z.array(resourceAttributeSchema)
});

export type ResourceDetail = z.infer<typeof resourceDetailSchema>;

/** 详情和属性同源读取；校验响应身份，不能把另一资源的结构当作正在看的资源 */
export function fetchResourceDetail(id: string, signal?: AbortSignal) {
  return http.get('/resource-management/layer/struct', {
    query: { id },
    schema: resourceDetailSchema.refine(detail => detail.id === id, '资源详情 ID 不匹配'),
    signal,
    silent: true
  });
}

/** 启用或停用图层；后端按 RequestParam 读取，状态是 query 里的字符串布尔值，没有正文 */
export function setResourceStatus(id: string, enabled: boolean) {
  return http.post('/resource-management/layer/status', undefined, {
    query: { id, status: enabled ? 'true' : 'false' },
    schema: z.unknown(),
    silent: true
  });
}

// 2026-12-03 实测 /resource-management/layer/config：enable 为字符串布尔值，取消关联后 dict 可能为 " " 或 ""
const resourceFieldConfigSchema = z.object({
  attrId: z.string().min(1),
  name: z.string().nullable(),
  code: z.string(),
  fieldType: z.string(),
  enable: z.enum(['true', 'false']),
  // 2026-12-08 实测：重要字段，没设置过的是 null
  enableImportant: z.enum(['true', 'false']).nullable(),
  control: z.enum(['SELECT', 'INPUT', 'AREA', 'DATE']),
  dict: z.string().nullable(),
  dictName: z.string().nullable()
}).transform(row => ({
  attrId: row.attrId,
  name: row.name?.trim() || null,
  code: row.code,
  fieldType: row.fieldType,
  enabled: row.enable === 'true',
  important: row.enableImportant === 'true',
  control: row.control,
  dictionaryId: row.dict?.trim() || null,
  dictionaryName: row.dictName?.trim() || null
}));

export type ResourceFieldConfig = z.infer<typeof resourceFieldConfigSchema>;

/** 获取资源的查询字段配置列表 */
export function fetchResourceConfig(id: string, signal?: AbortSignal) {
  return http.get('/resource-management/layer/config', {
    query: { id },
    schema: z.array(resourceFieldConfigSchema),
    signal,
    silent: true
  });
}

/** 修改单个字段名称；后端按 form-data 读取 attrId 与 name（清空时 name 传空串） */
export function updateResourceFieldName(attrId: string, name: string | null) {
  const body = new FormData();
  body.append('attrId', attrId);
  body.append('name', name ?? '');
  return http.post('/resource-management/layer/edit/field', body, {
    schema: z.unknown(),
    silent: true
  });
}

/** 字段启用或禁用；2026-12-03 实测后端按请求参数读取（传 JSON 报请求参数缺失:attrId），用表单正文发送 */
export function setResourceFieldStatus(attrId: string, enabled: boolean) {
  const body = new URLSearchParams({ attrId, status: enabled ? 'true' : 'false' });
  return http.post('/resource-management/layer/config/update-status', body, {
    schema: z.unknown(),
    silent: true
  });
}

/** 设为重要字段或取消；后端按 form-data 读取 attrId 与字符串 status */
export function setResourceFieldImportant(attrId: string, important: boolean) {
  const body = new FormData();
  body.append('attrId', attrId);
  body.append('status', important ? 'true' : 'false');
  return http.post('/resource-management/layer/config/important-status', body, {
    schema: z.unknown(),
    silent: true
  });
}

/** 字段关联或取消关联字典；取消关联时 dict 传空串，后端同步更新 control 和 dictName */
export function bindResourceFieldDictionary(attrId: string, dictionaryId: string | null) {
  return http.post('/resource-management/layer/config/bind-dict', undefined, {
    query: { attrId, dict: dictionaryId ?? '' },
    schema: z.unknown(),
    silent: true
  });
}

/** 数据下载申请的正文，字段名沿用旧页面的 /api/apply/create 调用 */
export interface DataApplication {
  applyName: string;
  receiverDeptCode: string;
  layerCode: string;
  startDate: string;
  endDate: string;
  /** 行政区划代码 */
  xzqdm: string;
  /** 小写逗号串，如 excel,shp */
  dataFormats: string;
  applyPurpose: string;
}

/**
 * 提交数据下载申请（审核通过后在申请列表里下载，不在本页）。成功的 data 还没有实测，
 * 和导入一样只判断业务码、丢弃 data，不推断申请编号（docs/modules/resource-management.md 的待联调）
 */
export function createDataApplication(application: DataApplication) {
  return http.post('/api/apply/create', application, {
    schema: z.unknown().transform(() => undefined),
    silent: true
  });
}

export interface ResourceExcelImport {
  file: File;
  year: number | null;
  /** 以后全量导入会用，目前仅针对当前图层导入时暂不发送 */
  datasetCode?: string;
  /** 当前资源图层 ID，必传，传入后仅针对当前图层导入 */
  layerId: string;
}

/** 导入属性规范 Excel；后端按 form-data 读取 file、year、layerId（及预留的 datasetCode），返回 data 为 null */
export function importResourceExcel(input: ResourceExcelImport, onUploadProgress?: (value: TransferProgress) => void) {
  const body = new FormData();
  body.append('file', input.file);
  if (input.year !== null) {
    body.append('year', String(input.year));
  }
  if (input.datasetCode) {
    body.append('datasetCode', input.datasetCode);
  }
  body.append('layerId', input.layerId);
  return http.post('/resource-management/layer/create-attribute-by-excel', body, {
    // 后端返回 { success: true, code: 200, data: null, msg }，成功只消费公共信封
    schema: z.unknown().transform(() => undefined),
    onUploadProgress,
    silent: true
  });
}
