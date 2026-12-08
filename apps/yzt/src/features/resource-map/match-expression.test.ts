// @vitest-environment node
import { createExpression, type ExpressionSpecification, featureFilter } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it, vi } from 'vitest';
import { amountOf, containsCondition, rangeCondition, rangeExpression } from './match-expression';
import { colorOf, normalizeColor as color } from './test-expression';

// 产业类型那样的多值属性：一个要素的几项用 / 连起来；"制造业"是"汽车制造业"的一部分
const VALUES = ['制造业', '汽车制造业', '通用设备制造业', '金属制品业', '金属制品、机械和设备修理业'];

// 勾着的取值和"未列出的取值"拼出的条件
function condition(kept: readonly string[], fallback = false): ExpressionSpecification | boolean {
  return containsCondition(
    ['get', 'type'],
    '/',
    VALUES.map(value => [value, kept.includes(value)] as const),
    fallback
  );
}

// 要求条件是表达式，不是恒定的真假
function expressionOf(value: ExpressionSpecification | boolean): ExpressionSpecification {
  if (typeof value === 'boolean') {
    throw new Error(`条件是恒定的 ${value}`);
  }
  return value;
}

// 按 MapLibre 过滤的语义求值（地图和点选都这样求值，map.md）
function passes(value: ExpressionSpecification | boolean, properties: Record<string, unknown>): boolean {
  return featureFilter(expressionOf(value), 'filter').filter({ zoom: 0 }, { type: 1, properties });
}

describe('containsCondition：多值属性按包含过滤', () => {
  it('勾一项：含这一项的组合取值也通过，不含的不通过', () => {
    const kept = condition(['汽车制造业']);
    expect(passes(kept, { type: '汽车制造业' })).toBe(true);
    expect(passes(kept, { type: '汽车制造业/通用设备制造业' })).toBe(true);
    expect(passes(kept, { type: '通用设备制造业/汽车制造业' })).toBe(true);
    expect(passes(kept, { type: '通用设备制造业' })).toBe(false);
    expect(passes(kept, {})).toBe(false);
  });

  it('勾掉一项：同时含别的勾着的取值的仍通过，只含勾掉的不通过', () => {
    const kept = condition(VALUES.filter(value => value !== '汽车制造业'));
    expect(passes(kept, { type: '汽车制造业/通用设备制造业' })).toBe(true);
    expect(passes(kept, { type: '汽车制造业' })).toBe(false);
  });

  it('两头包上分隔符再比：一项是另一项的一部分时不误中', () => {
    const manufacturing = condition(['制造业']);
    expect(passes(manufacturing, { type: '汽车制造业' })).toBe(false);
    expect(passes(manufacturing, { type: '通用设备制造业/汽车制造业' })).toBe(false);
    expect(passes(manufacturing, { type: '制造业' })).toBe(true);
    expect(passes(manufacturing, { type: '汽车制造业/制造业' })).toBe(true);

    expect(passes(condition(['金属制品业']), { type: '金属制品、机械和设备修理业' })).toBe(false);
    expect(passes(condition(['金属制品、机械和设备修理业']), { type: '金属制品业' })).toBe(false);
    expect(passes(condition(['金属制品业']), { type: '汽车制造业/金属制品业' })).toBe(true);
  });

  it('未列出的取值：一个列出的取值都不含的通过（新的取值、空、没有这个属性、null、-9999），含列出项的不通过', () => {
    const unlisted = condition([], true);
    const others = [{ type: '新的行业' }, { type: '' }, {}, { type: null }, { type: -9999 }];
    expect(others.map(properties => passes(unlisted, properties))).toStrictEqual([true, true, true, true, true]);
    expect(passes(unlisted, { type: '汽车制造业/新的行业' })).toBe(false);
    expect(passes(unlisted, { type: '制造业' })).toBe(false);

    const withListed = condition(['汽车制造业'], true);
    expect(passes(withListed, { type: '汽车制造业/新的行业' })).toBe(true);
    expect(passes(withListed, { type: '新的行业' })).toBe(true);
    expect(passes(withListed, { type: '通用设备制造业' })).toBe(false);
  });

  it('属性是 null、-9999 时不报错，不算含有勾着的取值', () => {
    const kept = condition(['制造业', '汽车制造业']);
    expect(passes(kept, { type: null })).toBe(false);
    expect(passes(kept, { type: -9999 })).toBe(false);
  });

  it('全勾时恒真，一项都没勾时恒假；没有列出的取值时只看兜底', () => {
    expect(condition(VALUES, true)).toBe(true);
    expect(condition([], false)).toBe(false);
    expect(containsCondition(['get', 'type'], '/', [], true)).toBe(true);
    expect(containsCondition(['get', 'type'], '/', [], false)).toBe(false);
  });

  it('属性每个要素只拼一次（let）；和几何过滤放在一起时仍按表达式求值，不被当成老式过滤', () => {
    const kept = expressionOf(condition(['汽车制造业', '通用设备制造业'], true));
    expect(kept[0]).toBe('let');
    expect(JSON.stringify(kept).match(/"concat"/g)).toHaveLength(1);

    const layerFilter = featureFilter(['all', ['==', ['geometry-type'], 'Polygon'], kept], 'filter');
    expect(layerFilter.filter({ zoom: 0 }, { type: 3, properties: { type: '通用设备制造业/新的行业' } })).toBe(true);
    expect(layerFilter.filter({ zoom: 0 }, { type: 3, properties: { type: '制造业' } })).toBe(false);
    expect(layerFilter.filter({ zoom: 0 }, { type: 1, properties: { type: '通用设备制造业' } })).toBe(false);
  });
});

