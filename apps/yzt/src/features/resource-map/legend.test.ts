// @vitest-environment node
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceTreeLayer } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import type { FeatureFilter } from './feature-filter';
import { CLASS_FIELD } from './filter-fields';
import { LANDUSE_FALLBACK_COLOR } from './landuse';
import {
  allClassesExcluded,
  fillOpacityOf,
  landuseItemLabel,
  landuseLegendItems,
  type LegendEntry,
  legendEntries,
  legendEntry,
  type LegendSwatch,
  overlayFieldOf,
  SUMMARY_LIMITS,
  summaryItems,
  swatchOf,
  themeFieldOf
} from './legend';
import { RESOURCE_PALETTE } from './palette';
import {
  EMPTY_RESOURCE_LAYERS,
  mergeDisplayState,
  type ResourceLayersState,
  resourcesGroup,
  withYearAdded
} from './resource-layers';
import { yearColor } from './year-styles';
import type { ResourceSymbolOverride, SymbolOverrideOf } from './resource-symbols';
import { classItems } from './classification';
import { resourceStyle } from './style-registry';
import { sizeCurve } from './symbols';
import { GREYED, STARRED, testOverlaysOf, VACANT } from './test-overlays';
import { RANGED_CODE } from './test-ranges';
import { NAMED_CODE, THEMED_CODE } from './test-themes';
import { OVERLAY_COLOR, type ValueOverlay } from './value-overlays';

// 专题、分档配色用测试的登记（test-themes.ts、test-ranges.ts）：样式和过滤字段，不依赖真实资源登记的专题
vi.mock('./style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('./style-registry')>();
  const themes = await import('./test-themes');
  const ranges = await import('./test-ranges');
  return {
    ...actual,
    resourceStyle: (code: string) =>
      themes.testThemedStyle(code) ?? ranges.testRangedStyle(code) ?? actual.resourceStyle(code)
  };
});
vi.mock('./filter-fields', async importOriginal => {
  const actual = await importOriginal<typeof import('./filter-fields')>();
  const themes = await import('./test-themes');
  return {
    ...actual,
    registeredFieldOf: (code: string, id: string) =>
      code === themes.THEMED_CODE
        ? themes.THEMED_FIELDS.find(field => field.property === id)
        : actual.registeredFieldOf(code, id)
  };
});

function layer(
  code: string,
  name: string,
  geoType: ResourceTreeLayer['geoType'],
  yearList: [number, ...number[]] = [2022]
) {
  return { code, name, geoType, yearList };
}

// 每种条目各一个：地类按编码、按名称，按取值（线、按顺序取色的面），统一符号（面、线、点）
const CATALOG = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [
      layer('bgdc_dltb', '地类图斑', 'Polygon'),
      layer('bgdc_dltb_czc', '地类图斑（城镇村）', 'Polygon'),
      layer('csxhjctb_hydl', '水域线层', 'Line', [2023, 2024, 2025]),
      layer('bgdc_czcdyd', '城镇村等用地', 'Polygon'),
      layer('bgdc_ccwjq', '坑塘', 'Polygon'),
      layer('csxhjctb_csnljsl', '村级调查区界线', 'Line'),
      layer('csxhjctb_tyhdp', '公用设施点层', 'Point')
    ]
  }
]);

function checkAll(state: ResourceLayersState): ResourceLayersState {
  const displays = new Map(
    [...state.displays].map(([code, display]) => [code, { ...display, added: true, checked: true }])
  );
  return { ...state, displays };
}

const ALL = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG));

function entryOf(entries: readonly LegendEntry[], code: string): LegendEntry {
  const found = entries.find(entry => entry.code === code);
  if (!found) {
    throw new Error(`图例里没有 ${code}`);
  }
  return found;
}

// 按资源取条目，比较时不看顺序
function byCode(entries: readonly LegendEntry[]): Record<string, LegendEntry> {
  return Object.fromEntries(entries.map(entry => [entry.code, entry]));
}

// 默认大小的预览：线是 M 档（14 级 1.8 像素）、实线；面的描边是 M 档（1 像素）、实线
const lineSwatch = (color: string) => ({ geometry: 'line', color, width: 1.8, dash: null });
const fillSwatch = (fill: string, stroke: string) => ({
  geometry: 'fill',
  fill,
  outline: stroke,
  outlineWidth: 1,
  outlineDash: null
});

