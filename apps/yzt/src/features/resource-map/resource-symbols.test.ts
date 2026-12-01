import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, shallowRef } from 'vue';
import type { ResourceTreeLayer } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { createMemoryStore } from '@/shared/storage/key-value-store';
import { createTestPreferenceScope } from '@/shared/storage/testing';
import { PREFERENCE_WRITE_DEBOUNCE } from '@/shared/storage/use-preference';
import { useResourceSymbols } from './composables/useResourceSymbols';
import { POINT_SHAPE_NAMES } from './point-shapes';
import {
  effectiveOverride,
  fromStoredSymbols,
  layerMode,
  pruneOverride,
  RESOURCE_SYMBOLS_VERSION,
  type ResourceSymbolOverride,
  storedSymbolsSchema,
  targetOverride,
  toStoredSymbols,
  withTargetOverride
} from './resource-symbols';

const KEY = 'zhangsan/resource-symbols';

function layer(code: string, geoType: ResourceTreeLayer['geoType']) {
  return { code, name: code, geoType, yearList: [2022] as [number] };
}

const CATALOG = buildCatalog([
  { code: null, name: '测试', children: [layer('csxhjctb_gyssp', 'Point'), layer('szy_kt', 'Polygon')] }
]);

function setup(store = createMemoryStore()) {
  const effect = effectScope();
  const { scope } = createTestPreferenceScope(store);
  const symbols = effect.run(() => useResourceSymbols({ catalog: shallowRef(CATALOG), preferences: scope }));
  if (!symbols) {
    throw new Error('拥有者没有创建');
  }
  return { symbols, store, [Symbol.dispose]: () => effect.stop() };
}

const BLACK = 'rgba(0, 0, 0, 1)';
const BLUE = 'rgba(0, 0, 255, 1)';

describe('effectiveOverride', () => {
  const overrides = new Map<string, ResourceSymbolOverride>([
    ['hydl', { uniform: { color: BLACK }, items: { 河流: { width: 'L' } } }]
  ]);

  it('没有预览、预览的是别的资源时就是确认过的覆盖', () => {
    expect(effectiveOverride(overrides, null, 'hydl')).toBe(overrides.get('hydl'));
    expect(effectiveOverride(overrides, { code: 'other', field: 'color', color: BLUE }, 'hydl')).toBe(overrides.get('hydl'));
  });

  it('预览叠加在目标（统一样式或某个取值）确认过的覆盖上，其他部分不变；没有覆盖的资源也能预览', () => {
    expect(effectiveOverride(overrides, { code: 'hydl', field: 'color', color: BLUE }, 'hydl')).toStrictEqual({
      uniform: { color: BLUE },
      items: { 河流: { width: 'L' } }
    });
    expect(effectiveOverride(overrides, { code: 'hydl', item: '河流', field: 'color', color: BLUE }, 'hydl')).toStrictEqual({
      uniform: { color: BLACK },
      items: { 河流: { width: 'L', color: BLUE } }
    });
    expect(effectiveOverride(new Map(), { code: 'hydl', item: '水渠', field: 'color', color: BLUE }, 'hydl')).toStrictEqual({
      items: { 水渠: { color: BLUE } }
    });
  });
});

describe('覆盖的整理', () => {
  it('去掉空的统一样式和取值，什么都不剩时为 undefined；只选了统一样式也是覆盖', () => {
    expect(pruneOverride({ uniform: {}, items: { 河流: {} } })).toBeUndefined();
    expect(pruneOverride({ mode: 'uniform', uniform: {}, items: { 河流: {}, 水渠: { color: BLUE } } })).toStrictEqual({
      mode: 'uniform',
      items: { 水渠: { color: BLUE } }
    });
  });

  it('换掉目标的覆盖，其他部分保留；换成空的就是去掉', () => {
    const override: ResourceSymbolOverride = { uniform: { color: BLACK }, items: { 河流: { width: 'L' } } };

    expect(targetOverride(override, '河流')).toStrictEqual({ width: 'L' });
    expect(targetOverride(override, undefined)).toStrictEqual({ color: BLACK });
    expect(withTargetOverride(override, '水渠', { color: BLUE })).toStrictEqual({
      uniform: { color: BLACK },
      items: { 河流: { width: 'L' }, 水渠: { color: BLUE } }
    });
    expect(withTargetOverride(override, '河流', {})).toStrictEqual({ uniform: { color: BLACK } });
    expect(withTargetOverride(withTargetOverride(override, '河流', {}), undefined, {})).toBeUndefined();
  });
});

