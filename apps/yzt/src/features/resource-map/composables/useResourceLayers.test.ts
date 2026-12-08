// @vitest-environment node
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';
import type { ViewKind } from '@mx/map-core';
import type { SceneCapabilities } from '@mx/map-vue';
import { describe, expect, it, vi } from 'vitest';
import { computed, effectScope, nextTick, shallowRef, watch } from 'vue';
import type { ResourceTreeCategory, ResourceTreeLayer } from '@/shared/resource-catalog/api';
import { buildCatalog, type ResourceCatalog } from '@/shared/resource-catalog/catalog';
import { NO_FILTER } from '../feature-filter';
import { CLASS_FIELD } from '../filter-fields';
import { EMPTY_RESOURCE_LAYERS, validateCatalog } from '../resource-layers';
import type { ResourceSymbolOverride } from '../resource-symbols';
import type { SymbolOverride } from '../symbols';
import { normalizeColor, paintValueOf } from '../test-expression';
import { EXTRUDED_CODE } from '../test-extrusion';
import { STATUS_CODE } from '../test-filter-fields';
import { type ResourceLayersOptions, useResourceLayers } from './useResourceLayers';

// 测试里登记的过滤字段：test_status 的"状态"只勾"正常"（test-filter-fields.ts），别的资源照登记表
vi.mock('../filter-fields', async importOriginal => {
  const actual = await importOriginal<typeof import('../filter-fields')>();
  const fields = await import('../test-filter-fields');
  const statusFields = [actual.registeredFilterField(fields.STATUS_FIELD)];
  return {
    ...actual,
    filterFieldsOf: (code: string) => (code === fields.STATUS_CODE ? statusFields : actual.filterFieldsOf(code))
  };
});

// 测试里登记的叠加项：test_overlaid_point 有改色"停用"和小标"重点"（test-overlays.ts），别的资源都没有
vi.mock('../value-overlays', async importOriginal => {
  const actual = await importOriginal<typeof import('../value-overlays')>();
  const { GREYED, STARRED, testOverlaysOf } = await import('../test-overlays');
  return { ...actual, valueOverlaysOf: testOverlaysOf({ test_overlaid_point: [GREYED, STARRED] }) };
});

// 测试里登记的拉伸：test_extruded（test-extrusion.ts），别的资源照登记表
vi.mock('../style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('../style-registry')>();
  const { testExtrudedStyle } = await import('../test-extrusion');
  return { ...actual, resourceStyle: (code: string) => testExtrudedStyle(code) ?? actual.resourceStyle(code) };
});

const TILE_BASE = 'http://localhost:5173/backend/api/tiles/';

function layer(code: string, geoType: ResourceTreeLayer['geoType'], ...yearList: [number, ...number[]]) {
  return { code, name: code, geoType, yearList };
}

function catalogOf(...layers: ResourceTreeLayer[]): ResourceCatalog {
  const tree: ResourceTreeCategory[] = [{ code: null, name: '测试', children: layers }];
  return buildCatalog(tree);
}

const DLTB = layer('bgdc_dltb', 'Polygon', 2022);
const CJDCQ = layer('bgdc_cjdcq', 'Polygon', 2023, 2024);
const HYDL = layer('csxhjctb_hydl', 'Line', 2023, 2024, 2025);
const CATALOG = catalogOf(DLTB, CJDCQ, HYDL);

const HIDDEN_IN_SCENE: SceneCapabilities = { styleLayers: false, identify: false, splats: true };
const MAPLIBRE_LIKE: SceneCapabilities = { styleLayers: true, identify: true, splats: true };

// 拥有者在 effectScope 里创建，用例结束时停止它的侦听器；目录和维度由测试控制。三维引擎的能力默认是不画样式图层的引擎，
// 测 hiddenInScene 的推导；app 注入的同 MAPLIBRE_LIKE（ADR 0157）
function setup(options: Partial<ResourceLayersOptions> = {}, sceneCapabilities = HIDDEN_IN_SCENE) {
  const scope = effectScope();
  const catalog = shallowRef<ResourceCatalog | undefined>(undefined);
  const dimension = shallowRef<ViewKind>('2d');
  const errors: unknown[] = [];
  const onError = (error: unknown) => errors.push(error);
  const resolved: ResourceLayersOptions = { catalog, tileBase: TILE_BASE, onError, ...options };
  const owner = scope.run(() => useResourceLayers({ dimension, sceneCapabilities }, resolved));
  if (!owner) {
    throw new Error('拥有者没有创建');
  }
  return { owner, catalog, dimension, errors, [Symbol.dispose]: () => scope.stop() };
}

async function loaded(options: Partial<ResourceLayersOptions> = {}, sceneCapabilities = HIDDEN_IN_SCENE) {
  const ctx = setup(options, sceneCapabilities);
  ctx.catalog.value = CATALOG;
  await nextTick();
  return ctx;
}

