// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, shallowRef } from 'vue';
import type { ViewKind } from '@mx/map-core';
import type { ResourceTreeLayer } from '@/shared/resource-catalog/api';
import { buildCatalog, type ResourceCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import type { ResourceSymbolOverride } from '../resource-symbols';
import { classItems } from '../classification';
import { defaultSymbol, resourceStyle } from '../style-registry';
import type { PointShape } from '../point-shapes';
import type { ColorField, FillStyle, LineDash, SymbolField } from '../symbols';
import { THEMED_CODE } from '../test-themes';
import { OVERLAY_COLOR, POINT_BADGE_RADIUS } from '../value-overlays';
import { yearColor } from '../year-styles';
import { useResourceSymbols } from './useResourceSymbols';

// 登记了专题的假资源的发布默认：用例里临时设一份（src/test-setup.ts 把真实的换成了空的）
const published = vi.hoisted(() => ({ symbols: undefined as ResourceSymbolOverride | undefined }));

// 专题用测试的登记（test-themes.ts），不依赖真实资源登记的专题
vi.mock('../style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('../style-registry')>();
  const themes = await import('../test-themes');
  const themedStyle = () =>
    published.symbols ? { ...themes.THEMED_STYLE, symbols: published.symbols } : themes.THEMED_STYLE;
  return {
    ...actual,
    resourceStyle: (code: string) => (code === themes.THEMED_CODE ? themedStyle() : actual.resourceStyle(code))
  };
});

afterEach(() => {
  published.symbols = undefined;
});
// 叠加项用测试的登记（test-overlays.ts）：两个面（一个登记了专题、一个有标注字段）和一个点
vi.mock('../value-overlays', async importOriginal => {
  const actual = await importOriginal<typeof import('../value-overlays')>();
  const { GREYED, testOverlaysOf, VACANT } = await import('../test-overlays');
  const { THEMED_CODE: themed } = await import('../test-themes');
  return {
    ...actual,
    valueOverlaysOf: testOverlaysOf({ [themed]: [VACANT], bgdc_gddb: [VACANT], csxhjctb_gyssp: [VACANT, GREYED] })
  };
});

function layer(code: string, geoType: ResourceTreeLayer['geoType']) {
  return { code, name: code, geoType, yearList: [2022] as [number] };
}

// 样式方式按维度固定：二维统一、三维按类别
const FIXED_CODE = 'csxhjctb_cqnfwjza';

// 点、线、面各一个统一符号，水域线层按取值配色；最后一个登记了专题
const CATALOG = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [
      layer('csxhjctb_gyssp', 'Point'),
      layer('bgdc_cjdcqjx', 'Line'),
      layer('bgdc_ccwjq', 'Polygon'),
      layer('csxhjctb_hydl', 'Line'),
      layer(FIXED_CODE, 'Polygon'),
      layer(THEMED_CODE, 'Polygon')
    ]
  }
]);

const BUILDING_RULE = required(resourceStyle(FIXED_CODE).color, '房屋建筑面层的配色规则');

function defaultOf(code: string) {
  const resource = CATALOG.resources.get(code);
  if (!resource) {
    throw new Error(`目录里没有 ${code}`);
  }
  return defaultSymbol(resource);
}

function defaultColor(code: string, field: ColorField): string {
  const symbol: Partial<Record<SymbolField, unknown>> = defaultOf(code);
  const color = symbol[field];
  if (typeof color !== 'string') {
    throw new Error(`${code} 的默认符号没有 ${field}`);
  }
  return color;
}

// 目录为 null 表示还没加载
function setup(catalog: ResourceCatalog | null = CATALOG) {
  const scope = effectScope();
  const source = shallowRef(catalog ?? undefined);
  const symbols = scope.run(() => useResourceSymbols({ catalog: source }));
  if (!symbols) {
    throw new Error('拥有者没有创建');
  }
  return { symbols, catalog: source, [Symbol.dispose]: () => scope.stop() };
}

describe('样式方式按维度固定的资源（classifiedInScene）', () => {
  it('二维统一、三维按类别；在三维改了一类也不影响二维，存下的覆盖不带方式，不能切换', () => {
    const scope = effectScope();
    const dimension = shallowRef<ViewKind>('2d');
    const symbols = scope.run(() => useResourceSymbols({ catalog: CATALOG, dimension }));
    if (!symbols) {
      throw new Error('拥有者没有创建');
    }
    const modes = () => [symbols.modeOf(FIXED_CODE), symbols.overrideOf(FIXED_CODE)?.mode];

    expect(modes()).toStrictEqual(['uniform', 'uniform']);
    dimension.value = '3d';
    expect(modes()).toStrictEqual(['classified', 'classified']);

    const item = classItems(BUILDING_RULE)[0].key;
    symbols.setSymbol({ code: FIXED_CODE, item }, { fillColor: '#123456' });
    expect(symbols.overrides.value.get(FIXED_CODE)?.mode).toBeUndefined();
    expect(symbols.overrideOf(FIXED_CODE)?.items?.[item]).toBeDefined();
    dimension.value = '2d';
    expect(modes()).toStrictEqual(['uniform', 'uniform']);
    // 在二维改统一样式，三维照旧按类别
    symbols.setSymbol({ code: FIXED_CODE }, { fillColor: '#654321' });
    dimension.value = '3d';
    expect(modes()).toStrictEqual(['classified', 'classified']);

    expect(() => symbols.setMode(FIXED_CODE, 'uniform')).toThrow('按维度固定');
    // 别的资源不受维度影响
    expect(symbols.overrideOf('csxhjctb_hydl')).toBeUndefined();
    scope.stop();
  });
});

