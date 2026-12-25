// @vitest-environment node
import { featureFilter, type LayerSpecification, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { type StyleGroup, SWIPE_METADATA_KEY } from '@mx/map-core';
import { describe, expect, it, vi } from 'vitest';
import type { ResourceTreeCategory, ResourceTreeLayer } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import { OTHER_ITEM } from './classification';
import { type FeatureFilter, featurePasses, NO_FILTER } from './feature-filter';
import { CLASS_FIELD, filterFieldsOf, type FilterFieldsOf, registeredFilterField } from './filter-fields';
import {
  addedCodes,
  defaultSwipeSide,
  drawnYears,
  EMPTY_RESOURCE_LAYERS,
  isDrawn,
  mergeDisplayState,
  isResourceBodyLayer,
  labelTargetOf,
  lowestLayerOf,
  overlayIdOfLayer,
  parseResourceLayerId,
  type ResourceDisplay,
  type ResourceLayersState,
  resourceLabelsGroup,
  resourcesGroup,
  shownYear,
  resourceSourceId,
  resourceTileBase,
  validateCatalog,
  withAdded,
  withMoved,
  withRemoved,
  withYearAdded,
  withYearChecked,
  withYearMoved,
  withYearRemoved
} from './resource-layers';
import { BLANK_PATTERN_IMAGE_ID, patternImageId, patternImages } from './fill-patterns';
import { resourceLabelLayer } from './labels';
import { POINT_SHAPE_NAMES, shapeImageId } from './point-shapes';
import type { ResourceSymbolOverride, SymbolOverrideOf } from './resource-symbols';
import { fromStoredResourceLayers } from './resource-layers-preference';
import { fixedModeOf, type ResourceStyle, resourceStyle } from './style-registry';
import { EXTRUDED_CODE } from './test-extrusion';
import { normalizeColor, paintValueOf } from './test-expression';
import { STATUS_CODE, STATUS_FIELD } from './test-filter-fields';
import { GREYED, STARRED, testOverlaysOf, VACANT } from './test-overlays';
import type { ValueOverlaysOf } from './value-overlays';
import { yearColor } from './year-styles';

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

// 各资源最新的一年：默认画的就是它，图层 ID 带年份（ADR 0195）
const LATEST = new Map<string, number>();

function idOf(code: string, year = LATEST.get(code)): string {
  if (year === undefined) {
    throw new Error(`没有资源 ${code}`);
  }
  return resourceSourceId(code, year);
}

const TILE_BASE = 'http://localhost:5173/backend/api/tiles/';

function layer(code: string, geoType: ResourceTreeLayer['geoType'], ...yearList: [number, ...number[]]) {
  // 用例里换了年份的同名资源不改：ID 按模块顶上的那份
  if (!LATEST.has(code)) {
    LATEST.set(code, Math.max(...yearList));
  }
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

// 年份轮廓的图层
const outlines = (derived: StyleGroup) => derived.layers.filter(({ id }) => id.endsWith('-year-outline')).map(({ id }) => id);

// 打开年份轮廓（默认关，ADR 0197）的资源覆盖
const OUTLINED = { yearOutline: { visible: true } } as const;
function deriveOutlined(state: ResourceLayersState, codes: readonly string[]) {
  return resourcesGroup({
    state,
    invalid: new Map(),
    tileBase: TILE_BASE,
    overrideOf: code => (codes.includes(code) ? OUTLINED : undefined)
  });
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

function layerOf(group: StyleGroup, code: string, year?: number): LayerSpecification {
  const found = group.layers.find(({ id }) => id === idOf(code, year));
  if (!found) {
    throw new Error(`分组里没有 ${code} 的图层`);
  }
  return found;
}

describe('ID 与地址', () => {
  it('数据源和图层的 ID 以分组名为前缀', () => {
    expect(resourceSourceId('bgdc_dltb', 2022)).toBe('resources-bgdc_dltb@2022');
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
      years: [{ year: 2022, checked: true }],
      labeled: false,
      filter: NO_FILTER
    });
    expect(state.displays.get('csxhjctb_hydl')).toStrictEqual({
      added: false,
      checked: false,
      opacity: 1,
      years: [{ year: 2025, checked: true }],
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
      years: [{ year: 2025, checked: true }],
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
      years: [{ year: 2024, checked: true }],
      labeled: false,
      filter: NO_FILTER
    });
  });

  it('年份（ADR 0195）：只留资源还有的年份，一个都不剩时改用最新的一年；都还有时不换对象', () => {
    let state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);
    state = withDisplay(state, 'csxhjctb_hydl', {
      years: [
        { year: 2024, checked: false },
        { year: 2023, checked: true }
      ]
    });
    state = withDisplay(state, 'bgdc_cjdcq', { years: [{ year: 2023, checked: true }] });
    const kept = state.displays.get('csxhjctb_hydl');
    const catalog = catalogOf(DLTB, layer('bgdc_cjdcq', 'Polygon', 2024, 2025), layer('csxhjctb_hydl', 'Line', 2023, 2025));

    const next = mergeDisplayState(state, catalog);

    expect(next.displays.get('csxhjctb_hydl')?.years).toStrictEqual([{ year: 2023, checked: true }]);
    expect(next.displays.get('bgdc_cjdcq')?.years).toStrictEqual([{ year: 2025, checked: true }]);
    expect(mergeDisplayState(state, catalogOf(DLTB, CJDCQ, HYDL)).displays.get('csxhjctb_hydl')).toBe(kept);
  });
});

