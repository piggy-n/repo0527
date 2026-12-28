// @vitest-environment node
import { strToU8, zipSync } from 'fflate';
import type { MultiPolygon, Polygon, Position } from 'geojson';
import { describe, expect, it } from 'vitest';
import { ANALYSIS_VERTICES, AREA_LIMITS, prepareScopeGeometry } from '@/shared/map/area/area-geometry';
import { required } from '@/shared/testing/required';
import { readShpGeometry, type ShpGeometryResult } from './shp-geometry';

const failureReason = (result: ShpGeometryResult): string | null => (result.ok ? null : result.reason);

const clockwise = (west: number, south: number, east: number, north: number): Position[] => [
  [west, south],
  [west, north],
  [east, north],
  [east, south],
  [west, south]
];

/** 按 ESRI 格式构造最小 .shp 二进制：shapeType 5 为面，1 为点 */
function makeShpBytes(shapeType: number, records: readonly Position[][][]): Uint8Array {
  const contents = records.map(rings => {
    if (shapeType === 1) {
      const [x = 0, y = 0] = rings[0]?.[0] ?? [];
      const view = new DataView(new ArrayBuffer(20));
      view.setInt32(0, 1, true);
      view.setFloat64(4, x, true);
      view.setFloat64(12, y, true);
      return new Uint8Array(view.buffer);
    }
    const points = rings.flat();
    const view = new DataView(new ArrayBuffer(44 + 4 * rings.length + 16 * points.length));
    view.setInt32(0, shapeType, true);
    view.setInt32(36, rings.length, true);
    view.setInt32(40, points.length, true);
    let offset = 44;
    let start = 0;
    for (const ring of rings) {
      view.setInt32(offset, start, true);
      offset += 4;
      start += ring.length;
    }
    for (const [x = 0, y = 0] of points) {
      view.setFloat64(offset, x, true);
      view.setFloat64(offset + 8, y, true);
      offset += 16;
    }
    return new Uint8Array(view.buffer);
  });
  const total = 100 + contents.reduce((sum, content) => sum + 8 + content.byteLength, 0);
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 9994);
  view.setInt32(24, total / 2);
  view.setInt32(28, 1000, true);
  view.setInt32(32, shapeType, true);
  let offset = 100;
  contents.forEach((content, index) => {
    view.setInt32(offset, index + 1);
    view.setInt32(offset + 4, content.byteLength / 2);
    bytes.set(content, offset + 8);
    offset += 8 + content.byteLength;
  });
  return bytes;
}

const CGCS2000 =
  'GEOGCS["GCS_China_Geodetic_Coordinate_System_2000",DATUM["D_China_2000",' +
  'SPHEROID["CGCS2000",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const GK_ZONE_40 =
  `PROJCS["CGCS2000_3_Degree_GK_Zone_40",${CGCS2000},PROJECTION["Gauss_Kruger"],` +
  'PARAMETER["False_Easting",40500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",120.0],' +
  'PARAMETER["Scale_Factor",1.0],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';

const NANJING = [clockwise(118.8, 32.0, 118.82, 32.02)];
const NEIGHBOR = [clockwise(118.9, 32.0, 118.92, 32.02)];
const PROJECTED = [clockwise(40499000, 3539000, 40501000, 3541000)];

function toFile(name: string, content: Uint8Array | string): File {
  const bytes = typeof content === 'string' ? strToU8(content) : content;
  return new File([bytes.slice()], name);
}

function toZipFile(name: string, entries: Record<string, Uint8Array | string>): File {
  const packed = zipSync(
    Object.fromEntries(
      Object.entries(entries).map(([key, value]) => [key, typeof value === 'string' ? strToU8(value) : value])
    )
  );
  return toFile(name, packed);
}

