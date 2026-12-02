// @vitest-environment node
import { featureFilter, type LayerSpecification, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { StyleGroup } from '@mx/map-core';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceTreeCategory, ResourceTreeLayer } from './api';
import { buildCatalog } from './catalog';
import { OTHER_ITEM } from './classification';
import { type FeatureFilter, featurePasses, NO_FILTER } from './feature-filter';
import { CLASS_FIELD, filterFieldsOf, type FilterFieldsOf, registeredFilterField } from './filter-fields';
import {
  addedCodes,
  badgeKeyOf,
  batchYearOptions,
  EMPTY_RESOURCE_LAYERS,
  isDrawn,
  mergeDisplayState,
  isResourceBodyLayer,
  labelTargetOf,
  lowestLayerOf,
  overlayBadgeTargets,
  overlayIdOfLayer,
  resourceBadgeSourceId,
  type ResourceDisplay,
  type ResourceLayersState,
  resourceLabelsGroup,
  resourcesGroup,
  resourceSourceId,
  resourceTileBase,
  validateCatalog,
  withAdded,
  withMoved,
  withRemoved,
  withYearForAll
} from './resource-layers';
import { BLANK_PATTERN_IMAGE_ID, patternImageId, patternImages } from './fill-patterns';
import { type BadgeAnchors, NO_POINTS } from './overlay-badges';
import { resourceLabelLayer } from './labels';
import { POINT_SHAPE_NAMES, shapeImageId } from './point-shapes';
import type { ResourceSymbolOverride, SymbolOverrideOf } from './resource-symbols';
import { fromStoredResourceLayers } from './resource-layers-preference';
import { type ResourceStyle, resourceStyle } from './style-registry';
import { EXTRUDED_CODE } from './test-extrusion';
import { normalizeColor, paintValueOf } from './test-expression';
import { STATUS_CODE, STATUS_FIELD } from './test-filter-fields';
import { GREYED, STARRED, testOverlaysOf, VACANT } from './test-overlays';
import type { ValueOverlaysOf } from './value-overlays';

// 测试里登记的过滤字段：资源 test_tags 的 status 是单值字段，tags 是多值字段（几项用 / 连起来），staff 是数值分档
// （test-filter-fields.ts 的"人数"），别的资源照登记表
const TAGS = vi.hoisted(() => ({
  code: 'test_tags',
  fields: [
    { property: 'status', label: '状态', values: ['在用', '空置'] },
    { property: 'tags', label: '标签', values: ['制造业', '汽车制造业', '通用设备制造业'], separator: '/' }
  ]
}));
vi.mock('./filter-fields', async importOriginal => {
  const actual = await importOriginal<typeof import('./filter-fields')>();
  const { STAFF_FIELD } = await import('./test-filter-fields');
  return {
    ...actual,
    registeredFieldOf: (code: string, id: string) =>
      code === TAGS.code ? TAGS.fields.find(field => field.property === id) : actual.registeredFieldOf(code, id),
    rangeFieldOf: (code: string, id: string) =>
      code === TAGS.code && id === STAFF_FIELD.property ? STAFF_FIELD : actual.rangeFieldOf(code, id)
  };
});

// 测试里登记的拉伸：test_extruded（test-extrusion.ts），别的资源照登记表
vi.mock('./style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('./style-registry')>();
  const { testExtrudedStyle } = await import('./test-extrusion');
  return { ...actual, resourceStyle: (code: string) => testExtrudedStyle(code) ?? actual.resourceStyle(code) };
});

const TILE_BASE = 'http://localhost:5173/backend/api/tiles/';

function layer(code: string, geoType: ResourceTreeLayer['geoType'], ...yearList: [number, ...number[]]) {
  return { code, name: code, geoType, yearList };
}

function catalogOf(...layers: ResourceTreeLayer[]) {
  const tree: ResourceTreeCategory[] = [{ code: null, name: '测试', children: layers }];
  return buildCatalog(tree);
}

const DLTB = layer('bgdc_dltb', 'Polygon', 2022);
const CJDCQ = layer('bgdc_cjdcq', 'Polygon', 2023, 2024);
const CJDCQJX = layer('bgdc_cjdcqjx', 'Line', 2022);
const HYDL = layer('csxhjctb_hydl', 'Line', 2023, 2024, 2025);
const GYSSP = layer('csxhjctb_gyssp', 'Point', 2025);
const CZCDYD = layer('bgdc_czcdyd', 'Polygon', 2022);
// 有最小显示级别的资源：面 8 级，线 9 级
const YJJBNTTB = layer('bgdc_yjjbnttb', 'Polygon', 2025);
const LRDL = layer('csxhjctb_lrdl', 'Line', 2026);

const CATALOG = catalogOf(DLTB, CJDCQ, CJDCQJX, HYDL, GYSSP);

// 改一个资源的显示状态，返回新的状态
function withDisplay(state: ResourceLayersState, code: string, change: Partial<ResourceDisplay>): ResourceLayersState {
  const display = state.displays.get(code);
  if (!display) {
    throw new Error(`没有资源 ${code}`);
  }
  return { ...state, displays: new Map([...state.displays, [code, { ...display, ...change }]]) };
}

// 全部加入当前地图并显示，顺序不变
function checkAll(state: ResourceLayersState): ResourceLayersState {
  return state.order.reduce((next, code) => withDisplay(next, code, { added: true, checked: true }), state);
}

function derive(state: ResourceLayersState, invalid: ReadonlyMap<string, unknown> = new Map()) {
  return resourcesGroup({ state, invalid, tileBase: TILE_BASE });
}

// 水域线层的配色规则里取值重复：match 要求取值唯一，校验不通过
function styleWithDuplicateValues(code: string) {
  if (code !== 'csxhjctb_hydl') {
    return resourceStyle(code);
  }
  return {
    color: {
      kind: 'values' as const,
      property: 'ccn',
      entries: [
        { value: '河流', label: '河流', color: '#1E88E5' },
        { value: '河流', label: '河流', color: '#4FC3F7' }
      ],
      fallback: '#2F80ED'
    }
  };
}

// 按 MapLibre 的语义求值过滤条件：这种几何类型的要素会被哪些图层画出
function drawnBy(group: StyleGroup, type: 'Polygon' | 'MultiPolygon' | 'LineString' | 'Point'): string[] {
  const feature = { type, properties: {} };
  return group.layers
    .filter(item => 'filter' in item && featureFilter(item.filter, item.id).filter({ zoom: 12 }, feature))
    .map(({ id }) => id);
}

function layerOf(group: StyleGroup, code: string): LayerSpecification {
  const found = group.layers.find(({ id }) => id === resourceSourceId(code));
  if (!found) {
    throw new Error(`分组里没有 ${code} 的图层`);
  }
  return found;
}

describe('ID 与地址', () => {
  it('数据源和图层的 ID 以分组名为前缀', () => {
    expect(resourceSourceId('bgdc_dltb')).toBe('resources-bgdc_dltb');
  });

  it('瓦片的基础地址是绝对地址', () => {
    expect(resourceTileBase('/backend', 'http://localhost:5173')).toBe(TILE_BASE);
  });
});

describe('mergeDisplayState', () => {
  it('第一次合并：顺序同目录，默认值来自登记表（只有地类图斑默认加入并显示），年份取最新的一年，透明度 1', () => {
    const state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);

    expect(state.catalog).toBe(CATALOG);
    expect(state.order).toStrictEqual(['bgdc_dltb', 'bgdc_cjdcq', 'bgdc_cjdcqjx', 'csxhjctb_hydl', 'csxhjctb_gyssp']);
    expect(state.displays.get('bgdc_dltb')).toStrictEqual({
      added: true,
      checked: true,
      opacity: 1,
      year: 2022,
      labeled: false,
      filter: NO_FILTER
    });
    expect(state.displays.get('csxhjctb_hydl')).toStrictEqual({
      added: false,
      checked: false,
      opacity: 1,
      year: 2025,
      labeled: false,
      filter: NO_FILTER
    });
  });

  it('同一个目录：返回原来的状态对象', () => {
    const state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);

    expect(mergeDisplayState(state, CATALOG)).toBe(state);
  });

  it('目录刷新：仍有的资源保留加入、勾选、透明度和顺序；目录里没有了的删掉', () => {
    let state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);
    state = withDisplay(state, 'csxhjctb_hydl', { added: true, checked: true, opacity: 0.4 });
    state = withDisplay(state, 'bgdc_dltb', { checked: false });
    state = { ...state, order: ['csxhjctb_hydl', 'bgdc_cjdcqjx', 'bgdc_dltb', 'bgdc_cjdcq', 'csxhjctb_gyssp'] };

    const next = mergeDisplayState(state, catalogOf(DLTB, CJDCQ, HYDL, GYSSP));

    expect(next.order).toStrictEqual(['csxhjctb_hydl', 'bgdc_dltb', 'bgdc_cjdcq', 'csxhjctb_gyssp']);
    expect(next.displays.get('csxhjctb_hydl')).toStrictEqual({
      added: true,
      checked: true,
      opacity: 0.4,
      year: 2025,
      labeled: false,
      filter: NO_FILTER
    });
    expect(next.displays.get('bgdc_dltb')?.checked).toBe(false);
    expect(next.displays.has('bgdc_cjdcqjx')).toBe(false);
  });

  it('新出现的资源用默认值，按目录的顺序排在最后；已有的顺序不按目录树整理（ADR 0157）', () => {
    let state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, HYDL));
    state = { ...state, order: ['csxhjctb_hydl', 'bgdc_dltb'] };

    const next = mergeDisplayState(state, catalogOf(DLTB, CJDCQ, CJDCQJX, HYDL, GYSSP));

    expect(next.order).toStrictEqual(['csxhjctb_hydl', 'bgdc_dltb', 'bgdc_cjdcq', 'bgdc_cjdcqjx', 'csxhjctb_gyssp']);
    expect(next.displays.get('bgdc_cjdcq')).toStrictEqual({
      added: false,
      checked: false,
      opacity: 1,
      year: 2024,
      labeled: false,
      filter: NO_FILTER
    });
  });

  it('年份：仍在资源的年份里就保留，否则改用最新的一年', () => {
    let state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);
    state = withDisplay(state, 'csxhjctb_hydl', { year: 2023 });
    state = withDisplay(state, 'bgdc_cjdcq', { year: 2023 });

    const next = mergeDisplayState(state, catalogOf(DLTB, layer('bgdc_cjdcq', 'Polygon', 2024, 2025), HYDL));

    expect(next.displays.get('csxhjctb_hydl')?.year).toBe(2023);
    expect(next.displays.get('bgdc_cjdcq')?.year).toBe(2025);
  });
});

