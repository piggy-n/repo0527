import { ApiError } from '@/shared/http/errors';
import type { FieldControl } from './api';
import type { Clause } from './conditions';
import type {
  StatAggregateItem,
  StatAggregateResult,
  StatAxisItem,
  StatField,
  StatIndicator,
  StatIndicatorCode,
  StatMethod,
  StatSeriesItem
} from './stat-api';

/** 地类图斑统计层级：按《三调》归并的一级类，或后端返回的二级类 */
export type LanduseStatLevel = 'primary' | 'secondary';

/** 统计图表的一条类目（含配色、图斑数占比与下钻时的全局占比） */
export interface StatDisplayItem {
  readonly code: string;
  readonly name: string;
  readonly color: string;
  readonly count: number;
  readonly sum: number;
  readonly avg: number;
  readonly ratio: number;
  readonly countRatio: number;
  /** 下钻至某一级类内部时记录占全量的原始占比，供悬停提示补充上下文 */
  readonly globalRatio?: number;
}

/** 自定义统计概况卡片的单列结构（仅两层：上标签/类目名、下 20px 核心大数字） */
export interface OverviewCell {
  readonly label: string;
  readonly name?: string;
  readonly value: string;
  readonly unit?: string;
  readonly primary?: boolean;
  readonly badge?: string;
}

/** 概况收起态的一段内联摘要 */
export interface OverviewBriefItem {
  readonly prefix: string;
  readonly emphasis: string;
  readonly tone: 'num' | 'cat';
  readonly suffix?: string;
  readonly trailingNum?: string;
}

export interface StructuredOverview {
  readonly cells: readonly OverviewCell[];
  readonly brief: readonly OverviewBriefItem[];
}

export interface FormattedMeasure {
  readonly value: string;
  readonly unit: string;
  readonly scale: number;
}

interface LandusePrimaryGroup {
  readonly code: string;
  readonly name: string;
  readonly color: string;
  readonly members: readonly string[];
}

const OTHER_LANDUSE_GROUP: LandusePrimaryGroup = {
  code: '12',
  name: '其他土地',
  color: '#B09B78',
  members: ['1201', '1202', '1203', '1204', '1205', '1206', '1207', '1208']
};

// 《第三次全国国土调查土地分类》表 A.2：13 个一级类归属与适配白底图表的柔和色板
export const LANDUSE_CHART_GROUPS: readonly LandusePrimaryGroup[] = [
  { code: '01', name: '耕地', color: '#E8A838', members: ['0101', '0102', '0103'] },
  {
    code: '11',
    name: '水域及水利设施用地',
    color: '#36A9CE',
    members: ['1101', '1102', '1103', '1104', '1104A', '1104K', '1107', '1107A', '1109', '1110']
  },
  { code: '07', name: '住宅用地', color: '#E06B65', members: ['0701', '0702'] },
  {
    code: '03',
    name: '林地',
    color: '#3FA66C',
    members: ['0301', '0301K', '0302', '0302K', '0305', '0307', '0307K']
  },
  {
    code: '10',
    name: '交通运输用地',
    color: '#6E78C9',
    members: ['1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008', '1009']
  },
  { code: '06', name: '工矿用地', color: '#8E6EC8', members: ['0601', '0602'] },
  {
    code: '00',
    name: '湿地',
    color: '#597EF7',
    members: ['0303', '0304', '0306', '0402', '0603', '1105', '1106', '1108']
  },
  {
    code: '02',
    name: '种植园用地',
    color: '#E5854D',
    members: ['0201', '0201K', '0202', '0202K', '0203', '0203K', '0204', '0204K']
  },
  {
    code: '08',
    name: '公共管理与公共服务用地',
    color: '#5C9CF5',
    members: ['08H1', '08H2', '08H2A', '0809', '0810', '0810A']
  },
  { code: '04', name: '草地', color: '#82BD54', members: ['0401', '0403', '0403K', '0404'] },
  { code: '05', name: '商业服务业用地', color: '#D16BA5', members: ['05H1', '0508'] },
  OTHER_LANDUSE_GROUP,
  { code: '09', name: '特殊用地', color: '#8A94A6', members: ['09'] }
];

// 补齐后端字典未命名的 A/K 二级地类名称（对照《三调》表 A.2）
const LANDUSE_EXTRA_NAMES: Readonly<Record<string, string>> = {
  '1104A': '养殖坑塘',
  '1104K': '可调整养殖坑塘',
  '1107A': '干渠',
  '0201K': '可调整果园',
  '0202K': '可调整茶园',
  '0204K': '可调整其他园地',
  '0301K': '可调整乔木林地',
  '0302K': '可调整竹林地',
  '0307K': '可调整其他林地',
  '08H2A': '高教用地',
  '0810A': '广场用地'
};

/** 通用图层分类色板（以主题色 #597EF7 起始，高区分度） */
export const GENERIC_CHART_PALETTE: readonly string[] = [
  '#597EF7',
  '#36A9CE',
  '#3FA66C',
  '#E8A838',
  '#E06B65',
  '#8E6EC8',
  '#E5854D',
  '#6E78C9',
  '#82BD54',
  '#D16BA5',
  '#B09B78',
  '#8A94A6'
];

