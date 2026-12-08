// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { GRASSLAND_LANDUSE } from './class-dictionaries';
import { OTHER_ITEM } from './classification';
import {
  conditionText,
  defaultFilterOf,
  featurePasses,
  filterConditions,
  filterExpression,
  filterKey,
  filterMatcher,
  filterText,
  isFiltering,
  keptKeys,
  NO_FILTER,
  normalizedFilter,
  sameFilter,
  withFieldKept
} from './feature-filter';
import {
  CLASS_FIELD,
  type FilterField,
  filterFieldsOf,
  pickValues,
  registeredFieldOf,
  registeredFilterField
} from './filter-fields';
import { RANGE_CODE, STATUS_FIELD, TAG_FIELD } from './test-filter-fields';
import { RANGED_CODE } from './test-ranges';

// 按数值分档配色用测试的登记（test-ranges.ts）：分类字段是各档
vi.mock('./style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('./style-registry')>();
  const ranges = await import('./test-ranges');
  return { ...actual, resourceStyle: (code: string) => ranges.testRangedStyle(code) ?? actual.resourceStyle(code) };
});

// 测试里登记的数值分档：test_ranges 的"人数"（test-filter-fields.ts），别的资源照登记表
vi.mock('./filter-fields', async importOriginal => {
  const actual = await importOriginal<typeof import('./filter-fields')>();
  const fields = await import('./test-filter-fields');
  const ranged = [actual.rangeFilterField(fields.STAFF_FIELD)];
  return {
    ...actual,
    filterFieldsOf: (code: string) => (code === fields.RANGE_CODE ? ranged : actual.filterFieldsOf(code)),
    rangeFieldOf: (code: string, id: string) =>
      code === fields.RANGE_CODE && id === fields.STAFF_FIELD.property
        ? fields.STAFF_FIELD
        : actual.rangeFieldOf(code, id)
  };
});

const SCHOOL = 'csxhjctb_xxa';

const fieldOf = (code: string, id: string): FilterField => {
  const field = filterFieldsOf(code).find(item => item.id === id);
  if (!field) {
    throw new Error(`${code} 没有字段 ${id}`);
  }
  return field;
};
const keysOf = (field: FilterField) => field.values.map(value => value.key);

describe('能过滤的字段（ADR 0173）', () => {
  it('分类字段来自配色规则，取值、名称同图例，最后是"其他"；学校面层另有登记的"办学类型"', () => {
    const fields = filterFieldsOf(SCHOOL);
    expect(fields.map(field => [field.id, field.label])).toStrictEqual([
      [CLASS_FIELD, '分类'],
      ['type', '办学类型']
    ]);
    expect(fields[0]?.values).toStrictEqual([
      { key: '08H211', label: '高等院校' },
      { key: '08H212', label: '中等职业学校' },
      { key: '08H213', label: '中小学' },
      { key: '08H214', label: '幼托机构' },
      { key: '08H215', label: '特殊教育学校' },
      { key: '08H216', label: '专门学校（工读学校）' },
      { key: OTHER_ITEM, label: '其他' }
    ]);
    const kinds = fieldOf(SCHOOL, 'type');
    expect(kinds.values).toHaveLength(26);
    expect(kinds.values.slice(0, 4).map(value => value.label)).toStrictEqual(['托儿所', '幼儿园', '幼儿园（含幼托）', '小学']);
    expect(kinds.values.at(-1)).toStrictEqual({ key: OTHER_ITEM, label: '未列出的取值' });
  });

  it('学校点层的类型只列探查到的，先后同全表；没有分类、没有登记的资源不能过滤', () => {
    expect(keysOf(fieldOf('csxhjctb_xxp', 'type'))).toStrictEqual([
      '托儿所',
      '幼儿园',
      '幼儿园（含幼托）',
      '小学',
      '初级中学',
      '高级中学',
      '完全中学',
      '9年一贯制学校',
      '12年一贯制学校',
      '其他特殊教育学校',
      '培智学校',
      OTHER_ITEM
    ]);
    expect(filterFieldsOf('bgdc_cjdcq')).toStrictEqual([]);
    expect(filterFieldsOf('没有这个资源')).toStrictEqual([]);
  });

  it('部分取值先后同全表，不按列出的先后；全表里没有的取值抛错', () => {
    const all = ['在用', '在建', '空置'];
    expect(pickValues(all, '空置', '在用')).toStrictEqual(['在用', '空置']);
    expect(() => pickValues(all, '在用', '闲置')).toThrow('取值表里没有 闲置');
  });

  it('地类写编码、按一级类分组，历史地类一组，未匹配的地类单独一项；写了 only 的只列资源有的', () => {
    const landuse = fieldOf('bgdc_dltb', CLASS_FIELD);
    expect(landuse.label).toBe('地类');
    expect(landuse.values[0]).toMatchObject({ code: landuse.values[0]?.key });
    expect(landuse.values.find(value => value.key === '0101')).toStrictEqual({ key: '0101', label: '水田', code: '0101' });
    expect(landuse.values.find(value => value.key === 'legacy:后备耕地')).toStrictEqual({
      key: 'legacy:后备耕地',
      label: '后备耕地'
    });
    const groups = landuse.groups ?? [];
    expect(groups.map(group => group.name)).toContain('耕地');
    expect(groups.find(group => group.name === '耕地')?.keys).toStrictEqual(['0101', '0102', '0103']);
    expect(groups.at(-2)?.name).toBe('历史地类');
    expect(groups.at(-1)).toStrictEqual({ name: '未匹配的地类', keys: [OTHER_ITEM] });
    // 每个取值正好在一组里
    expect(groups.flatMap(group => group.keys).toSorted()).toStrictEqual(keysOf(landuse).toSorted());

    const grass = fieldOf('lcsh_cdtb', CLASS_FIELD);
    expect(keysOf(grass).every(key => key === OTHER_ITEM || GRASSLAND_LANDUSE.includes(key))).toBe(true);
    expect(keysOf(grass).length).toBeLessThan(keysOf(landuse).length);
  });
});

