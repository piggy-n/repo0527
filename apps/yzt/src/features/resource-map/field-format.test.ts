// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { amountValue, type FieldFormat, formatArea, formatFieldValue } from './field-format';

// 一组值按格式显示的文字，没有值的为 null
const texts = (format: FieldFormat, values: readonly unknown[]) =>
  values.map(value => formatFieldValue(format, value)?.text ?? null);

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

  const floors: FieldFormat = { kind: 'number', unit: '层' };
  const meters: FieldFormat = { kind: 'number', unit: '米', digits: 1 };
  const percent: FieldFormat = { kind: 'percent', digits: 1 };

  it('数值：千分位，空一格接单位，没有第二行；不写小数位时取整', () => {
    expect(formatFieldValue(floors, 3)).toStrictEqual({ text: '3 层' });
    expect(texts(floors, ['3.0', 2.6, 12345])).toStrictEqual(['3 层', '3 层', '12,345 层']);
  });

  it('数值：最多到登记的小数位，四舍五入，末尾的 0 去掉', () => {
    expect(texts(meters, [12.5, '12.0', 9.96, 9.94, 1234.56])).toStrictEqual([
      '12.5 米',
      '12 米',
      '10 米',
      '9.9 米',
      '1,234.6 米'
    ]);
  });

  it('百分比：0～1 的比值写成百分数，最多到登记的小数位；大于 1 照写；不写小数位时取整', () => {
    expect(formatFieldValue(percent, 0.482)).toStrictEqual({ text: '48.2%' });
    expect(texts(percent, ['0.482', 0.5, 1, 1.2534, 0.07])).toStrictEqual(['48.2%', '50%', '100%', '125.3%', '7%']);
    expect(texts({ kind: 'percent' }, [0.482, 0.4851])).toStrictEqual(['48%', '49%']);
  });

  it('数值和百分比：0 有值；空、占位值、负数没有值；不是数字的原样显示', () => {
    const empty = [null, undefined, '', -9999, '-9999.0', -999, -0.5];

    for (const format of [floors, meters, percent]) {
      expect(texts(format, empty)).toStrictEqual(empty.map(() => null));
      expect(formatFieldValue(format, '3层')).toStrictEqual({ text: '3层' });
    }
    expect(texts(floors, [0, '0.0'])).toStrictEqual(['0 层', '0 层']);
    expect(texts(percent, [0, '0.0'])).toStrictEqual(['0%', '0%']);
  });
});

describe('amountValue', () => {
  it('数字和数字字符串、不小于 0 的是数值；null、空串、负数（占位值）和不是数字的为 null', () => {
    expect([0, 12.5, '80', '19990.0', ' 3 '].map(amountValue)).toStrictEqual([0, 12.5, 80, 19990, 3]);
    expect([null, undefined, '', '  ', -1, -9999, '-9999', '五十', '3层', true, {}].map(amountValue)).toStrictEqual(
      Array.from({ length: 11 }, () => null)
    );
  });
});