// 目录加载后地类图斑校验不通过
function invalidLanduse(catalog: ResourceCatalog | null): ReadonlyMap<string, readonly string[]> {
  return new Map(catalog ? [['bgdc_dltb', ['layers[0].paint.fill-color: 取值重复']]] : []);
}

function layerIds(owner: ReturnType<typeof useResourceLayers>): string[] {
  return owner.deriveGroup().layers.map(({ id }) => id);
}

// 村级调查区的统一符号改成红色
const redVillageSurvey = (code: string) => (code === 'bgdc_cjdcq' ? { uniform: { fillColor: 'red' } } : undefined);

describe('useResourceLayers', () => {
  it('目录还没加载：空状态、空分组；目录到了按默认值合并，推导出默认勾选的地类图斑', async () => {
    using ctx = setup();
    expect(ctx.owner.state.value).toBe(EMPTY_RESOURCE_LAYERS);
    expect(ctx.owner.deriveGroup()).toStrictEqual({ sources: {}, layers: [] });

    ctx.catalog.value = CATALOG;
    await nextTick();

    expect(ctx.owner.state.value.catalog).toBe(CATALOG);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb']);
  });

  it('创建时目录已经在查询缓存里：立即合并，第一次推导就有默认勾选的图层', () => {
    using ctx = setup({ catalog: CATALOG });

    expect(ctx.owner.state.value.catalog).toBe(CATALOG);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb']);
  });

  it('目录重新加载：按资源合并，保留用户加入的图层和顺序，删掉没有了的资源', async () => {
    using ctx = await loaded();
    ctx.owner.add(['csxhjctb_hydl']);

    ctx.catalog.value = catalogOf(DLTB, HYDL);
    await nextTick();

    expect(ctx.owner.state.value.order).toStrictEqual(['csxhjctb_hydl', 'bgdc_dltb']);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb', 'resources-csxhjctb_hydl']);
  });

  it('三维引擎不画样式图层时（app 注入的能力）三维里推导出空分组，切回二维恢复（ADR 0147、0153）', async () => {
    using ctx = await loaded();
    // 和页面的 bindStyle 一样在响应式的推导里读，维度变化时要重新推导
    const group = computed(() => ctx.owner.deriveGroup());
    expect(ctx.owner.hiddenInScene.value).toBe(false);
    expect(group.value.layers).toHaveLength(1);

    ctx.dimension.value = '3d';

    expect(ctx.owner.hiddenInScene.value).toBe(true);
    expect(group.value).toStrictEqual({ sources: {}, layers: [] });

    ctx.dimension.value = '2d';

    expect(ctx.owner.hiddenInScene.value).toBe(false);
    expect(group.value.layers.map(({ id }) => id)).toStrictEqual(['resources-bgdc_dltb']);
  });

  it('三维引擎画样式图层时（能力 styleLayers 为 true）三维里照常推导', async () => {
    using ctx = await loaded({}, MAPLIBRE_LIKE);

    ctx.dimension.value = '3d';

    expect(ctx.owner.hiddenInScene.value).toBe(false);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb']);
  });

  it('操作整体替换状态，推导随之变化；值没变时不替换', async () => {
    using ctx = await loaded();
    const initial = ctx.owner.state.value;

    ctx.owner.add(['bgdc_dltb']);
    ctx.owner.remove(['bgdc_cjdcq']);
    ctx.owner.setVisible('bgdc_dltb', true);
    ctx.owner.setOpacity('bgdc_dltb', 1);
    ctx.owner.setYear('csxhjctb_hydl', 2025);
    ctx.owner.moveLayer('bgdc_dltb', 0);
    expect(ctx.owner.state.value).toBe(initial);

    ctx.owner.add(['csxhjctb_hydl']);
    ctx.owner.setOpacity('csxhjctb_hydl', 0.3);
    ctx.owner.setYear('csxhjctb_hydl', 2023);
    expect(ctx.owner.state.value.displays.get('csxhjctb_hydl')).toStrictEqual({
      added: true,
      checked: true,
      opacity: 0.3,
      year: 2023,
      labeled: false,
      filter: NO_FILTER
    });
    expect(ctx.owner.deriveGroup().sources['resources-csxhjctb_hydl']).toMatchObject({
      tiles: [`${TILE_BASE}csxhjctb_hydl_2023/{z}/{x}/{y}.pbf`]
    });
    expect(initial.displays.get('csxhjctb_hydl')?.checked).toBe(false);
  });

  it('加入多个、移出多个：各只替换一次状态；新加的整批放在最前；有目录里没有的资源时抛错、什么也不改（ADR 0157）', async () => {
    using ctx = await loaded();
    const initial = ctx.owner.state.value;
    let replaced = 0;
    const stop = watch(ctx.owner.state, () => replaced++, { flush: 'sync' });

    expect(() => ctx.owner.add(['bgdc_cjdcq', 'szy_kt'])).toThrow('目录里没有资源 szy_kt');
    expect(ctx.owner.state.value).toBe(initial);

    ctx.owner.add(['bgdc_cjdcq', 'csxhjctb_hydl', 'bgdc_dltb']);
    expect(replaced).toBe(1);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb', 'resources-csxhjctb_hydl', 'resources-bgdc_cjdcq']);
    ctx.owner.remove(['bgdc_cjdcq', 'csxhjctb_hydl']);
    expect(replaced).toBe(2);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb']);
    stop();
  });

  it('隐藏的图层不画，仍在当前地图里、位置不变；再显示时照旧', async () => {
    using ctx = await loaded();
    ctx.owner.add(['csxhjctb_hydl']);

    ctx.owner.setVisible('csxhjctb_hydl', false);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb']);
    expect(ctx.owner.state.value.order).toStrictEqual(['csxhjctb_hydl', 'bgdc_dltb', 'bgdc_cjdcq']);

    ctx.owner.setVisible('csxhjctb_hydl', true);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb', 'resources-csxhjctb_hydl']);
  });

  it('当前地图里挪动就是调整叠放顺序：排在最上面的画在最上层', async () => {
    using ctx = await loaded();
    ctx.owner.add(['csxhjctb_hydl']);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb', 'resources-csxhjctb_hydl']);

    ctx.owner.moveLayer('csxhjctb_hydl', 1);
    expect(ctx.owner.state.value.order).toStrictEqual(['bgdc_dltb', 'csxhjctb_hydl', 'bgdc_cjdcq']);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-csxhjctb_hydl', 'resources-bgdc_dltb']);
  });

  it('参数不合法时抛错，状态不变：目录里没有的资源、透明度越界、不是资源的年份、没加入、位置越界', async () => {
    using ctx = await loaded();
    const before = ctx.owner.state.value;

    expect(() => ctx.owner.add(['szy_kt'])).toThrow('目录里没有资源 szy_kt');
    expect(() => ctx.owner.remove(['szy_kt'])).toThrow('目录里没有资源 szy_kt');
    expect(() => ctx.owner.setVisible('szy_kt', true)).toThrow('目录里没有资源 szy_kt');
    expect(() => ctx.owner.setOpacity('bgdc_dltb', 1.5)).toThrow(RangeError);
    expect(() => ctx.owner.setOpacity('bgdc_dltb', Number.NaN)).toThrow(RangeError);
    expect(() => ctx.owner.setYear('csxhjctb_hydl', 2030)).toThrow('没有 2030 年的数据');
    expect(() => ctx.owner.moveLayer('csxhjctb_hydl', 0)).toThrow('不在当前地图里');
    expect(() => ctx.owner.moveLayer('bgdc_dltb', 1)).toThrow(RangeError);
    expect(ctx.owner.state.value).toBe(before);
  });

  it('目录还没加载时操作抛错', () => {
    using ctx = setup();

    expect(() => ctx.owner.add(['bgdc_dltb'])).toThrow('目录里没有资源 bgdc_dltb');
  });

  it('只在目录变化时校验：加入、改透明度、调整顺序都不重新校验', async () => {
    const validate = vi.fn<typeof validateCatalog>(validateCatalog);
    using ctx = await loaded({ validate });
    ctx.owner.deriveGroup();
    const calls = validate.mock.calls.length;

    ctx.owner.add(['csxhjctb_hydl']);
    ctx.owner.setOpacity('csxhjctb_hydl', 0.5);
    ctx.owner.moveLayer('csxhjctb_hydl', 1);
    ctx.owner.deriveGroup();
    await nextTick();

    expect(validate).toHaveBeenCalledTimes(calls);
    expect(validate).toHaveBeenLastCalledWith(CATALOG, TILE_BASE);
    ctx.catalog.value = catalogOf(DLTB, HYDL);
    await nextTick();
    expect(validate).toHaveBeenCalledTimes(calls + 1);
  });

  it('配置不合法的资源不进入推导，原因交给 onError', async () => {
    using ctx = await loaded({ validate: invalidLanduse });

    expect(layerIds(ctx.owner)).toStrictEqual([]);
    expect([...ctx.owner.configErrors.value.keys()]).toStrictEqual(['bgdc_dltb']);
    expect(ctx.errors).toHaveLength(1);
    expect(String(ctx.errors[0])).toContain('bgdc_dltb');
  });

  it('推导读符号的覆盖和预览，只有它们变化时也重新推导', async () => {
    const overrides = shallowRef<ReadonlyMap<string, SymbolOverride>>(new Map());
    using ctx = await loaded({
      symbols: {
        overrideOf: code => {
          const uniform = overrides.value.get(code);
          // 选了分类样式：地类图斑不用统一样式的覆盖
          return uniform && { uniform, mode: 'classified' as const };
        }
      }
    });
    ctx.owner.add(['bgdc_cjdcq']);
    const fillColors = computed(() =>
      ctx.owner.deriveGroup().layers.map(item => (item.type === 'fill' ? item.paint?.['fill-color'] : undefined))
    );
    const [landuse] = fillColors.value;

    overrides.value = new Map([['bgdc_dltb', { fillColor: 'rgba(0, 0, 0, 1)' }], ['bgdc_cjdcq', { fillColor: 'red' }]]);
    // 地类图斑按属性配色，不用统一样式的覆盖；村级调查区新加入，在最上面（样式里最后）
    expect(fillColors.value).toStrictEqual([landuse, 'red']);
  });

  it('批量设置年份：只替换一次状态，推导用新的年份；没有资源要改、没有任何资源有这一年时不替换（ADR 0094）', async () => {
    using ctx = await loaded();
    ctx.owner.add(['csxhjctb_hydl']);
    let replaced = 0;
    const stop = watch(ctx.owner.state, () => replaced++, { flush: 'sync' });

    ctx.owner.setYearForAll(2023);
    expect(replaced).toBe(1);
    const years = [...ctx.owner.state.value.displays].map(([code, { year }]) => [code, year]);
    expect(years).toStrictEqual([
      ['bgdc_dltb', 2022],
      ['bgdc_cjdcq', 2023],
      ['csxhjctb_hydl', 2023]
    ]);
    expect(ctx.owner.deriveGroup().sources['resources-csxhjctb_hydl']).toMatchObject({
      tiles: [`${TILE_BASE}csxhjctb_hydl_2023/{z}/{x}/{y}.pbf`]
    });

    ctx.owner.setYearForAll(2023);
    expect(replaced).toBe(1);
    const before = ctx.owner.state.value;
    ctx.owner.setYearForAll(2030);
    expect(replaced).toBe(1);
    expect(ctx.owner.state.value).toBe(before);
    stop();
  });

  it('记下最后一次批量设置的年份给面板回显：单独改资源的年份不影响，没有数据的年份也记；不在可选年份里时为 null（ADR 0116）', async () => {
    using ctx = await loaded();
    expect(ctx.owner.batchYears.value).toStrictEqual([2025, 2024, 2023, 2021, 2020]);
    expect(ctx.owner.batchYear.value).toBeNull();

    ctx.owner.setYearForAll(2023);
    ctx.owner.setYear('csxhjctb_hydl', 2024);
    expect(ctx.owner.batchYear.value).toBe(2023);
    ctx.owner.setYearForAll(2020);
    expect(ctx.owner.batchYear.value).toBe(2020);
    ctx.owner.setYearForAll(2030);
    expect(ctx.owner.batchYear.value).toBeNull();
  });

  it('重复操作：批量设成 2023，单独把一个改回 2025，再批量设成 2023，它又回到 2023', async () => {
    using ctx = await loaded();

    ctx.owner.setYearForAll(2023);
    ctx.owner.setYear('csxhjctb_hydl', 2025);
    expect(ctx.owner.state.value.displays.get('csxhjctb_hydl')?.year).toBe(2025);
    ctx.owner.setYearForAll(2023);

    expect(ctx.owner.state.value.displays.get('csxhjctb_hydl')?.year).toBe(2023);
  });

  it('换年份不改变加入、显示、透明度、顺序和符号', async () => {
    using ctx = await loaded({ symbols: { overrideOf: redVillageSurvey } });
    ctx.owner.add(['bgdc_cjdcq']);
    ctx.owner.setOpacity('bgdc_cjdcq', 0.5);
    const fillOf = () => ctx.owner.deriveGroup().layers.find(({ id }) => id === 'resources-bgdc_cjdcq');

    ctx.owner.setYearForAll(2023);
    ctx.owner.setYear('bgdc_cjdcq', 2024);

    expect(ctx.owner.state.value.displays.get('bgdc_cjdcq')).toStrictEqual({
      added: true,
      checked: true,
      opacity: 0.5,
      year: 2024,
      labeled: false,
      filter: NO_FILTER
    });
    expect(ctx.owner.state.value.order).toStrictEqual(['bgdc_cjdcq', 'bgdc_dltb', 'csxhjctb_hydl']);
    const fill = fillOf();
    expect(fill?.type === 'fill' && fill.paint?.['fill-color']).toBe('red');
  });

  it('最小显示级别来自目录：目录没到或没有这个资源时没有级别', async () => {
    using ctx = setup();
    expect(ctx.owner.minzoomOf('bgdc_cjdcq')).toBeUndefined();

    ctx.catalog.value = CATALOG;
    await nextTick();

    expect(ctx.owner.minzoomOf('bgdc_cjdcq')).toBe(8);
    expect(ctx.owner.minzoomOf('bgdc_dltb')).toBeUndefined();
    expect(ctx.owner.minzoomOf('nope')).toBeUndefined();
  });

  it('标注（ADR 0160）：默认不开；开关只改显示状态；没有登记字段的资源抛错', async () => {
    using ctx = await loaded({}, MAPLIBRE_LIKE);
    ctx.owner.add(['csxhjctb_hydl']);
    expect(ctx.owner.deriveLabelsGroup(null).layers).toStrictEqual([]);

    ctx.owner.setLabeled('csxhjctb_hydl', true);
    const before = ctx.owner.state.value;
    ctx.owner.setLabeled('csxhjctb_hydl', true);
    expect(ctx.owner.state.value).toBe(before);
    const ids = ctx.owner.deriveLabelsGroup(null).layers.map(({ id }) => id);
    expect(ids).toStrictEqual(['resource-labels-csxhjctb_hydl']);
    expect(ctx.owner.labelTarget('csxhjctb_hydl')).toMatchObject({ source: 'resources-csxhjctb_hydl', opacity: 1 });

    expect(() => ctx.owner.setLabeled('bgdc_cjdcq', true)).not.toThrow();
    expect(() => ctx.owner.setLabeled('bgdc_ccwjq', true)).toThrow('没有可标注的字段');
  });

  it('标注只给画在地图上、看得见的资源：配置不合法、透明度为 0、隐藏、移出时没有，加强标注也没有依据', async () => {
    using ctx = await loaded({ validate: invalidLanduse }, MAPLIBRE_LIKE);
    ctx.owner.add(['csxhjctb_hydl', 'bgdc_dltb']);
    ctx.owner.setLabeled('csxhjctb_hydl', true);
    ctx.owner.setLabeled('bgdc_dltb', true);

    expect(ctx.owner.labelTarget('bgdc_dltb')).toBeNull();
    ctx.owner.setOpacity('csxhjctb_hydl', 0);
    expect(ctx.owner.labelTarget('csxhjctb_hydl')).toBeNull();
    ctx.owner.setOpacity('csxhjctb_hydl', 0.5);
    expect(ctx.owner.labelTarget('csxhjctb_hydl')).not.toBeNull();
    ctx.owner.setVisible('csxhjctb_hydl', false);
    expect(ctx.owner.deriveLabelsGroup(null).layers).toStrictEqual([]);
    expect(ctx.owner.labelTarget('csxhjctb_hydl')).toBeNull();

    ctx.owner.setVisible('csxhjctb_hydl', true);
    expect(ctx.owner.labelTarget('csxhjctb_hydl')).not.toBeNull();
    ctx.owner.remove(['csxhjctb_hydl']);
    expect(ctx.owner.deriveLabelsGroup(null).layers).toStrictEqual([]);
    expect(ctx.owner.labelTarget('csxhjctb_hydl')).toBeNull();
  });

  it('三维引擎不画样式图层时标注分组也为空（同资源分组）', async () => {
    using ctx = await loaded();
    ctx.owner.add(['csxhjctb_hydl']);
    ctx.owner.setLabeled('csxhjctb_hydl', true);
    ctx.dimension.value = '3d';

    expect(ctx.owner.deriveLabelsGroup(null).layers).toStrictEqual([]);
    expect(ctx.owner.labelTarget('csxhjctb_hydl')).toBeNull();
  });

  it('标注读符号的覆盖：字号随覆盖变化（点让开的大小见 resource-layers.test）；加强标注的要素在原来的标注里滤掉', async () => {
    const overrides = shallowRef<ReadonlyMap<string, ResourceSymbolOverride>>(new Map());
    using ctx = await loaded({ symbols: { overrideOf: code => overrides.value.get(code) } }, MAPLIBRE_LIKE);
    ctx.owner.add(['csxhjctb_hydl']);
    ctx.owner.setLabeled('csxhjctb_hydl', true);
    const sizes = computed(() =>
      ctx.owner.deriveLabelsGroup(null).layers.map(item => (item.type === 'symbol' ? item.layout?.['text-size'] : null))
    );
    expect(sizes.value).toStrictEqual([12]);

    overrides.value = new Map([['csxhjctb_hydl', { label: { size: 18 } }]]);
    expect(sizes.value).toStrictEqual([18]);

    const [hidden] = ctx.owner.deriveLabelsGroup({ code: 'csxhjctb_hydl', guid: 'a'.repeat(32) }).layers;
    expect(hidden && 'filter' in hidden ? JSON.stringify(hidden.filter) : '').toContain('"!="');
  });
});

