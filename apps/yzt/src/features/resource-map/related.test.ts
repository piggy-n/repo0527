// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { FeatureRecord } from './api';
import type { RelatedRow, RelatedSpec } from './detail-fields';
import { relatedRowKey, relatedRows, relatedValue, relatedYear } from './related';

// 测试用的挂接：子要素按 parent_guid 挂在父要素上；条数、占地的合计（面积）、占地合计占父要素用地的比例
type Row<K extends RelatedRow['kind']> = Extract<RelatedRow, { readonly kind: K }>;
const COUNT: Row<'count'> = { kind: 'count', label: '数量', unit: '个' };
const SIZE: Row<'sum'> = { kind: 'sum', label: '合计占地', field: 'size', format: { kind: 'area' } };
const SHARE: Row<'ratio'> = { kind: 'ratio', label: '占地比例', field: 'size', of: 'land', digits: 1 };
const SPEC: RelatedSpec = { code: 'test_child', key: 'parent_guid', after: 'land', rows: [COUNT, SIZE, SHARE] };

const PARENT = { guid: 'f'.repeat(32), land: '800.0' };
// 六条：两条有占地，-9999、null、空串、不是数字的不算
const CHILDREN: FeatureRecord[] = [120, '80', -9999, null, '', '五十'].map((size, index) => ({
  guid: String(index).repeat(32),
  parent_guid: PARENT.guid,
  size
}));

const text = (row: RelatedRow, properties: FeatureRecord, records: readonly FeatureRecord[]) =>
  relatedValue(row, properties, records)?.text ?? null;

describe('relatedYear', () => {
  it('不晚于要素年份的最近一年；都比它晚、没有年份时为 null', () => {
    const years = [2021, 2023, 2026];

    expect([2026, 2027, 2025, 2023, 2021].map(year => relatedYear(years, year))).toStrictEqual([
      2026,
      2026,
      2023,
      2023,
      2021
    ]);
    expect(relatedYear(years, 2020)).toBeNull();
    expect(relatedYear([], 2026)).toBeNull();
  });
});

describe('relatedValue', () => {
  it('条数照写；合计只加有值的（数字和数字字符串），按登记的格式；比例是合计除以本要素的字段', () => {
    expect(text(COUNT, PARENT, CHILDREN)).toBe('6 个');
    expect(relatedValue(SIZE, PARENT, CHILDREN)).toStrictEqual({
      text: '200 平方米',
      secondary: '0.02 公顷 · 0.3 亩'
    });
    expect(text(SHARE, PARENT, CHILDREN)).toBe('25%');
  });

  it('没有记录：条数 0，合计 0 交给格式（面积开了 zeroIsEmpty 时没有值），比例 0%', () => {
    expect(text(COUNT, PARENT, [])).toBe('0 个');
    expect(text(SIZE, PARENT, [])).toBe('0 平方米');
    expect(relatedValue({ ...SIZE, format: { kind: 'area', zeroIsEmpty: true } }, PARENT, [])).toBeNull();
    expect(text(SHARE, PARENT, [])).toBe('0%');
  });

  it('有记录、但都没有这个字段的值：合计、比例没有值，条数照写', () => {
    const blank = CHILDREN.slice(2);

    expect(text(COUNT, PARENT, blank)).toBe('4 个');
    expect(relatedValue(SIZE, PARENT, blank)).toBeNull();
    expect(relatedValue(SHARE, PARENT, blank)).toBeNull();
  });

  it('本要素的字段没有值（缺、null、空串、-9999）或是 0 时比例没有值；大于 1 照写；小数位按登记的', () => {
    for (const land of [undefined, null, '', -9999, '-9999', 0, '0.0', '未测']) {
      expect(relatedValue(SHARE, { ...PARENT, land }, CHILDREN)).toBeNull();
    }
    expect(text(SHARE, { land: 150 }, CHILDREN)).toBe('133.3%');
    expect(text({ ...SHARE, digits: undefined }, { land: 150 }, CHILDREN)).toBe('133%');
  });

  it('字段名不分大小写：记录和本要素的属性名可以是大写', () => {
    const upper = CHILDREN.map(({ size, ...rest }) => ({ ...rest, SIZE: size }));

    expect(text(SIZE, PARENT, upper)).toBe('200 平方米');
    expect(text(SHARE, { LAND: 400 }, upper)).toBe('50%');
  });
});

describe('relatedRows', () => {
  it('到了：每行的叫法和值，面积带第二行；键和属性名分得开', () => {
    const rows = relatedRows(SPEC, PARENT, { kind: 'ready', name: '子要素', records: CHILDREN });

    expect(rows).toStrictEqual([
      { key: relatedRowKey(0), label: '数量', value: '6 个' },
      { key: relatedRowKey(1), label: '合计占地', value: '200 平方米', secondary: '0.02 公顷 · 0.3 亩' },
      { key: relatedRowKey(2), label: '占地比例', value: '25%' }
    ]);
    expect(rows.map(({ key }) => key)).toStrictEqual(['related:0', 'related:1', 'related:2']);
  });

  it('加载中：每行都在加载、没有值；失败：都没有值，不在加载；没有值的行同样没有值', () => {
    expect(relatedRows(SPEC, PARENT, { kind: 'loading', name: '子要素' })).toStrictEqual(
      SPEC.rows.map(({ label }, index) => ({ key: relatedRowKey(index), label, value: null, pending: true }))
    );
    const failed = relatedRows(SPEC, PARENT, { kind: 'failed', name: '子要素', error: new Error('系统异常') });
    expect(failed).toStrictEqual(
      SPEC.rows.map(({ label }, index) => ({ key: relatedRowKey(index), label, value: null }))
    );
    const blank = relatedRows(SPEC, PARENT, { kind: 'ready', name: '子要素', records: CHILDREN.slice(2) });
    expect(blank.map(({ value }) => value)).toStrictEqual(['4 个', null, null]);
  });
});
