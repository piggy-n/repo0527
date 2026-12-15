// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { required } from '@/shared/testing/required';
import {
  detailCodes,
  detailSpecOf,
  type DetailSpec,
  type DetailSpecOf,
  relatedCodes,
  type RelatedSpec
} from './detail-fields';
import type { FieldFormat } from './field-format';
import {
  type FilterField,
  filterFieldsOf,
  type FilterRegistrationsOf,
  rangeFieldOf,
  registeredFieldOf,
  registeredFilterField
} from './filter-fields';
import { overlayFieldOf } from './legend';
import { type ResourceStyle, resourceStyle } from './style-registry';
import { STAFF_FIELD, STATUS_FIELD, TAG_FIELD } from './test-filter-fields';
import { RANGED_CODE, RANGED_STYLE } from './test-ranges';

// 2026-11 探查到的属性（probe:resource-classes 的属性抽样，瓦片里也都有）
const INDUSTRY_PROPERTIES = [
  'cc',
  'dlmc',
  'ifcon',
  'stage',
  'changetype',
  'farea',
  'guid',
  'sjnf',
  'type',
  'dlbm',
  'ccn',
  'status'
];
// 产业空间（试点）的资源（15.111 2026-12-15 探查，属性和瓦片的字段合起来）
const DISTRICT_INDUSTRY_PROPERTIES = [...INDUSTRY_PROPERTIES, 'ifcona', 'name', 'xzqdm'];
const BUILDING_PROPERTIES = [
  'cc',
  'sets_spzf',
  'sets',
  'prctag',
  'type',
  'ccn',
  'dscs',
  'gbarea_spz',
  'sets_bzxzf',
  'changetype',
  'farea',
  'guid',
  'sjnf',
  'gbarea',
  'gbarea_bzx',
  'objectid',
  'height'
];
const PROBED: Readonly<Record<string, readonly string[]>> = {
  csxhjctb_cya: INDUSTRY_PROPERTIES,
  csxhjctb_cyp: INDUSTRY_PROPERTIES,
  // 宿迁来的产业面多了几个加工用的字段
  spec_cya: [
    ...DISTRICT_INDUSTRY_PROPERTIES,
    'tuzhi',
    'gongxinbu',
    'waiye',
    'chancangliandong',
    'yy',
    'shuoming',
    'shuoming2',
    'e',
    'n',
    'kejiju'
  ],
  spec_cyp: [...DISTRICT_INDUSTRY_PROPERTIES, 'name_center'],
  spec_jza_sq: [...BUILDING_PROPERTIES, 'bz', 'cya_guid'],
  spec_jza_wx: [...BUILDING_PROPERTIES, 'csc', 'cya_guid'],
  spec_sel_sq: [
    'qyjszx',
    'fddbr_fzr',
    'sflrwjzw',
    'clrq',
    'djgj',
    'uscc',
    'qymc',
    'lx',
    'djzt_fz',
    'zjtx',
    'sd',
    'jyfw',
    'bz',
    'zczb_wy',
    'dlqy',
    'kj',
    'kyxzqy',
    'cyl619',
    'jyfwzy',
    'zs_jycss',
    'ddjq',
    'djzt',
    'yfzxmc',
    'gxjsqy',
    'yfjg',
    'hylb',
    'guid',
    'jd',
    'sjnf',
    'jyzt'
  ],
  spec_sel_wx: [
    'qylx',
    'sssf',
    'clrq',
    'dwz',
    'zcdz',
    'uscc',
    'sjzb',
    'qymc',
    'dzly',
    'ppjb',
    'djzt_fz',
    'zjtx',
    'cbrs',
    'lsgc',
    'srcsheet',
    'lng_wgs84',
    'dlqy',
    'kyxzqy',
    'lat_wgs84',
    'ppdz',
    'sscs',
    'ddjq',
    'zczb',
    'pddjq',
    'djzt',
    'xh',
    'yyqy',
    'sfzydt',
    'ssqx',
    'gxjsqy',
    'zxnbdz',
    'hylb',
    'srcfile',
    'guid',
    'sjnf',
    'ssgs',
    'znzzsfgc',
    'jyzt'
  ]
};

