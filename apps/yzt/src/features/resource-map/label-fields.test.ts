// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { detailCodes, detailSpecOf } from './detail-fields';
import { CLASS_FIELD, filterFieldsOf } from './filter-fields';
import { labeledCodes, labelFieldsOf } from './label-fields';
import { resourceStyle } from './style-registry';

// 一个属性在某处的叫法
interface Naming {
  readonly property: string;
  readonly label: string;
  readonly where: string;
}

// 资源各处对属性的叫法：标注、详情（写了叫法的）、过滤的登记字段，登记了专题的资源再加上分类字段和各专题（按规则的属性，
// 专题的名称就是这个属性的叫法）；没登记专题的分类字段叫"分类""地类"，不是属性的叫法
function namingsOf(code: string): Naming[] {
  const style = resourceStyle(code);
  const labels = labelFieldsOf(code).map(({ field, name }) => ({ property: field, label: name, where: '标注' }));
  const details = (detailSpecOf(code)?.fields ?? []).flatMap(({ field, label }) =>
    label === undefined ? [] : [{ property: field, label, where: '详情' }]
  );
  const filters = filterFieldsOf(code).flatMap(({ id, label }) => {
    if (id !== CLASS_FIELD) {
      return [{ property: id, label, where: '过滤' }];
    }
    const rule = style.color;
    return style.themes && rule?.kind === 'values' ? [{ property: rule.property, label, where: '过滤' }] : [];
  });
  const themes = (style.themes?.others ?? []).flatMap(({ label, color }) =>
    color.kind === 'values' ? [{ property: color.property, label, where: '专题' }] : []
  );
  return [...labels, ...details, ...filters, ...themes];
}

describe('labelFieldsOf', () => {
  it('学校的 type 叫"办学类型"，和过滤里一样，不和分类的"分类"混（用户 2026-11-24）', () => {
    for (const code of ['csxhjctb_xxa', 'csxhjctb_xxp']) {
      expect(labelFieldsOf(code).find(({ field }) => field === 'type')?.name).toBe('办学类型');
    }
  });

  it('同一个属性在标注、详情、过滤和专题里叫法一致（登记了专题的资源，分类字段按基本专题规则的属性比）', () => {
    const codes = [...new Set([...labeledCodes(), ...detailCodes()])];
    const mismatches = codes.flatMap(code => {
      const namings = namingsOf(code);
      return namings.flatMap((a, index) =>
        namings
          .slice(index + 1)
          .filter(b => b.property === a.property && b.label !== a.label)
          .map(b => `${code}.${a.property}：${a.where}叫${a.label}，${b.where}叫${b.label}`)
      );
    });
    expect(mismatches).toStrictEqual([]);
  });
});
