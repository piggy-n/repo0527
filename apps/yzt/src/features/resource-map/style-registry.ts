import { createExpression, type StylePropertySpecification } from '@maplibre/maplibre-gl-style-spec';
import type { ViewKind } from '@mx/map-core';
import type { Resource, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import {
  BASIN_TYPES,
  BOUNDARY_TYPES,
  CITY_ROAD_TYPES,
  COMMERCE_TYPES,
  CULTIVATED_LANDUSE,
  CULTURE_VENUE_TYPES,
  DEVELOPMENT_ZONE_TYPES,
  ENTERPRISE_INDUSTRIES,
  ENTERPRISE_INDUSTRY_FALLBACK,
  FARMLAND_GRADES,
  FOREST_TYPES,
  FUNERAL_TYPES,
  GRASSLAND_LANDUSE,
  HIGHWAY_EXIT_TYPES,
  HIGHWAY_TYPES,
  HOUSING_TYPES,
  INDUSTRY_SPACE_TYPES,
  INDUSTRY_STAGES,
  MEDICAL_TYPES,
  PARK_TYPES,
  PERMANENT_FARMLAND_TYPES,
  pickEntries,
  RAIL_STATION_TYPES,
  RAILWAY_TYPES,
  RAMP_TYPES,
  RED_LINE_TYPES,
  RESERVOIR_GRADES,
  RIVER_LEVELS,
  RURAL_ROAD_TYPES,
  SCHOOL_TYPES,
  SHELTER_TYPES,
  SOIL_TYPES,
  TRANSPORT_LAND_TYPES,
  TRANSPORT_STATION_TYPES,
  UNBUILT_LAND_TYPES,
  URBAN_RENEWAL_TYPES,
  URBAN_VILLAGE_TYPES,
  UTILITY_TYPES,
  WATER_TYPES,
  WELFARE_TYPES,
  WETLAND_LANDUSE
} from './class-dictionaries';
import {
  type ClassEntry,
  classExpression,
  type ClassItem,
  classItems,
  type ColorRule,
  OTHER_ITEM,
  type RangeColorBand,
  symbolClasses
} from './classification';
import { extrusionHeight, type ResourceExtrusion } from './extrusion';
import {
  codeDefaultLabel,
  type PointLook,
  pointReach,
  type PointReachStop,
  type ResourceLabel,
  resolveLabel
} from './labels';
import { LANDUSE_FALLBACK_COLOR } from './landuse';
import { paletteColor } from './palette';
import type { PointMark } from './point-shapes';
import shippedSymbols from './resource-symbol-defaults.json';
import {
  CODE_DEFAULT_MODE,
  fromStoredSymbols,
  layerMode,
  type OverlayPart,
  type ResourceSymbolOverride,
  storedSymbolsSchema,
  type SymbolMode
} from './resource-symbols';
import {
  classifiedLayers,
  darkenColor,
  extrudedLayers,
  extrudedSymbolLayers,
  pointIconSize,
  type PointTint,
  type ResourceLayerStyle,
  type ResourceStyleLayers,
  type ResourceSymbol,
  resolveSymbol,
  symbolLayers,
  withAlpha
} from './symbols';
import {
  overlayBaseSymbol,
  overlayCondition,
  overlayLayers,
  overlayPartOverride,
  pointBadgeMark,
  type ValueOverlay,
  valueOverlaysOf,
  type ValueOverlaysOf
} from './value-overlays';

// 样式登记表（ADR 0041 第 2 节）：接口只给 code、名称、几何类型和年份，渲染细节按 code 登记在这里；
// 只登记和默认值不同的部分。地图样式里的颜色是数据，不走 CSS 令牌

export interface ResourceStyle {
  readonly color?: ColorRule;
  /** 用这个属性作要素 ID，跨瓦片稳定，点选高亮用 */
  readonly promoteId?: string;
  readonly checked?: boolean;
  /**
   * 图例摘要画的代表取值（取值的键，ADR 0159）：按它们当前的符号画，用户改了颜色、形状会跟着变；
   * 不写时取前几个取值（不含兜底和历史地类）
   */
  readonly summary?: readonly string[];
  /** 发布的默认符号（ADR 0154）：叠加在算出的默认符号上，用户的覆盖再叠加在它上面 */
  readonly symbols?: ResourceSymbolOverride;
  /** 基本专题的名称和另外几套按属性配色（专题），用户在图例上切换；只在有 color 时登记 */
  readonly themes?: ResourceThemes;
  /**
   * 图例、样式设置、过滤不列兜底的"其他"和登记字段的"未列出的取值"（用户 2026-12-06，产业面、产业点先去掉）；
   * 地图照旧按兜底色画没对上字典的要素，按字段过滤时它们跟着不勾的取值一起不画。地类的"未匹配的地类"不受影响
   */
  readonly hideOther?: boolean;
  /** 三维里拉伸成立体：面资源的主图层换成同 ID 的 fill-extrusion，高度按登记的字段；不登记叠加项 */
  readonly extrusion?: ResourceExtrusion;
  /**
   * 样式方式按维度固定：二维统一样式、三维按类别（用户 2026-12-14，城区内房屋建筑面层），用户不能切换；
   * 拥有者 useResourceSymbols 按当前维度写进推导用的覆盖
   */
  readonly classifiedInScene?: boolean;
}

/** 资源的一个专题：另一套按属性配色。基本专题是 ResourceStyle.color */
export interface ResourceTheme {
  /** 符号覆盖里的键（theme、themes），登记后不改名、不复用 */
  readonly id: string;
  /** 图例上专题标签的名称 */
  readonly label: string;
  readonly color: ColorRule;
  /** 图例摘要的代表取值（ADR 0159），同 ResourceStyle.summary */
  readonly summary?: readonly string[];
}

/** 资源登记的专题 */
export interface ResourceThemes {
  /** 基本专题的名称，也是分类字段的叫法 */
  readonly label: string;
  /** 另外的专题，按界面上的先后；为空时只给基本专题起名，图例不出专题标签 */
  readonly others: readonly ResourceTheme[];
}

/** 图例上能选的一个专题；基本专题的 id 是 undefined */
export interface ThemeChoice {
  readonly id: string | undefined;
  readonly label: string;
}

// 按取值配色的规则：字段加字典（ADR 0123）
function valueRule(property: string, entries: readonly ClassEntry[], fallback = LANDUSE_FALLBACK_COLOR): ColorRule {
  return { kind: 'values', property, entries, fallback };
}

/** 按数值分档配色的规则：数值字段加各档（从低到高，至少两档），没有数值的用 fallback，叫"没有值" */
export function rangeRule(property: string, bands: readonly RangeColorBand[], fallback: string): ColorRule {
  return { kind: 'ranges', property, bands, fallback };
}

// 水域的兜底色和类别同是蓝色系
const WATER_FALLBACK = '#2F80ED';

// 产业面、产业点的专题（用户 2026-11-30 的字段表，叫法见 docs/config/resource-registry.md）：基本专题按空间类型（cc），
// 另有产业阶段（stage）；产业阶段的过滤字段在 filter-fields.ts 登记，图例按它淡显
function industryStyle(stages: readonly ClassEntry[]): ResourceStyle {
  return {
    color: valueRule('cc', INDUSTRY_SPACE_TYPES),
    themes: { label: '空间类型', others: [{ id: 'stage', label: '产业阶段', color: valueRule('stage', stages) }] },
    hideOther: true
  };
}
const INDUSTRY_STYLE = industryStyle(INDUSTRY_STAGES);

// 企业点的行业：只列各市实际有的（15.111 2026-12-15 全量）
const WUXI_INDUSTRIES = pickEntries(
  ENTERPRISE_INDUSTRIES,
  '农副食品加工业',
  '食品制造业',
  '酒、饮料和精制茶制造业',
  '纺织业',
  '纺织服装、服饰业',
  '皮革、毛皮、羽毛及其制品和制鞋业',
  '木材加工和木、竹、藤、棕、草制品业',
  '家具制造业',
  '造纸和纸制品业',
  '印刷和记录媒介复制业',
  '文教、工美、体育和娱乐用品制造业',
  '化学原料和化学制品制造业',
  '医药制造业',
  '化学纤维制造业',
  '橡胶和塑料制品业',
  '非金属矿物制品业',
  '黑色金属冶炼和压延加工业',
  '有色金属冶炼和压延加工业',
  '金属制品业',
  '通用设备制造业',
  '专用设备制造业',
  '汽车制造业',
  '铁路、船舶、航空航天和其他运输设备制造业',
  '电气机械和器材制造业',
  '计算机、通信和其他电子设备制造业',
  '仪器仪表制造业',
  '其他制造业',
  '金属制品、机械和设备修理业',
  '道路运输业',
  '航空运输业',
  '多式联运和运输代理业',
  '装卸搬运和仓储业',
  '研究和试验发展'
);
const SUQIAN_INDUSTRIES = pickEntries(
  ENTERPRISE_INDUSTRIES,
  '农副食品加工业',
  '食品制造业',
  '酒、饮料和精制茶制造业',
  '纺织业',
  '纺织服装、服饰业',
  '皮革、毛皮、羽毛及其制品和制鞋业',
  '木材加工和木、竹、藤、棕、草制品业',
  '家具制造业',
  '造纸和纸制品业',
  '印刷和记录媒介复制业',
  '文教、工美、体育和娱乐用品制造业',
  '化学原料和化学制品制造业',
  '医药制造业',
  '化学纤维制造业',
  '橡胶和塑料制品业',
  '非金属矿物制品业',
  '黑色金属冶炼和压延加工业',
  '有色金属冶炼和压延加工业',
  '金属制品业',
  '通用设备制造业',
  '专用设备制造业',
  '汽车制造业',
  '电气机械和器材制造业',
  '计算机、通信和其他电子设备制造业',
  '仪器仪表制造业',
  '其他制造业',
  '废弃资源综合利用业',
  '金属制品、机械和设备修理业',
  '道路运输业',
  '装卸搬运和仓储业',
  '软件和信息技术服务业',
  '专业技术服务业',
  '科技推广和应用服务业'
);

// 单体建筑（docs/modules/industry-space.md 决定 2、3）：地上层数四档照《产业空间与单体建筑配色》，高度专题四档用同一组冷灰蓝；
// 层数、高度 180 实测全有值，"没有值"的灰只是兜底
const BUILDING_NO_VALUE = '#BFBFBF';
const BUILDING_COLORS = ['#E2E8ED', '#B8C7D4', '#879CB0', '#556B80'] as const;
const BUILDING_HEIGHT_LABEL = '建筑高度';
const BUILDING_HEIGHT_COLOR = rangeRule(
  'height',
  [
    { label: '6 米以下', color: BUILDING_COLORS[0] },
    { min: 6, label: '6～12 米', color: BUILDING_COLORS[1] },
    { min: 12, label: '12～24 米', color: BUILDING_COLORS[2] },
    { min: 24, label: '24 米及以上', color: BUILDING_COLORS[3] }
  ],
  BUILDING_NO_VALUE
);
const BUILDING_THEMES: ResourceThemes = {
  label: '地上层数',
  others: [{ id: 'height', label: BUILDING_HEIGHT_LABEL, color: BUILDING_HEIGHT_COLOR }]
};
// 三维里按高度拉伸；没有高度时地上层数乘 3.5 米（180 的高度全有值，用不到）
const BUILDING_STYLE: ResourceStyle = {
  color: rangeRule(
    'dscs',
    [
      { label: '1 层', color: BUILDING_COLORS[0] },
      { min: 2, label: '2～3 层', color: BUILDING_COLORS[1] },
      { min: 4, label: '4～6 层', color: BUILDING_COLORS[2] },
      { min: 7, label: '7 层及以上', color: BUILDING_COLORS[3] }
    ],
    BUILDING_NO_VALUE
  ),
  themes: BUILDING_THEMES,
  extrusion: { height: 'height', floors: 'dscs', storey: 3.5 }
};
// 城区内房屋建筑面层：没有层数，三维里按单体建筑的高度四档配色、按高度拉伸；二维照旧一种颜色（用户 2026-12-14）
const URBAN_BUILDING_STYLE: ResourceStyle = {
  color: BUILDING_HEIGHT_COLOR,
  themes: { label: BUILDING_HEIGHT_LABEL, others: [] },
  extrusion: { height: 'height', storey: 3.5 },
  classifiedInScene: true
};

// 按属性配色：字段和取值来自探查（ADR 0123），点层比面层少的取值只列实际有的。
// 图例摘要的代表取值（summary，ADR 0159）：用户 2026-11-16 确认。地类按 2026-11-01 探查的抽样次数取最常见的、各大类一个，
// 颜色分不开的换掉（湿地的河流水面和内陆滩涂同是浅蓝，河流水面换成沼泽草地）；界线、道路取常见的几级，学校按中小学、幼托、
// 中职的先后；没写的取前几个取值
const RESOURCE_STYLES = new Map<string, ResourceStyle>([
  [
    'bgdc_dltb',
    { color: { kind: 'landuse-code' }, promoteId: 'bsm', checked: true, summary: ['0101', '0301', '0701', '1101'] }
  ],
  ['bgdc_dltb_czc', { color: { kind: 'landuse-name' }, summary: ['0102', '0307', '0702', '1107'] }],
  ['bgdc_czcdyd', { color: valueRule('czclx', URBAN_VILLAGE_TYPES), summary: ['201', '202', '203'] }],
  ['lcsh_sltb', { color: valueRule('lin_zhong', FOREST_TYPES) }],
  ['lcsh_cdtb', { color: { kind: 'landuse-code', only: GRASSLAND_LANDUSE }, summary: ['0404', '0301', '0102'] }],
  ['lcsh_sdtb', { color: { kind: 'landuse-code', only: WETLAND_LANDUSE }, summary: ['1106', '0402', '0301'] }],
  ['lcsh_hmtb', { color: valueRule('tu_rang_lx', SOIL_TYPES) }],
  ['csxhjctb_xxa', { color: valueRule('cc', SCHOOL_TYPES) }],
  [
    'csxhjctb_xxp',
    {
      color: valueRule('cc', pickEntries(SCHOOL_TYPES, '08H212', '08H213', '08H214', '08H215')),
      summary: ['08H213', '08H214', '08H212']
    }
  ],
  ['csxhjctb_yljga', { color: valueRule('cc', MEDICAL_TYPES) }],
  ['csxhjctb_yljgp', { color: valueRule('cc', MEDICAL_TYPES) }],
  ['csxhjctb_fljga', { color: valueRule('cc', WELFARE_TYPES) }],
  ['csxhjctb_fljgp', { color: valueRule('cc', WELFARE_TYPES) }],
  ['csxhjctb_gyssa', { color: valueRule('cc', UTILITY_TYPES) }],
  ['csxhjctb_gyssp', { color: valueRule('cc', pickEntries(UTILITY_TYPES, '080901', '080905')) }],
  ['csxhjctb_gyylda', { color: valueRule('cc', PARK_TYPES) }],
  ['csxhjctb_jtfwcza', { color: valueRule('cc', TRANSPORT_STATION_TYPES) }],
  ['csxhjctb_jtysyda', { color: valueRule('cc', TRANSPORT_LAND_TYPES) }],
  ['csxhjctb_jtysydp', { color: valueRule('type', RAIL_STATION_TYPES) }],
  ['csxhjctb_syfwya', { color: valueRule('cc', COMMERCE_TYPES) }],
  ['csxhjctb_syfwyp', { color: valueRule('cc', COMMERCE_TYPES) }],
  ['csxhjctb_czzza', { color: valueRule('cc', HOUSING_TYPES) }],
  ['csxhjctb_cya', INDUSTRY_STYLE],
  ['csxhjctb_cyp', INDUSTRY_STYLE],
  // 产业空间（试点）的产业面、产业点（2026-12-15 由分区县的合成）和单体建筑
  ['spec_cya', INDUSTRY_STYLE],
  ['spec_cyp', INDUSTRY_STYLE],
  ['csxhjctb_cqnfwjza', URBAN_BUILDING_STYLE],
  // 企业点按行业配色（15.111 2026-12-15 全量）：两市的行业还不在同一列，无锡按 hylb（全部对得上），宿迁按 lx（整个取值对得上的
  // 627 / 1,133 家，多个行业用"/"连的和写法不同的算其他）；摘要取企业多、色相不同的三个行业
  [
    'spec_sel_wx',
    {
      color: valueRule('hylb', WUXI_INDUSTRIES, ENTERPRISE_INDUSTRY_FALLBACK),
      themes: { label: '行业', others: [] },
      summary: ['通用设备制造业', '计算机、通信和其他电子设备制造业', '研究和试验发展']
    }
  ],
  [
    'spec_sel_sq',
    {
      color: valueRule('lx', SUQIAN_INDUSTRIES, ENTERPRISE_INDUSTRY_FALLBACK),
      themes: { label: '行业', others: [] },
      summary: ['金属制品业', '计算机、通信和其他电子设备制造业', '橡胶和塑料制品业']
    }
  ],
  ['spec_jza_sq', BUILDING_STYLE],
  ['spec_jza_wx', BUILDING_STYLE],
  ['csxhjctb_xzcsgxgzyda', { color: valueRule('type', URBAN_RENEWAL_TYPES) }],
  ['csxhjctb_yjbna', { color: valueRule('type', SHELTER_TYPES) }],
  ['csxhjctb_hydl', { color: valueRule('ccn', pickEntries(WATER_TYPES, '河流', '水渠'), WATER_FALLBACK) }],
  ['csxhjctb_hyda', { color: valueRule('ccn', WATER_TYPES, WATER_FALLBACK) }],
  ['csxhjctb_lvll', { color: valueRule('type', RURAL_ROAD_TYPES, '#A1887F') }],
  ['csxhjctb_lrdl', { color: valueRule('type', HIGHWAY_TYPES) }],
  ['csxhjctb_lctl', { color: valueRule('type', CITY_ROAD_TYPES), summary: ['主干路', '次干路', '支路'] }],
  ['csxhjctb_llkl', { color: valueRule('type', RAMP_TYPES) }],
  ['csxhjctb_llkp', { color: valueRule('type', HIGHWAY_EXIT_TYPES) }],
  ['csxhjctb_lrrl', { color: valueRule('type', RAILWAY_TYPES) }],
  ['gtkjgh_czkfbj', { color: valueRule('ghfqdm', DEVELOPMENT_ZONE_TYPES) }],
  ['gtkjgh_stbhhx', { color: valueRule('hxlx', RED_LINE_TYPES) }],
  ['gtkjgh_gdbhmb', { color: { kind: 'landuse-code', only: CULTIVATED_LANDUSE } }],
  ['gtkjgh_yjjbntbhtb', { color: { kind: 'landuse-code', only: CULTIVATED_LANDUSE } }],
  ['csxhjctb_wycga', { color: valueRule('type', CULTURE_VENUE_TYPES) }],
  ['csxhjctb_wycgp', { color: valueRule('type', CULTURE_VENUE_TYPES) }],
  ['csxhjctb_bzssa', { color: valueRule('type', FUNERAL_TYPES) }],
  ['szy_hl_fs', { color: valueRule('hldj', RIVER_LEVELS) }],
  ['szy_hl_ks', { color: valueRule('hldj', RIVER_LEVELS) }],
  ['szy_sk_fs', { color: valueRule('skdb', RESERVOIR_GRADES) }],
  ['szy_sk_ks', { color: valueRule('skdb', RESERVOIR_GRADES) }],
  ['szy_hp_fs', { color: valueRule('lymc', BASIN_TYPES) }],
  ['szy_hp_ks', { color: valueRule('lymc', BASIN_TYPES) }],
  ['szy_kt', { color: valueRule('lymc', BASIN_TYPES) }],
  ['bgdc_gddb', { color: valueRule('lyd', FARMLAND_GRADES) }],
  ['bgdc_pzwjstd', { color: valueRule('ywlx', UNBUILT_LAND_TYPES) }],
  ['bgdc_xzqjx', { color: valueRule('jxlx', BOUNDARY_TYPES), summary: ['640200', '650200', '660200'] }],
  ['bgdc_yjjbnttb', { color: valueRule('dlmc', PERMANENT_FARMLAND_TYPES), summary: ['水田', '水浇地', '旱地'] }],
  [
    'bgdc_cjdcqjx',
    {
      color: valueRule('jxlx', pickEntries(BOUNDARY_TYPES, '630200', '640200', '650200', '660200', '670500')),
      summary: ['650200', '660200', '670500']
    }
  ]
]);

// 发布的默认符号（ADR 0154）：格式和用户保存的覆盖相同，由 symbols:import 从某个用户调好的样式写入
const SHIPPED_SYMBOLS = fromStoredSymbols(storedSymbolsSchema.parse(shippedSymbols));

// 登记表加上发布的默认符号；只有发布的默认符号的资源（不按属性配色）也在这里
const STYLES: ReadonlyMap<string, ResourceStyle> = new Map(
  [...new Set([...RESOURCE_STYLES.keys(), ...SHIPPED_SYMBOLS.keys()])].map(code => {
    const symbols = SHIPPED_SYMBOLS.get(code);
    const style: ResourceStyle = { ...RESOURCE_STYLES.get(code), ...(symbols ? { symbols } : {}) };
    return [code, style];
  })
);

const NO_STYLE: ResourceStyle = {};

export function resourceStyle(code: string): ResourceStyle {
  return STYLES.get(code) ?? NO_STYLE;
}

/** 图例、样式设置、过滤列出的类别：登记了 hideOther 时去掉兜底的"其他"；地图的匹配仍用规则的全部取值 */
export function listedClassItems(style: ResourceStyle, rule: ColorRule): readonly ClassItem[] {
  const items = classItems(rule);
  return style.hideOther && rule.kind === 'values' ? items.filter(item => item.key !== OTHER_ITEM) : items;
}

/** 登记表里有样式的资源（含只有发布的默认符号的），登记检查用 */
export function registeredStyleCodes(): readonly string[] {
  return [...STYLES.keys()];
}

/** 新出现的资源的透明度：100%（ADR 0053 第 6 节；旧项目是 0.9）。已经存下的透明度保留原值 */
export const DEFAULT_OPACITY = 1;

/** 瓦片集名，也是瓦片地址的一段 */
export function tilesetOf(code: string, year: number): string {
  return `${code}_${year}`;
}

// 瓦片里的图层名默认等于瓦片集名；地类图斑（城镇村）的规范名称不带 bgdc_ 前缀（后端确认，2026-11-01 探查全部资源）
const SOURCE_LAYER_EXCEPTIONS = new Map([['bgdc_dltb_czc_2021', 'dltb_czc_2021']]);

export function sourceLayerOf(code: string, year: number): string {
  const tileset = tilesetOf(code, year);
  return SOURCE_LAYER_EXCEPTIONS.get(tileset) ?? tileset;
}


// 默认符号（ADR 0044 第 2 节、ADR 0045 第 1 节）：主色之外，线是实线、M 档，点是 M 档、白色 1 像素描边；
// 面是均匀填充，填充、花纹、描边同色，描边 1 像素实线
function colorSymbol(geometry: ResourceGeometry, color: string): ResourceSymbol {
  if (geometry === 'fill') {
    return {
      geometry: 'fill',
      fillColor: color,
      fillStyle: 'solid',
      patternColor: color,
      outlineColor: color,
      outlineWidth: 'M',
      outlineDash: 'solid'
    };
  }
  if (geometry === 'line') {
    return { geometry: 'line', color, width: 'M', dash: 'solid' };
  }
  return { geometry: 'circle', shape: 'circle', size: 'M', fillColor: color, strokeColor: '#FFFFFF', strokeWidth: 1 };
}

// 统一符号的面是 0.35 透明度的填充加同色描边
const FILL_ALPHA = 0.35;

/** 统一符号的默认值：颜色按资源在目录里的顺序从配色板取，再叠加发布的默认符号 */
export function defaultSymbol(resource: Resource, style: ResourceStyle = resourceStyle(resource.code)): ResourceSymbol {
  const color = paletteColor(resource.index);
  const symbol = colorSymbol(resource.geometry, color);
  const computed = symbol.geometry === 'fill' ? { ...symbol, fillColor: withAlpha(color, FILL_ALPHA) } : symbol;
  return resolveSymbol(computed, style.symbols?.uniform);
}

// 分类样式的纹理颜色是取值颜色加深（ADR 0046）：填充不透明，同色的花纹看不见
const CLASS_PATTERN_DARKEN = 0.4;

/** 分类样式里一个取值的默认值：取值的颜色作主色，面的纹理颜色加深，再叠加发布的默认符号 */
export function classDefaultSymbol(
  resource: Resource,
  item: ClassItem,
  style: ResourceStyle = resourceStyle(resource.code)
): ResourceSymbol {
  const symbol = colorSymbol(resource.geometry, item.color);
  const computed =
    symbol.geometry === 'fill' ? { ...symbol, patternColor: darkenColor(item.color, CLASS_PATTERN_DARKEN) } : symbol;
  return resolveSymbol(computed, style.symbols?.items?.[item.key]);
}

/** 统一样式叠加覆盖后的符号 */
export function uniformSymbol(
  resource: Resource,
  override?: ResourceSymbolOverride,
  style: ResourceStyle = resourceStyle(resource.code)
): ResourceSymbol {
  return resolveSymbol(defaultSymbol(resource, style), override?.uniform);
}

/** 分类样式里一个取值叠加覆盖后的符号 */
export function classSymbol(
  resource: Resource,
  item: ClassItem,
  override?: ResourceSymbolOverride,
  style: ResourceStyle = resourceStyle(resource.code)
): ResourceSymbol {
  return resolveSymbol(classDefaultSymbol(resource, item, style), override?.items?.[item.key]);
}

/** 用户没调过时的样式方式：发布的默认符号决定，没有时是分类样式（ADR 0154） */
export function defaultSymbolMode(style: ResourceStyle): SymbolMode {
  return layerMode(style.symbols, CODE_DEFAULT_MODE);
}

/**
 * 样式方式：不按属性配色的资源只有统一样式；用户没选过方式时，调过统一样式的按统一样式，只调过取值的按分类样式，
 * 都没调过时用默认的方式（ADR 0123 第 3 节、ADR 0154）
 */
export function symbolModeOf(style: ResourceStyle, override?: ResourceSymbolOverride): SymbolMode {
  if (!style.color) {
    return 'uniform';
  }
  return layerMode(override, defaultSymbolMode(style));
}

/** 样式方式按维度固定的资源（classifiedInScene）在这个维度的方式；别的资源由用户选，为 null */
export function fixedModeOf(style: ResourceStyle, dimension: ViewKind): SymbolMode | null {
  if (!style.classifiedInScene) {
    return null;
  }
  return dimension === '3d' ? 'classified' : 'uniform';
}

/** 图例上能选的专题：基本专题在前；没登记专题、只给基本专题起名、不按属性配色的资源为空（不出专题标签） */
export function themeChoices(style: ResourceStyle): readonly ThemeChoice[] {
  const { color, themes } = style;
  if (!color || !themes || themes.others.length === 0) {
    return [];
  }
  return [{ id: undefined, label: themes.label }, ...themes.others.map(({ id, label }) => ({ id, label }))];
}

// 登记里的专题；基本专题、没登记的专题为 null
function registeredTheme(style: ResourceStyle, id: string | undefined): ResourceTheme | null {
  if (id === undefined || !style.color) {
    return null;
  }
  return style.themes?.others.find(theme => theme.id === id) ?? null;
}

// 样式换到专题上：配色规则、摘要和发布默认的取值换成这个专题的，其余字段照旧
function styleOnTheme(style: ResourceStyle, theme: ResourceTheme): ResourceStyle {
  const { symbols } = style;
  const themeSymbols = symbols && {
    ...symbols,
    items: symbols.themes?.[theme.id]?.items,
    theme: undefined,
    themes: undefined
  };
  return { ...style, color: theme.color, summary: theme.summary, themes: undefined, symbols: themeSymbols };
}

/** 资源在某个专题上的样式；基本专题（undefined）是它本身，登记里没有的专题为 null */
export function themeStyle(style: ResourceStyle, theme: string | undefined): ResourceStyle | null {
  if (theme === undefined) {
    return style;
  }
  const registered = registeredTheme(style, theme);
  return registered && styleOnTheme(style, registered);
}

/** 覆盖选中、登记里也有的专题；基本专题（没选、选的已经不在登记里）为 undefined */
export function activeTheme(style: ResourceStyle, override?: ResourceSymbolOverride): string | undefined {
  return registeredTheme(style, override?.theme)?.id;
}

/** 投影后的样式和覆盖：交给只认基本专题的推导 */
export interface ThemedStyle {
  readonly style: ResourceStyle;
  readonly override: ResourceSymbolOverride | undefined;
}

/**
 * 按当前专题投影（推导的入口先调一次，下游只认基本专题）：样式换到专题上，覆盖的取值换成这个专题的取值。
 * 样式方式是整层的，按投影前的覆盖算好写死；只换 items、theme、themes 和样式方式，覆盖的其余字段原样保留。
 * 基本专题时原样返回，投影的结果再投影不变
 */
export function themed(style: ResourceStyle, override?: ResourceSymbolOverride): ThemedStyle {
  const theme = registeredTheme(style, override?.theme);
  if (!theme) {
    return { style, override };
  }
  const projected: ResourceSymbolOverride = {
    ...override,
    mode: symbolModeOf(style, override),
    items: override?.themes?.[theme.id]?.items,
    theme: undefined,
    themes: undefined
  };
  return { style: styleOnTheme(style, theme), override: projected };
}

/**
 * 资源的图层和样式图片（ADR 0044 第 4 节、ADR 0045 第 2 节）：统一样式是默认符号叠加覆盖；
 * 分类样式由各取值叠加覆盖后的符号组合，取值按当前专题。图例用同样的 uniformSymbol、classSymbol 得出预览。
 * 给了 tints 时点的填充按条件换色（叠加项的改色，pointTints）。extruded 时登记了拉伸的面只有一个同 ID 的 fill-extrusion
 * 主图层（extrudedLayers），颜色同样按样式方式、专题和覆盖
 */
export function resourceStyleLayers(
  resource: Resource,
  baseStyle: ResourceStyle = resourceStyle(resource.code),
  baseOverride?: ResourceSymbolOverride,
  tints: readonly PointTint[] = [],
  extruded = false
): ResourceStyleLayers {
  const { style, override } = themed(baseStyle, baseOverride);
  const rule = style.color;
  const height = extruded && resource.geometry === 'fill' && style.extrusion ? extrusionHeight(style.extrusion) : null;
  if (!rule || symbolModeOf(style, override) === 'uniform') {
    const symbol = uniformSymbol(resource, override, style);
    return height ? extrudedSymbolLayers(symbol, height) : symbolLayers(symbol, undefined, tints);
  }
  const symbolOf = (item: ClassItem) => classSymbol(resource, item, override, style);
  const classes = symbolClasses(rule);
  return height ? extrudedLayers(classes, symbolOf, height) : classifiedLayers(classes, symbolOf, undefined, tints);
}

/**
 * 叠加项一个部分的默认符号：登记给出的叠加发布的默认（style.symbols 的 overlays）；资源的几何不叠加、这个部分不画时为 null。
 * 覆盖里只用这个部分能调的字段
 */
export function overlayDefaultSymbol(
  resource: Resource,
  overlay: ValueOverlay,
  part: OverlayPart,
  style: ResourceStyle = resourceStyle(resource.code)
): ResourceSymbol | null {
  const base = overlayBaseSymbol(resource.geometry, overlay, part);
  return base && resolveSymbol(base, overlayPartOverride(part, style.symbols?.overlays?.[overlay.id]?.[part]));
}

/** 叠加项一个部分叠加用户覆盖后的符号；和样式方式、专题无关 */
export function overlaySymbol(
  resource: Resource,
  overlay: ValueOverlay,
  part: OverlayPart,
  override?: ResourceSymbolOverride,
  style: ResourceStyle = resourceStyle(resource.code)
): ResourceSymbol | null {
  const defaults = overlayDefaultSymbol(resource, overlay, part, style);
  return defaults && resolveSymbol(defaults, overlayPartOverride(part, override?.overlays?.[overlay.id]?.[part]));
}

/** 叠加项的图层和样式图片（value-overlays.ts），接在资源自己的图层后面；图例用同样的 overlaySymbol 得出预览 */
export function overlayStyleLayers(
  resource: Resource,
  overlay: ValueOverlay,
  override?: ResourceSymbolOverride,
  style: ResourceStyle = resourceStyle(resource.code)
): ResourceStyleLayers {
  const outline = overlaySymbol(resource, overlay, 'outline', override, style);
  const badge = overlaySymbol(resource, overlay, 'badge', override, style);
  // 点的小标按画出的点让开：各类的点伸出多远取最大，跟着当前专题和覆盖（同标注）
  const reach = resource.geometry === 'circle' ? pointReach(pointLooks(resource, override, style)) : [];
  return overlayLayers(resource.geometry, overlay, outline, badge, reach);
}

/**
 * 点资源的改色（叠加项的 tint），按登记的先后：命中的条件和叠加了发布的默认、用户覆盖（含预览）的颜色，和样式方式、专题无关。
 * 不是点资源、没有登记改色时为空
 */
export function pointTints(
  resource: Resource,
  override?: ResourceSymbolOverride,
  style: ResourceStyle = resourceStyle(resource.code),
  overlaysOf: ValueOverlaysOf = valueOverlaysOf
): PointTint[] {
  if (resource.geometry !== 'circle') {
    return [];
  }
  return overlaysOf(resource.code).flatMap(overlay => {
    const symbol = overlaySymbol(resource, overlay, 'tint', override, style);
    return symbol?.geometry === 'circle' ? [{ condition: overlayCondition(overlay), color: symbol.fillColor }] : [];
  });
}

/**
 * 点资源的选中高亮（ADR 0159）：和资源的点图层同样按要素的属性取形状、大小，描边换成高亮色、加宽；
 * 命中改色的点高亮时仍是改过的颜色。图片就是资源分组里的那几张。不是点资源时为 null
 */
export function resourceHighlightStyle(
  resource: Resource,
  color: string,
  baseOverride?: ResourceSymbolOverride,
  baseStyle: ResourceStyle = resourceStyle(resource.code),
  overlaysOf: ValueOverlaysOf = valueOverlaysOf
): Extract<ResourceLayerStyle, { type: 'symbol' }> | null {
  if (resource.geometry !== 'circle') {
    return null;
  }
  const { style, override } = themed(baseStyle, baseOverride);
  const rule = style.color;
  // 改色按投影前的覆盖和样式取：叠加项的覆盖、发布的默认在投影时原样保留
  const tints = pointTints(resource, baseOverride, baseStyle, overlaysOf);
  const { parts } =
    !rule || symbolModeOf(style, override) === 'uniform'
      ? symbolLayers(uniformSymbol(resource, override, style), color, tints)
      : classifiedLayers(symbolClasses(rule), item => classSymbol(resource, item, override, style), color, tints);
  const [part] = parts;
  return part?.type === 'symbol' ? { type: 'symbol', layout: part.layout, paint: part.paint } : null;
}

/** 默认标注（ADR 0160）：代码给出的默认叠加发布的默认；没有登记标注字段的资源为 null */
export function defaultLabel(
  resource: Resource,
  style: ResourceStyle = resourceStyle(resource.code)
): ResourceLabel | null {
  const defaults = codeDefaultLabel(resource);
  return defaults && resolveLabel(resource, defaults, style.symbols?.label);
}

/** 叠加用户覆盖后的标注；没有登记标注字段的资源为 null */
export function resourceLabel(
  resource: Resource,
  override?: ResourceSymbolOverride,
  style: ResourceStyle = resourceStyle(resource.code)
): ResourceLabel | null {
  const defaults = defaultLabel(resource, style);
  return defaults && resolveLabel(resource, defaults, override?.label);
}

/** 点资源画出的各种点（统一样式一种，分类样式每个取值一种），标注据此让开点；不是点资源时为空 */
export function pointLooks(
  resource: Resource,
  baseOverride?: ResourceSymbolOverride,
  baseStyle: ResourceStyle = resourceStyle(resource.code)
): PointLook[] {
  if (resource.geometry !== 'circle') {
    return [];
  }
  const { style, override } = themed(baseStyle, baseOverride);
  const rule = style.color;
  const symbols =
    !rule || symbolModeOf(style, override) === 'uniform'
      ? [uniformSymbol(resource, override, style)]
      : classItems(rule).map(item => classSymbol(resource, item, override, style));
  return symbols.flatMap(symbol =>
    symbol.geometry === 'circle' ? [{ shape: symbol.shape, size: symbol.size, strokeWidth: symbol.strokeWidth }] : []
  );
}

/** 按要素的属性给出它在地图上画出的样子；overlay 是查到它的小标图层的叠加项时，给出这一项画在它右上角的小标 */
export type PointMarkOf = (properties: Readonly<Record<string, unknown>>, overlay?: string | null) => PointMark;

// 取值的键按 MapLibre 的语义求值：和图层的 match 是同一个表达式（map.md：地图以外的求值一律用 style-spec）
const CLASS_KEY_SPEC = {
  type: 'string',
  'property-type': 'data-driven',
  expression: { interpolated: false, parameters: ['zoom', 'feature'] },
  transition: false
} as const satisfies StylePropertySpecification;

/**
 * 点资源的要素在这一级画出的样子（ADR 0159 第 3 节）：按属性找到它的取值和符号，给出形状、icon-size 和描边宽度，
 * 点选按到它的距离过滤和排序；icon-size 同图层的曲线。查到的是小标图层上的要素时给出那个小标（点在小标上按到小标的距离算，
 * 点改大以后小标离点远了也选得中）。不是点资源时为 null
 */
export function pointMarkOf(
  resource: Resource,
  zoom: number,
  baseOverride?: ResourceSymbolOverride,
  baseStyle: ResourceStyle = resourceStyle(resource.code),
  overlaysOf: ValueOverlaysOf = valueOverlaysOf
): PointMarkOf | null {
  if (resource.geometry !== 'circle') {
    return null;
  }
  const { style, override } = themed(baseStyle, baseOverride);
  const markOf = (symbol: ResourceSymbol): PointMark =>
    symbol.geometry === 'circle'
      ? { shape: symbol.shape, iconSize: pointIconSize(symbol.size, zoom), strokeWidth: symbol.strokeWidth }
      : { shape: 'circle', iconSize: 0, strokeWidth: 0 };
  const badges = pointBadgeMarks(resource, zoom, baseOverride, baseStyle, overlaysOf);
  const badgeOf = (overlay?: string | null) => (overlay ? badges.get(overlay) : undefined);
  const rule = style.color;
  if (!rule || symbolModeOf(style, override) === 'uniform') {
    const mark = markOf(uniformSymbol(resource, override, style));
    return (_, overlay) => badgeOf(overlay) ?? mark;
  }
  const items = classItems(rule);
  const marks = new Map(items.map(item => [item.key, markOf(classSymbol(resource, item, override, style))]));
  const fallback = marks.get(OTHER_ITEM) ?? markOf(uniformSymbol(resource, override, style));
  const keyOf = classKeyEvaluator(rule, zoom);
  return (properties, overlay) => badgeOf(overlay) ?? marks.get(keyOf(properties)) ?? fallback;
}

// 各叠加项的小标在这一级画出的样子，按叠加项的 id：同小标图层（overlayStyleLayers）。icon-offset 是 layout 属性，
// MapLibre 按瓦片的整数级求值，所以位置取这一级取整后的 reach
function pointBadgeMarks(
  resource: Resource,
  zoom: number,
  override: ResourceSymbolOverride | undefined,
  style: ResourceStyle,
  overlaysOf: ValueOverlaysOf
): ReadonlyMap<string, PointMark> {
  const overlays = overlaysOf(resource.code);
  if (overlays.length === 0) {
    return new Map();
  }
  const reach = reachAt(pointReach(pointLooks(resource, override, style)), Math.floor(zoom));
  return new Map(
    overlays.flatMap(overlay => {
      const mark = pointBadgeMark(overlaySymbol(resource, overlay, 'badge', override, style), reach);
      return mark ? [[overlay.id, mark] as const] : [];
    })
  );
}

// 按断点线性插值的 reach，断点以外取两端的值（同图层的 interpolate）
function reachAt(stops: readonly PointReachStop[], zoom: number): Pick<PointReachStop, 'side' | 'up'> {
  const upper = stops.findIndex(stop => stop.zoom >= zoom);
  const high = stops[upper === -1 ? stops.length - 1 : upper];
  const low = stops[Math.max(0, upper - 1)];
  if (!high || !low || upper <= 0) {
    return { side: high?.side ?? 0, up: high?.up ?? 0 };
  }
  const ratio = (zoom - low.zoom) / (high.zoom - low.zoom);
  return { side: low.side + (high.side - low.side) * ratio, up: low.up + (high.up - low.up) * ratio };
}

/** 按要素的属性给出它属于哪个取值（分类样式里取值的键） */
export type ClassKeyOf = (properties: Readonly<Record<string, unknown>>) => string;

// 取值的键：和图层的 match 是同一个表达式，按 MapLibre 的语义求值
function classKeyEvaluator(rule: ColorRule, zoom: number): ClassKeyOf {
  const parsed = createExpression(classExpression(rule, item => item.key), 'class-key', CLASS_KEY_SPEC);
  if (parsed.result !== 'success') {
    throw new Error(parsed.value.map(({ message }) => message).join('；'));
  }
  const expression = parsed.value;
  return properties => String(expression.evaluate({ zoom }, { type: 'Point', properties: { ...properties } }));
}

/**
 * 要素在地图上按哪个取值画（ADR 0174，打印的图例只列画面里出现的取值），取值按当前专题：资源没有分类、或者用统一样式时为 null。
 * 没对上任何取值的要素是兜底的键（OTHER_ITEM），同图层
 */
export function classKeyOf(
  resource: Resource,
  zoom: number,
  baseOverride?: ResourceSymbolOverride,
  baseStyle: ResourceStyle = resourceStyle(resource.code)
): ClassKeyOf | null {
  const { style, override } = themed(baseStyle, baseOverride);
  const rule = style.color;
  return rule && symbolModeOf(style, override) !== 'uniform' ? classKeyEvaluator(rule, zoom) : null;
}