// 一个登记里写错的地方
function problemsOf(code: string, spec: DetailSpec): string[] {
  const fields = spec.fields.map(({ field }) => field);
  const listed = new Set(fields);
  const problems: string[] = [];
  fields.forEach((field, index) => {
    if (field !== field.toLowerCase()) {
      problems.push(`${code}.${field} 不是小写`);
    }
    if (fields.indexOf(field) !== index) {
      problems.push(`${code}.${field} 重复`);
    }
  });
  for (const field of spec.hidden ?? []) {
    if (field !== field.toLowerCase()) {
      problems.push(`${code}.${field} 不是小写`);
    }
    if (listed.has(field)) {
      problems.push(`${code}.${field} 既列出又隐藏`);
    }
  }
  for (const field of [...spec.title, ...spec.category]) {
    if (!listed.has(field)) {
      problems.push(`${code}.${field} 是标题或分类字段，不在字段里`);
    }
  }
  if (spec.alert) {
    const { field, values } = spec.alert;
    if (!listed.has(field)) {
      problems.push(`${code}.${field} 是警示条的字段，不在字段里`);
    }
    if (values.length === 0) {
      problems.push(`${code} 警示条没有取值`);
    }
    if (new Set(values).size !== values.length) {
      problems.push(`${code} 警示条的取值重复`);
    }
  }
  const hidden = new Set(spec.hidden ?? []);
  for (const { field, format, note } of spec.fields) {
    if (!note) {
      continue;
    }
    if (note.field !== note.field.toLowerCase()) {
      problems.push(`${code}.${field} 的附注 ${note.field} 不是小写`);
    }
    if (!hidden.has(note.field)) {
      problems.push(`${code}.${field} 的附注 ${note.field} 不在隐藏的字段里`);
    }
    if (format) {
      problems.push(`${code}.${field} 有格式又有附注`);
    }
  }
  const formats = spec.fields.flatMap(({ field, format }) => formatProblems(`${code}.${field}`, format));
  return [...problems, ...formats, ...relatedProblems(code, spec)];
}

// 数值和百分比的格式：小数位交给 Intl.NumberFormat，要是 0 到 20 的整数；单位前面空一格，不能为空、前后不能有空白
function formatProblems(name: string, format: FieldFormat | undefined): string[] {
  if (!format || format.kind === 'area') {
    return [];
  }
  const problems: string[] = [];
  const { digits } = format;
  if (digits !== undefined && !(Number.isInteger(digits) && digits >= 0 && digits <= 20)) {
    problems.push(`${name} 的小数位 ${digits} 不是 0 到 20 的整数`);
  }
  if (format.kind === 'number' && (format.unit === '' || format.unit.trim() !== format.unit)) {
    problems.push(`${name} 的单位"${format.unit}"为空或前后有空白`);
  }
  return problems;
}

// 写进查询条件双引号里的字段只能是小写的属性名
const PROPERTY_NAME = /^[a-z][a-z0-9_]*$/;

