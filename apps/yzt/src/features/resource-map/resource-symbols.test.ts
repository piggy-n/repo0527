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
  compactTarget,
  effectiveOverride,
  fromStoredSymbols,
  layerMode,
  OVERLAY_PARTS,
  pruneOverride,
  RESOURCE_SYMBOLS_VERSION,
  type ResourceSymbolOverride,
  sameTarget,
  storedSymbolsSchema,
  symbolTargetKey,
  targetOverride,
  toStoredSymbols,
  withTargetOverride
} from './resource-symbols';
import { THEMED_CODE } from './test-themes';

const KEY = 'zhangsan/resource-symbols';
const YEAR_KEY = 'zhangsan/resource-year-symbols';

// 专题用测试的登记（test-themes.ts），不依赖真实资源登记的专题
vi.mock('./style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('./style-registry')>();
  const themes = await import('./test-themes');
  return {
    ...actual,
    resourceStyle: (code: string) => (code === themes.THEMED_CODE ? themes.THEMED_STYLE : actual.resourceStyle(code))
  };
});

function layer(code: string, geoType: ResourceTreeLayer['geoType']) {
  return { code, name: code, geoType, yearList: [2022] as [number] };
}

const CATALOG = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [
      layer('csxhjctb_gyssp', 'Point'),
      layer('szy_kt', 'Polygon'),
      layer('csxhjctb_hydl', 'Line'),
      layer(THEMED_CODE, 'Polygon')
    ]
  }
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

    expect(targetOverride(override, { item: '河流' })).toStrictEqual({ width: 'L' });
    expect(targetOverride(override, {})).toStrictEqual({ color: BLACK });
    expect(withTargetOverride(override, { item: '水渠' }, { color: BLUE })).toStrictEqual({
      uniform: { color: BLACK },
      items: { 河流: { width: 'L' }, 水渠: { color: BLUE } }
    });
    expect(withTargetOverride(override, { item: '河流' }, {})).toStrictEqual({ uniform: { color: BLACK } });
    expect(withTargetOverride(withTargetOverride(override, { item: '河流' }, {}), {}, {})).toBeUndefined();
  });
});

