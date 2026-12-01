// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { detailCodes, detailSpecOf, type DetailSpec } from './detail-fields';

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
      hidden: ['farea']
    };

    expect(problemsOf('test_wrong', wrong)).toStrictEqual([
      'test_wrong.Type 不是小写',
      'test_wrong.farea 重复',
      'test_wrong.farea 既列出又隐藏',
      'test_wrong.name 是标题或分类字段，不在字段里'
    ]);
  });
});