// 挂接汇总：挂接的字段是小写的属性名，插在本资源登记的字段后面；挂接的资源（按字段选时每一个）登记了详情，合计、比例的
// 字段在它的字段里，比例的分母是本资源登记的字段；按字段选时字段是小写的属性名、至少一个资源、前缀不重复；
// 每行有叫法、不和别的行和字段的叫法重复，单位、格式同详情的字段
function relatedProblems(code: string, spec: DetailSpec, specOf: DetailSpecOf = detailSpecOf): string[] {
  const { related } = spec;
  if (!related) {
    return [];
  }
  const codes = relatedCodes(related);
  const name = `${code} 挂接的 ${codes.join('、')}`;
  const problems: string[] = [];
  if (typeof related.code !== 'string') {
    const { field, codes: choices } = related.code;
    if (!PROPERTY_NAME.test(field)) {
      problems.push(`${name}：选资源的字段 ${field} 不是小写的属性名`);
    }
    if (choices.length === 0) {
      problems.push(`${name}：按字段选资源，但没有资源`);
    }
    const prefixes = choices.map(({ prefix }) => prefix);
    if (prefixes.some(prefix => prefix.trim() !== prefix || prefix === '') || new Set(prefixes).size < prefixes.length) {
      problems.push(`${name}：前缀为空、前后有空白或重复`);
    }
  }
  const own = new Set(spec.fields.map(({ field }) => field));
  if (!PROPERTY_NAME.test(related.key)) {
    problems.push(`${name}：挂接的字段 ${related.key} 不是小写的属性名`);
  }
  if (!own.has(related.after)) {
    problems.push(`${name}：插在 ${related.after} 后面，它不在字段里`);
  }
  if (related.rows.length === 0) {
    problems.push(`${name}：没有汇总的行`);
  }
  const linked = codes.map(item => ({ code: item, spec: specOf(item) }));
  for (const { code: item, spec: registered } of linked) {
    if (!registered) {
      problems.push(`${name}：挂接的资源 ${item} 没有登记详情字段`);
    }
  }
  const labels = spec.fields.flatMap(({ label }) => label ?? []);
  for (const row of related.rows) {
    const where = `${name}.${row.label}`;
    if (row.label.trim() === '') {
      problems.push(`${name}：有一行没有叫法`);
    } else if (labels.includes(row.label)) {
      problems.push(`${where} 的叫法重复`);
    }
    labels.push(row.label);
    if (row.kind === 'count') {
      problems.push(...formatProblems(where, { kind: 'number', unit: row.unit }));
      continue;
    }
    for (const { code: item, spec: registered } of linked) {
      if (registered && !registered.fields.some(({ field }) => field === row.field)) {
        problems.push(`${where}：${row.field} 不在挂接资源 ${item} 的字段里`);
      }
    }
    if (row.kind === 'sum') {
      problems.push(...formatProblems(where, row.format));
      continue;
    }
    if (!own.has(row.of)) {
      problems.push(`${where}：分母 ${row.of} 不在字段里`);
    }
    problems.push(...formatProblems(where, { kind: 'percent', digits: row.digits }));
  }
  return problems;
}

// 警示条的取值不在同属性的过滤字段里：field 是这个属性能过滤时的过滤字段
function alertFilterProblems(code: string, spec: DetailSpec, field: FilterField | undefined): string[] {
  if (!spec.alert || !field) {
    return [];
  }
  const keys = new Set(field.values.map(({ key }) => key));
  return spec.alert.values.filter(value => !keys.has(value)).map(value => `${code}：警示条的取值 ${value} 不在过滤字段里`);
}

// 警示条只认整个取值相等的字符串：属性登记成多值字段（过滤、叠加按"包含"）、数值分档或按数值分档配色时，几处对不上
function alertFieldProblems(
  code: string,
  spec: DetailSpec,
  registrationsOf?: FilterRegistrationsOf,
  style: ResourceStyle = resourceStyle(code)
): string[] {
  if (!spec.alert) {
    return [];
  }
  const { field } = spec.alert;
  const ranged = style.color?.kind === 'ranges' && style.color.property === field;
  if (ranged || rangeFieldOf(code, field, registrationsOf)) {
    return [`${code}.${field}：警示条只认字符串，不能登记在数值分档的字段上`];
  }
  return registeredFieldOf(code, field, registrationsOf)?.separator === undefined
    ? []
    : [`${code}.${field}：警示条只认整个取值，不能登记在多值字段上`];
}

// 挂接字段不是挂接的资源探查到的属性、选资源的字段不是本资源探查到的属性：资源在 probed 里时才查
function unprobedRelatedKeys(
  codes: readonly string[],
  specOf: DetailSpecOf,
  probed: Readonly<Record<string, readonly string[]>>
): string[] {
  return codes.flatMap(code => {
    const related = specOf(code)?.related;
    if (!related) {
      return [];
    }
    const own = probed[code];
    const choice = typeof related.code === 'string' ? null : related.code.field;
    const unknownChoice = choice !== null && own && !own.includes(choice) ? [`${code}.${choice}`] : [];
    const unknownKeys = relatedCodes(related).flatMap(item => {
      const known = probed[item];
      return known && !known.includes(related.key) ? [`${code} → ${item}.${related.key}`] : [];
    });
    return [...unknownChoice, ...unknownKeys];
  });
}

// 挂接汇总的父要素：两个字段（用地有叫法），挂接的登记由测试给出
const parent = (related: RelatedSpec): DetailSpec => ({
  title: [],
  category: [],
  fields: [{ field: 'land', label: '用地' }, { field: 'name' }],
  related
});

// 测试的过滤登记：单值的状态、多值的标签、数值分档的人数
const registrationsOf: FilterRegistrationsOf = () => [STATUS_FIELD, TAG_FIELD, STAFF_FIELD];