/** 多区划柱折组合图专用折线色板（高饱和区分度，首色用深靛蓝与底层主题蓝汇总柱拉开明度差） */
export const MULTI_REGION_LINE_PALETTE: readonly string[] = [
  '#1D39C4',
  '#1F9D57',
  '#E68A1E',
  '#DF5353',
  '#159BB8',
  '#845EC2',
  '#D96B38',
  '#4E5EC7',
  '#6BA839',
  '#C85698',
  '#9C8259',
  '#64748B'
];

const OTHER_BUCKET_COLOR = '#B8C1D1';

const CODE_TO_PRIMARY_GROUP = new Map<string, LandusePrimaryGroup>();
for (const group of LANDUSE_CHART_GROUPS) {
  for (const code of group.members) {
    CODE_TO_PRIMARY_GROUP.set(code, group);
  }
}

/** 计算方法的固定显示与主次顺序（求和始终在左侧主纵轴） */
export const METHOD_ORDER: readonly StatMethod[] = ['sum', 'avg', 'ratio'];

export const METHOD_LABELS: Readonly<Record<StatMethod, string>> = {
  sum: '求和',
  avg: '均值',
  ratio: '占比'
};

export const METHOD_COLORS: Readonly<Record<StatMethod, string>> = {
  sum: '#597EF7',
  avg: '#F0A020',
  ratio: '#1F9D57'
};

/** 是否为地类图斑图层（按《三调》归并 13 个一级类） */
export function isLanduseLayer(property: string): boolean {
  return property.toUpperCase() === 'BGDC_DLTB';
}

const EMPTY_CATEGORY_LABEL = '未分类';

function isBlankCategory(code: string | null, name: string | null): boolean {
  const trimmedName = (name ?? '').trim();
  return (
    (code !== null && code.trim() === '') ||
    trimmedName === '' ||
    trimmedName === '（空）' ||
    trimmedName === '(空)'
  );
}

/** 规范化分类名称：空值统一展示为“未分类”，地类图斑补齐后端未命名的 A/K 二级地类名称 */
export function formatStatCategoryName(
  name: string | null,
  isLanduse: boolean,
  code: string | null = null
): string | null {
  if (name === null && code === null) {
    return null;
  }
  if (isBlankCategory(code, name)) {
    return EMPTY_CATEGORY_LABEL;
  }
  if (isLanduse && name !== null) {
    const lookupCode = code ?? name;
    const extra = name === lookupCode ? LANDUSE_EXTRA_NAMES[lookupCode] : undefined;
    if (extra) {
      return extra;
    }
  }
  return name;
}

/** 规范化聚合明细名称：空值统一替换为“未分类”，地类图斑补齐后端未命名的 A/K 二级编码名称 */
export function normalizeStatItems(
  items: readonly StatAggregateItem[],
  isLanduse: boolean
): readonly StatAggregateItem[] {
  return items.map(item => {
    const nextName = formatStatCategoryName(item.name, isLanduse, item.code);
    return nextName && nextName !== item.name ? { ...item, name: nextName } : item;
  });
}

/** 规范化多区划系列名称（空值转“未分类”，地类图斑补齐 A/K 二级地类名称） */
export function normalizeStatSeries(
  series: readonly StatSeriesItem[],
  isLanduse: boolean
): readonly StatSeriesItem[] {
  return series.map(item => {
    const nextName = formatStatCategoryName(item.name, isLanduse, item.code);
    return nextName && nextName !== item.name ? { ...item, name: nextName } : item;
  });
}

/** 判定当前聚合响应是否满足多区划柱折对比图展示条件（至少 2 个行政区划且携带 series 与 regions 明细） */
export function isMultiRegionResult(data: StatAggregateResult): boolean {
  return (
    data.groupedByRegion === true &&
    (data.xaxis?.length ?? 0) >= 2 &&
    (data.regions?.length ?? 0) >= 2 &&
    (data.series?.length ?? 0) > 0
  );
}

/** 多区划折线默认展示的前 N 个核心分类代码（防高基数维度初始叠成杂乱蛛网） */
export const DEFAULT_MULTI_REGION_SERIES_LIMIT = 5;

export function defaultSelectedSeriesCodes(
  series: readonly StatSeriesItem[],
  limit = DEFAULT_MULTI_REGION_SERIES_LIMIT
): readonly string[] {
  return series.slice(0, Math.min(limit, series.length)).map(item => item.code);
}

export interface SeriesFilterPreset {
  readonly id: 'top5' | 'top8' | 'top12' | 'all';
  readonly label: string;
  readonly count: number;
}

/** 根据总分类数生成「筛选分类」浮层的自适应快捷预设（避免出现大于总分类数的无效档位） */
export function statSeriesPresetsOf(total: number): readonly SeriesFilterPreset[] {
  if (total <= 5) {
    return [{ id: 'all', label: '全选', count: total }];
  }
  if (total <= 8) {
    return [
      { id: 'top5', label: '前 5 项', count: 5 },
      { id: 'all', label: '全选', count: total }
    ];
  }
  if (total <= 12) {
    return [
      { id: 'top5', label: '前 5 项', count: 5 },
      { id: 'top8', label: '前 8 项', count: 8 },
      { id: 'all', label: '全选', count: total }
    ];
  }
  return [
    { id: 'top5', label: '前 5 项', count: 5 },
    { id: 'top8', label: '前 8 项', count: 8 },
    { id: 'top12', label: '前 12 项', count: 12 }
  ];
}

/** 一级地类标识与配色信息 */
export interface LandusePrimaryInfo {
  readonly code: string;
  readonly name: string;
  readonly color: string;
}

