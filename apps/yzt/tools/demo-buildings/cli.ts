import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { MultiPolygon, Polygon } from 'geojson';
import { z } from 'zod';
import { type BuildingFile, decodeBuildings } from '../../src/app/demo/building-data.ts';
import {
  areaFloors,
  type Building,
  type County,
  generateBuildings,
  MIN_STOREY,
  type Parcel,
  serializeBuildings
} from './generate.ts';

// 生成演示的单体建筑（docs/demo/industry-space.md）：只读 180 不要 token 的查询接口，写到 src/app/demo/buildings.json

const HELP = `用法（在 apps/yzt 下）：
  node tools/demo-buildings/cli.ts [--base-url=http://192.168.1.180:18010] [--out=src/app/demo/buildings.json]

读产业面（csxhjctb_cya_2026）和城区内房屋建筑面（csxhjctb_cqnfwjza_2026），楼按不可达极点挂到产业面上，补地上层数；
同样的数据得到同样的文件`;

const APP_DIR = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_OUT = 'src/app/demo/buildings.json';
const COUNTY_FILE = 'src/shared/map/boundary/data/jiangsu-county.json';
const SOURCE = { parcels: 'csxhjctb_cya_2026', buildings: 'csxhjctb_cqnfwjza_2026' };

// 查楼时地块的外包框外扩约 30 米，免得压在框边上的楼因为求交的精度漏掉
const BOX_MARGIN = 0.0003;
// 按 guid 取几何时一次查几栋（条件写在地址里）
const GUIDS_PER_REQUEST = 40;
const CONCURRENCY = 6;
const ATTEMPTS = 3;

const WORLD_RING = [
  [-180, -85],
  [180, -85],
  [180, 85],
  [-180, 85],
  [-180, -85]
];
// 取完整几何：范围用"全世界"（带地块的范围查会沿地块边裁掉）
const WORLD = JSON.stringify({ type: 'Polygon', coordinates: [WORLD_RING] });
const ALL = `"guid" LIKE '%'`;

// 面的几何只确认类型和坐标是数组，坐标交给 turf 和 polylabel
const areaShapeSchema = z.object({ type: z.enum(['Polygon', 'MultiPolygon']), coordinates: z.array(z.unknown()) });
const areaGeometrySchema = z.custom<Polygon | MultiPolygon>(value => areaShapeSchema.safeParse(value).success);

const geometriesSchema = z.array(
  z.object({ guid: z.string(), geom: z.string().transform(text => areaGeometrySchema.parse(JSON.parse(text))) })
);

const parcelAttributesSchema = z.object({
  total: z.number(),
  list: z.array(z.object({ guid: z.string(), cc: z.string(), type: z.string(), farea: z.number() }))
});

const amountSchema = z
  .number()
  .nullish()
  .transform(value => value ?? null);

const candidatesSchema = z.object({
  total: z.number(),
  list: z.array(z.object({ guid: z.string(), height: amountSchema, gbarea: amountSchema, farea: amountSchema }))
});

const countiesSchema = z.object({
  features: z.array(z.object({ properties: z.object({ code: z.string() }), geometry: areaGeometrySchema }))
});

type Candidate = Omit<Building, 'geometry'>;

