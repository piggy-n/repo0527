import { unzipSync } from 'fflate';
import type { Geometry, MultiPolygon, Polygon, Position } from 'geojson';
import { AREA_LIMITS, coordinateIssue } from '@/shared/map/area/area-geometry';

/** 从上传的 .shp 或 .zip 文件中提取空间统计用的 GeoJSON 几何字符串 */
export type ShpGeometryResult =
  | { readonly ok: true; readonly geometry: string }
  | { readonly ok: false; readonly reason: string };

interface ShpEntry {
  readonly name: string;
  readonly shp: Uint8Array;
  readonly prj: string | null;
}

const extensionOf = (name: string): string => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
const baseNameOf = (name: string): string => name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
const decodeText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const formatMb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const isWantedZipEntry = (name: string): boolean => !name.includes('__MACOSX') && /\.(shp|prj)$/i.test(name);

function checkShpHeader(entry: ShpEntry): string | null {
  const { shp, name } = entry;
  if (shp.byteLength < 100) {
    return `${name}.shp 不完整或不是有效的 Shapefile`;
  }
  const view = new DataView(shp.buffer, shp.byteOffset, shp.byteLength);
  if (view.getInt32(0) !== 9994) {
    return `${name}.shp 不是有效的 Shapefile`;
  }
  if (view.getInt32(24) * 2 > shp.byteLength) {
    return `${name}.shp 文件不完整，请重新导出后上传`;
  }
  const rawType = view.getInt32(32, true);
  const shapeType = rawType === 31 ? rawType : rawType % 10;
  if (shapeType !== 5) {
    return `${name}.shp 不是面图层，暂不支持作为统计范围`;
  }
  return null;
}

function collectPolygons(geometry: Geometry | null, into: Position[][][]): void {
  if (!geometry) {
    return;
  }
  if (geometry.type === 'Polygon') {
    into.push(geometry.coordinates);
  } else if (geometry.type === 'MultiPolygon') {
    into.push(...geometry.coordinates);
  } else if (geometry.type === 'GeometryCollection') {
    for (const item of geometry.geometries) {
      collectPolygons(item, into);
    }
  }
}

type ExtractedEntries =
  | { readonly ok: true; readonly entries: readonly ShpEntry[] }
  | { readonly ok: false; readonly reason: string };

function extractEntries(fileName: string, buffer: ArrayBuffer): ExtractedEntries {
  const ext = extensionOf(fileName);
  const bytes = new Uint8Array(buffer);
  if (ext === 'shp') {
    return { ok: true, entries: [{ name: baseNameOf(fileName), shp: bytes, prj: null }] };
  }
  if (ext !== 'zip') {
    return { ok: false, reason: '请上传 .zip 压缩包或 .shp 面图层文件' };
  }
  let totalUnzipped = 0;
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipSync(bytes, {
      filter: entry => {
        if (isWantedZipEntry(entry.name)) {
          totalUnzipped += entry.originalSize;
        }
        return false;
      }
    });
    if (totalUnzipped > AREA_LIMITS.unzippedBytes) {
      return { ok: false, reason: `压缩包解压后超过 ${formatMb(AREA_LIMITS.unzippedBytes)} 上限` };
    }
    unzipped = unzipSync(bytes, { filter: entry => isWantedZipEntry(entry.name) });
  } catch {
    return { ok: false, reason: `${fileName} 已损坏或不是有效的 zip 压缩包` };
  }
  const names = Object.keys(unzipped);
  const shps = names.filter(name => extensionOf(name) === 'shp');
  if (shps.length === 0) {
    return { ok: false, reason: `${fileName} 中未找到 .shp 文件` };
  }
  const prjOf = (shpPath: string): string | null => {
    const stem = shpPath.slice(0, -4).toLowerCase();
    const key = names.find(name => extensionOf(name) === 'prj' && name.slice(0, -4).toLowerCase() === stem);
    const content = key === undefined ? undefined : unzipped[key];
    return content === undefined ? null : decodeText(content);
  };
  const entries = shps.flatMap(name => {
    const shp = unzipped[name];
    return shp ? [{ name: baseNameOf(name), shp, prj: prjOf(name) }] : [];
  });
  return { ok: true, entries };
}

/**
 * 解析数据查询上传的 SHP / ZIP 文件为标准经纬度 GeoJSON 几何字符串，供空间统计与统计导出使用；
 * 仅在统计视图启用且当前范围为 shp 时按需调用，不影响普通属性表格的上传查询
 */
export async function readShpGeometry(file: File): Promise<ShpGeometryResult> {
  if (file.size === 0) {
    return { ok: false, reason: `${file.name} 是空文件` };
  }
  if (file.size > AREA_LIMITS.fileBytes) {
    return { ok: false, reason: `文件超过 ${formatMb(AREA_LIMITS.fileBytes)} 上限，无法解析统计范围` };
  }
  const buffer = await file.arrayBuffer();
  const extracted = extractEntries(file.name, buffer);
  if (!extracted.ok) {
    return extracted;
  }

  const { parseShp } = await import('shpjs');
  const polygons: Position[][][] = [];
  let hasPrj = false;
  let polygonLayers = 0;

  for (const entry of extracted.entries) {
    const headerError = checkShpHeader(entry);
    if (headerError) {
      if (extracted.entries.length > 1) {
        continue;
      }
      return { ok: false, reason: headerError };
    }
    polygonLayers += 1;
    if (entry.prj) {
      hasPrj = true;
    }
    let geometries: (Geometry | null)[];
    try {
      geometries = parseShp(entry.shp, entry.prj ?? undefined);
    } catch {
      return { ok: false, reason: `${entry.name}.shp 解析失败，文件可能已损坏` };
    }
    for (const geometry of geometries) {
      collectPolygons(geometry, polygons);
    }
  }

  if (polygonLayers === 0 || polygons.length === 0) {
    return { ok: false, reason: '上传的 SHP 文件中未包含有效的面几何，无法统计' };
  }

  const issue = coordinateIssue(polygons);
  if (issue === 'invalid') {
    return { ok: false, reason: 'SHP 文件坐标包含无效数值，无法统计' };
  }
  if (issue === 'swapped') {
    return { ok: false, reason: 'SHP 文件经纬度坐标可能颠倒，请检查后重新上传' };
  }
  if (issue === 'projected') {
    return {
      ok: false,
      reason: hasPrj
        ? '无法识别 .prj 中的投影坐标系，请转换为 CGCS2000 或 WGS84 经纬度后上传'
        : '缺少 .prj 坐标系文件且坐标非经纬度，请将 .shp 与 .prj 打包为 .zip 后上传'
    };
  }

  const geometry: Polygon | MultiPolygon =
    polygons.length === 1 && polygons[0]
      ? { type: 'Polygon', coordinates: polygons[0] }
      : { type: 'MultiPolygon', coordinates: polygons };
  return { ok: true, geometry: JSON.stringify(geometry) };
}