describe('产业面、产业点的登记', () => {
  const INDUSTRY = ['csxhjctb_cya', 'csxhjctb_cyp'];

  it('字段：空间类型（分类字段，叫专题的名称）、利用状态、产业阶段、产业类型；取值不重复，产业类型按 / 拆开的单项不含分隔符', () => {
    for (const code of INDUSTRY) {
      const fields = filterFieldsOf(code);
      expect(fields.map(field => [field.id, field.label])).toStrictEqual([
        [CLASS_FIELD, '空间类型'],
        ['status', '利用状态'],
        ['stage', '产业阶段'],
        ['type', '产业类型']
      ]);
      for (const field of fields) {
        expect(new Set(keysOf(field)).size, `${code}.${field.id}`).toBe(field.values.length);
      }
      const kinds = registeredFieldOf(code, 'type');
      expect(kinds?.separator).toBe('/');
      expect(kinds?.values.filter(value => value === '' || value.includes('/'))).toStrictEqual([]);
    }
  });

  it('产业面：产业类型 47 项按行业分类代码排，不在分类里的写法在最后；没有点层才有的修理业；不列未列出的取值（hideOther）', () => {
    expect(keysOf(fieldOf('csxhjctb_cya', 'status'))).toStrictEqual(['在用', '在建', '空置']);
    expect(keysOf(fieldOf('csxhjctb_cya', 'stage'))).toStrictEqual(['传统产业', '战略性新兴产业', '未来产业']);
    const kinds = keysOf(fieldOf('csxhjctb_cya', 'type'));
    expect(kinds).toHaveLength(47);
    expect(kinds.slice(0, 3)).toStrictEqual(['农、林、牧、渔专业及辅助活动', '农副食品加工业', '食品制造业']);
    expect(kinds.slice(-4)).toStrictEqual(['制造业', '专业设备制造业', '纺织、服装服饰业', '战略性新兴产业']);
    expect(kinds).not.toContain('金属制品、机械和设备修理业');
  });

  it('产业点：利用状态只有在用、空置，产业类型 31 项', () => {
    expect(keysOf(fieldOf('csxhjctb_cyp', 'status'))).toStrictEqual(['在用', '空置']);
    const kinds = keysOf(fieldOf('csxhjctb_cyp', 'type'));
    expect(kinds).toHaveLength(31);
    expect(kinds).toContain('金属制品、机械和设备修理业');
    expect(kinds).not.toContain('制造业');
  });

  it('产业类型按包含过滤：勾汽车制造业时组合取值也显示，勾"制造业"不误中别的制造业', () => {
    expect(featurePasses('csxhjctb_cya', { type: ['汽车制造业'] }, { type: '汽车制造业/通用设备制造业' })).toBe(true);
    expect(featurePasses('csxhjctb_cya', { type: ['汽车制造业'] }, { type: '通用设备制造业' })).toBe(false);
    expect(featurePasses('csxhjctb_cya', { type: ['制造业'] }, { type: '汽车制造业' })).toBe(false);
    expect(featurePasses('csxhjctb_cyp', { status: ['空置'] }, { status: '空置' })).toBe(true);
    expect(featurePasses('csxhjctb_cyp', { status: ['空置'] }, { status: '在用' })).toBe(false);
  });

  it('不列"其他""未列出的取值"（hideOther）：分类字段只有三类；字段有条件时，字典以外的取值跟着不画，没有条件时照画', () => {
    expect(keysOf(fieldOf('csxhjctb_cya', CLASS_FIELD))).toStrictEqual(['060101', '050801', '08H228']);
    expect(featurePasses('csxhjctb_cya', { status: ['在用', '在建'] }, { status: '待核实' })).toBe(false);
    expect(featurePasses('csxhjctb_cya', { [CLASS_FIELD]: ['060101'] }, { cc: '新的代码' })).toBe(false);
    expect(featurePasses('csxhjctb_cya', {}, { status: '待核实', cc: '新的代码' })).toBe(true);
  });
});