async function getJson(baseUrl: string, path: string, query: Record<string, string>): Promise<unknown> {
  const url = new URL(path, baseUrl);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  // 失败了等一会儿再试，最多 ATTEMPTS 次
  for (let attempt = 1; ; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- 重试要等上一次失败
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`${url.pathname} 返回 ${response.status}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- 读完这一次的结果就返回
      return await response.json();
    } catch (error) {
      if (attempt >= ATTEMPTS) {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- 重试前等一会儿
    await delay(500 * attempt);
  }
}

/** 依次处理，同时最多 CONCURRENCY 个；结果的先后同 items */
async function inPool<T, R>(items: readonly T[], task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  const queue = items.entries();
  const worker = async () => {
    for (const [index, item] of queue) {
      // oxlint-disable-next-line no-await-in-loop -- 每个 worker 一次只发一个请求
      results[index] = await task(item);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return results;
}

async function readParcels(baseUrl: string): Promise<Parcel[]> {
  const attributes = parcelAttributesSchema.parse(
    await getJson(baseUrl, '/api/query/attr/page', {
      layerCode: SOURCE.parcels,
      xzqdm: '320000',
      conditions: ALL,
      pageNum: '1',
      pageSize: '5000'
    })
  );
  if (attributes.list.length !== attributes.total) {
    throw new Error(`产业面的属性只取到 ${attributes.list.length} 条，共 ${attributes.total} 条`);
  }
  const geometries = geometriesSchema.parse(
    await getJson(baseUrl, '/api/query/scope/geojson', {
      layerCode: SOURCE.parcels,
      geometry: WORLD,
      relation: 'INTERSECTS',
      conditions: ALL
    })
  );
  const shapes = new Map(geometries.map(({ guid, geom }) => [guid, geom]));
  return attributes.list.map(({ guid, cc, type, farea }) => {
    const geometry = shapes.get(guid);
    if (!geometry) {
      throw new Error(`产业面 ${guid} 没有几何`);
    }
    return { guid, cc, type, farea, geometry };
  });
}

function boxOf(geometry: Polygon | MultiPolygon): string {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [outer = []] of polygons) {
    for (const [x = 0, y = 0] of outer) {
      west = Math.min(west, x - BOX_MARGIN);
      east = Math.max(east, x + BOX_MARGIN);
      south = Math.min(south, y - BOX_MARGIN);
      north = Math.max(north, y + BOX_MARGIN);
    }
  }
  const ring = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
  ];
  return JSON.stringify({ type: 'Polygon', coordinates: [ring] });
}

// 每块地的外包框查和它相交的楼（只拿属性），相邻地块查到的同一栋只留一份
async function readCandidates(baseUrl: string, parcels: readonly Parcel[]): Promise<Candidate[]> {
  const pages = await inPool(parcels, async parcel => {
    const page = candidatesSchema.parse(
      await getJson(baseUrl, '/api/query/scope/geojson/page', {
        layerCode: SOURCE.buildings,
        geometry: boxOf(parcel.geometry),
        relation: 'INTERSECTS',
        pageNum: '1',
        pageSize: '5000'
      })
    );
    if (page.list.length !== page.total) {
      throw new Error(`产业面 ${parcel.guid} 的楼只取到 ${page.list.length} 栋，共 ${page.total} 栋`);
    }
    return page.list;
  });
  return [...new Map(pages.flat().map(candidate => [candidate.guid, candidate])).values()];
}

// 按 guid、范围全世界取完整几何
async function readBuildings(baseUrl: string, candidates: readonly Candidate[]): Promise<Building[]> {
  const guids = candidates.map(({ guid }) => guid).toSorted();
  const chunks = Array.from({ length: Math.ceil(guids.length / GUIDS_PER_REQUEST) }, (_, index) =>
    guids.slice(index * GUIDS_PER_REQUEST, (index + 1) * GUIDS_PER_REQUEST)
  );
  const results = await inPool(chunks, async chunk =>
    geometriesSchema.parse(
      await getJson(baseUrl, '/api/query/scope/geojson', {
        layerCode: SOURCE.buildings,
        geometry: WORLD,
        relation: 'INTERSECTS',
        conditions: `"guid" IN (${chunk.map(guid => `'${guid}'`).join(',')})`
      })
    )
  );
  const shapes = new Map(results.flat().map(({ guid, geom }) => [guid, geom]));
  return candidates.map(candidate => {
    const geometry = shapes.get(candidate.guid);
    if (!geometry) {
      throw new Error(`楼 ${candidate.guid} 没有几何`);
    }
    return { ...candidate, geometry };
  });
}

function readCounties(): County[] {
  const file = countiesSchema.parse(JSON.parse(readFileSync(resolve(APP_DIR, COUNTY_FILE), 'utf8')));
  // 县界的代码是 156 加 6 位区划代码
  return file.features.map(({ properties, geometry }) => ({ code: properties.code.slice(-6), geometry }));
}

// 层数分四档：1 层、2～3 层、4～6 层、7 层及以上
const FLOOR_BANDS = [
  { label: '1 层', max: 1 },
  { label: '2～3 层', max: 3 },
  { label: '4～6 层', max: 6 },
  { label: '7 层及以上', max: Infinity }
];

function summary(file: BuildingFile, candidates: number, bytes: number): string[] {
  const { parcels, buildings } = decodeBuildings(file);
  const columns = file.buildings;
  const withBuildings = new Set(columns.parcel).size;
  const floors = columns.dscs.flatMap(value => (value === null ? [] : [value]));
  const bands = FLOOR_BANDS.map(
    ({ label, max }, index) =>
      `${label} ${floors.filter(value => value <= max && value > (FLOOR_BANDS[index - 1]?.max ?? 0)).length}`
  );
  // 按面积推算的层数 × 2.4 米超过高度、按高度收回的（推算是 1 层的收回后还是 1 层）
  const retracted = columns.dscs.filter((_, index) => {
    const estimated = areaFloors(columns.gbarea[index] ?? null, columns.farea[index] ?? null);
    const height = columns.height[index] ?? null;
    return estimated !== null && height !== null && estimated * MIN_STOREY > height;
  }).length;
  // 像是占位值
  const threeMeters = columns.height.filter(height => height === 3).length;
  const vertices = columns.shape.flat(2).reduce((sum, ring) => sum + ring.length / 2, 0);
  const multi = buildings.filter(({ geometry }) => geometry.type === 'MultiPolygon').length;
  const noCounty = parcels.filter(({ county }) => county === null).length;
  return [
    `产业面 ${parcels.length} 块，不在任何区县里的 ${noCounty} 块；外包框查到的楼 ${candidates} 栋`,
    `挂上 ${buildings.length} 栋，${withBuildings} 块地有楼、${parcels.length - withBuildings} 块没有`,
    `顶点 ${vertices} 个（不含闭合点），多面 ${multi} 栋`,
    `地上层数 ${bands.join('、')}，没有层数 ${columns.dscs.length - floors.length} 栋，最高 ${Math.max(...floors)} 层`,
    `层数 × ${MIN_STOREY} 米超过高度、按高度收回的 ${retracted} 栋；高度正好 3 米的 ${threeMeters} 栋`,
    `文件 ${bytes} 字节`
  ];
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'base-url': { type: 'string', default: 'http://192.168.1.180:18010' },
      out: { type: 'string', default: DEFAULT_OUT },
      help: { type: 'boolean', default: false }
    }
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const baseUrl = values['base-url'];
  const parcels = await readParcels(baseUrl);
  const candidates = await readCandidates(baseUrl, parcels);
  const buildings = await readBuildings(baseUrl, candidates);
  const file = generateBuildings(buildings, parcels, readCounties(), SOURCE);
  const text = serializeBuildings(file);
  const target = resolve(APP_DIR, values.out);
  writeFileSync(target, text);
  for (const line of summary(file, candidates.length, Buffer.byteLength(text))) {
    console.log(`[demo-buildings] ${line}`);
  }
  console.log(`[demo-buildings] 已写入 ${relative(process.cwd(), target)}，用 git diff 检查后提交`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
