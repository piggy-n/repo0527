// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { OTHER_ITEM } from './classification';
import {
  CLASS_FIELD,
  type FilterField,
  filterFieldCodes,
  filterFieldsOf,
  rangeBandsOf,
  type RangeField,
  rangeFieldOf,
  rangeFilterField,
  type RegisteredField,
  registeredFieldOf,
  registeredFilterField,
  registeredFilterFields
} from './filter-fields';
import { RANGE_CODE, STAFF_FIELD, STATUS_FIELD, TAG_FIELD } from './test-filter-fields';
import { NAMED_CODE, THEMED_CODE } from './test-themes';

// 测试的登记：一个资源上一个取值字段、一个分档字段，别的资源没登记
const mixedRegistrations = (code: string) => (code === RANGE_CODE ? [STATUS_FIELD, STAFF_FIELD] : []);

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

describe('登记的字段：分组、默认勾选、兜底的叫法', () => {
  it('取值后面接兜底一项，叫法按登记；有分组时兜底单独一组接在最后（界面上平铺），默认勾选原样带上', () => {
    expect(registeredFilterField(STATUS_FIELD)).toStrictEqual({
      id: 'state',
      label: '状态',
      values: [
        { key: '正常', label: '正常' },
        { key: '吊销', label: '吊销' },
        { key: '注销', label: '注销' },
        { key: OTHER_ITEM, label: '没有状态' }
      ],
      groups: [
        { name: '正常', keys: ['正常'] },
        { name: '异常', keys: ['吊销', '注销'] },
        { name: '没有状态', keys: [OTHER_ITEM] }
      ],
      initial: ['正常']
    });
  });

  it('没有分组、默认勾选时不带这两项；兜底不写叫法时是"未列出的取值"', () => {
    expect(registeredFilterField(TAG_FIELD)).toStrictEqual({
      id: 'tags',
      label: '标签',
      values: [
        { key: '甲', label: '甲' },
        { key: '乙', label: '乙' },
        { key: OTHER_ITEM, label: '无标签' }
      ]
    });
    const { otherLabel, ...plain } = TAG_FIELD;
    expect(otherLabel).toBe('无标签');
    expect(registeredFilterField(plain).values.at(-1)).toStrictEqual({ key: OTHER_ITEM, label: '未列出的取值' });
  });
});

describe('数值分档的字段', () => {
  it('各档的键按上下限写（存进偏好，格式不能变），最后是兜底"没有值"，没有分组和默认勾选', () => {
    expect(rangeFilterField(STAFF_FIELD)).toStrictEqual({
      id: 'staff',
      label: '人数',
      values: [
        { key: '0-10', label: '10 以下' },
        { key: '10-50', label: '10～49' },
        { key: '50-100', label: '50～99' },
        { key: '100-', label: '100 以上' },
        { key: OTHER_ITEM, label: '没有值' }
      ]
    });
  });

  it('兜底写了叫法时用登记的；改了边界时键跟着变', () => {
    const named = rangeFilterField({ ...STAFF_FIELD, otherLabel: '未填' });
    expect(named.values.at(-1)).toStrictEqual({ key: OTHER_ITEM, label: '未填' });
    const bands = rangeBandsOf({ ...STAFF_FIELD, ranges: [{ label: 'a' }, { min: 20, label: 'b' }] });
    expect(bands).toStrictEqual([
      { key: '0-20', label: 'a', min: 0 },
      { key: '20-', label: 'b', min: 20 }
    ]);
  });

  it('和取值字段登记在一起时分开查：registeredFieldOf 只给取值字段，rangeFieldOf 只给分档字段', () => {
    expect(registeredFieldOf(RANGE_CODE, 'state', mixedRegistrations)).toBe(STATUS_FIELD);
    expect(registeredFieldOf(RANGE_CODE, 'staff', mixedRegistrations)).toBeUndefined();
    expect(rangeFieldOf(RANGE_CODE, 'staff', mixedRegistrations)).toBe(STAFF_FIELD);
    expect(rangeFieldOf(RANGE_CODE, 'state', mixedRegistrations)).toBeUndefined();
    expect(rangeFieldOf(RANGE_CODE, 'missing', mixedRegistrations)).toBeUndefined();
    expect(registeredFieldOf('test_other', 'state', mixedRegistrations)).toBeUndefined();
  });

  it('和取值字段登记在一起时建能过滤的字段各按自己的写法，按登记的先后', () => {
    expect(registeredFilterFields(RANGE_CODE, mixedRegistrations)).toStrictEqual([
      registeredFilterField(STATUS_FIELD),
      rangeFilterField(STAFF_FIELD)
    ]);
    expect(registeredFilterFields('test_other', mixedRegistrations)).toStrictEqual([]);
    // 登记表里的资源：filterFieldsOf 在分类字段后面接的就是这些（学校面登记了办学类型）
    expect(filterFieldsOf('csxhjctb_xxa').slice(-1)).toStrictEqual(registeredFilterFields('csxhjctb_xxa'));
  });
});

