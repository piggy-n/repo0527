import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { MultiPolygon, Polygon } from 'geojson';
import { z } from 'zod';
import type { EnterpriseFile } from '../../src/app/demo/enterprise-data.ts';
import { type County, generateEnterprises, type Parcel } from './generate.ts';

// 生成演示的企业点（docs/demo/industry-space.md）：只读 180 不要 token 的两个查询接口，写到 src/app/demo/enterprises.json

const HELP = `用法（在 apps/yzt 下）：
  node tools/demo-enterprises/cli.ts [--base-url=http://192.168.1.180:18010] [--out=src/app/demo/enterprises.json]

读产业面（csxhjctb_cya_2026）的属性和几何，按占地面积撒 3500 家企业；种子和参照日期固定，同样的数据得到同样的结果`;

const APP_DIR = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_OUT = 'src/app/demo/enterprises.json';
const COUNTY_FILE = 'src/shared/map/boundary/data/jiangsu-county.json';
const LAYER_CODE = 'csxhjctb_cya_2026';
const OPTIONS = { total: 3500, seed: 20_261_201, asOf: '2026-12-01' };

// 取完整几何：范围用"全世界"，条件选中全部（同 features/resource-map/api.ts）
const WORLD = JSON.stringify({
  type: 'Polygon',
  coordinates: [
    [
      [-180, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85]
    ]
  ]
});
const ALL = `"guid" LIKE '%'`;

// 面的几何只确认类型和坐标是数组，坐标交给 turf
const areaShapeSchema = z.object({ type: z.enum(['Polygon', 'MultiPolygon']), coordinates: z.array(z.unknown()) });
const areaGeometrySchema = z.custom<Polygon | MultiPolygon>(value => areaShapeSchema.safeParse(value).success);

const attributesSchema = z.object({
  total: z.number(),
  list: z.array(z.object({ guid: z.string(), type: z.string(), status: z.string(), farea: z.number() }))
});

const geometriesSchema = z.array(
  z.object({ guid: z.string(), geom: z.string().transform(text => areaGeometrySchema.parse(JSON.parse(text))) })
);

const countiesSchema = z.object({
  features: z.array(
    z.object({ properties: z.object({ name: z.string(), code: z.string() }), geometry: areaGeometrySchema })
  )
});

async function getJson(baseUrl: string, path: string, query: Record<string, string>): Promise<unknown> {
  const url = new URL(path, baseUrl);
  for (const [key, value] of Object.entries(query)) {
    url.searchParams.set(key, value);
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url.pathname} 返回 ${response.status}`);
  }
  return response.json();
}

async function readParcels(baseUrl: string): Promise<Parcel[]> {
  const attributes = attributesSchema.parse(
    await getJson(baseUrl, '/api/query/attr/page', {
      layerCode: LAYER_CODE,
      xzqdm: '320000',
      conditions: ALL,
      pageNum: '1',
      pageSize: '5000'
    })
  );
  if (attributes.list.length !== attributes.total) {
    throw new Error(`属性只取到 ${attributes.list.length} 条，共 ${attributes.total} 条`);
  }
  const geometries = geometriesSchema.parse(
    await getJson(baseUrl, '/api/query/scope/geojson', {
      layerCode: LAYER_CODE,
      geometry: WORLD,
      relation: 'INTERSECTS',
      conditions: ALL
    })
  );
  const shapes = new Map(geometries.map(({ guid, geom }) => [guid, geom]));
  return attributes.list.map(({ guid, type, status, farea }) => {
    const geometry = shapes.get(guid);
    if (!geometry) {
      throw new Error(`产业面 ${guid} 没有几何`);
    }
    return { guid, type, status, farea, geometry };
  });
}

function readCounties(): County[] {
  const file = countiesSchema.parse(JSON.parse(readFileSync(resolve(APP_DIR, COUNTY_FILE), 'utf8')));
  // 县界的代码是 156 加 6 位区划代码
  return file.features.map(({ properties, geometry }) => ({
    name: properties.name,
    code: properties.code.slice(-6),
    geometry
  }));
}

const entries = (value: object, indent: string) =>
  Object.entries(value).map(([key, item]) => `${indent}${JSON.stringify(key)}: ${JSON.stringify(item)}`);

// 顶层和 columns 每项一行，数组写在一行里：三千多行的列不按元素换行
function serialize(file: EnterpriseFile): string {
  const { columns, ...head } = file;
  return [
    '{',
    [...entries(head, '  '), '  "columns": {'].join(',\n'),
    entries(columns, '    ').join(',\n'),
    '  }',
    '}',
    ''
  ].join('\n');
}

function summary(file: EnterpriseFile): string[] {
  const { columns } = file;
  const count = columns.guid.length;
  const share = <T>(column: readonly T[], test: (value: T) => boolean) =>
    `${((column.filter(test).length / count) * 100).toFixed(1)}%`;
  const wuxi = columns.lon.filter(lon => lon >= 119).length;
  const emptyStatus = columns.status.filter(status => status < 0).length;
  return [
    `共 ${count} 家：无锡方向 ${wuxi}，宿迁方向 ${count - wuxi}`,
    `行业 ${file.industries.length} 个，不在产业面里 ${share(columns.parcel, slot => slot < 0)}`,
    `异常 ${share(columns.status, status => status > 0)}，登记状态为空 ${emptyStatus} 家`,
    `有标签 ${share(columns.tag, tag => tag > 0)}，有成立日期 ${share(columns.founded, Boolean)}`,
    `参保 0 人 ${share(columns.employees, value => value === 0)}`,
    `没有人数 ${share(columns.employees, value => value === null)}，外币 ${share(columns.currency, currency => currency > 0)}`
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
  const parcels = await readParcels(values['base-url']);
  const file = generateEnterprises(parcels, readCounties(), OPTIONS);
  const target = resolve(APP_DIR, values.out);
  writeFileSync(target, serialize(file));
  console.log(`[demo-enterprises] 产业面 ${parcels.length} 块`);
  for (const line of summary(file)) {
    console.log(`[demo-enterprises] ${line}`);
  }
  console.log(`[demo-enterprises] 已写入 ${relative(process.cwd(), target)}，用 git diff 检查后提交`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