describe('useResourceLayers：二维、三维各一套（ADR 0169）', () => {
  it('不分开（默认）：只有 shared，二三维读写同一套，换维度时状态不换', async () => {
    using ctx = await loaded({}, MAPLIBRE_LIKE);
    expect(ctx.owner.perDimension).toBe(false);
    expect(ctx.owner.currentSet.value).toBe('shared');
    expect(ctx.owner.forSet('shared').state.value).toBe(ctx.owner.state.value);
    expect(() => ctx.owner.forSet('3d')).toThrow('资源图层没有 3d 这一套');

    ctx.owner.add(['csxhjctb_hydl']);
    const before = ctx.owner.state.value;
    ctx.dimension.value = '3d';

    expect(ctx.owner.currentSet.value).toBe('shared');
    expect(ctx.owner.state.value).toBe(before);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb', 'resources-csxhjctb_hydl']);
  });

  it('分开时两套都按默认值合并；在一维里加入、显隐、透明度、年份、标注、移动、批量年份都不影响另一维', async () => {
    using ctx = await loaded({ perDimension: true }, MAPLIBRE_LIKE);
    expect(ctx.owner.perDimension).toBe(true);
    expect(ctx.owner.currentSet.value).toBe('2d');
    expect(() => ctx.owner.forSet('shared')).toThrow('资源图层没有 shared 这一套');
    expect(ctx.owner.forSet('3d').state.value.catalog).toBe(CATALOG);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb']);

    ctx.owner.add(['csxhjctb_hydl', 'bgdc_cjdcq']);
    ctx.owner.setVisible('bgdc_dltb', false);
    ctx.owner.setOpacity('csxhjctb_hydl', 0.3);
    ctx.owner.setYear('csxhjctb_hydl', 2023);
    ctx.owner.setLabeled('bgdc_cjdcq', true);
    ctx.owner.moveLayer('bgdc_cjdcq', 0);
    ctx.owner.setYearForAll(2024);
    const flat = ctx.owner.state.value;

    ctx.dimension.value = '3d';

    expect(ctx.owner.currentSet.value).toBe('3d');
    expect(ctx.owner.state.value).toBe(ctx.owner.forSet('3d').state.value);
    expect(ctx.owner.state.value.order).toStrictEqual(['bgdc_dltb', 'bgdc_cjdcq', 'csxhjctb_hydl']);
    expect([...ctx.owner.state.value.displays.values()].filter(display => display.added)).toHaveLength(1);
    expect(ctx.owner.state.value.displays.get('csxhjctb_hydl')).toStrictEqual({
      added: false,
      checked: false,
      opacity: 1,
      year: 2025,
      labeled: false,
      filter: NO_FILTER
    });
    expect(ctx.owner.batchYear.value).toBeNull();
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb']);

    // 三维里的操作只改三维那一套，回到二维还是原来的
    ctx.owner.setOpacity('bgdc_dltb', 0.5);
    ctx.owner.setYearForAll(2023);
    ctx.dimension.value = '2d';

    expect(ctx.owner.state.value).toBe(flat);
    expect(ctx.owner.batchYear.value).toBe(2024);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-csxhjctb_hydl', 'resources-bgdc_cjdcq']);
    expect(ctx.owner.forSet('3d').state.value.displays.get('bgdc_dltb')).toMatchObject({ opacity: 0.5, year: 2022 });
  });

  it('分开时按套读写，不管当前维度：二维里改三维那一套，当前的状态和推导不变', async () => {
    using ctx = await loaded({ perDimension: true }, MAPLIBRE_LIKE);
    const flat = ctx.owner.state.value;
    const scene = ctx.owner.forSet('3d');

    scene.add(['csxhjctb_hydl']);
    scene.moveLayer('csxhjctb_hydl', 1);
    scene.remove(['bgdc_dltb']);

    expect(ctx.owner.state.value).toBe(flat);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb']);
    expect(scene.state.value.displays.get('csxhjctb_hydl')?.added).toBe(true);
    expect(scene.state.value.displays.get('bgdc_dltb')?.added).toBe(false);
    ctx.owner.forSet('2d').add(['bgdc_cjdcq']);
    expect(layerIds(ctx.owner)).toStrictEqual(['resources-bgdc_dltb', 'resources-bgdc_cjdcq']);
  });

  it('分开时目录只校验一次、配置错误只报一次；换维度不重新校验', async () => {
    const validate = vi.fn<typeof invalidLanduse>(invalidLanduse);
    using ctx = await loaded({ perDimension: true, validate }, MAPLIBRE_LIKE);
    const calls = validate.mock.calls.length;

    ctx.dimension.value = '3d';
    ctx.dimension.value = '2d';
    void ctx.owner.configErrors.value;

    expect(validate).toHaveBeenCalledTimes(calls);
    expect(ctx.errors).toHaveLength(1);
    expect(layerIds(ctx.owner)).toStrictEqual([]);
  });
});

