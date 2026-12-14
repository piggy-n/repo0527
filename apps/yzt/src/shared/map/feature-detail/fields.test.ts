// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { FeatureField } from './api';
import { canShowAllFields, detailRowsOf, detailTitleOf, hasImportantFields, isEmptyValue } from './fields';

describe('shared/map/feature-detail/fields', () => {
  it('空值口径：null、空串、-9999 和 -999 算没有值，0 和 "-" 有值', () => {
    expect(isEmptyValue(null)).toBe(true);
    expect(isEmptyValue(undefined)).toBe(true);
    expect(isEmptyValue('')).toBe(true);
    expect(isEmptyValue(-9999)).toBe(true);
    expect(isEmptyValue('-9999')).toBe(true);
    expect(isEmptyValue(-999)).toBe(true);
    expect(isEmptyValue('-999')).toBe(true);
    expect(isEmptyValue(0)).toBe(false);
    expect(isEmptyValue('-')).toBe(false);
  });

  it('有重要字段时默认只列重要字段，展开全部后列出全部非系统字段；名称优先后端，其次三调表，无则为 null', () => {
    const fields: readonly FeatureField[] = [
      { code: 'dlmc', name: '地类名称', important: true },
      { code: 'bsm', name: null, important: false },
      { code: 'custom_code', name: null, important: false },
      { code: 'guid', name: null, important: false }
    ];
    const props = { dlmc: '旱地', bsm: '320100', custom_code: -9999, guid: 'a'.repeat(32) };

    expect(hasImportantFields(fields)).toBe(true);
    expect(canShowAllFields(fields)).toBe(true);
    expect(detailRowsOf(props, fields, false)).toStrictEqual([{ key: 'dlmc', label: '地类名称', value: '旱地' }]);
    expect(detailRowsOf(props, fields, true)).toStrictEqual([
      { key: 'dlmc', label: '地类名称', value: '旱地' },
      { key: 'bsm', label: '标识码', value: '320100' },
      { key: 'custom_code', label: null, value: null }
    ]);
  });

  it('没有重要字段时直接列出全部且不提供展开切换', () => {
    const fields: readonly FeatureField[] = [
      { code: 'name', name: '学校名称', important: false },
      { code: 'iftc', name: null, important: false }
    ];
    expect(hasImportantFields(fields)).toBe(false);
    expect(canShowAllFields(fields)).toBe(false);
    expect(detailRowsOf({ name: '琅琊路小学', iftc: '-9999' }, fields, false)).toStrictEqual([
      { key: 'name', label: '学校名称', value: '琅琊路小学' },
      { key: 'iftc', label: null, value: null }
    ]);
  });

  it('标题按资源前缀取常见名称字段，缺值时回退资源名称', () => {
    expect(detailTitleOf('bgdc_dltb', { dlmc: '水田' }, '地类图斑')).toBe('水田');
    expect(detailTitleOf('csxhjctb_xxa', { name: -9999, ccn: '中小学' }, '学校面层')).toBe('中小学');
    expect(detailTitleOf('bgdc_czcdyd', { czcmc: '马桥居委会' }, '城镇村等用地')).toBe('马桥居委会');
    expect(detailTitleOf('other', {}, '自定义图层')).toBe('自定义图层');
  });
});