describe('过滤条件的整理', () => {
  const fields = filterFieldsOf(SCHOOL);

  it('去掉不认识的字段和取值，取值按登记的先后；全勾的字段去掉；一项都没勾的保留', () => {
    expect(
      normalizedFilter(fields, {
        type: ['小学', '没有这个取值', '托儿所'],
        [CLASS_FIELD]: keysOf(fieldOf(SCHOOL, CLASS_FIELD)),
        name: ['某某学校']
      })
    ).toStrictEqual({ type: ['托儿所', '小学'] });
    expect(normalizedFilter(fields, { [CLASS_FIELD]: [] })).toStrictEqual({ [CLASS_FIELD]: [] });
  });

  it('存下的取值一个都不认识了（登记表改了）：不再过滤这个字段，免得整层消失', () => {
    expect(normalizedFilter(fields, { type: ['以前的取值'] })).toBe(NO_FILTER);
  });

  it('没有条件时是 NO_FILTER，和原来一样时返回原来的对象', () => {
    const filter = { [CLASS_FIELD]: ['08H211'], type: ['小学'] };
    expect(normalizedFilter(fields, filter)).toBe(filter);
    expect(normalizedFilter(fields, {})).toBe(NO_FILTER);
    expect(normalizedFilter([], filter)).toBe(NO_FILTER);
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(isFiltering(filter)).toBe(true);
  });

  it('换一个字段勾着的取值：全勾等于不过滤这个字段；不能过滤的字段抛错', () => {
    const kinds = fieldOf(SCHOOL, 'type');
    const filter = withFieldKept(fields, NO_FILTER, 'type', ['小学', '小学', '普通高等学校本科院校']);
    expect(filter).toStrictEqual({ type: ['小学', '普通高等学校本科院校'] });
    expect(keptKeys(kinds, filter)).toStrictEqual(new Set(['小学', '普通高等学校本科院校']));
    expect(keptKeys(kinds, NO_FILTER).size).toBe(kinds.values.length);
    expect(withFieldKept(fields, filter, 'type', keysOf(kinds))).toBe(NO_FILTER);
    expect(() => withFieldKept(fields, filter, 'name', ['某某学校'])).toThrow('不能按 name 过滤');
  });

  it('资源第一次出现时的条件：登记了默认勾选的字段只勾这些（兜底不勾），别的字段不过滤', () => {
    const status = registeredFilterField(STATUS_FIELD);
    const tags = registeredFilterField(TAG_FIELD);

    expect(defaultFilterOf([status, tags])).toStrictEqual({ state: ['正常'] });
    expect(defaultFilterOf([tags, { ...tags, id: 'kinds', initial: ['乙'] }])).toStrictEqual({ kinds: ['乙'] });
  });

  it('默认条件经过整理：都没登记默认勾选时是 NO_FILTER；不认识的取值去掉，勾了全部等于不过滤', () => {
    const status = registeredFilterField(STATUS_FIELD);

    expect(defaultFilterOf([registeredFilterField(TAG_FIELD)])).toBe(NO_FILTER);
    expect(defaultFilterOf([])).toBe(NO_FILTER);
    expect(defaultFilterOf(filterFieldsOf(SCHOOL))).toBe(NO_FILTER);
    expect(defaultFilterOf([{ ...status, initial: ['注销', '迁出'] }])).toStrictEqual({ state: ['注销'] });
    expect(defaultFilterOf([{ ...status, initial: keysOf(status) }])).toBe(NO_FILTER);
  });

  it('比较条件不管字段和取值的先后', () => {
    const a = { type: ['小学', '托儿所'], [CLASS_FIELD]: ['08H211'] };
    const b = { [CLASS_FIELD]: ['08H211'], type: ['托儿所', '小学'] };
    expect(sameFilter(a, b)).toBe(true);
    expect(filterKey(a)).toBe(filterKey(b));
    expect(sameFilter(a, { type: ['小学'] })).toBe(false);
  });
});