describe('legendEntries', () => {
  it('勾选且配置合法的资源，按叠放顺序从上到下；没勾选的、配置错误的不进图例', () => {
    const state = { ...ALL, order: ['bgdc_ccwjq', ...ALL.order.filter(code => code !== 'bgdc_ccwjq')] };
    const displays = new Map(state.displays);
    const hydl = displays.get('csxhjctb_hydl');
    if (hydl) {
      displays.set('csxhjctb_hydl', { ...hydl, checked: false });
    }

    const entries = legendEntries({ ...state, displays }, new Map([['csxhjctb_csnljsl', ['配置错误']]]));

    expect(entries.map(entry => entry.code)).toStrictEqual([
      'bgdc_ccwjq',
      'bgdc_dltb',
      'bgdc_dltb_czc',
      'bgdc_czcdyd',
      'csxhjctb_tyhdp'
    ]);
    expect(legendEntries(EMPTY_RESOURCE_LAYERS, new Map())).toStrictEqual([]);
  });

  it('地类图斑按编码、地类图斑（城镇村）按名称：内容是地类图例', () => {
    const entries = legendEntries(ALL, new Map());

    expect(entryOf(entries, 'bgdc_dltb')).toMatchObject({ kind: 'landuse', match: 'code', name: '地类图斑' });
    expect(entryOf(entries, 'bgdc_dltb_czc')).toMatchObject({ kind: 'landuse', match: 'name' });
  });

  it('按取值配色：列出取值和颜色，最后一项"其他"是兜底色；预览按几何类型', () => {
    const entries = legendEntries(ALL, new Map());

    expect(entryOf(entries, 'csxhjctb_hydl')).toStrictEqual({
      kind: 'values',
      code: 'csxhjctb_hydl',
      name: '水域线层',
      year: 2025,
      mode: 'classified',
      // 统一样式的预览：按目录顺序从配色板取色
      swatch: lineSwatch(RESOURCE_PALETTE[2]),
      // 摘要：没登记代表取值，取前几个取值，兜底不算
      summary: [lineSwatch('#1E88E5'), lineSwatch('#4FC3F7')],
      values: [
        { key: '河流', label: '河流', swatch: lineSwatch('#1E88E5'), excluded: false },
        { key: '水渠', label: '水渠', swatch: lineSwatch('#4FC3F7'), excluded: false },
        { key: '$other', label: '其他', swatch: lineSwatch('#2F80ED'), excluded: false }
      ]
    });
    const czcdyd = entryOf(entries, 'bgdc_czcdyd');
    // 键是取值，已保存的符号覆盖按它；名称只用于显示
    expect(czcdyd.kind === 'values' ? czcdyd.values.map(({ key, swatch }) => [key, swatch]) : null).toStrictEqual([
      ...['201', '201A', '202', '202A', '203', '203A', '204', '205'].map((key, index) => [
        key,
        fillSwatch(RESOURCE_PALETTE[index], RESOURCE_PALETTE[index])
      ]),
      ['$other', fillSwatch(LANDUSE_FALLBACK_COLOR, LANDUSE_FALLBACK_COLOR)]
    ]);
    expect(czcdyd.kind === 'values' ? czcdyd.values.map(({ label }) => label).slice(0, 2) : null).toStrictEqual([
      '201 城市用地',
      '201A 城市用地'
    ]);
  });

  it('统一符号：面是半透明填充加同色描边，线是实线，点带白边', () => {
    const entries = legendEntries(ALL, new Map());

    expect(entryOf(entries, 'bgdc_ccwjq')).toMatchObject({
      kind: 'symbol',
      swatch: { geometry: 'fill', fill: 'rgba(176,58,107,0.35)', outline: RESOURCE_PALETTE[4] }
    });
    expect(entryOf(entries, 'csxhjctb_csnljsl')).toMatchObject({
      swatch: { geometry: 'line', color: RESOURCE_PALETTE[5] }
    });
    expect(entryOf(entries, 'csxhjctb_tyhdp')).toMatchObject({
      swatch: { geometry: 'circle', fill: RESOURCE_PALETTE[6], stroke: '#FFFFFF' }
    });
  });

  it('预览的线宽、点的半径、面的描边是参考级别的实际像素，预览框放不下的由画的组件限制；线型以线宽为单位（设计稿 5D.5）', () => {
    const line = { geometry: 'line', color: '#000', width: 'XL', dash: 'dashed' } as const;
    expect(swatchOf(line)).toStrictEqual({ geometry: 'line', color: '#000', width: 4.32, dash: [3, 2] });
    expect(swatchOf({ ...line, width: 12, dash: 'dotted' })).toMatchObject({ width: 12, dash: [1, 2] });

    // 描边画在半径外面，两者加起来不超过上限
    const point = {
      geometry: 'circle',
      shape: 'pin',
      size: 'M',
      fillColor: '#f00',
      strokeColor: '#fff',
      strokeWidth: 1
    } as const;
    expect(swatchOf(point)).toStrictEqual({
      geometry: 'circle',
      shape: 'pin',
      fill: '#f00',
      stroke: '#fff',
      radius: 4,
      strokeWidth: 1
    });
    expect(swatchOf({ ...point, size: 20, strokeWidth: 3 })).toMatchObject({ radius: 20, strokeWidth: 3 });

    const fill = {
      geometry: 'fill',
      fillColor: '#0f0',
      fillStyle: 'solid',
      patternColor: '#000',
      outlineColor: '#00f',
      outlineWidth: 'L',
      outlineDash: 'dashDot'
    } as const;
    expect(swatchOf(fill)).toStrictEqual({
      geometry: 'fill',
      fill: '#0f0',
      outline: '#00f',
      outlineWidth: 1.6,
      outlineDash: [4, 2, 1, 2]
    });
    expect(swatchOf({ ...fill, outlineWidth: 8 })).toMatchObject({ outlineWidth: 8 });
    expect(swatchOf({ ...fill, outlineWidth: 0 })).toMatchObject({ outlineWidth: 0 });
  });

  it('摘要的代表取值（ADR 0159）：登记了的按登记的先后，地类图斑是水田、乔木林地、城镇住宅用地、河流水面', () => {
    const entries = legendEntries(ALL, new Map());
    const dltb = entryOf(entries, 'bgdc_dltb');

    expect(dltb.kind === 'landuse' && dltb.summary).toStrictEqual(
      dltb.kind === 'landuse' && ['0101', '0301', '0701', '1101'].map(key => dltb.swatches.get(key))
    );
    expect(entryOf(entries, 'bgdc_czcdyd')).toMatchObject({
      summary: [RESOURCE_PALETTE[0], RESOURCE_PALETTE[2], RESOURCE_PALETTE[4]].map(color => fillSwatch(color, color))
    });
  });

  it('摘要的代表取值：没登记时取前几个，面 4 个、线和点 3 个；兜底和历史地类不算；登记的取值只留资源实际有的', () => {
    // 只有兜底时没有代表取值，摘要退回统一样式的符号
    const fallbackOnly = classItems({ kind: 'values', property: 'type', entries: [], fallback: '#000' });
    expect(summaryItems(fallbackOnly, resourceStyle('csxhjctb_lctl'), 'line')).toStrictEqual([]);

    const landuse = classItems({ kind: 'landuse-code' });
    expect(summaryItems(landuse, {}, 'fill').map(item => item.key)).toStrictEqual(['0303', '0304', '0306', '0402']);
    expect(summaryItems(landuse, {}, 'circle')).toHaveLength(SUMMARY_LIMITS.circle);
    const only = classItems({ kind: 'landuse-code', only: ['0101', '0102'] });
    expect(summaryItems(only, { summary: ['0301', '0102'] }, 'fill').map(item => item.key)).toStrictEqual(['0102']);
    // 登记的一个都没有时退回前几个
    expect(summaryItems(only, { summary: ['0301'] }, 'fill').map(item => item.key)).toStrictEqual(['0101', '0102']);
    const legacy = classItems({ kind: 'landuse-name' }).filter(item => item.key.startsWith('legacy:') || item.key === '$other');
    expect(summaryItems(legacy, {}, 'fill')).toStrictEqual([]);
  });

  it('颜色和分组推导出的图层是同一份：预览的颜色就是图层上的颜色', () => {
    const group = resourcesGroup({ state: ALL, invalid: new Map(), tileBase: 'http://localhost/tiles/' });
    const paintOf = (code: string) => group.layers.find(item => item.id.replace(/@\d+$/, '') === `resources-${code}`)?.paint;
    const entries = legendEntries(ALL, new Map());

    const fill = 'rgba(176,58,107,0.35)';
    expect(paintOf('bgdc_ccwjq')).toMatchObject({ 'fill-color': fill, 'fill-outline-color': RESOURCE_PALETTE[4] });
    expect(entryOf(entries, 'bgdc_ccwjq')).toMatchObject({ swatch: { fill } });
    expect(paintOf('csxhjctb_tyhdp')).toMatchObject({ 'icon-color': RESOURCE_PALETTE[6] });
  });

  it('符号覆盖：图层和图例都从叠加后的符号推导；分类样式不用统一样式的覆盖', () => {
    const overrides = new Map<string, ResourceSymbolOverride>([
      ['bgdc_ccwjq', { uniform: { fillColor: 'rgba(0, 0, 255, 0.5)' } }],
      ['csxhjctb_csnljsl', { uniform: { color: 'rgba(0, 128, 0, 1)', width: 'L', dash: 'dashed' } }],
      ['csxhjctb_tyhdp', { uniform: { strokeColor: 'rgba(0, 0, 0, 1)', size: 6, strokeWidth: 3 } }],
      ['csxhjctb_hydl', { uniform: { color: 'rgba(0, 0, 0, 1)' }, mode: 'classified' }]
    ]);
    const overrideOf = (code: string) => overrides.get(code);
    const tileBase = 'http://localhost/tiles/';
    const group = resourcesGroup({ state: ALL, invalid: new Map(), tileBase, overrideOf });
    const paintOf = (code: string) => group.layers.find(item => item.id.replace(/@\d+$/, '') === `resources-${code}`)?.paint;
    const entries = legendEntries(ALL, new Map(), overrideOf);

    // 填充换了颜色、描边没换：描边随缩放从主色（10 级）过渡到描边色（14 级，ADR 0045）
    expect(paintOf('bgdc_ccwjq')).toMatchObject({
      'fill-color': 'rgba(0, 0, 255, 0.5)',
      'fill-outline-color': ['interpolate', ['linear'], ['zoom'], 10, 'rgba(0,0,255,1)', 14, RESOURCE_PALETTE[4]]
    });
    expect(entryOf(entries, 'bgdc_ccwjq')).toMatchObject({ swatch: { fill: 'rgba(0, 0, 255, 0.5)', outline: RESOURCE_PALETTE[4] } });
    expect(paintOf('csxhjctb_csnljsl')).toMatchObject({
      'line-color': 'rgba(0, 128, 0, 1)',
      'line-width': sizeCurve('line', 'L'),
      'line-dasharray': [3, 2]
    });
    expect(entryOf(entries, 'csxhjctb_csnljsl')).toMatchObject({ swatch: { color: 'rgba(0, 128, 0, 1)' } });
    // 点是 symbol 图层（ADR 0159）：icon-size 是半径曲线除以 4
    expect(group.layers.find(item => item.id === 'resources-csxhjctb_tyhdp@2022')).toMatchObject({
      layout: { 'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.75, 12, 1.5, 16, 2.25] },
      paint: { 'icon-color': RESOURCE_PALETTE[6], 'icon-halo-color': 'rgba(0, 0, 0, 1)', 'icon-halo-width': 3 }
    });
    expect(entryOf(entries, 'csxhjctb_tyhdp')).toMatchObject({ swatch: { stroke: 'rgba(0, 0, 0, 1)' } });

    const plain = resourcesGroup({ state: ALL, invalid: new Map(), tileBase });
    expect(paintOf('csxhjctb_hydl')).toStrictEqual(plain.layers.find(item => item.id === 'resources-csxhjctb_hydl@2025')?.paint);
    // 分类样式的取值预览不变，变的只是统一样式的预览
    const hydl = entryOf(entries, 'csxhjctb_hydl');
    const plainHydl = entryOf(legendEntries(ALL, new Map()), 'csxhjctb_hydl');
    expect(hydl.kind === 'values' && hydl.values).toStrictEqual(plainHydl.kind === 'values' && plainHydl.values);
    expect(validateStyleMin({ version: 8, sources: group.sources, layers: group.layers.slice() })).toStrictEqual([]);
  });

  it('分类样式的覆盖：取值的预览和图层一起变；选了统一样式时图例带上方式和统一样式的预览', () => {
    const overrides = new Map<string, ResourceSymbolOverride>([
      [
        'csxhjctb_hydl',
        { uniform: { color: 'rgba(0, 0, 0, 1)' }, mode: 'classified', items: { 水渠: { color: 'rgba(255, 0, 0, 1)' } } }
      ],
      ['bgdc_dltb', { mode: 'uniform', items: { '0101': { fillColor: 'rgba(0, 0, 255, 1)' } } }],
      ['bgdc_dltb_czc', { items: { 'legacy:城市用地': { fillColor: 'rgba(0, 255, 0, 1)' } } }]
    ]);
    const entries = legendEntries(ALL, new Map(), code => overrides.get(code));

    const hydl = entryOf(entries, 'csxhjctb_hydl');
    expect(hydl).toMatchObject({ mode: 'classified', swatch: { color: 'rgba(0, 0, 0, 1)' } });
    expect(hydl.kind === 'values' ? hydl.values.map(value => value.swatch) : []).toStrictEqual([
      lineSwatch('#1E88E5'),
      lineSwatch('rgba(255, 0, 0, 1)'),
      lineSwatch('#2F80ED')
    ]);
    // 摘要按代表取值当前的符号画，改了颜色跟着变
    expect(hydl).toMatchObject({ summary: [lineSwatch('#1E88E5'), lineSwatch('rgba(255, 0, 0, 1)')] });
    const dltb = entryOf(entries, 'bgdc_dltb');
    expect(dltb).toMatchObject({ kind: 'landuse', mode: 'uniform', swatch: { geometry: 'fill' } });
    expect(dltb.kind === 'landuse' ? dltb.swatches.get('0101') : null).toStrictEqual(
      fillSwatch('rgba(0, 0, 255, 1)', 'rgb(248, 208, 114)')
    );
    const czc = entryOf(entries, 'bgdc_dltb_czc');
    expect(czc.kind === 'landuse' ? czc.swatches.get('legacy:城市用地') : null).toMatchObject({ fill: 'rgba(0, 255, 0, 1)' });
    expect(czc.kind === 'landuse' ? czc.swatches.size : 0).toBe(76);
  });

  it('无填充的面：预览的填充透明，描边照常', () => {
    const overrides = new Map<string, ResourceSymbolOverride>([['bgdc_ccwjq', { uniform: { fillStyle: 'none' } }]]);
    const entries = legendEntries(ALL, new Map(), code => overrides.get(code));

    expect(entryOf(entries, 'bgdc_ccwjq')).toMatchObject({
      swatch: { geometry: 'fill', fill: 'rgba(0, 0, 0, 0)', outline: RESOURCE_PALETTE[4] }
    });
  });

  it('有花纹的面：预览带上花纹和纹理颜色；分类样式的取值也一样，纹理颜色默认是取值颜色加深', () => {
    const overrides = new Map<string, ResourceSymbolOverride>([
      ['bgdc_ccwjq', { uniform: { fillStyle: 'xCross', patternColor: 'rgba(0, 0, 0, 1)' } }],
      ['bgdc_dltb', { items: { '0101': { fillStyle: 'dot' } } }]
    ]);
    const entries = legendEntries(ALL, new Map(), code => overrides.get(code));

    expect(entryOf(entries, 'bgdc_ccwjq')).toMatchObject({
      swatch: { pattern: { name: 'xCross', color: 'rgba(0, 0, 0, 1)' } }
    });
    const dltb = entryOf(entries, 'bgdc_dltb');
    expect(dltb.kind === 'landuse' && dltb.swatches.get('0101')).toMatchObject({
      pattern: { name: 'dot', color: 'rgba(141,119,69,1)' }
    });
    expect(dltb.kind === 'landuse' && dltb.swatches.get('0102')).not.toHaveProperty('pattern');
  });

  it('调整叠放顺序不改变颜色', () => {
    const reordered = { ...ALL, order: ALL.order.toReversed() };

    expect(byCode(legendEntries(reordered, new Map()))).toStrictEqual(byCode(legendEntries(ALL, new Map())));
  });
});

describe('图例条目的年份（ADR 0052 第 3 节）', () => {
  it('条目带显示的年份；换年份后名称、符号和条目的集合都不变', () => {
    const hydl = ALL.displays.get('csxhjctb_hydl');
    const displays = new Map(ALL.displays);
    if (hydl) {
      displays.set('csxhjctb_hydl', { ...hydl, years: [{ year: 2023, checked: true }] });
    }
    const older = { ...ALL, displays };
    const [before, after] = [legendEntries(ALL, new Map()), legendEntries(older, new Map())];

    expect(entryOf(before, 'csxhjctb_hydl').year).toBe(2025);
    expect(entryOf(after, 'csxhjctb_hydl')).toStrictEqual({ ...entryOf(before, 'csxhjctb_hydl'), year: 2023 });
    expect(entryOf(before, 'bgdc_ccwjq').year).toBe(2022);
    expect(after.map(entry => entry.code)).toStrictEqual(before.map(entry => entry.code));
  });

  it('打开年份轮廓时每一年的条目都带轮廓（ADR 0196、0197），只画一年也带；默认关时没有', () => {
    const hydl = required(ALL.displays.get('csxhjctb_hydl'), '水域线层');
    const resource = required(CATALOG.resources.get('csxhjctb_hydl'), '水域线层');
    const two = { ...ALL, displays: new Map([...ALL.displays, ['csxhjctb_hydl', withYearAdded(hydl, resource, 2023)]]) };
    const years = legendEntries(two, new Map(), HYDL_OUTLINED).filter(entry => entry.code === 'csxhjctb_hydl');

    expect(years.map(entry => [entry.year, entry.yearOutline])).toStrictEqual([
      [2025, { color: yearColor(2025), dash: 'dashed', pixels: 1 }],
      [2023, { color: yearColor(2023), dash: 'dashed', pixels: 1 }]
    ]);
    expect(entryOf(legendEntries(ALL, new Map(), HYDL_OUTLINED), 'csxhjctb_hydl').yearOutline).toMatchObject({ color: yearColor(2025) });
    expect(legendEntries(two, new Map()).filter(entry => entry.code === 'csxhjctb_hydl' && entry.yearOutline)).toStrictEqual(
      []
    );
  });
});

// 水域线层打开了年份轮廓（默认关，ADR 0197）
const HYDL_OUTLINED: SymbolOverrideOf = code => (code === 'csxhjctb_hydl' ? { yearOutline: { visible: true } } : undefined);

// 地类图例的名称列表，按显示顺序
const names = (keyword?: string) => landuseLegendItems(keyword).map(item => item.name);

describe('地类图例只列资源实际有的类别（ADR 0124）', () => {
  const available = new Map([
    ['1106', null],
    ['1105', null],
    ['$other', null]
  ]);

  it('只留下资源有的，顺序不变；没给范围时仍是全表', () => {
    expect(landuseLegendItems('', available).map(item => item.key)).toStrictEqual(['1105', '1106', '$other']);
    expect(landuseLegendItems()).toHaveLength(76);
  });

  it('搜索只在资源有的类别里找', () => {
    expect(landuseLegendItems('滩涂', available).map(item => item.name)).toStrictEqual(['沿海滩涂', '内陆滩涂']);
    expect(landuseLegendItems('水田', available)).toStrictEqual([]);
  });
});

describe('landuseLegendItems', () => {
  it('平铺表 A.2 的 69 个地类，最后是 6 个历史地类和未匹配的地类（ADR 0074）', () => {
    const items = landuseLegendItems();

    expect(items).toHaveLength(76);
    expect(items.slice(0, 2).map(item => item.code)).toStrictEqual(['0303', '0304']);
    expect(items.at(-1)).toStrictEqual(expect.objectContaining({ key: '$other', code: null, name: '未匹配的地类' }));
  });

  it('地类带取值的键、含义和可调整的标记；历史地类的键是 legacy:名称，未匹配的地类是 $other', () => {
    const [mangrove] = landuseLegendItems();

    expect(mangrove).toStrictEqual({
      key: '0303',
      code: '0303',
      name: '红树林地',
      meaning: '沿海生长红树植物的林地。',
      adjustable: false
    });
    expect(landuseLegendItems('0201K')[0]?.adjustable).toBe(true);
    expect(landuseLegendItems('城市用地')[0]?.key).toBe('legacy:城市用地');
  });

  it('搜索编码或名称（不区分大小写、去掉首尾空格）；分组名命中时留下整组', () => {
    expect(names(' 0101 ')).toStrictEqual(['水田']);
    expect(landuseLegendItems('05h1').map(item => item.code)).toStrictEqual(['05H1']);
    expect(names('城市')).toStrictEqual(['城市用地']);
    expect(names('历史地类')).toHaveLength(6);
    expect(names('没有这个')).toStrictEqual([]);
  });

  it('编码加名称的写法：没有编码的只写名称', () => {
    const [mangrove] = landuseLegendItems();
    const [legacy] = landuseLegendItems('城市用地');

    expect(mangrove && landuseItemLabel(mangrove)).toBe('0303 红树林地');
    expect(legacy && landuseItemLabel(legacy)).toBe('城市用地');
  });
});

// 目录里一个资源的图例条目画出的填充有多不透明
function opacityOf(code: string, override?: ResourceSymbolOverride, filter?: FeatureFilter): number {
  const resource = CATALOG.resources.get(code);
  if (!resource) {
    throw new Error(`目录里没有 ${code}`);
  }
  return fillOpacityOf(legendEntry(resource, 2022, override, filter));
}

describe('fillOpacityOf（ADR 0161 的"盖住模型"）', () => {
  it('面画出的填充色里最大的不透明度：默认的地类都不透明', () => {
    expect(opacityOf('bgdc_dltb')).toBe(1);
    // 一类改成半透明，其他仍不透明
    expect(opacityOf('bgdc_dltb', { items: { '0101': { fillColor: 'rgba(255, 0, 0, 0.3)' } } })).toBe(1);
  });

  it('统一符号只看统一的填充；无填充是 0', () => {
    expect(opacityOf('bgdc_dltb', { mode: 'uniform', uniform: { fillColor: 'rgba(255, 0, 0, 0.5)' } })).toBe(0.5);
    expect(opacityOf('bgdc_dltb', { mode: 'uniform', uniform: { fillStyle: 'none' } })).toBe(0);
  });

  it('线、点不算', () => {
    expect(opacityOf('csxhjctb_csnljsl')).toBe(0);
    expect(opacityOf('csxhjctb_tyhdp')).toBe(0);
  });

  it('按分类过滤时只看没过滤掉的类别：过滤掉的不画在地图上（ADR 0175）', () => {
    const translucent = { fillColor: 'rgba(255, 0, 0, 0.3)' };
    // 地类：只勾着半透明的一类，其他不透明的过滤掉了
    expect(opacityOf('bgdc_dltb', { items: { '0101': translucent } }, { [CLASS_FIELD]: ['0101'] })).toBe(0.3);
    // 按取值配色同样
    expect(opacityOf('bgdc_czcdyd', { items: { '201': translucent } }, { [CLASS_FIELD]: ['201'] })).toBe(0.3);
    expect(opacityOf('bgdc_czcdyd', { items: { '201': translucent } })).toBe(1);
    // 一项都没勾时什么都不画
    expect(opacityOf('bgdc_dltb', undefined, { [CLASS_FIELD]: [] })).toBe(0);
    expect(opacityOf('bgdc_czcdyd', undefined, { [CLASS_FIELD]: [] })).toBe(0);
  });

  it('统一符号只看统一的填充，不管按分类过滤掉了哪些；一类都不剩时什么都不画', () => {
    const override: ResourceSymbolOverride = { mode: 'uniform', uniform: { fillColor: 'rgba(255, 0, 0, 0.5)' } };
    expect(opacityOf('bgdc_dltb', override, { [CLASS_FIELD]: ['0101'] })).toBe(0.5);
    // 分类条件在统一样式时照样筛要素（2026-11-24 审查）
    expect(opacityOf('bgdc_dltb', override, { [CLASS_FIELD]: [] })).toBe(0);
    expect(opacityOf('bgdc_czcdyd', override, { [CLASS_FIELD]: [] })).toBe(0);
  });
});

// 按取值配色、地类的条目，种类不对时抛错
function valuesOf(entry: LegendEntry): Extract<LegendEntry, { kind: 'values' }> {
  if (entry.kind !== 'values') {
    throw new Error(`${entry.code} 不是按取值配色`);
  }
  return entry;
}

function landuseOf(entry: LegendEntry): Extract<LegendEntry, { kind: 'landuse' }> {
  if (entry.kind !== 'landuse') {
    throw new Error(`${entry.code} 不是地类图例`);
  }
  return entry;
}

// 取值的键和是否过滤掉
const marks = (entry: LegendEntry) => valuesOf(entry).values.map(({ key, excluded }) => [key, excluded]);
// 线的预览取颜色
const colors = (swatches: readonly LegendSwatch[]) =>
  swatches.map(swatch => (swatch.geometry === 'line' ? swatch.color : swatch.geometry));

describe('过滤着的图例（ADR 0173、0175）', () => {
  const SCHOOLS = buildCatalog([
    { code: null, name: '测试', children: [layer('csxhjctb_xxa', '学校面层', 'Polygon', [2025])] }
  ]);
  const school = SCHOOLS.resources.get('csxhjctb_xxa');
  const hydl = CATALOG.resources.get('csxhjctb_hydl');
  const dltb = CATALOG.resources.get('bgdc_dltb');
  if (!school || !hydl || !dltb) {
    throw new Error('测试目录里没有学校面层、水域线层或地类图斑');
  }

  it('没有条件：哪一类都没过滤掉', () => {
    expect(valuesOf(legendEntry(school, 2025, undefined)).values.map(value => value.excluded)).toStrictEqual(
      Array.from({ length: 7 }, () => false)
    );
    const landuse = landuseOf(legendEntry(dltb, 2022, undefined));
    expect(landuse.excluded).toStrictEqual(new Set());
    expect(landuse.swatches.size).toBeGreaterThan(0);
  });

  it('按分类过滤：照样列出全部类别，过滤掉的标出来，预览不变；摘要只用勾着的', () => {
    const plain = valuesOf(legendEntry(hydl, 2025, undefined));
    const entry = valuesOf(legendEntry(hydl, 2025, undefined, { [CLASS_FIELD]: ['水渠'] }));

    expect(marks(entry)).toStrictEqual([
      ['河流', true],
      ['水渠', false],
      ['$other', true]
    ]);
    expect(entry.values.map(({ key, label, swatch }) => ({ key, label, swatch }))).toStrictEqual(
      plain.values.map(({ key, label, swatch }) => ({ key, label, swatch }))
    );
    expect(colors(plain.summary)).toStrictEqual(['#1E88E5', '#4FC3F7']);
    expect(colors(entry.summary)).toStrictEqual(['#4FC3F7']);
  });

  it('地类按分类过滤：swatches 是全部类别，过滤掉的键放在 excluded 里；摘要只用勾着的', () => {
    const kept = ['0101', '0102'];
    const plain = landuseOf(legendEntry(dltb, 2022, undefined));
    const entry = landuseOf(legendEntry(dltb, 2022, undefined, { [CLASS_FIELD]: kept }));

    expect(entry.swatches).toStrictEqual(plain.swatches);
    expect(entry.excluded).toStrictEqual(new Set([...plain.swatches.keys()].filter(key => !kept.includes(key))));
    // 登记的代表取值里只有水田勾着
    expect(entry.summary).toStrictEqual([plain.swatches.get('0101')]);
  });

  it('一项都没勾：全部类别标为过滤掉，摘要为空', () => {
    const entry = valuesOf(legendEntry(school, 2025, undefined, { [CLASS_FIELD]: [] }));

    expect(entry.values).toHaveLength(7);
    expect(entry.values.every(value => value.excluded)).toBe(true);
    expect(entry.summary).toStrictEqual([]);
    expect(landuseOf(legendEntry(dltb, 2022, undefined, { [CLASS_FIELD]: [] })).summary).toStrictEqual([]);
  });

  it('按别的字段过滤：图例不显示，条目和没有条件时一样', () => {
    expect(legendEntry(school, 2025, undefined, { type: ['小学', '普通高等学校本科院校'] })).toStrictEqual(
      legendEntry(school, 2025, undefined)
    );
  });

  it('右侧图例的条目按资源的显示状态过滤', () => {
    const state = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG));
    const displays = new Map(state.displays);
    const display = displays.get('csxhjctb_hydl');
    if (!display) {
      throw new Error('没有水域线层');
    }
    displays.set('csxhjctb_hydl', { ...display, filter: { [CLASS_FIELD]: ['河流'] } });
    const entry = entryOf(legendEntries({ ...state, displays }, new Map()), 'csxhjctb_hydl');

    expect(marks(entry)).toStrictEqual([
      ['河流', false],
      ['水渠', true],
      ['$other', true]
    ]);
    expect(colors(valuesOf(entry).summary)).toStrictEqual(['#1E88E5']);
  });
});

