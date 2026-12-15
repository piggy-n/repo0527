// @vitest-environment node
import { Color, type StyleSpecification, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import type { Resource, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import { classItems, type ColorRule, OTHER_ITEM } from './classification';
import { rangeFieldOf, registeredFieldOf } from './filter-fields';
import { pointReach } from './labels';
import { LANDUSE_FALLBACK_COLOR } from './landuse';
import { paletteColor, RESOURCE_PALETTE } from './palette';
import type { ResourceSymbolOverride } from './resource-symbols';
import {
  activeTheme,
  classDefaultSymbol,
  classKeyOf,
  defaultSymbol,
  overlayStyleLayers,
  pointLooks,
  pointMarkOf,
  pointTints,
  rangeRule,
  registeredStyleCodes,
  resourceHighlightStyle,
  type ResourceStyle,
  resourceStyle,
  resourceStyleLayers,
  type ResourceTheme,
  sourceLayerOf,
  symbolModeOf,
  themeChoices,
  themed,
  themeStyle
} from './style-registry';
import { type ResourceSymbol, sizeCurve, sizePixels, symbolLayers } from './symbols';
import { GREYED, STARRED, testOverlaysOf, VACANT } from './test-overlays';
import { overlayCondition, type ValueOverlay, valueOverlaysOf, type ValueOverlaysOf } from './value-overlays';
import { EXTRUDED_CODE, EXTRUDED_COLORS, EXTRUDED_STOREY, EXTRUDED_STYLE } from './test-extrusion';
import { bandProblems, RANGED_CODE, RANGED_STYLE } from './test-ranges';
import { NAMED_STYLE, THEMED_CODE, THEMED_STYLE } from './test-themes';
import {
  colorOf,
  defaultColorExpression as colorExpression,
  normalizeColor as color,
  paintValueOf,
  parsesAsColor
} from './test-expression';

function resource(code: string, geometry: ResourceGeometry, index = 0): Resource {
  return { code, name: code, geometry, years: [2025], categoryId: '测试', index };
}

// 主图层：没有拆层时就是唯一的图层
const mainLayer = (...args: Parameters<typeof resourceStyleLayers>) => resourceStyleLayers(...args).parts[0];
const mainOf = (symbol: ResourceSymbol) => symbolLayers(symbol).parts[0];

// 登记表里按属性配色的全部资源（ADR 0123）：加了规则要加到这里
const RULE_CODES = [
  'bgdc_dltb',
  'bgdc_dltb_czc',
  'bgdc_czcdyd',
  'lcsh_sltb',
  'lcsh_cdtb',
  'lcsh_sdtb',
  'lcsh_hmtb',
  'csxhjctb_cqnfwjza',
  'csxhjctb_xxa',
  'csxhjctb_xxp',
  'csxhjctb_yljga',
  'csxhjctb_yljgp',
  'csxhjctb_fljga',
  'csxhjctb_fljgp',
  'csxhjctb_gyssa',
  'csxhjctb_gyssp',
  'csxhjctb_gyylda',
  'csxhjctb_jtfwcza',
  'csxhjctb_jtysyda',
  'csxhjctb_jtysydp',
  'csxhjctb_syfwya',
  'csxhjctb_syfwyp',
  'csxhjctb_czzza',
  'csxhjctb_cya',
  'csxhjctb_cyp',
  'spec_cya',
  'spec_cyp',
  'spec_jza_sq',
  'spec_jza_wx',
  'spec_sel_sq',
  'spec_sel_wx',
  'csxhjctb_xzcsgxgzyda',
  'csxhjctb_yjbna',
  'csxhjctb_hydl',
  'csxhjctb_hyda',
  'csxhjctb_lvll',
  'csxhjctb_lrdl',
  'csxhjctb_lctl',
  'csxhjctb_llkl',
  'csxhjctb_llkp',
  'csxhjctb_lrrl',
  'gtkjgh_czkfbj',
  'gtkjgh_stbhhx',
  'gtkjgh_gdbhmb',
  'gtkjgh_yjjbntbhtb',
  'csxhjctb_wycga',
  'csxhjctb_wycgp',
  'csxhjctb_bzssa',
  'szy_hl_fs',
  'szy_hl_ks',
  'szy_sk_fs',
  'szy_sk_ks',
  'szy_hp_fs',
  'szy_hp_ks',
  'szy_kt',
  'bgdc_gddb',
  'bgdc_pzwjstd',
  'bgdc_xzqjx',
  'bgdc_cjdcqjx',
  'bgdc_yjjbnttb'
];

function repeated(list: readonly string[]) {
  return new Set(list).size !== list.length;
}

function colorRuleOf(code: string) {
  const rule = resourceStyle(code).color;
  if (!rule) {
    throw new Error(`${code} 没有按属性配色`);
  }
  return rule;
}

describe('配色板', () => {
  it('10 种颜色互不相同，按目录顺序循环取', () => {
    expect(new Set(RESOURCE_PALETTE).size).toBe(10);
    expect([0, 1, 9, 10, 13].map(paletteColor)).toStrictEqual([
      RESOURCE_PALETTE[0],
      RESOURCE_PALETTE[1],
      RESOURCE_PALETTE[9],
      RESOURCE_PALETTE[0],
      RESOURCE_PALETTE[3]
    ]);
  });
});

describe('按属性配色', () => {
  it('按取值对照（水域线层的 ccn）：命中用对照的颜色，其他值和缺少属性用兜底色', () => {
    const expression = colorExpression(colorRuleOf('csxhjctb_hydl'));

    expect(colorOf(expression, { ccn: '河流' })).toBe(color('#1E88E5'));
    expect(colorOf(expression, { ccn: '水渠' })).toBe(color('#4FC3F7'));
    expect(colorOf(expression, { ccn: '湖泊' })).toBe(color('#2F80ED'));
    expect(colorOf(expression, {})).toBe(color('#2F80ED'));
  });

  it('城镇村等用地按 czclx：8 个取值的颜色和换成字典之前相同，图例写名称', () => {
    const rule = colorRuleOf('bgdc_czcdyd');
    if (rule.kind !== 'values') {
      throw new Error('城镇村等用地应按取值配色');
    }

    expect(rule.entries.map(({ color: value }) => value)).toStrictEqual(RESOURCE_PALETTE.slice(0, 8));
    expect(rule.entries.map(({ value, label }) => [value, label])).toStrictEqual([
      ['201', '201 城市用地'],
      ['201A', '201A 城市用地'],
      ['202', '202 建制镇用地'],
      ['202A', '202A 建制镇用地'],
      ['203', '203 村庄用地'],
      ['203A', '203A 村庄用地'],
      ['204', '204 采矿及盐田用地'],
      ['205', '205 风景名胜及特殊用地']
    ]);
    const expression = colorExpression(rule);
    expect(colorOf(expression, { czclx: '201A' })).toBe(color(paletteColor(1)));
    expect(colorOf(expression, { czclx: '205' })).toBe(color(paletteColor(7)));
    expect(colorOf(expression, { czclx: '206' })).toBe(color(LANDUSE_FALLBACK_COLOR));
  });

  it('登记的规则都能被 MapLibre 解析', () => {
    expect(RULE_CODES.filter(code => !parsesAsColor(colorExpression(colorRuleOf(code))))).toStrictEqual([]);
  });

  it('每条规则里的取值、名称、颜色都不重复：取值是符号覆盖的键，颜色相同分不清类别', () => {
    const problems = RULE_CODES.flatMap(code => {
      const rule = colorRuleOf(code);
      if (rule.kind !== 'values') {
        return [];
      }
      return repeated(rule.entries.map(item => item.value)) ||
        repeated(rule.entries.map(item => item.label)) ||
        repeated(rule.entries.map(item => item.color))
        ? [code]
        : [];
    });

    expect(problems).toStrictEqual([]);
  });

  it('按字段和字典分类：编码按 cc、学校的点层比面层少的取值只列实际有的，同一取值在点层、面层同色', () => {
    const entriesOf = (code: string) => {
      const rule = colorRuleOf(code);
      return rule.kind === 'values' ? rule.entries : [];
    };
    const schoolAreas = colorRuleOf('csxhjctb_xxa');
    const schoolPoints = entriesOf('csxhjctb_xxp');

    expect(schoolAreas).toMatchObject({ property: 'cc', fallback: LANDUSE_FALLBACK_COLOR });
    expect(schoolPoints.map(item => item.value)).toStrictEqual(['08H212', '08H213', '08H214', '08H215']);
    expect(schoolPoints.every(item => entriesOf('csxhjctb_xxa').includes(item))).toBe(true);
    const expression = colorExpression(colorRuleOf('csxhjctb_yljgp'));
    expect(colorOf(expression, { cc: '08H222' })).toBe(color(RESOURCE_PALETTE[2]));
    expect(colorOf(expression, { cc: '-9999' })).toBe(color(LANDUSE_FALLBACK_COLOR));
    // 早期年份缺字段的（福利机构 2022）全部归入"其他"，不按年份调整规则（ADR 0123）
    expect(colorOf(colorExpression(colorRuleOf('csxhjctb_fljga')), {})).toBe(color(LANDUSE_FALLBACK_COLOR));
  });

  it('cc 只有一个取值的资源不分类，保持统一样式', () => {
    const uniform = ['csxhjctb_tyhda', 'csxhjctb_tyhdp', 'csxhjctb_whhda', 'csxhjctb_jgtta', 'csxhjctb_sdza'];
    uniform.push('csxhjctb_dltbbha', 'csxhjctb_dltbbhp', 'bgdc_xzq', 'bgdc_cjdcq', 'bgdc_ccwjq');

    expect(uniform.filter(code => resourceStyle(code).color)).toStrictEqual([]);
  });

  it('水域面层多出湖泊、水库、坑塘、海面', () => {
    const expression = colorExpression(colorRuleOf('csxhjctb_hyda'));
    expect(colorOf(expression, { ccn: '河流' })).toBe(color('#1E88E5'));
    expect(colorOf(expression, { ccn: '坑塘' })).toBe(color('#80CBC4'));
  });
});

const FOREST = 'lcsh_sltb';
const GRASS = 'lcsh_cdtb';
const WETLAND = 'lcsh_sdtb';
const DESERT = 'lcsh_hmtb';

function keysOf(code: string) {
  return classItems(colorRuleOf(code)).map(item => item.key);
}

function labelOf(code: string, key: string) {
  return classItems(colorRuleOf(code)).find(item => item.key === key)?.label;
}

// 地图上这个取值的要素的属性
function propertiesOf(code: string, key: string, label: string): Record<string, string> {
  if (code === FOREST) {
    return { lin_zhong: key };
  }
  if (code === DESERT) {
    return { tu_rang_lx: key };
  }
  return key.startsWith('legacy:') ? { dlbm: '1208', dlmc: label } : { dlbm: key };
}

describe('林、草、湿、荒的分类（ADR 0124）', () => {
  it('字段按后端提供的：林按 lin_zhong，荒按 tu_rang_lx，草、湿按地类编码', () => {
    expect(colorRuleOf(FOREST)).toMatchObject({ kind: 'values', property: 'lin_zhong' });
    expect(colorRuleOf(DESERT)).toMatchObject({ kind: 'values', property: 'tu_rang_lx' });
    expect(colorRuleOf(GRASS).kind).toBe('landuse-code');
    expect(colorRuleOf(WETLAND).kind).toBe('landuse-code');
  });

  it('每个资源只列实际有的类别，不是地类的全表', () => {
    expect(keysOf(FOREST)).toHaveLength(19);
    expect(keysOf(DESERT)).toHaveLength(14);
    // 枚举的结果：草地 59 个、湿地 48 个地类，都有后备耕地（编码 1208 不在表 A.2，按名称匹配）
    expect(keysOf(GRASS)).toHaveLength(60);
    expect(keysOf(WETLAND)).toHaveLength(49);
    expect(keysOf(GRASS)).toEqual(expect.arrayContaining(['0404', '1107A', '1206', 'legacy:后备耕地', OTHER_ITEM]));
    expect(keysOf(WETLAND)).toEqual(expect.arrayContaining(['1106', '1105', '1001', 'legacy:后备耕地', OTHER_ITEM]));
    // 湿地里没有这些
    expect(keysOf(WETLAND)).not.toContain('1107A');
    expect(keysOf(WETLAND)).not.toContain('0103K');
    expect(keysOf(WETLAND)).not.toContain('1002');
  });

  it('名称按代码表；代码表里没有的 120、122 先显示编码', () => {
    expect(labelOf(FOREST, '233')).toBe('一般用材林');
    expect(labelOf(FOREST, '126')).toBe('名胜古迹和革命纪念林');
    expect(labelOf(DESERT, '111')).toBe('黄棕壤');
    expect(labelOf(DESERT, '211')).toBe('水稻土');
    expect(labelOf(DESERT, '120')).toBe('120');
    expect(labelOf(DESERT, '122')).toBe('122');
  });

  it('图例和地图一致：图例上每一项的颜色，就是地图上这个取值画出的颜色', () => {
    for (const code of [FOREST, GRASS, WETLAND, DESERT]) {
      const rule = colorRuleOf(code);
      const expression = colorExpression(rule);
      const drawn = classItems(rule).filter(item => item.key !== OTHER_ITEM);
      const expected = drawn.map(item => [item.key, color(item.color)]);

      expect(drawn.map(item => [item.key, colorOf(expression, propertiesOf(code, item.key, item.label))])).toStrictEqual(
        expected
      );
    }
  });

  it('图例没有的取值在地图上归入"其他"：不会出现图例里找不到的颜色', () => {
    const fallback = color(LANDUSE_FALLBACK_COLOR);

    // 林种有约四分之一是空字符串
    expect(colorOf(colorExpression(colorRuleOf(FOREST)), { lin_zhong: '' })).toBe(fallback);
    expect(colorOf(colorExpression(colorRuleOf(DESERT)), { tu_rang_lx: '999' })).toBe(fallback);
    expect(colorOf(colorExpression(colorRuleOf(WETLAND)), { dlbm: '1002', dlmc: '轨道交通用地' })).toBe(fallback);
  });
});

// 规则的字段（地类规则写种类）和不含兜底的取值数
function fieldOf(code: string) {
  const rule = colorRuleOf(code);
  return rule.kind === 'values' ? [rule.property, rule.entries.length] : [rule.kind, classItems(rule).length - 1];
}

function colorAt(code: string, properties: Record<string, string>) {
  return colorOf(colorExpression(colorRuleOf(code)), properties);
}

describe('其余资源的分类', () => {
  it('字段和取值数', () => {
    const expected = {
      bgdc_xzqjx: ['jxlx', 6],
      bgdc_cjdcqjx: ['jxlx', 5],
      bgdc_pzwjstd: ['ywlx', 5],
      bgdc_gddb: ['lyd', 4],
      bgdc_yjjbnttb: ['dlmc', 10],
      szy_hl_fs: ['hldj', 9],
      szy_hl_ks: ['hldj', 9],
      szy_sk_fs: ['skdb', 4],
      szy_sk_ks: ['skdb', 4],
      szy_hp_fs: ['lymc', 2],
      szy_hp_ks: ['lymc', 2],
      szy_kt: ['lymc', 2],
      csxhjctb_wycga: ['type', 9],
      csxhjctb_wycgp: ['type', 9],
      csxhjctb_bzssa: ['type', 4],
      gtkjgh_gdbhmb: ['landuse-code', 3],
      gtkjgh_yjjbntbhtb: ['landuse-code', 3]
    };

    expect(Object.fromEntries(Object.keys(expected).map(code => [code, fieldOf(code)]))).toStrictEqual(expected);
  });

  it('复合值和"其他"归入"其他"，不单独成类；水库的 N/A 同样', () => {
    const fallback = color(LANDUSE_FALLBACK_COLOR);
    const venue = colorExpression(colorRuleOf('csxhjctb_wycga'));

    expect(colorOf(venue, { type: '博物馆' })).not.toBe(fallback);
    expect(colorOf(venue, { type: '博物馆/展览馆' })).toBe(fallback);
    expect(colorOf(venue, { type: '其他' })).toBe(fallback);
    expect(colorOf(colorExpression(colorRuleOf('szy_sk_fs')), { skdb: 'N/A' })).toBe(fallback);
  });

  it('同一个字典在几个资源上同色：行政区界线和村级调查区界线的县级界线、丰水期和枯水期的河流', () => {
    expect(colorAt('bgdc_cjdcqjx', { jxlx: '650200' })).toBe(colorAt('bgdc_xzqjx', { jxlx: '650200' }));
    expect(colorAt('szy_hl_ks', { hldj: '8' })).toBe(colorAt('szy_hl_fs', { hldj: '8' }));
    // 村级调查区界线没有岛屿岸线
    expect(colorAt('bgdc_cjdcqjx', { jxlx: '250202' })).toBe(color(LANDUSE_FALLBACK_COLOR));
  });

  it('永久基本农田图斑按名称，颜色取地类表：表外的旧名称也有颜色', () => {
    const expression = colorExpression(colorRuleOf('bgdc_yjjbnttb'));

    expect(colorOf(expression, { dlmc: '水田', dlbm: '011' })).toBe(color('rgb(248, 208, 114)'));
    expect(colorOf(expression, { dlmc: '有林地' })).toBe(color('rgb(49, 173, 105)'));
    expect(colorOf(expression, { dlmc: '村庄' })).toBe(color('rgb(236, 137, 138)'));
  });
});

describe('登记表', () => {
  it('只有地类图斑默认勾选，它带 promoteId', () => {
    expect(resourceStyle('bgdc_dltb')).toMatchObject({ checked: true, promoteId: 'bsm' });
    expect(resourceStyle('bgdc_cjdcq').checked).toBeUndefined();
  });

  it('没登记的资源（包括和原型上的属性同名的）没有特别的样式', () => {
    expect(resourceStyle('bgdc_ccwjq')).toStrictEqual({});
    expect(resourceStyle('constructor')).toStrictEqual({});
  });

  it('图例摘要登记的代表取值（ADR 0159）都是资源实际有的取值（写了 only 的按 only），不重复、不超过 4 个，不是兜底和历史地类', () => {
    const registered = RULE_CODES.filter(code => resourceStyle(code).summary !== undefined);
    expect(registered).toStrictEqual([
      'bgdc_dltb',
      'bgdc_dltb_czc',
      'bgdc_czcdyd',
      'lcsh_cdtb',
      'lcsh_sdtb',
      'csxhjctb_xxp',
      'spec_sel_sq',
      'spec_sel_wx',
      'csxhjctb_lctl',
      'bgdc_xzqjx',
      'bgdc_cjdcqjx',
      'bgdc_yjjbnttb'
    ]);
    // 每个资源不合要求的取值：不在规则里、兜底、历史地类、重复，或者超过 4 个
    const problems = registered.flatMap(code => {
      const summary = resourceStyle(code).summary ?? [];
      const keys = new Set(classItems(colorRuleOf(code)).map(item => item.key));
      const wrong = summary.filter(key => !keys.has(key) || key === OTHER_ITEM || key.startsWith('legacy:'));
      return wrong.length > 0 || repeated(summary) || summary.length > 4 ? [[code, wrong]] : [];
    });
    expect(problems).toStrictEqual([]);
    expect(resourceStyle('bgdc_dltb').summary).toStrictEqual(['0101', '0301', '0701', '1101']);
  });

  it('瓦片里的图层名默认是"code_年份"，例外只对那一年生效', () => {
    expect(sourceLayerOf('bgdc_dltb', 2022)).toBe('bgdc_dltb_2022');
    expect(sourceLayerOf('bgdc_czcdyd', 2022)).toBe('bgdc_czcdyd_2022');
    expect(sourceLayerOf('bgdc_dltb_czc', 2021)).toBe('dltb_czc_2021');
    expect(sourceLayerOf('bgdc_dltb_czc', 2022)).toBe('bgdc_dltb_czc_2022');
  });
});

describe('默认样式', () => {
  it('单一配色的面：半透明填充加同色描边，颜色按目录顺序取', () => {
    expect(mainLayer(resource('bgdc_ccwjq', 'fill', 1))).toStrictEqual({
      type: 'fill',
      paint: { 'fill-color': 'rgba(22,179,179,0.35)', 'fill-outline-color': RESOURCE_PALETTE[1] }
    });
  });

  it('按属性配色的面用实色，不另设描边', () => {
    expect(mainLayer(resource('bgdc_dltb', 'fill'))).toStrictEqual({
      type: 'fill',
      paint: { 'fill-color': colorExpression(colorRuleOf('bgdc_dltb')) }
    });
  });

  it('线是实色；点是实色加白描边；按属性配色时颜色换成表达式', () => {
    expect(mainLayer(resource('csxhjctb_csnljsl', 'line', 2))).toMatchObject({
      type: 'line',
      paint: { 'line-color': RESOURCE_PALETTE[2] }
    });
    expect(mainLayer(resource('csxhjctb_hydl', 'line', 2))).toMatchObject({
      paint: { 'line-color': colorExpression(colorRuleOf('csxhjctb_hydl')) }
    });
    // 点是圆形的 symbol 图层（ADR 0159）
    expect(mainLayer(resource('csxhjctb_tyhdp', 'circle', 3))).toMatchObject({
      type: 'symbol',
      layout: { 'icon-image': 'resources-shape-circle' },
      paint: { 'icon-color': RESOURCE_PALETTE[3], 'icon-halo-color': '#FFFFFF', 'icon-halo-width': 1 }
    });
  });

  it('点资源的选中高亮（ADR 0159）：形状、大小和取值的匹配同资源的点图层，描边换成高亮色；不是点资源时没有', () => {
    const school = resource('csxhjctb_xxp', 'circle', 3);
    const override = { items: { '08H213': { shape: 'star' as const } } };
    const highlight = resourceHighlightStyle(school, '#f5222d', override);
    const layer = mainLayer(school, undefined, override);

    expect(highlight?.layout).toStrictEqual(layer?.type === 'symbol' ? layer.layout : undefined);
    expect(highlight?.paint).toMatchObject({ 'icon-halo-color': '#f5222d' });
    const image = (cc: string) => String(paintValueOf('symbol', 'icon-image', highlight?.layout['icon-image'], { cc }));
    expect([image('08H213'), image('08H212')]).toStrictEqual(['resources-shape-star', 'resources-shape-circle']);
    // 统一样式按统一样式的形状
    const uniform = resourceHighlightStyle(school, '#f5222d', { mode: 'uniform', uniform: { shape: 'pin' } });
    expect(uniform?.layout).toMatchObject({ 'icon-image': 'resources-shape-pin' });
    expect(resourceHighlightStyle(resource('bgdc_dltb', 'fill'), '#f5222d')).toBeNull();
  });

  it('点画出的样子（ADR 0159）：按要素的属性找到取值，给出形状、这一级的 icon-size、描边；没命中的是兜底；不是点资源时没有', () => {
    const school = resource('csxhjctb_xxp', 'circle', 3);
    const override = { items: { '08H213': { shape: 'pin' as const, size: 'L' as const, strokeWidth: 2 } } };
    const markOf = pointMarkOf(school, 12, override);

    expect(markOf?.({ cc: '08H213' })).toStrictEqual({ shape: 'pin', iconSize: 1.6, strokeWidth: 2 });
    expect(markOf?.({ cc: '08H212' })).toStrictEqual({ shape: 'circle', iconSize: 1, strokeWidth: 1 });
    expect(markOf?.({ cc: '不认识' })).toStrictEqual({ shape: 'circle', iconSize: 1, strokeWidth: 1 });
    expect(markOf?.({})).toStrictEqual({ shape: 'circle', iconSize: 1, strokeWidth: 1 });
    // 统一样式时每个要素一样；级别在断点之间按图层的曲线插值
    const uniform = pointMarkOf(school, 9, { mode: 'uniform', uniform: { shape: 'star' } });
    expect(uniform?.({ cc: '08H213' })).toStrictEqual({ shape: 'star', iconSize: 0.75, strokeWidth: 1 });
    expect(pointMarkOf(resource('bgdc_dltb', 'fill'), 12)).toBeNull();
  });

  it('覆盖叠加到默认符号上（ADR 0044）：线宽、线型、颜色都换成覆盖的值', () => {
    const line = resource('bgdc_cjdcqjx', 'line', 2);

    const uniform = { width: 'L', dash: 'dashed', color: 'rgba(0, 0, 0, 1)' } as const;
    expect(mainLayer(line, undefined, { uniform })).toMatchObject({
      paint: { 'line-color': 'rgba(0, 0, 0, 1)', 'line-width': sizeCurve('line', 'L'), 'line-dasharray': [3, 2] }
    });
    expect(defaultSymbol(line)).toStrictEqual({ geometry: 'line', color: RESOURCE_PALETTE[2], width: 'M', dash: 'solid' });
  });

  it('面的默认符号（ADR 0045、0046）：均匀填充、1 像素实线描边；统一样式的纹理颜色是不透明的配色板颜色，分类样式是取值的颜色加深', () => {
    const pond = resource('szy_kt', 'fill', 1);

    expect(defaultSymbol(pond)).toStrictEqual({
      geometry: 'fill',
      fillColor: 'rgba(22,179,179,0.35)',
      fillStyle: 'solid',
      patternColor: RESOURCE_PALETTE[1],
      outlineColor: RESOURCE_PALETTE[1],
      outlineWidth: 'M',
      outlineDash: 'solid'
    });
    expect(classDefaultSymbol(pond, { key: '0101', label: '水田', color: '#F8D072' })).toStrictEqual({
      geometry: 'fill',
      fillColor: '#F8D072',
      fillStyle: 'solid',
      patternColor: 'rgba(141,119,69,1)',
      outlineColor: '#F8D072',
      outlineWidth: 'M',
      outlineDash: 'solid'
    });
  });

  it('按属性配色的资源：分类样式用各取值的覆盖、不受统一样式的覆盖影响；选了统一样式时用统一样式', () => {
    const hydl = resource('csxhjctb_hydl', 'line', 2);
    const items = { 水渠: { width: 'XL' } } as const;
    const uniform = { color: 'rgba(0, 0, 0, 1)' };
    const override = { uniform, items };

    const classified = mainLayer(hydl, undefined, { ...override, mode: 'classified' });
    expect(classified).toStrictEqual(mainLayer(hydl, undefined, { items }));
    const width = classified.type === 'line' ? classified.paint['line-width'] : undefined;
    expect(paintValueOf('line', 'line-width', width, { ccn: '水渠' }, 14)).toBe(sizePixels('line', 'XL'));
    expect(paintValueOf('line', 'line-width', width, { ccn: '河流' }, 14)).toBe(sizePixels('line', 'M'));

    expect(mainLayer(hydl, undefined, { ...override, mode: 'uniform' })).toStrictEqual(
      mainOf({ geometry: 'line', color: 'rgba(0, 0, 0, 1)', width: 'M', dash: 'solid' })
    );
  });

  it('没选过方式时：调过统一样式的资源按统一样式，否则按分类样式（ADR 0123 第 3 节）', () => {
    const style = resourceStyle('csxhjctb_xxa');
    const uniform = { fillColor: 'rgba(0, 0, 0, 1)' };

    expect(symbolModeOf(style)).toBe('classified');
    expect(symbolModeOf(style, { items: { '08H211': uniform } })).toBe('classified');
    expect(symbolModeOf(style, { uniform })).toBe('uniform');
    expect(symbolModeOf(style, { uniform, mode: 'classified' })).toBe('classified');
    expect(symbolModeOf(style, { mode: 'uniform' })).toBe('uniform');
    // 不按属性配色的资源只有统一样式
    expect(symbolModeOf(resourceStyle('csxhjctb_tyhda'), { mode: 'classified' })).toBe('uniform');
  });

  it('发布的默认符号（ADR 0154）：叠加在算出的默认符号上，决定没调过时的样式方式，用户的覆盖再叠加在上面', () => {
    const hydl = resource('csxhjctb_hydl', 'line', 2);
    const black = 'rgba(0, 0, 0, 1)';
    const symbols = { mode: 'uniform', uniform: { color: black } } as const;
    const style = { ...resourceStyle('csxhjctb_hydl'), symbols };

    expect(symbolModeOf(style)).toBe('uniform');
    expect(mainLayer(hydl, style)).toStrictEqual(mainOf({ geometry: 'line', color: black, width: 'M', dash: 'solid' }));
    expect(mainLayer(hydl, style, { uniform: { width: 'L' } })).toStrictEqual(
      mainOf({ geometry: 'line', color: black, width: 'L', dash: 'solid' })
    );
    // 用户只调过取值时仍按分类样式
    const classified = mainLayer(hydl, style, { items: { 水渠: { width: 'XL' } } });
    const width = classified.type === 'line' ? classified.paint['line-width'] : undefined;
    expect(paintValueOf('line', 'line-width', width, { ccn: '水渠' }, 14)).toBe(sizePixels('line', 'XL'));
  });
  it('各种组合放进样式都能通过 MapLibre 的校验', () => {
    const resources = [
      resource('szy_kt', 'fill'),
      resource('bgdc_dltb', 'fill'),
      resource('bgdc_dltb_czc', 'fill'),
      resource('bgdc_czcdyd', 'fill'),
      resource('bgdc_cjdcqjx', 'line'),
      resource('csxhjctb_hydl', 'line'),
      resource('csxhjctb_lvll', 'line'),
      resource('csxhjctb_tyhdp', 'circle')
    ];
    const style: StyleSpecification = {
      version: 8,
      sources: { tiles: { type: 'vector', tiles: ['https://example.test/{z}/{x}/{y}.pbf'] } },
      layers: resources.map(item =>
        Object.assign({ id: item.code, source: 'tiles', 'source-layer': item.code }, mainLayer(item))
      )
    };

    expect(validateStyleMin(style)).toStrictEqual([]);
  });
});

// 主图层的填充色在一个要素上求出的颜色
const fillColorOf = (layer: ReturnType<typeof mainLayer>, properties: Record<string, string>) =>
  layer?.type === 'fill' ? colorOf(layer.paint['fill-color'], properties) : undefined;

// 过滤登记里一个属性的字段：图例按它淡显，取值要和专题的取值一样
type FieldOf = (property: string) => { readonly values: readonly string[]; readonly separator?: string } | undefined;

// 测试的登记换掉另外的专题
const broken = (...others: ResourceTheme[]): ResourceStyle => ({ ...THEMED_STYLE, themes: { label: '类型', others } });

// 一个资源登记的专题哪里不合要求：id 是存储的键（小写字母开头，不会和界面上基本专题的写法重名），id、名称不重复；
// 规则能被 MapLibre 解析，取值、名称、颜色不重复；摘要是规则里的取值；有同属性的单值过滤字段时取值一样
function themeProblems(code: string, style: ResourceStyle, propertyField: FieldOf): string[] {
  const { themes } = style;
  if (!themes) {
    return [];
  }
  const problems: string[] = [];
  if (!style.color) {
    problems.push(`${code}：没有基本专题的配色规则`);
  }
  const ids = themes.others.map(theme => theme.id);
  problems.push(...ids.filter((id, index) => ids.indexOf(id) !== index).map(id => `${code}：专题 ${id} 重复`));
  problems.push(...ids.filter(id => !/^[a-z][a-z0-9-]*$/.test(id)).map(id => `${code}：专题 id ${id} 不合要求`));
  const labels = [themes.label, ...themes.others.map(theme => theme.label)];
  problems.push(
    ...labels.filter((label, index) => labels.indexOf(label) !== index).map(label => `${code}：专题名称 ${label} 重复`)
  );
  for (const { id, color: rule, summary } of themes.others) {
    if (!parsesAsColor(colorExpression(rule))) {
      problems.push(`${code}.${id}：规则解析不了`);
    }
    if (rule.kind !== 'values') {
      continue;
    }
    const keys = rule.entries.map(item => item.value);
    const names = rule.entries.map(item => item.label);
    if ([keys, names, rule.entries.map(item => item.color)].some(repeated)) {
      problems.push(`${code}.${id}：取值、名称或颜色重复`);
    }
    problems.push(
      ...(summary ?? []).filter(key => !keys.includes(key)).map(key => `${code}.${id}：摘要的取值 ${key} 不合要求`)
    );
    const field = propertyField(rule.property);
    if (field && field.separator === undefined && field.values.join('|') !== keys.join('|')) {
      problems.push(`${code}.${id}：和过滤字段 ${rule.property} 的取值不同`);
    }
  }
  return problems;
}

describe('专题', () => {
  const BLUE = 'rgba(0, 0, 255, 1)';
  const fill = resource(THEMED_CODE, 'fill', 1);
  const point = resource(THEMED_CODE, 'circle', 1);

  it('能选的专题：基本专题在前，名称是登记的；没登记专题、不按属性配色的资源没有', () => {
    expect(themeChoices(THEMED_STYLE)).toStrictEqual([
      { id: undefined, label: '类型' },
      { id: 'stage', label: '阶段' },
      { id: 'tag', label: '标签' }
    ]);
    expect(themeChoices(resourceStyle('csxhjctb_hydl'))).toStrictEqual([]);
    expect(themeChoices({ themes: THEMED_STYLE.themes })).toStrictEqual([]);
  });

  it('只给基本专题起名（没有别的专题）时没有能选的专题，不出专题标签；当前专题总是基本专题', () => {
    expect(themeChoices(NAMED_STYLE)).toStrictEqual([]);
    expect(activeTheme(NAMED_STYLE, { theme: 'stage' })).toBeUndefined();
    expect(themeProblems('x', NAMED_STYLE, () => undefined)).toStrictEqual([]);
  });

  it('当前专题：选的、登记里也有的；没选、登记里没有的是基本专题', () => {
    expect(activeTheme(THEMED_STYLE, { theme: 'stage' })).toBe('stage');
    expect(activeTheme(THEMED_STYLE, { theme: 'gone' })).toBeUndefined();
    expect(activeTheme(THEMED_STYLE)).toBeUndefined();
    expect(themeStyle(THEMED_STYLE, undefined)).toBe(THEMED_STYLE);
    expect(themeStyle(THEMED_STYLE, 'gone')).toBeNull();
    expect(themeStyle(THEMED_STYLE, 'stage')?.color).toBe(THEMED_STYLE.themes?.others[0]?.color);
  });

  it('基本专题时原样返回；投影的结果再投影不变', () => {
    const override = { items: { a: { fillColor: BLUE } } };
    expect(themed(THEMED_STYLE, override)).toStrictEqual({ style: THEMED_STYLE, override });
    expect(themed(THEMED_STYLE, { theme: 'gone' }).style).toBe(THEMED_STYLE);

    const once = themed(THEMED_STYLE, { theme: 'stage', themes: { stage: { items: { 传统: { fillColor: BLUE } } } } });
    expect(themed(once.style, once.override)).toStrictEqual(once);
  });

  it('换到专题：规则、摘要、发布默认和覆盖的取值换成这个专题的，基本专题的取值不参与', () => {
    const symbols = {
      items: { a: { fillColor: BLUE } },
      themes: { stage: { items: { 新兴: { outlineWidth: 'L' as const } } } }
    };
    const override = {
      items: { a: { fillColor: 'rgba(0, 0, 0, 1)' } },
      theme: 'stage',
      themes: { stage: { items: { 传统: { fillColor: BLUE } } } }
    };
    const { style, override: projected } = themed({ ...THEMED_STYLE, symbols }, override);

    expect(style.color).toBe(THEMED_STYLE.themes?.others[0]?.color);
    expect(style.summary).toStrictEqual(['未来', '传统']);
    expect(style.themes).toBeUndefined();
    expect(style.symbols?.items).toStrictEqual({ 新兴: { outlineWidth: 'L' } });
    expect(projected).toMatchObject({ mode: 'classified', items: { 传统: { fillColor: BLUE } } });
    expect(projected?.theme).toBeUndefined();
    expect(projected?.themes).toBeUndefined();
  });

  it('覆盖和发布默认里专题以外的字段（标注、统一样式、叠加项）原样保留，以后加的字段也不会在投影时丢掉', () => {
    const later = { vacant: { outline: { outlineColor: BLUE } } };
    const override = { theme: 'stage', label: { size: 16 }, uniform: { fillColor: BLUE }, overlays: later } as const;
    const symbols = { uniform: { outlineWidth: 'L' }, overlays: later } as const;
    const { style, override: projected } = themed({ ...THEMED_STYLE, symbols }, override);

    expect(projected).toMatchObject({ label: { size: 16 }, uniform: { fillColor: BLUE }, overlays: later });
    expect(style.symbols).toMatchObject({ uniform: { outlineWidth: 'L' }, overlays: later });
  });

  it('样式方式是整层的：基本专题只因调过取值才是按类别配色时，换到别的专题仍按类别配色', () => {
    // 发布的默认是统一配色，用户只调过基本专题的一类
    const style = { ...THEMED_STYLE, symbols: { mode: 'uniform' as const } };
    const override = { items: { a: { fillColor: BLUE } }, theme: 'stage' };

    expect(symbolModeOf(style, override)).toBe('classified');
    expect(fillColorOf(mainLayer(fill, style, override), { stage: '新兴' })).toBe(color('#E07B39'));
    // 什么都没调过时是发布默认的统一配色，换了专题也一样
    expect(fillColorOf(mainLayer(fill, style, { theme: 'stage' }), { stage: '新兴' })).toBe(
      color('rgba(22,179,179,0.35)')
    );
  });

  it('图层按专题的属性上色，发布默认和用户覆盖里这个专题的取值叠加在上面；兜底是专题的兜底色', () => {
    const style = { ...THEMED_STYLE, symbols: { themes: { stage: { items: { 未来: { fillColor: BLUE } } } } } };
    const override = { theme: 'stage', themes: { stage: { items: { 新兴: { fillColor: '#000' } } } } };
    const layer = mainLayer(fill, style, override);

    expect(fillColorOf(layer, { stage: '传统', kind: 'b' })).toBe(color('#2278BE'));
    expect(fillColorOf(layer, { stage: '新兴' })).toBe(color('#000'));
    expect(fillColorOf(layer, { stage: '未来' })).toBe(color(BLUE));
    expect(fillColorOf(layer, { kind: 'a' })).toBe(color('#777777'));
    // 基本专题照旧按 kind
    expect(fillColorOf(mainLayer(fill, style), { kind: 'a', stage: '传统' })).toBe(color('#D9433F'));
  });

  it('点：取值的键、画出的样子、标注让开的点、高亮都按当前专题', () => {
    const override = { theme: 'stage', themes: { stage: { items: { 未来: { shape: 'star' as const } } } } };

    expect(classKeyOf(point, 12, override, THEMED_STYLE)?.({ stage: '未来', kind: 'a' })).toBe('未来');
    expect(classKeyOf(point, 12, { theme: 'stage' }, THEMED_STYLE)?.({ kind: 'a' })).toBe(OTHER_ITEM);
    expect(classKeyOf(point, 12, undefined, THEMED_STYLE)?.({ stage: '未来', kind: 'a' })).toBe('a');
    expect(pointMarkOf(point, 12, override, THEMED_STYLE)?.({ stage: '未来' })).toMatchObject({ shape: 'star' });
    expect(pointMarkOf(point, 12, undefined, THEMED_STYLE)?.({ stage: '未来' })).toMatchObject({ shape: 'circle' });
    // 三个阶段加兜底
    expect(pointLooks(point, override, THEMED_STYLE).map(look => look.shape)).toStrictEqual([
      'circle',
      'circle',
      'star',
      'circle'
    ]);
    const layout = resourceHighlightStyle(point, '#f5222d', override, THEMED_STYLE)?.layout;
    const image = (stage: string) => String(paintValueOf('symbol', 'icon-image', layout?.['icon-image'], { stage }));
    expect([image('未来'), image('传统')]).toStrictEqual(['resources-shape-star', 'resources-shape-circle']);
  });

  it('登记的检查能查出不合要求的专题', () => {
    const [stage] = THEMED_STYLE.themes?.others ?? [];
    if (!stage || stage.color.kind !== 'values') {
      throw new Error('测试的专题登记少了');
    }
    const sameColor = { ...stage.color, entries: stage.color.entries.map(entry => ({ ...entry, color: '#000000' })) };

    expect(themeProblems('x', THEMED_STYLE, () => undefined)).toStrictEqual([]);
    expect(themeProblems('x', broken(stage, stage), () => undefined)).toContain('x：专题 stage 重复');
    expect(themeProblems('x', broken({ ...stage, id: '$base' }), () => undefined)).toContain('x：专题 id $base 不合要求');
    expect(themeProblems('x', broken({ ...stage, label: '类型' }), () => undefined)).toContain('x：专题名称 类型 重复');
    expect(themeProblems('x', broken({ ...stage, color: sameColor }), () => undefined)).toContain(
      'x.stage：取值、名称或颜色重复'
    );
    expect(themeProblems('x', broken({ ...stage, summary: ['$other'] }), () => undefined)).toContain(
      'x.stage：摘要的取值 $other 不合要求'
    );
    expect(themeProblems('x', { themes: THEMED_STYLE.themes }, () => undefined)).toContain('x：没有基本专题的配色规则');
    const field = { property: 'stage', values: ['传统', '新兴'] };
    expect(themeProblems('x', THEMED_STYLE, property => (property === 'stage' ? field : undefined))).toContain(
      'x.stage：和过滤字段 stage 的取值不同'
    );
  });

  it('登记的专题都合要求：id、名称不重复，规则能被 MapLibre 解析、取值和颜色不重复，摘要是实际有的取值，和同属性的过滤字段取值相同', () => {
    const problems = RULE_CODES.flatMap(code =>
      themeProblems(code, resourceStyle(code), property => registeredFieldOf(code, property))
    );
    expect(problems).toStrictEqual([]);
  });

  it('专题的图层能通过 MapLibre 的校验', () => {
    const layers = [fill, point].map(item => {
      const layer = mainLayer(item, THEMED_STYLE, { theme: 'stage' });
      return Object.assign({ id: item.geometry, source: 'tiles', 'source-layer': item.code }, layer);
    });
    const style: StyleSpecification = {
      version: 8,
      sources: { tiles: { type: 'vector', tiles: ['https://example.test/{z}/{x}/{y}.pbf'] } },
      layers
    };

    expect(validateStyleMin(style)).toStrictEqual([]);
  });
});

// 重复出现的项（第二次起）
const repeatedItems = <T>(items: readonly T[]) => items.filter((item, index) => items.indexOf(item) !== index);

// 一条分档配色的规则哪里不合要求：档的下限同过滤的分档字段（bandProblems）；名称（含兜底）不重复，颜色（含兜底）能解析、
// 不重复（写法不同、颜色相同也算）；属性没有另外登记分档的过滤字段（分类字段已经按这些档过滤，两套档会对不上）
function rangeRuleProblems(where: string, rule: ColorRule, rangeFieldOn: (property: string) => unknown): string[] {
  if (rule.kind !== 'ranges') {
    return [];
  }
  const items = classItems(rule);
  const parsed = items.map(item => Color.parse(item.color));
  const normalized = parsed.map(value => String(value));
  const problems = [
    ...bandProblems(where, rule.bands),
    ...repeatedItems(items.map(item => item.label)).map(label => `${where}：名称 ${label} 重复`),
    ...items.filter((_, index) => parsed[index] === undefined).map(item => `${where}：颜色 ${item.color} 解析不了`),
    ...items
      .filter((_, index) => parsed[index] !== undefined && normalized.indexOf(normalized[index]) !== index)
      .map(item => `${where}：颜色 ${item.color} 重复`)
  ];
  if (rangeFieldOn(rule.property)) {
    problems.push(`${where}：${rule.property} 另外登记了分档的过滤字段`);
  }
  return problems;
}

// 资源的配色规则：基本专题按 code，别的专题按 code.专题
function rulesOf(code: string, style: ResourceStyle): (readonly [string, ColorRule])[] {
  const base = style.color ? [[code, style.color] as const] : [];
  return [...base, ...(style.themes?.others ?? []).map(theme => [`${code}.${theme.id}`, theme.color] as const)];
}

// 没有登记分档的过滤字段；score 登记了分档的过滤字段
const noRangeField = () => undefined;
const scoreRangeField = (property: string) => (property === 'score' ? {} : undefined);

// 一条规则的问题，写在 x 下面
const rangeCheck = (rule: ColorRule, rangeFieldOn: (property: string) => unknown = noRangeField) =>
  rangeRuleProblems('x', rule, rangeFieldOn);

describe('按数值分档配色', () => {
  const fill = resource(RANGED_CODE, 'fill', 1);
  const BANDS = [
    { label: '低', color: '#C8E6C9' },
    { min: 5, label: '中', color: '#81C784' },
    { min: 20, label: '高', color: '#1B5E20' }
  ];

  it('rangeRule 给出分档规则；测试的登记合要求', () => {
    expect(rangeRule('score', BANDS, '#BDBDBD')).toStrictEqual({
      kind: 'ranges',
      property: 'score',
      bands: BANDS,
      fallback: '#BDBDBD'
    });
    const problems = rulesOf(RANGED_CODE, RANGED_STYLE).flatMap(([where, rule]) =>
      rangeRuleProblems(where, rule, noRangeField)
    );
    expect(problems).toStrictEqual([]);
    expect(themeProblems(RANGED_CODE, RANGED_STYLE, () => undefined)).toStrictEqual([]);
  });

  it('登记检查查得出：档少于两档、下限不合要求，名称（含兜底）重复，颜色解析不了、重复（含兜底），属性另外登记了分档过滤', () => {
    const [low, middle, high] = BANDS;
    if (!low || !middle || !high) {
      throw new Error('测试的档少了');
    }

    expect(rangeCheck(rangeRule('score', [low], '#BDBDBD'))).toStrictEqual(['x：至少要两档']);
    expect(rangeCheck(rangeRule('score', [{ ...low, min: 0 }, middle, { ...high, min: 5 }], '#BDBDBD'))).toStrictEqual([
      'x：第一档不写下限',
      'x：第 3 档的下限 5 不大于上一档的 5'
    ]);
    expect(rangeCheck(rangeRule('score', [low, middle, { ...high, label: '没有值' }], '#BDBDBD'))).toStrictEqual([
      'x：名称 没有值 重复'
    ]);
    expect(rangeCheck(rangeRule('score', [low, { ...middle, color: '偏绿' }, high], 'rgb(27, 94, 32)'))).toStrictEqual([
      'x：颜色 偏绿 解析不了',
      'x：颜色 rgb(27, 94, 32) 重复'
    ]);
    expect(rangeCheck(rangeRule('score', BANDS, '#BDBDBD'), scoreRangeField)).toStrictEqual([
      'x：score 另外登记了分档的过滤字段'
    ]);
  });

  it('登记的分档配色都合要求（基本专题和别的专题）', () => {
    const problems = RULE_CODES.flatMap(code =>
      rulesOf(code, resourceStyle(code)).flatMap(([where, rule]) =>
        rangeRuleProblems(where, rule, property => rangeFieldOf(code, property))
      )
    );
    expect(problems).toStrictEqual([]);
  });

  it('图层按档上色，用户改的一档叠加上去；没有数值的用兜底色；别的专题按专题的属性分档', () => {
    const override = { items: { '60-': { fillColor: '#000000' } } };
    const layer = mainLayer(fill, RANGED_STYLE, override);

    expect(fillColorOf(layer, { score: '7' })).toBe(color('#81C784'));
    expect(fillColorOf(layer, { score: '60' })).toBe(color('#000000'));
    expect(fillColorOf(layer, { score: '' })).toBe(color('#BDBDBD'));
    expect(fillColorOf(mainLayer(fill, RANGED_STYLE, { theme: 'depth' }), { score: '7', depth: '3' })).toBe(
      color('#1565C0')
    );
  });

  it('取值的键按档（打印的图例、点选用），和图层同一个匹配结构；没有数值的是兜底，专题换成专题的档', () => {
    const keyOf = required(classKeyOf(fill, 12, undefined, RANGED_STYLE), '分档的取值的键');

    expect([keyOf({ score: 7 }), keyOf({ score: '60.0' }), keyOf({ score: null }), keyOf({})]).toStrictEqual([
      '5-20',
      '60-',
      OTHER_ITEM,
      OTHER_ITEM
    ]);
    expect(classKeyOf(fill, 12, { theme: 'depth' }, RANGED_STYLE)?.({ depth: 4, score: 7 })).toBe('3-');
  });

  it('一档用花纹、一档用虚线描边，点、线改了形状和线型时，全部图层仍能通过 MapLibre 的校验', () => {
    const override: ResourceSymbolOverride = {
      items: {
        '5-20': { fillStyle: 'diagonal', dash: 'dashed', shape: 'star' },
        '20-60': { outlineWidth: 'L', outlineDash: 'dashed', width: 'XL', size: 'L' },
        '60-': { fillColor: '#000000', color: '#000000' }
      }
    };
    const geometries: readonly ResourceGeometry[] = ['fill', 'line', 'circle'];
    const layers = geometries.flatMap(geometry =>
      resourceStyleLayers(resource(RANGED_CODE, geometry), RANGED_STYLE, override).parts.map(({ suffix, ...part }) =>
        Object.assign({ id: `${geometry}-${suffix ?? 'main'}`, source: 'tiles', 'source-layer': RANGED_CODE }, part)
      )
    );
    const style: StyleSpecification = {
      version: 8,
      sources: { tiles: { type: 'vector', tiles: ['https://example.test/{z}/{x}/{y}.pbf'] } },
      layers
    };

    expect(layers.map(layer => layer.id)).toEqual(
      expect.arrayContaining(['fill-pattern', 'fill-outline-dashed', 'line-dashed', 'circle-main'])
    );
    expect(validateStyleMin(style)).toStrictEqual([]);
  });
});

// 产业面一个专题里各类的颜色，不含兜底
function industryColors(theme: string | undefined): string[] {
  const rule = themeStyle(resourceStyle('csxhjctb_cya'), theme)?.color;
  return rule?.kind === 'values' ? rule.entries.map(item => item.color) : [];
}

describe('产业面、产业点的专题', () => {
  it('基本专题叫空间类型（cc），另有产业阶段（stage）', () => {
    for (const code of ['csxhjctb_cya', 'csxhjctb_cyp']) {
      expect(themeChoices(resourceStyle(code))).toStrictEqual([
        { id: undefined, label: '空间类型' },
        { id: 'stage', label: '产业阶段' }
      ]);
      const stage = themeStyle(resourceStyle(code), 'stage')?.color;
      expect(stage?.kind === 'values' ? [stage.property, stage.entries.map(item => item.value)] : null).toStrictEqual([
        'stage',
        ['传统产业', '战略性新兴产业', '未来产业']
      ]);
    }
  });

  it('产业阶段的颜色和空间类型的颜色不同：两个专题来回切换时不会把同色看成同一类（"其他"同是兜底的灰色）', () => {
    const space = new Set(industryColors(undefined).map(color));
    expect(industryColors('stage').filter(value => space.has(color(value)))).toStrictEqual([]);
  });

  it('产业面在产业阶段下按 stage 上色', () => {
    const layer = mainLayer(resource('csxhjctb_cya', 'fill'), resourceStyle('csxhjctb_cya'), { theme: 'stage' });

    expect(fillColorOf(layer, { cc: '060101', stage: '未来产业' })).toBe(color('#7A4FD0'));
    expect(fillColorOf(layer, { cc: '060101', stage: '传统产业' })).toBe(color('#6B7A8F'));
  });

  it('产业面在空间类型下按配色 PDF 上色', () => {
    const layer = mainLayer(resource('csxhjctb_cya', 'fill'), resourceStyle('csxhjctb_cya'));

    expect(fillColorOf(layer, { cc: '060101' })).toBe(color('#FFAA00'));
    expect(fillColorOf(layer, { cc: '050801' })).toBe(color('#A85C22'));
    expect(fillColorOf(layer, { cc: '08H228' })).toBe(color('#45C8C5'));
  });
});

const paintOf = (layers: ReturnType<typeof overlayStyleLayers>, suffix: string) =>
  layers.parts.find(part => part.suffix === suffix)?.paint;

describe('叠加项的发布默认', () => {
  const fill = resource('test_overlaid', 'fill');
  const published: ResourceStyle = {
    symbols: { overlays: { vacant: { outline: { outlineDash: 'solid' }, badge: { fillColor: '#0000FF' } } } }
  };

  it('地图上的叠加图层用发布默认，用户的改动再叠加在上面', () => {
    const shipped = overlayStyleLayers(fill, VACANT, undefined, published);
    expect(paintOf(shipped, 'overlay-vacant')).not.toHaveProperty('line-dasharray');
    expect(paintOf(shipped, 'overlay-vacant-badge')).toMatchObject({ 'icon-color': '#0000FF' });

    const changed = { overlays: { vacant: { outline: { outlineDash: 'dotted' } } } } as const;
    const user = overlayStyleLayers(fill, VACANT, changed, published);
    expect(paintOf(user, 'overlay-vacant')).toHaveProperty('line-dasharray');
    expect(paintOf(user, 'overlay-vacant-badge')).toMatchObject({ 'icon-color': '#0000FF' });
  });
});

// 选中高亮的填充色按要素求值
const iconColor = (style: ReturnType<typeof resourceHighlightStyle>, properties: Record<string, string>) =>
  String(paintValueOf('symbol', 'icon-color', style?.paint['icon-color'], properties));

// 改色的颜色，按登记的先后
const tintColors = (...args: Parameters<typeof pointTints>) => pointTints(...args).map(tint => tint.color);

describe('点的改色', () => {
  const school = resource('csxhjctb_xxp', 'circle', 3);
  const MARKED: ValueOverlay = {
    id: 'marked',
    label: '标记',
    property: 'mark',
    values: ['是'],
    outline: null,
    badge: null,
    tint: { color: '#000000' }
  };
  const overlaysOf = testOverlaysOf({ csxhjctb_xxp: [GREYED, MARKED], bgdc_dltb: [GREYED] });

  it('按登记的先后给出命中条件和颜色；发布默认叠在登记上，用户覆盖再叠上去，和样式方式无关；面、没登记改色的点为空', () => {
    expect(pointTints(school, undefined, undefined, overlaysOf)).toStrictEqual([
      { condition: overlayCondition(GREYED), color: '#9AA0A6' },
      { condition: overlayCondition(MARKED), color: '#000000' }
    ]);
    const published: ResourceStyle = {
      ...resourceStyle(school.code),
      symbols: { overlays: { greyed: { tint: { fillColor: '#808080' } } } }
    };
    expect(tintColors(school, undefined, published, overlaysOf)).toStrictEqual(['#808080', '#000000']);
    const override = { mode: 'uniform', overlays: { greyed: { tint: { fillColor: '#FF0000' } } } } as const;
    expect(tintColors(school, override, published, overlaysOf)).toStrictEqual(['#FF0000', '#000000']);
    // 别的部分记下的颜色不用在改色上
    const badgeOnly = { overlays: { greyed: { badge: { fillColor: '#FF0000' } } } };
    expect(tintColors(school, badgeOnly, undefined, overlaysOf)).toStrictEqual(['#9AA0A6', '#000000']);

    expect(pointTints(resource('bgdc_dltb', 'fill'), undefined, undefined, overlaysOf)).toStrictEqual([]);
    expect(pointTints(school, undefined, undefined, testOverlaysOf({ csxhjctb_xxp: [VACANT] }))).toStrictEqual([]);
  });

  it('选中高亮：命中改色的点仍是改过的颜色，描边换成高亮色', () => {
    const plain = resourceHighlightStyle(school, '#f5222d', undefined, undefined, testOverlaysOf({}));
    const highlight = resourceHighlightStyle(school, '#f5222d', undefined, undefined, overlaysOf);

    expect(iconColor(highlight, { cc: '08H213', status: '停用' })).toBe(color('#9AA0A6'));
    expect(iconColor(highlight, { cc: '08H213', mark: '是' })).toBe(color('#000000'));
    expect(iconColor(highlight, { cc: '08H213' })).toBe(iconColor(plain, { cc: '08H213' }));
    expect(highlight?.paint['icon-halo-color']).toBe('#f5222d');
    expect(highlight?.layout).toStrictEqual(plain?.layout);
    // 登记表里学校点没有叠加项，和不改色时一样；不传登记时接登记表，由 useResourceLayers.test 的点选和高亮测
    expect(resourceHighlightStyle(school, '#f5222d')).toStrictEqual(plain);
  });
});

// 点的小标在某一级的 icon-offset（屏幕像素要再乘 icon-size）
function badgeOffsetAt(layers: ReturnType<typeof overlayStyleLayers>, zoom: number): unknown {
  const part = layers.parts.find(item => item.suffix === 'overlay-starred-badge');
  return paintValueOf('symbol', 'icon-offset', part?.type === 'symbol' ? part.layout['icon-offset'] : null, {}, zoom);
}

// 点的小标的颜色
function iconColorOf(layers: ReturnType<typeof overlayStyleLayers>): unknown {
  const [part] = layers.parts;
  return part?.type === 'symbol' ? part.paint['icon-color'] : undefined;
}

// 点伸出 [side, -up] 时小标的 icon-offset：除以小标的 icon-size 1.25
const reachOffset = (looks: Parameters<typeof pointReach>[0], zoom: number): unknown[] => {
  const stop = required(pointReach(looks).find(item => item.zoom === zoom), `${zoom} 级的断点`);
  return [expect.closeTo(stop.side / 1.25, 3), expect.closeTo(-stop.up / 1.25, 3)];
};

describe('点的小标', () => {
  const school = resource('csxhjctb_xxp', 'circle', 3);
  const point = resource(THEMED_CODE, 'circle', 1);

  it('按画出的点让开：默认 M 档在 12 级是 [4, -4]，改大、换专题后各类的形状变了时跟着挪', () => {
    expect(badgeOffsetAt(overlayStyleLayers(school, STARRED), 12)).toStrictEqual([4, -4]);

    const large = { mode: 'uniform', uniform: { size: 'XL' } } as const;
    const enlarged = badgeOffsetAt(overlayStyleLayers(school, STARRED, large), 12);
    expect(enlarged).toStrictEqual(reachOffset([{ shape: 'circle', size: 'XL', strokeWidth: 1 }], 12));
    expect(enlarged).not.toStrictEqual([4, -4]);

    // 换到阶段专题、未来一类改成定位针：针头往上伸得更远
    const pinned = { theme: 'stage', themes: { stage: { items: { 未来: { shape: 'pin' as const } } } } };
    const onTheme = badgeOffsetAt(overlayStyleLayers(point, STARRED, pinned, THEMED_STYLE), 12);
    expect(onTheme).toStrictEqual(reachOffset(pointLooks(point, pinned, THEMED_STYLE), 12));
    expect(onTheme).not.toStrictEqual(badgeOffsetAt(overlayStyleLayers(point, STARRED, undefined, THEMED_STYLE), 12));
  });

  it('点选用的小标（pointMarkOf 的 overlay）：XL 在 16 级是半径 5 的星、白边 1，锚点在 [15.4, -15.4]；点本身照旧', () => {
    const overlaysOf = testOverlaysOf({ csxhjctb_xxp: [STARRED] });
    const large = { mode: 'uniform', uniform: { size: 'XL' } } as const;
    const markOf = pointMarkOf(school, 16, large, undefined, overlaysOf);

    expect(markOf?.({ cc: '08H213' }, 'starred')).toStrictEqual({
      shape: 'star',
      iconSize: 1.25,
      strokeWidth: 1,
      offset: [15.4, -15.4]
    });
    expect(markOf?.({ cc: '08H213' })).toStrictEqual({ shape: 'circle', iconSize: 3.6, strokeWidth: 1 });
    expect(markOf?.({ cc: '08H213' }, 'vacant')).toStrictEqual({ shape: 'circle', iconSize: 3.6, strokeWidth: 1 });
    // 没登记叠加项时也是点本身
    expect(pointMarkOf(school, 16, large)?.({ cc: '08H213' }, 'starred')).toStrictEqual(markOf?.({ cc: '08H213' }));
  });

  it('点选用的小标和小标图层画在同一处：锚点是取整级的 icon-offset 乘 icon-size，跟着改大、各类取最大', () => {
    const overlaysOf = testOverlaysOf({ csxhjctb_xxp: [STARRED] });
    const overrides: (ResourceSymbolOverride | undefined)[] = [
      undefined,
      { mode: 'uniform', uniform: { size: 'XL' } },
      { mode: 'uniform', uniform: { size: 20 } },
      // 只把一类改大：别的类的点的小标也按它让开
      { items: { '08H212': { size: 20 } } }
    ];
    for (const override of overrides) {
      for (const zoom of [9.5, 12, 13.5, 15.99, 16, 18]) {
        const offset = badgeOffsetAt(overlayStyleLayers(school, STARRED, override), Math.floor(zoom));
        const mark = pointMarkOf(school, zoom, override, undefined, overlaysOf)?.({ cc: '08H213' }, 'starred');
        expect(offset).toStrictEqual(mark?.offset?.map((value): unknown => expect.closeTo(value / 1.25, 2)));
      }
    }
  });

  it('小标的颜色：登记的，发布默认、用户覆盖依次叠上（叠加项的 badge 部分）', () => {
    const published: ResourceStyle = {
      ...resourceStyle(school.code),
      symbols: { overlays: { starred: { badge: { fillColor: '#808080' } } } }
    };

    expect(iconColorOf(overlayStyleLayers(school, STARRED))).toBe('#F2A900');
    expect(iconColorOf(overlayStyleLayers(school, STARRED, undefined, published))).toBe('#808080');
    const override = { overlays: { starred: { badge: { fillColor: '#FF00FF' } } } };
    expect(iconColorOf(overlayStyleLayers(school, STARRED, override, published))).toBe('#FF00FF');
  });
});

// 一个资源登记的拉伸哪里不合要求：字段是瓦片里的属性（小写），高度和层数不是同一个字段；层高是大于 0 的有限数；
// 不登记叠加项（地面上的描边、徽标没有深度测试，会整块盖在楼上）。是不是面由目录决定，登记表里查不到
function extrusionProblems(code: string, style: ResourceStyle, overlaysOf: ValueOverlaysOf): string[] {
  const { extrusion } = style;
  if (!extrusion) {
    return [];
  }
  const { height, floors, storey } = extrusion;
  const fields = floors === undefined ? [height] : [height, floors];
  const problems = fields
    .filter(field => !/^[a-z][a-z0-9_]*$/.test(field))
    .map(field => `${code}：拉伸的字段 ${field} 不是小写的属性名`);
  if (floors === height) {
    problems.push(`${code}：高度和层数是同一个字段`);
  }
  if (!(Number.isFinite(storey) && storey > 0)) {
    problems.push(`${code}：层高 ${storey} 要大于 0`);
  }
  if (overlaysOf(code).length > 0) {
    problems.push(`${code}：登记了拉伸，不能再登记叠加项`);
  }
  return problems;
}

// 测试的登记换掉拉伸
const spec = (extrusion: ResourceStyle['extrusion']): ResourceStyle => ({ ...EXTRUDED_STYLE, extrusion });

// 拉伸图层的一个 paint 属性在一个要素上求出的值；颜色统一成 Color 的字符串形式
function extrudedValue(layer: ReturnType<typeof mainLayer>, property: string, properties: Record<string, unknown>) {
  if (layer?.type !== 'fill-extrusion') {
    return undefined;
  }
  const paint: Readonly<Record<string, unknown>> = layer.paint;
  const value = paintValueOf('fill-extrusion', property, paint[property], properties, 16);
  return typeof value === 'number' ? value : String(value);
}

describe('三维拉伸', () => {
  const building = resource(EXTRUDED_CODE, 'fill', 2);

  it('extruded 时登记了拉伸的面只有一个同 ID 的 fill-extrusion 主图层：颜色按取值，高度按登记的字段；不传时照旧是平面', () => {
    const flat = resourceStyleLayers(building, EXTRUDED_STYLE);
    const extruded = resourceStyleLayers(building, EXTRUDED_STYLE, undefined, [], true);
    const [layer] = extruded.parts;

    expect(flat.parts.map(part => part.type)).toStrictEqual(['fill']);
    expect(extruded.parts.map(part => [part.type, part.suffix])).toStrictEqual([['fill-extrusion', undefined]]);
    expect(extrudedValue(layer, 'fill-extrusion-color', { kind: 'b' })).toBe(color(EXTRUDED_COLORS.b));
    expect(extrudedValue(layer, 'fill-extrusion-color', { kind: 'x' })).toBe(color(EXTRUDED_COLORS.other));
    expect(extrudedValue(layer, 'fill-extrusion-height', { top: '18.5', levels: 3 })).toBe(18.5);
    expect(extrudedValue(layer, 'fill-extrusion-height', { levels: 3 })).toBe(3 * EXTRUDED_STOREY);
    expect(extrudedValue(layer, 'fill-extrusion-base', {})).toBe(0);
  });

  it('统一样式：颜色是不透明的主色（统一样式的面默认 0.35 的填充，拉伸照样画成主色）', () => {
    const [layer] = resourceStyleLayers(building, EXTRUDED_STYLE, { mode: 'uniform' }, [], true).parts;

    expect(extrudedValue(layer, 'fill-extrusion-color', { kind: 'a' })).toBe(color(paletteColor(2)));
  });

  it('颜色跟着专题和用户改的颜色；改了花纹、描边也只有一个图层', () => {
    const withThemes: ResourceStyle = { ...THEMED_STYLE, extrusion: EXTRUDED_STYLE.extrusion };
    const emerging = { fillColor: 'rgba(0, 0, 255, 0.5)', fillStyle: 'cross', outlineWidth: 'XL' } as const;
    const override: ResourceSymbolOverride = { theme: 'stage', themes: { stage: { items: { 新兴: emerging } } } };
    const { parts } = resourceStyleLayers(resource(THEMED_CODE, 'fill'), withThemes, override, [], true);
    const [layer] = parts;

    expect(parts).toHaveLength(1);
    expect(extrudedValue(layer, 'fill-extrusion-color', { kind: 'a', stage: '新兴' })).toBe(color('#0000FF'));
    expect(extrudedValue(layer, 'fill-extrusion-color', { kind: 'a', stage: '传统' })).toBe(color('#2278BE'));
  });

  it('没登记拉伸的面、登记了拉伸的线和点：extruded 时照旧，不抛错', () => {
    const plain = resource(THEMED_CODE, 'fill');

    expect(resourceStyleLayers(plain, THEMED_STYLE, undefined, [], true)).toStrictEqual(
      resourceStyleLayers(plain, THEMED_STYLE)
    );
    for (const geometry of ['line', 'circle'] as const) {
      const other = resource(EXTRUDED_CODE, geometry);
      const extruded = () => resourceStyleLayers(other, EXTRUDED_STYLE, undefined, [], true);
      expect(extruded).not.toThrow();
      expect(extruded()).toStrictEqual(resourceStyleLayers(other, EXTRUDED_STYLE));
    }
  });

  it('登记的检查查得出：字段不是小写的属性名、高度和层数同字段、层高不大于 0、同时登记了叠加项', () => {
    const noOverlays = testOverlaysOf({});

    expect(extrusionProblems(EXTRUDED_CODE, EXTRUDED_STYLE, noOverlays)).toStrictEqual([]);
    expect(extrusionProblems('x', spec({ height: 'Top', floors: '层数', storey: 4 }), noOverlays)).toStrictEqual([
      'x：拉伸的字段 Top 不是小写的属性名',
      'x：拉伸的字段 层数 不是小写的属性名'
    ]);
    expect(extrusionProblems('x', spec({ height: 'top', floors: 'top', storey: 0 }), noOverlays)).toStrictEqual([
      'x：高度和层数是同一个字段',
      'x：层高 0 要大于 0'
    ]);
    expect(extrusionProblems('x', spec({ height: 'top', storey: Number.NaN }), noOverlays)).toStrictEqual([
      'x：层高 NaN 要大于 0'
    ]);
    expect(extrusionProblems('x', EXTRUDED_STYLE, testOverlaysOf({ x: [VACANT] }))).toStrictEqual([
      'x：登记了拉伸，不能再登记叠加项'
    ]);
  });

  it('登记的拉伸都合要求（登记表里的全部资源）', () => {
    const codes = registeredStyleCodes();
    const problems = codes.flatMap(code => extrusionProblems(code, resourceStyle(code), valueOverlaysOf));

    // 按属性配色的资源都要在 RULE_CODES 里，才经过上面的登记检查
    expect(codes.filter(code => resourceStyle(code).color).toSorted()).toStrictEqual(RULE_CODES.toSorted());
    expect(problems).toStrictEqual([]);
  });

  it('拉伸的图层能通过 MapLibre 的校验：按类别、统一样式，改了颜色、花纹、描边', () => {
    const overrides: readonly (ResourceSymbolOverride | undefined)[] = [
      undefined,
      { mode: 'uniform', uniform: { fillColor: 'rgba(0, 0, 0, 0)', fillStyle: 'none' } },
      { items: { a: { fillStyle: 'dot', outlineDash: 'dashed', outlineWidth: 'L' }, b: { fillColor: '#123456' } } }
    ];
    const layers = overrides.flatMap((override, index) =>
      resourceStyleLayers(building, EXTRUDED_STYLE, override, [], true).parts.map(part =>
        Object.assign({ id: `extruded-${index}`, source: 'tiles', 'source-layer': EXTRUDED_CODE }, part)
      )
    );
    const style: StyleSpecification = {
      version: 8,
      sources: { tiles: { type: 'vector', tiles: ['https://example.test/{z}/{x}/{y}.pbf'] } },
      layers
    };

    expect(layers).toHaveLength(3);
    expect(validateStyleMin(style)).toStrictEqual([]);
  });
});