/** 按一级类代码查找《三调》一级地类信息 */
export function findLandusePrimary(primaryCode: string): LandusePrimaryInfo | null {
  const match = LANDUSE_CHART_GROUPS.find(group => group.code === primaryCode);
  return match ? { code: match.code, name: match.name, color: match.color } : null;
}

/** 按二级地类编码反查其归属的一级地类 */
export function landusePrimaryOf(secondaryCode: string): LandusePrimaryInfo {
  const group = CODE_TO_PRIMARY_GROUP.get(secondaryCode.toUpperCase()) ?? OTHER_LANDUSE_GROUP;
  return { code: group.code, name: group.name, color: group.color };
}

/** 筛选出属于指定一级类的全部二级类明细，并重算组内占比（原全量占比记入 globalRatio） */
export function filterLanduseByPrimary(
  items: readonly StatAggregateItem[],
  primaryCode: string
): readonly StatDisplayItem[] {
  const matched = items.filter(item => landusePrimaryOf(item.code).code === primaryCode);
  const groupSum = matched.reduce((acc, item) => acc + item.sum, 0);
  const groupCount = matched.reduce((acc, item) => acc + item.count, 0);
  const palette = GENERIC_CHART_PALETTE;
  return matched
    .toSorted((a, b) => b.sum - a.sum || b.count - a.count)
    .map((item, index): StatDisplayItem => ({
      code: item.code,
      name: item.name,
      color: palette[index % palette.length] ?? '#597EF7',
      count: item.count,
      sum: item.sum,
      avg: item.avg,
      ratio: groupSum > 0 ? Number(((item.sum / groupSum) * 100).toFixed(2)) : 0,
      countRatio: groupCount > 0 ? Number(((item.count / groupCount) * 100).toFixed(2)) : 0,
      globalRatio: item.ratio
    }));
}

/** 将多类目明细直接转为全量展示项（不合并其余项，供「显示全部」与筛选聚焦使用） */
export function toAllDisplayItems(
  items: readonly StatAggregateItem[],
  totalCount: number,
  colorOf?: (code: string, index: number) => string
): StatDisplayItem[] {
  const palette = GENERIC_CHART_PALETTE;
  return items.map((item, index): StatDisplayItem => ({
    ...item,
    color: colorOf ? colorOf(item.code, index) : (palette[index % palette.length] ?? '#597EF7'),
    countRatio: totalCount > 0 ? Number(((item.count / totalCount) * 100).toFixed(2)) : 0
  }));
}

/** 将地类二级类明细按表 A.2 归并为实际有数据的一级类，按面积降序排列 */
export function rollupLandusePrimary(
  items: readonly StatAggregateItem[],
  totalSum: number,
  totalCount: number
): StatDisplayItem[] {
  const buckets = new Map<string, { group: LandusePrimaryGroup; count: number; sum: number }>();
  for (const group of LANDUSE_CHART_GROUPS) {
    buckets.set(group.code, { group, count: 0, sum: 0 });
  }
  for (const item of items) {
    const group = CODE_TO_PRIMARY_GROUP.get(item.code.toUpperCase()) ?? OTHER_LANDUSE_GROUP;
    const bucket = buckets.get(group.code);
    if (bucket) {
      bucket.count += item.count;
      bucket.sum += item.sum;
    }
  }
  return [...buckets.values()]
    .filter(({ count }) => count > 0)
    .map(({ group, count, sum }): StatDisplayItem => {
      const roundedSum = Number(sum.toFixed(2));
      return {
        code: group.code,
        name: group.name,
        color: group.color,
        count,
        sum: roundedSum,
        avg: count > 0 ? Number((sum / count).toFixed(2)) : 0,
        ratio: totalSum > 0 ? Number(((sum / totalSum) * 100).toFixed(2)) : 0,
        countRatio: totalCount > 0 ? Number(((count / totalCount) * 100).toFixed(2)) : 0
      };
    })
    .toSorted((a, b) => b.sum - a.sum);
}

/** 将多类目明细收口为前 N 项 + 其余汇总，防止环形图与图例过度拥挤 */
export function summarizeDisplayItems(
  items: readonly StatAggregateItem[],
  totalSum: number,
  totalCount: number,
  maxDirect = 11,
  otherLabel = (restCount: number) => `其余 ${restCount} 项`
): StatDisplayItem[] {
  const palette = GENERIC_CHART_PALETTE;
  const toDisplay = (item: StatAggregateItem, index: number): StatDisplayItem => ({
    ...item,
    color: palette[index % palette.length] ?? '#597EF7',
    countRatio: totalCount > 0 ? Number(((item.count / totalCount) * 100).toFixed(2)) : 0
  });
  if (items.length <= maxDirect + 1) {
    return items.map(toDisplay);
  }
  const head = items.slice(0, maxDirect).map(toDisplay);
  const rest = items.slice(maxDirect);
  const restCount = rest.reduce((acc, item) => acc + item.count, 0);
  const restSum = Number(rest.reduce((acc, item) => acc + item.sum, 0).toFixed(2));
  head.push({
    code: '__other__',
    name: otherLabel(rest.length),
    color: OTHER_BUCKET_COLOR,
    count: restCount,
    sum: restSum,
    avg: restCount > 0 ? Number((restSum / restCount).toFixed(2)) : 0,
    ratio: totalSum > 0 ? Number(((restSum / totalSum) * 100).toFixed(2)) : 0,
    countRatio: totalCount > 0 ? Number(((restCount / totalCount) * 100).toFixed(2)) : 0
  });
  return head;
}