// 面的预览取填充色
const fills = (swatches: readonly LegendSwatch[]) =>
  swatches.map(swatch => (swatch.geometry === 'fill' ? swatch.fill : swatch.geometry));

describe('专题的图例', () => {
  const THEMED = buildCatalog([{ code: null, name: '测试', children: [layer(THEMED_CODE, '专题', 'Polygon')] }]);
  const themed = required(THEMED.resources.get(THEMED_CODE), '登记了专题的资源');
  const STAGE = { theme: 'stage' };

  it('基本专题：类别按基本规则，带上能切换的专题，没有当前专题；没登记专题的资源不带', () => {
    const entry = valuesOf(legendEntry(themed, 2022, undefined));

    expect(entry.values.map(({ key, label }) => [key, label])).toStrictEqual([
      ['a', '甲类'],
      ['b', '乙类'],
      ['$other', '其他']
    ]);
    expect(entry.themes).toStrictEqual([
      { id: undefined, label: '类型' },
      { id: 'stage', label: '阶段' },
      { id: 'tag', label: '标签' }
    ]);
    expect('theme' in entry).toBe(false);
    const hydl = required(CATALOG.resources.get('csxhjctb_hydl'), '水域线层');
    expect('themes' in legendEntry(hydl, 2025, undefined)).toBe(false);
  });

  it('只给基本专题起名时不带专题，存下的专题不起作用', () => {
    const catalog = buildCatalog([{ code: null, name: '测试', children: [layer(NAMED_CODE, '起名', 'Point')] }]);
    const named = required(catalog.resources.get(NAMED_CODE), '只给基本专题起名的资源');
    const entry = valuesOf(legendEntry(named, 2022, STAGE));

    expect('themes' in entry).toBe(false);
    expect('theme' in entry).toBe(false);
    expect(entry.values.map(({ key }) => key)).toStrictEqual(['a', 'b', '$other']);
  });

  it('别的专题：类别、颜色和摘要按这个专题，用户对这个专题的改动叠加上去；登记里没有的专题按基本专题', () => {
    const override = { theme: 'stage', themes: { stage: { items: { 新兴: { fillColor: '#000000' } } } } };
    const entry = valuesOf(legendEntry(themed, 2022, override));

    expect(entry.theme).toBe('stage');
    expect(entry.values.map(({ key, label }) => [key, label])).toStrictEqual([
      ['传统', '传统'],
      ['新兴', '新兴'],
      ['未来', '未来'],
      ['$other', '其他']
    ]);
    expect(fills(entry.values.map(value => value.swatch))).toStrictEqual(['#2278BE', '#000000', '#7A4FC0', '#777777']);
    // 摘要按专题登记的代表取值
    expect(fills(entry.summary)).toStrictEqual(['#7A4FC0', '#2278BE']);
    expect(valuesOf(legendEntry(themed, 2022, { theme: 'gone' })).values[0]?.key).toBe('a');
  });

  it('淡显看和当前专题对应的过滤字段：基本专题看分类字段，别的专题看同属性的登记字段', () => {
    const filter = { [CLASS_FIELD]: ['a'], stage: ['传统', '$other'] };

    expect(marks(legendEntry(themed, 2022, undefined, filter))).toStrictEqual([
      ['a', false],
      ['b', true],
      ['$other', true]
    ]);
    const stage = legendEntry(themed, 2022, STAGE, filter);
    expect(marks(stage)).toStrictEqual([
      ['传统', false],
      ['新兴', true],
      ['未来', true],
      ['$other', false]
    ]);
    // 摘要只用画出来的
    expect(fills(valuesOf(stage).summary)).toStrictEqual(['#2278BE']);
    // 按分类字段过滤时，别的专题的图例看不出来
    expect(marks(legendEntry(themed, 2022, STAGE, { [CLASS_FIELD]: ['a'] })).every(([, excluded]) => !excluded)).toBe(
      true
    );
  });

  it('一类都不剩时什么都不画：盖住模型按当前专题算', () => {
    const entry = legendEntry(themed, 2022, STAGE, { stage: [] });

    expect(allClassesExcluded(entry)).toBe(true);
    expect(fillOpacityOf(entry)).toBe(0);
    expect(allClassesExcluded(legendEntry(themed, 2022, undefined, { stage: [] }))).toBe(false);
  });

  it('专题对应的过滤字段：没有同属性的登记字段、登记的是多值字段时没有（不淡显）', () => {
    expect(themeFieldOf(THEMED_CODE, undefined)).toBe(CLASS_FIELD);
    expect(themeFieldOf(THEMED_CODE, 'stage')).toBe('stage');
    expect(themeFieldOf(THEMED_CODE, 'tag')).toBeNull();
    expect(themeFieldOf(THEMED_CODE, 'gone')).toBeNull();
    const tagged = legendEntry(themed, 2022, { theme: 'tag' }, { tags: ['甲'] });
    expect(marks(tagged).every(([, excluded]) => !excluded)).toBe(true);
  });
});