// 四档的下限和兜底一项（none）
const MINS = [0, 10, 50, 100];
const BANDS = ['none', ...MINS.map(String)];

// 按各档勾没勾拼出的条件：kept 是勾着的档（下限写成字符串）和兜底
function ranged(kept: readonly string[]): ExpressionSpecification | boolean {
  return rangeCondition(
    ['get', 'n'],
    MINS.map(min => [min, kept.includes(String(min))] as const),
    kept.includes('none')
  );
}

// 属性落进的档：每次只勾一档求值；档不重叠、没有缺口、求值不出运行时错误时正好一档
function bandsOf(properties: Record<string, unknown>): string[] {
  return BANDS.filter(band => passes(ranged([band]), properties));
}

// 没有数值的属性：空串、null、没有这个属性、转不成数字的、小于 0 的、不是数字和字符串的
const NO_AMOUNT: readonly Record<string, unknown>[] = [
  { n: '' },
  { n: null },
  {},
  { n: '-' },
  { n: '34人' },
  { n: '1,000' },
  { n: -9999 },
  { n: '-9999.0' },
  { n: -1 },
  { n: true },
  { n: Number.NaN }
];

describe('rangeCondition：数值分档', () => {
  it('数字和数字串按数值分档，左闭右开', () => {
    const cases: readonly (readonly [unknown, string])[] = [
      [0, '0'],
      [9, '0'],
      [10, '10'],
      [49, '10'],
      [49.5, '10'],
      [50, '50'],
      [99, '50'],
      [99.99, '50'],
      [100, '100'],
      [4622, '100'],
      ['34', '10'],
      ['0', '0'],
      ['100.0', '100']
    ];
    expect(cases.map(([n]) => bandsOf({ n }))).toStrictEqual(cases.map(([, band]) => [band]));
  });

  it('没有数值的算兜底：空串、null、没有这个属性、"-"、"34人"、"1,000"、-9999、"-9999.0"、-1、true、NaN', () => {
    expect(NO_AMOUNT.map(properties => bandsOf(properties))).toStrictEqual(NO_AMOUNT.map(() => ['none']));
  });

  it('几档同时勾：落在勾着的任一档就通过', () => {
    const middle = ranged(['10', '50']);
    expect([10, 99, 9, 100, null].map(n => passes(middle, { n }))).toStrictEqual([true, true, false, false, false]);

    const lowOrNone = ranged(['0', 'none']);
    expect([null, '', 5, 10].map(n => passes(lowOrNone, { n }))).toStrictEqual([true, true, true, false]);
  });

  it('全勾时恒真，一项都没勾时恒假；没有档时只看兜底', () => {
    expect(ranged(BANDS)).toBe(true);
    expect(ranged([])).toBe(false);
    expect(rangeCondition(['get', 'n'], [], true)).toBe(true);
    expect(rangeCondition(['get', 'n'], [], false)).toBe(false);
  });

  it('数值每个要素只算一次（let）；和几何过滤放在一起时仍按表达式求值', () => {
    const kept = expressionOf(ranged(['10', 'none']));
    expect(kept[0]).toBe('let');
    expect(JSON.stringify(kept).match(/"to-number"/g)).toHaveLength(1);

    const layerFilter = featureFilter(['all', ['==', ['geometry-type'], 'Polygon'], kept], 'filter');
    expect(layerFilter.filter({ zoom: 0 }, { type: 3, properties: { n: '34' } })).toBe(true);
    expect(layerFilter.filter({ zoom: 0 }, { type: 3, properties: {} })).toBe(true);
    expect(layerFilter.filter({ zoom: 0 }, { type: 3, properties: { n: 9 } })).toBe(false);
    expect(layerFilter.filter({ zoom: 0 }, { type: 1, properties: { n: '34' } })).toBe(false);
  });

  it('求值不出运行时错误（出错时 style-spec 退回 false 并 warn）', () => {
    using warn = vi.spyOn(console, 'warn');
    const values: unknown[] = [0, 9, 10, 49.5, 100, '34', '100.0', ...NO_AMOUNT.map(properties => properties.n)];
    for (const band of BANDS) {
      for (const n of values) {
        passes(ranged([band]), { n });
      }
    }
    expect(warn).not.toHaveBeenCalled();
  });
});