describe('useResourceSymbols', () => {
  it('改统一样式：只记和默认不同的字段，颜色规范化；改回默认的字段删掉，都改回时删掉这个资源', () => {
    using ctx = setup();
    const { symbols } = ctx;

    symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { fillColor: '#000', size: 'L' });
    expect(symbols.overrides.value.get('csxhjctb_gyssp')).toStrictEqual({
      uniform: { size: 'L', fillColor: 'rgba(0, 0, 0, 1)' }
    });
    expect(symbols.isCustomized('csxhjctb_gyssp')).toBe(true);
    expect(symbols.isCustomized('bgdc_ccwjq')).toBe(false);

    symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { size: 'M' });
    expect(symbols.overrides.value.get('csxhjctb_gyssp')).toStrictEqual({ uniform: { fillColor: 'rgba(0, 0, 0, 1)' } });

    // 默认颜色换一种写法也算改回默认
    symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { fillColor: defaultColor('csxhjctb_gyssp', 'fillColor').toLowerCase() });
    expect(symbols.overrides.value.has('csxhjctb_gyssp')).toBe(false);
    expect(symbols.isCustomized('csxhjctb_gyssp')).toBe(false);
  });

  it('年份轮廓（ADR 0196、0197）：默认关；只记和默认不同的项，改回默认时删掉；算改过符号，恢复资源时一起恢复', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const code = 'csxhjctb_gyssp';

    expect(symbols.yearOutlineOf(code)).toStrictEqual({ visible: false, dash: 'dashed', width: 'S' });
    expect(symbols.hasYearOutlineOverride(code)).toBe(false);
    symbols.setYearOutline(code, { visible: true, width: 'L', dash: 'dashed' });
    expect(symbols.overrides.value.get(code)).toStrictEqual({ yearOutline: { visible: true, width: 'L' } });
    expect(symbols.hasYearOutlineOverride(code)).toBe(true);
    expect(symbols.isCustomized(code)).toBe(true);

    // 颜色规范化后记下；解析不了时抛错
    symbols.setYearOutline(code, { color: '#FF0000' });
    expect(symbols.yearOutlineOf(code).color).toBe('rgba(255, 0, 0, 1)');
    expect(() => symbols.setYearOutline(code, { color: 'nope' })).toThrow('颜色解析不了');

    symbols.resetYearOutline(code);
    expect(symbols.overrides.value.has(code)).toBe(false);

    symbols.setYearOutline(code, { visible: true });
    symbols.resetResource(code);
    expect(symbols.yearOutlineOf(code).visible).toBe(false);
    expect(() => symbols.setYearOutline('nope', { visible: false })).toThrow('不在目录里');
  });

  it('年份轮廓按年份（ADR 0197）：没设过的年份跟着资源；第一次改一年时从它当前的样子起步，之后独立，本体仍跟着资源', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const code = 'csxhjctb_gyssp';

    symbols.setYearOutline(code, { visible: true, width: 'M' });
    expect(symbols.yearOutlineOf(code, 2023)).toStrictEqual({ visible: true, dash: 'dashed', width: 'M' });

    symbols.setYearOutline(code, { color: '#00FF00' }, 2023);
    expect(symbols.overrides.value.get(code)?.yearOutlines).toStrictEqual({
      2023: { visible: true, width: 'M', color: 'rgba(0, 255, 0, 1)' }
    });
    // 这一年只改了轮廓：没有按年份的本体覆盖
    expect(symbols.yearOverrideOf(code, 2023)).toBeUndefined();
    expect(symbols.isCustomized(code, 2023)).toBe(true);
    expect(symbols.isCustomized(code, 2025)).toBe(false);
    expect(symbols.isEdited(code, 2025)).toBe(true);

    // 资源再改，单独设过的这一年不跟着
    symbols.setYearOutline(code, { visible: false });
    expect(symbols.yearOutlineOf(code, 2023).visible).toBe(true);
    expect(symbols.yearOutlineOf(code, 2025).visible).toBe(false);

    // 恢复这一年的轮廓默认：不画，仍单独设置；恢复这一年才回到跟着资源
    symbols.resetYearOutline(code, 2023);
    expect(symbols.overrides.value.get(code)?.yearOutlines).toStrictEqual({ 2023: {} });
    expect(symbols.hasYearOutlineOverride(code, 2023)).toBe(false);
    expect(symbols.isCustomized(code, 2023)).toBe(true);
    symbols.resetYear(code, 2023);
    expect(symbols.overrides.value.get(code)?.yearOutlines).toBeUndefined();
    expect(symbols.isCustomized(code, 2023)).toBe(false);
  });

  it('年份轮廓的颜色预览只参与推导，确认才保存；取消时报回确认的颜色清掉预览；恢复资源时丢弃', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const code = 'csxhjctb_gyssp';
    symbols.setYearOutline(code, { visible: true });

    symbols.previewYearOutlineColor(code, '#0000FF', 2023);
    expect(symbols.overrideOf(code)?.yearOutlines?.[2023]).toMatchObject({ visible: true, color: 'rgba(0, 0, 255, 1)' });
    expect(symbols.overrides.value.get(code)?.yearOutlines).toBeUndefined();
    // 没选过颜色时确认的是年份色
    symbols.previewYearOutlineColor(code, yearColor(2023), 2023);
    expect(symbols.overrideOf(code)?.yearOutlines).toBeUndefined();

    symbols.previewYearOutlineColor(code, '#0000FF');
    expect(symbols.overrideOf(code)?.yearOutline).toMatchObject({ color: 'rgba(0, 0, 255, 1)' });
    symbols.clearYearOutlinePreview(code);
    expect(symbols.overrideOf(code)?.yearOutline).toStrictEqual({ visible: true });

    symbols.previewYearOutlineColor(code, '#0000FF');
    symbols.resetResource(code);
    expect(symbols.overrideOf(code)).toBeUndefined();
  });

  it('值为 undefined 的字段不算改动；自定义大小按步长取整', () => {
    using ctx = setup();
    const { symbols } = ctx;

    symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { size: 4.26, strokeWidth: 3 });
    symbols.setSymbol({ code: 'bgdc_cjdcqjx' }, { width: 0.64, dash: 'dotted' });
    symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { strokeWidth: undefined });

    expect(symbols.overrides.value.get('csxhjctb_gyssp')).toStrictEqual({ uniform: { size: 4.5, strokeWidth: 3 } });
    expect(symbols.overrides.value.get('bgdc_cjdcqjx')).toStrictEqual({ uniform: { width: 0.6, dash: 'dotted' } });
  });

  it('值没变时不替换覆盖', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const empty = symbols.overrides.value;

    symbols.resetSymbol({ code: 'bgdc_ccwjq' });
    symbols.resetAll();
    symbols.setSymbol({ code: 'bgdc_ccwjq' }, { outlineColor: defaultColor('bgdc_ccwjq', 'outlineColor') });
    expect(symbols.overrides.value).toBe(empty);

    symbols.setSymbol({ code: 'bgdc_ccwjq' }, { fillColor: 'rgba(0, 0, 255, 0.5)' });
    const changed = symbols.overrides.value;
    symbols.setSymbol({ code: 'bgdc_ccwjq' }, { fillColor: '#0000FF80' });
    expect(symbols.overrides.value).toBe(changed);
  });

  it('参数不合法时抛错，覆盖不变', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const before = symbols.overrides.value;

    expect(() => symbols.setSymbol({ code: 'nope' }, { size: 'L' })).toThrow('不在目录里');
    expect(() => symbols.setSymbol({ code: 'csxhjctb_hydl', item: '湖泊' }, { color: '#000' })).toThrow('没有取值 湖泊');
    expect(() => symbols.setSymbol({ code: 'bgdc_ccwjq', item: '河流' }, { fillColor: '#000' })).toThrow('没有取值 河流');
    expect(() => symbols.setMode('bgdc_ccwjq', 'uniform')).toThrow('不按属性配色');
    expect(() => symbols.setMode('nope', 'uniform')).toThrow('不在目录里');
    expect(() => symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { color: '#000' })).toThrow('没有 color');
    expect(() => symbols.setSymbol({ code: 'bgdc_ccwjq' }, { fillColor: '不是颜色' })).toThrow('不是颜色');
    expect(() => symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { size: 25 })).toThrow(RangeError);
    expect(() => symbols.setSymbol({ code: 'bgdc_cjdcqjx' }, { width: 0.2 })).toThrow(RangeError);
    expect(() => symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { strokeWidth: 1.5 })).toThrow('描边宽度');
    // 类型不允许，模拟界面传来的脏值
    expect(() => symbols.setSymbol({ code: 'bgdc_cjdcqjx' }, { dash: 'wavy' as LineDash })).toThrow('没有线型');
    expect(() => symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { shape: 'ring' as PointShape })).toThrow('没有形状');
    expect(() => symbols.setSymbol({ code: 'bgdc_cjdcqjx' }, { shape: 'pin' })).toThrow('没有 shape');
    expect(() => symbols.previewColor({ code: 'csxhjctb_gyssp' }, 'color', '#000')).toThrow('没有 color');
    expect(() => symbols.previewColor({ code: 'bgdc_ccwjq' }, 'fillColor', '不是颜色')).toThrow('不是颜色');
    expect(symbols.overrides.value).toBe(before);
    expect(symbols.preview.value).toBeNull();
  });

  it('面的描边与纹理（ADR 0045）：描边宽度按 0.1 取整、0～8，0 也可以；填充方式、描边线型要在范围里；纹理颜色规范化、可以预览', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const pond = { code: 'bgdc_ccwjq' };

    symbols.setSymbol(pond, { outlineWidth: 2.34, fillStyle: 'dot', patternColor: '#000', outlineDash: 'dashed' });
    expect(symbols.overrides.value.get('bgdc_ccwjq')).toStrictEqual({
      uniform: { fillStyle: 'dot', patternColor: 'rgba(0, 0, 0, 1)', outlineWidth: 2.3, outlineDash: 'dashed' }
    });
    symbols.setSymbol(pond, { outlineWidth: 0 });
    expect(symbols.symbolOf(pond)).toMatchObject({ outlineWidth: 0 });

    expect(() => symbols.setSymbol(pond, { outlineWidth: 8.5 })).toThrow(RangeError);
    // 类型不允许，模拟界面传来的脏值
    expect(() => symbols.setSymbol(pond, { fillStyle: 'wave' as FillStyle })).toThrow('没有填充方式');
    expect(() => symbols.setSymbol(pond, { outlineDash: 'wavy' as LineDash })).toThrow('没有线型');
    expect(() => symbols.setSymbol({ code: 'bgdc_cjdcqjx' }, { outlineWidth: 2 })).toThrow('没有 outlineWidth');

    symbols.previewColor(pond, 'patternColor', '#F00');
    expect(symbols.overrideOf('bgdc_ccwjq')?.uniform).toMatchObject({ patternColor: 'rgba(255, 0, 0, 1)' });
  });

  it('目录还没加载时操作抛错', () => {
    using ctx = setup(null);

    expect(() => ctx.symbols.setSymbol({ code: 'bgdc_ccwjq' }, { fillColor: '#000' })).toThrow('不在目录里');
    expect(ctx.symbols.symbolOf({ code: 'bgdc_ccwjq' })).toBeNull();
  });

  it('预览参与推导、不写入覆盖；同一时间只有一个；确认时写入并清掉预览，丢弃时回到原来的颜色', () => {
    using ctx = setup();
    const { symbols } = ctx;

    symbols.previewColor({ code: 'csxhjctb_gyssp' }, 'fillColor', '#00FF00');
    expect(symbols.overrides.value.size).toBe(0);
    expect(symbols.overrideOf('csxhjctb_gyssp')).toStrictEqual({ uniform: { fillColor: 'rgba(0, 255, 0, 1)' } });
    // 编辑器显示确认过的符号，取色器的值不跟着预览走（否则取消时会重置成预览的颜色）
    expect(symbols.symbolOf({ code: 'csxhjctb_gyssp' })).toStrictEqual(defaultOf('csxhjctb_gyssp'));

    symbols.previewColor({ code: 'bgdc_cjdcqjx' }, 'color', '#0000FF');
    expect(symbols.overrideOf('csxhjctb_gyssp')).toBeUndefined();

    // 确认别的资源不影响这个预览
    symbols.setSymbol({ code: 'bgdc_ccwjq' }, { outlineColor: '#000' });
    expect(symbols.preview.value).toStrictEqual({ code: 'bgdc_cjdcqjx', field: 'color', color: 'rgba(0, 0, 255, 1)' });

    symbols.setSymbol({ code: 'bgdc_cjdcqjx' }, { color: '#0000FF' });
    expect(symbols.preview.value).toBeNull();
    expect(symbols.overrides.value.get('bgdc_cjdcqjx')).toStrictEqual({ uniform: { color: 'rgba(0, 0, 255, 1)' } });

    symbols.previewColor({ code: 'bgdc_cjdcqjx' }, 'color', '#FF0000');
    expect(symbols.overrideOf('bgdc_cjdcqjx')).toStrictEqual({ uniform: { color: 'rgba(255, 0, 0, 1)' } });
    symbols.clearPreview({ code: 'bgdc_cjdcqjx' });
    expect(symbols.overrideOf('bgdc_cjdcqjx')).toStrictEqual({ uniform: { color: 'rgba(0, 0, 255, 1)' } });
  });

  it('丢弃预览只丢弃这个目标的：预览属于别的资源、同一资源的别的取值时不动', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const canal = { code: 'csxhjctb_hydl', item: '水渠' };
    symbols.previewColor(canal, 'color', '#FF0000');

    symbols.clearPreview({ code: 'bgdc_ccwjq' });
    symbols.clearPreview({ code: 'csxhjctb_hydl' });
    symbols.clearPreview({ code: 'csxhjctb_hydl', item: '河流' });
    expect(symbols.preview.value).toStrictEqual({ ...canal, field: 'color', color: 'rgba(255, 0, 0, 1)' });

    symbols.clearPreview({ code: 'csxhjctb_hydl', item: '水渠' });
    expect(symbols.preview.value).toBeNull();
  });

  it('取色器报回确认的颜色（取消、打开时）：清掉这个字段的预览，不设新的预览；别的字段的预览不动', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setSymbol({ code: 'bgdc_ccwjq' }, { outlineColor: '#000' });

    // 打开时报一次换了写法的确认值
    symbols.previewColor({ code: 'bgdc_ccwjq' }, 'outlineColor', 'rgb(0, 0, 0)');
    symbols.previewColor({ code: 'bgdc_ccwjq' }, 'fillColor', defaultColor('bgdc_ccwjq', 'fillColor'));
    expect(symbols.preview.value).toBeNull();

    symbols.previewColor({ code: 'bgdc_ccwjq' }, 'outlineColor', '#F00');
    symbols.previewColor({ code: 'bgdc_ccwjq' }, 'fillColor', defaultColor('bgdc_ccwjq', 'fillColor'));
    expect(symbols.preview.value).toStrictEqual({ code: 'bgdc_ccwjq', field: 'outlineColor', color: 'rgba(255, 0, 0, 1)' });

    // 取消时重置回确认的值
    symbols.previewColor({ code: 'bgdc_ccwjq' }, 'outlineColor', 'rgba(0, 0, 0, 1)');
    expect(symbols.preview.value).toBeNull();
    expect(symbols.overrideOf('bgdc_ccwjq')).toStrictEqual({ uniform: { outlineColor: 'rgba(0, 0, 0, 1)' } });
  });

  it('确认过的符号：统一样式对任何资源都有，取值用取值的颜色作默认；目录里没有的资源、规则里没有的取值为 null', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setSymbol({ code: 'bgdc_cjdcqjx' }, { dash: 'dashDot' });

    expect(symbols.symbolOf({ code: 'bgdc_cjdcqjx' })).toStrictEqual({ ...defaultOf('bgdc_cjdcqjx'), dash: 'dashDot' });
    expect(symbols.symbolOf({ code: 'bgdc_ccwjq' })).toStrictEqual(defaultOf('bgdc_ccwjq'));
    expect(symbols.symbolOf({ code: 'csxhjctb_hydl' })).toStrictEqual(defaultOf('csxhjctb_hydl'));
    expect(symbols.symbolOf({ code: 'csxhjctb_hydl', item: '水渠' })).toStrictEqual({
      geometry: 'line',
      color: '#4FC3F7',
      width: 'M',
      dash: 'solid'
    });
    expect(symbols.symbolOf({ code: 'csxhjctb_hydl', item: '湖泊' })).toBeNull();
    expect(symbols.symbolOf({ code: 'nope' })).toBeNull();
  });

  it('分类样式：按取值改符号，只记和取值默认不同的字段；取值的预览只叠加在这个取值上，确认别的取值不清掉它', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const canal = { code: 'csxhjctb_hydl', item: '水渠' };
    const river = { code: 'csxhjctb_hydl', item: '河流' };

    symbols.setSymbol(canal, { color: '#4FC3F7', width: 'L' });
    expect(symbols.overrides.value.get('csxhjctb_hydl')).toStrictEqual({ items: { 水渠: { width: 'L' } } });
    expect(symbols.hasOverride(canal)).toBe(true);
    expect(symbols.hasOverride(river)).toBe(false);
    expect(symbols.hasOverride({ code: 'csxhjctb_hydl' })).toBe(false);

    symbols.previewColor(river, 'color', '#000');
    symbols.setSymbol(canal, { dash: 'dotted' });
    expect(symbols.preview.value).toStrictEqual({ code: 'csxhjctb_hydl', item: '河流', field: 'color', color: 'rgba(0, 0, 0, 1)' });
    expect(symbols.overrideOf('csxhjctb_hydl')).toStrictEqual({
      items: { 水渠: { width: 'L', dash: 'dotted' }, 河流: { color: 'rgba(0, 0, 0, 1)' } }
    });

    symbols.setSymbol(river, { width: 'S' });
    expect(symbols.preview.value).toBeNull();
  });

  it('样式方式：默认分类；换成统一样式时各取值的覆盖保留，换回分类时不再记方式；只选了统一样式也算改过', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setSymbol({ code: 'csxhjctb_hydl', item: '水渠' }, { width: 'L' });
    expect(symbols.modeOf('csxhjctb_hydl')).toBe('classified');
    expect(symbols.modeOf('bgdc_ccwjq')).toBeNull();
    expect(symbols.modeOf('nope')).toBeNull();
    // 按属性配色，但不在目录里
    expect(symbols.modeOf('bgdc_dltb')).toBeNull();

    symbols.previewColor({ code: 'csxhjctb_hydl', item: '河流' }, 'color', '#000');
    symbols.setMode('csxhjctb_hydl', 'uniform');
    expect(symbols.preview.value).toBeNull();
    expect(symbols.modeOf('csxhjctb_hydl')).toBe('uniform');
    expect(symbols.overrides.value.get('csxhjctb_hydl')).toStrictEqual({ mode: 'uniform', items: { 水渠: { width: 'L' } } });

    symbols.resetSymbol({ code: 'csxhjctb_hydl', item: '水渠' });
    expect(symbols.overrides.value.get('csxhjctb_hydl')).toStrictEqual({ mode: 'uniform' });
    expect(symbols.isCustomized('csxhjctb_hydl')).toBe(true);

    const before = symbols.overrides.value;
    symbols.setMode('csxhjctb_hydl', 'uniform');
    expect(symbols.overrides.value).toBe(before);
    symbols.setMode('csxhjctb_hydl', 'classified');
    expect(symbols.overrides.value.has('csxhjctb_hydl')).toBe(false);
  });

  it('有统一样式的覆盖时，选了分类样式要记下来：否则按"调过统一样式就是统一样式"变回去（ADR 0123 第 3 节）', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setMode('csxhjctb_hydl', 'uniform');
    symbols.setSymbol({ code: 'csxhjctb_hydl' }, { color: '#000' });

    symbols.setMode('csxhjctb_hydl', 'classified');
    expect(symbols.modeOf('csxhjctb_hydl')).toBe('classified');
    expect(symbols.overrides.value.get('csxhjctb_hydl')).toStrictEqual({
      uniform: { color: 'rgba(0, 0, 0, 1)' },
      mode: 'classified'
    });

    symbols.setMode('csxhjctb_hydl', 'uniform');
    expect(symbols.modeOf('csxhjctb_hydl')).toBe('uniform');
  });

  it('恢复一个资源：样式方式、统一样式、各取值和它的预览一起去掉，别的资源不动', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setMode('csxhjctb_hydl', 'uniform');
    symbols.setSymbol({ code: 'csxhjctb_hydl' }, { color: '#000' });
    symbols.setSymbol({ code: 'csxhjctb_hydl', item: '河流' }, { width: 'XL' });
    symbols.setSymbol({ code: 'bgdc_ccwjq' }, { fillColor: '#000' });
    symbols.previewColor({ code: 'csxhjctb_hydl', item: '水渠' }, 'color', '#F00');

    symbols.resetResource('csxhjctb_hydl');
    expect([...symbols.overrides.value.keys()]).toStrictEqual(['bgdc_ccwjq']);
    expect(symbols.preview.value).toBeNull();
  });

  it('恢复默认：单个资源连同它的预览；全部资源连同预览', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { size: 'XL' });
    symbols.setSymbol({ code: 'bgdc_ccwjq' }, { fillColor: '#000' });
    symbols.previewColor({ code: 'bgdc_ccwjq' }, 'outlineColor', '#FFF');

    symbols.resetSymbol({ code: 'csxhjctb_gyssp' });
    expect([...symbols.overrides.value.keys()]).toStrictEqual(['bgdc_ccwjq']);
    expect(symbols.preview.value).not.toBeNull();

    symbols.resetSymbol({ code: 'bgdc_ccwjq' });
    expect(symbols.overrides.value.size).toBe(0);
    expect(symbols.preview.value).toBeNull();

    symbols.setSymbol({ code: 'bgdc_ccwjq' }, { fillColor: '#000' });
    symbols.previewColor({ code: 'bgdc_cjdcqjx' }, 'color', '#FFF');
    symbols.resetAll();
    expect(symbols.overrides.value.size).toBe(0);
    expect(symbols.preview.value).toBeNull();
  });

  it('标注（ADR 0160）：只记和默认不同的字段，和符号的覆盖放在一起；没有登记字段的资源没有标注', () => {
    using ctx = setup();
    const { symbols } = ctx;

    expect(symbols.labelOf('csxhjctb_gyssp')).toMatchObject({ field: 'name', size: 12, placement: 'bottom' });
    expect(symbols.labelOf('bgdc_ccwjq')).toBeNull();

    symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { size: 'L' });
    symbols.setLabel('csxhjctb_gyssp', { field: 'type', size: 16, color: '#000' });
    expect(symbols.overrides.value.get('csxhjctb_gyssp')).toStrictEqual({
      uniform: { size: 'L' },
      label: { field: 'type', size: 16, color: 'rgba(0, 0, 0, 1)' }
    });
    expect(symbols.labelOf('csxhjctb_gyssp')).toMatchObject({ field: 'type', size: 16, color: 'rgba(0, 0, 0, 1)' });
    expect(symbols.hasLabelOverride('csxhjctb_gyssp')).toBe(true);
    // 图例的"改过符号"只说符号：只改了标注不算（标注在标注编辑器里恢复）
    expect(symbols.isCustomized('csxhjctb_hydl')).toBe(false);
    symbols.setLabel('csxhjctb_hydl', { size: 14 });
    expect(symbols.isCustomized('csxhjctb_hydl')).toBe(false);
    expect(symbols.isCustomized('csxhjctb_gyssp')).toBe(true);

    symbols.setLabel('csxhjctb_gyssp', { size: 12 });
    expect(symbols.overrides.value.get('csxhjctb_gyssp')?.label).toStrictEqual({
      field: 'type',
      color: 'rgba(0, 0, 0, 1)'
    });
  });

  it('标注的参数不合法时抛错，覆盖不变：没登记的字段、这种几何没有的放置方式、级别反了或越界、不是颜色、资源没有字段', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setLabel('csxhjctb_gyssp', { size: 14 });

    expect(() => symbols.setLabel('csxhjctb_gyssp', { field: 'guid' })).toThrow('没有字段');
    expect(() => symbols.setLabel('csxhjctb_gyssp', { placement: 'line' })).toThrow('不能放在');
    expect(() => symbols.setLabel('csxhjctb_gyssp', { placement: 'top' })).toThrow('不能放在');
    expect(() => symbols.setLabel('csxhjctb_gyssp', { minzoom: 18, maxzoom: 16 })).toThrow(RangeError);
    expect(() => symbols.setLabel('csxhjctb_gyssp', { minzoom: 18 })).not.toThrow();
    expect(() => symbols.setLabel('csxhjctb_gyssp', { maxzoom: 17 })).toThrow(RangeError);
    expect(() => symbols.setLabel('csxhjctb_gyssp', { maxzoom: 21 })).toThrow(RangeError);
    expect(() => symbols.setLabel('csxhjctb_gyssp', { color: '不是颜色' })).toThrow('不是颜色');
    expect(() => symbols.setLabel('bgdc_ccwjq', { size: 14 })).toThrow('没有可标注的字段');
    expect(symbols.overrides.value.get('csxhjctb_gyssp')?.label).toStrictEqual({ size: 14, minzoom: 18 });
  });

  it('标注颜色的预览：参与推导、不写入；取色器报回确认的颜色时清掉；确认时写入并清掉', () => {
    using ctx = setup();
    const { symbols } = ctx;

    symbols.previewLabelColor('csxhjctb_gyssp', 'color', '#ff0000');
    expect(symbols.overrides.value.has('csxhjctb_gyssp')).toBe(false);
    expect(symbols.overrideOf('csxhjctb_gyssp')).toStrictEqual({ label: { color: 'rgba(255, 0, 0, 1)' } });
    expect(symbols.overrideOf('csxhjctb_hydl')).toBeUndefined();

    // 取消时取色器报回确认过的颜色（点的默认文字颜色）
    symbols.previewLabelColor('csxhjctb_gyssp', 'color', '#374151');
    expect(symbols.overrideOf('csxhjctb_gyssp')).toBeUndefined();

    symbols.previewLabelColor('csxhjctb_gyssp', 'haloColor', '#000');
    symbols.setLabel('csxhjctb_gyssp', { haloColor: '#000' });
    expect(symbols.overrideOf('csxhjctb_gyssp')).toStrictEqual({ label: { haloColor: 'rgba(0, 0, 0, 1)' } });
    expect(() => symbols.previewLabelColor('csxhjctb_gyssp', 'color', '红')).toThrow('不是颜色');
    expect(() => symbols.previewLabelColor('bgdc_ccwjq', 'color', '#000')).toThrow('没有可标注的字段');
  });

  it('恢复默认标注只去掉标注；恢复一个资源、全部恢复时标注和它的预览一起去掉', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { size: 'L' });
    symbols.setLabel('csxhjctb_gyssp', { size: 16 });
    symbols.setLabel('csxhjctb_hydl', { size: 16 });

    symbols.resetLabel('csxhjctb_gyssp');
    expect(symbols.overrides.value.get('csxhjctb_gyssp')).toStrictEqual({ uniform: { size: 'L' } });
    expect(symbols.hasLabelOverride('csxhjctb_gyssp')).toBe(false);

    symbols.previewLabelColor('csxhjctb_hydl', 'color', '#f00');
    symbols.resetResource('csxhjctb_hydl');
    expect(symbols.overrideOf('csxhjctb_hydl')).toBeUndefined();

    symbols.setLabel('csxhjctb_hydl', { size: 14 });
    symbols.previewLabelColor('csxhjctb_hydl', 'color', '#f00');
    symbols.resetAll();
    expect(symbols.overrideOf('csxhjctb_hydl')).toBeUndefined();
    expect(symbols.overrides.value.size).toBe(0);
  });
});