// test_status 的条件
const statusFilterOf = (state: ResourceLayersState) => state.displays.get(STATUS_CODE)?.filter;

// 存下的一套只有 test_status：filter 不给时是登记默认勾选以前存下的
const storedStatus = (filter?: Record<string, readonly string[]>) =>
  fromStoredResourceLayers({
    displays: { [STATUS_CODE]: { added: true, checked: true, opacity: 1, years: [{ year: 2026, checked: true }], ...(filter ? { filter } : {}) } },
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
      years: [{ year: 2026, checked: true }],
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
    const display = { added: true, checked: true, opacity: 1, years: [{ year: 2022, checked: true }], labeled: false, filter: NO_FILTER };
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
      years: [{ year: 2022, checked: true }],
      labeled: false,
      filter: NO_FILTER
    });

    state = withAdded(state, ['bgdc_dltb']);
    expect(addedCodes(state)).toStrictEqual(['bgdc_dltb', 'csxhjctb_hydl']);
    expect(state.displays.get('bgdc_dltb')).toStrictEqual({
      added: true,
      checked: true,
      opacity: 0.5,
      years: [{ year: 2022, checked: true }],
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

    expect(group.layers.map(({ id }) => id)).toStrictEqual(['resources-csxhjctb_hydl@2025', 'resources-csxhjctb_gyssp@2025']);
    expect(Object.keys(group.sources)).toStrictEqual(['resources-csxhjctb_hydl@2025', 'resources-csxhjctb_gyssp@2025']);
  });

  it('数据源：瓦片地址按选中的年份，最大级别 15；有最小显示级别的资源，数据源和图层用同一个级别', () => {
    let state = checkAll(initial);
    state = withDisplay(state, 'csxhjctb_hydl', { years: [{ year: 2023, checked: true }] });

    const group = derive(state);

    expect(group.sources['resources-csxhjctb_hydl@2023']).toStrictEqual({
      type: 'vector',
      tiles: [`${TILE_BASE}csxhjctb_hydl_2023/{z}/{x}/{y}.pbf`],
      maxzoom: 15
    });
    expect(layerOf(group, 'csxhjctb_hydl', 2023)).toMatchObject({ 'source-layer': 'csxhjctb_hydl_2023' });
    expect(layerOf(group, 'csxhjctb_hydl', 2023).minzoom).toBeUndefined();
  });

  it('有最小显示级别的资源，数据源和图层用同一个级别', () => {
    const group = derive(checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(LRDL))));

    expect(group.sources['resources-csxhjctb_lrdl@2026']).toMatchObject({ minzoom: 9, maxzoom: 15 });
    expect(layerOf(group, 'csxhjctb_lrdl').minzoom).toBe(9);
  });

  it('级别跟着目录走：部署的配置改了就用新的，配置里没写的数据源和图层都不设（ADR 0137）', () => {
    const tree: ResourceTreeCategory[] = [{ code: null, name: '测试', children: [LRDL, YJJBNTTB] }];
    const catalog = buildCatalog(tree, { csxhjctb_lrdl: 12 });

    const group = derive(checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalog)));

    expect(group.sources['resources-csxhjctb_lrdl@2026']).toMatchObject({ minzoom: 12 });
    expect(layerOf(group, 'csxhjctb_lrdl').minzoom).toBe(12);
    expect(group.sources['resources-bgdc_yjjbnttb@2025']).toMatchObject({ maxzoom: 15 });
    expect(group.sources['resources-bgdc_yjjbnttb@2025']).not.toHaveProperty('minzoom');
    expect(layerOf(group, 'bgdc_yjjbnttb')).not.toHaveProperty('minzoom');
  });

  it('地类图斑带 promoteId；瓦片图层名默认等于瓦片集名（2026-11-01 探查，城镇村等用地不再是例外）', () => {
    const state = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, CZCDYD)));

    const group = derive(state);

    expect(group.sources['resources-bgdc_dltb@2022']).toMatchObject({ promoteId: 'bsm' });
    expect(group.sources['resources-bgdc_czcdyd@2022']).not.toHaveProperty('promoteId');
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
    const parts = group.layers.filter(({ id }) => id === idOf(code) || id.startsWith(`${idOf(code)}-`));

    expect(parts.map(({ id }) => id)).toStrictEqual([
      idOf(code),
      `${idOf(code)}-pattern`,
      `${idOf(code)}-outline`
    ]);
    const main = layerOf(group, code);
    for (const part of parts) {
      expect(part).toMatchObject({
        source: idOf(code),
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
      const id = idOf(code);
      return group.layers.map(item => item.id).filter(layerId => layerId === id || layerId.startsWith(`${id}-`));
    };
    const bodyOf = (code: string) => layersOf(code).filter(id => isResourceBodyLayer(code, id));

    expect(layersOf('bgdc_dltb')).toContain('resources-bgdc_dltb@2022-outline-dotted');
    expect(bodyOf('bgdc_dltb')).toStrictEqual(['resources-bgdc_dltb@2022']);
    expect(layersOf('bgdc_cjdcq')).toStrictEqual([
      'resources-bgdc_cjdcq@2024',
      'resources-bgdc_cjdcq@2024-pattern',
      'resources-bgdc_cjdcq@2024-outline'
    ]);
    expect(bodyOf('bgdc_cjdcq')).toStrictEqual(['resources-bgdc_cjdcq@2024']);
    expect(bodyOf('csxhjctb_hydl')).toStrictEqual(layersOf('csxhjctb_hydl'));
    expect(bodyOf('csxhjctb_hydl')).toHaveLength(3);
    expect(bodyOf('csxhjctb_gyssp')).toStrictEqual(['resources-csxhjctb_gyssp@2025']);
    expect(isResourceBodyLayer('bgdc_dltb', 'resources-bgdc_dltb_czc@2022')).toBe(false);
    expect(isResourceBodyLayer('bgdc_dltb', 'resources-bgdc_cjdcq@2024')).toBe(false);
  });

  it('按线型拆层（ADR 0046）：其他线型的图层 ID 加后缀，在几何过滤之外按要素的线型过滤，共用数据源，透明度乘在每个图层上', () => {
    const state = withDisplay(checkAll(initial), 'csxhjctb_hydl', { opacity: 0.6 });
    const overrides: Record<string, ResourceSymbolOverride> = { csxhjctb_hydl: { items: { 水渠: { dash: 'dashed' } } } };
    const group = resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overrideOf: code => overrides[code] });
    const parts = group.layers.filter(({ id }) => id.startsWith('resources-csxhjctb_hydl@2025'));
    const drawn = (type: 'LineString' | 'Polygon', properties: Record<string, string>) =>
      parts
        .filter(item => 'filter' in item && featureFilter(item.filter, item.id).filter({ zoom: 12 }, { type, properties }))
        .map(({ id }) => id);

    expect(parts.map(({ id }) => id)).toStrictEqual(['resources-csxhjctb_hydl@2025', 'resources-csxhjctb_hydl@2025-dashed']);
    expect(drawn('LineString', { ccn: '河流' })).toStrictEqual(['resources-csxhjctb_hydl@2025']);
    expect(drawn('LineString', { ccn: '水渠' })).toStrictEqual(['resources-csxhjctb_hydl@2025-dashed']);
    // 几何类型的过滤仍然生效
    expect(drawn('Polygon', { ccn: '水渠' })).toStrictEqual([]);
    expect(parts).toMatchObject([
      { source: 'resources-csxhjctb_hydl@2025', paint: { 'line-opacity': 0.6 } },
      { source: 'resources-csxhjctb_hydl@2025', paint: { 'line-opacity': 0.6, 'line-dasharray': [3, 2] } }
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
    expect(drawnBy(group, 'Polygon')).toStrictEqual(['resources-bgdc_cjdcq@2024', 'resources-bgdc_dltb@2022']);
    expect(drawnBy(group, 'LineString')).toStrictEqual(['resources-csxhjctb_hydl@2025', 'resources-bgdc_cjdcqjx@2022']);
    expect(drawnBy(group, 'Point')).toStrictEqual(['resources-csxhjctb_gyssp@2025']);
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
    group.layers.find(item => 'source' in item && item.source === idOf(code))?.id;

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
      'resources-csxhjctb_gyssp@2025'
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
        .filter(id => id !== 'resources-bgdc_cjdcqjx@2022')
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
    const display: ResourceDisplay = { added: true, checked: true, opacity: 1, years: [{ year: 2025, checked: true }], labeled: true, filter: NO_FILTER };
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

describe('多个年份（ADR 0195）', () => {
  const initial = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG));
  const hydl = required(initial.displays.get('csxhjctb_hydl'), '水域线层的显示状态');
  const hydlResource = required(CATALOG.resources.get('csxhjctb_hydl'), '水域线层');

  it('选上一年：插在第一个比它早的年份前面，显示；已经选了的不换对象；不是这个资源的年份时抛错', () => {
    const two = withYearAdded(hydl, hydlResource, 2023);

    expect(two.years).toStrictEqual([
      { year: 2025, checked: true },
      { year: 2023, checked: true }
    ]);
    expect(withYearAdded(two, hydlResource, 2024).years.map(({ year }) => year)).toStrictEqual([2025, 2024, 2023]);
    expect(withYearAdded(two, hydlResource, 2023)).toBe(two);
    // 用户排过的顺序不动：比谁都新的插在最前，夹在中间的按它前面第一个比它早的
    const moved = withYearMoved(two, 2023, 0);
    expect(withYearAdded(moved, hydlResource, 2024).years.map(({ year }) => year)).toStrictEqual([2024, 2023, 2025]);
    expect(() => withYearAdded(hydl, hydlResource, 2020)).toThrow('没有 2020 年的数据');
  });

  it('挪动一年（面板上拖动、上移下移）：只在这个资源的年份里换位置；位置不变时不换对象，没选、位置超出时抛错', () => {
    const three = withYearAdded(withYearAdded(hydl, hydlResource, 2023), hydlResource, 2024);

    expect(withYearMoved(three, 2023, 0).years.map(({ year }) => year)).toStrictEqual([2023, 2025, 2024]);
    expect(withYearMoved(three, 2025, 2).years.map(({ year }) => year)).toStrictEqual([2024, 2023, 2025]);
    expect(withYearMoved(three, 2024, 1)).toBe(three);
    expect(() => withYearMoved(three, 2022, 0)).toThrow('没有选 2022 年');
    expect(() => withYearMoved(three, 2023, 3)).toThrow(RangeError);
  });

  it('去掉一年：没选的不换对象，只剩一年时抛错', () => {
    const two = withYearAdded(hydl, hydlResource, 2023);

    expect(withYearRemoved(two, 2025).years).toStrictEqual([{ year: 2023, checked: true }]);
    expect(withYearRemoved(two, 2024)).toBe(two);
    expect(() => withYearRemoved(hydl, 2025)).toThrow('至少要选一个年份');
  });

  it('一年的显隐：值没变时不换对象，没选这一年时抛错；都隐藏时资源不算画着', () => {
    const two = withYearAdded(hydl, hydlResource, 2023);
    const hidden = withYearChecked(two, 2025, false);

    expect(hidden.years).toStrictEqual([
      { year: 2025, checked: false },
      { year: 2023, checked: true }
    ]);
    expect(withYearChecked(hidden, 2025, false)).toBe(hidden);
    expect(() => withYearChecked(two, 2024, true)).toThrow('没有选 2024 年');
    expect(drawnYears(hidden)).toStrictEqual([2023]);
    expect(drawnYears(withYearChecked(hidden, 2023, false))).toStrictEqual([]);
    expect(drawnYears({ ...two, checked: false })).toStrictEqual([]);
  });

  it('每个画着的年份一个数据源，同一资源新的年份画在上面；图层 ID 解析出资源、年份和后缀', () => {
    const two = withYearAdded(hydl, hydlResource, 2023);
    const state = { ...initial, displays: new Map([...initial.displays, ['csxhjctb_hydl', two]]) };

    const group = derive(state);
    const ids = group.layers.map(({ id }) => id).filter(id => id.includes('csxhjctb_hydl'));

    expect(Object.keys(group.sources).filter(id => id.includes('csxhjctb_hydl'))).toStrictEqual([
      'resources-csxhjctb_hydl@2023',
      'resources-csxhjctb_hydl@2025'
    ]);
    expect(ids.indexOf('resources-csxhjctb_hydl@2023')).toBeLessThan(ids.indexOf('resources-csxhjctb_hydl@2025'));
    expect(parseResourceLayerId('resources-csxhjctb_hydl@2023-dashed')).toStrictEqual({
      code: 'csxhjctb_hydl',
      year: 2023,
      suffix: 'dashed'
    });
    expect(parseResourceLayerId('resources-csxhjctb_hydl@2023')?.suffix).toBeNull();
    expect(parseResourceLayerId('region-clip')).toBeNull();
    expect(validateStyleMin({ version: 8, sources: group.sources, layers: group.layers.slice() })).toStrictEqual([]);
  });

  it('叠放按面板上年份的顺序：挪到上面的年份画在上面，年份轮廓跟着各自的年份', () => {
    const moved = withYearMoved(withYearAdded(hydl, hydlResource, 2023), 2023, 0);
    const state = { ...initial, displays: new Map([...initial.displays, ['csxhjctb_hydl', moved]]) };

    const ids = deriveOutlined(state, ['csxhjctb_hydl']).layers.map(({ id }) => id);

    expect(ids.indexOf('resources-csxhjctb_hydl@2025')).toBeLessThan(ids.indexOf('resources-csxhjctb_hydl@2023'));
    expect(ids).toContain('resources-csxhjctb_hydl@2025-year-outline');
    expect(ids.indexOf('resources-csxhjctb_hydl@2025-year-outline')).toBeLessThan(
      ids.indexOf('resources-csxhjctb_hydl@2023')
    );
    expect(shownYear(moved)).toBe(2023);
  });

  it('打开年份轮廓时每一年接一层年份色的轮廓（ADR 0196、0197）：本体都用资源的样式，细虚线，不是本体也不是叠加项', () => {
    const two = withYearAdded(hydl, hydlResource, 2023);
    const state = { ...initial, displays: new Map([...initial.displays, ['csxhjctb_hydl', two]]) };

    const group = deriveOutlined(state, ['csxhjctb_hydl']);
    const ids = group.layers.map(({ id }) => id);
    const paintById = (id: string) => group.layers.find(item => item.id === id)?.paint;

    expect(paintById('resources-csxhjctb_hydl@2025')).not.toHaveProperty('line-dasharray');
    expect(paintById('resources-csxhjctb_hydl@2023')).not.toHaveProperty('line-dasharray');
    for (const year of [2023, 2025]) {
      const id = `resources-csxhjctb_hydl@${year}-year-outline`;
      expect(paintById(id)).toStrictEqual({
        'line-color': yearColor(year),
        'line-width': 1,
        'line-dasharray': [3, 2],
        'line-opacity': two.opacity
      });
      // 接在这一年的图层后面、下一年的图层前面
      expect(ids.indexOf(id)).toBe(ids.indexOf(`resources-csxhjctb_hydl@${year}`) + 1);
      expect(isResourceBodyLayer('csxhjctb_hydl', id)).toBe(false);
      expect(overlayIdOfLayer('csxhjctb_hydl', id)).toBeNull();
    }
    expect(validateStyleMin({ version: 8, sources: group.sources, layers: [...group.layers] })).toStrictEqual([]);
    // 默认不画；只画一年时打开了也画（ADR 0197）；隐藏的一年不画
    expect(derive(state).layers.some(({ id }) => id.endsWith('-year-outline'))).toBe(false);
    const hidden = withYearChecked(two, 2023, false);
    const one = { ...initial, displays: new Map([...initial.displays, ['csxhjctb_hydl', hidden]]) };
    expect(outlines(deriveOutlined(one, ['csxhjctb_hydl']))).toStrictEqual(['resources-csxhjctb_hydl@2025-year-outline']);
  });

  it('单独设过的一年用自己的轮廓（ADR 0197）：颜色、开关各年分开，没设过的跟着资源', () => {
    const two = withYearAdded(hydl, hydlResource, 2023);
    const state = { ...initial, displays: new Map([...initial.displays, ['csxhjctb_hydl', two]]) };
    const group = resourcesGroup({
      state,
      invalid: new Map(),
      tileBase: TILE_BASE,
      overrideOf: code =>
        code === 'csxhjctb_hydl'
          ? { yearOutline: { visible: true }, yearOutlines: { 2023: { visible: true, color: 'rgba(1, 2, 3, 1)' } } }
          : undefined
    });
    const paintById = (id: string) => group.layers.find(item => item.id === id)?.paint;

    expect(paintById('resources-csxhjctb_hydl@2023-year-outline')).toMatchObject({ 'line-color': 'rgba(1, 2, 3, 1)' });
    expect(paintById('resources-csxhjctb_hydl@2025-year-outline')).toMatchObject({ 'line-color': yearColor(2025) });

    const only2023 = resourcesGroup({
      state,
      invalid: new Map(),
      tileBase: TILE_BASE,
      overrideOf: code => (code === 'csxhjctb_hydl' ? { yearOutlines: { 2023: { visible: true } } } : undefined)
    });
    expect(only2023.layers.filter(({ id }) => id.endsWith('-year-outline')).map(({ id }) => id)).toStrictEqual([
      'resources-csxhjctb_hydl@2023-year-outline'
    ]);
  });

  it('年份轮廓的线型、线宽按资源的设置；面往里画', () => {
    const cjdcq = required(initial.displays.get('bgdc_cjdcq'), '村级调查区的显示状态');
    const cjdcqResource = required(CATALOG.resources.get('bgdc_cjdcq'), '村级调查区');
    const two = withYearAdded(cjdcq, cjdcqResource, 2023);
    const state = { ...initial, displays: new Map([...initial.displays, ['bgdc_cjdcq', two]]) };
    const group = resourcesGroup({
      state,
      invalid: new Map(),
      tileBase: TILE_BASE,
      overrideOf: code => (code === 'bgdc_cjdcq' ? { yearOutline: { visible: true, dash: 'solid', width: 'L' } } : undefined)
    });

    expect(group.layers.find(({ id }) => id === 'resources-bgdc_cjdcq@2023-year-outline')?.paint).toStrictEqual({
      'line-color': yearColor(2023),
      'line-width': 3,
      'line-offset': 1.5,
      'line-opacity': two.opacity
    });
  });

  it('卷帘：默认最新的在右、其余在左，只画一年的两侧都有；只在一侧的图层带标记，面不完全不透明', () => {
    const cjdcq = required(initial.displays.get('bgdc_cjdcq'), '村级调查区的显示状态');
    const cjdcqResource = required(CATALOG.resources.get('bgdc_cjdcq'), '村级调查区');
    const two = withYearAdded(cjdcq, cjdcqResource, 2023);
    const state = { ...initial, displays: new Map([...initial.displays, ['bgdc_cjdcq', two]]) };

    expect(defaultSwipeSide(two, 2024)).toBe('right');
    expect(defaultSwipeSide(two, 2023)).toBe('left');
    expect(defaultSwipeSide(cjdcq, 2024)).toBe('both');

    const group = resourcesGroup({
      state,
      invalid: new Map(),
      tileBase: TILE_BASE,
      sideOf: (code, year) => defaultSwipeSide(state.displays.get(code), year),
      overrideOf: code => (code === 'bgdc_cjdcq' ? OUTLINED : undefined)
    });
    const layerById = (id: string) => required(group.layers.find(item => item.id === id), id);

    expect(layerById('resources-bgdc_cjdcq@2024').metadata).toStrictEqual({ [SWIPE_METADATA_KEY]: 'right' });
    expect(layerById('resources-bgdc_cjdcq@2023').metadata).toStrictEqual({ [SWIPE_METADATA_KEY]: 'left' });
    expect(layerById('resources-bgdc_cjdcq@2023').paint).toMatchObject({ 'fill-opacity': 0.999 });
    expect(layerById('resources-bgdc_dltb@2022').metadata).toBeUndefined();
    // 年份轮廓跟着这一年在同一侧（ADR 0196）
    expect(layerById('resources-bgdc_cjdcq@2023-year-outline').metadata).toStrictEqual({ [SWIPE_METADATA_KEY]: 'left' });
    expect(layerById('resources-bgdc_cjdcq@2024-year-outline').metadata).toStrictEqual({ [SWIPE_METADATA_KEY]: 'right' });
  });

  it('区划裁剪（ADR 0199）：clipped 为 true 时面图层不透明度封顶 0.999，半透明面和线、点、拉伸不受影响', () => {
    const withMore = withAdded(initial, ['csxhjctb_hydl', 'csxhjctb_gyssp']);
    const dltb = required(withMore.displays.get('bgdc_dltb'), '地类图斑');
    const cjdcq = required(withMore.displays.get('bgdc_cjdcq'), '村级调查区');
    const waterLine = required(withMore.displays.get('csxhjctb_hydl'), '水域线');
    const gyssp = required(withMore.displays.get('csxhjctb_gyssp'), '公用设施点');
    const state = {
      ...withMore,
      displays: new Map([
        ...withMore.displays,
        ['bgdc_dltb', { ...dltb, opacity: 1 }],
        ['bgdc_cjdcq', { ...cjdcq, opacity: 0.5 }],
        ['csxhjctb_hydl', { ...waterLine, opacity: 1 }],
        ['csxhjctb_gyssp', { ...gyssp, opacity: 1 }]
      ])
    };
    const group = resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, clipped: true });
    const layerById = (id: string) => required(group.layers.find(item => item.id === id), id);

    expect(layerById(idOf('bgdc_dltb')).paint).toMatchObject({ 'fill-opacity': 0.999 });
    expect(layerById(idOf('bgdc_cjdcq')).paint).toMatchObject({ 'fill-opacity': 0.5 });
    expect(layerById(idOf('csxhjctb_hydl')).paint).toMatchObject({ 'line-opacity': 1 });
    expect(layerById(idOf('csxhjctb_gyssp')).paint).toMatchObject({ 'icon-opacity': 1 });

    // 登记了三维拉伸的面在三维里走 fill-extrusion（本就不进 opaque pass），不压成 0.999
    const extrudedCatalog = catalogOf(layer(EXTRUDED_CODE, 'Polygon', 2025));
    const extrudedState = withAdded(mergeDisplayState(EMPTY_RESOURCE_LAYERS, extrudedCatalog), [EXTRUDED_CODE]);
    const extrudedGroup = resourcesGroup({
      state: extrudedState,
      invalid: new Map(),
      tileBase: TILE_BASE,
      extruded: true,
      clipped: true
    });
    expect(extrudedGroup.layers[0]?.paint).toMatchObject({ 'fill-extrusion-opacity': 1 });
  });
});