describe('存储格式', () => {
  it('校验字段的范围和颜色：大小是四档或范围内的数，描边宽度只能是 0～3 的整数，线型是四种之一', () => {
    const valid = { a: { uniform: { size: 20, fillColor: 'rgba(0, 0, 0, 1)', strokeWidth: 0, dash: 'dashDot' } } };
    expect(storedSymbolsSchema.safeParse(valid).success).toBe(true);
    expect(storedSymbolsSchema.safeParse({ a: {} }).success).toBe(true);

    const invalid = [
      { size: 20.5 },
      { size: 'XXL' },
      { width: 0.4 },
      { fillColor: '不是颜色' },
      { strokeWidth: 1.5 },
      { strokeWidth: 4 },
      { dash: 'wavy' }
    ];
    expect(invalid.filter(uniform => storedSymbolsSchema.safeParse({ a: { uniform } }).success)).toStrictEqual([]);
  });

  it('面的新字段：填充方式、描边线型是给定的几种，描边宽度是四档或 0～8，纹理颜色解析得了', () => {
    const valid = { fillStyle: 'xCross', patternColor: '#000', outlineWidth: 0, outlineDash: 'dotted' };
    expect(storedSymbolsSchema.safeParse({ a: { uniform: valid } }).success).toBe(true);
    expect(storedSymbolsSchema.safeParse({ a: { uniform: { outlineWidth: 'XL' } } }).success).toBe(true);

    const invalid = [{ fillStyle: 'wave' }, { patternColor: '不是颜色' }, { outlineWidth: 8.5 }, { outlineDash: 'wavy' }];
    expect(invalid.filter(uniform => storedSymbolsSchema.safeParse({ a: { uniform } }).success)).toStrictEqual([]);
  });

  it('点的形状（ADR 0159）：后加的可选字段，版本号不变；没写形状的旧数据照常读出，形状只能是 8 种之一', () => {
    expect(RESOURCE_SYMBOLS_VERSION).toBe(1);
    const old = { a: { uniform: { size: 'L', strokeWidth: 2 }, items: { 河流: { fillColor: BLUE } } } };
    expect(storedSymbolsSchema.parse(old)).toStrictEqual(old);
    const shaped = { a: { uniform: { shape: 'pin' }, items: { 河流: { shape: 'star', size: 'XL' } } } };
    expect(storedSymbolsSchema.parse(shaped)).toStrictEqual(shaped);
    const rejected = POINT_SHAPE_NAMES.filter(
      shape => !storedSymbolsSchema.safeParse({ a: { uniform: { shape } } }).success
    );
    expect(rejected).toStrictEqual([]);
    // 不认识的形状让整条作废：形状以后只能增加，不能改名或删除
    expect(storedSymbolsSchema.safeParse({ a: { uniform: { shape: 'ring' } } }).success).toBe(false);
  });

  it('标注（ADR 0160）：后加的可选字段，版本号不变；没有标注的旧数据照常读出，取值不在范围里时整条作废', () => {
    const label = {
      field: 'name',
      font: 'semibold',
      size: 16,
      color: BLUE,
      haloColor: BLACK,
      haloWidth: 1.5,
      placement: 'auto',
      minzoom: 12,
      maxzoom: 18,
      overlap: true
    };
    expect(storedSymbolsSchema.parse({ a: { label } })).toStrictEqual({ a: { label } });
    const old = { a: { uniform: { size: 'L' } } };
    expect(storedSymbolsSchema.parse(old)).toStrictEqual(old);
    const invalid = [
      { size: 13 },
      { haloWidth: 2.5 },
      { font: 'SimSun' },
      { placement: 'below' },
      { minzoom: 7 },
      { maxzoom: 21 },
      { color: '红' }
    ];
    expect(invalid.filter(bad => storedSymbolsSchema.safeParse({ a: { label: bad } }).success)).toStrictEqual([]);
  });

  it('标注和样式方式无关：空的标注去掉，只有标注的资源也是覆盖', () => {
    expect(pruneOverride({ label: {} })).toBeUndefined();
    expect(pruneOverride({ label: { size: 16 } })).toStrictEqual({ label: { size: 16 } });
    expect(pruneOverride({ mode: 'classified', label: { size: 16 } })).toStrictEqual({ label: { size: 16 } });
    expect(layerMode({ label: { size: 16 } }, 'uniform')).toBe('uniform');
  });

  it('样式方式是统一样式或分类样式；各取值的覆盖按同样的规则校验', () => {
    const items = { 河流: { width: 'XL', color: BLUE } };
    expect(storedSymbolsSchema.safeParse({ a: { mode: 'uniform', items } }).success).toBe(true);
    expect(storedSymbolsSchema.safeParse({ a: { mode: 'classified' } }).success).toBe(true);
    expect(storedSymbolsSchema.safeParse({ a: { mode: 'other' } }).success).toBe(false);
    expect(storedSymbolsSchema.safeParse({ a: { items: { 河流: { width: 20 } } } }).success).toBe(false);
  });

  it('分类样式只在有统一样式的覆盖时才留下：其他时候它就是默认（ADR 0123 第 3 节）', () => {
    const uniform = { fillColor: BLACK };

    expect(pruneOverride({ mode: 'classified', uniform })).toStrictEqual({ uniform, mode: 'classified' });
    expect(pruneOverride({ mode: 'classified', items: { 河流: { color: BLUE } } })).toStrictEqual({
      items: { 河流: { color: BLUE } }
    });
    expect(pruneOverride({ mode: 'classified' })).toBeUndefined();
    expect(pruneOverride({ mode: 'uniform' })).toStrictEqual({ mode: 'uniform' });
  });

  it('默认是统一样式时（ADR 0154）：选的分类样式都要记下，统一样式只在调过取值时记', () => {
    const items = { 河流: { color: BLUE } };

    expect(pruneOverride({ mode: 'classified' }, 'uniform')).toStrictEqual({ mode: 'classified' });
    expect(pruneOverride({ mode: 'classified', items }, 'uniform')).toStrictEqual({ mode: 'classified', items });
    expect(pruneOverride({ mode: 'uniform' }, 'uniform')).toBeUndefined();
    expect(pruneOverride({ mode: 'uniform', items }, 'uniform')).toStrictEqual({ mode: 'uniform', items });
  });

  it('一层覆盖决定的样式方式：选过的方式，调过统一样式，只调过取值，都没有时由下面一层决定', () => {
    const uniform = { color: BLACK };
    const items = { 河流: { color: BLUE } };

    expect(layerMode({ mode: 'classified', uniform }, 'uniform')).toBe('classified');
    expect(layerMode({ uniform, items }, 'classified')).toBe('uniform');
    expect(layerMode({ items }, 'uniform')).toBe('classified');
    expect(layerMode({}, 'uniform')).toBe('uniform');
    expect(layerMode(undefined, 'classified')).toBe('classified');
  });

  it('来回转换不变；还原时去掉空的部分，什么都不剩的资源不留', () => {
    const overrides = new Map<string, ResourceSymbolOverride>([
      ['szy_kt', { uniform: { fillColor: BLACK } }],
      ['hydl', { mode: 'uniform', items: { 河流: { width: 'L' } } }]
    ]);

    expect(fromStoredSymbols(toStoredSymbols(overrides))).toStrictEqual(overrides);
    expect(fromStoredSymbols({ a: {}, b: { uniform: {}, items: { 河流: {} } }, c: { items: { 河流: {}, 水渠: { color: BLUE } } } })).toStrictEqual(
      new Map([['c', { items: { 水渠: { color: BLUE } } }]])
    );
  });
});