describe('按数值分档配色的图例', () => {
  const RANGED = buildCatalog([{ code: null, name: '测试', children: [layer(RANGED_CODE, '分档', 'Polygon')] }]);
  const ranged = required(RANGED.resources.get(RANGED_CODE), '按数值分档配色的资源');

  it('同按取值配色的条目：各档和"没有值"按登记的先后，颜色是档的颜色，摘要取前四档（不含兜底）', () => {
    const entry = valuesOf(legendEntry(ranged, 2022, undefined));

    expect(entry.values.map(({ key, label }) => [key, label])).toStrictEqual([
      ['0-5', '5 以下'],
      ['5-20', '5～19'],
      ['20-60', '20～59'],
      ['60-', '60 以上'],
      ['$other', '没有值']
    ]);
    expect(fills(entry.values.map(value => value.swatch))).toStrictEqual([
      '#C8E6C9',
      '#81C784',
      '#388E3C',
      '#1B5E20',
      '#BDBDBD'
    ]);
    expect(fills(entry.summary)).toStrictEqual(['#C8E6C9', '#81C784', '#388E3C', '#1B5E20']);
  });

  it('按分类字段过滤时淡显过滤掉的档，摘要只用画的；用户改了一档的颜色时图例跟着变', () => {
    const filter = { [CLASS_FIELD]: ['20-60', '60-'] };
    const entry = legendEntry(ranged, 2022, { items: { '60-': { fillColor: '#000000' } } }, filter);

    expect(marks(entry)).toStrictEqual([
      ['0-5', true],
      ['5-20', true],
      ['20-60', false],
      ['60-', false],
      ['$other', true]
    ]);
    expect(fills(valuesOf(entry).summary)).toStrictEqual(['#388E3C', '#000000']);
  });

  it('分档的专题：类别和兜底的叫法按这个专题；没有对应的过滤字段，按分类字段过滤时不淡显', () => {
    const entry = legendEntry(ranged, 2022, { theme: 'depth' }, { [CLASS_FIELD]: ['0-5'] });

    expect(valuesOf(entry).values.map(({ key, label }) => [key, label])).toStrictEqual([
      ['0-3', '浅'],
      ['3-', '深'],
      ['$other', '未测']
    ]);
    expect(themeFieldOf(RANGED_CODE, undefined)).toBe(CLASS_FIELD);
    expect(themeFieldOf(RANGED_CODE, 'depth')).toBeNull();
    expect(marks(entry).every(([, excluded]) => !excluded)).toBe(true);
  });

  it('叠加项的属性对不上分档的分类字段：取值是属性原值，分类字段的键是档', () => {
    expect(overlayFieldOf(RANGED_CODE, 'score')).toBeNull();
  });
});