describe('readShpGeometry', () => {
  it('解析经纬度单面 .shp 为 Polygon GeoJSON 字符串', async () => {
    const result = await readShpGeometry(toFile('range.shp', makeShpBytes(5, [NANJING])));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const parsed = JSON.parse(result.geometry) as Polygon;
    expect(parsed.type).toBe('Polygon');
    expect(parsed.coordinates).toHaveLength(1);
    expect(parsed.coordinates[0]?.[0]).toStrictEqual([118.8, 32.0]);
  });

  it('解析带 .prj 的三度带投影 .zip 并转换为经纬度 Polygon', async () => {
    const archive = toZipFile('zone40.zip', {
      'zone40.shp': makeShpBytes(5, [PROJECTED]),
      'zone40.prj': GK_ZONE_40
    });
    const result = await readShpGeometry(archive);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const parsed = JSON.parse(result.geometry) as Polygon;
    expect(parsed.type).toBe('Polygon');
    const [lng = 0, lat = 0] = parsed.coordinates[0]?.[0] ?? [];
    expect(lng).toBeCloseTo(120, 1);
    expect(lat).toBeCloseTo(31.98, 1);
  });

  it('多个面记录或多个面图层合并为 MultiPolygon，并忽略压缩包里的点图层', async () => {
    const archive = toZipFile('multi.zip', {
      'a.shp': makeShpBytes(5, [NANJING]),
      'b.shp': makeShpBytes(5, [NEIGHBOR]),
      'c.shp': makeShpBytes(1, [NANJING])
    });
    const result = await readShpGeometry(archive);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const parsed = JSON.parse(result.geometry) as MultiPolygon;
    expect(parsed.type).toBe('MultiPolygon');
    expect(parsed.coordinates).toHaveLength(2);
  });

  it('空文件、不支持扩展名、损坏压缩包与缺少 .shp 时返回明确失败原因', async () => {
    expect(await readShpGeometry(toFile('empty.shp', new Uint8Array()))).toStrictEqual({
      ok: false,
      reason: 'empty.shp 是空文件'
    });
    expect(await readShpGeometry(toFile('bad.kml', '<kml/>'))).toStrictEqual({
      ok: false,
      reason: '请上传 .zip 压缩包或 .shp 面图层文件'
    });
    expect(await readShpGeometry(toFile('broken.zip', 'not-a-zip'))).toStrictEqual({
      ok: false,
      reason: 'broken.zip 已损坏或不是有效的 zip 压缩包'
    });
    expect(await readShpGeometry(toZipFile('no-shp.zip', { 'only.dbf': 'x' }))).toStrictEqual({
      ok: false,
      reason: 'no-shp.zip 中未找到 .shp 文件'
    });
  });

  it('点图层、截断文件、无 .prj 投影坐标、经纬度颠倒与超大解压包均拒绝并返回提示', async () => {
    expect(await readShpGeometry(toFile('pts.shp', makeShpBytes(1, [NANJING])))).toStrictEqual({
      ok: false,
      reason: 'pts.shp 不是面图层，暂不支持作为统计范围'
    });

    const whole = makeShpBytes(5, [NANJING]);
    expect(await readShpGeometry(toFile('cut.shp', whole.slice(0, whole.length - 20)))).toStrictEqual({
      ok: false,
      reason: 'cut.shp 文件不完整，请重新导出后上传'
    });

    expect(await readShpGeometry(toFile('proj.shp', makeShpBytes(5, [PROJECTED])))).toStrictEqual({
      ok: false,
      reason: '缺少 .prj 坐标系文件且坐标非经纬度，请将 .shp 与 .prj 打包为 .zip 后上传'
    });

    const badPrj = toZipFile('bad-prj.zip', {
      'a.shp': makeShpBytes(5, [PROJECTED]),
      'a.prj': 'PROJCS["Unknown",GARBAGE'
    });
    const badPrjResult = await readShpGeometry(badPrj);
    expect(failureReason(badPrjResult)).toContain('无法识别 .prj');

    const swapped = [NANJING[0]?.map(([x = 0, y = 0]) => [y, x]) ?? []];
    expect(await readShpGeometry(toFile('swapped.shp', makeShpBytes(5, [swapped])))).toStrictEqual({
      ok: false,
      reason: 'SHP 文件经纬度坐标可能颠倒，请检查后重新上传'
    });

    const zipBomb = zipSync({ 'a.shp': makeShpBytes(5, [NANJING]) });
    const view = new DataView(zipBomb.buffer);
    for (let offset = 0; offset < zipBomb.length - 4; offset += 1) {
      if (view.getUint32(offset, true) === 0x02014b50) {
        view.setUint32(offset + 24, 300 * 1024 * 1024, true);
      }
    }
    const bombResult = await readShpGeometry(toFile('bomb.zip', zipBomb));
    expect(failureReason(bombResult)).toContain('上限');
  });

  it('高密多边形自动抽稀至 ANALYSIS_VERTICES 上限内，超 AREA_LIMITS.vertices 顶点数直接拒绝', async () => {
    // 构造 6000 顶点圆环：解析后自动抽稀到 <= 5000 顶点，避免超大 JSON 阻塞接口
    const count = 6000;
    const denseRing: Position[] = [];
    for (let i = 0; i < count; i += 1) {
      const angle = (2 * Math.PI * i) / count;
      denseRing.push([118.8 + 0.05 * Math.cos(angle), 32.05 + 0.05 * Math.sin(angle)]);
    }
    denseRing.push(required(denseRing[0], '起点'));
    const denseResult = await readShpGeometry(toFile('dense.shp', makeShpBytes(5, [[denseRing]])));
    const parsed = JSON.parse(required(denseResult.ok ? denseResult.geometry : null, '抽稀后的几何')) as Polygon;
    expect(parsed.type).toBe('Polygon');
    expect((parsed.coordinates[0]?.length ?? 0) - 1).toBeLessThanOrEqual(ANALYSIS_VERTICES);

    // 超过 AREA_LIMITS.vertices（500,000）顶点直接返回顶点超限错误
    const oversized: Position[] = Array.from({ length: AREA_LIMITS.vertices + 2 }, (_, i) => [
      118.8 + (i % 100) * 0.0001,
      32.0 + Math.floor(i / 100) * 0.0001
    ]);
    oversized.push([118.8, 32.0]);
    const overResult = prepareScopeGeometry([[oversized]]);
    expect(overResult.ok).toBe(false);
    expect(overResult.ok ? '' : overResult.reason).toContain('超过 500,000 个上限');
  });
});