describe('过滤表达式：地图和属性求值用同一个', () => {
  it('分类字段：勾着的类别通过，没勾的、列表以外的（其他）不通过；勾了"其他"时列表以外的也通过', () => {
    const filter = { [CLASS_FIELD]: ['08H211', '08H213'] };
    expect(featurePasses(SCHOOL, filter, { cc: '08H211' })).toBe(true);
    expect(featurePasses(SCHOOL, filter, { cc: '08H214' })).toBe(false);
    expect(featurePasses(SCHOOL, filter, { cc: '新的代码' })).toBe(false);
    expect(featurePasses(SCHOOL, { [CLASS_FIELD]: ['08H211', OTHER_ITEM] }, { cc: '新的代码' })).toBe(true);
  });

  it('登记的字段按属性的取值；没有这个属性、列表以外的取值算"未列出的取值"', () => {
    const filter = { type: ['小学', '普通高等学校本科院校'] };
    expect(featurePasses(SCHOOL, filter, { cc: '08H213', type: '小学' })).toBe(true);
    expect(featurePasses(SCHOOL, filter, { cc: '08H213', type: '初级中学' })).toBe(false);
    expect(featurePasses(SCHOOL, filter, { cc: '08H213' })).toBe(false);
    const withOther = { type: ['小学', OTHER_ITEM] };
    expect(featurePasses(SCHOOL, withOther, { type: '新的类型' })).toBe(true);
    expect(featurePasses(SCHOOL, withOther, {})).toBe(true);
    expect(featurePasses(SCHOOL, withOther, { type: '幼儿园' })).toBe(false);
  });

  it('几个字段都有条件时同时满足', () => {
    const filter = { [CLASS_FIELD]: ['08H213'], type: ['小学', '普通高等学校本科院校'] };
    expect(featurePasses(SCHOOL, filter, { cc: '08H213', type: '小学' })).toBe(true);
    expect(featurePasses(SCHOOL, filter, { cc: '08H211', type: '普通高等学校本科院校' })).toBe(false);
    expect(filterExpression(SCHOOL, filter)?.[0]).toBe('all');
  });

  it('一项都没勾：都不通过；没有条件：没有表达式，都通过', () => {
    expect(featurePasses(SCHOOL, { type: [] }, { type: '小学' })).toBe(false);
    expect(featurePasses(SCHOOL, { [CLASS_FIELD]: [] }, { cc: '08H211' })).toBe(false);
    expect(filterExpression(SCHOOL, NO_FILTER)).toBeNull();
    expect(featurePasses(SCHOOL, NO_FILTER, {})).toBe(true);
  });

  it('地类按编码匹配，编码没命中时按名称查历史地类（同配色）', () => {
    const filter = { [CLASS_FIELD]: ['0101', 'legacy:后备耕地'] };
    expect(featurePasses('bgdc_dltb', filter, { dlbm: '0101', dlmc: '水田' })).toBe(true);
    expect(featurePasses('bgdc_dltb', filter, { dlbm: '0102', dlmc: '水浇地' })).toBe(false);
    expect(featurePasses('bgdc_dltb', filter, { dlbm: '9999', dlmc: '后备耕地' })).toBe(true);
    expect(featurePasses('bgdc_dltb', filter, { dlbm: '9999', dlmc: '没有的地类' })).toBe(false);
  });

  it('没有分类、没有登记这个字段时抛错（拥有者整理过的条件不会走到这里）', () => {
    expect(() => filterExpression('bgdc_cjdcq', { [CLASS_FIELD]: ['x'] })).toThrow('没有分类');
    expect(() => filterExpression(SCHOOL, { name: ['x'] })).toThrow('没有登记字段 name');
  });

  it('逐条判断多条记录（后端的结果）：编译一次的判断和逐个 featurePasses 一样；没有条件时都通过', () => {
    const filter = { [CLASS_FIELD]: ['08H213'], type: ['小学', OTHER_ITEM] };
    const records = [
      { cc: '08H213', type: '小学' },
      { cc: '08H213', type: '新的类型' },
      { cc: '08H213', type: '初级中学' },
      { cc: '08H211', type: '小学' },
      {}
    ];
    const passes = filterMatcher(SCHOOL, filter);

    const expected = [true, true, false, false, false];
    expect(records.map(record => passes(record))).toStrictEqual(expected);
    expect(records.map(record => featurePasses(SCHOOL, filter, record))).toStrictEqual(expected);
    const all = filterMatcher(SCHOOL, NO_FILTER);
    expect(records.map(record => all(record))).toStrictEqual([true, true, true, true, true]);
  });
});