// 重复出现的项（第二次起）
const repeated = (items: readonly string[]) => items.filter((item, index) => items.indexOf(item) !== index);

// 一个能过滤的字段哪里不合要求：取值的键、名称不重复（兜底的叫法不和取值重名）；分组覆盖全部取值、每个只在一组，
// 组名不重复；默认勾选不为空、不重复、都是这个字段的取值，也不是全部（全勾等于不过滤）
function fieldProblems(code: string, { id, values, groups, initial }: FilterField): string[] {
  const where = `${code}.${id}`;
  const keys = values.map(value => value.key);
  const problems = [
    ...repeated(keys).map(key => `${where}：取值 ${key} 重复`),
    ...repeated(values.map(value => value.label)).map(label => `${where}：名称 ${label} 重复`)
  ];
  if (groups) {
    const grouped = groups.flatMap(group => group.keys);
    problems.push(
      ...repeated(groups.map(group => group.name)).map(name => `${where}：组名 ${name} 重复`),
      ...repeated(grouped).map(key => `${where}：${key} 在几个组里`),
      ...keys.filter(key => !grouped.includes(key)).map(key => `${where}：${key} 不在组里`),
      ...grouped.filter(key => !keys.includes(key)).map(key => `${where}：组里的 ${key} 不是取值`)
    );
  }
  if (initial) {
    problems.push(
      ...(initial.length === 0 ? [`${where}：默认勾选是空的`] : []),
      ...repeated(initial).map(key => `${where}：默认勾选的 ${key} 重复`),
      ...initial.filter(key => !keys.includes(key)).map(key => `${where}：默认勾选的 ${key} 不是取值`),
      ...(keys.every(key => initial.includes(key)) ? [`${where}：默认勾选了全部取值`] : [])
    );
  }
  return problems;
}

// 分档字段哪里不合要求：至少两档，第一档不写下限，后面的档都有下限、大于 0、比上一档大（档连续、不重叠）；
// 名称重复、兜底和某档重名交给 fieldProblems
function rangeProblems(code: string, { property, ranges }: RangeField): string[] {
  const where = `${code}.${property}`;
  const problems = ranges.length < 2 ? [`${where}：至少要两档`] : [];
  for (const [index, { min }] of ranges.entries()) {
    const nth = `第 ${index + 1} 档`;
    const previous = ranges[index - 1]?.min ?? 0;
    if (index === 0) {
      if (min !== undefined) {
        problems.push(`${where}：第一档不写下限`);
      }
    } else if (min === undefined) {
      problems.push(`${where}：${nth}没有下限`);
    } else if (!Number.isFinite(min) || min <= 0) {
      problems.push(`${where}：${nth}的下限 ${min} 要大于 0`);
    } else if (min <= previous) {
      problems.push(`${where}：${nth}的下限 ${min} 不大于上一档的 ${previous}`);
    }
  }
  return problems;
}

// 一个资源里字段的 id（属性名）不重复：取值字段和分档字段登记在同一个属性上时，条件的键会撞
function duplicateFields(code: string, fields: readonly FilterField[]): string[] {
  return repeated(fields.map(({ id }) => id)).map(id => `${code}：字段 ${id} 登记了两次`);
}

// 测试的"状态"改几项
const statusWith = (change: Partial<RegisteredField>) => registeredFilterField({ ...STATUS_FIELD, ...change });

