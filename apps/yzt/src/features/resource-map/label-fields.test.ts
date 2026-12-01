// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { detailCodes, detailSpecOf } from './detail-fields';
import { CLASS_FIELD, filterFieldsOf } from './filter-fields';
import { labeledCodes, labelFieldsOf } from './label-fields';

describe('labelFieldsOf', () => {
  it('学校的 type 叫"办学类型"，和过滤里一样，不和分类的"分类"混（用户 2026-11-24）', () => {
    for (const code of ['csxhjctb_xxa', 'csxhjctb_xxp']) {
      expect(labelFieldsOf(code).find(({ field }) => field === 'type')?.name).toBe('办学类型');
    }
  });

  it('同一个属性在标注和过滤里叫法一致', () => {
    const mismatches = labeledCodes().flatMap(code =>
      filterFieldsOf(code)
        .filter(({ id }) => id !== CLASS_FIELD)
        .flatMap(({ id, label }) => {
          const option = labelFieldsOf(code).find(({ field }) => field === id);
          return option && option.name !== label ? [`${code}.${id}：标注叫${option.name}，过滤叫${label}`] : [];
        })
    );
    expect(mismatches).toStrictEqual([]);
  });

  it('同一个属性在详情和标注、过滤里叫法一致', () => {
    const mismatches: string[] = [];
    for (const code of detailCodes()) {
      for (const { field, label } of detailSpecOf(code)?.fields ?? []) {
        if (label === undefined) {
          continue;
        }
        const named = labelFieldsOf(code).find(option => option.field === field);
        if (named && named.name !== label) {
          mismatches.push(`${code}.${field}：详情叫${label}，标注叫${named.name}`);
        }
        const filtered = filterFieldsOf(code).find(({ id }) => id === field);
        if (filtered && filtered.label !== label) {
          mismatches.push(`${code}.${field}：详情叫${label}，过滤叫${filtered.label}`);
        }
      }
    }
    expect(mismatches).toStrictEqual([]);
  });
});
