// 不写 node 环境：经 feature-query 导入 @mx/map-tools（连着 TSX），node 环境加载不了（testing.md）
import {
  createPropertyExpression,
  featureFilter,
  latest,
  type StylePropertySpecification
} from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { buildCatalog, type Resource } from '@/features/resource-map/catalog';
import { classItems, OTHER_ITEM, type RangeColorRule } from '@/features/resource-map/classification';
import { detailSpecOf } from '@/features/resource-map/detail-fields';
import { filterExpression } from '@/features/resource-map/feature-filter';
import { featureLabel, featureRows } from '@/features/resource-map/feature-query';
import { CLASS_FIELD, filterFieldsOf } from '@/features/resource-map/filter-fields';
import { labelFieldsOf } from '@/features/resource-map/label-fields';
import { bandKeysOf } from '@/features/resource-map/range-bands';
import {
  classKeyOf,
  resourceStyle,
  resourceStyleLayers,
  themeChoices,
  themeStyle
} from '@/features/resource-map/style-registry';
import { required } from '@/shared/testing/required';
import { decodeBuildings, type DemoBuilding } from './building-data';
import { DEMO_BUILDING_RESOURCE } from './demo-resources';
import { DEMO_BUILDING_NODE } from './mock-backend';

// 单体建筑在 features/resource-map 几张登记表里的登记和 Mock 的数据对得上：属性名或档的写法不对时，
// 地图上全画成"没有值"，单看登记表的检查查不出来

const { code: CODE, name: NAME, year: YEAR } = DEMO_BUILDING_RESOURCE;

// 动态导入：类型检查不处理 1.27 MB 的 JSON
async function loadFile(): Promise<unknown> {
  const path = './buildings.json';
  const module = (await import(/* @vite-ignore */ path)) as { default: unknown };
  return module.default;
}

const { buildings } = decodeBuildings(await loadFile());

type Properties = DemoBuilding['properties'];

const RESOURCE: Resource = { code: CODE, name: NAME, geometry: 'fill', years: [YEAR], categoryId: '测试', index: 0 };

// 专题的配色规则：基本专题是 undefined
function ruleOf(theme: string | undefined): RangeColorRule {
  const rule = themeStyle(resourceStyle(CODE), theme)?.color;
  if (rule?.kind !== 'ranges') {
    throw new Error(`单体建筑的 ${theme ?? '基本'}专题不是分档配色`);
  }
  return rule;
}

// 一条分档规则的各项：键、名称、颜色（最后是"没有值"）
const itemsOf = (theme: string | undefined) =>
  classItems(ruleOf(theme)).map(({ key, label, color }) => [key, label, color]);

// 按数值在 JS 里算的档：数字、不小于 0 时取最后一个下限不大于它的档，否则"没有值"
function expectedKey(rule: RangeColorRule, value: unknown): string {
  if (typeof value !== 'number' || value < 0) {
    return OTHER_ITEM;
  }
  return bandKeysOf(rule.bands).findLast(({ min }) => value >= min)?.key ?? OTHER_ITEM;
}

// 每栋楼按地图的表达式（和图层同一个匹配结构）落在哪一档，和按数值算的不一样的
function misbanded(theme: string | undefined): string[] {
  const rule = ruleOf(theme);
  const keyOf = required(classKeyOf(RESOURCE, 12, theme === undefined ? undefined : { theme }), '取值的键');
  return buildings.flatMap(({ guid, properties }) => {
    const key = keyOf(properties);
    const want = expectedKey(rule, properties[rule.property]);
    return key === want ? [] : [`${guid} ${String(properties[rule.property])}：落在 ${key}，应为 ${want}`];
  });
}