// 按 MapLibre 的语义：这条线会不会被水域线层的图层画出
function drawsLine(owner: ReturnType<typeof useResourceLayers>, properties: Record<string, unknown>): boolean {
  const found = owner.deriveGroup().layers.find(({ id }) => id === 'resources-csxhjctb_hydl');
  return (
    found !== undefined &&
    'filter' in found &&
    featureFilter(found.filter, found.id).filter({ zoom: 12 }, { type: 'LineString', properties })
  );
}

describe('useResourceLayers：要素过滤（ADR 0173）', () => {

  it('换成给出的条件并整理，推导随之变化；和原来一样时不替换状态；没有可过滤字段的资源给了条件时抛错', async () => {
    using ctx = await loaded({}, MAPLIBRE_LIKE);
    ctx.owner.add(['csxhjctb_hydl']);
    expect(drawsLine(ctx.owner, { ccn: '河流' })).toBe(true);

    ctx.owner.setFilter('csxhjctb_hydl', { [CLASS_FIELD]: ['水渠', '没有的取值'] });
    expect(ctx.owner.state.value.displays.get('csxhjctb_hydl')?.filter).toStrictEqual({ [CLASS_FIELD]: ['水渠'] });
    expect(drawsLine(ctx.owner, { ccn: '河流' })).toBe(false);
    expect(drawsLine(ctx.owner, { ccn: '水渠' })).toBe(true);

    const before = ctx.owner.state.value;
    ctx.owner.setFilter('csxhjctb_hydl', { [CLASS_FIELD]: ['水渠'] });
    expect(ctx.owner.state.value).toBe(before);

    ctx.owner.setFilter('csxhjctb_hydl', NO_FILTER);
    expect(ctx.owner.state.value.displays.get('csxhjctb_hydl')?.filter).toBe(NO_FILTER);
    expect(() => ctx.owner.setFilter('bgdc_cjdcq', { [CLASS_FIELD]: ['x'] })).toThrow('没有可过滤的字段');
    expect(() => ctx.owner.setFilter('bgdc_cjdcq', NO_FILTER)).not.toThrow();
    expect(() => ctx.owner.setFilter('没有这个资源', NO_FILTER)).toThrow('目录里没有资源');
  });

  it('二维、三维各一套时只改当前那一套（ADR 0169）', async () => {
    using ctx = await loaded({ perDimension: true }, MAPLIBRE_LIKE);
    ctx.owner.setFilter('bgdc_dltb', { [CLASS_FIELD]: ['0101'] });

    expect(ctx.owner.forSet('2d').state.value.displays.get('bgdc_dltb')?.filter).toStrictEqual({ [CLASS_FIELD]: ['0101'] });
    expect(ctx.owner.forSet('3d').state.value.displays.get('bgdc_dltb')?.filter).toBe(NO_FILTER);
  });

  it('新出现的资源两套各自按登记的默认勾选过滤；清空只改当前那一套、就是不过滤，目录刷新时不重设', async () => {
    using ctx = setup({ perDimension: true }, MAPLIBRE_LIKE);
    const STATUS = layer(STATUS_CODE, 'Point', 2026);
    const filterIn = (set: '2d' | '3d') => ctx.owner.forSet(set).state.value.displays.get(STATUS_CODE)?.filter;
    ctx.catalog.value = catalogOf(DLTB, STATUS);
    await nextTick();

    expect(filterIn('2d')).toStrictEqual({ state: ['正常'] });
    expect(filterIn('3d')).toStrictEqual({ state: ['正常'] });

    ctx.owner.setFilter(STATUS_CODE, NO_FILTER);
    ctx.catalog.value = catalogOf(DLTB, STATUS, HYDL);
    await nextTick();

    expect(filterIn('2d')).toBe(NO_FILTER);
    expect(filterIn('3d')).toStrictEqual({ state: ['正常'] });
  });
});