// 按 MapLibre 的语义：这个要素会被哪些图层画出
function drawing(group: StyleGroup, type: 'Polygon' | 'LineString', properties: Record<string, unknown>): string[] {
  return group.layers
    .filter(item => 'filter' in item && featureFilter(item.filter, item.id).filter({ zoom: 12 }, { type, properties }))
    .map(({ id }) => id);
}

describe('要素过滤（ADR 0173）', () => {
  const initial = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG));

  it('资源的图层在几何过滤之外按条件过滤，样式合法；别的资源不受影响', () => {
    const state = withDisplay(initial, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101'] } });
    const group = derive(state);

    expect(validateStyleMin({ version: 8, sources: group.sources, layers: [...group.layers] })).toStrictEqual([]);
    expect(drawing(group, 'Polygon', { dlbm: '0101' })).toContain('resources-bgdc_dltb@2022');
    expect(drawing(group, 'Polygon', { dlbm: '0102' })).not.toContain('resources-bgdc_dltb@2022');
    // 线不因为条件画到面的图层上，别的资源照常
    expect(drawing(group, 'LineString', { dlbm: '0101' })).not.toContain('resources-bgdc_dltb@2022');
    expect(drawing(group, 'Polygon', { dlbm: '0102' })).toContain('resources-bgdc_cjdcq@2024');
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
    const id = idOf(TAGS.code);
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
    expect(drawing(group, 'Polygon', { dlbm: '0101' })).toContain('resources-bgdc_dltb@2022');

    // 一项都没勾时这一层不画，样式同样合法
    const none = derive(withDisplay(tagged, TAGS.code, { filter: { tags: [] } }));
    expect(validateStyleMin({ version: 8, sources: none.sources, layers: [...none.layers] })).toStrictEqual([]);
    expect(drawing(none, 'Polygon', { tags: '汽车制造业' })).not.toContain(id);
  });

  it('数值分档：样式合法（let、step）；数字、数字串按档画，空、null、没有属性、带单位的不画，勾上"没有值"时画；点选按同一个表达式', () => {
    const tagged = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, layer(TAGS.code, 'Polygon', 2026))));
    const id = idOf(TAGS.code);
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
  const overlaid = (state: ResourceLayersState, overrideOf: SymbolOverrideOf = () => undefined) =>
    resourcesGroup({ state, invalid: new Map(), tileBase: TILE_BASE, overrideOf, overlaysOf });
  const dltb = idOf('bgdc_dltb');
  const ids = [`${dltb}-overlay-vacant-casing`, `${dltb}-overlay-vacant`, `${dltb}-overlay-vacant-badge`];

  it('接在资源自己的图层后面：衬底、描边、徽标，共用数据源和瓦片图层名；点只有登记了的小标，线不叠加', () => {
    const group = overlaid(initial);
    const own = idsOf(group).filter(id => id === dltb || id.startsWith(`${dltb}-`));

    expect(own).toStrictEqual([dltb, ...ids]);
    for (const id of ids) {
      const found = group.layers.find(item => item.id === id);
      expect(found && 'source' in found && found.source).toBe(dltb);
      expect(found && 'source-layer' in found && found['source-layer']).toBe('bgdc_dltb_2022');
    }
    // 点上的空置画登记的小标，在点自己的矢量数据源上；线没有叠加图层
    const gyssp = idOf('csxhjctb_gyssp');
    expect(idsOf(group).filter(id => id.includes('overlay') && !id.startsWith(dltb))).toStrictEqual([
      `${gyssp}-overlay-vacant-badge`,
      `${idOf(TAGS.code)}-overlay-vacant-casing`,
      `${idOf(TAGS.code)}-overlay-vacant`,
      `${idOf(TAGS.code)}-overlay-vacant-badge`
    ]);
    const star = group.layers.find(item => item.id === `${gyssp}-overlay-vacant-badge`);
    expect(star && 'source' in star && star.source).toBe(gyssp);
    expect(star && 'source-layer' in star && star['source-layer']).toBe('csxhjctb_gyssp_2025');
    expect(group.images?.[shapeImageId('circle')]).toBeDefined();
    expect(validateStyleMin({ version: 8, sources: group.sources, layers: [...group.layers] })).toStrictEqual([]);
  });

  it('只画命中的面，同时按要素过滤（ADR 0173）：过滤掉空置时叠加项也不画', () => {
    const group = overlaid(initial);
    expect(drawing(group, 'Polygon', { status: '空置' })).toEqual(expect.arrayContaining(ids));
    expect(drawing(group, 'Polygon', { status: '在用' }).filter(id => id.includes('overlay'))).toStrictEqual([]);
    expect(drawing(group, 'LineString', { status: '空置' }).filter(id => id.includes('overlay'))).toStrictEqual([]);

    const tags = idOf(TAGS.code);
    const filtered = overlaid(withDisplay(initial, TAGS.code, { filter: { status: ['在用'] } }));
    expect(drawing(filtered, 'Polygon', { status: '空置' }).filter(id => id.startsWith(`${tags}-overlay`))).toStrictEqual(
      []
    );
    expect(validateStyleMin({ version: 8, sources: filtered.sources, layers: [...filtered.layers] })).toStrictEqual([]);
  });

  it('透明度乘在线和徽标上，徽标的图标和字不低于 10%（SDF，ADR 0159）；点资源的图层没有字的透明度', () => {
    const half = overlaid(withDisplay(initial, 'bgdc_dltb', { opacity: 0.5 }));
    expect(paintOf(half, ids[0] ?? '')).toMatchObject({ 'line-opacity': 0.5 });
    expect(paintOf(half, ids[1] ?? '')).toMatchObject({ 'line-opacity': 0.5 });
    expect(paintOf(half, ids[2] ?? '')).toMatchObject({ 'icon-opacity': 0.5, 'text-opacity': 0.5 });
    const faint = overlaid(withDisplay(initial, 'bgdc_dltb', { opacity: 0.05 }));
    expect(paintOf(faint, ids[2] ?? '')).toMatchObject({ 'icon-opacity': 0.1, 'text-opacity': 0.1 });
    expect(Object.keys(paintOf(half, idOf('csxhjctb_gyssp')) ?? {})).not.toContain('text-opacity');
  });

  it('统一配色、按类别配色都有叠加项；用户覆盖改描边：实线不设线型，无描边时只剩徽标', () => {
    const uniform = overlaid(initial, () => ({ mode: 'uniform' }));
    expect(idsOf(uniform)).toEqual(expect.arrayContaining(ids));

    const solid = overlaid(initial, code =>
      code === 'bgdc_dltb' ? { overlays: { vacant: { outline: { outlineDash: 'solid' } } } } : undefined
    );
    const line = solid.layers.find(item => item.id === ids[1]);
    expect(line && 'paint' in line && line.paint && 'line-dasharray' in line.paint).toBe(false);

    const none = overlaid(initial, code =>
      code === 'bgdc_dltb' ? { overlays: { vacant: { outline: { outlineWidth: 0 } } } } : undefined
    );
    expect(idsOf(none).filter(id => id.startsWith(`${dltb}-overlay`))).toStrictEqual([ids[2]]);
  });

  it('叠加项的图层不算画出要素本身的图层（框选的估数不数它），能反查是哪个叠加项；三维插槽仍是资源的主图层', () => {
    for (const id of ids) {
      expect(isResourceBodyLayer('bgdc_dltb', id)).toBe(false);
      expect(overlayIdOfLayer('bgdc_dltb', id)).toBe('vacant');
    }
    expect(overlayIdOfLayer('bgdc_dltb', dltb)).toBeNull();
    expect(overlayIdOfLayer('bgdc_dltb', `${dltb}-outline-dotted`)).toBeNull();
    expect(overlayIdOfLayer('bgdc_cjdcq', ids[0] ?? '')).toBeNull();
    expect(lowestLayerOf(initial, new Map(), ['bgdc_dltb'])).toBe(dltb);
  });

  it('校验时叠加项的图层和资源的一起校验', () => {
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
  const gyssp = idOf('csxhjctb_gyssp');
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

    const dltb = idOf('bgdc_dltb');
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
        item.source === idOf(code) &&
        'filter' in item &&
        featureFilter(item.filter, item.id).filter({ zoom: 12 }, { type: 'Point', properties })
    )
    .map(({ id }) => id);
}