// 测试的"人数"只勾一项时，人数是 staff 的要素通过没有
const staffPasses = (kept: string, staff: unknown) => featurePasses(RANGE_CODE, { staff: [kept] }, { staff });

describe('数值分档（瓦片里的数值常是字符串）', () => {
  const RANGE_KEYS = ['0-10', '10-50', '50-100', '100-', OTHER_ITEM];

  // 属性落进的项：每次只勾一项求值，档不重叠、没有缺口时正好一项
  const bandsOf = (properties: Record<string, unknown>): string[] =>
    RANGE_KEYS.filter(key => featurePasses(RANGE_CODE, { staff: [key] }, properties));

  it('能过滤的字段：各档的键按上下限写，最后是"没有值"；没有分组和默认勾选', () => {
    const staff = fieldOf(RANGE_CODE, 'staff');
    expect(keysOf(staff)).toStrictEqual(RANGE_KEYS);
    expect(staff.values.at(-1)).toStrictEqual({ key: OTHER_ITEM, label: '没有值' });
    expect(staff.groups).toBeUndefined();
    expect(staff.initial).toBeUndefined();
    expect(defaultFilterOf(filterFieldsOf(RANGE_CODE))).toBe(NO_FILTER);
  });

  it('逐值落档：数字和数字串照数值；空串、null、"-"、-9999、没有这个属性、转不成数字的算没有值', () => {
    const cases: readonly (readonly [Record<string, unknown>, string])[] = [
      [{ staff: 9 }, '0-10'],
      [{ staff: 10 }, '10-50'],
      [{ staff: 49 }, '10-50'],
      [{ staff: 50 }, '50-100'],
      [{ staff: 100 }, '100-'],
      [{ staff: '34' }, '10-50'],
      [{ staff: '' }, OTHER_ITEM],
      [{ staff: null }, OTHER_ITEM],
      [{ staff: '-' }, OTHER_ITEM],
      [{ staff: -9999 }, OTHER_ITEM],
      [{}, OTHER_ITEM],
      [{ staff: 0 }, '0-10'],
      [{ staff: '-9999.0' }, OTHER_ITEM],
      [{ staff: '34人' }, OTHER_ITEM]
    ];
    expect(cases.map(([properties]) => bandsOf(properties))).toStrictEqual(cases.map(([, key]) => [key]));
  });

  it('瓦片和接口的写法不同时结果一样（详情用接口的属性，候选用瓦片的，不一致时详情会被误关）', () => {
    expect([staffPasses('10-50', '34'), staffPasses('10-50', 34)]).toStrictEqual([true, true]);
    expect([staffPasses('100-', '100.0'), staffPasses('100-', 100)]).toStrictEqual([true, true]);
  });

  it('一项都没勾时都不通过；全勾等于不过滤；改了边界的档存下的勾选不再认', () => {
    const fields = filterFieldsOf(RANGE_CODE);
    expect(featurePasses(RANGE_CODE, { staff: [] }, { staff: 10 })).toBe(false);
    expect(normalizedFilter(fields, { staff: RANGE_KEYS })).toBe(NO_FILTER);
    expect(normalizedFilter(fields, { staff: ['10-50', '10-60'] })).toStrictEqual({ staff: ['10-50'] });
    expect(normalizedFilter(fields, { staff: ['10-60'] })).toBe(NO_FILTER);
  });

  it('条件的文字写档的叫法', () => {
    expect(filterText(RANGE_CODE, { staff: ['10-50', '50-100'] })).toBe('人数：10～49、50～99');
    expect(filterText(RANGE_CODE, { staff: [OTHER_ITEM] })).toBe('人数：没有值');
  });
});