/** 统计图表入口可用状态：未添加属性条件或仅含非分类条件时禁用 */
export type OverviewAvailability =
  | { readonly enabled: true }
  | {
      readonly enabled: false;
      readonly kind: 'no-conditions' | 'no-groupable-conditions';
      readonly reason: string;
    };

/** 仅作数据筛选、不作为统计图表的分组维度的属性条件摘要 */
export interface NonGroupableCondition {
  readonly code: string;
  readonly name: string;
  readonly controlLabel: string;
}

/** 当前查询快照的属性条件分类推导结果（驱动统计图表入口禁用态与副栏维度下拉展示） */
export interface RunConditionSummary {
  readonly availability: OverviewAvailability;
  /** 可作为统计维度的分类选择型条件字段代码（大写，按用户添加先后） */
  readonly groupableCodes: readonly string[];
  /** 字段代码（大写）对应的条件取值摘要文本 */
  readonly valueSummaryByCode: ReadonlyMap<string, string>;
  /** 仅作数据筛选、不支持分组统计的非分类条件列表（文本 / 数值区间 / 日期区间） */
  readonly nonGroupable: readonly NonGroupableCondition[];
}

const NON_GROUPABLE_CONTROL_LABELS: Readonly<Record<Exclude<FieldControl, 'SELECT'>, string>> = {
  INPUT: '文本',
  AREA: '数值区间',
  DATE: '日期区间'
};