// 点上的空置：登记的徽标画成右上角的小标（红色的圆，不带字），半径 5、白色 1 像素描边
const VACANT_POINT: LegendSwatch = {
  geometry: 'circle',
  shape: 'circle',
  fill: OVERLAY_COLOR,
  stroke: '#FFFFFF',
  radius: 5,
  strokeWidth: 1
};

describe('叠加项的图例', () => {
  const OVERLAID = buildCatalog([
    {
      code: null,
      name: '测试',
      children: [
        layer('bgdc_dltb', '地类图斑', 'Polygon'),
        layer('bgdc_ccwjq', '坑塘', 'Polygon'),
        layer(THEMED_CODE, '专题', 'Polygon'),
        layer('csxhjctb_xxa', '学校面', 'Polygon'),
        layer('csxhjctb_cya', '产业面', 'Polygon'),
        layer('csxhjctb_hydl', '水域线层', 'Line'),
        layer('csxhjctb_tyhdp', '公用设施点层', 'Point')
      ]
    }
  ]);
  const resourceOf = (code: string) => required(OVERLAID.resources.get(code), code);
  // 都登记"空置"；专题资源再登记一项按基本专题的属性（kind），学校面登记一项按过滤字段 type
  const overlaysOf = testOverlaysOf({
    bgdc_dltb: [VACANT],
    bgdc_ccwjq: [VACANT],
    [THEMED_CODE]: [VACANT, { id: 'akind', label: '甲类', property: 'kind', values: ['a'] }],
    csxhjctb_xxa: [{ id: 'primary', label: '小学', property: 'type', values: ['小学'] }],
    csxhjctb_cya: [{ id: 'textile', label: '纺织', property: 'type', values: ['纺织业'], separator: '/' }],
    csxhjctb_hydl: [VACANT],
    csxhjctb_tyhdp: [VACANT]
  });
  const overlaidEntry = (code: string, override?: ResourceSymbolOverride, filter: FeatureFilter = {}) =>
    legendEntry(resourceOf(code), 2022, override, filter, overlaysOf);
  // 默认的"空置"：透明的面、白色衬底上的 XL 档（2.4 像素）虚线，中间是带白边的圆（预览里不写字）
  const VACANT_SWATCH: LegendSwatch = {
    geometry: 'fill',
    fill: 'rgba(0, 0, 0, 0)',
    outline: OVERLAY_COLOR,
    outlineWidth: 2.4,
    outlineDash: [3, 2],
    casing: '#FFFFFF',
    badge: { shape: 'circle', fill: OVERLAY_COLOR, stroke: '#FFFFFF', strokeWidth: 1 }
  };

  it('三种条目（统一符号、按取值、地类）都带上叠加项；没登记的资源、线没有这个字段，点上的空置是登记的小标', () => {
    const vacant = { id: 'vacant', label: '空置', swatch: VACANT_SWATCH, excluded: false };

    expect(overlaidEntry('bgdc_ccwjq')).toMatchObject({ kind: 'symbol', overlays: [vacant] });
    expect(overlaidEntry('bgdc_dltb')).toMatchObject({ kind: 'landuse', overlays: [vacant] });
    expect(overlaidEntry(THEMED_CODE)).toMatchObject({ kind: 'values', overlays: [vacant, { id: 'akind' }] });
    expect('overlays' in overlaidEntry('csxhjctb_hydl')).toBe(false);
    expect(overlaidEntry('csxhjctb_tyhdp').overlays).toStrictEqual([
      { id: 'vacant', label: '空置', swatch: VACANT_POINT, excluded: false }
    ]);
    expect('overlays' in legendEntry(resourceOf('bgdc_ccwjq'), 2022, undefined)).toBe(false);
  });

  it('预览跟着用户覆盖：实线没有线型，无描边时没有衬底；徽标换颜色。统一配色、换专题时叠加项照旧', () => {
    const overlays = { vacant: { outline: { outlineDash: 'solid' }, badge: { fillColor: '#0000FF' } } } as const;
    const [solid] = overlaidEntry('bgdc_ccwjq', { overlays }).overlays ?? [];
    expect(solid?.swatch).toMatchObject({ outlineDash: null, badge: { fill: '#0000FF' } });

    const noOutline = { overlays: { vacant: { outline: { outlineWidth: 0 } } } };
    const [none] = overlaidEntry('bgdc_ccwjq', noOutline).overlays ?? [];
    expect(none?.swatch).toMatchObject({ outlineWidth: 0 });
    expect(none?.swatch && 'casing' in none.swatch).toBe(false);

    const themed = overlaidEntry(THEMED_CODE, { theme: 'stage', mode: 'uniform', overlays });
    expect(themed.overlays?.[0]?.swatch).toStrictEqual(solid?.swatch);
  });

  // 各叠加项淡不淡显
  const excludedOf = (code: string, filter: FeatureFilter) =>
    (overlaidEntry(code, undefined, filter).overlays ?? []).map(({ id, excluded }) => [id, excluded]);

  it('过滤把命中的取值都滤掉时淡显：按属性找过滤字段，分类字段和登记的字段都行；按别的字段过滤时不淡显', () => {
    expect(overlayFieldOf(THEMED_CODE, 'kind')).toBe(CLASS_FIELD);
    expect(overlayFieldOf('csxhjctb_xxa', 'type')).toBe('type');
    expect(overlayFieldOf('bgdc_ccwjq', 'status')).toBeNull();
    expect(excludedOf(THEMED_CODE, { [CLASS_FIELD]: ['b'] })).toStrictEqual([
      ['vacant', false],
      ['akind', true]
    ]);
    expect(excludedOf(THEMED_CODE, { [CLASS_FIELD]: ['a', 'b'] })).toStrictEqual([
      ['vacant', false],
      ['akind', false]
    ]);
    expect(excludedOf('csxhjctb_xxa', { type: ['幼儿园'] })).toStrictEqual([['primary', true]]);
    expect(excludedOf('csxhjctb_xxa', { type: ['小学', '幼儿园'] })).toStrictEqual([['primary', false]]);
    expect(excludedOf('csxhjctb_xxa', { [CLASS_FIELD]: ['08H213'] })).toStrictEqual([['primary', false]]);
  });

  it('多值字段的取值不互斥（"纺织业/食品制造业"两个都勾不勾都画）：一个都没勾时才淡显', () => {
    expect(overlayFieldOf('csxhjctb_cya', 'type')).toBe('type');
    expect(excludedOf('csxhjctb_cya', { type: ['食品制造业'] })).toStrictEqual([['textile', false]]);
    expect(excludedOf('csxhjctb_cya', { type: ['纺织业'] })).toStrictEqual([['textile', false]]);
    expect(excludedOf('csxhjctb_cya', { type: [] })).toStrictEqual([['textile', true]]);
  });

  it('盖住模型只看资源的填充，叠加项不算', () => {
    const resource = resourceOf('bgdc_ccwjq');
    expect(fillOpacityOf(overlaidEntry('bgdc_ccwjq'))).toBe(fillOpacityOf(legendEntry(resource, 2022, undefined)));
  });
});

