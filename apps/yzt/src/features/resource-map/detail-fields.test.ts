// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { required } from '@/shared/testing/required';
import { detailCodes, detailSpecOf, type DetailSpec } from './detail-fields';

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
// 企业点是演示的 Mock，没有探查：列 Mock 给出的属性（app/demo/enterprise-data.ts）
const ENTERPRISE_PROPERTIES = [
  'guid',
  'qymc',
  'uscc',
  'hylb',
  'djzt',
  'yzqybq',
  'cbrs',
  'zczb',
  'clrq',
  'cbrs_num',
  'zczb_num',
  'clnx'
];
const PROBED: Readonly<Record<string, readonly string[]>> = {
  csxhjctb_cya: INDUSTRY_PROPERTIES,
  csxhjctb_cyp: INDUSTRY_PROPERTIES,
  csxhjctb_qyjy: ENTERPRISE_PROPERTIES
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
  return problems;
}

describe('detailSpecOf', () => {
  it('没登记的资源为 null', () => {
    expect(detailSpecOf('bgdc_dltb')).toBeNull();
  });

  it('每个登记自洽：字段名小写、不重复，隐藏的不在字段里，标题和分类字段在字段里', () => {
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

  it('产业面、产业点、企业点登记的字段和隐藏的字段都是探查到的属性（企业点是 Mock 给出的）', () => {
    const unknown = Object.entries(PROBED).flatMap(([code, probed]) => {
      const spec = required(detailSpecOf(code), `${code} 的登记`);
      const fields = [...spec.fields.map(({ field }) => field), ...(spec.hidden ?? [])];
      return fields.filter(field => !probed.includes(field)).map(field => `${code}.${field}`);
    });

    expect(unknown).toStrictEqual([]);
  });
});