// test_status 的条件
const statusFilterOf = (state: ResourceLayersState) => state.displays.get(STATUS_CODE)?.filter;

// 存下的一套只有 test_status：filter 不给时是登记默认勾选以前存下的
const storedStatus = (filter?: Record<string, readonly string[]>) =>
  fromStoredResourceLayers({
    displays: { [STATUS_CODE]: { added: true, checked: true, opacity: 1, year: 2026, ...(filter ? { filter } : {}) } },
    order: [STATUS_CODE]
  });

describe('mergeDisplayState：过滤字段登记了默认勾选时', () => {
  // test_status 的"状态"登记了只勾"正常"，别的资源照登记表
  const STATUS = layer(STATUS_CODE, 'Point', 2026);
  const statusFields = [registeredFilterField(STATUS_FIELD)];
  const fieldsOf: FilterFieldsOf = code => (code === STATUS_CODE ? statusFields : filterFieldsOf(code));

  it('新出现的资源按默认勾选过滤，加入当前地图时照旧；没登记默认勾选的资源不过滤', () => {
    const state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, STATUS), fieldsOf);

    expect(state.displays.get(STATUS_CODE)).toStrictEqual({
      added: false,
      checked: false,
      opacity: 1,
      year: 2026,
      labeled: false,
      filter: { state: ['正常'] }
    });
    expect(statusFilterOf(withAdded(state, [STATUS_CODE]))).toStrictEqual({ state: ['正常'] });
    expect(state.displays.get('bgdc_dltb')?.filter).toBe(NO_FILTER);
  });

  it('目录刷新时不重设：清空了的仍是不过滤，改过的照旧', () => {
    const first = mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, STATUS), fieldsOf);
    const cleared = withDisplay(first, STATUS_CODE, { filter: NO_FILTER });
    const changed = withDisplay(first, STATUS_CODE, { filter: { state: ['吊销', OTHER_ITEM] } });

    expect(statusFilterOf(mergeDisplayState(cleared, catalogOf(DLTB, STATUS, HYDL), fieldsOf))).toBe(NO_FILTER);
    expect(statusFilterOf(mergeDisplayState(changed, catalogOf(STATUS), fieldsOf))).toStrictEqual({
      state: ['吊销', OTHER_ITEM]
    });
  });

  it('存下的条件照旧（ADR 0042）：清空以后存下的 {}、登记默认勾选以前存下的没有 filter，都不换成默认的', () => {
    expect(statusFilterOf(mergeDisplayState(storedStatus({}), catalogOf(STATUS), fieldsOf))).toBe(NO_FILTER);
    expect(statusFilterOf(mergeDisplayState(storedStatus(), catalogOf(STATUS), fieldsOf))).toBe(NO_FILTER);
    // 存下的资源以外，新出现的照样按默认勾选
    const next = mergeDisplayState(storedStatus({}), catalogOf(STATUS, layer('test_other', 'Point', 2026)), code =>
      code === 'test_other' ? statusFields : fieldsOf(code)
    );
    expect(next.displays.get('test_other')?.filter).toStrictEqual({ state: ['正常'] });
  });
});

describe('当前地图：加入、移出、挪动（ADR 0157）', () => {
  // 初始只有地类图斑在当前地图里
  const initial = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);

  it('画在地图上要已加入并且显示', () => {
    expect(isDrawn(undefined)).toBe(false);
    const display = { added: true, checked: true, opacity: 1, year: 2022, labeled: false, filter: NO_FILTER };
    expect(isDrawn(display)).toBe(true);
    expect(isDrawn({ ...display, checked: false })).toBe(false);
    expect(isDrawn({ ...display, added: false })).toBe(false);
  });

  it('加入：放到最前面并显示；一次加多个时整批在最前，批内保持给出的先后；已加入的不动、不重复', () => {
    const hidden = withDisplay(initial, 'csxhjctb_gyssp', { checked: false });

    const next = withAdded(hidden, ['csxhjctb_hydl', 'bgdc_dltb', 'csxhjctb_gyssp', 'csxhjctb_hydl']);

    expect(addedCodes(next)).toStrictEqual(['csxhjctb_hydl', 'csxhjctb_gyssp', 'bgdc_dltb']);
    expect(next.order).toStrictEqual(['csxhjctb_hydl', 'csxhjctb_gyssp', 'bgdc_dltb', 'bgdc_cjdcq', 'bgdc_cjdcqjx']);
    expect(next.displays.get('csxhjctb_gyssp')).toMatchObject({ added: true, checked: true });
  });

  it('加入到给出的位置（ADR 0161）：整批插在已加入的资源里的第 at 位，超出时接在最后', () => {
    const state = withAdded(initial, ['csxhjctb_hydl']);
    expect(addedCodes(state)).toStrictEqual(['csxhjctb_hydl', 'bgdc_dltb']);

    const next = withAdded(state, ['csxhjctb_gyssp', 'bgdc_cjdcq'], 1);
    expect(addedCodes(next)).toStrictEqual(['csxhjctb_hydl', 'csxhjctb_gyssp', 'bgdc_cjdcq', 'bgdc_dltb']);
    expect(next.order.slice(4)).toStrictEqual(['bgdc_cjdcqjx']);
    expect(addedCodes(withAdded(state, ['bgdc_cjdcqjx'], 9))).toStrictEqual([
      'csxhjctb_hydl',
      'bgdc_dltb',
      'bgdc_cjdcqjx'
    ]);
    expect(() => withAdded(state, ['bgdc_cjdcqjx'], -1)).toThrow(RangeError);
  });

  it('移出：设置保留；移出后再加入，重新放到最前面并显示，透明度和年份沿用', () => {
    let state = withAdded(initial, ['csxhjctb_hydl']);
    state = withDisplay(state, 'bgdc_dltb', { opacity: 0.5, checked: false });

    state = withRemoved(state, ['bgdc_dltb']);
    expect(addedCodes(state)).toStrictEqual(['csxhjctb_hydl']);
    expect(state.displays.get('bgdc_dltb')).toStrictEqual({
      added: false,
      checked: false,
      opacity: 0.5,
      year: 2022,
      labeled: false,
      filter: NO_FILTER
    });

    state = withAdded(state, ['bgdc_dltb']);
    expect(addedCodes(state)).toStrictEqual(['bgdc_dltb', 'csxhjctb_hydl']);
    expect(state.displays.get('bgdc_dltb')).toStrictEqual({
      added: true,
      checked: true,
      opacity: 0.5,
      year: 2022,
      labeled: false,
      filter: NO_FILTER
    });
  });

  it('没有要加入、移出的时返回原来的状态对象；有目录里没有的资源时抛错', () => {
    expect(withAdded(initial, ['bgdc_dltb'])).toBe(initial);
    expect(withAdded(initial, [])).toBe(initial);
    expect(withRemoved(initial, ['csxhjctb_hydl'])).toBe(initial);
    expect(() => withAdded(initial, ['bgdc_dltb', 'nope'])).toThrow('目录里没有资源 nope');
    expect(() => withRemoved(initial, ['nope'])).toThrow('目录里没有资源 nope');
  });

  it('挪动：按已加入的资源里的位置，已加入的排在最前，没加入的跟在后面', () => {
    const state = withAdded(initial, ['csxhjctb_hydl', 'csxhjctb_gyssp']);

    const next = withMoved(state, 'bgdc_dltb', 0);

    expect(addedCodes(next)).toStrictEqual(['bgdc_dltb', 'csxhjctb_hydl', 'csxhjctb_gyssp']);
    expect(next.order).toStrictEqual(['bgdc_dltb', 'csxhjctb_hydl', 'csxhjctb_gyssp', 'bgdc_cjdcq', 'bgdc_cjdcqjx']);
    expect(addedCodes(withMoved(next, 'bgdc_dltb', 2))).toStrictEqual(['csxhjctb_hydl', 'csxhjctb_gyssp', 'bgdc_dltb']);
  });

  it('挪动：位置不变时返回原来的状态对象；没加入、位置越界时抛错', () => {
    const state = withAdded(initial, ['csxhjctb_hydl']);

    expect(withMoved(state, 'bgdc_dltb', 1)).toBe(state);
    expect(() => withMoved(state, 'bgdc_cjdcq', 0)).toThrow('资源 bgdc_cjdcq 不在当前地图里');
    expect(() => withMoved(state, 'bgdc_dltb', 2)).toThrow(RangeError);
    expect(() => withMoved(state, 'bgdc_dltb', -1)).toThrow(RangeError);
    expect(() => withMoved(state, 'bgdc_dltb', 0.5)).toThrow(RangeError);
  });
});

