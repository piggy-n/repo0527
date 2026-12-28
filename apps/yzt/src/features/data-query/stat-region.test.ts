// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import type { LayerRun } from './composables/useQueryResults';
import {
  type CustomRegionScope,
  deriveCustomRegionScope,
  MAX_CUSTOM_REGION_COUNT,
  resolveCustomRegionXzqdm,
  snapshotScopeKeyOf,
  validateCustomRegionSelection
} from './stat-region';

function asSelectable(scope: CustomRegionScope) {
  if (scope.kind !== 'selectable') {
    throw new Error(`期望 selectable，实际为 ${scope.kind}`);
  }
  return scope;
}

function makeRun(request: LayerRun['request'], scopeText = '江苏省'): LayerRun {
  return {
    key: 'bgdc_dltb_2022',
    code: 'bgdc_dltb',
    year: 2022,
    resourceName: '地类图斑',
    source: 'query',
    label: '地类图斑 2022',
    fileName: '地类图斑-2022',
    shape: 'polygon',
    color: '#13A8A8',
    request,
    summary: { scope: { option: request.kind === 'attribute' ? 'region' : 'rectangle', text: scopeText }, match: 'AND', clauses: [] }
  };
}

describe('stat-region 自定义统计行政区划快照推导', () => {
  it('全省快照可多选全部市/区县；市级快照仅露本市区县；末级区县与空间范围锁定', () => {
    const provinceRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' });
    const provinceScope = asSelectable(deriveCustomRegionScope(provinceRun, LOCAL_REGION_CATALOG));
    expect(provinceScope.baseCode).toBe('320000');
    expect(provinceScope.options).toHaveLength(LOCAL_REGION_CATALOG.cities.length);
    expect(provinceScope.allowedCodes.has('320102')).toBe(true);
    expect(provinceScope.allowedCodes.has('320205')).toBe(true);

    const nanjingRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320100', conditions: '' }, '南京市');
    const nanjingScope = asSelectable(deriveCustomRegionScope(nanjingRun, LOCAL_REGION_CATALOG));
    expect(nanjingScope.baseCode).toBe('320100');
    expect(nanjingScope.allowedCodes.has('320102')).toBe(true);
    expect(nanjingScope.allowedCodes.has('320205')).toBe(false);

    const leafRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320102', conditions: '' }, '南京市 / 玄武区');
    expect(deriveCustomRegionScope(leafRun, LOCAL_REGION_CATALOG)).toMatchObject({
      kind: 'locked',
      reason: 'leaf',
      label: '南京市 / 玄武区'
    });

    const boxRun = makeRun(
      { kind: 'geometry', layerCode: 'bgdc_dltb_2022', geometry: '{"type":"Polygon","coordinates":[]}', bounds: [0, 0, 1, 1], conditions: '' },
      '框选区域'
    );
    expect(deriveCustomRegionScope(boxRun, LOCAL_REGION_CATALOG)).toMatchObject({
      kind: 'locked',
      reason: 'spatial',
      label: '框选区域'
    });
  });

  it('单市全选自动折叠为市级单码；跨市零选支持逗号拼接，超出 9 个区县返回拒绝原因', () => {
    const provinceRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' });
    const provinceScope = deriveCustomRegionScope(provinceRun, LOCAL_REGION_CATALOG);
    const nanjingAll = LOCAL_REGION_CATALOG.districtsOf('320100').map(item => item.code);

    // 南京市 11 个区全选：折叠为市级单码 320100，不受 9 区县长度限制
    expect(resolveCustomRegionXzqdm(provinceScope, nanjingAll, LOCAL_REGION_CATALOG)).toStrictEqual({
      ok: true,
      xzqdm: '320100',
      narrowed: true,
      selectedCodes: nanjingAll
    });

    // 跨市选择 2 个区县：逗号拼接
    expect(resolveCustomRegionXzqdm(provinceScope, ['320102', '320205'], LOCAL_REGION_CATALOG)).toStrictEqual({
      ok: true,
      xzqdm: '320102,320205',
      narrowed: true,
      selectedCodes: ['320102', '320205']
    });

    // 跨市选择超过 9 个区县且无法折叠为单市：返回拒绝提示
    const overLimit = [...nanjingAll.slice(0, MAX_CUSTOM_REGION_COUNT), '320205'];
    expect(resolveCustomRegionXzqdm(provinceScope, overLimit, LOCAL_REGION_CATALOG)).toStrictEqual({
      ok: false,
      reason: `当前最多同时选择 ${MAX_CUSTOM_REGION_COUNT} 个区县`
    });
  });

  it('市级快照下过滤越界区县码；全选本市全部区县回落为市级基准码', () => {
    const nanjingRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320100', conditions: '' }, '南京市');
    const nanjingScope = deriveCustomRegionScope(nanjingRun, LOCAL_REGION_CATALOG);
    const nanjingAll = LOCAL_REGION_CATALOG.districtsOf('320100').map(item => item.code);

    // 无锡锡山区 320205 越界被自动剔除
    expect(resolveCustomRegionXzqdm(nanjingScope, ['320102', '320205'], LOCAL_REGION_CATALOG)).toStrictEqual({
      ok: true,
      xzqdm: '320102',
      narrowed: true,
      selectedCodes: ['320102']
    });

    // 全选本市全部区县：回落为基准码，narrowed 为 false
    expect(resolveCustomRegionXzqdm(nanjingScope, nanjingAll, LOCAL_REGION_CATALOG)).toStrictEqual({
      ok: true,
      xzqdm: '320100',
      narrowed: false,
      selectedCodes: []
    });
  });

  it('snapshotScopeKeyOf 区分属性区划、空间几何与 shp 文件快照', () => {
    expect(snapshotScopeKeyOf({ kind: 'attribute', layerCode: 'a', xzqdm: '320100', conditions: '' })).toBe('attr:320100');
    expect(
      snapshotScopeKeyOf({ kind: 'geometry', layerCode: 'a', geometry: '{"type":"Polygon"}', bounds: [0, 0, 1, 1], conditions: '' })
    ).toBe('geom:{"type":"Polygon"}');
    expect(
      snapshotScopeKeyOf({ kind: 'shp', layerCode: 'a', file: new File([], 'a.shp'), fileId: 3, conditions: '' })
    ).toBe('shp:3');
  });

  it('validateCustomRegionSelection 在级联展开期间放行单市全选与 9 区县以内，拦截跨市超限', () => {
    const provinceRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' });
    const provinceScope = deriveCustomRegionScope(provinceRun, LOCAL_REGION_CATALOG);
    const nanjingAll = LOCAL_REGION_CATALOG.districtsOf('320100').map(item => item.code);

    expect(validateCustomRegionSelection(provinceScope, ['320102', '320104'])).toStrictEqual({
      ok: true,
      selectedCodes: ['320102', '320104']
    });
    expect(validateCustomRegionSelection(provinceScope, nanjingAll)).toStrictEqual({
      ok: true,
      selectedCodes: nanjingAll
    });
    expect(
      validateCustomRegionSelection(provinceScope, [...nanjingAll.slice(0, MAX_CUSTOM_REGION_COUNT), '320205'])
    ).toStrictEqual({
      ok: false,
      reason: `当前最多同时选择 ${MAX_CUSTOM_REGION_COUNT} 个区县`
    });
  });
});
