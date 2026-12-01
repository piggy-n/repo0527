// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { OTHER_ITEM } from './classification';
import { CLASS_FIELD, filterFieldsOf } from './filter-fields';
import { NAMED_CODE, THEMED_CODE } from './test-themes';

// 专题用测试的登记（test-themes.ts），不依赖真实资源登记的专题
vi.mock('./style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('./style-registry')>();
  const themes = await import('./test-themes');
  return {
    ...actual,
    resourceStyle: (code: string) => themes.testThemedStyle(code) ?? actual.resourceStyle(code)
  };
});

describe('分类字段的叫法', () => {
  it('登记了专题的资源用基本专题的名称，取值仍是基本专题的类别，专题不另成过滤字段', () => {
    expect(filterFieldsOf(THEMED_CODE)).toStrictEqual([
      {
        id: CLASS_FIELD,
        label: '类型',
        values: [
          { key: 'a', label: '甲类' },
          { key: 'b', label: '乙类' },
          { key: OTHER_ITEM, label: '其他' }
        ]
      }
    ]);
  });

  it('只给基本专题起名的资源，分类字段用这个名称', () => {
    expect(filterFieldsOf(NAMED_CODE).map(({ id, label }) => [id, label])).toStrictEqual([[CLASS_FIELD, '种类']]);
  });

  it('没登记专题的资源仍叫"分类""地类"', () => {
    expect(filterFieldsOf('csxhjctb_hydl')[0]?.label).toBe('分类');
    expect(filterFieldsOf('bgdc_dltb')[0]?.label).toBe('地类');
  });
});