describe('resourcesGroup', () => {
  const initial = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);

  it('目录还没加载：空分组', () => {
    expect(derive(EMPTY_RESOURCE_LAYERS)).toStrictEqual({ sources: {}, layers: [] });
  });

  it('只放已加入、显示且校验通过的资源；面板上排在前面的画在上面（样式里的图层从下到上）', () => {
    let state = withDisplay(initial, 'csxhjctb_hydl', { added: true, checked: true });
    state = withDisplay(state, 'csxhjctb_gyssp', { added: true, checked: true });
    // 加入了但隐藏、勾选着但没加入的都不画
    state = withDisplay(state, 'bgdc_cjdcq', { added: true, checked: false });
    state = withDisplay(state, 'bgdc_cjdcqjx', { added: false, checked: true });
    state = { ...state, order: ['csxhjctb_gyssp', 'bgdc_dltb', 'bgdc_cjdcq', 'bgdc_cjdcqjx', 'csxhjctb_hydl'] };

    const group = derive(state, new Map([['bgdc_dltb', ['配置错误']]]));

    expect(group.layers.map(({ id }) => id)).toStrictEqual(['resources-csxhjctb_hydl', 'resources-csxhjctb_gyssp']);
    expect(Object.keys(group.sources)).toStrictEqual(['resources-csxhjctb_hydl', 'resources-csxhjctb_gyssp']);
  });

  it('数据源：瓦片地址按选中的年份，最大级别 15；有最小显示级别的资源，数据源和图层用同一个级别', () => {
    let state = checkAll(initial);
    state = withDisplay(state, 'csxhjctb_hydl', { year: 2023 });

    const group = derive(state);

    expect(group.sources['resources-csxhjctb_hydl']).toStrictEqual({
      type: 'vector',
      tiles: [`${TILE_BASE}csxhjctb_hydl_2023/{z}/{x}/{y}.pbf`],
      maxzoom: 15
    });
    expect(layerOf(group, 'csxhjctb_hydl')).toMatchObject({ 'source-layer': 'csxhjctb_hydl_2023' });
    expect(layerOf(group, 'csxhjctb_hydl').minzoom).toBeUndefined();
  });

  it('有最小显示级别的资源，数据源和图层用同一个级别', () => {
    const group = derive(checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(LRDL))));

    expect(group.sources['resources-csxhjctb_lrdl']).toMatchObject({ minzoom: 9, maxzoom: 15 });
    expect(layerOf(group, 'csxhjctb_lrdl').minzoom).toBe(9);
  });

  it('级别跟着目录走：部署的配置改了就用新的，配置里没写的数据源和图层都不设（ADR 0137）', () => {
    const tree: ResourceTreeCategory[] = [{ code: null, name: '测试', children: [LRDL, YJJBNTTB] }];
    const catalog = buildCatalog(tree, { csxhjctb_lrdl: 12 });

    const group = derive(checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalog)));

    expect(group.sources['resources-csxhjctb_lrdl']).toMatchObject({ minzoom: 12 });
    expect(layerOf(group, 'csxhjctb_lrdl').minzoom).toBe(12);
    expect(group.sources['resources-bgdc_yjjbnttb']).toMatchObject({ maxzoom: 15 });
    expect(group.sources['resources-bgdc_yjjbnttb']).not.toHaveProperty('minzoom');
    expect(layerOf(group, 'bgdc_yjjbnttb')).not.toHaveProperty('minzoom');
  });

  it('地类图斑带 promoteId；瓦片图层名默认等于瓦片集名（2026-11-01 探查，城镇村等用地不再是例外）', () => {
    const state = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, CZCDYD)));

    const group = derive(state);

    expect(group.sources['resources-bgdc_dltb']).toMatchObject({ promoteId: 'bsm' });
    expect(group.sources['resources-bgdc_czcdyd']).not.toHaveProperty('promoteId');
    expect(layerOf(group, 'bgdc_czcdyd')['source-layer' as keyof LayerSpecification]).toBe('bgdc_czcdyd_2022');
  });

  it('透明度乘在各几何类型的不透明度上：面、线，点是图标的透明度，连同白描边（ADR 0159）', () => {
    let state = checkAll(initial);
    state = withDisplay(state, 'bgdc_cjdcq', { opacity: 0.5 });
    state = withDisplay(state, 'bgdc_cjdcqjx', { opacity: 0.6 });
    state = withDisplay(state, 'csxhjctb_gyssp', { opacity: 0.7 });

    const group = derive(state);

    expect(layerOf(group, 'bgdc_cjdcq').paint).toMatchObject({ 'fill-opacity': 0.5 });
    expect(layerOf(group, 'bgdc_cjdcqjx').paint).toMatchObject({ 'line-opacity': 0.6 });
    expect(layerOf(group, 'csxhjctb_gyssp')).toMatchObject({ type: 'symbol', paint: { 'icon-opacity': 0.7 } });
  });

  it('点的透明度不低于 10%（ADR 0159）：SDF 符号的着色器在不透明度低于 0.1 时整个不画；0 照样是 0', () => {
    const opacityOf = (opacity: number) => {
      const group = derive(withDisplay(checkAll(initial), 'csxhjctb_gyssp', { opacity }));
      const point = layerOf(group, 'csxhjctb_gyssp');
      return point.type === 'symbol' ? point.paint?.['icon-opacity'] : undefined;
    };

    expect([0, 0.01, 0.05, 0.1, 0.5].map(opacityOf)).toStrictEqual([0, 0.1, 0.1, 0.1, 0.5]);
    // 面、线照原样
    const group = derive(withDisplay(checkAll(initial), 'bgdc_cjdcq', { opacity: 0.05 }));
    expect(layerOf(group, 'bgdc_cjdcq').paint).toMatchObject({ 'fill-opacity': 0.05 });
  });

  it('面按需拆层（ADR 0045）：纹理图层、描边图层的 ID 加后缀，共用数据源、过滤和最小级别，透明度乘在每个图层上', () => {
    const code = 'bgdc_yjjbnttb';
    const state = withDisplay(checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(YJJBNTTB))), code, { opacity: 0.4 });
    const overrides: Record<string, ResourceSymbolOverride> = {
      [code]: { mode: 'uniform', uniform: { fillStyle: 'cross', outlineWidth: 'L' } }
    };
    const group = resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overrideOf: item => overrides[item] });
    const parts = group.layers.filter(({ id }) => id === `resources-${code}` || id.startsWith(`resources-${code}-`));

    expect(parts.map(({ id }) => id)).toStrictEqual([
      `resources-${code}`,
      `resources-${code}-pattern`,
      `resources-${code}-outline`
    ]);
    const main = layerOf(group, code);
    for (const part of parts) {
      expect(part).toMatchObject({
        source: `resources-${code}`,
        filter: 'filter' in main ? main.filter : undefined,
        minzoom: 8
      });
      expect('source-layer' in part && part['source-layer']).toBe('source-layer' in main && main['source-layer']);
    }
    expect(parts.map(part => part.paint)).toMatchObject([
      { 'fill-opacity': 0.4 },
      { 'fill-opacity': 0.4 },
      { 'line-opacity': 0.4 }
    ]);
    expect(validateStyleMin({ version: 8, sources: group.sources, layers: group.layers.slice() })).toStrictEqual([]);
  });

  it('画出要素本身的图层（ADR 0050）：主图层和线按线型拆出的图层；纹理、描边图层和别的资源的图层不算', () => {
    const overrides: Record<string, ResourceSymbolOverride> = {
      bgdc_cjdcq: { uniform: { fillStyle: 'cross', outlineWidth: 'L', outlineDash: 'dashed' } },
      bgdc_dltb: { items: { '0101': { fillStyle: 'dot', outlineWidth: 'L', outlineDash: 'dotted' } } },
      csxhjctb_hydl: { items: { 水渠: { dash: 'dashed' }, 河流: { dash: 'dashDot' } } }
    };
    const group = resourcesGroup({
      state: checkAll(initial),
      invalid: new Map(),
      tileBase: TILE_BASE,
      overrideOf: code => overrides[code]
    });
    const layersOf = (code: string) => {
      const id = resourceSourceId(code);
      return group.layers.map(item => item.id).filter(layerId => layerId === id || layerId.startsWith(`${id}-`));
    };
    const bodyOf = (code: string) => layersOf(code).filter(id => isResourceBodyLayer(code, id));

    expect(layersOf('bgdc_dltb')).toContain('resources-bgdc_dltb-outline-dotted');
    expect(bodyOf('bgdc_dltb')).toStrictEqual(['resources-bgdc_dltb']);
    expect(layersOf('bgdc_cjdcq')).toStrictEqual([
      'resources-bgdc_cjdcq',
      'resources-bgdc_cjdcq-pattern',
      'resources-bgdc_cjdcq-outline'
    ]);
    expect(bodyOf('bgdc_cjdcq')).toStrictEqual(['resources-bgdc_cjdcq']);
    expect(bodyOf('csxhjctb_hydl')).toStrictEqual(layersOf('csxhjctb_hydl'));
    expect(bodyOf('csxhjctb_hydl')).toHaveLength(3);
    expect(bodyOf('csxhjctb_gyssp')).toStrictEqual(['resources-csxhjctb_gyssp']);
    expect(isResourceBodyLayer('bgdc_dltb', 'resources-bgdc_dltb_czc')).toBe(false);
    expect(isResourceBodyLayer('bgdc_dltb', 'resources-bgdc_cjdcq')).toBe(false);
  });

  it('按线型拆层（ADR 0046）：其他线型的图层 ID 加后缀，在几何过滤之外按要素的线型过滤，共用数据源，透明度乘在每个图层上', () => {
    const state = withDisplay(checkAll(initial), 'csxhjctb_hydl', { opacity: 0.6 });
    const overrides: Record<string, ResourceSymbolOverride> = { csxhjctb_hydl: { items: { 水渠: { dash: 'dashed' } } } };
    const group = resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overrideOf: code => overrides[code] });
    const parts = group.layers.filter(({ id }) => id.startsWith('resources-csxhjctb_hydl'));
    const drawn = (type: 'LineString' | 'Polygon', properties: Record<string, string>) =>
      parts
        .filter(item => 'filter' in item && featureFilter(item.filter, item.id).filter({ zoom: 12 }, { type, properties }))
        .map(({ id }) => id);

    expect(parts.map(({ id }) => id)).toStrictEqual(['resources-csxhjctb_hydl', 'resources-csxhjctb_hydl-dashed']);
    expect(drawn('LineString', { ccn: '河流' })).toStrictEqual(['resources-csxhjctb_hydl']);
    expect(drawn('LineString', { ccn: '水渠' })).toStrictEqual(['resources-csxhjctb_hydl-dashed']);
    // 几何类型的过滤仍然生效
    expect(drawn('Polygon', { ccn: '水渠' })).toStrictEqual([]);
    expect(parts).toMatchObject([
      { source: 'resources-csxhjctb_hydl', paint: { 'line-opacity': 0.6 } },
      { source: 'resources-csxhjctb_hydl', paint: { 'line-opacity': 0.6, 'line-dasharray': [3, 2] } }
    ]);
    expect(validateStyleMin({ version: 8, sources: group.sources, layers: group.layers.slice() })).toStrictEqual([]);
  });

  it('分组带上用到的图片：几个资源用同一种花纹时是同一张；没有花纹时不带 images', () => {
    const state = checkAll(initial);
    const overrides: Record<string, ResourceSymbolOverride> = {
      bgdc_cjdcq: { uniform: { fillStyle: 'dot' } },
      bgdc_dltb: { items: { '0101': { fillStyle: 'dot' } } }
    };
    const group = resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overrideOf: code => overrides[code] });

    // 公用设施点层的圆形图片也在（ADR 0159）
    expect(Object.keys(group.images ?? {}).toSorted()).toStrictEqual(
      [
        BLANK_PATTERN_IMAGE_ID,
        ...([0, 1, 2] as const).map(band => patternImageId('dot', band)),
        shapeImageId('circle')
      ].toSorted()
    );
    expect(group.images?.[patternImageId('dot', 1)]).toBe(patternImages(['dot'], false)[patternImageId('dot', 1)]);
    // 没有花纹时只有点的形状图片（ADR 0159）
    expect(Object.keys(derive(state).images ?? {})).toStrictEqual([shapeImageId('circle')]);
    const noPoints = withDisplay(state, 'csxhjctb_gyssp', { checked: false });
    expect(derive(noPoints)).not.toHaveProperty('images');
  });

  it.each(POINT_SHAPE_NAMES)('点的形状 %s（ADR 0159）：放进分组能通过 MapLibre 的校验，带上这种形状的图片', shape => {
    const state = withDisplay(checkAll(initial), 'csxhjctb_gyssp', { opacity: 0.4 });
    const overrides: Record<string, ResourceSymbolOverride> = {
      csxhjctb_gyssp: { items: { '080901': { shape, size: 'XL', strokeWidth: 3 }, $other: { shape: 'pin' } } }
    };
    const group = resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overrideOf: code => overrides[code] });

    expect(validateStyleMin({ version: 8, sources: group.sources, layers: group.layers.slice() })).toStrictEqual([]);
    expect(Object.keys(group.images ?? {})).toContain(shapeImageId(shape));
    expect(layerOf(group, 'csxhjctb_gyssp')).toMatchObject({ type: 'symbol', paint: { 'icon-opacity': 0.4 } });
  });

  it('每个图层只画自己几何类型的要素：面图层不画退化成线的要素', () => {
    const group = derive(checkAll(initial));

    expect(drawnBy(group, 'MultiPolygon')).toStrictEqual(drawnBy(group, 'Polygon'));
    expect(drawnBy(group, 'Polygon')).toStrictEqual(['resources-bgdc_cjdcq', 'resources-bgdc_dltb']);
    expect(drawnBy(group, 'LineString')).toStrictEqual(['resources-csxhjctb_hydl', 'resources-bgdc_cjdcqjx']);
    expect(drawnBy(group, 'Point')).toStrictEqual(['resources-csxhjctb_gyssp']);
  });

  it('全部勾选时的分组能通过 MapLibre 的校验', () => {
    const { sources, layers } = derive(checkAll(initial));

    expect(validateStyleMin({ version: 8, sources, layers: layers.slice() })).toStrictEqual([]);
  });
});

