// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/shared/http/errors';
import type { StatAggregateResult, StatField, StatIndicator } from './stat-api';
import {
  analyzeRunConditions,
  buildMultiRegionOverview,
  buildStructuredOverview,
  defaultSelectedSeriesCodes,
  filterLanduseByPrimary,
  findLandusePrimary,
  formatAreaSmart,
  formatCustomChartTitle,
  formatIndicatorOptionLabel,
  formatMeasure,
  formatMultiRegionScopeLabel,
  formatOverviewPngTitle,
  formatStatRatio,
  isMissingAreaError,
  isMultiRegionResult,
  landusePrimaryOf,
  normalizeStatItems,
  normalizeStatSeries,
  orderOverviewFields,
  pickDefaultDimension,
  pickDefaultIndicator,
  pickOverviewIndicator,
  rollupLandusePrimary,
  sanitizeMethodsForIndicator,
  statSeriesPresetsOf,
  summarizeDisplayItems,
  toAllDisplayItems,
  toggleStatMethods
} from './stat-model';

const SAMPLE_FIELDS: readonly StatField[] = [
  { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', selectable: false, dict: null },
  { code: 'BSM', name: '标识码', fieldType: 'Char', selectable: true, dict: null },
  { code: 'QSXZ', name: '权属性质', fieldType: 'Char', selectable: true, dict: 'd_qsxz' },
  { code: 'DLBM', name: '地类编码', fieldType: 'Char', selectable: true, dict: 'd_dlbm' },
  { code: 'GDPDJB', name: '耕地坡度级别', fieldType: 'Char', selectable: true, dict: 'd_gdpd' }
];

const SAMPLE_RESULT: StatAggregateResult = {
  layerCode: 'bgdc_dltb_2025',
  property: 'BGDC_DLTB',
  year: 2025,
  xzqdm: '320000',
  dimension: 'QSXZ',
  dimensionName: '权属性质',
  indicator: 'TBMJ',
  indicatorName: '图斑面积',
  unit: '公顷',
  categoryCount: 3,
  totalCount: 1000,
  totalSum: 25_000,
  avgPerCategory: 8333.33,
  maxName: '集体土地所有权',
  maxSum: 20_000,
  maxRatio: 80,
  minName: '其它农民集体经济组织',
  minSum: 2,
  minRatio: 0.01,
  overview: '概况',
  items: [
    { code: '30', name: '集体土地所有权', count: 800, sum: 20_000, avg: 25, ratio: 80 },
    { code: '10', name: '国有土地所有权', count: 100, sum: 4998, avg: 49.98, ratio: 19.99 },
    { code: '34', name: '其它农民集体经济组织', count: 100, sum: 2, avg: 0.02, ratio: 0.01 }
  ]
};

describe('stat-model 纯函数逻辑', () => {
  it('地类二级类补齐 A/K 名称并归并为实际非空的一级类，按面积降序', () => {
    const raw = [
      { code: '0101', name: '水田', count: 10, sum: 300, avg: 30, ratio: 30 },
      { code: '0102', name: '水浇地', count: 20, sum: 200, avg: 10, ratio: 20 },
      { code: '1104A', name: '1104A', count: 5, sum: 400, avg: 80, ratio: 40 },
      { code: '1105', name: '沿海滩涂', count: 1, sum: 100, avg: 100, ratio: 10 }
    ];
    const enriched = normalizeStatItems(raw, true);
    expect(enriched[2]?.name).toBe('养殖坑塘');

    const withBlank = normalizeStatItems([{ code: '', name: '（空）', count: 12, sum: 100, avg: 8.33, ratio: 50 }], false);
    expect(withBlank[0]?.name).toBe('未分类');

    const rolled = rollupLandusePrimary(
      [...enriched, { code: '9999', name: '未知编码', count: 2, sum: 50, avg: 25, ratio: 5 }],
      1050,
      38
    );
    expect(rolled.map(item => [item.code, item.name, item.sum, item.count])).toStrictEqual([
      ['01', '耕地', 500, 30],
      ['11', '水域及水利设施用地', 400, 5],
      ['00', '湿地', 100, 1],
      ['12', '其他土地', 50, 2]
    ]);
  });

  it('超过上限的类目收口为前 N 项加其余汇总', () => {
    const items = Array.from({ length: 14 }, (_, index) => ({
      code: `c${index}`,
      name: `分类${index}`,
      count: 10,
      sum: 100 - index,
      avg: 10,
      ratio: 5
    }));
    const summarized = summarizeDisplayItems(items, 1000, 140, 11, n => `其余 ${n} 个二级类`);
    expect(summarized).toHaveLength(12);
    expect(summarized.at(-1)?.name).toBe('其余 3 个二级类');
    expect(summarized.at(-1)?.count).toBe(30);
  });

  it('统计图表按业务优先级选默认维度，自定义统计直接默认选下拉首项并排除不可选字段', () => {
    expect(pickDefaultDimension('bgdc_dltb', SAMPLE_FIELDS, 'overview')).toBe('DLBM');
    // SAMPLE_FIELDS 关联字典字段排在最前，首项为 QSXZ（不再强制跳选列表中段的 GDPDJB）
    expect(pickDefaultDimension('bgdc_dltb', SAMPLE_FIELDS, 'custom')).toBe('QSXZ');
    const monitoringFields: readonly StatField[] = [
      { code: 'DLBM', name: '变化前地类编码', fieldType: 'Char', selectable: true, dict: 'd_dlbm' },
      { code: 'CCN', name: '变化后类型名称', fieldType: 'Char', selectable: true, dict: null }
    ];
    expect(pickDefaultDimension('csxhjctb_fljgp', monitoringFields, 'overview')).toBe('CCN');
    expect(pickDefaultDimension('csxhjctb_fljgp', monitoringFields, 'custom')).toBe('DLBM');
    expect(
      pickDefaultDimension('csxhjctb_fljgp', [{ code: 'TBMJ', name: '面积', fieldType: 'Float', selectable: false, dict: null }], 'overview')
    ).toBeNull();
  });

  it('地类一级下钻二级明细筛选重算组内占比并保留全量占比，支持全量不折叠展开', () => {
    expect(findLandusePrimary('01')).toMatchObject({ code: '01', name: '耕地' });
    expect(landusePrimaryOf('0101')).toMatchObject({ code: '01', name: '耕地' });
    expect(landusePrimaryOf('9999')).toMatchObject({ code: '12', name: '其他土地' });

    const items = [
      { code: '0101', name: '水田', count: 60, sum: 300, avg: 5, ratio: 30 },
      { code: '0103', name: '旱地', count: 40, sum: 100, avg: 2.5, ratio: 10 },
      { code: '0701', name: '城镇住宅用地', count: 100, sum: 600, avg: 6, ratio: 60 }
    ];
    const farmland = filterLanduseByPrimary(items, '01');
    expect(farmland.map(item => item.code)).toStrictEqual(['0101', '0103']);
    expect(farmland[0]).toMatchObject({ ratio: 75, countRatio: 60, globalRatio: 30 });
    expect(farmland[1]).toMatchObject({ ratio: 25, countRatio: 40, globalRatio: 10 });
    expect(toAllDisplayItems(items, 200)).toHaveLength(3);
  });

  it('自定义统计与统计图表标题简洁突出范围、资源对象与统计内容，多区划自动简写', () => {
    expect(
      formatCustomChartTitle({
        scopeLabel: '江苏省',
        targetLabel: '地类图斑 2025',
        dimensionName: '权属性质',
        indicatorName: '图斑面积',
        multiRegion: false
      })
    ).toBe('江苏省 · 地类图斑 2025 · 权属性质图斑面积');

    expect(
      formatCustomChartTitle({
        scopeLabel: '南京市 / 玄武区',
        targetLabel: '地类图斑 2025',
        dimensionName: '耕地坡度级别',
        indicatorName: '图斑数量',
        multiRegion: false
      })
    ).toBe('南京市玄武区 · 地类图斑 2025 · 耕地坡度级别图斑数量');

    expect(
      formatCustomChartTitle({
        scopeLabel: '江苏省',
        targetLabel: '地类图斑 2025',
        dimensionName: '耕地坡度级别',
        indicatorName: '图斑数量',
        multiRegion: true,
        axes: [
          { code: '320200', name: '无锡市' },
          { code: '320100', name: '南京市' },
          { code: '320300', name: '徐州市' }
        ]
      })
    ).toBe('无锡市、南京市、徐州市 · 地类图斑 2025 · 耕地坡度级别图斑数量对比');

    expect(
      formatMultiRegionScopeLabel([
        { code: '320100', name: '南京市' },
        { code: '320200', name: '无锡市' },
        { code: '320300', name: '徐州市' },
        { code: '320400', name: '常州市' }
      ])
    ).toBe('南京市等 4 市');
    expect(
      formatMultiRegionScopeLabel([
        { code: '320102', name: '玄武区' },
        { code: '320104', name: '秦淮区' },
        { code: '320105', name: '建邺区' },
        { code: '320106', name: '鼓楼区' }
      ])
    ).toBe('玄武区等 4 区县');

    expect(
      formatOverviewPngTitle({
        scopeLabel: '江苏省',
        targetLabel: '地类图斑 2025',
        dimensionName: '地类编码',
        isLanduseCode: true,
        landuseLevel: 'primary'
      })
    ).toBe('江苏省 · 地类图斑 2025 · 地类统计图表');
    expect(
      formatOverviewPngTitle({
        scopeLabel: '江苏省',
        targetLabel: '地类图斑 2025',
        dimensionName: '地类编码',
        isLanduseCode: true,
        landuseLevel: 'primary',
        drilledPrimaryName: '耕地'
      })
    ).toBe('江苏省 · 地类图斑 2025 · 耕地二级类统计');
    expect(
      formatOverviewPngTitle({
        scopeLabel: '江苏省',
        targetLabel: '地类图斑 2025',
        dimensionName: '地类编码',
        isLanduseCode: true,
        landuseLevel: 'secondary'
      })
    ).toBe('江苏省 · 地类图斑 2025 · 二级地类统计图表');
  });

  it('计算方法切换：单区划支持 1～2 项双纵轴，多区划自动单选直接切换，COUNT 始终禁用 avg', () => {
    expect(toggleStatMethods(['sum'], 'sum', 'TBMJ')).toStrictEqual(['sum']);
    expect(toggleStatMethods(['avg'], 'sum', 'TBMJ')).toStrictEqual(['sum', 'avg']);
    expect(toggleStatMethods(['sum', 'avg'], 'ratio', 'TBMJ')).toStrictEqual(['sum', 'avg']);
    expect(toggleStatMethods(['sum'], 'avg', 'COUNT')).toStrictEqual(['sum']);
    expect(sanitizeMethodsForIndicator(['avg'], 'COUNT')).toStrictEqual(['sum']);

    // 多区划对比模式：单选直切且双选自动收敛为主方法
    expect(toggleStatMethods(['sum'], 'ratio', 'TBMJ', true)).toStrictEqual(['ratio']);
    expect(toggleStatMethods(['ratio'], 'avg', 'TBMJ', true)).toStrictEqual(['avg']);
    expect(toggleStatMethods(['sum'], 'avg', 'COUNT', true)).toStrictEqual(['sum']);
    expect(sanitizeMethodsForIndicator(['sum', 'avg'], 'TBMJ', true)).toStrictEqual(['sum']);
  });

  it('多区划对比判定、系列规范化、快捷预设与 4 列多区划概况推导', () => {
    // 单区划 groupedByRegion: true（xaxis 仅 1 项）或旧响应不进入多区划对比模式
    expect(isMultiRegionResult(SAMPLE_RESULT)).toBe(false);
    expect(
      isMultiRegionResult({
        ...SAMPLE_RESULT,
        groupedByRegion: true,
        xaxisType: 'REGION',
        xaxis: [{ code: '320100', name: '南京市' }],
        regions: [{ xzqdm: '320100', xzqmc: '南京市', totalCount: 1000, totalSum: 25_000, avgPerCategory: 8333, items: [] }],
        series: [{ code: '30', name: '集体土地所有权', totalCount: 800, totalSum: 20_000, values: [] }]
      })
    ).toBe(false);

    const multiResult: StatAggregateResult = {
      ...SAMPLE_RESULT,
      xzqdm: '320100,320200,320500',
      totalCount: 3000,
      totalSum: 100_000,
      groupedByRegion: true,
      xaxisType: 'REGION',
      xaxis: [
        { code: '320100', name: '南京市' },
        { code: '320200', name: '无锡市' },
        { code: '320500', name: '苏州市' }
      ],
      regions: [
        { xzqdm: '320100', xzqmc: '南京市', totalCount: 1000, totalSum: 20_000, avgPerCategory: 6666, items: [] },
        { xzqdm: '320200', xzqmc: '无锡市', totalCount: 500, totalSum: 30_000, avgPerCategory: 10_000, items: [] },
        { xzqdm: '320500', xzqmc: '苏州市', totalCount: 1500, totalSum: 50_000, avgPerCategory: 16_666, items: [] }
      ],
      series: [
        { code: '1104A', name: '1104A', totalCount: 1200, totalSum: 60_000, values: [] },
        { code: '', name: '（空）', totalCount: 100, totalSum: 5000, values: [] }
      ]
    };
    expect(isMultiRegionResult(multiResult)).toBe(true);
    expect(normalizeStatSeries(multiResult.series ?? [], true).map(item => item.name)).toStrictEqual([
      '养殖坑塘',
      '未分类'
    ]);
    expect(defaultSelectedSeriesCodes(multiResult.series ?? [], 1)).toStrictEqual(['1104A']);

    // 快捷预设按总分类数自适应
    expect(statSeriesPresetsOf(4).map(p => p.id)).toStrictEqual(['all']);
    expect(statSeriesPresetsOf(7).map(p => p.id)).toStrictEqual(['top5', 'all']);
    expect(statSeriesPresetsOf(10).map(p => p.id)).toStrictEqual(['top5', 'top8', 'all']);
    expect(statSeriesPresetsOf(42).map(p => p.id)).toStrictEqual(['top5', 'top8', 'top12']);

    // 多区划 4 列概况（求和 / 占比）
    const sumOv = buildMultiRegionOverview(multiResult, 'sum', false);
    expect(sumOv.cells).toHaveLength(4);
    expect(sumOv.cells[0]).toMatchObject({ label: '已选 3 个区划 · 图斑总面积', value: '10', unit: '万公顷' });
    expect(sumOv.cells[1]).toMatchObject({ label: '最高区划', name: '苏州市', value: '5', unit: '万公顷', badge: '50%' });
    expect(sumOv.cells[2]).toMatchObject({ label: '最低区划', name: '南京市', value: '2', unit: '万公顷', badge: '20%' });
    expect(sumOv.cells[3]).toMatchObject({ label: '主导分类', name: '集体土地所有权' });

    // 多区划均值概况：无锡均面积 60 最高、南京 20 最低
    const avgOv = buildMultiRegionOverview(multiResult, 'avg', false);
    expect(avgOv.cells[1]).toMatchObject({ label: '均面积最高区划', name: '无锡市', value: '60', unit: '公顷/个' });
    expect(avgOv.cells[2]).toMatchObject({ label: '均面积最低区划', name: '南京市', value: '20', unit: '公顷/个' });
  });

  it('结构化统计概况：默认 4 列汇总并保留极小占比两位小数；仅选均值时展开与收起态均切换为单图斑均面积视角', () => {
    const normal = buildStructuredOverview(SAMPLE_RESULT, ['sum', 'avg'], true);
    expect(normal.cells).toHaveLength(4);
    expect(normal.cells[0]).toMatchObject({ label: '图斑总面积', value: '2.5', unit: '万公顷', primary: true });
    expect(normal.cells[3]?.badge).toBe('0.01%');

    const onlyAvg = buildStructuredOverview(SAMPLE_RESULT, ['avg'], true);
    expect(onlyAvg.cells[1]?.value).toBe('25');
    expect(onlyAvg.cells[2]).toMatchObject({ label: '均面积最高', name: '国有土地所有权', value: '49.98' });
    expect(onlyAvg.cells[3]).toMatchObject({ label: '均面积最低', name: '其它农民集体经济组织', value: '0.02' });
    expect(onlyAvg.brief).toStrictEqual([
      { prefix: '合计', emphasis: '2.5', tone: 'num', suffix: '万公顷' },
      { prefix: '整体均面积', emphasis: '25', tone: 'num', suffix: '公顷/个' },
      { prefix: '均面积最高', emphasis: '国有土地所有权', tone: 'cat', trailingNum: '49.98 公顷/个' },
      { prefix: '均面积最低', emphasis: '其它农民集体经济组织', tone: 'cat', trailingNum: '0.02 公顷/个' }
    ]);

    const withEmptyMax = buildStructuredOverview({ ...SAMPLE_RESULT, maxName: '（空）' }, ['sum'], false);
    expect(withEmptyMax.cells[2]?.name).toBe('未分类');
    expect(withEmptyMax.brief[2]?.emphasis).toBe('未分类');
  });

  it('面积自动换算、极小占比与无面积业务错识别', () => {
    expect(formatAreaSmart(10_642_871.63)).toMatchObject({ value: '1,064.29', unit: '万公顷' });
    expect(formatAreaSmart(8175.07)).toMatchObject({ value: '8,175.07', unit: '公顷' });
    expect(formatStatRatio(0.01)).toBe('0.01%');
    expect(formatStatRatio(45.25)).toBe('45.3%');
    expect(isMissingAreaError(new ApiError({ kind: 'business', code: 40000, message: '当前图层没有图斑面积字段，无法按面积统计' }))).toBe(true);
    expect(isMissingAreaError(new ApiError({ kind: 'network', message: '网络异常' }))).toBe(false);
  });

  it('默认指标严格按后端返回首项选取，不补 COUNT 或重排，并兼容无单位与非 TBMJ 指标格式', () => {
    const gddb: StatIndicator = { code: 'GDDB', name: '耕地等别', fieldType: 'Int', unit: '', label: '耕地等别（GDDB）' };
    const tbdlmj: StatIndicator = {
      code: 'TBDLMJ',
      name: '图斑地类面积',
      fieldType: 'Float',
      unit: '公顷',
      label: '图斑地类面积（TBDLMJ）· 公顷'
    };
    const tbmj: StatIndicator = {
      code: 'TBMJ',
      name: '图斑面积',
      fieldType: 'Float',
      unit: '公顷',
      label: '图斑面积（TBMJ）· 公顷'
    };
    expect(pickDefaultIndicator([gddb, tbdlmj, tbmj])).toBe('GDDB');
    expect(pickDefaultIndicator([])).toBeNull();
    expect(formatIndicatorOptionLabel(tbmj)).toBe('图斑面积（公顷）');
    expect(formatIndicatorOptionLabel(gddb)).toBe('耕地等别');

    // 非 TBMJ 面积指标与无量纲指标的数值换算与概况文案
    expect(formatMeasure(25_000, 'DCMJ', '公顷')).toMatchObject({ value: '2.5', unit: '万公顷', scale: 10_000 });
    expect(formatMeasure(12.34, 'KCXS', '')).toMatchObject({ value: '12.34', unit: '', scale: 1 });
    expect(formatMeasure(25_000, 'KCXS', '')).toMatchObject({ value: '2.5', unit: '万', scale: 10_000 });

    const dynamicOverview = buildStructuredOverview(
      { ...SAMPLE_RESULT, indicator: 'KCXS', indicatorName: '扣除地类系数', unit: '' },
      ['avg'],
      false
    );
    expect(dynamicOverview.cells[0]).toMatchObject({ label: '扣除地类系数合计', value: '2.5', unit: '万' });
    expect(dynamicOverview.cells[1]).toMatchObject({ label: '共 3 类 · 整体均值', value: '25', unit: '' });
    expect(dynamicOverview.brief[2]).toMatchObject({ prefix: '均值最高', emphasis: '国有土地所有权', trailingNum: '49.98' });
  });

  it('pickOverviewIndicator 按 TBMJ → 主面积字段 → 首个公顷指标 → COUNT 选择统计图表总览指标', () => {
    const sjnf: StatIndicator = { code: 'SJNF', name: '数据年份', fieldType: 'Float', unit: '', label: 'SJNF' };
    const tbmj: StatIndicator = { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', unit: '公顷', label: 'TBMJ' };
    const tbdlmj: StatIndicator = { code: 'TBDLMJ', name: '图斑地类面积', fieldType: 'Float', unit: '公顷', label: 'TBDLMJ' };
    const kcdlmj: StatIndicator = { code: 'KCDLMJ', name: '扣除地类面积', fieldType: 'Float', unit: '公顷', label: 'KCDLMJ' };
    const czcmj: StatIndicator = { code: 'CZCMJ', name: '城镇村面积', fieldType: 'Float', unit: '公顷', label: 'CZCMJ' };
    const customHa: StatIndicator = { code: 'YDMJ', name: '用地面积', fieldType: 'Float', unit: '公顷', label: 'YDMJ' };

    expect(pickOverviewIndicator([sjnf, tbdlmj, tbmj])).toBe('TBMJ');
    expect(pickOverviewIndicator([czcmj, sjnf])).toBe('CZCMJ');
    expect(pickOverviewIndicator([kcdlmj, tbdlmj, sjnf])).toBe('TBDLMJ');
    expect(pickOverviewIndicator([sjnf, customHa])).toBe('YDMJ');
    expect(pickOverviewIndicator([sjnf])).toBe('COUNT');
    expect(pickOverviewIndicator([])).toBe('COUNT');
  });

  it('analyzeRunConditions 准确区分无属性条件、纯非分类条件禁用原因及混合条件维度提取', () => {
    expect(analyzeRunConditions('', [])).toMatchObject({
      availability: {
        enabled: false,
        kind: 'no-conditions',
        reason: '请先添加至少一项属性条件后查看统计图表'
      },
      groupableCodes: [],
      nonGroupable: []
    });

    // 仅含文本 / 数值区间 / 日期区间等非分类条件：统一禁用并提示不含可分组维度
    const nonGroupableOnly = analyzeRunConditions("BZ LIKE '%农田%' AND TBMJ >= 10", [
      {
        join: '',
        field: 'BZ',
        control: 'INPUT',
        valueText: '包含"农田"',
        tokens: [
          { kind: 'field', text: '备注', field: 'BZ' },
          { kind: 'operator', text: '包含' },
          { kind: 'value', text: '"农田"' }
        ]
      },
      {
        join: '且',
        field: 'TBMJ',
        control: 'AREA',
        valueText: '不小于 10',
        tokens: [
          { kind: 'field', text: '图斑面积', field: 'TBMJ' },
          { kind: 'operator', text: '不小于' },
          { kind: 'value', text: '10' }
        ]
      },
      {
        join: '且',
        field: 'GXSJ',
        control: 'DATE',
        valueText: '介于 2024-01-01 ~ 2024-12-31',
        tokens: [
          { kind: 'field', text: '更新日期', field: 'GXSJ' },
          { kind: 'operator', text: '介于' },
          { kind: 'value', text: '2024-01-01 ~ 2024-12-31' }
        ]
      }
    ]);
    expect(nonGroupableOnly.availability).toStrictEqual({
      enabled: false,
      kind: 'no-groupable-conditions',
      reason: '当前属性条件不含可分组维度'
    });
    expect(nonGroupableOnly.nonGroupable).toStrictEqual([
      { code: 'BZ', name: '备注', controlLabel: '文本' },
      { code: 'TBMJ', name: '图斑面积', controlLabel: '数值区间' },
      { code: 'GXSJ', name: '更新日期', controlLabel: '日期区间' }
    ]);

    // 混合条件：分类选择型解锁，保留添加先后顺序与条件摘要，并分离非分类筛选条件
    const mixed = analyzeRunConditions("QSXZ IN ('30') AND DLBM IN ('0101','0103') AND TBMJ >= 10", [
      {
        join: '',
        field: 'QSXZ',
        control: 'SELECT',
        valueText: '集体土地所有权',
        tokens: [
          { kind: 'field', text: '权属性质', field: 'QSXZ' },
          { kind: 'operator', text: '属于' },
          { kind: 'value', text: '集体土地所有权' }
        ]
      },
      {
        join: '且',
        field: 'DLBM',
        control: 'SELECT',
        valueText: '水田、旱地',
        tokens: [
          { kind: 'field', text: '地类编码', field: 'DLBM' },
          { kind: 'operator', text: '属于' },
          { kind: 'value', text: '水田、旱地' }
        ]
      },
      {
        join: '且',
        field: 'TBMJ',
        control: 'AREA',
        valueText: '不小于 10',
        tokens: [
          { kind: 'field', text: '图斑面积', field: 'TBMJ' },
          { kind: 'operator', text: '不小于' },
          { kind: 'value', text: '10' }
        ]
      }
    ]);
    expect(mixed.availability).toStrictEqual({ enabled: true });
    expect(mixed.groupableCodes).toStrictEqual(['QSXZ', 'DLBM']);
    expect(mixed.valueSummaryByCode.get('DLBM')).toBe('水田、旱地');
    expect(mixed.nonGroupable).toStrictEqual([{ code: 'TBMJ', name: '图斑面积', controlLabel: '数值区间' }]);

    // 仅传 SQL 兜底：IN (...) 解锁，其余禁用
    expect(analyzeRunConditions("DLBM IN ('0101')", []).availability).toStrictEqual({ enabled: true });
    expect(analyzeRunConditions("TBMJ >= 10 AND BZ LIKE '%a%'", []).availability).toMatchObject({
      enabled: false,
      kind: 'no-groupable-conditions'
    });

    // orderOverviewFields 按用户添加顺序排维度
    const fields: StatField[] = [
      { code: 'DLBM', name: '地类编码', fieldType: 'Char', selectable: true, dict: 'd1' },
      { code: 'QSXZ', name: '权属性质', fieldType: 'Char', selectable: true, dict: 'd2' },
      { code: 'TBMJ', name: '图斑面积', fieldType: 'Float', selectable: false, dict: null }
    ];
    expect(orderOverviewFields(fields, ['QSXZ', 'DLBM']).map(item => item.code)).toStrictEqual(['QSXZ', 'DLBM']);
  });
});
