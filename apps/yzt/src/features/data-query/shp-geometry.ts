import type { AreaAnalyzer } from '@/shared/map/area/area-analyzer';
import { checkShpScopeSize, readShpScopeBuffer, type ShpScopeResult } from '@/shared/map/area/shp-scope';

/** 从上传的 .shp 或 .zip 文件中提取空间统计用的 GeoJSON 几何字符串 */
export type ShpGeometryResult = ShpScopeResult;

export interface ReadShpGeometryOptions {
  /** 浏览器环境传入复用 area.worker.ts 的分析器以在 Worker 中异步解压解析；测试或无 Worker 环境自动回退当前线程 */
  readonly analyzer?: Pick<AreaAnalyzer, 'readShpScope'> | null;
  readonly signal?: AbortSignal;
}

/**
 * 解析数据查询上传的 SHP / ZIP 文件为经校验与按需简化的标准经纬度 GeoJSON 几何字符串，供空间统计与统计导出使用；
 * 仅在统计视图启用且当前范围为 shp 时按需调用，不影响普通属性表格的上传查询
 */
export async function readShpGeometry(file: File, options?: ReadShpGeometryOptions): Promise<ShpGeometryResult> {
  const sizeError = checkShpScopeSize(file.name, file.size);
  if (sizeError !== null) {
    return { ok: false, reason: sizeError };
  }
  const signal = options?.signal ?? new AbortController().signal;
  if (options?.analyzer) {
    return options.analyzer.readShpScope(file, signal);
  }
  const buffer = await file.arrayBuffer();
  signal.throwIfAborted();
  return readShpScopeBuffer({ name: file.name, buffer });
}