describe('lowestLayerOf（ADR 0161 的插槽）', () => {
  const initial = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);
  // 地类图斑的描边拆出来、水域线层按线型拆层：最下面那层不一定没有后缀
  const overrides: Record<string, ResourceSymbolOverride> = {
    bgdc_dltb: { items: { '0101': { fillStyle: 'dot', outlineWidth: 'L', outlineDash: 'dotted' } } },
    csxhjctb_hydl: { mode: 'uniform', uniform: { dash: 'dashed' } }
  };
  const overrideOf = (code: string) => overrides[code];
  const state = { ...checkAll(initial), order: ['csxhjctb_gyssp', 'csxhjctb_hydl', 'bgdc_dltb', 'bgdc_cjdcq', 'bgdc_cjdcqjx'] };
  const group = resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overrideOf });
  // 分组里这个资源最下面的一层
  const firstLayerOf = (code: string) =>
    group.layers.find(item => 'source' in item && item.source === resourceSourceId(code))?.id;

  it('给出的资源里画在地图上的、最下面那个资源的最下面一层，同 resourcesGroup', () => {
    expect(lowestLayerOf(state, new Map(), ['csxhjctb_gyssp', 'csxhjctb_hydl'], overrideOf)).toBe(
      firstLayerOf('csxhjctb_hydl')
    );
    expect(lowestLayerOf(state, new Map(), ['csxhjctb_gyssp', 'csxhjctb_hydl', 'bgdc_dltb'], overrideOf)).toBe(
      firstLayerOf('bgdc_dltb')
    );
  });

  it('隐藏的、校验没通过的跳过，往上找；都没画时为 undefined', () => {
    const hidden = withDisplay(state, 'csxhjctb_hydl', { checked: false });
    expect(lowestLayerOf(hidden, new Map(), ['csxhjctb_gyssp', 'csxhjctb_hydl'], overrideOf)).toBe(
      'resources-csxhjctb_gyssp'
    );
    const invalid = new Map([['csxhjctb_gyssp', ['配置错误']]]);
    expect(lowestLayerOf(hidden, invalid, ['csxhjctb_gyssp', 'csxhjctb_hydl'], overrideOf)).toBeUndefined();
    expect(lowestLayerOf(state, new Map(), [], overrideOf)).toBeUndefined();
  });
});

describe('validateCatalog', () => {
  it('登记表生成的配置都合法；目录还没加载时没有要校验的', () => {
    expect(validateCatalog(CATALOG, TILE_BASE)).toStrictEqual(new Map());
    expect(validateCatalog(null, TILE_BASE)).toStrictEqual(new Map());
  });

  it('配置不合法（如按属性配色的取值重复）：记下这个资源和原因，其他资源照常', () => {
    const invalid = validateCatalog(CATALOG, TILE_BASE, styleWithDuplicateValues);

    expect([...invalid.keys()]).toStrictEqual(['csxhjctb_hydl']);
    expect(invalid.get('csxhjctb_hydl')?.join()).toContain('unique');
  });

  it('登记了专题的资源逐个专题校验：只有别的专题不合法也记下，原因前面写专题名', () => {
    const base = styleWithDuplicateValues('csxhjctb_hydl').color;
    const valid = resourceStyle('csxhjctb_hydl').color;
    if (!base || !valid) {
      throw new Error('水域线层没有配色规则');
    }
    const themes = (color: typeof base) => ({ label: '类别', others: [{ id: 'dup', label: '重复', color }] });
    const styleOf = (code: string) =>
      code === 'csxhjctb_hydl' ? { color: valid, themes: themes(base) } : resourceStyle(code);
    const invalid = validateCatalog(CATALOG, TILE_BASE, styleOf);

    expect([...invalid.keys()]).toStrictEqual(['csxhjctb_hydl']);
    const reasons = invalid.get('csxhjctb_hydl') ?? [];
    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.every(reason => reason.startsWith('重复：') && reason.includes('unique'))).toBe(true);
    const fine = (code: string) =>
      code === 'csxhjctb_hydl' ? { color: valid, themes: themes(valid) } : resourceStyle(code);
    expect(validateCatalog(CATALOG, TILE_BASE, fine)).toStrictEqual(new Map());
  });
});

const idsOf = (group: StyleGroup) => group.layers.map(({ id }) => id);

// 全部开着标注
const labelAll = (state: ResourceLayersState) =>
  state.order.reduce((next, code) => withDisplay(next, code, { labeled: true }), state);

