// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { formatArea, formatFieldValue } from './field-format';

describe('formatArea', () => {
  it('平方米取整、千分位；第二行是公顷和亩，最多两位小数，去掉末尾的 0', () => {
    expect(formatArea(12085)).toStrictEqual({ text: '12,085 平方米', secondary: '1.21 公顷 · 18.13 亩' });
    expect(formatArea(94253.8)).toStrictEqual({ text: '94,254 平方米', secondary: '9.43 公顷 · 141.38 亩' });
    expect(formatArea(15000)).toStrictEqual({ text: '15,000 平方米', secondary: '1.5 公顷 · 22.5 亩' });
  });

  it('瓦片里的数字字符串按数值显示', () => {
    expect(formatArea('19990.0')).toStrictEqual({ text: '19,990 平方米', secondary: '2 公顷 · 29.99 亩' });
    expect(formatArea('12085')).toStrictEqual(formatArea(12085));
  });

  it('空、-9999 和 -999 的占位（数字或字符串，包括 "-9999.0"）、其他负数都没有值', () => {
    const empty = [null, undefined, '', -9999, '-9999', '-9999.0', -999, '-999', -0.5];

    expect(empty.map(value => formatArea(value))).toStrictEqual(empty.map(() => null));
  });

  it('0：开了 zeroIsEmpty 时没有值，没开时是 0 平方米', () => {
    expect(formatArea(0, { zeroIsEmpty: true })).toBeNull();
    expect(formatArea('0.0', { zeroIsEmpty: true })).toBeNull();
    expect(formatArea(0)).toStrictEqual({ text: '0 平方米', secondary: '0 公顷 · 0 亩' });
  });

  it('不是数字的值原样显示，没有换算', () => {
    expect(formatArea('约 3 亩')).toStrictEqual({ text: '约 3 亩' });
    expect(formatArea(' ')).toStrictEqual({ text: ' ' });
    expect(formatArea(true)).toStrictEqual({ text: 'true' });
  });
});

describe('formatFieldValue', () => {
  it('按登记的格式：面积带上 zeroIsEmpty', () => {
    expect(formatFieldValue({ kind: 'area', zeroIsEmpty: true }, '0.0')).toBeNull();
    expect(formatFieldValue({ kind: 'area' }, '0.0')).toStrictEqual({ text: '0 平方米', secondary: '0 公顷 · 0 亩' });
    expect(formatFieldValue({ kind: 'area' }, 12085)?.secondary).toBe('1.21 公顷 · 18.13 亩');
  });
});