describe('专题的覆盖', () => {
  // 基本专题和"阶段"专题都有兜底的键 $other
  const override: ResourceSymbolOverride = {
    items: { $other: { color: BLACK } },
    theme: 'stage',
    themes: { stage: { items: { $other: { width: 'L' } } } }
  };

  it('专题的取值按专题读写，两个专题同一个键互不影响；统一样式和专题无关', () => {
    expect(targetOverride(override, { item: '$other' })).toStrictEqual({ color: BLACK });
    expect(targetOverride(override, { item: '$other', theme: 'stage' })).toStrictEqual({ width: 'L' });
    expect(targetOverride(override, { item: '$other', theme: 'gone' })).toBeUndefined();
    expect(targetOverride({ uniform: { color: BLUE } }, { theme: 'stage' })).toStrictEqual({ color: BLUE });

    expect(withTargetOverride(override, { item: '传统', theme: 'stage' }, { color: BLUE })).toStrictEqual({
      ...override,
      themes: { stage: { items: { $other: { width: 'L' }, 传统: { color: BLUE } } } }
    });
    expect(withTargetOverride(override, { item: '$other', theme: 'stage' }, {})).toStrictEqual({
      items: { $other: { color: BLACK } },
      theme: 'stage'
    });
    expect(withTargetOverride(override, { item: '$other' }, {})).toStrictEqual({
      theme: 'stage',
      themes: { stage: { items: { $other: { width: 'L' } } } }
    });
  });

  it('预览按目标的专题叠加：同一个键在别的专题上不受影响', () => {
    const overrides = new Map([['res', override]]);
    const preview = { code: 'res', item: '$other', theme: 'stage', field: 'color', color: BLUE } as const;

    expect(effectiveOverride(overrides, preview, 'res')).toStrictEqual({
      ...override,
      themes: { stage: { items: { $other: { width: 'L', color: BLUE } } } }
    });
  });

  it('整理：保留选的专题和各专题的取值，去掉空的取值和专题；只选了专题也是覆盖；专题不参与推断样式方式', () => {
    const themes = { stage: { items: { 未来: { color: BLUE } } } };

    expect(pruneOverride({ theme: 'stage' })).toStrictEqual({ theme: 'stage' });
    expect(pruneOverride({ theme: undefined, themes: { stage: { items: { 传统: {} } }, gone: {} } })).toBeUndefined();
    expect(pruneOverride({ themes: { stage: { items: { 传统: {}, 未来: { color: BLUE } } } } })).toStrictEqual({ themes });
    // 默认是统一样式时，只调过专题的取值推不出分类样式：选的分类样式要留着
    expect(pruneOverride({ mode: 'classified', themes }, 'uniform')).toStrictEqual({ mode: 'classified', themes });
    expect(layerMode({ theme: 'stage', themes }, 'uniform')).toBe('uniform');
  });

  it('键的顺序固定：同样的内容不管怎么拼出来，整理后写法一样', () => {
    const themes = { stage: { items: { 未来: { color: BLUE } } } };
    const items = { 河流: { color: BLACK } };
    const a = pruneOverride({ themes, theme: 'stage', label: { size: 16 }, items });
    const b = pruneOverride({ items, label: { size: 16 }, theme: 'stage', themes });

    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('叠加项的覆盖', () => {
  const outline = { overlay: 'vacant', part: 'outline' } as const;
  const badge = { overlay: 'vacant', part: 'badge' } as const;
  const override: ResourceSymbolOverride = {
    items: { 工业: { fillColor: BLACK } },
    overlays: { vacant: { outline: { outlineDash: 'solid' } } }
  };

  it('按叠加项和部分读写，和取值、专题、统一样式互不影响', () => {
    expect(targetOverride(override, outline)).toStrictEqual({ outlineDash: 'solid' });
    expect(targetOverride(override, badge)).toBeUndefined();
    expect(targetOverride(override, { item: '工业' })).toStrictEqual({ fillColor: BLACK });
    expect(targetOverride(override, {})).toBeUndefined();

    expect(withTargetOverride(override, badge, { fillColor: BLUE })).toStrictEqual({
      ...override,
      overlays: { vacant: { outline: { outlineDash: 'solid' }, badge: { fillColor: BLUE } } }
    });
    expect(withTargetOverride(override, outline, {})).toStrictEqual({ items: { 工业: { fillColor: BLACK } } });
  });

  it('预览按叠加项的部分叠加，别的部分和取值不受影响', () => {
    const overrides = new Map([['res', override]]);
    const preview = { code: 'res', overlay: 'vacant', part: 'badge', field: 'fillColor', color: BLUE } as const;

    expect(effectiveOverride(overrides, preview, 'res')).toStrictEqual({
      ...override,
      overlays: { vacant: { outline: { outlineDash: 'solid' }, badge: { fillColor: BLUE } } }
    });
  });

  it('整理：保留叠加项，去掉空的部分和什么都不剩的叠加项；只改了叠加项也是覆盖；叠加项不参与推断样式方式', () => {
    const overlays = { vacant: { badge: { fillColor: BLUE } } };

    expect(pruneOverride({ overlays })).toStrictEqual({ overlays });
    expect(pruneOverride({ overlays: { vacant: { outline: {} }, gone: {} } })).toBeUndefined();
    expect(pruneOverride({ overlays: { vacant: { outline: {}, badge: { fillColor: BLUE } } } })).toStrictEqual({
      overlays
    });
    expect(pruneOverride({ mode: 'classified', overlays }, 'uniform')).toStrictEqual({ mode: 'classified', overlays });
    expect(layerMode({ overlays }, 'uniform')).toBe('uniform');
    // 部分的先后固定：同样的内容不管怎么拼出来，整理后写法一样
    const a = pruneOverride({ overlays: { vacant: { badge: { fillColor: BLUE }, outline: { outlineWidth: 3 } } } });
    const b = pruneOverride({ overlays: { vacant: { outline: { outlineWidth: 3 }, badge: { fillColor: BLUE } } } });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('目标', () => {
  it('叠加项的部分：叠加项、部分有一项不同就不是同一个符号，也不是统一样式；作键时各不相同', () => {
    const outline = { code: 'a', overlay: 'vacant', part: 'outline' } as const;

    expect(sameTarget(outline, { code: 'a', overlay: 'vacant', part: 'outline' })).toBe(true);
    expect(sameTarget(outline, { code: 'a', overlay: 'vacant', part: 'badge' })).toBe(false);
    expect(sameTarget(outline, { code: 'a', overlay: 'idle', part: 'outline' })).toBe(false);
    expect(sameTarget(outline, { code: 'a' })).toBe(false);
    const keys = [outline, { ...outline, part: 'badge' } as const, { code: 'a' }].map(symbolTargetKey);
    expect(new Set(keys).size).toBe(3);
    expect(compactTarget(outline)).toStrictEqual(outline);
  });

  it('逐个字段比较：资源、取值、专题有一项不同就不是同一个符号', () => {
    expect(sameTarget({ code: 'a', item: '$other' }, { code: 'a', item: '$other' })).toBe(true);
    expect(sameTarget({ code: 'a', item: '$other' }, { code: 'a', item: '$other', theme: 'stage' })).toBe(false);
    expect(sameTarget({ code: 'a', item: 'x' }, { code: 'a', item: 'y' })).toBe(false);
    expect(sameTarget({ code: 'a' }, { code: 'b' })).toBe(false);
  });

  it('作键的写法：专题不同的同一个取值是不同的键；只带有值的字段', () => {
    expect(symbolTargetKey({ code: 'a', item: '$other' })).not.toBe(
      symbolTargetKey({ code: 'a', item: '$other', theme: 'stage' })
    );
    expect(symbolTargetKey({ code: 'a', item: undefined })).toBe(symbolTargetKey({ code: 'a' }));
    expect(compactTarget({ code: 'a', item: undefined, theme: 'stage' })).toStrictEqual({ code: 'a', theme: 'stage' });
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

  it('专题：后加的可选字段，版本号不变；没有专题的旧数据原样读出、原样还原，专题的取值按同样的规则校验', () => {
    expect(RESOURCE_SYMBOLS_VERSION).toBe(1);
    const items = { 河流: { width: 'L' } };
    const old = { a: { uniform: { size: 'L' }, mode: 'classified', items, label: { size: 16 } } };
    const parsed = storedSymbolsSchema.parse(old);
    expect(parsed).toStrictEqual(old);
    expect(toStoredSymbols(fromStoredSymbols(parsed, () => 'uniform'))).toStrictEqual(old);

    const themed = { a: { items, theme: 'stage', themes: { stage: { items: { 传统: { color: BLUE } } } } } };
    expect(storedSymbolsSchema.parse(themed)).toStrictEqual(themed);
    // 登记里已经没有的专题照样读出（不生效），存下的不丢
    expect(toStoredSymbols(fromStoredSymbols(storedSymbolsSchema.parse(themed)))).toStrictEqual(themed);

    const invalid = [{ theme: 1 }, { themes: { stage: { items: { 传统: { size: 'XXL' } } } } }, { themes: { x: 'x' } }];
    expect(invalid.filter(bad => storedSymbolsSchema.safeParse({ a: bad }).success)).toStrictEqual([]);
  });

  it('叠加项：后加的可选字段，版本号不变；没有叠加项的旧数据原样读出、原样还原，部分按同样的规则校验', () => {
    expect(RESOURCE_SYMBOLS_VERSION).toBe(1);
    const old = { a: { uniform: { size: 'L' }, mode: 'classified', theme: 'stage', label: { size: 16 } } };
    expect(toStoredSymbols(fromStoredSymbols(storedSymbolsSchema.parse(old), () => 'uniform'))).toStrictEqual(old);

    const overlays = { vacant: { outline: { outlineDash: 'dotted', outlineWidth: 3 }, badge: { fillColor: BLUE } } };
    const stored = { a: { items: { 河流: { width: 'L' } }, overlays } };
    expect(storedSymbolsSchema.parse(stored)).toStrictEqual(stored);
    // 登记里已经没有的叠加项照样读出（不生效），存下的不丢
    expect(toStoredSymbols(fromStoredSymbols(storedSymbolsSchema.parse(stored)))).toStrictEqual(stored);

    const invalid = [
      { overlays: { vacant: { outline: { outlineDash: 'wavy' } } } },
      { overlays: { vacant: { badge: { fillColor: '不是颜色' } } } },
      { overlays: { greyed: { tint: { fillColor: '不是颜色' } } } },
      { overlays: { vacant: 'x' } }
    ];
    expect(invalid.filter(bad => storedSymbolsSchema.safeParse({ a: bad }).success)).toStrictEqual([]);
  });

  it('年份轮廓（ADR 0196）：后加的可选字段，版本号不变；原样读出、原样还原，空的整理掉，取值按同样的规则校验', () => {
    expect(RESOURCE_SYMBOLS_VERSION).toBe(1);
    const stored = { a: { mode: 'classified', yearOutline: { visible: false, dash: 'solid', width: 'M' } } };
    expect(storedSymbolsSchema.parse(stored)).toStrictEqual(stored);
    expect(toStoredSymbols(fromStoredSymbols(storedSymbolsSchema.parse(stored), () => 'uniform'))).toStrictEqual(stored);
    expect(pruneOverride({ yearOutline: {} })).toBeUndefined();

    const invalid = [{ yearOutline: { dash: 'wavy' } }, { yearOutline: { width: 'XL' } }, { yearOutline: { visible: 1 } }];
    expect(invalid.filter(bad => storedSymbolsSchema.safeParse({ a: bad }).success)).toStrictEqual([]);
  });

  it('叠加项的改色是后加的部分：版本号不变，部分只在末尾增加；存下的改色原样读出、原样还原，三个部分的先后固定', () => {
    expect(RESOURCE_SYMBOLS_VERSION).toBe(1);
    expect(OVERLAY_PARTS).toStrictEqual(['outline', 'badge', 'tint']);

    const stored = { a: { overlays: { greyed: { tint: { fillColor: '#9AA0A6' } } } } };
    expect(storedSymbolsSchema.parse(stored)).toStrictEqual(stored);
    expect(toStoredSymbols(fromStoredSymbols(storedSymbolsSchema.parse(stored)))).toStrictEqual(stored);

    expect(pruneOverride({ overlays: { greyed: { tint: {} } } })).toBeUndefined();
    const all = pruneOverride({
      overlays: { both: { tint: { fillColor: BLUE }, badge: { fillColor: BLACK }, outline: { outlineWidth: 3 } } }
    });
    expect(Object.keys(all?.overlays?.both ?? {})).toStrictEqual(['outline', 'badge', 'tint']);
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

describe('按年份的样式（ADR 0195 第 3 节）', () => {
  const RIVER_2023 = { code: 'csxhjctb_hydl', year: 2023, item: '河流' };

  it('没改过的一年跟着资源；第一次改时从资源当前的样式抄一份，之后资源再改也不跟着变', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setSymbol({ code: 'csxhjctb_hydl', item: '河流' }, { width: 'L' });
    symbols.setLabel('csxhjctb_hydl', { size: 16 });
    expect(symbols.yearOverrideOf('csxhjctb_hydl', 2023)).toBeUndefined();
    expect(symbols.symbolOf(RIVER_2023)).toMatchObject({ width: 'L' });
    expect(symbols.isCustomized('csxhjctb_hydl', 2023)).toBe(false);

    symbols.setSymbol(RIVER_2023, { color: '#000' });
    // 起点带上资源改过的线宽，不带按资源记的标注
    expect(symbols.overrides.value.get('csxhjctb_hydl@2023')).toStrictEqual({ items: { 河流: { width: 'L', color: BLACK } } });
    expect(symbols.yearOverrideOf('csxhjctb_hydl', 2023)).toStrictEqual({ items: { 河流: { width: 'L', color: BLACK } } });
    expect(symbols.isCustomized('csxhjctb_hydl', 2023)).toBe(true);
    expect(symbols.isCustomized('csxhjctb_hydl', 2025)).toBe(false);

    symbols.setSymbol({ code: 'csxhjctb_hydl', item: '河流' }, { width: 'S' });
    expect(symbols.symbolOf(RIVER_2023)).toMatchObject({ width: 'L', color: BLACK });
    expect(symbols.symbolOf({ code: 'csxhjctb_hydl', year: 2025, item: '河流' })).toMatchObject({ width: 'S' });
  });

  it('预览一年只影响这一年；改回全部默认时仍是单独改过的，恢复这一年才回到跟着资源', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setSymbol({ code: 'csxhjctb_hydl', item: '河流' }, { width: 'L' });

    symbols.previewColor(RIVER_2023, 'color', '#00F');
    expect(symbols.yearOverrideOf('csxhjctb_hydl', 2023)).toStrictEqual({ items: { 河流: { width: 'L', color: BLUE } } });
    expect(symbols.overrideOf('csxhjctb_hydl')).toStrictEqual({ items: { 河流: { width: 'L' } } });
    expect(symbols.yearOverrideOf('csxhjctb_hydl', 2025)).toBeUndefined();
    symbols.clearPreview(RIVER_2023);

    symbols.resetSymbol(RIVER_2023);
    expect(symbols.overrides.value.get('csxhjctb_hydl@2023')).toStrictEqual({});
    expect(symbols.symbolOf(RIVER_2023)).not.toMatchObject({ width: 'L' });
    expect(symbols.isCustomized('csxhjctb_hydl', 2023)).toBe(true);

    symbols.resetYear('csxhjctb_hydl', 2023);
    expect(symbols.overrides.value.has('csxhjctb_hydl@2023')).toBe(false);
    expect(symbols.symbolOf(RIVER_2023)).toMatchObject({ width: 'L' });
  });

  it('样式方式、专题按年份切换；资源算改过；恢复整个图层时年份一起恢复', () => {
    using ctx = setup();
    const { symbols } = ctx;
    symbols.setMode('csxhjctb_hydl', 'uniform', 2023);
    symbols.setTheme(THEMED_CODE, 'stage', 2024);

    expect(symbols.modeOf('csxhjctb_hydl', 2023)).toBe('uniform');
    expect(symbols.modeOf('csxhjctb_hydl')).toBe('classified');
    expect(symbols.themeOf(THEMED_CODE, 2024)).toBe('stage');
    expect(symbols.themeOf(THEMED_CODE)).toBeUndefined();
    expect(symbols.isCustomized('csxhjctb_hydl')).toBe(true);

    symbols.resetResource('csxhjctb_hydl');
    expect([...symbols.overrides.value.keys()]).toStrictEqual([`${THEMED_CODE}@2024`]);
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

  it('按年份的覆盖单独一项偏好：两项各存各的，读回时合在一起；改回默认的一年存空对象', async () => {
    const store = createMemoryStore();
    {
      using ctx = setup(store);
      await vi.advanceTimersByTimeAsync(0);
      ctx.symbols.setSymbol({ code: 'szy_kt' }, { fillColor: '#000' });
      ctx.symbols.setSymbol({ code: 'csxhjctb_hydl', year: 2023, item: '河流' }, { width: 'L' });
      ctx.symbols.setMode('csxhjctb_gyssp', 'uniform', 2021);
      ctx.symbols.resetSymbol({ code: 'csxhjctb_hydl', year: 2023, item: '河流' });
      await vi.advanceTimersByTimeAsync(PREFERENCE_WRITE_DEBOUNCE);
    }
    expect(store.entries.get(KEY)).toStrictEqual({ version: 1, value: { szy_kt: { uniform: { fillColor: BLACK } } } });
    expect(store.entries.get(YEAR_KEY)).toStrictEqual({
      version: 1,
      value: { 'csxhjctb_hydl@2023': {}, 'csxhjctb_gyssp@2021': { mode: 'uniform' } }
    });

    using reopened = setup(store);
    await vi.advanceTimersByTimeAsync(0);
    expect(reopened.symbols.isCustomized('csxhjctb_hydl', 2023)).toBe(true);
    expect(reopened.symbols.modeOf('csxhjctb_gyssp', 2021)).toBe('uniform');
    expect(reopened.symbols.symbolOf({ code: 'szy_kt' })).toMatchObject({ fillColor: BLACK });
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

  it('选的专题和专题的取值按用户保存，再打开时还在', async () => {
    const store = createMemoryStore();
    const stageOther = { code: THEMED_CODE, item: '$other', theme: 'stage' };
    const themes = { stage: { items: { $other: { fillColor: BLUE } } } };
    {
      using ctx = setup(store);
      await vi.advanceTimersByTimeAsync(0);
      ctx.symbols.setTheme(THEMED_CODE, 'stage');
      ctx.symbols.setSymbol(stageOther, { fillColor: '#00F' });
      await vi.advanceTimersByTimeAsync(PREFERENCE_WRITE_DEBOUNCE);
    }
    expect(store.entries.get(KEY)).toStrictEqual({ version: 1, value: { [THEMED_CODE]: { theme: 'stage', themes } } });

    using reopened = setup(store);
    await vi.advanceTimersByTimeAsync(0);
    expect(reopened.symbols.themeOf(THEMED_CODE)).toBe('stage');
    expect(reopened.symbols.symbolOf(stageOther)).toMatchObject({ fillColor: BLUE });
  });

  it('改样式方式、标注、恢复标注时专题和各专题的取值都留着；登记里没有了的专题也留着、不生效', async () => {
    const themes = { gone: { items: { 传统: { color: BLUE } } } };
    const value = { csxhjctb_hydl: { theme: 'gone', themes } };
    using ctx = setup(createMemoryStore({ [KEY]: { version: 1, value } }));
    const { symbols } = ctx;
    await vi.advanceTimersByTimeAsync(0);
    expect(symbols.themeOf('csxhjctb_hydl')).toBeUndefined();

    symbols.setMode('csxhjctb_hydl', 'uniform');
    symbols.setLabel('csxhjctb_hydl', { size: 16 });
    expect(symbols.overrides.value.get('csxhjctb_hydl')).toStrictEqual({
      mode: 'uniform',
      label: { size: 16 },
      theme: 'gone',
      themes
    });
    symbols.resetLabel('csxhjctb_hydl');
    symbols.setMode('csxhjctb_hydl', 'classified');
    expect(symbols.overrides.value.get('csxhjctb_hydl')).toStrictEqual({ theme: 'gone', themes });
  });

  it('有一项不合法时整条作废，用默认符号', async () => {
    const value = { szy_kt: { uniform: { fillColor: 'rgba(0, 0, 0, 1)' } }, csxhjctb_gyssp: { uniform: { size: 99 } } };
    using ctx = setup(createMemoryStore({ [KEY]: { version: 1, value } }));

    await vi.advanceTimersByTimeAsync(0);

    expect(ctx.symbols.overrides.value.size).toBe(0);
  });
});