// 各档的栋数，按规则的先后（最后是"没有值"）
function countsOf(theme: string | undefined): number[] {
  const keyOf = required(classKeyOf(RESOURCE, 12, theme === undefined ? undefined : { theme }), '取值的键');
  const keys = classItems(ruleOf(theme)).map(({ key }) => key);
  const counts = keys.map(() => 0);
  for (const { properties } of buildings) {
    const index = keys.indexOf(keyOf(properties));
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts;
}

// 过滤只勾一项时，过滤条件编译一次再对每栋楼求值（同地图的过滤表达式）
function passesWith(key: string): (properties: Properties) => boolean {
  const filter = { [CLASS_FIELD]: [key] };
  const compiled = featureFilter(required(filterExpression(CODE, filter), '过滤条件'), 'filter');
  return properties => compiled.filter({ zoom: 0 }, { type: 3, properties: { ...properties } });
}

// 三维里拉伸图层的高度：按 MapLibre 的语义编译一次，对楼的属性求值；theme 是专题（undefined 是地上层数）
function extrudedHeightOf(resource: Resource, theme?: string): (properties: Properties) => unknown {
  const override = theme === undefined ? undefined : { theme };
  const [layer, ...rest] = resourceStyleLayers(resource, resourceStyle(CODE), override, [], true).parts;
  if (layer?.type !== 'fill-extrusion' || rest.length > 0) {
    throw new Error('单体建筑在三维里不是一个 fill-extrusion 图层');
  }
  // latest 的类型由 JSON 推断，按 MapLibre 内部的用法当作属性规范
  const spec = latest['paint_fill-extrusion']['fill-extrusion-height'] as StylePropertySpecification;
  const parsed = createPropertyExpression(layer.paint['fill-extrusion-height'], 'fill-extrusion-height', spec);
  if (parsed.result !== 'success') {
    throw new Error(parsed.value.map(({ message }) => message).join('；'));
  }
  const { value } = parsed;
  return properties => {
    const height: unknown = value.evaluate({ zoom: 16 }, { type: 'Polygon', properties: { ...properties } });
    return height;
  };
}

describe('单体建筑的登记和 Mock 的数据', () => {
  it('基本专题按地上层数（dscs）四档、蓝色浅到深，另有建筑高度（height）专题四档、黄到棕；没有值是灰色、列进图例', () => {
    expect(ruleOf(undefined).property).toBe('dscs');
    expect(itemsOf(undefined)).toStrictEqual([
      ['0-2', '1 层', '#C6DBEF'],
      ['2-4', '2～3 层', '#6BAED6'],
      ['4-7', '4～6 层', '#2171B5'],
      ['7-', '7 层及以上', '#08306B'],
      [OTHER_ITEM, '没有值', '#BFBFBF']
    ]);
    expect(ruleOf('height').property).toBe('height');
    expect(itemsOf('height')).toStrictEqual([
      ['0-6', '6 米以下', '#FEE391'],
      ['6-12', '6～12 米', '#FE9929'],
      ['12-24', '12～24 米', '#CC4C02'],
      ['24-', '24 米及以上', '#662506'],
      [OTHER_ITEM, '没有值', '#BFBFBF']
    ]);
    expect(themeChoices(resourceStyle(CODE))).toStrictEqual([
      { id: undefined, label: '地上层数' },
      { id: 'height', label: '建筑高度' }
    ]);
  });

  it('过滤只有分类字段"地上层数"，就是四档加"没有值"；不能标注', () => {
    const fields = filterFieldsOf(CODE);

    expect(fields.map(({ id, label }) => [id, label])).toStrictEqual([[CLASS_FIELD, '地上层数']]);
    expect(fields[0]?.values.map(({ key, label }) => [key, label])).toStrictEqual(
      itemsOf(undefined).map(([key, label]) => [key, label])
    );
    expect(labelFieldsOf(CODE)).toStrictEqual([]);
  });

  it('每栋楼按地图的表达式落在的档，和按数值算的一样；层数、高度都有值，没有落进"没有值"的', () => {
    expect(misbanded(undefined)).toStrictEqual([]);
    expect(misbanded('height')).toStrictEqual([]);
    expect(countsOf(undefined)).toStrictEqual([6222, 1716, 676, 123, 0]);
    expect(countsOf('height')).toStrictEqual([4735, 2786, 1028, 188, 0]);
  });

  it('按地上层数过滤：每栋楼只勾它所在的那一档时显示、勾别的档时不显示', () => {
    const keys = classItems(ruleOf(undefined)).map(({ key }) => key);
    const tests = keys.map(key => [key, passesWith(key)] as const);
    const rule = ruleOf(undefined);
    const wrong = buildings.flatMap(({ guid, properties }) => {
      const hits = tests.filter(([, passes]) => passes(properties)).map(([key]) => key);
      const want = expectedKey(rule, properties.dscs);
      return hits.length === 1 && hits[0] === want ? [] : [`${guid}：落在 ${hits.join('、')}，应为 ${want}`];
    });

    expect(wrong).toStrictEqual([]);
  });

  it('详情：标题是资源名（楼没有名称字段），层数、高度、建筑总面积、基底占地面积依次列出，所在产业面的 guid 不列', () => {
    const spec = required(detailSpecOf(CODE), '单体建筑的详情字段');
    const given = new Set(buildings.flatMap(({ properties }) => Object.keys(properties)));
    const used = [...spec.title, ...spec.category, ...spec.fields.map(({ field }) => field), ...(spec.hidden ?? [])];
    const { properties } = required(buildings[0], '第一栋楼');
    const rows = featureRows(CODE, properties);

    expect([...given].toSorted()).toStrictEqual(['cya_guid', 'dscs', 'farea', 'gbarea', 'guid', 'height']);
    expect(used.filter(field => !given.has(field))).toStrictEqual([]);
    expect([spec.title, spec.category]).toStrictEqual([[], []]);
    expect(featureLabel(CODE, properties).name).toBeNull();
    expect(rows.filled.map(({ key, label }) => [key, label])).toStrictEqual([
      ['dscs', '地上层数'],
      ['height', '建筑高度'],
      ['gbarea', '建筑总面积'],
      ['farea', '基底占地面积']
    ]);
    expect(rows.empty).toStrictEqual([]);
  });

  it('每栋楼的详情：层数写成"N 层"，高度最多一位小数"N 米"，两个面积第二行是公顷和亩，都有值', () => {
    const wrong = buildings.flatMap(({ guid, properties }) => {
      const [floors, height, floorArea, footprint] = featureRows(CODE, properties).filled;
      const areas = [floorArea, footprint].every(
        row => /^\d[\d,]* 平方米$/.test(row?.value ?? '') && /^[\d.,]+ 公顷 · [\d.,]+ 亩$/.test(row?.secondary ?? '')
      );
      const right =
        floors?.value === `${String(properties.dscs)} 层` && /^\d[\d,]*(\.\d)? 米$/.test(height?.value ?? '') && areas;
      return right ? [] : [guid];
    });

    expect(wrong).toStrictEqual([]);
  });

  it('三维拉伸：Mock 的资源树里是面、三维里只有一个 fill-extrusion；高度优先，没有时层数乘 3.5 米，都没有时贴地；每栋楼都有高度、按高度立起来', () => {
    const catalog = buildCatalog([{ code: null, name: '测试', children: [DEMO_BUILDING_NODE] }]);
    const resource = required(catalog.resources.get(CODE), '目录里的单体建筑');
    const types = resourceStyleLayers(resource, resourceStyle(CODE), undefined, [], true).parts.map(({ type }) => type);

    expect(resource.geometry).toBe('fill');
    expect(types).toStrictEqual(['fill-extrusion']);

    const heightOf = extrudedHeightOf(resource);
    const byTheme = extrudedHeightOf(resource, 'height');
    const wrong = buildings.flatMap(({ guid, properties }) => {
      const [height, themed] = [heightOf(properties), byTheme(properties)];
      return height === properties.height && themed === height ? [] : [`${guid}：${String(height)}、${String(themed)}`];
    });
    const probes: Properties[] = [
      { dscs: 4 },
      { height: 0, dscs: 4 },
      { height: -9999, dscs: 2 },
      { height: 12.5 },
      {}
    ];

    expect(resourceStyle(CODE).extrusion).toStrictEqual({ height: 'height', floors: 'dscs', storey: 3.5 });
    expect(probes.map(heightOf)).toStrictEqual([14, 14, 7, 12.5, 0]);
    expect(buildings.filter(({ properties }) => !(Number(properties.height) > 0))).toStrictEqual([]);
    expect(wrong).toStrictEqual([]);
  });

  it('层高 3.5 米是两层以上的楼每层高度的中位数', () => {
    const { storey } = required(resourceStyle(CODE).extrusion, '单体建筑的拉伸');
    const perFloor = buildings
      .flatMap(({ properties: { dscs, height } }) =>
        typeof dscs === 'number' && dscs >= 2 && typeof height === 'number' ? [height / dscs] : []
      )
      .toSorted((a, b) => a - b);

    expect(perFloor.length).toBeGreaterThan(2000);
    expect(perFloor[Math.floor(perFloor.length / 2)]).toBeCloseTo(storey, 2);
  });
});
