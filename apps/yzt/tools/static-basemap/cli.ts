import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  STATIC_CITY_LINE_COLOR,
  STATIC_LAND_COLOR,
  STATIC_OUTSIDE_COLOR
} from '../../src/shared/map/basemap/static-palette.ts';
import {
  collectionsFromRegionTree,
  labelCollection,
  type RegionCollection,
  type RegionTreeGeometryNode,
  thumbnailSvg
} from './generate.ts';

// 由边界数据生成静态底图的市界、地名点和缩略图：在 apps/yzt 下运行
// - pnpm basemap:generate <区划几何JSON路径>（从 /api/query/region/tree/geometry 导出生成市界、地名和缩略图）
// - pnpm basemap:generate（按现有市界重新生成缩略图，改配色后用）
const outputDir = resolve(process.cwd(), 'src/shared/map/basemap');
const treeSourcePath = process.argv[2];

const outputs: Record<string, string> = {};
let cities: RegionCollection;

if (treeSourcePath) {
  const tree = JSON.parse(readFileSync(resolve(process.cwd(), treeSourcePath), 'utf8')) as RegionTreeGeometryNode[];
  const extracted = collectionsFromRegionTree(tree);
  cities = extracted.cities;
  outputs['data/jiangsu-static-city.json'] = JSON.stringify(extracted.cities);
  outputs['data/jiangsu-labels.json'] = JSON.stringify(labelCollection(extracted.cities, extracted.counties));
} else {
  cities = JSON.parse(readFileSync(resolve(outputDir, 'data/jiangsu-static-city.json'), 'utf8')) as RegionCollection;
}

outputs['images/static-thumbnail.svg'] = thumbnailSvg(cities, {
  landColor: STATIC_LAND_COLOR,
  outsideColor: STATIC_OUTSIDE_COLOR,
  lineColor: STATIC_CITY_LINE_COLOR
});

for (const [name, content] of Object.entries(outputs)) {
  const path = resolve(outputDir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  console.log(`[static-basemap] ${name}：${(Buffer.byteLength(content) / 1024).toFixed(1)} KB`);
}