describe('resourceLabelsGroup（ADR 0160）', () => {
  const initial = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);

  it('默认都不开标注（用户 2026-11-16）：分组为空', () => {
    expect([...initial.displays.values()].some(display => display.labeled)).toBe(false);
    const group = resourceLabelsGroup({ state: checkAll(initial), invalid: new Map() });
    expect(group).toStrictEqual({ sources: {}, layers: [] });
  });

  it('只给画在地图上、开着标注、校验通过、登记了字段的资源；用资源分组里的数据源', () => {
    // 村级调查区隐藏，公用设施点校验不通过，村级调查区界线没有登记字段
    const state = withDisplay(labelAll(checkAll(initial)), 'bgdc_cjdcq', { checked: false });
    const group = resourceLabelsGroup({ state, invalid: new Map([['csxhjctb_gyssp', ['不合法']]]) });
    const resources = derive(state, new Map([['csxhjctb_gyssp', ['不合法']]]));

    expect(idsOf(group)).toStrictEqual(['resource-labels-bgdc_dltb', 'resource-labels-csxhjctb_hydl']);
    expect(group.sources).toStrictEqual({});
    expect(group.layers.flatMap(item => ('source' in item ? [item.source] : [])).toSorted()).toStrictEqual(
      Object.keys(resources.sources)
        .filter(id => id !== 'resources-bgdc_cjdcqjx')
        .toSorted()
    );
  });

  it('透明度为 0 的资源不推导标注：看不见的文字不占位、不挡别的标注，也点不到', () => {
    const state = withDisplay(labelAll(checkAll(initial)), 'bgdc_dltb', { opacity: 0 });

    expect(idsOf(resourceLabelsGroup({ state, invalid: new Map() }))).not.toContain('resource-labels-bgdc_dltb');
    expect(idsOf(resourceLabelsGroup({ state, invalid: new Map() }))).toContain('resource-labels-csxhjctb_hydl');
  });

  it('加强标注的要素只在它所在资源的标注里滤掉', () => {
    const group = resourceLabelsGroup({
      state: labelAll(checkAll(initial)),
      invalid: new Map(),
      emphasis: { code: 'bgdc_dltb', guid: 'a'.repeat(32) }
    });
    const filterOf = (code: string) => {
      const found = group.layers.find(item => item.id === `resource-labels-${code}`);
      return found && 'filter' in found ? JSON.stringify(found.filter) : '';
    };

    expect(filterOf('bgdc_dltb')).toContain(`"!=",["to-string",["get","guid"]],"${'a'.repeat(32)}"`);
    expect(filterOf('csxhjctb_hydl')).not.toContain('guid');
  });

  it('点的文字让开画出的点：按资源的符号和覆盖算，点改大、换成定位针时偏移跟着变；线、面没有', () => {
    const points = CATALOG.resources.get('csxhjctb_gyssp');
    const lines = CATALOG.resources.get('csxhjctb_hydl');
    if (!points || !lines) {
      throw new Error('目录里没有公用设施点或水域线');
    }
    const display: ResourceDisplay = { added: true, checked: true, opacity: 1, year: 2025, labeled: true, filter: NO_FILTER };
    // 16 级（曲线的最后一个断点）往上让开多少
    const upAt16 = (override?: ResourceSymbolOverride) => labelTargetOf(points, display, override)?.reach?.at(-1)?.up;

    // 默认 M 档、半径 6，白描边 1
    expect(upAt16()).toBe(7);
    expect(upAt16({ mode: 'uniform', uniform: { size: 'XL' } })).toBeGreaterThan(7);
    // 定位针从针尖往上伸出 2.4 倍半径
    expect(upAt16({ items: { '080901': { shape: 'pin' } } })).toBeCloseTo(2.4 * 6 + 1);
    expect(labelTargetOf(lines, display, undefined)?.reach).toBeNull();

    // 默认放在下方：16 级的偏移是 (往下伸出的 + 间隔 3) / 12 号字，再收回字形顶上的 0.125 em
    const offsetAt16 = (override: ResourceSymbolOverride) => {
      const target = labelTargetOf(points, display, override);
      return JSON.stringify(target && resourceLabelLayer(target).layout?.['text-offset']);
    };
    // 都换成定位针：针尖在要素的位置，只让开针尖的描边 1，(1 + 3) / 12 - 0.125
    expect(offsetAt16({ mode: 'uniform', uniform: { shape: 'pin' } })).toContain('16,["literal",[0,0.208]]');
    // 改成 XL：半径 14.4 加描边 1，(15.4 + 3) / 12 - 0.125
    expect(offsetAt16({ mode: 'uniform', uniform: { size: 'XL' } })).toContain('16,["literal",[0,1.408]]');
  });

  it('标注图层不算画出要素本身的图层：框选的估数不数它（ADR 0050）', () => {
    expect(isResourceBodyLayer('bgdc_dltb', 'resource-labels-bgdc_dltb')).toBe(false);
    expect(isResourceBodyLayer('bgdc_dltb', 'selection-labels-bgdc_dltb')).toBe(false);
  });

  it('开着标注时和资源分组一起通过 MapLibre 的校验（样式不写 glyphs）', () => {
    const state = labelAll(checkAll(initial));
    const { sources, layers } = derive(state);
    const labels = resourceLabelsGroup({ state, invalid: new Map() }).layers;

    expect(labels.length).toBeGreaterThan(0);
    expect(validateStyleMin({ version: 8, sources, layers: [...layers, ...labels] })).toStrictEqual([]);
  });
});

describe('批量设置年份（ADR 0052 第 2 节）', () => {
  const initial = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);

  it('可选的年份：多年份资源的年份并集加上固定的 2020、2021（ADR 0094），新的在前；只出现在单年份资源里的其他年份不列出；目录还没加载时没有', () => {
    // 2022 只有地类图斑、村级调查区界线（单年份），不列出；2025 有水域线层（多年份）
    expect(batchYearOptions(CATALOG)).toStrictEqual([2025, 2024, 2023, 2021, 2020]);
    expect(batchYearOptions(catalogOf(DLTB, GYSSP))).toStrictEqual([2021, 2020]);
    expect(batchYearOptions(null)).toStrictEqual([]);
  });

  it('有这一年的资源不论是否加入都切过去，没有的不变；加入、勾选、透明度、顺序不变', () => {
    const state = withDisplay(initial, 'csxhjctb_hydl', { added: true, checked: true, opacity: 0.4 });

    const next = withYearForAll(state, 2023);

    expect(next.displays.get('csxhjctb_hydl')).toStrictEqual({
      added: true,
      checked: true,
      opacity: 0.4,
      year: 2023,
      labeled: false,
      filter: NO_FILTER
    });
    expect(next.displays.get('bgdc_cjdcq')).toStrictEqual({
      added: false,
      checked: false,
      opacity: 1,
      year: 2023,
      labeled: false,
      filter: NO_FILTER
    });
    expect(next.displays.get('bgdc_dltb')).toBe(state.displays.get('bgdc_dltb'));
    expect(next.displays.get('csxhjctb_gyssp')).toBe(state.displays.get('csxhjctb_gyssp'));
    expect(next.order).toBe(state.order);
    expect(next.catalog).toBe(state.catalog);
  });

  it('没有资源要改时返回原来的状态，没有任何资源有这一年、目录还没加载时也是（ADR 0094）；年份不是整数时抛错', () => {
    // 2022 只有地类图斑和村级调查区界线有，它们本来就是 2022
    expect(withYearForAll(initial, 2022)).toBe(initial);
    const at2024 = withYearForAll(initial, 2024);
    expect(at2024).not.toBe(initial);
    expect(withYearForAll(at2024, 2024)).toBe(at2024);

    expect(withYearForAll(initial, 2021)).toBe(initial);
    expect(withYearForAll(EMPTY_RESOURCE_LAYERS, 2024)).toBe(EMPTY_RESOURCE_LAYERS);
    expect(() => withYearForAll(initial, 2023.5)).toThrow('年份应是整数，收到 2023.5');
  });
});

// 按 MapLibre 的语义：这个要素会被哪些图层画出
function drawing(group: StyleGroup, type: 'Polygon' | 'LineString', properties: Record<string, unknown>): string[] {
  return group.layers
    .filter(item => 'filter' in item && featureFilter(item.filter, item.id).filter({ zoom: 12 }, { type, properties }))
    .map(({ id }) => id);
}

// 徽标数据源上画得出这个点的图层
function pointsDrawn(group: StyleGroup, properties: Record<string, unknown>): string[] {
  return group.layers
    .filter(
      item =>
        'source' in item &&
        item.source.endsWith('-badges') &&
        'filter' in item &&
        featureFilter(item.filter, item.id).filter({ zoom: 12 }, { type: 'Point', properties })
    )
    .map(({ id }) => id);
}

describe('要素过滤（ADR 0173）', () => {
  const initial = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG));

  it('资源的图层在几何过滤之外按条件过滤，样式合法；别的资源不受影响', () => {
    const state = withDisplay(initial, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101'] } });
    const group = derive(state);

    expect(validateStyleMin({ version: 8, sources: group.sources, layers: [...group.layers] })).toStrictEqual([]);
    expect(drawing(group, 'Polygon', { dlbm: '0101' })).toContain('resources-bgdc_dltb');
    expect(drawing(group, 'Polygon', { dlbm: '0102' })).not.toContain('resources-bgdc_dltb');
    // 线不因为条件画到面的图层上，别的资源照常
    expect(drawing(group, 'LineString', { dlbm: '0101' })).not.toContain('resources-bgdc_dltb');
    expect(drawing(group, 'Polygon', { dlbm: '0102' })).toContain('resources-bgdc_cjdcq');
  });

  it('标注图层按同一个条件：过滤掉的要素不写标注', () => {
    const state = withDisplay(labelAll(initial), 'csxhjctb_hydl', { filter: { [CLASS_FIELD]: ['河流'] } });
    const group = resourceLabelsGroup({ state, invalid: new Map() });
    const labels = 'resource-labels-csxhjctb_hydl';

    expect(drawing(group, 'LineString', { ccn: '河流' })).toContain(labels);
    expect(drawing(group, 'LineString', { ccn: '水渠' })).not.toContain(labels);
  });

  it('多值字段按包含过滤：样式合法，组合取值里有一项勾着就画，一项是另一项的一部分时不误中；和单值字段同时满足；点选按同一个表达式', () => {
    const tagged = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, layer(TAGS.code, 'Polygon', 2026))));
    const id = resourceSourceId(TAGS.code);
    const filter = { status: ['在用'], tags: ['制造业', '汽车制造业'] };
    const group = derive(withDisplay(tagged, TAGS.code, { filter }));

    expect(validateStyleMin({ version: 8, sources: group.sources, layers: [...group.layers] })).toStrictEqual([]);
    const features = [
      { status: '在用', tags: '汽车制造业/通用设备制造业' },
      { status: '在用', tags: '通用设备制造业/制造业' },
      { status: '在用', tags: '通用设备制造业' },
      { status: '在用', tags: '新的行业/汽车' },
      { status: '空置', tags: '汽车制造业' },
      { status: '在用' }
    ];
    const drawn = features.map(properties => drawing(group, 'Polygon', properties).includes(id));
    expect(drawn).toStrictEqual([true, true, false, false, false, false]);
    expect(features.map(properties => featurePasses(TAGS.code, filter, properties))).toStrictEqual(drawn);
    // 别的资源照常
    expect(drawing(group, 'Polygon', { dlbm: '0101' })).toContain('resources-bgdc_dltb');

    // 一项都没勾时这一层不画，样式同样合法
    const none = derive(withDisplay(tagged, TAGS.code, { filter: { tags: [] } }));
    expect(validateStyleMin({ version: 8, sources: none.sources, layers: [...none.layers] })).toStrictEqual([]);
    expect(drawing(none, 'Polygon', { tags: '汽车制造业' })).not.toContain(id);
  });

  it('数值分档：样式合法（let、step）；数字、数字串按档画，空、null、没有属性、带单位的不画，勾上"没有值"时画；点选按同一个表达式', () => {
    const tagged = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, layer(TAGS.code, 'Polygon', 2026))));
    const id = resourceSourceId(TAGS.code);
    // 按条件画出的样式合法，逐个要素画不画，和点选的求值一致
    const drawnWith = (filter: FeatureFilter, items: readonly Record<string, unknown>[]) => {
      const group = derive(withDisplay(tagged, TAGS.code, { filter }));
      expect(validateStyleMin({ version: 8, sources: group.sources, layers: [...group.layers] })).toStrictEqual([]);
      const drawn = items.map(properties => drawing(group, 'Polygon', properties).includes(id));
      expect(items.map(properties => featurePasses(TAGS.code, filter, properties))).toStrictEqual(drawn);
      return drawn;
    };

    // 前四个有数值（两个在 10～49），后五个没有数值
    const valued = [{ staff: 10 }, { staff: '49' }, { staff: 9 }, { staff: 50 }];
    const empty = [{ staff: '' }, { staff: null }, {}, { staff: '34人' }, { staff: -9999 }];
    const features = [...valued, ...empty];
    const middle = [true, true, false, false];
    expect(drawnWith({ staff: ['10-50'] }, features)).toStrictEqual([...middle, ...empty.map(() => false)]);
    expect(drawnWith({ staff: ['10-50', OTHER_ITEM] }, features)).toStrictEqual([...middle, ...empty.map(() => true)]);
  });

  it('目录到了以后按能过滤的字段整理存下的条件：去掉不认识的取值和字段，没有可过滤字段的资源不过滤', () => {
    let restored = withDisplay(initial, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101', '没有的地类'], type: ['x'] } });
    restored = withDisplay(restored, 'bgdc_cjdcq', { filter: { [CLASS_FIELD]: ['x'] } });
    const merged = mergeDisplayState({ ...restored, catalog: null }, CATALOG);

    expect(merged.displays.get('bgdc_dltb')?.filter).toStrictEqual({ [CLASS_FIELD]: ['0101'] });
    expect(merged.displays.get('bgdc_cjdcq')?.filter).toBe(NO_FILTER);
    // 不用整理的保留原来的对象
    expect(merged.displays.get('csxhjctb_hydl')).toBe(restored.displays.get('csxhjctb_hydl'));
  });
});

