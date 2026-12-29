// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import type { LayerRun } from './composables/useQueryResults';
import {
  type CustomRegionScope,
  deriveCustomRegionScope,
  resolveCustomRegionXzqdm,
  snapshotScopeKeyOf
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
  it('全省快照允许独立选全部市与区县；市级快照仅允许本市区县；末级区县与空间范围锁定', () => {
    const provinceRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' });
    const provinceScope = asSelectable(deriveCustomRegionScope(provinceRun, LOCAL_REGION_CATALOG));
    expect(provinceScope.baseCode).toBe('320000');
    expect(provinceScope.options).toHaveLength(LOCAL_REGION_CATALOG.cities.length);
    // 市级代码与区县代码均允许独立勾选
    expect(provinceScope.allowedCodes.has('320100')).toBe(true);
    expect(provinceScope.allowedCodes.has('320500')).toBe(true);
    expect(provinceScope.allowedCodes.has('320102')).toBe(true);
    expect(provinceScope.allowedCodes.has('320205')).toBe(true);

    const nanjingRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320100', conditions: '' }, '南京市');
    const nanjingScope = asSelectable(deriveCustomRegionScope(nanjingRun, LOCAL_REGION_CATALOG));
    expect(nanjingScope.baseCode).toBe('320100');
    expect(nanjingScope.allowedCodes.has('320100')).toBe(false);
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

  it('支持独立单选市、多选市、混选市区与超 9 项多选直接逗号拼接透传，不强制折叠或截断', () => {
    const provinceRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' });
    const provinceScope = deriveCustomRegionScope(provinceRun, LOCAL_REGION_CATALOG);

    // 单独勾选南京市：直接透传市级单码 320100
    expect(resolveCustomRegionXzqdm(provinceScope, ['320100'])).toStrictEqual({
      xzqdm: '320100',
      narrowed: true,
      selectedCodes: ['320100']
    });

    // 混选南京市 + 玄武区 + 苏州市：去重并按原顺序逗号透传
    expect(resolveCustomRegionXzqdm(provinceScope, ['320100', '320102', '320500', '320100'])).toStrictEqual({
      xzqdm: '320100,320102,320500',
      narrowed: true,
      selectedCodes: ['320100', '320102', '320500']
    });

    // 跨市选择 12 个区县：放开数量上限，全部逗号拼接透传
    const twelve = [
      ...LOCAL_REGION_CATALOG.districtsOf('320100')
        .slice(0, 6)
        .map(item => item.code),
      ...LOCAL_REGION_CATALOG.districtsOf('320200')
        .slice(0, 6)
        .map(item => item.code)
    ];
    expect(resolveCustomRegionXzqdm(provinceScope, twelve)).toStrictEqual({
      xzqdm: twelve.join(','),
      narrowed: true,
      selectedCodes: twelve
    });

    // 空选回落全省基准码
    expect(resolveCustomRegionXzqdm(provinceScope, [])).toStrictEqual({
      xzqdm: '320000',
      narrowed: false,
      selectedCodes: []
    });
  });

  it('市级快照下过滤越界区县码；空选回落市级基准码', () => {
    const nanjingRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320100', conditions: '' }, '南京市');
    const nanjingScope = deriveCustomRegionScope(nanjingRun, LOCAL_REGION_CATALOG);

    // 无锡锡山区 320205 越界被自动剔除
    expect(resolveCustomRegionXzqdm(nanjingScope, ['320102', '320205'])).toStrictEqual({
      xzqdm: '320102',
      narrowed: true,
      selectedCodes: ['320102']
    });

    expect(resolveCustomRegionXzqdm(nanjingScope, [])).toStrictEqual({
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
});