const IN_CONDITION_PATTERN = /\b([A-Za-z_][A-Za-z0-9_]*)\s+IN\s*\(/gi;

function inferNonGroupableLabel(clause: Clause): string {
  if (clause.control && clause.control !== 'SELECT') {
    return NON_GROUPABLE_CONTROL_LABELS[clause.control];
  }
  const hasTextOp = clause.tokens.some(
    token => token.kind === 'operator' && (token.text === '包含' || token.text === '不包含' || token.text === '等于')
  );
  if (hasTextOp) {
    return '文本';
  }
  const valueStr = clause.tokens
    .filter(token => token.kind === 'value')
    .map(token => token.text)
    .join(' ');
  if (/\d{4}-\d{2}-\d{2}/.test(valueStr)) {
    return '日期区间';
  }
  if (clause.tokens.some(token => token.kind === 'operator' && /介于|不小于|不大于/.test(token.text))) {
    return '数值区间';
  }
  return '筛选条件';
}

/**
 * 分析当前查询快照的属性条件：
 * - 仅分类选择型（SELECT / IN）属性条件可作为统计图表分组维度；
 * - 文本（INPUT）、数值区间（AREA）、日期区间（DATE）不作为统计维度；
 * - 未添加任何属性条件或仅含非分类条件时，统计图表入口置灰禁用并给出明确原因
 */
export function analyzeRunConditions(
  conditionsSqlText: string,
  clauses: readonly Clause[]
): RunConditionSummary {
  const trimmedSql = conditionsSqlText.trim();
  const valueSummaryByCode = new Map<string, string>();
  const groupableCodes: string[] = [];
  const seenGroupable = new Set<string>();
  const nonGroupable: NonGroupableCondition[] = [];

  if (clauses.length === 0 && trimmedSql === '') {
    return {
      availability: {
        enabled: false,
        kind: 'no-conditions',
        reason: '请先添加至少一项属性条件后查看统计图表'
      },
      groupableCodes,
      valueSummaryByCode,
      nonGroupable
    };
  }

  if (clauses.length > 0) {
    for (const clause of clauses) {
      const fieldToken = clause.tokens.find(token => token.kind === 'field');
      const rawCode = clause.field ?? fieldToken?.field ?? '';
      const code = rawCode.toUpperCase();
      const name = fieldToken?.text ?? (rawCode || '属性条件');
      const isSelect =
        clause.control !== undefined
          ? clause.control === 'SELECT'
          : clause.tokens.some(token => token.kind === 'operator' && token.text === '属于');
      if (isSelect) {
        if (code && !seenGroupable.has(code)) {
          seenGroupable.add(code);
          groupableCodes.push(code);
        }
        const summary =
          clause.valueText ??
          clause.tokens
            .filter(token => token.kind === 'value')
            .map(token => token.text)
            .join('、');
        if (code && summary) {
          valueSummaryByCode.set(code, summary);
        }
      } else {
        nonGroupable.push({
          code: rawCode || name,
          name,
          controlLabel: inferNonGroupableLabel(clause)
        });
      }
    }
  } else {
    // 兼容仅传入 SQL 条件串的场景：按 IN (...) 识别分类选择型条件字段
    for (const match of trimmedSql.matchAll(IN_CONDITION_PATTERN)) {
      const code = match[1]?.toUpperCase();
      if (code && !seenGroupable.has(code)) {
        seenGroupable.add(code);
        groupableCodes.push(code);
      }
    }
  }

  if (groupableCodes.length === 0) {
    return {
      availability: {
        enabled: false,
        kind: 'no-groupable-conditions',
        reason: '当前属性条件不含可分组维度'
      },
      groupableCodes,
      valueSummaryByCode,
      nonGroupable
    };
  }

  return {
    availability: { enabled: true },
    groupableCodes,
    valueSummaryByCode,
    nonGroupable
  };
}

/** 按用户添加属性条件的先后顺序整理统计图表可选维度列表（后端返回的可选字段优先按条件顺序排列） */
export function orderOverviewFields(
  fields: readonly StatField[],
  preferredOrder: readonly string[]
): StatField[] {
  const selectable = selectableFieldsOf(fields);
  if (preferredOrder.length === 0) {
    return selectable;
  }
  const rank = new Map(preferredOrder.map((code, index) => [code.toUpperCase(), index]));
  return selectable.toSorted((a, b) => {
    const rankA = rank.get(a.code.toUpperCase()) ?? preferredOrder.length;
    const rankB = rank.get(b.code.toUpperCase()) ?? preferredOrder.length;
    return rankA - rankB;
  });
}

const OVERVIEW_DIM_PRIORITY = ['CCN', 'CZCLX', 'DLBM', 'DLMC', 'QSXZ', 'TYPE'] as const;

/** 可选统计维度字段（仅字符型 selectable 为 true），已关联字典的排在前面 */
export function selectableFieldsOf(fields: readonly StatField[]): StatField[] {
  const selectable = fields.filter(field => field.selectable);
  return [...selectable.filter(field => field.dict !== null), ...selectable.filter(field => field.dict === null)];
}

/**
 * 为统计图表或自定义统计挑选默认分类维度：
 * - 自定义统计直接取下拉列表第 1 项，与统计指标默认取首项一致，避免默认跳选列表中段字段；
 * - 统计图表（总览）对地类图斑优先取 DLBM 以支持一二级地类归并联动
 */
export function pickDefaultDimension(
  property: string,
  fields: readonly StatField[],
  purpose: 'overview' | 'custom'
): string | null {
  const selectable = selectableFieldsOf(fields);
  if (selectable.length === 0) {
    return null;
  }
  if (purpose === 'custom') {
    return selectable[0]?.code ?? null;
  }
  if (isLanduseLayer(property)) {
    const dlbm = selectable.find(field => field.code.toUpperCase() === 'DLBM');
    if (dlbm) {
      return dlbm.code;
    }
  }
  for (const code of OVERVIEW_DIM_PRIORITY) {
    const match = selectable.find(field => field.code.toUpperCase() === code);
    if (match) {
      return match.code;
    }
  }
  return selectable[0]?.code ?? null;
}

/** 规范化单范围标题片段（如「南京市 / 玄武区」精简为「南京市玄武区」） */
export function normalizeTitleScope(scopeLabel: string): string {
  const trimmed = scopeLabel.trim();
  if (trimmed === '') {
    return '';
  }
  return trimmed.replaceAll(/\s*\/\s*/g, '');
}

/** 将多区划横轴压缩为简洁清晰的范围描述（≤3 项直列，≥4 项简写如「南京市等 6 市」） */
export function formatMultiRegionScopeLabel(axes: readonly StatAxisItem[]): string {
  const names = axes.map(item => item.name.trim()).filter(name => name !== '');
  if (names.length === 0) {
    return '';
  }
  if (names.length <= 3) {
    return names.join('、');
  }
  const first = names[0] ?? '';
  const unit = names.every(name => name.endsWith('市'))
    ? '市'
    : names.every(name => name.endsWith('区') || name.endsWith('县'))
      ? '区县'
      : '个区划';
  return `${first}等 ${names.length} ${unit}`;
}

export interface CustomChartTitleInput {
  readonly scopeLabel: string;
  readonly targetLabel: string;
  readonly dimensionName: string;
  readonly indicatorName: string;
  readonly multiRegion: boolean;
  readonly axes?: readonly StatAxisItem[];
}

/** 构建自定义统计简洁标题（页面展示与下载 PNG 一致）：{范围} · {资源对象} · {维度}{指标}[对比] */
export function formatCustomChartTitle({
  scopeLabel,
  targetLabel,
  dimensionName,
  indicatorName,
  multiRegion,
  axes
}: CustomChartTitleInput): string {
  const scope = multiRegion && axes && axes.length > 0 ? formatMultiRegionScopeLabel(axes) : normalizeTitleScope(scopeLabel);
  const subject = `${dimensionName}${indicatorName}${multiRegion ? '对比' : ''}`;
  return [scope, targetLabel.trim(), subject].filter(part => part !== '').join(' · ');
}

export interface OverviewPngTitleInput {
  readonly scopeLabel: string;
  readonly targetLabel: string;
  readonly dimensionName: string;
  readonly isLanduseCode: boolean;
  readonly landuseLevel: LanduseStatLevel;
  readonly drilledPrimaryName?: string | null;
}

/** 构建统计图表总览 PNG 导出标题：{范围} · {资源对象} · {统计内容} */
export function formatOverviewPngTitle({
  scopeLabel,
  targetLabel,
  dimensionName,
  isLanduseCode,
  landuseLevel,
  drilledPrimaryName
}: OverviewPngTitleInput): string {
  const scope = normalizeTitleScope(scopeLabel);
  let subject: string;
  if (isLanduseCode) {
    if (drilledPrimaryName) {
      subject = `${drilledPrimaryName}二级类统计`;
    } else if (landuseLevel === 'secondary') {
      subject = '二级地类统计图表';
    } else {
      subject = '地类统计图表';
    }
  } else {
    subject = `${dimensionName}统计图表`;
  }
  return [scope, targetLabel.trim(), subject].filter(part => part !== '').join(' · ');
}

/** 整数千分位 */
export function formatStatInt(value: number): string {
  return Math.round(value).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
}

/** 数值千分位（按上限保留小数位） */
export function formatStatDecimal(value: number, digits = 2): string {
  return value.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

/** 为自定义统计挑选默认指标：严格按后端返回顺序取首项，无指标时返回 null */
export function pickDefaultIndicator(indicators: readonly StatIndicator[]): StatIndicatorCode | null {
  return indicators[0]?.code ?? null;
}

const OVERVIEW_AREA_PRIORITY = ['TBMJ', 'TBDLMJ', 'CZCMJ', 'DCMJ', 'CZKFMJ'] as const;

/**
 * 为「统计图表」自动挑选面积指标：优先 TBMJ → 常见主面积字段（避开扣除面积）→ 首个公顷单位指标；
 * 点/线等无面积指标的图层直接回退内置 COUNT，避免向后端盲发不存在的 TBMJ 请求
 */
export function pickOverviewIndicator(indicators: readonly StatIndicator[]): StatIndicatorCode {
  for (const code of OVERVIEW_AREA_PRIORITY) {
    const match = indicators.find(item => item.code.toUpperCase() === code);
    if (match) {
      return match.code;
    }
  }
  const hectare = indicators.find(item => item.unit === '公顷' && item.code.toUpperCase() !== 'COUNT');
  return hectare?.code ?? 'COUNT';
}

/** 格式化统计指标下拉展示文案：无单位时不展示空括号 */
export function formatIndicatorOptionLabel(item: StatIndicator): string {
  return item.unit ? `${item.name}（${item.unit}）` : item.name;
}

/** 单图斑均值对应的单位（有单位时为“单位/个”，无量纲指标为空串） */
export function avgUnitOf(unit: string): string {
  return unit ? `${unit}/个` : '';
}

/** 面积智能换算：达到 1 万公顷时换算为万公顷 */
export function formatAreaSmart(hectares: number): FormattedMeasure {
  if (Math.abs(hectares) >= 10_000) {
    return { value: formatStatDecimal(hectares / 10_000, 2), unit: '万公顷', scale: 10_000 };
  }
  return { value: formatStatDecimal(hectares, 2), unit: '公顷', scale: 1 };
}

/** 按指标类型与真实单位格式化汇总/类目数值 */
export function formatMeasure(value: number | null, indicator: StatIndicatorCode, unit?: string): FormattedMeasure {
  if (value === null) {
    return { value: '-', unit: '', scale: 1 };
  }
  const effectiveUnit = unit ?? (indicator === 'TBMJ' ? '公顷' : indicator === 'COUNT' ? '个' : '');
  if (effectiveUnit === '公顷') {
    return formatAreaSmart(value);
  }
  if (indicator === 'COUNT' || effectiveUnit === '个') {
    if (Math.abs(value) >= 10_000) {
      return { value: formatStatDecimal(value / 10_000, 2), unit: '万个', scale: 10_000 };
    }
    return { value: formatStatInt(value), unit: '个', scale: 1 };
  }
  if (Math.abs(value) >= 10_000) {
    return { value: formatStatDecimal(value / 10_000, 2), unit: `万${effectiveUnit}`, scale: 10_000 };
  }
  return { value: formatStatDecimal(value, 2), unit: effectiveUnit, scale: 1 };
}

/** 坐标轴大数简写 */
export function formatAxisShort(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 100_000_000) {
    return `${formatStatDecimal(value / 100_000_000, 1)}亿`;
  }
  if (abs >= 10_000) {
    return `${formatStatDecimal(value / 10_000, abs >= 100_000 ? 0 : 1)}万`;
  }
  return formatStatDecimal(value, 2);
}

/** 占比格式化：极小正数保留两位避免误显为 0% */
export function formatStatRatio(ratio: number | null): string {
  if (ratio === null) {
    return '0%';
  }
  if (ratio > 0 && ratio < 0.1) {
    return `${formatStatDecimal(ratio, 2)}%`;
  }
  return `${formatStatDecimal(ratio, 1)}%`;
}

/**
 * 切换计算方法组合：
 * - 单区划模式：至少保留 1 项，最多同时选 2 项（双纵轴），保持 sum -> avg -> ratio 主次顺序；
 * - 多区划对比模式（multiRegion = true）：切换为单选，点击即切换，避免多分类折线叠加双纵轴造成歧义；
 * - 指标为图斑数量（COUNT）时始终禁用无单图斑均值意义的 avg
 */
export function toggleStatMethods(
  current: readonly StatMethod[],
  clicked: StatMethod,
  indicator: StatIndicatorCode,
  multiRegion = false
): readonly StatMethod[] {
  if (indicator === 'COUNT' && clicked === 'avg') {
    return current;
  }
  if (multiRegion) {
    return current.length === 1 && current[0] === clicked ? current : [clicked];
  }
  const has = current.includes(clicked);
  if (has) {
    if (current.length <= 1) {
      return current;
    }
    return current.filter(method => method !== clicked);
  }
  if (current.length >= 2) {
    return current;
  }
  const next = new Set([...current, clicked]);
  return METHOD_ORDER.filter(method => next.has(method));
}

/** 切换指标或单/多区划模式后规范化当前已选计算方法 */
export function sanitizeMethodsForIndicator(
  current: readonly StatMethod[],
  indicator: StatIndicatorCode,
  multiRegion = false
): readonly StatMethod[] {
  const filtered = indicator === 'COUNT' ? current.filter(method => method !== 'avg') : [...current];
  const limit = multiRegion ? 1 : 2;
  const unique = METHOD_ORDER.filter(method => filtered.includes(method)).slice(0, limit);
  return unique.length > 0 ? unique : ['sum'];
}

/** 构建 4 列两层高对比「统计概况」数据（全部数值来自聚合接口） */
export function buildStructuredOverview(
  data: StatAggregateResult,
  methods: readonly StatMethod[],
  isLanduse: boolean
): StructuredOverview {
  const enrichedItems = normalizeStatItems(data.items, isLanduse);
  const maxName = formatStatCategoryName(data.maxName, isLanduse);
  const minName = formatStatCategoryName(data.minName, isLanduse);

  const isCount = data.indicator === 'COUNT';
  const isArea = data.unit === '公顷';
  const onlyAvg = !isCount && methods.length === 1 && methods[0] === 'avg';
  const totalFmt = formatMeasure(data.totalSum, data.indicator, data.unit);
  const avgCatFmt = formatMeasure(data.avgPerCategory, data.indicator, data.unit);
  const maxFmt = formatMeasure(data.maxSum, data.indicator, data.unit);
  const minFmt = formatMeasure(data.minSum, data.indicator, data.unit);
  const totalLabel = isCount ? '图斑总数' : data.indicator === 'TBMJ' ? '图斑总面积' : `${data.indicatorName}合计`;

  let cells: readonly OverviewCell[];
  let brief: readonly OverviewBriefItem[];
  if (onlyAvg) {
    const valid = enrichedItems.filter(item => item.count > 0);
    const maxAvg = valid.length > 0 ? valid.reduce((a, b) => (b.avg > a.avg ? b : a)) : null;
    const minAvg = valid.length > 0 ? valid.reduce((a, b) => (b.avg < a.avg ? b : a)) : null;
    const globalAvg = data.totalCount > 0 ? data.totalSum / data.totalCount : 0;
    const globalAvgFmt = formatStatDecimal(globalAvg, 2);
    const avgUnit = avgUnitOf(data.unit);
    const avgWord = isArea ? '均面积' : '均值';
    const formatAvgBrief = (val: number) => {
      const formatted = formatStatDecimal(val, 2);
      return avgUnit ? `${formatted} ${avgUnit}` : formatted;
    };
    cells = [
      { label: totalLabel, value: totalFmt.value, unit: totalFmt.unit, primary: true },
      { label: `共 ${data.categoryCount} 类 · 整体${avgWord}`, value: globalAvgFmt, unit: avgUnit },
      {
        label: `${avgWord}最高`,
        name: maxAvg?.name ?? '-',
        value: maxAvg ? formatStatDecimal(maxAvg.avg, 2) : '-',
        unit: maxAvg ? avgUnit : ''
      },
      {
        label: `${avgWord}最低`,
        name: minAvg?.name ?? '-',
        value: minAvg ? formatStatDecimal(minAvg.avg, 2) : '-',
        unit: minAvg ? avgUnit : ''
      }
    ];
    brief = [
      { prefix: '合计', emphasis: totalFmt.value, tone: 'num', suffix: totalFmt.unit || undefined },
      { prefix: `整体${avgWord}`, emphasis: globalAvgFmt, tone: 'num', suffix: avgUnit || undefined },
      {
        prefix: `${avgWord}最高`,
        emphasis: maxAvg?.name ?? '-',
        tone: 'cat',
        trailingNum: maxAvg ? formatAvgBrief(maxAvg.avg) : undefined
      },
      {
        prefix: `${avgWord}最低`,
        emphasis: minAvg?.name ?? '-',
        tone: 'cat',
        trailingNum: minAvg ? formatAvgBrief(minAvg.avg) : undefined
      }
    ];
  } else {
    cells = [
      { label: totalLabel, value: totalFmt.value, unit: totalFmt.unit, primary: true },
      { label: `共 ${data.categoryCount} 类 · 类均`, value: avgCatFmt.value, unit: avgCatFmt.unit },
      {
        label: '最高',
        name: maxName ?? '-',
        value: maxFmt.value,
        unit: maxFmt.unit,
        badge: formatStatRatio(data.maxRatio)
      },
      {
        label: '最低',
        name: minName ?? '-',
        value: minFmt.value,
        unit: minFmt.unit,
        badge: formatStatRatio(data.minRatio)
      }
    ];
    brief = [
      { prefix: '合计', emphasis: totalFmt.value, tone: 'num', suffix: totalFmt.unit || undefined },
      { prefix: '共', emphasis: String(data.categoryCount), tone: 'num', suffix: '类' },
      { prefix: '最高', emphasis: maxName ?? '-', tone: 'cat', trailingNum: formatStatRatio(data.maxRatio) },
      { prefix: '最低', emphasis: minName ?? '-', tone: 'cat', trailingNum: formatStatRatio(data.minRatio) }
    ];
  }

  return { cells, brief };
}

/** 构建多区划对比模式下的 4 列两层高对比「统计概况」（已选区划合计 / 最高区划 / 最低区划 / 主导分类） */
export function buildMultiRegionOverview(
  data: StatAggregateResult,
  method: StatMethod,
  isLanduse: boolean
): StructuredOverview {
  const regions = data.regions ?? [];
  if (regions.length < 2) {
    return buildStructuredOverview(data, [method], isLanduse);
  }
  const enrichedItems = normalizeStatItems(data.items, isLanduse);
  const topCat = enrichedItems[0] ?? null;
  const topCatName = topCat?.name ?? formatStatCategoryName(data.maxName, isLanduse) ?? '-';
  const topCatSum = topCat?.sum ?? data.maxSum;
  const topCatRatio = topCat?.ratio ?? data.maxRatio;

  const isCount = data.indicator === 'COUNT';
  const isArea = data.unit === '公顷';
  const totalFmt = formatMeasure(data.totalSum, data.indicator, data.unit);
  const totalLabel = isCount ? '图斑总数' : data.indicator === 'TBMJ' ? '图斑总面积' : `${data.indicatorName}合计`;
  const topCatFmt = formatMeasure(topCatSum, data.indicator, data.unit);

  if (!isCount && method === 'avg') {
    const withAvg = regions
      .filter(region => region.totalCount > 0)
      .map(region => ({
        name: region.xzqmc,
        avg: region.totalSum / region.totalCount
      }));
    const sortedByAvg = withAvg.toSorted((a, b) => b.avg - a.avg);
    const maxAvgReg = sortedByAvg[0] ?? null;
    const minAvgReg = sortedByAvg.at(-1) ?? null;
    const avgUnit = avgUnitOf(data.unit);
    const avgWord = isArea ? '均面积' : '均值';
    const formatAvgBrief = (val: number) => {
      const formatted = formatStatDecimal(val, 2);
      return avgUnit ? `${formatted} ${avgUnit}` : formatted;
    };
    const cells: readonly OverviewCell[] = [
      { label: `已选 ${regions.length} 个区划 · ${totalLabel}`, value: totalFmt.value, unit: totalFmt.unit, primary: true },
      {
        label: `${avgWord}最高区划`,
        name: maxAvgReg?.name ?? '-',
        value: maxAvgReg ? formatStatDecimal(maxAvgReg.avg, 2) : '-',
        unit: maxAvgReg ? avgUnit : ''
      },
      {
        label: `${avgWord}最低区划`,
        name: minAvgReg?.name ?? '-',
        value: minAvgReg ? formatStatDecimal(minAvgReg.avg, 2) : '-',
        unit: minAvgReg ? avgUnit : ''
      },
      {
        label: '主导分类',
        name: topCatName,
        value: topCatFmt.value,
        unit: topCatFmt.unit,
        badge: formatStatRatio(topCatRatio)
      }
    ];
    const brief: readonly OverviewBriefItem[] = [
      { prefix: '已选', emphasis: String(regions.length), tone: 'num', suffix: '个区划' },
      { prefix: '合计', emphasis: totalFmt.value, tone: 'num', suffix: totalFmt.unit || undefined },
      {
        prefix: `${avgWord}最高`,
        emphasis: maxAvgReg?.name ?? '-',
        tone: 'cat',
        trailingNum: maxAvgReg ? formatAvgBrief(maxAvgReg.avg) : undefined
      },
      { prefix: '主导', emphasis: topCatName, tone: 'cat', trailingNum: formatStatRatio(topCatRatio) }
    ];
    return { cells, brief };
  }

  const sortedBySum = [...regions].toSorted((a, b) => b.totalSum - a.totalSum);
  const maxReg = sortedBySum[0];
  const minReg = sortedBySum.at(-1);
  const shareOf = (sum: number | undefined) =>
    sum !== undefined && data.totalSum > 0 ? Number(((sum / data.totalSum) * 100).toFixed(2)) : 0;
  const maxRegFmt = formatMeasure(maxReg?.totalSum ?? null, data.indicator, data.unit);
  const minRegFmt = formatMeasure(minReg?.totalSum ?? null, data.indicator, data.unit);
  const maxRegRatio = formatStatRatio(shareOf(maxReg?.totalSum));
  const minRegRatio = formatStatRatio(shareOf(minReg?.totalSum));

  const cells: readonly OverviewCell[] = [
    { label: `已选 ${regions.length} 个区划 · ${totalLabel}`, value: totalFmt.value, unit: totalFmt.unit, primary: true },
    {
      label: '最高区划',
      name: maxReg?.xzqmc ?? '-',
      value: maxRegFmt.value,
      unit: maxRegFmt.unit,
      badge: maxRegRatio
    },
    {
      label: '最低区划',
      name: minReg?.xzqmc ?? '-',
      value: minRegFmt.value,
      unit: minRegFmt.unit,
      badge: minRegRatio
    },
    {
      label: '主导分类',
      name: topCatName,
      value: topCatFmt.value,
      unit: topCatFmt.unit,
      badge: formatStatRatio(topCatRatio)
    }
  ];
  const brief: readonly OverviewBriefItem[] = [
    { prefix: '已选', emphasis: String(regions.length), tone: 'num', suffix: '个区划' },
    { prefix: '合计', emphasis: totalFmt.value, tone: 'num', suffix: totalFmt.unit || undefined },
    { prefix: '最高', emphasis: maxReg?.xzqmc ?? '-', tone: 'cat', trailingNum: maxRegRatio },
    { prefix: '主导', emphasis: topCatName, tone: 'cat', trailingNum: formatStatRatio(topCatRatio) }
  ];
  return { cells, brief };
}

/** 识别后端返回的“当前图层没有图斑面积字段”业务错误，触发自动降级为 COUNT */
export function isMissingAreaError(error: unknown): boolean {
  return error instanceof ApiError && error.kind === 'business' && error.message.includes('面积');
}