describe('点的小标', () => {
  const starred = testOverlaysOf({ csxhjctb_gyssp: [STARRED] });
  const initial = checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalogOf(DLTB, GYSSP)));
  const gyssp = idOf('csxhjctb_gyssp');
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

  it('小标的图层不算画出要素本身的图层，能反查是哪个叠加项；插槽仍是主图层', () => {
    expect(isResourceBodyLayer('csxhjctb_gyssp', star)).toBe(false);
    expect(overlayIdOfLayer('csxhjctb_gyssp', star)).toBe('starred');
    expect(lowestLayerOf(initial, new Map(), ['csxhjctb_gyssp'])).toBe(gyssp);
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
  const main = idOf(EXTRUDED_CODE);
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

  it('城区内房屋建筑面层：二维是一种颜色的面，三维按高度分档配色并拉伸；两种样子都过校验', () => {
    const code = 'csxhjctb_cqnfwjza';
    const buildings = catalogOf(layer(code, 'Polygon', 2026));
    const groupOf = (dimension: '2d' | '3d') => {
      const mode = fixedModeOf(resourceStyle(code), dimension);
      return resourcesGroup({
        state: checkAll(mergeDisplayState(EMPTY_RESOURCE_LAYERS, buildings)),
        invalid: new Map(),
        tileBase: TILE_BASE,
        overrideOf: () => (mode ? { mode } : undefined),
        extruded: dimension === '3d'
      });
    };
    const flat = layerOf(groupOf('2d'), code);
    const solid = layerOf(groupOf('3d'), code);
    if (flat.type !== 'fill' || solid.type !== 'fill-extrusion') {
      throw new Error(`图层类型不对：${flat.type}、${solid.type}`);
    }

    expect(JSON.stringify(flat.paint)).not.toContain('height');
    const at = (property: 'fill-extrusion-color' | 'fill-extrusion-height', height: number) =>
      paintValueOf('fill-extrusion', property, solid.paint?.[property], { height }, 16);
    expect([3, 30].map(height => at('fill-extrusion-height', height))).toStrictEqual([3, 30]);
    const colors = [3, 6, 12, 24].map(height => JSON.stringify(at('fill-extrusion-color', height)));
    expect(new Set(colors).size).toBe(4);
    expect(validateCatalog(buildings, TILE_BASE)).toStrictEqual(new Map());
  });

  it('校验：线、点登记了拉伸不按拉伸校验', () => {
    const extrusion = { height: 'top', floors: 'levels', storey: '四米' as unknown as number };
    const styleOf = (code: string) =>
      code === 'csxhjctb_hydl' ? { ...resourceStyle(code), extrusion } : resourceStyle(code);

    expect(validateCatalog(catalog, TILE_BASE, styleOf)).toStrictEqual(new Map());
  });
});