// 分组里一个图层的 paint
function paintOf(group: StyleGroup, id: string) {
  const found = group.layers.find(item => item.id === id);
  return found && 'paint' in found ? found.paint : undefined;
}

describe('叠加项', () => {
  // 测试的登记：两个面、一个点、一条线都登记"空置"，只有面画得出来
  const overlaysOf = testOverlaysOf({
    bgdc_dltb: [VACANT],
    [TAGS.code]: [VACANT],
    csxhjctb_gyssp: [VACANT],
    csxhjctb_hydl: [VACANT]
  });
  const TAGGED = catalogOf(DLTB, layer(TAGS.code, 'Polygon', 2026), HYDL, GYSSP);
  const initial = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, TAGGED));
  const overlaid = (
    state: ResourceLayersState,
    overrideOf: SymbolOverrideOf = () => undefined,
    badges?: BadgeAnchors
  ) =>
    resourcesGroup({
      state,
      invalid: new Map(),
      tileBase: TILE_BASE,
      overrideOf,
      overlaysOf,
      ...(badges ? { badges } : {})
    });
  const dltb = resourceSourceId('bgdc_dltb');
  const hit = `${dltb}-overlay-vacant-hit`;
  const casing = `${dltb}-overlay-vacant-casing`;
  const outline = `${dltb}-overlay-vacant`;
  const badge = `${dltb}-overlay-vacant-badge`;
  // 画在资源矢量数据源上的叠加图层
  const vectorIds = [hit, casing, outline];
  const ids = [...vectorIds, badge];
  // 徽标数据源
  const badgeSource = (badges?: BadgeAnchors) =>
    overlaid(initial, undefined, badges).sources[resourceBadgeSourceId('bgdc_dltb')];

  it('矢量数据源上接在资源自己的图层后面：承载层、衬底、描边；徽标在这个资源的最上面，画在徽标数据源上；点只有矢量数据源上的小标，线不叠加', () => {
    const group = overlaid(initial);
    const own = idsOf(group).filter(id => id === dltb || id.startsWith(`${dltb}-`));

    expect(own).toStrictEqual([dltb, ...ids]);
    for (const id of vectorIds) {
      const found = group.layers.find(item => item.id === id);
      expect(found && 'source' in found && found.source).toBe(dltb);
      expect(found && 'source-layer' in found && found['source-layer']).toBe('bgdc_dltb_2022');
    }
    const badgeLayer = group.layers.find(item => item.id === badge);
    expect(badgeLayer && 'source' in badgeLayer && badgeLayer.source).toBe(resourceBadgeSourceId('bgdc_dltb'));
    expect(badgeLayer).not.toHaveProperty('source-layer');
    expect(group.sources[resourceBadgeSourceId('bgdc_dltb')]).toStrictEqual({ type: 'geojson', data: NO_POINTS });
    // 点上的空置是默认的小标（红色五角星），画在点自己的矢量数据源上；线没有叠加图层；点、线都没有徽标数据源
    const gyssp = resourceSourceId('csxhjctb_gyssp');
    expect(idsOf(group).filter(id => id.includes('overlay') && !id.startsWith(dltb))).toStrictEqual([
      `${gyssp}-overlay-vacant-badge`,
      `${resourceSourceId(TAGS.code)}-overlay-vacant-hit`,
      `${resourceSourceId(TAGS.code)}-overlay-vacant-casing`,
      `${resourceSourceId(TAGS.code)}-overlay-vacant`,
      `${resourceSourceId(TAGS.code)}-overlay-vacant-badge`
    ]);
    const star = group.layers.find(item => item.id === `${gyssp}-overlay-vacant-badge`);
    expect(star && 'source' in star && star.source).toBe(gyssp);
    expect(star && 'source-layer' in star && star['source-layer']).toBe('csxhjctb_gyssp_2025');
    expect(Object.keys(group.sources).filter(id => id.endsWith('-badges'))).toStrictEqual([
      resourceBadgeSourceId(TAGS.code),
      resourceBadgeSourceId('bgdc_dltb')
    ]);
    expect(group.images?.[shapeImageId('circle')]).toBeDefined();
    expect(group.images?.[shapeImageId('star')]).toBeDefined();
    expect(validateStyleMin({ version: 8, sources: group.sources, layers: [...group.layers] })).toStrictEqual([]);
  });

  it('只画命中的面，同时按要素过滤（ADR 0173）：过滤掉空置时叠加项也不画；徽标的点按同样的条件过滤', () => {
    const group = overlaid(initial);
    expect(drawing(group, 'Polygon', { status: '空置' })).toEqual(expect.arrayContaining(vectorIds));
    expect(drawing(group, 'Polygon', { status: '在用' }).filter(id => id.includes('overlay'))).toStrictEqual([]);
    expect(drawing(group, 'LineString', { status: '空置' }).filter(id => vectorIds.includes(id))).toStrictEqual([]);
    expect(pointsDrawn(group, { status: '空置' })).toContain(badge);
    expect(pointsDrawn(group, { status: '在用' })).not.toContain(badge);

    const tags = resourceSourceId(TAGS.code);
    const filtered = overlaid(withDisplay(initial, TAGS.code, { filter: { status: ['在用'] } }));
    expect(drawing(filtered, 'Polygon', { status: '空置' }).filter(id => id.startsWith(`${tags}-overlay`))).toStrictEqual(
      []
    );
    expect(pointsDrawn(filtered, { status: '空置' }).filter(id => id.startsWith(`${tags}-overlay`))).toStrictEqual([]);
    expect(validateStyleMin({ version: 8, sources: filtered.sources, layers: [...filtered.layers] })).toStrictEqual([]);
  });

  it('透明度乘在线和徽标上，徽标的图标和字不低于 10%（SDF，ADR 0159）；承载层总是 0，不画；点资源的图层没有字的透明度', () => {
    const half = overlaid(withDisplay(initial, 'bgdc_dltb', { opacity: 0.5 }));
    expect(paintOf(half, hit)).toMatchObject({ 'fill-opacity': 0 });
    expect(paintOf(overlaid(initial), hit)).toMatchObject({ 'fill-opacity': 0 });
    expect(paintOf(half, casing)).toMatchObject({ 'line-opacity': 0.5 });
    expect(paintOf(half, outline)).toMatchObject({ 'line-opacity': 0.5 });
    expect(paintOf(half, badge)).toMatchObject({ 'icon-opacity': 0.5, 'text-opacity': 0.5 });
    const faint = overlaid(withDisplay(initial, 'bgdc_dltb', { opacity: 0.05 }));
    expect(paintOf(faint, badge)).toMatchObject({ 'icon-opacity': 0.1, 'text-opacity': 0.1 });
    expect(paintOf(overlaid(withDisplay(initial, 'bgdc_dltb', { opacity: 0 })), badge)).toMatchObject({
      'icon-opacity': 0,
      'text-opacity': 0
    });
    expect(Object.keys(paintOf(half, resourceSourceId('csxhjctb_gyssp')) ?? {})).not.toContain('text-opacity');
  });

  it('徽标图层的级别跟着资源', () => {
    const minzoomed = catalogOf(YJJBNTTB);
    const state = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, minzoomed));
    const group = resourcesGroup({
      state,
      invalid: new Map(),
      tileBase: TILE_BASE,
      overlaysOf: testOverlaysOf({ bgdc_yjjbnttb: [VACANT] })
    });
    const found = group.layers.find(item => item.id === `${resourceSourceId('bgdc_yjjbnttb')}-overlay-vacant-badge`);
    expect(found?.minzoom).toBe(8);
  });

  it('徽标数据源：锚点的键和这一年对得上时用存下的数据，否则是 NO_POINTS（同一个对象）', () => {
    const data = { type: 'FeatureCollection' as const, features: [] };
    const stored = (key: string): BadgeAnchors =>
      new Map([['bgdc_dltb', { key, anchors: new Map(), data }]]);

    const matched = badgeSource(stored(badgeKeyOf('bgdc_dltb', 2022)));
    expect(matched?.type === 'geojson' && matched.data).toBe(data);
    const stale = badgeSource(stored(badgeKeyOf('bgdc_dltb', 2021)));
    expect(stale?.type === 'geojson' && stale.data).toBe(NO_POINTS);
    const none = badgeSource();
    expect(none?.type === 'geojson' && none.data).toBe(NO_POINTS);
  });

  it('锚点的键随年份变，不随专题、透明度、过滤变（只取瓦片集和瓦片图层名）', () => {
    expect(badgeKeyOf('csxhjctb_cya', 2026)).not.toBe(badgeKeyOf('csxhjctb_cya', 2025));
    expect(badgeKeyOf('csxhjctb_cya', 2026)).toBe(badgeKeyOf('csxhjctb_cya', 2026));
  });

  it('要放徽标的资源：画在地图上、校验通过、有画徽标的叠加项的面，从上到下；隐藏、校验没过、点线、徽标为 null 的不算', () => {
    expect(overlayBadgeTargets(initial, new Map(), overlaysOf)).toStrictEqual([
      {
        code: 'bgdc_dltb',
        sourceId: dltb,
        hitLayerIds: [hit],
        key: badgeKeyOf('bgdc_dltb', 2022),
        minzoom: undefined
      },
      {
        code: TAGS.code,
        sourceId: resourceSourceId(TAGS.code),
        hitLayerIds: [`${resourceSourceId(TAGS.code)}-overlay-vacant-hit`],
        key: badgeKeyOf(TAGS.code, 2026),
        minzoom: undefined
      }
    ]);
    const codes = (state: ResourceLayersState, invalid: ReadonlyMap<string, unknown>, of = overlaysOf) =>
      overlayBadgeTargets(state, invalid, of).map(({ code }) => code);
    expect(codes(withDisplay(initial, 'bgdc_dltb', { checked: false }), new Map())).toStrictEqual([TAGS.code]);
    expect(codes(initial, new Map([[TAGS.code, ['坏了']]]))).toStrictEqual(['bgdc_dltb']);
    const noBadge = testOverlaysOf({ bgdc_dltb: [{ ...VACANT, badge: null }], [TAGS.code]: [VACANT] });
    expect(codes(initial, new Map(), noBadge)).toStrictEqual([TAGS.code]);
    // 透明度、过滤不影响
    const faded = withDisplay(initial, 'bgdc_dltb', { opacity: 0, filter: { status: ['在用'] } });
    expect(codes(faded, new Map())).toStrictEqual(['bgdc_dltb', TAGS.code]);
  });

  it('统一配色、按类别配色都有叠加项；用户覆盖改描边：实线不设线型，无描边时只剩承载层和徽标', () => {
    const uniform = overlaid(initial, () => ({ mode: 'uniform' }));
    expect(idsOf(uniform)).toEqual(expect.arrayContaining(ids));

    const solid = overlaid(initial, code =>
      code === 'bgdc_dltb' ? { overlays: { vacant: { outline: { outlineDash: 'solid' } } } } : undefined
    );
    const line = solid.layers.find(item => item.id === outline);
    expect(line && 'paint' in line && line.paint && 'line-dasharray' in line.paint).toBe(false);

    const none = overlaid(initial, code =>
      code === 'bgdc_dltb' ? { overlays: { vacant: { outline: { outlineWidth: 0 } } } } : undefined
    );
    expect(idsOf(none).filter(id => id.startsWith(`${dltb}-overlay`))).toStrictEqual([hit, badge]);
  });

  it('叠加项的图层不算画出要素本身的图层（框选的估数不数它），能反查是哪个叠加项；三维插槽仍是资源的主图层', () => {
    for (const id of ids) {
      expect(isResourceBodyLayer('bgdc_dltb', id)).toBe(false);
      expect(overlayIdOfLayer('bgdc_dltb', id)).toBe('vacant');
    }
    // 徽标数据源的 ID 既不是主图层也不是叠加项
    expect(isResourceBodyLayer('bgdc_dltb', resourceBadgeSourceId('bgdc_dltb'))).toBe(false);
    expect(overlayIdOfLayer('bgdc_dltb', resourceBadgeSourceId('bgdc_dltb'))).toBeNull();
    expect(overlayIdOfLayer('bgdc_dltb', dltb)).toBeNull();
    expect(overlayIdOfLayer('bgdc_dltb', `${dltb}-outline-dotted`)).toBeNull();
    expect(overlayIdOfLayer('bgdc_cjdcq', hit)).toBeNull();
    expect(lowestLayerOf(initial, new Map(), ['bgdc_dltb'])).toBe(dltb);
  });

  it('校验时叠加项的图层（包括徽标）和资源的一起校验', () => {
    expect(validateCatalog(TAGGED, TILE_BASE, resourceStyle, overlaysOf)).toStrictEqual(new Map());
    const broken = testOverlaysOf({ bgdc_dltb: [{ ...VACANT, badge: { shape: 'circle', color: '不是颜色' } }] });
    expect([...validateCatalog(TAGGED, TILE_BASE, resourceStyle, broken).keys()]).toStrictEqual(['bgdc_dltb']);
  });
});