// 登记表里有改色、小标的点（文件开头的 vi.mock），画在地图上
async function overlaidPoint() {
  const ctx = setup();
  ctx.catalog.value = catalogOf(DLTB, layer('test_overlaid_point', 'Point', 2026));
  await nextTick();
  ctx.owner.add(['test_overlaid_point']);
  return ctx;
}

describe('useResourceLayers：点的叠加项接进点选和选中高亮', () => {
  it('点选（pointMark）：小标图层上查到的要素给出画在右上角的小标，主图层上的照旧是点本身', async () => {
    using ctx = await overlaidPoint();
    const markOf = ctx.owner.pointMark('test_overlaid_point', 16);

    // M 档的点在 16 级半径 6、描边 1
    expect(markOf?.({ tags: '重点' }, 'starred')).toStrictEqual({
      shape: 'star',
      iconSize: 1.25,
      strokeWidth: 1,
      offset: [7, -7]
    });
    expect(markOf?.({ tags: '重点' })).toStrictEqual({ shape: 'circle', iconSize: 1.5, strokeWidth: 1 });
  });

  it('选中高亮（pointHighlight）：命中改色的点仍是改过的颜色，别的点是资源的颜色', async () => {
    using ctx = await overlaidPoint();
    const highlight = ctx.owner.pointHighlight('test_overlaid_point')?.('#f5222d');
    const iconColor = (properties: Record<string, string>) =>
      String(paintValueOf('symbol', 'icon-color', highlight?.paint['icon-color'], properties));

    expect(iconColor({ status: '停用' })).toBe(normalizeColor('#9AA0A6'));
    expect(iconColor({ status: '正常' })).not.toBe(normalizeColor('#9AA0A6'));
  });
});