describe('useResourceSymbols 的专题', () => {
  const BLUE = 'rgba(0, 0, 255, 1)';
  const RED = 'rgba(255, 0, 0, 1)';
  // 基本专题和"阶段"专题都有兜底的键 $other
  const baseOther = { code: THEMED_CODE, item: '$other' };
  const stageOther = { code: THEMED_CODE, item: '$other', theme: 'stage' };

  it('切换专题：记在覆盖里，算改过；切回基本专题时不记；登记里没有的专题、没登记专题的资源抛错', () => {
    using ctx = setup();
    const { symbols } = ctx;
    expect(symbols.themeOf(THEMED_CODE)).toBeUndefined();

    symbols.setTheme(THEMED_CODE, 'stage');
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({ theme: 'stage' });
    expect(symbols.themeOf(THEMED_CODE)).toBe('stage');
    expect(symbols.isCustomized(THEMED_CODE)).toBe(true);

    symbols.setTheme(THEMED_CODE, undefined);
    expect(symbols.overrides.value.has(THEMED_CODE)).toBe(false);
    expect(symbols.isCustomized(THEMED_CODE)).toBe(false);

    expect(() => symbols.setTheme(THEMED_CODE, 'gone')).toThrow('没有专题 gone');
    expect(() => symbols.setTheme('csxhjctb_hydl', 'stage')).toThrow('没有专题 stage');
    expect(() => symbols.setTheme('bgdc_ccwjq', undefined)).toThrow('不按属性配色');
    expect(symbols.overrides.value.size).toBe(0);
  });

  it('专题的取值：默认用专题的颜色，改动记在这个专题下，不碰基本专题同一个键；登记里没有的专题为 null', () => {
    using ctx = setup();
    const { symbols } = ctx;

    expect(symbols.symbolOf({ code: THEMED_CODE, item: '传统', theme: 'stage' })).toMatchObject({ fillColor: '#2278BE' });
    expect(symbols.symbolOf(stageOther)).toMatchObject({ fillColor: '#777777' });
    expect(symbols.symbolOf(baseOther)).toMatchObject({ fillColor: '#999999' });
    expect(symbols.symbolOf({ code: THEMED_CODE, item: '传统' })).toBeNull();
    expect(symbols.symbolOf({ code: THEMED_CODE, item: '传统', theme: 'gone' })).toBeNull();

    symbols.setSymbol(stageOther, { fillColor: BLUE });
    symbols.setSymbol(baseOther, { fillColor: RED });
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({
      items: { $other: { fillColor: RED } },
      themes: { stage: { items: { $other: { fillColor: BLUE } } } }
    });
    expect(symbols.hasOverride(stageOther)).toBe(true);

    symbols.resetSymbol(stageOther);
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({ items: { $other: { fillColor: RED } } });
    expect(symbols.hasOverride(stageOther)).toBe(false);
    expect(symbols.hasOverride(baseOther)).toBe(true);
  });

  it('专题的取值按这个专题的发布默认，不用基本专题同一个键的；和发布默认相同的改动不记', () => {
    const GREEN = 'rgba(0, 255, 0, 1)';
    published.symbols = {
      items: { $other: { fillColor: GREEN } },
      themes: { stage: { items: { 传统: { fillColor: BLUE } } } }
    };
    using ctx = setup();
    const { symbols } = ctx;

    expect(symbols.symbolOf(baseOther)).toMatchObject({ fillColor: GREEN });
    expect(symbols.symbolOf(stageOther)).toMatchObject({ fillColor: '#777777' });
    expect(symbols.symbolOf({ code: THEMED_CODE, item: '传统', theme: 'stage' })).toMatchObject({ fillColor: BLUE });

    symbols.setSymbol({ code: THEMED_CODE, item: '传统', theme: 'stage' }, { fillColor: '#00F' });
    expect(symbols.overrides.value.has(THEMED_CODE)).toBe(false);
  });

  it('切回基本专题后只剩各专题的取值时仍算改过', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setTheme(THEMED_CODE, 'stage');
    symbols.setSymbol(stageOther, { fillColor: BLUE });
    symbols.setTheme(THEMED_CODE, undefined);

    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({
      themes: { stage: { items: { $other: { fillColor: BLUE } } } }
    });
    expect(symbols.isCustomized(THEMED_CODE)).toBe(true);
  });

  it('预览按目标的专题：别的专题同一个键的丢弃不动它，切换专题时清掉', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setTheme(THEMED_CODE, 'stage');

    symbols.previewColor(stageOther, 'fillColor', '#00F');
    expect(symbols.preview.value).toStrictEqual({ ...stageOther, field: 'fillColor', color: BLUE });
    expect(symbols.overrideOf(THEMED_CODE)).toStrictEqual({
      theme: 'stage',
      themes: { stage: { items: { $other: { fillColor: BLUE } } } }
    });

    symbols.clearPreview(baseOther);
    expect(symbols.preview.value).not.toBeNull();
    // 确认基本专题同一个键不清掉这个预览
    symbols.setSymbol(baseOther, { fillColor: RED });
    expect(symbols.preview.value).not.toBeNull();

    symbols.setTheme(THEMED_CODE, undefined);
    expect(symbols.preview.value).toBeNull();
  });

  it('恢复一个资源、全部恢复时回到基本专题，各专题的取值一起去掉', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setTheme(THEMED_CODE, 'stage');
    symbols.setSymbol(stageOther, { fillColor: BLUE });

    symbols.resetResource(THEMED_CODE);
    expect(symbols.overrides.value.has(THEMED_CODE)).toBe(false);
    expect(symbols.themeOf(THEMED_CODE)).toBeUndefined();

    symbols.setTheme(THEMED_CODE, 'stage');
    symbols.resetAll();
    expect(symbols.themeOf(THEMED_CODE)).toBeUndefined();
  });

  it('改样式方式时专题和各专题的取值都留着，换回按类别配色时还是原来的专题', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setTheme(THEMED_CODE, 'stage');
    symbols.setSymbol(stageOther, { fillColor: BLUE });
    const themes = { stage: { items: { $other: { fillColor: BLUE } } } };

    symbols.setMode(THEMED_CODE, 'uniform');
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({ mode: 'uniform', theme: 'stage', themes });
    expect(symbols.modeOf(THEMED_CODE)).toBe('uniform');
    symbols.setMode(THEMED_CODE, 'classified');
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({ theme: 'stage', themes });
    expect(symbols.themeOf(THEMED_CODE)).toBe('stage');
  });
});