describe('按数值分档配色的分类字段', () => {
  const SCORE_KEYS = ['0-5', '5-20', '20-60', '60-', OTHER_ITEM];

  // 属性落进的档：每次只勾一项求值，和配色同一个匹配结构，正好一项
  const bandsOf = (score: unknown): string[] =>
    SCORE_KEYS.filter(key => featurePasses(RANGED_CODE, { [CLASS_FIELD]: [key] }, { score }));

  it('按档过滤：和配色一样换成数值再分档，没有数值的（null、空串、-9999、转不成数字的）只落进"没有值"', () => {
    const cases: readonly (readonly [unknown, string])[] = [
      [0, '0-5'],
      ['3.0', '0-5'],
      [5, '5-20'],
      [59, '20-60'],
      ['60', '60-'],
      [null, OTHER_ITEM],
      ['', OTHER_ITEM],
      [-9999, OTHER_ITEM],
      ['3层', OTHER_ITEM]
    ];
    expect(keysOf(fieldOf(RANGED_CODE, CLASS_FIELD))).toStrictEqual(SCORE_KEYS);
    expect(cases.map(([score]) => bandsOf(score))).toStrictEqual(cases.map(([, key]) => [key]));
  });

  it('勾几档时表达式能被 MapLibre 解析；全勾时不过滤；条件的文字写档的叫法', () => {
    const filter = { [CLASS_FIELD]: ['0-5', OTHER_ITEM] };
    const passes = filterMatcher(RANGED_CODE, filter);

    expect([passes({ score: 2 }), passes({ score: 30 }), passes({})]).toStrictEqual([true, false, true]);
    expect(normalizedFilter(filterFieldsOf(RANGED_CODE), { [CLASS_FIELD]: SCORE_KEYS })).toBe(NO_FILTER);
    expect(filterText(RANGED_CODE, filter)).toBe('得分：5 以下、没有值');
  });
});

describe('条件的文字', () => {
  it('字段的叫法加勾着的取值；多于 4 项写前三个和项数；一项都没选时写明', () => {
    expect(filterText(SCHOOL, { type: ['小学', '普通高等学校本科院校'] })).toBe('办学类型：小学、普通高等学校本科院校');
    expect(filterText(SCHOOL, { [CLASS_FIELD]: ['08H211'], type: ['小学'] })).toBe('分类：高等院校；办学类型：小学');
    expect(filterText(SCHOOL, { type: ['托儿所', '幼儿园', '小学', '初级中学', '高级中学'] })).toBe(
      '办学类型：托儿所、幼儿园、小学等 5 项'
    );
    const [condition] = filterConditions(SCHOOL, { type: [] });
    expect(condition && conditionText(condition)).toBe('办学类型：一项都没选');
    expect(filterText(SCHOOL, NO_FILTER)).toBe('');
  });
});