// 公用设施点的主图层的填充色按要素求值
function pointFillAt(derived: StyleGroup, properties: Record<string, string>): string {
  const found = layerOf(derived, 'csxhjctb_gyssp');
  const color = found.type === 'symbol' ? found.paint?.['icon-color'] : undefined;
  return String(paintValueOf('symbol', 'icon-color', color, properties));
}

describe('点的改色', () => {
  // 点和面都登记"停用"：只有点改色，面上什么也不画
  const tinted = testOverlaysOf({ csxhjctb_gyssp: [GREYED], bgdc_dltb: [GREYED] });
  const TINTED = catalogOf(DLTB, GYSSP);
  const initial = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, TINTED));
  const gyssp = resourceSourceId('csxhjctb_gyssp');
  const group = (
    state: ResourceLayersState = initial,
    overrideOf: SymbolOverrideOf = () => undefined,
    overlaysOf: ValueOverlaysOf = tinted
  ) => resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overrideOf, overlaysOf });
  const plain = (state: ResourceLayersState = initial, overrideOf: SymbolOverrideOf = () => undefined) =>
    group(state, overrideOf, testOverlaysOf({}));

  it('命中的点画成改过的颜色，别的点照旧按类别、统一配色上色；只有主图层，不加图层，仍是本体图层', () => {
    const derived = group();

    expect(pointFillAt(derived, { cc: '080901', status: '停用' })).toBe(normalizeColor('#9AA0A6'));
    expect(pointFillAt(derived, { cc: '080905', status: '停用' })).toBe(normalizeColor('#9AA0A6'));
    expect(pointFillAt(derived, { cc: '080901', status: '在用' })).toBe(pointFillAt(plain(), { cc: '080901' }));
    expect(pointFillAt(derived, { cc: '080905' })).toBe(pointFillAt(plain(), { cc: '080905' }));
    expect(pointFillAt(plain(), { cc: '080901' })).not.toBe(pointFillAt(plain(), { cc: '080905' }));

    const uniform = group(initial, () => ({ mode: 'uniform', uniform: { fillColor: '#123456' } }));
    expect(pointFillAt(uniform, { cc: '080901', status: '停用' })).toBe(normalizeColor('#9AA0A6'));
    expect(pointFillAt(uniform, { cc: '080901' })).toBe(normalizeColor('#123456'));

    expect(idsOf(derived).filter(id => id.startsWith(gyssp))).toStrictEqual([gyssp]);
    expect(isResourceBodyLayer('csxhjctb_gyssp', gyssp)).toBe(true);
    expect(validateStyleMin({ version: 8, sources: derived.sources, layers: [...derived.layers] })).toStrictEqual([]);
  });

  it('改色的颜色跟着覆盖（叠加项的 tint 部分）变', () => {
    const changed = group(initial, code =>
      code === 'csxhjctb_gyssp' ? { overlays: { greyed: { tint: { fillColor: '#000000' } } } } : undefined
    );

    expect(pointFillAt(changed, { cc: '080901', status: '停用' })).toBe(normalizeColor('#000000'));
  });

  it('只换填充：形状、大小、描边、透明度、过滤和不改色时一样；面登记了改色不生效', () => {
    const half = withDisplay(initial, 'csxhjctb_gyssp', { opacity: 0.5, filter: { [CLASS_FIELD]: ['080901'] } });
    const tintedLayer = layerOf(group(half), 'csxhjctb_gyssp');
    const plainLayer = layerOf(plain(half), 'csxhjctb_gyssp');

    expect(tintedLayer.type === 'symbol' && tintedLayer.layout).toStrictEqual(
      plainLayer.type === 'symbol' && plainLayer.layout
    );
    expect('filter' in tintedLayer && tintedLayer.filter).toStrictEqual('filter' in plainLayer && plainLayer.filter);
    expect({ ...paintOf(group(half), gyssp), 'icon-color': null }).toStrictEqual({
      ...paintOf(plain(half), gyssp),
      'icon-color': null
    });
    expect(paintOf(group(half), gyssp)).toMatchObject({ 'icon-opacity': 0.5 });

    const dltb = resourceSourceId('bgdc_dltb');
    const onFill = group().layers.filter(({ id }) => id === dltb || id.startsWith(`${dltb}-`));
    expect(onFill).toStrictEqual(plain().layers.filter(({ id }) => id === dltb || id.startsWith(`${dltb}-`)));
  });

  it('校验时改色和资源的图层一起校验：颜色写错时这个资源不合法', () => {
    expect(validateCatalog(TINTED, TILE_BASE, resourceStyle, tinted)).toStrictEqual(new Map());
    const broken = testOverlaysOf({ csxhjctb_gyssp: [{ ...GREYED, tint: { color: '不是颜色' } }] });
    expect([...validateCatalog(TINTED, TILE_BASE, resourceStyle, broken).keys()]).toStrictEqual(['csxhjctb_gyssp']);
  });
});

