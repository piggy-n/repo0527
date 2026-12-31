// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import type { LayerRun } from './composables/useQueryResults';
import {
  type CustomRegionScope,
  deriveCustomRegionScope,
  regionSelectionLevelOf,
  resolveCustomRegionXzqdm,
  snapshotScopeKeyOf,
  toggleAllCustomCities,
  toggleAllCustomDistricts,
  toggleCustomRegionCode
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
    summary: {
      scope: { option: request.kind === 'attribute' ? 'region' : 'rectangle', text: scopeText },
      match: 'AND',
      clauses: []
    }
  };
}

describe('stat-region 自定义统计行政区划快照推导与同级多选', () => {
  it('全省快照为两级可选；市级快照仅本市区县单列；末级区县与空间范围锁定', () => {
    const provinceRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' });
    const provinceScope = asSelectable(deriveCustomRegionScope(provinceRun, LOCAL_REGION_CATALOG));
    expect(provinceScope.baseCode).toBe('320000');
    expect(provinceScope.levelMode).toBe('two-level');
    expect(provinceScope.options).toHaveLength(LOCAL_REGION_CATALOG.cities.length);
    expect(provinceScope.cityCodes.has('320100')).toBe(true);
    expect(provinceScope.districtCodes.has('320102')).toBe(true);
    expect(provinceScope.codeToName.get('320100')).toBe('南京市');
    expect(provinceScope.codeToName.get('320102')).toBe('玄武区');

    const nanjingRun = makeRun(
      { kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320100', conditions: '' },
      '南京市'
    );
    const nanjingScope = asSelectable(deriveCustomRegionScope(nanjingRun, LOCAL_REGION_CATALOG));
    expect(nanjingScope.baseCode).toBe('320100');
    expect(nanjingScope.levelMode).toBe('district-only');
    expect(nanjingScope.allowedCodes.has('320100')).toBe(false);
    expect(nanjingScope.allowedCodes.has('320102')).toBe(true);
    expect(nanjingScope.allowedCodes.has('320205')).toBe(false);

    const leafRun = makeRun(
      { kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320102', conditions: '' },
      '南京市 / 玄武区'
    );
    expect(deriveCustomRegionScope(leafRun, LOCAL_REGION_CATALOG)).toMatchObject({
      kind: 'locked',
      reason: 'leaf',
      label: '南京市 / 玄武区'
    });

    const boxRun = makeRun(
      {
        kind: 'geometry',
        layerCode: 'bgdc_dltb_2022',
        geometry: '{"type":"Polygon","coordinates":[]}',
        bounds: [0, 0, 1, 1],
        conditions: ''
      },
      '框选区域'
    );
    expect(deriveCustomRegionScope(boxRun, LOCAL_REGION_CATALOG)).toMatchObject({
      kind: 'locked',
      reason: 'spatial',
      label: '框选区域'
    });
  });

  it('严格禁止跨级混选：保留与首个合法代码同层级的区划，支持无上限跨市同级多选', () => {
    const provinceRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' });
    const provinceScope = deriveCustomRegionScope(provinceRun, LOCAL_REGION_CATALOG);

    // 单独勾选南京市：直接透传市级单码 320100，不联动区县
    expect(resolveCustomRegionXzqdm(provinceScope, ['320100'])).toStrictEqual({
      xzqdm: '320100',
      narrowed: true,
      selectedCodes: ['320100'],
      level: 'city'
    });

    // 混传南京市 + 玄武区 + 苏州市：自动剔除跨级的玄武区，仅保留同级设区市
    expect(resolveCustomRegionXzqdm(provinceScope, ['320100', '320102', '320500', '320100'])).toStrictEqual({
      xzqdm: '320100,320500',
      narrowed: true,
      selectedCodes: ['320100', '320500'],
      level: 'city'
    });

    // 跨市选择 12 个同级区县（混入市级会被过滤）：放开数量上限，全部逗号拼接透传
    const twelve = [
      ...LOCAL_REGION_CATALOG.districtsOf('320100')
        .slice(0, 6)
        .map(item => item.code),
      ...LOCAL_REGION_CATALOG.districtsOf('320200')
        .slice(0, 6)
        .map(item => item.code)
    ];
    expect(resolveCustomRegionXzqdm(provinceScope, [...twelve, '320500'])).toStrictEqual({
      xzqdm: twelve.join(','),
      narrowed: true,
      selectedCodes: twelve,
      level: 'district'
    });

    // 空选回落全省基准码
    expect(resolveCustomRegionXzqdm(provinceScope, [])).toStrictEqual({
      xzqdm: '320000',
      narrowed: false,
      selectedCodes: [],
      level: null
    });
  });

  it('单节点勾选、市级全选与区县全选均遵守同级互斥且父子不联动', () => {
    const provinceRun = makeRun({ kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: '' });
    const scope = asSelectable(deriveCustomRegionScope(provinceRun, LOCAL_REGION_CATALOG));

    // 勾选南京市仅选中 320100 本身，再尝试勾选玄武区被同级互斥拦下
    const afterCity = toggleCustomRegionCode(scope, [], '320100');
    expect(afterCity).toStrictEqual(['320100']);
    expect(regionSelectionLevelOf(scope, afterCity)).toBe('city');
    expect(toggleCustomRegionCode(scope, afterCity, '320102')).toBe(afterCity);
    expect(toggleAllCustomDistricts(scope, afterCity, '320100')).toBe(afterCity);

    // 设区市列全选与取消全选：勾选 13 市，不勾选任何区县
    const allCities = toggleAllCustomCities(scope, afterCity);
    expect(allCities).toHaveLength(LOCAL_REGION_CATALOG.cities.length);
    expect(allCities.every(code => scope.cityCodes.has(code))).toBe(true);
    expect(toggleAllCustomCities(scope, allCities)).toStrictEqual([]);

    // 切换到区县级：全选南京市区县后可跨市继续勾选苏州姑苏区，再取消全选南京时保留姑苏区
    const allNanjingDistricts = toggleAllCustomDistricts(scope, [], '320100');
    expect(allNanjingDistricts).toHaveLength(LOCAL_REGION_CATALOG.districtsOf('320100').length);
    expect(toggleAllCustomCities(scope, allNanjingDistricts)).toBe(allNanjingDistricts);
    expect(toggleCustomRegionCode(scope, allNanjingDistricts, '320500')).toBe(allNanjingDistricts);

    const withGusu = toggleCustomRegionCode(scope, allNanjingDistricts, '320508');
    expect(withGusu).toContain('320508');
    const afterUncheckNanjing = toggleAllCustomDistricts(scope, withGusu, '320100');
    expect(afterUncheckNanjing).toStrictEqual(['320508']);

    // 传入搜索过滤子集 targetCodes 时，全选/取消全选仅作用于可见子集，保留筛选外已选项
    const afterFilteredCities = toggleAllCustomCities(scope, ['320100'], ['320500']);
    expect(afterFilteredCities).toStrictEqual(['320100', '320500']);
    expect(toggleAllCustomCities(scope, afterFilteredCities, ['320500'])).toStrictEqual(['320100']);
    expect(toggleAllCustomCities(scope, ['320100'], [])).toStrictEqual(['320100']);

    const afterFilteredDistricts = toggleAllCustomDistricts(scope, ['320102'], '320100', ['320104']);
    expect(afterFilteredDistricts).toStrictEqual(['320102', '320104']);
    expect(toggleAllCustomDistricts(scope, afterFilteredDistricts, '320100', ['320104'])).toStrictEqual(['320102']);
    expect(toggleAllCustomDistricts(scope, ['320102'], '320100', [])).toStrictEqual(['320102']);
  });

  it('市级快照下过滤越界区县码并支持单列全选/取消全选；空选回落市级基准码', () => {
    const nanjingRun = makeRun(
      { kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320100', conditions: '' },
      '南京市'
    );
    const nanjingScope = asSelectable(deriveCustomRegionScope(nanjingRun, LOCAL_REGION_CATALOG));

    expect(resolveCustomRegionXzqdm(nanjingScope, ['320102', '320205'])).toStrictEqual({
      xzqdm: '320102',
      narrowed: true,
      selectedCodes: ['320102'],
      level: 'district'
    });

    const allDistricts = toggleAllCustomDistricts(nanjingScope, ['320102']);
    expect(allDistricts).toHaveLength(LOCAL_REGION_CATALOG.districtsOf('320100').length);
    expect(toggleAllCustomDistricts(nanjingScope, allDistricts)).toStrictEqual([]);

    expect(resolveCustomRegionXzqdm(nanjingScope, [])).toStrictEqual({
      xzqdm: '320100',
      narrowed: false,
      selectedCodes: [],
      level: null
    });
  });

  it('snapshotScopeKeyOf 区分属性区划、空间几何与 shp 文件快照', () => {
    expect(snapshotScopeKeyOf({ kind: 'attribute', layerCode: 'a', xzqdm: '320100', conditions: '' })).toBe(
      'attr:320100'
    );
    expect(
      snapshotScopeKeyOf({
        kind: 'geometry',
        layerCode: 'a',
        geometry: '{"type":"Polygon"}',
        bounds: [0, 0, 1, 1],
        conditions: ''
      })
    ).toBe('geom:{"type":"Polygon"}');
    expect(
      snapshotScopeKeyOf({ kind: 'shp', layerCode: 'a', file: new File([], 'a.shp'), fileId: 3, conditions: '' })
    ).toBe('shp:3');
  });
});