const EXTRUDED_ID = `resources-${EXTRUDED_CODE}`;

// 登记了拉伸的面（文件开头的 vi.mock）加入地图，叠在地类图斑上面；三维引擎画样式图层
async function extruded(options: Partial<ResourceLayersOptions> = {}) {
  const ctx = setup(options, MAPLIBRE_LIKE);
  ctx.catalog.value = catalogOf(DLTB, layer(EXTRUDED_CODE, 'Polygon', 2026));
  await nextTick();
  ctx.owner.add([EXTRUDED_CODE]);
  return ctx;
}

describe('useResourceLayers：三维拉伸', () => {
  it('三维里登记了拉伸的面换成同 ID 的 fill-extrusion，切回二维变回 fill；别的资源、插槽二三维一样', async () => {
    using ctx = await extruded();
    // 和页面的 bindStyle 一样在响应式的推导里读，维度变化时要重新推导
    const group = computed(() => ctx.owner.deriveGroup());
    const typeOf = (id: string) => group.value.layers.find(item => item.id === id)?.type;
    const landuse = group.value.layers.find(item => item.id === 'resources-bgdc_dltb');

    expect([typeOf(EXTRUDED_ID), typeOf('resources-bgdc_dltb')]).toStrictEqual(['fill', 'fill']);

    ctx.dimension.value = '3d';

    expect(group.value.layers.map(({ id }) => id)).toStrictEqual(['resources-bgdc_dltb', EXTRUDED_ID]);
    expect(typeOf(EXTRUDED_ID)).toBe('fill-extrusion');
    expect(group.value.layers.find(item => item.id === 'resources-bgdc_dltb')).toStrictEqual(landuse);
    expect(ctx.owner.sceneSlot([EXTRUDED_CODE])).toBe(EXTRUDED_ID);

    ctx.dimension.value = '2d';

    expect(typeOf(EXTRUDED_ID)).toBe('fill');
  });

  it('二维、三维各一套时（ADR 0169）按当前维度拉伸', async () => {
    using ctx = await extruded({ perDimension: true });
    ctx.dimension.value = '3d';
    ctx.owner.add([EXTRUDED_CODE]);

    expect(ctx.owner.deriveGroup().layers.find(item => item.id === EXTRUDED_ID)?.type).toBe('fill-extrusion');
    expect(ctx.owner.forSet('2d').state.value.displays.get(EXTRUDED_CODE)?.added).toBe(true);
  });

  it('默认校验也按拉伸校验登记了拉伸的面：测试的登记合法', async () => {
    using ctx = await extruded();

    expect(ctx.owner.configErrors.value).toStrictEqual(new Map());
    expect(ctx.errors).toStrictEqual([]);
  });

  it('三维里画成拉伸的面才给点选的"只取最前面一个"和顶盖的楼高：二维、没登记、隐藏、校验不通过、三维里不画样式图层时都没有', async () => {
    const invalid = shallowRef(false);
    using ctx = await extruded({
      validate: catalog => new Map(invalid.value && catalog ? [[EXTRUDED_CODE, ['不合法']]] : [])
    });
    const read = () => [ctx.owner.extrudedInScene(EXTRUDED_CODE), ctx.owner.extrusionCap(EXTRUDED_CODE) !== null];
    // 和页面的推导一样在响应式里读，维度、显示状态变了要重新推导
    const capOf = computed(() => ctx.owner.extrusionCap(EXTRUDED_CODE));

    expect(read()).toStrictEqual([false, false]);

    ctx.dimension.value = '3d';

    expect(read()).toStrictEqual([true, true]);
    // 楼高按登记的字段：top（米），没有时层数 levels 乘 4 米
    const height = (properties: Record<string, unknown>) =>
      paintValueOf('fill-extrusion', 'fill-extrusion-height', capOf.value, properties, 16);
    expect([height({ top: 60 }), height({ top: -9999, levels: 2 }), height({})]).toStrictEqual([60, 8, 0]);
    expect([ctx.owner.extrudedInScene('bgdc_dltb'), ctx.owner.extrusionCap('bgdc_dltb')]).toStrictEqual([false, null]);

    ctx.owner.setVisible(EXTRUDED_CODE, false);
    expect(capOf.value).toBeNull();
    ctx.owner.setVisible(EXTRUDED_CODE, true);
    expect(read()).toStrictEqual([true, true]);

    invalid.value = true;
    expect(read()).toStrictEqual([false, false]);

    ctx.dimension.value = '2d';
    expect(read()).toStrictEqual([false, false]);
  });

  it('三维引擎不画样式图层时（hiddenInScene）没有；登记了拉伸的线照旧不算', async () => {
    using hidden = setup();
    hidden.catalog.value = catalogOf(DLTB, layer(EXTRUDED_CODE, 'Polygon', 2026));
    await nextTick();
    hidden.owner.add([EXTRUDED_CODE]);
    hidden.dimension.value = '3d';

    expect([hidden.owner.extrudedInScene(EXTRUDED_CODE), hidden.owner.extrusionCap(EXTRUDED_CODE)]).toStrictEqual([
      false,
      null
    ]);

    using line = setup({}, MAPLIBRE_LIKE);
    line.catalog.value = catalogOf(DLTB, layer(EXTRUDED_CODE, 'Line', 2026));
    await nextTick();
    line.owner.add([EXTRUDED_CODE]);
    line.dimension.value = '3d';

    expect([line.owner.extrudedInScene(EXTRUDED_CODE), line.owner.extrusionCap(EXTRUDED_CODE)]).toStrictEqual([
      false,
      null
    ]);
  });
});