// 资源自己的矢量数据源上画得出这个点的图层
function vectorPointsDrawn(group: StyleGroup, code: string, properties: Record<string, unknown>): string[] {
  return group.layers
    .filter(
      item =>
        'source' in item &&
        item.source === resourceSourceId(code) &&
        'filter' in item &&
        featureFilter(item.filter, item.id).filter({ zoom: 12 }, { type: 'Point', properties })
    )
    .map(({ id }) => id);
}

describe('点的小标', () => {
  const starred = testOverlaysOf({ csxhjctb_gyssp: [STARRED] });
  const initial = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, GYSSP)));
  const gyssp = resourceSourceId('csxhjctb_gyssp');
  const star = `${gyssp}-overlay-starred-badge`;
  const group = (state: ResourceLayersState = initial) =>
    resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overlaysOf: starred });
  // 小标在某个透明度下的 paint
  const opacityAt = (opacity: number) => paintOf(group(withDisplay(initial, 'csxhjctb_gyssp', { opacity })), star);

  it('接在点图层后面，只画命中、没被过滤掉的点；多值属性按"包含"', () => {
    const derived = group();

    expect(idsOf(derived).filter(id => id.startsWith(gyssp))).toStrictEqual([gyssp, star]);
    expect(vectorPointsDrawn(derived, 'csxhjctb_gyssp', { cc: '080901', tags: '重点' })).toStrictEqual([gyssp, star]);
    expect(vectorPointsDrawn(derived, 'csxhjctb_gyssp', { cc: '080901', tags: '示范/重点' })).toContain(star);
    expect(vectorPointsDrawn(derived, 'csxhjctb_gyssp', { cc: '080901', tags: '重点工程' })).toStrictEqual([gyssp]);
    expect(vectorPointsDrawn(derived, 'csxhjctb_gyssp', { cc: '080901' })).toStrictEqual([gyssp]);

    // 要素过滤滤掉这一类时点和小标都不画
    const filtered = group(withDisplay(initial, 'csxhjctb_gyssp', { filter: { [CLASS_FIELD]: ['080905'] } }));
    expect(vectorPointsDrawn(filtered, 'csxhjctb_gyssp', { cc: '080901', tags: '重点' })).toStrictEqual([]);
    expect(vectorPointsDrawn(filtered, 'csxhjctb_gyssp', { cc: '080905', tags: '重点' })).toStrictEqual([gyssp, star]);
    expect(validateStyleMin({ version: 8, sources: filtered.sources, layers: [...filtered.layers] })).toStrictEqual([]);
  });

  it('透明度乘在小标上，不低于 10%（SDF），0 时不画；没有字的透明度', () => {
    expect(opacityAt(0.5)).toMatchObject({ 'icon-opacity': 0.5 });
    expect(opacityAt(0.05)).toMatchObject({ 'icon-opacity': 0.1 });
    expect(opacityAt(0)).toMatchObject({ 'icon-opacity': 0 });
    expect(Object.keys(opacityAt(0.5) ?? {})).not.toContain('text-opacity');
  });

  it('小标的图层不算画出要素本身的图层，能反查是哪个叠加项；插槽仍是主图层，不建徽标数据源、不放面的徽标', () => {
    expect(isResourceBodyLayer('csxhjctb_gyssp', star)).toBe(false);
    expect(overlayIdOfLayer('csxhjctb_gyssp', star)).toBe('starred');
    expect(lowestLayerOf(initial, new Map(), ['csxhjctb_gyssp'])).toBe(gyssp);
    expect(Object.keys(group().sources)).not.toContain(resourceBadgeSourceId('csxhjctb_gyssp'));
    expect(overlayBadgeTargets(initial, new Map(), starred)).toStrictEqual([]);
  });

  it('校验时小标和资源的图层一起校验：颜色写错时这个资源不合法', () => {
    const catalog = catalogOf(DLTB, GYSSP);
    expect(validateCatalog(catalog, TILE_BASE, resourceStyle, starred)).toStrictEqual(new Map());
    const broken = testOverlaysOf({ csxhjctb_gyssp: [{ ...STARRED, badge: { shape: 'star', color: '不是颜色' } }] });
    expect([...validateCatalog(catalog, TILE_BASE, resourceStyle, broken).keys()]).toStrictEqual(['csxhjctb_gyssp']);
  });
});

// 登记了拉伸的面：甲类用花纹、乙类用虚线描边，平面拆出纹理、描边图层
const patterned: SymbolOverrideOf = code =>
  code === EXTRUDED_CODE
    ? { items: { a: { fillStyle: 'diagonal' }, b: { outlineWidth: 'L', outlineDash: 'dashed' } } }
    : undefined;

// 图层除了类型、样式以外的部分：数据源、瓦片图层名、过滤、级别
const placement = (item: LayerSpecification) =>
  Object.fromEntries(Object.entries(item).filter(([key]) => !['type', 'paint', 'layout'].includes(key)));

describe('三维拉伸', () => {
  const EXTRUDED = layer(EXTRUDED_CODE, 'Polygon', 2026);
  const catalog = catalogOf(DLTB, EXTRUDED, HYDL);
  const shown = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalog));
  const state = withDisplay(shown, EXTRUDED_CODE, { opacity: 0.6, filter: { [CLASS_FIELD]: ['a'] } });
  const main = resourceSourceId(EXTRUDED_CODE);
  const group = (extruded?: boolean, overrideOf?: SymbolOverrideOf) =>
    resourcesGroup({
      state,
      invalid: new Map(),
      tileBase: TILE_BASE,
      ...(overrideOf ? { overrideOf } : {}),
      ...(extruded === undefined ? {} : { extruded })
    });
  const othersOf = (derived: StyleGroup) => derived.layers.filter(({ id }) => !id.startsWith(main));

  it('三维：登记了拉伸的面换成同 ID 的 fill-extrusion，数据源、过滤、级别同平面，资源的透明度写在 fill-extrusion-opacity', () => {
    const flat = group(false);
    const solid = group(true);

    expect(layerOf(flat, EXTRUDED_CODE).type).toBe('fill');
    expect(layerOf(group(), EXTRUDED_CODE).type).toBe('fill');
    expect(layerOf(solid, EXTRUDED_CODE).type).toBe('fill-extrusion');
    expect(placement(layerOf(solid, EXTRUDED_CODE))).toStrictEqual(placement(layerOf(flat, EXTRUDED_CODE)));
    expect(layerOf(solid, EXTRUDED_CODE)).toMatchObject({ paint: { 'fill-extrusion-opacity': 0.6 } });
    expect(solid.sources).toStrictEqual(flat.sources);
    expect(validateStyleMin({ version: 8, sources: solid.sources, layers: [...solid.layers] })).toStrictEqual([]);
  });

  it('只画面、按要素过滤：过滤同平面', () => {
    const solid = layerOf(group(true), EXTRUDED_CODE);
    const drawn = (type: 'Polygon' | 'MultiPolygon' | 'LineString', kind: string) =>
      'filter' in solid && featureFilter(solid.filter, solid.id).filter({ zoom: 16 }, { type, properties: { kind } });

    const cases = [drawn('Polygon', 'a'), drawn('MultiPolygon', 'a'), drawn('Polygon', 'b'), drawn('LineString', 'a')];
    expect(cases).toStrictEqual([true, true, false, false]);
  });

  it('改了花纹、描边时平面拆出纹理、描边图层，三维只有主图层；别的资源二三维一样', () => {
    const flat = group(false, patterned);
    const solid = group(true, patterned);

    expect(idsOf(flat).filter(id => id.startsWith(main))).toStrictEqual([
      main,
      `${main}-pattern`,
      `${main}-outline`,
      `${main}-outline-dashed`
    ]);
    expect(idsOf(solid).filter(id => id.startsWith(main))).toStrictEqual([main]);
    expect(othersOf(solid)).toStrictEqual(othersOf(flat));
    expect(solid.images).toBeUndefined();
  });

  it('拉伸的主图层仍是画出要素本身的图层（框选估数），三维插槽仍是它', () => {
    expect(isResourceBodyLayer(EXTRUDED_CODE, main)).toBe(true);
    expect(lowestLayerOf(state, new Map(), [EXTRUDED_CODE], patterned)).toBe(layerOf(group(true), EXTRUDED_CODE).id);
  });

  it('校验：登记了拉伸的面再按拉伸的样子逐个专题校验，原因前面写"三维："；平面合法、拉伸不合法时也记下', () => {
    const extrusion = { height: 'top', floors: 'levels', storey: '四米' as unknown as number };
    const brokenOf = (style: ResourceStyle) => (code: string) =>
      code === EXTRUDED_CODE ? { ...style, extrusion } : resourceStyle(code);
    const themed: ResourceStyle = {
      ...resourceStyle(EXTRUDED_CODE),
      themes: { label: '类型', others: [{ id: 'tone', label: '色调', color: { kind: 'landuse-code' } }] }
    };

    expect(validateCatalog(catalog, TILE_BASE)).toStrictEqual(new Map());
    const plain = validateCatalog(catalog, TILE_BASE, brokenOf(resourceStyle(EXTRUDED_CODE))).get(EXTRUDED_CODE) ?? [];
    expect(plain.length).toBeGreaterThan(0);
    expect(plain.every(reason => reason.startsWith('三维：'))).toBe(true);
    const reasons = validateCatalog(catalog, TILE_BASE, brokenOf(themed)).get(EXTRUDED_CODE) ?? [];
    expect(reasons.some(reason => reason.startsWith('三维：色调：'))).toBe(true);
    expect(reasons.every(reason => reason.startsWith('三维：'))).toBe(true);
  });

  it('校验：线、点登记了拉伸不按拉伸校验', () => {
    const extrusion = { height: 'top', floors: 'levels', storey: '四米' as unknown as number };
    const styleOf = (code: string) =>
      code === 'csxhjctb_hydl' ? { ...resourceStyle(code), extrusion } : resourceStyle(code);

    expect(validateCatalog(catalog, TILE_BASE, styleOf)).toStrictEqual(new Map());
  });
});