// 测试的"人数"换一套档
const staffWith = (ranges: RangeField['ranges']): RangeField => ({ ...STAFF_FIELD, ranges });

describe('过滤字段的登记检查', () => {
  it('查得出：组漏了取值、取值在两组、组名重复、兜底和取值重名；默认勾选是空的、不是取值、勾了全部', () => {
    expect(fieldProblems('x', statusWith({}))).toStrictEqual([]);
    expect(fieldProblems('x', registeredFilterField(TAG_FIELD))).toStrictEqual([]);
    expect(fieldProblems('x', statusWith({ groups: [{ name: '异常', keys: ['吊销', '注销'] }] }))).toStrictEqual([
      'x.state：正常 不在组里'
    ]);
    expect(
      fieldProblems(
        'x',
        statusWith({
          groups: [
            { name: '异常', keys: ['正常', '吊销'] },
            { name: '异常', keys: ['吊销', '注销', '迁出'] }
          ]
        })
      )
    ).toStrictEqual(['x.state：组名 异常 重复', 'x.state：吊销 在几个组里', 'x.state：组里的 迁出 不是取值']);
    expect(fieldProblems('x', statusWith({ otherLabel: '注销' }))).toStrictEqual(['x.state：名称 注销 重复']);
    expect(fieldProblems('x', statusWith({ otherLabel: '异常' }))).toStrictEqual(['x.state：组名 异常 重复']);
    expect(fieldProblems('x', statusWith({ initial: [] }))).toStrictEqual(['x.state：默认勾选是空的']);
    expect(fieldProblems('x', statusWith({ initial: ['正常', '迁出'] }))).toStrictEqual([
      'x.state：默认勾选的 迁出 不是取值'
    ]);
    const all = { ...registeredFilterField(STATUS_FIELD), initial: ['正常', '吊销', '注销', OTHER_ITEM] };
    expect(fieldProblems('x', all)).toStrictEqual(['x.state：默认勾选了全部取值']);
  });

  it('分档查得出：少于两档、第一档写了下限、后面的档没有下限、下限不大于 0、不比上一档大；档名和兜底重名；字段登记了两次', () => {
    expect(rangeProblems('x', STAFF_FIELD)).toStrictEqual([]);
    expect(fieldProblems('x', rangeFilterField(STAFF_FIELD))).toStrictEqual([]);
    expect(rangeProblems('x', staffWith([{ label: 'a' }]))).toStrictEqual(['x.staff：至少要两档']);
    expect(
      rangeProblems(
        'x',
        staffWith([
          { min: 0, label: 'a' },
          { label: 'b' },
          { min: -5, label: 'c' },
          { min: 50, label: 'd' },
          { min: 50, label: 'e' },
          { min: 20, label: 'f' }
        ])
      )
    ).toStrictEqual([
      'x.staff：第一档不写下限',
      'x.staff：第 2 档没有下限',
      'x.staff：第 3 档的下限 -5 要大于 0',
      'x.staff：第 5 档的下限 50 不大于上一档的 50',
      'x.staff：第 6 档的下限 20 不大于上一档的 50'
    ]);
    expect(fieldProblems('x', rangeFilterField({ ...STAFF_FIELD, otherLabel: '10 以下' }))).toStrictEqual([
      'x.staff：名称 10 以下 重复'
    ]);
    const twice = [registeredFilterField(STATUS_FIELD), rangeFilterField({ ...STAFF_FIELD, property: 'state' })];
    expect(duplicateFields('x', twice)).toStrictEqual(['x：字段 state 登记了两次']);
  });

  it('登记的字段都合要求（分类字段一起查）', () => {
    const codes = filterFieldCodes();
    const problems = [
      ...codes.flatMap(code => filterFieldsOf(code).flatMap(item => fieldProblems(code, item))),
      ...codes.flatMap(code =>
        filterFieldsOf(code).flatMap(({ id }) => {
          const range = rangeFieldOf(code, id);
          return range ? rangeProblems(code, range) : [];
        })
      ),
      ...codes.flatMap(code => duplicateFields(code, filterFieldsOf(code)))
    ];

    expect(filterFieldCodes().length).toBeGreaterThan(0);
    expect(problems).toStrictEqual([]);
  });
});