describe('点的叠加项的图例', () => {
  const POINTS = buildCatalog([
    { code: null, name: '测试', children: [layer('csxhjctb_xxp', '学校点层', 'Point')] }
  ]);
  const school = required(POINTS.resources.get('csxhjctb_xxp'), '学校点层');
  // 停用（status 没有过滤字段）和按分类字段的幼托，都只改色
  const NURSERY: ValueOverlay = {
    id: 'nursery',
    label: '幼托',
    property: 'cc',
    values: ['08H214'],
    outline: null,
    badge: null,
    tint: { color: '#808080' }
  };
  const overlaysOf = testOverlaysOf({ csxhjctb_xxp: [GREYED, NURSERY, VACANT] });
  const overlaysIn = (override?: ResourceSymbolOverride, filter: FeatureFilter = {}) =>
    legendEntry(school, 2025, override, filter, overlaysOf).overlays ?? [];

  it('改色一行是改过颜色的圆点（M 档、白色 1 像素描边），跟着覆盖换颜色；没有改色的叠加项是登记的小标', () => {
    expect(overlaysIn()).toStrictEqual([
      {
        id: 'greyed',
        label: '停用',
        swatch: { geometry: 'circle', shape: 'circle', fill: '#9AA0A6', stroke: '#FFFFFF', radius: 4, strokeWidth: 1 },
        excluded: false
      },
      {
        id: 'nursery',
        label: '幼托',
        swatch: { geometry: 'circle', shape: 'circle', fill: '#808080', stroke: '#FFFFFF', radius: 4, strokeWidth: 1 },
        excluded: false
      },
      { id: 'vacant', label: '空置', swatch: VACANT_POINT, excluded: false }
    ]);
    const [greyed] = overlaysIn({ overlays: { greyed: { tint: { fillColor: '#000000' } } } });
    expect(greyed?.swatch).toMatchObject({ fill: '#000000' });
  });

  it('命中的类别被过滤掉时淡显，按没有过滤字段的属性改色的不淡显', () => {
    const faded = overlaysIn(undefined, { [CLASS_FIELD]: ['08H213'] }).map(({ id, excluded }) => [id, excluded]);

    expect(faded).toStrictEqual([
      ['greyed', false],
      ['nursery', true],
      ['vacant', false]
    ]);
  });

  it('小标一行是登记的小标（半径 5），跟着覆盖换颜色；同一项既改色又有小标时预览是改过颜色的点', () => {
    const both: ValueOverlay = { ...STARRED, id: 'both', label: '两样', tint: { color: '#808080' } };
    const starredIn = (override?: ResourceSymbolOverride) =>
      legendEntry(school, 2025, override, {}, testOverlaysOf({ csxhjctb_xxp: [STARRED, both] })).overlays ?? [];
    const [starred, mixed] = starredIn();

    expect(starred?.swatch).toStrictEqual({
      geometry: 'circle',
      shape: 'star',
      fill: '#F2A900',
      stroke: '#FFFFFF',
      radius: 5,
      strokeWidth: 1
    });
    expect(mixed?.swatch).toMatchObject({ shape: 'circle', fill: '#808080', radius: 4 });
    const [changed] = starredIn({ overlays: { starred: { badge: { fillColor: '#FF00FF' } } } });
    expect(changed?.swatch).toMatchObject({ shape: 'star', fill: '#FF00FF' });
  });
});
