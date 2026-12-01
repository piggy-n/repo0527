// @vitest-environment node
import { type ExpressionSpecification, featureFilter } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { containsCondition } from './match-expression';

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