describe('符号的偏好', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('恢复上次的覆盖，目录里没有了的资源也保留', async () => {
    const value = { szy_kt: { uniform: { fillColor: 'rgba(0, 0, 0, 1)' } }, gone: { uniform: { color: 'red' } } };
    using ctx = setup(createMemoryStore({ [KEY]: { version: 1, value } }));

    await vi.advanceTimersByTimeAsync(0);

    expect(ctx.symbols.overrides.value).toStrictEqual(new Map(Object.entries(value)));
    expect(ctx.symbols.symbolOf({ code: 'szy_kt' })).toMatchObject({ fillColor: 'rgba(0, 0, 0, 1)' });
  });

  it('之前调过统一样式、现在有了分类规则的资源，打开后还是统一样式；没调过的按分类样式（ADR 0123 第 3 节）', async () => {
    const value = { csxhjctb_gyssp: { uniform: { size: 'L' } } };
    using ctx = setup(createMemoryStore({ [KEY]: { version: 1, value } }));

    await vi.advanceTimersByTimeAsync(0);

    expect(ctx.symbols.modeOf('csxhjctb_gyssp')).toBe('uniform');
    using untouched = setup();
    await vi.advanceTimersByTimeAsync(0);
    expect(untouched.symbols.modeOf('csxhjctb_gyssp')).toBe('classified');
  });

  it('确认的改动防抖写入；预览不写入', async () => {
    using ctx = setup();
    await vi.advanceTimersByTimeAsync(0);

    ctx.symbols.previewColor({ code: 'szy_kt' }, 'fillColor', '#00F');
    await vi.advanceTimersByTimeAsync(PREFERENCE_WRITE_DEBOUNCE);
    expect(ctx.store.entries.has(KEY)).toBe(false);

    ctx.symbols.setSymbol({ code: 'csxhjctb_gyssp' }, { size: 'L' });
    await vi.advanceTimersByTimeAsync(PREFERENCE_WRITE_DEBOUNCE);
    expect(ctx.store.entries.get(KEY)).toStrictEqual({ version: 1, value: { csxhjctb_gyssp: { uniform: { size: 'L' } } } });
  });

  it('有一项不合法时整条作废，用默认符号', async () => {
    const value = { szy_kt: { uniform: { fillColor: 'rgba(0, 0, 0, 1)' } }, csxhjctb_gyssp: { uniform: { size: 99 } } };
    using ctx = setup(createMemoryStore({ [KEY]: { version: 1, value } }));

    await vi.advanceTimersByTimeAsync(0);

    expect(ctx.symbols.overrides.value.size).toBe(0);
  });
});