describe('useResourceSymbols 的叠加项', () => {
  const BLUE = 'rgba(0, 0, 255, 1)';
  const OVERLAID = buildCatalog([
    {
      code: null,
      name: '测试',
      children: [layer(THEMED_CODE, 'Polygon'), layer('bgdc_gddb', 'Polygon'), layer('csxhjctb_gyssp', 'Point')]
    }
  ]);
  const outline = { code: THEMED_CODE, overlay: 'vacant', part: 'outline' } as const;
  const badge = { code: THEMED_CODE, overlay: 'vacant', part: 'badge' } as const;

  it('两个部分的默认符号来自登记；改动记在叠加项的部分下，只记和默认不同的字段，颜色规范化', () => {
    using ctx = setup(OVERLAID);
    const { symbols } = ctx;
    expect(symbols.symbolOf(outline)).toMatchObject({
      geometry: 'fill',
      fillStyle: 'none',
      outlineDash: 'dashed',
      outlineWidth: 'XL'
    });
    expect(symbols.symbolOf(badge)).toMatchObject({ geometry: 'circle', shape: 'circle' });

    symbols.setSymbol(outline, { outlineDash: 'solid', outlineWidth: 'XL' });
    symbols.setSymbol(badge, { fillColor: '#00F' });
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({
      overlays: { vacant: { outline: { outlineDash: 'solid' }, badge: { fillColor: BLUE } } }
    });
    expect(symbols.symbolOf(outline)).toMatchObject({ outlineDash: 'solid' });
    expect(symbols.hasOverride(outline)).toBe(true);
    expect(symbols.isCustomized(THEMED_CODE)).toBe(true);
    // 叠加项和统一样式、取值、样式方式互不影响
    expect(symbols.hasOverride({ code: THEMED_CODE })).toBe(false);
    expect(symbols.modeOf(THEMED_CODE)).toBe('classified');
  });

  it('发布默认叠加在登记的默认上，只用这个部分能调的字段；用户的改动再叠加在上面，和发布默认相同的不记', () => {
    using ctx = setup(OVERLAID);
    const { symbols } = ctx;
    const outlineBefore = symbols.symbolOf(outline);
    const badgeBefore = symbols.symbolOf(badge);
    published.symbols = {
      overlays: {
        vacant: { outline: { outlineDash: 'solid', fillColor: '#000000' }, badge: { fillColor: BLUE, shape: 'square' } }
      }
    };

    expect(symbols.symbolOf(outline)).toStrictEqual({ ...outlineBefore, outlineDash: 'solid' });
    expect(symbols.symbolOf(badge)).toStrictEqual({ ...badgeBefore, fillColor: BLUE });

    symbols.setSymbol(badge, { fillColor: '#00F' });
    expect(symbols.overrides.value.has(THEMED_CODE)).toBe(false);
    symbols.setSymbol(outline, { outlineDash: 'dotted' });
    expect(symbols.symbolOf(outline)).toMatchObject({ outlineDash: 'dotted' });
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({
      overlays: { vacant: { outline: { outlineDash: 'dotted' } } }
    });
  });

  it('只能改这个部分的字段：描边不能改填充方式，徽标只能改颜色；登记里没有的叠加项、点上的描边为 null、改动抛错', () => {
    using ctx = setup(OVERLAID);
    const { symbols } = ctx;

    expect(() => symbols.setSymbol(outline, { fillStyle: 'solid' })).toThrow('没有 fillStyle');
    expect(() => symbols.setSymbol(badge, { shape: 'square' })).toThrow('没有 shape');
    expect(() => symbols.setSymbol(badge, { outlineColor: '#000' })).toThrow('没有 outlineColor');
    expect(() => symbols.previewColor(outline, 'fillColor', '#000')).toThrow('没有 fillColor');
    expect(() => symbols.setSymbol(outline, { outlineDash: 'wavy' as LineDash })).toThrow('没有线型');
    const gone = { code: THEMED_CODE, overlay: 'gone', part: 'outline' } as const;
    const pointOutline = { code: 'csxhjctb_gyssp', overlay: 'vacant', part: 'outline' } as const;
    expect(symbols.symbolOf(gone)).toBeNull();
    expect(symbols.symbolOf(pointOutline)).toBeNull();
    expect(() => symbols.setSymbol(gone, { outlineDash: 'solid' })).toThrow('没有叠加项 gone');
    expect(() => symbols.setSymbol(pointOutline, { outlineColor: '#000' })).toThrow('没有叠加项 vacant');
    expect(symbols.overrides.value.size).toBe(0);
  });

  it('点的小标：登记的形状和颜色，只能改颜色，记在叠加项的 badge 下', () => {
    using ctx = setup(OVERLAID);
    const { symbols } = ctx;
    const star = { code: 'csxhjctb_gyssp', overlay: 'vacant', part: 'badge' } as const;

    expect(symbols.symbolOf(star)).toStrictEqual({
      geometry: 'circle',
      shape: 'circle',
      size: POINT_BADGE_RADIUS,
      fillColor: OVERLAY_COLOR,
      strokeColor: '#FFFFFF',
      strokeWidth: 1
    });
    expect(() => symbols.setSymbol(star, { shape: 'square' })).toThrow('没有 shape');

    symbols.setSymbol(star, { fillColor: '#00F' });
    expect(symbols.overrides.value.get('csxhjctb_gyssp')).toStrictEqual({
      overlays: { vacant: { badge: { fillColor: BLUE } } }
    });
    expect(symbols.symbolOf(star)).toMatchObject({ shape: 'circle', fillColor: BLUE });
  });

  it('点的改色：默认是登记的颜色的圆点，只能改填充色，记在叠加项的 tint 下；预览只叠在这一部分；面上的叠加项没有改色', () => {
    using ctx = setup(OVERLAID);
    const { symbols } = ctx;
    const tint = { code: 'csxhjctb_gyssp', overlay: 'greyed', part: 'tint' } as const;

    expect(symbols.symbolOf(tint)).toStrictEqual({
      geometry: 'circle',
      shape: 'circle',
      size: 'M',
      fillColor: '#9AA0A6',
      strokeColor: '#FFFFFF',
      strokeWidth: 1
    });
    expect(() => symbols.setSymbol(tint, { size: 'L' })).toThrow('没有 size');
    expect(() => symbols.setSymbol(tint, { strokeColor: '#000' })).toThrow('没有 strokeColor');

    symbols.previewColor(tint, 'fillColor', '#00F');
    expect(symbols.overrideOf('csxhjctb_gyssp')).toStrictEqual({ overlays: { greyed: { tint: { fillColor: BLUE } } } });
    expect(symbols.overrides.value.size).toBe(0);

    symbols.setSymbol(tint, { fillColor: '#00F' });
    expect(symbols.overrides.value.get('csxhjctb_gyssp')).toStrictEqual({
      overlays: { greyed: { tint: { fillColor: BLUE } } }
    });
    expect(symbols.symbolOf(tint)).toMatchObject({ fillColor: BLUE });
    expect(symbols.hasOverride(tint)).toBe(true);
    symbols.resetOverlay('csxhjctb_gyssp', 'greyed');
    expect(symbols.overrides.value.has('csxhjctb_gyssp')).toBe(false);

    const onFill = { code: THEMED_CODE, overlay: 'vacant', part: 'tint' } as const;
    expect(symbols.symbolOf(onFill)).toBeNull();
    expect(() => symbols.setSymbol(onFill, { fillColor: '#000' })).toThrow('没有叠加项 vacant');
  });

  it('预览只叠加在这个部分上：丢弃别的部分、统一样式不动它，确认时写入并清掉', () => {
    using ctx = setup(OVERLAID);
    const { symbols } = ctx;

    symbols.previewColor(badge, 'fillColor', '#00F');
    expect(symbols.overrideOf(THEMED_CODE)).toStrictEqual({ overlays: { vacant: { badge: { fillColor: BLUE } } } });
    expect(symbols.overrides.value.size).toBe(0);
    symbols.clearPreview(outline);
    symbols.clearPreview({ code: THEMED_CODE });
    expect(symbols.preview.value).not.toBeNull();

    symbols.setSymbol(badge, { fillColor: '#00F' });
    expect(symbols.preview.value).toBeNull();
    expect(symbols.overrideOf(THEMED_CODE)).toStrictEqual({ overlays: { vacant: { badge: { fillColor: BLUE } } } });
  });

  it('恢复一个部分；恢复这个叠加项时两个部分和它们的预览一起去掉，取值不动；恢复整个资源也去掉叠加项', () => {
    using ctx = setup(OVERLAID);
    const { symbols } = ctx;
    symbols.setSymbol({ code: THEMED_CODE, item: '$other' }, { fillColor: '#00F' });
    symbols.setSymbol(outline, { outlineDash: 'solid' });
    symbols.setSymbol(badge, { fillColor: '#00F' });

    symbols.resetSymbol(badge);
    expect(symbols.overrides.value.get(THEMED_CODE)?.overlays).toStrictEqual({
      vacant: { outline: { outlineDash: 'solid' } }
    });

    symbols.setSymbol(badge, { fillColor: '#00F' });
    symbols.previewColor(outline, 'outlineColor', '#000');
    symbols.resetOverlay(THEMED_CODE, 'vacant');
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({ items: { $other: { fillColor: BLUE } } });
    expect(symbols.preview.value).toBeNull();

    symbols.setSymbol(outline, { outlineDash: 'solid' });
    symbols.resetResource(THEMED_CODE);
    expect(symbols.overrides.value.has(THEMED_CODE)).toBe(false);
  });

  it('切换专题、样式方式，改标注、恢复标注时叠加项留着', () => {
    using ctx = setup(OVERLAID);
    const { symbols } = ctx;
    const overlays = { vacant: { outline: { outlineDash: 'solid' } } };
    symbols.setSymbol(outline, { outlineDash: 'solid' });
    symbols.setTheme(THEMED_CODE, 'stage');
    symbols.setMode(THEMED_CODE, 'uniform');
    expect(symbols.overrides.value.get(THEMED_CODE)).toStrictEqual({ mode: 'uniform', theme: 'stage', overlays });

    const gddb = { code: 'bgdc_gddb', overlay: 'vacant', part: 'outline' } as const;
    symbols.setSymbol(gddb, { outlineDash: 'solid' });
    symbols.setLabel('bgdc_gddb', { size: 16 });
    expect(symbols.overrides.value.get('bgdc_gddb')).toStrictEqual({ label: { size: 16 }, overlays });
    symbols.resetLabel('bgdc_gddb');
    expect(symbols.overrides.value.get('bgdc_gddb')).toStrictEqual({ overlays });
  });

  it('年份轮廓单年取色取消：报回显示的默认年份色时清掉临时预览，不锁死资源级覆盖', () => {
    using ctx = setup();
    const { symbols } = ctx;
    const shownDefault = yearColor(2025);

    symbols.previewYearOutlineColor('csxhjctb_hydl', '#ff0000', undefined, shownDefault);
    expect(symbols.overrideOf('csxhjctb_hydl')?.yearOutline?.color).toBe('rgba(255, 0, 0, 1)');

    symbols.previewYearOutlineColor('csxhjctb_hydl', shownDefault, undefined, shownDefault);
    expect(symbols.overrideOf('csxhjctb_hydl')).toBeUndefined();
  });
});