// 只有一个字段、警示条登记在它上面
const alertOn = (field: string): DetailSpec => ({
  title: [],
  category: [],
  fields: [{ field }],
  alert: { field, values: ['甲'] }
});

describe('detailSpecOf', () => {
  it('没登记的资源为 null', () => {
    expect(detailSpecOf('bgdc_dltb')).toBeNull();
  });

  it('每个登记自洽：字段名小写、不重复，隐藏的不在字段里，标题、分类和警示条的字段在字段里，警示条的取值不空不重复，附注字段小写、在隐藏的字段里，数值格式的小数位和单位写对，搜索的字段是写了叫法的字段', () => {
    const problems = detailCodes().flatMap(code => {
      const spec = detailSpecOf(code);
      return spec ? problemsOf(code, spec) : [`${code} 没有登记`];
    });

    expect(problems).toStrictEqual([]);
  });

  it('自洽的检查能查出写错的登记', () => {
    const wrong: DetailSpec = {
      title: ['name'],
      category: [],
      fields: [{ field: 'Type' }, { field: 'farea' }, { field: 'farea' }],
      hidden: ['farea', 'CC']
    };

    expect(problemsOf('test_wrong', wrong)).toStrictEqual([
      'test_wrong.Type 不是小写',
      'test_wrong.farea 重复',
      'test_wrong.farea 既列出又隐藏',
      'test_wrong.CC 不是小写',
      'test_wrong.name 是标题或分类字段，不在字段里'
    ]);
  });

  it('自洽的检查能查出写错的警示条', () => {
    const repeated: DetailSpec = {
      title: [],
      category: [],
      fields: [{ field: 'name' }],
      alert: { field: 'state', values: ['停用', '停用'] }
    };
    const empty: DetailSpec = { ...repeated, fields: [{ field: 'state' }], alert: { field: 'state', values: [] } };

    expect(problemsOf('test_wrong', repeated)).toStrictEqual([
      'test_wrong.state 是警示条的字段，不在字段里',
      'test_wrong 警示条的取值重复'
    ]);
    expect(problemsOf('test_wrong', empty)).toStrictEqual(['test_wrong 警示条没有取值']);
  });

  it('自洽的检查能查出写错的附注', () => {
    const wrong: DetailSpec = {
      title: [],
      category: [],
      fields: [
        { field: 'jcrq', format: { kind: 'area' }, note: { field: 'Jcnx' } },
        { field: 'opened', note: { field: 'age' } }
      ],
      hidden: ['jcnx', 'age']
    };

    expect(problemsOf('test_wrong', wrong)).toStrictEqual([
      'test_wrong.jcrq 的附注 Jcnx 不是小写',
      'test_wrong.jcrq 的附注 Jcnx 不在隐藏的字段里',
      'test_wrong.jcrq 有格式又有附注'
    ]);
  });

  it('自洽的检查能查出写错的数值和百分比格式', () => {
    const wrong: DetailSpec = {
      title: [],
      category: [],
      fields: [
        { field: 'floors', format: { kind: 'number', unit: '' } },
        { field: 'depth', format: { kind: 'number', unit: ' 米', digits: 1.5 } },
        { field: 'share', format: { kind: 'percent', digits: 21 } },
        { field: 'ratio', format: { kind: 'percent', digits: -1 } },
        { field: 'area', format: { kind: 'area' } },
        { field: 'height', format: { kind: 'number', unit: '米', digits: 0 } }
      ]
    };

    expect(problemsOf('test_wrong', wrong)).toStrictEqual([
      'test_wrong.floors 的单位""为空或前后有空白',
      'test_wrong.depth 的小数位 1.5 不是 0 到 20 的整数',
      'test_wrong.depth 的单位" 米"为空或前后有空白',
      'test_wrong.share 的小数位 21 不是 0 到 20 的整数',
      'test_wrong.ratio 的小数位 -1 不是 0 到 20 的整数'
    ]);
  });

  // 真实登记里还没有挂接汇总时，上面的用例跑不到这几条
  it('自洽的检查能查出写错的挂接汇总', () => {
    const child: DetailSpec = { title: [], category: [], fields: [{ field: 'size' }, { field: 'power' }] };
    const specOf: DetailSpecOf = code => (code === 'test_child' ? child : null);
    const linked: RelatedSpec = {
      code: 'test_child',
      key: 'parent_guid',
      after: 'land',
      rows: [
        { kind: 'count', label: '数量', unit: '个' },
        { kind: 'sum', label: '合计功率', field: 'power', format: { kind: 'number', unit: '千瓦', digits: 1 } },
        { kind: 'ratio', label: '占地比例', field: 'size', of: 'land', digits: 1 }
      ]
    };
    const wrong = parent({
      code: 'test_child',
      key: 'Parent_guid',
      after: 'remark',
      rows: [
        { kind: 'count', label: '用地', unit: ' 个' },
        { kind: 'sum', label: '合计', field: 'height', format: { kind: 'percent', digits: 21 } },
        { kind: 'ratio', label: '合计', field: 'size', of: 'area', digits: -1 },
        { kind: 'count', label: ' ', unit: '个' }
      ]
    });

    expect(relatedProblems('test_parent', parent(linked), specOf)).toStrictEqual([]);
    expect(relatedProblems('test_parent', wrong, specOf)).toStrictEqual([
      'test_parent 挂接的 test_child：挂接的字段 Parent_guid 不是小写的属性名',
      'test_parent 挂接的 test_child：插在 remark 后面，它不在字段里',
      'test_parent 挂接的 test_child.用地 的叫法重复',
      'test_parent 挂接的 test_child.用地 的单位" 个"为空或前后有空白',
      'test_parent 挂接的 test_child.合计：height 不在挂接资源 test_child 的字段里',
      'test_parent 挂接的 test_child.合计 的小数位 21 不是 0 到 20 的整数',
      'test_parent 挂接的 test_child.合计 的叫法重复',
      'test_parent 挂接的 test_child.合计：分母 area 不在字段里',
      'test_parent 挂接的 test_child.合计 的小数位 -1 不是 0 到 20 的整数',
      'test_parent 挂接的 test_child：有一行没有叫法'
    ]);
    const unregistered = parent({ ...linked, code: 'test_none', rows: [] });
    expect(relatedProblems('test_parent', unregistered, specOf)).toStrictEqual([
      'test_parent 挂接的 test_none：没有汇总的行',
      'test_parent 挂接的 test_none：挂接的资源 test_none 没有登记详情字段'
    ]);
  });

  it('按字段选挂接资源时，检查选资源的字段、前缀和每一个挂接的资源', () => {
    const child: DetailSpec = { title: [], category: [], fields: [{ field: 'size' }] };
    const specOf: DetailSpecOf = code => (code === 'test_child' ? child : null);
    const rows: RelatedSpec['rows'] = [{ kind: 'sum', label: '合计', field: 'size', format: { kind: 'number', unit: '个' } }];
    const chosen = (field: string, codes: { prefix: string; code: string }[]) =>
      parent({ code: { field, codes }, key: 'parent_guid', after: 'land', rows });

    const fine = chosen('city', [
      { prefix: '32', code: 'test_child' },
      { prefix: '33', code: 'test_child' }
    ]);
    expect(relatedProblems('test_parent', fine, specOf)).toStrictEqual([]);
    const wrong = chosen('City', [
      { prefix: '32', code: 'test_child' },
      { prefix: '32', code: 'test_other' }
    ]);
    expect(relatedProblems('test_parent', wrong, specOf)).toStrictEqual([
      'test_parent 挂接的 test_child、test_other：选资源的字段 City 不是小写的属性名',
      'test_parent 挂接的 test_child、test_other：前缀为空、前后有空白或重复',
      'test_parent 挂接的 test_child、test_other：挂接的资源 test_other 没有登记详情字段'
    ]);
    expect(relatedProblems('test_parent', chosen('city', []), specOf)).toStrictEqual([
      'test_parent 挂接的 ：按字段选资源，但没有资源'
    ]);
  });

  // 警示条、过滤、置灰用同一组取值：属性能过滤时，警示条的取值都要是过滤字段的取值（属性到过滤字段的查法同叠加项），
  // 字段不是多值字段、数值分档
  it('警示条的字段能过滤时，取值都在过滤字段的取值里，字段是单值的取值字段', () => {
    const problems = detailCodes().flatMap(code => {
      const spec = required(detailSpecOf(code), `${code} 的登记`);
      if (!spec.alert) {
        return [];
      }
      const fieldId = overlayFieldOf(code, spec.alert.field);
      const field = filterFieldsOf(code).find(({ id }) => id === fieldId);
      return alertFilterProblems(code, spec, field).concat(alertFieldProblems(code, spec));
    });

    expect(problems).toStrictEqual([]);
  });

  it('和过滤字段对照的检查能查出登记在多值字段、数值分档上的警示条；单值字段、不能过滤的属性不报', () => {
    expect(alertFieldProblems('test_wrong', alertOn('tags'), registrationsOf)).toStrictEqual([
      'test_wrong.tags：警示条只认整个取值，不能登记在多值字段上'
    ]);
    expect(alertFieldProblems('test_wrong', alertOn('staff'), registrationsOf)).toStrictEqual([
      'test_wrong.staff：警示条只认字符串，不能登记在数值分档的字段上'
    ]);
    expect(alertFieldProblems('test_wrong', alertOn('state'), registrationsOf)).toStrictEqual([]);
    expect(alertFieldProblems('test_wrong', alertOn('name'), registrationsOf)).toStrictEqual([]);
  });

  it('按数值分档配色的属性上也不能登记警示条（分类字段按档过滤，和原值对不上）；只是别的专题分档的属性不报', () => {
    expect(alertFieldProblems(RANGED_CODE, alertOn('score'), registrationsOf, RANGED_STYLE)).toStrictEqual([
      `${RANGED_CODE}.score：警示条只认字符串，不能登记在数值分档的字段上`
    ]);
    expect(alertFieldProblems(RANGED_CODE, alertOn('depth'), registrationsOf, RANGED_STYLE)).toStrictEqual([]);
  });

  it('和过滤字段对照的检查能查出不在里面的取值；属性不能过滤时不查', () => {
    const spec: DetailSpec = {
      title: [],
      category: [],
      fields: [{ field: 'state' }],
      alert: { field: 'state', values: ['注销', '停业'] }
    };
    const field = registeredFilterField(STATUS_FIELD);

    expect(alertFilterProblems('test_status', spec, field)).toStrictEqual([
      'test_status：警示条的取值 停业 不在过滤字段里'
    ]);
    expect(alertFilterProblems('test_status', spec, undefined)).toStrictEqual([]);
  });

  it('产业面、产业点登记的字段和隐藏的字段都是探查到的属性', () => {
    const unknown = Object.entries(PROBED).flatMap(([code, probed]) => {
      const spec = required(detailSpecOf(code), `${code} 的登记`);
      const fields = [...spec.fields.map(({ field }) => field), ...(spec.hidden ?? [])];
      return fields.filter(field => !probed.includes(field)).map(field => `${code}.${field}`);
    });

    expect(unknown).toStrictEqual([]);
  });

  it('挂接汇总的挂接字段是挂接的资源探查到的属性（挂接的资源在 PROBED 里时）', () => {
    expect(unprobedRelatedKeys(detailCodes(), detailSpecOf, PROBED)).toStrictEqual([]);
  });

  it('自检：挂接字段不是挂接的资源探查到的属性时查得出，挂接的资源没探查过时不查', () => {
    const linked = parent({
      code: 'test_child',
      key: 'parent_gid',
      after: 'land',
      rows: [{ kind: 'count', label: '数量', unit: '个' }]
    });
    const specOf: DetailSpecOf = code => (code === 'test_parent' ? linked : null);
    const codes = ['test_parent', 'test_child'];

    expect(unprobedRelatedKeys(codes, specOf, { test_child: ['guid', 'parent_guid'] })).toStrictEqual([
      'test_parent → test_child.parent_gid'
    ]);
    expect(unprobedRelatedKeys(codes, specOf, { test_child: ['guid', 'parent_gid'] })).toStrictEqual([]);
    expect(unprobedRelatedKeys(codes, specOf, {})).toStrictEqual([]);

    const chosen = parent({
      code: { field: 'city', codes: [{ prefix: '32', code: 'test_child' }] },
      key: 'parent_guid',
      after: 'land',
      rows: [{ kind: 'count', label: '数量', unit: '个' }]
    });
    const chosenOf: DetailSpecOf = code => (code === 'test_parent' ? chosen : null);
    expect(unprobedRelatedKeys(codes, chosenOf, { test_parent: ['guid'], test_child: ['guid'] })).toStrictEqual([
      'test_parent.city',
      'test_parent → test_child.parent_guid'
    ]);
  });
});