// 按 MapLibre 的语义对一个点要素求表达式的值（不按哪个属性的规范）
function valueOf(expression: unknown, properties: Record<string, unknown>): unknown {
  const parsed = createExpression(expression, 'value');
  if (parsed.result !== 'success') {
    throw new Error(parsed.value.map(({ message }) => message).join('；'));
  }
  return parsed.value.evaluate({ zoom: 0 }, { type: 'Point', properties });
}

describe('amountOf：属性换成数值', () => {
  it('数字和数字串照数值，小于 0 的原样；没有数值的是 -1', () => {
    const cases: readonly (readonly [unknown, number])[] = [
      [34, 34],
      ['34', 34],
      ['100.0', 100],
      [0, 0],
      ['0', 0],
      [-9999, -9999],
      ['-9999.0', -9999],
      ['', -1],
      [null, -1],
      [undefined, -1],
      ['-', -1],
      ['34人', -1],
      ['1,000', -1],
      [true, -1],
      [Number.NaN, -1]
    ];
    expect(cases.map(([n]) => valueOf(amountOf(['get', 'n']), { n }))).toStrictEqual(cases.map(([, amount]) => amount));
  });
});

// 四档的颜色（5 以下、5～19、20～59、60 以上）和没有数值的颜色
const SHADES: readonly (readonly [number, string])[] = [
  [0, '#e0e0e0'],
  [5, '#a0a0a0'],
  [20, '#606060'],
  [60, '#202020']
];
const NO_VALUE = '#ff00ff';

describe('rangeExpression：数值分档取各档的结果', () => {
  it('颜色按数值落进的档取，左闭右开；没有数值、小于 0 的取兜底；MapLibre 能按填充色解析', () => {
    const shade = rangeExpression<string>(['get', 'n'], SHADES, NO_VALUE);
    const cases: readonly (readonly [string, string])[] = [
      ['0', '#e0e0e0'],
      ['4.9', '#e0e0e0'],
      ['5', '#a0a0a0'],
      ['19.99', '#a0a0a0'],
      ['20', '#606060'],
      ['59', '#606060'],
      ['60', '#202020'],
      ['4622', '#202020'],
      ['', NO_VALUE],
      ['-9999.0', NO_VALUE],
      ['34人', NO_VALUE]
    ];
    expect(cases.map(([n]) => colorOf(shade, { n }))).toStrictEqual(cases.map(([, expected]) => color(expected)));
    expect(colorOf(shade, {})).toBe(color(NO_VALUE));
  });

  it('各档的结果可以是表达式，原样放进 step；数值每个要素只算一次（let）', () => {
    const named = rangeExpression<string>(
      ['get', 'n'],
      [
        [0, ['get', 'low']],
        [5, ['get', 'high']]
      ],
      NO_VALUE
    );
    const properties = { low: '#00ff00', high: '#0000ff' };
    expect(colorOf(named, { ...properties, n: '3' })).toBe(color('#00ff00'));
    expect(colorOf(named, { ...properties, n: '5' })).toBe(color('#0000ff'));
    expect(colorOf(named, properties)).toBe(color(NO_VALUE));
    expect(JSON.stringify(named).match(/"to-number"/g)).toHaveLength(1);
  });

  it('各档的结果都是兜底时直接给出兜底（包括没有档）；各档相同、兜底不同时仍分有没有数值', () => {
    const allFallback = SHADES.map(([min]) => [min, NO_VALUE] as const);
    expect(rangeExpression<string>(['get', 'n'], allFallback, NO_VALUE)).toBe(NO_VALUE);
    expect(rangeExpression<string>(['get', 'n'], [], NO_VALUE)).toBe(NO_VALUE);

    const same = rangeExpression<string>(['get', 'n'], SHADES.map(([min]) => [min, '#a0a0a0'] as const), NO_VALUE);
    expect(colorOf(same, { n: '7' })).toBe(color('#a0a0a0'));
    expect(colorOf(same, { n: '' })).toBe(color(NO_VALUE));
  });
});
