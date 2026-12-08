import { type ClassItem, legacyItem, OTHER_ITEM } from './classification';
import { LANDUSE_GROUPS } from './landuse';
import { bandKeysOf, NO_VALUE_LABEL, type RangeBand, type RangeBandKey } from './range-bands';
import { listedClassItems, resourceStyle } from './style-registry';

// 要素过滤能用的字段（ADR 0173）：分类字段由样式登记表的配色规则推出，取值、名称和图例一样；别的字段按 code 登记在这里，
// 一个资源一行，取值来自 probe:resource-classes 的探查，字段的叫法和代码的名称由人确认后再登记；数值字段可以登记成分档

/** 分类字段的 ID：按基本专题的分类，属性名由配色规则决定（地类图斑先按编码再按名称） */
export const CLASS_FIELD = '$class';

/** 过滤的一个取值：分类字段是分类样式里取值的键，登记的字段是属性的取值；兜底的键是 OTHER_ITEM */
export interface FilterValue {
  readonly key: string;
  readonly label: string;
  /** 地类的编码，写在名称前面 */
  readonly code?: string;
}

/** 取值的一组：地类按一级类分组，登记的字段可以另分组；组也能整组勾选，只有一项的组平铺 */
export interface FilterGroup {
  readonly name: string;
  readonly keys: readonly string[];
}

/** 一个能过滤的字段 */
export interface FilterField {
  /** 分类字段是 CLASS_FIELD，登记的字段是属性名 */
  readonly id: string;
  readonly label: string;
  readonly values: readonly FilterValue[];
  /** 分组（地类、登记了分组的字段）；没有时平铺 */
  readonly groups?: readonly FilterGroup[];
  /** 资源第一次出现时勾着的取值的键；没有时全勾 */
  readonly initial?: readonly string[];
}

/** 资源能过滤的字段，按 code：登记表的是 filterFieldsOf，测试可以换成自己的登记 */
export type FilterFieldsOf = (code: string) => readonly FilterField[];

/** 登记的字段：属性名、叫法、取值（瓦片里的值，也是显示的名称） */
export interface RegisteredField {
  readonly property: string;
  readonly label: string;
  /** 单值字段是整个取值，多值字段是拆开后的单项 */
  readonly values: readonly string[];
  /** 多值字段：一个要素的几项用它连起来，按"包含"过滤，含一项勾着的取值就显示 */
  readonly separator?: string;
  /** 取值的分组：覆盖全部取值，每个只在一组；兜底一项自动接在最后、单独一组 */
  readonly groups?: readonly FilterGroup[];
  /** 资源第一次出现时勾着的取值：不为空，都在 values 里；兜底一项不勾 */
  readonly initial?: readonly string[];
  /** 兜底一项（列表以外的取值、空值）的叫法 */
  readonly otherLabel?: string;
}

/** 登记的数值分档字段：不会小于 0 的量（人数、金额），按档过滤；空、null、没有这个属性、转不成数字、小于 0 的算兜底一项 */
export interface RangeField {
  readonly property: string;
  readonly label: string;
  /** 从低到高，至少两档；第一档不写 min，其余的 min 大于 0、递增 */
  readonly ranges: readonly RangeBand[];
  /** 兜底一项的叫法，不写时是"没有值" */
  readonly otherLabel?: string;
}

// 兜底一项默认的叫法
const OTHER_LABEL = '未列出的取值';

// 学校的办学类型（type）：2026-11-02 探查的全部取值（学校面层 2025 年），按学段从低到高排；名称就是取值
const SCHOOL_KINDS: readonly string[] = [
  '托儿所',
  '幼儿园',
  '幼儿园（含幼托）',
  '小学',
  '初级中学',
  '高级中学',
  '完全中学',
  '9年一贯制学校',
  '12年一贯制学校',
  '初级中学/小学',
  '高级中学/初级中学',
  '初级中学/高级中学',
  '普通高等学校本科院校',
  '普通高等学校高职（专科）院校',
  '成人高等学校',
  '成人高等学校/普通高等学校高职（专科）院校',
  '军事院校',
  '其他特殊教育学校',
  '培智学校',
  '聋人学校',
  '盲人学校',
  '聋人学校/培智学校',
  '盲人学校/聋人学校',
  '盲人学校/聋人学校/培智学校',
  '其他'
];

/** 部分取值：只列资源实际有的，先后同全表；全表里没有的取值抛错 */
export function pickValues(all: readonly string[], ...values: readonly string[]): readonly string[] {
  const missing = values.find(value => !all.includes(value));
  if (missing !== undefined) {
    throw new Error(`取值表里没有 ${missing}`);
  }
  return all.filter(value => values.includes(value));
}

// 产业面、产业点的利用状态（status）
const USE_STATUSES: readonly string[] = ['在用', '在建', '空置'];

// 产业面、产业点的产业阶段（stage）
const INDUSTRY_STAGES: readonly string[] = ['传统产业', '战略性新兴产业', '未来产业'];

// 产业面、产业点的产业类型（type）拆开后的单项：按 GB/T 4754-2017 国民经济行业分类的大类代码排，代码写在注释里、
// 界面不显示；不在行业分类里的写法原样列在最后，按要素数排（180 实测，2026-11-30）
const INDUSTRY_KINDS: readonly string[] = [
  '农、林、牧、渔专业及辅助活动', // 05
  '农副食品加工业', // 13
  '食品制造业', // 14
  '酒、饮料和精制茶制造业', // 15
  '纺织业', // 17
  '纺织服装、服饰业', // 18
  '皮革、毛皮、羽毛及其制品和制鞋业', // 19
  '木材加工和木、竹、藤、棕、草制品业', // 20
  '家具制造业', // 21
  '造纸和纸制品业', // 22
  '印刷和记录媒介复制业', // 23
  '文教、工美、体育和娱乐用品制造业', // 24
  '化学原料和化学制品制造业', // 26
  '医药制造业', // 27
  '化学纤维制造业', // 28
  '橡胶和塑料制品业', // 29
  '非金属矿物制品业', // 30
  '黑色金属冶炼和压延加工业', // 31
  '有色金属冶炼和压延加工业', // 32
  '金属制品业', // 33
  '通用设备制造业', // 34
  '专用设备制造业', // 35
  '汽车制造业', // 36
  '铁路、船舶、航空航天和其他运输设备制造业', // 37
  '电气机械和器材制造业', // 38
  '计算机、通信和其他电子设备制造业', // 39
  '仪器仪表制造业', // 40
  '废弃资源综合利用业', // 42
  '金属制品、机械和设备修理业', // 43
  '电力、热力生产和供应业', // 44
  '水的生产和供应业', // 46
  '建筑安装业', // 49
  '建筑装饰、装修和其他建筑业', // 50
  '批发业', // 51
  '道路运输业', // 54
  '多式联运和运输代理业', // 58
  '装卸搬运和仓储业', // 59
  '软件和信息技术服务业', // 65
  '研究和试验发展', // 73
  '专业技术服务业', // 74
  '科技推广和应用服务业', // 75
  '生态保护和环境治理业', // 77
  '机动车、电子产品和日用产品修理业', // 81
  '广播、电视、电影和录音制作业', // 87
  '制造业',
  '专业设备制造业',
  '纺织、服装服饰业',
  '战略性新兴产业',
  // 2026-12-07 在 180 的分区县产业面（spec_cya_*）上新出现的写法
  '金属制品',
  '合成材料制造'
];

// 产业面、产业点的过滤字段（利用状态、产业阶段、产业类型），取值只列这个资源实际有的；只有一个状态时 statuses 给 null，不登记
function industryFields(
  statuses: readonly string[] | null,
  stages: readonly string[],
  kinds: readonly string[]
): readonly RegisteredField[] {
  const status: readonly RegisteredField[] = statuses ? [{ property: 'status', label: '利用状态', values: statuses }] : [];
  return [
    ...status,
    { property: 'stage', label: '产业阶段', values: stages },
    { property: 'type', label: '产业类型', separator: '/', values: kinds }
  ];
}

// 用户 2026-11-24 确认先登记学校的 type（"只展示小学、大学"），叫"办学类型"：叫"类型"时和分类字段的"分类"分不清（同日用户选定）；
// 别的字段确认叫法后再加（docs/backlog.md）；人数、金额这类数值字段登记成分档（RangeField）
const REGISTERED_FIELDS = new Map<string, readonly (RegisteredField | RangeField)[]>([
  ['csxhjctb_xxa', [{ property: 'type', label: '办学类型', values: SCHOOL_KINDS }]],
  [
    'csxhjctb_xxp',
    [
      {
        property: 'type',
        label: '办学类型',
        values: pickValues(
          SCHOOL_KINDS,
          '托儿所',
          '幼儿园',
          '幼儿园（含幼托）',
          '小学',
          '初级中学',
          '高级中学',
          '完全中学',
          '9年一贯制学校',
          '12年一贯制学校',
          '其他特殊教育学校',
          '培智学校'
        )
      }
    ]
  ],
  // 产业面、产业点（用户 2026-11-30 的字段表）：一个地块有几个行业时产业类型用 / 连起来；
  // 只列 180 上实际有的：面层没有"金属制品、机械和设备修理业"，点层利用状态没有"在建"（业务表说只有在用，实测有 2 个空置）
  [
    'csxhjctb_cya',
    [
      { property: 'status', label: '利用状态', values: USE_STATUSES },
      { property: 'stage', label: '产业阶段', values: INDUSTRY_STAGES },
      {
        property: 'type',
        label: '产业类型',
        separator: '/',
        values: pickValues(
          INDUSTRY_KINDS,
          '农、林、牧、渔专业及辅助活动',
          '农副食品加工业',
          '食品制造业',
          '酒、饮料和精制茶制造业',
          '纺织业',
          '纺织服装、服饰业',
          '皮革、毛皮、羽毛及其制品和制鞋业',
          '木材加工和木、竹、藤、棕、草制品业',
          '家具制造业',
          '造纸和纸制品业',
          '印刷和记录媒介复制业',
          '文教、工美、体育和娱乐用品制造业',
          '化学原料和化学制品制造业',
          '医药制造业',
          '化学纤维制造业',
          '橡胶和塑料制品业',
          '非金属矿物制品业',
          '黑色金属冶炼和压延加工业',
          '有色金属冶炼和压延加工业',
          '金属制品业',
          '通用设备制造业',
          '专用设备制造业',
          '汽车制造业',
          '铁路、船舶、航空航天和其他运输设备制造业',
          '电气机械和器材制造业',
          '计算机、通信和其他电子设备制造业',
          '仪器仪表制造业',
          '废弃资源综合利用业',
          '电力、热力生产和供应业',
          '水的生产和供应业',
          '建筑安装业',
          '建筑装饰、装修和其他建筑业',
          '批发业',
          '道路运输业',
          '多式联运和运输代理业',
          '装卸搬运和仓储业',
          '软件和信息技术服务业',
          '研究和试验发展',
          '专业技术服务业',
          '科技推广和应用服务业',
          '生态保护和环境治理业',
          '机动车、电子产品和日用产品修理业',
          '广播、电视、电影和录音制作业',
          '制造业',
          '专业设备制造业',
          '纺织、服装服饰业',
          '战略性新兴产业'
        )
      }
    ]
  ],
  [
    'csxhjctb_cyp',
    [
      { property: 'status', label: '利用状态', values: pickValues(USE_STATUSES, '在用', '空置') },
      { property: 'stage', label: '产业阶段', values: INDUSTRY_STAGES },
      {
        property: 'type',
        label: '产业类型',
        separator: '/',
        values: pickValues(
          INDUSTRY_KINDS,
          '农副食品加工业',
          '食品制造业',
          '酒、饮料和精制茶制造业',
          '纺织业',
          '纺织服装、服饰业',
          '木材加工和木、竹、藤、棕、草制品业',
          '家具制造业',
          '造纸和纸制品业',
          '印刷和记录媒介复制业',
          '文教、工美、体育和娱乐用品制造业',
          '化学原料和化学制品制造业',
          '医药制造业',
          '化学纤维制造业',
          '橡胶和塑料制品业',
          '非金属矿物制品业',
          '黑色金属冶炼和压延加工业',
          '有色金属冶炼和压延加工业',
          '金属制品业',
          '通用设备制造业',
          '专用设备制造业',
          '汽车制造业',
          '电气机械和器材制造业',
          '计算机、通信和其他电子设备制造业',
          '仪器仪表制造业',
          '废弃资源综合利用业',
          '金属制品、机械和设备修理业',
          '电力、热力生产和供应业',
          '装卸搬运和仓储业',
          '软件和信息技术服务业',
          '专业技术服务业',
          '科技推广和应用服务业'
        )
      }
    ]
  ],
  // 分区县的产业面、产业点（180 的 spec_*，2026-12-07 枚举全部取值）：字段同上面两行，只列各自有的取值；
  // 末尾带空格的写法（"装卸搬运和仓储业 "）不列，算未列出的取值（docs/backlog.md）
  [
    'spec_cya_sqsy',
    industryFields(
      USE_STATUSES,
      INDUSTRY_STAGES,
      pickValues(
        INDUSTRY_KINDS,
        '农、林、牧、渔专业及辅助活动',
        '农副食品加工业',
        '食品制造业',
        '酒、饮料和精制茶制造业',
        '纺织业',
        '纺织服装、服饰业',
        '皮革、毛皮、羽毛及其制品和制鞋业',
        '木材加工和木、竹、藤、棕、草制品业',
        '家具制造业',
        '造纸和纸制品业',
        '印刷和记录媒介复制业',
        '文教、工美、体育和娱乐用品制造业',
        '化学原料和化学制品制造业',
        '医药制造业',
        '化学纤维制造业',
        '橡胶和塑料制品业',
        '非金属矿物制品业',
        '黑色金属冶炼和压延加工业',
        '有色金属冶炼和压延加工业',
        '金属制品业',
        '通用设备制造业',
        '专用设备制造业',
        '汽车制造业',
        '铁路、船舶、航空航天和其他运输设备制造业',
        '电气机械和器材制造业',
        '计算机、通信和其他电子设备制造业',
        '仪器仪表制造业',
        '废弃资源综合利用业',
        '电力、热力生产和供应业',
        '水的生产和供应业',
        '建筑安装业',
        '批发业',
        '道路运输业',
        '多式联运和运输代理业',
        '装卸搬运和仓储业',
        '软件和信息技术服务业',
        '专业技术服务业',
        '科技推广和应用服务业',
        '机动车、电子产品和日用产品修理业',
        '广播、电视、电影和录音制作业',
        '专业设备制造业',
        '纺织、服装服饰业'
      )
    )
  ],
  [
    'spec_cya_wxbh',
    industryFields(
      USE_STATUSES,
      pickValues(INDUSTRY_STAGES, '传统产业', '战略性新兴产业'),
      pickValues(
        INDUSTRY_KINDS,
        '食品制造业',
        '纺织业',
        '纺织服装、服饰业',
        '家具制造业',
        '文教、工美、体育和娱乐用品制造业',
        '非金属矿物制品业',
        '金属制品业',
        '通用设备制造业',
        '专用设备制造业',
        '汽车制造业',
        '铁路、船舶、航空航天和其他运输设备制造业',
        '电气机械和器材制造业',
        '计算机、通信和其他电子设备制造业',
        '仪器仪表制造业',
        '建筑装饰、装修和其他建筑业',
        '装卸搬运和仓储业',
        '研究和试验发展',
        '机动车、电子产品和日用产品修理业',
        '金属制品'
      )
    )
  ],
  [
    'spec_cya_wxxw',
    industryFields(
      USE_STATUSES,
      INDUSTRY_STAGES,
      pickValues(
        INDUSTRY_KINDS,
        '农副食品加工业',
        '食品制造业',
        '酒、饮料和精制茶制造业',
        '纺织业',
        '木材加工和木、竹、藤、棕、草制品业',
        '家具制造业',
        '造纸和纸制品业',
        '印刷和记录媒介复制业',
        '文教、工美、体育和娱乐用品制造业',
        '化学原料和化学制品制造业',
        '医药制造业',
        '化学纤维制造业',
        '橡胶和塑料制品业',
        '非金属矿物制品业',
        '黑色金属冶炼和压延加工业',
        '金属制品业',
        '通用设备制造业',
        '专用设备制造业',
        '汽车制造业',
        '铁路、船舶、航空航天和其他运输设备制造业',
        '电气机械和器材制造业',
        '计算机、通信和其他电子设备制造业',
        '仪器仪表制造业',
        '废弃资源综合利用业',
        '多式联运和运输代理业',
        '装卸搬运和仓储业',
        '软件和信息技术服务业',
        '研究和试验发展',
        '科技推广和应用服务业',
        '生态保护和环境治理业',
        '机动车、电子产品和日用产品修理业',
        '战略性新兴产业',
        '金属制品',
        '合成材料制造'
      )
    )
  ],
  [
    'spec_cyp_sqsy',
    industryFields(
      pickValues(USE_STATUSES, '在用', '空置'),
      INDUSTRY_STAGES,
      pickValues(
        INDUSTRY_KINDS,
        '农副食品加工业',
        '食品制造业',
        '酒、饮料和精制茶制造业',
        '纺织业',
        '纺织服装、服饰业',
        '木材加工和木、竹、藤、棕、草制品业',
        '家具制造业',
        '造纸和纸制品业',
        '印刷和记录媒介复制业',
        '文教、工美、体育和娱乐用品制造业',
        '化学原料和化学制品制造业',
        '化学纤维制造业',
        '橡胶和塑料制品业',
        '非金属矿物制品业',
        '黑色金属冶炼和压延加工业',
        '有色金属冶炼和压延加工业',
        '金属制品业',
        '通用设备制造业',
        '专用设备制造业',
        '汽车制造业',
        '电气机械和器材制造业',
        '计算机、通信和其他电子设备制造业',
        '仪器仪表制造业',
        '废弃资源综合利用业',
        '电力、热力生产和供应业',
        '装卸搬运和仓储业',
        '软件和信息技术服务业',
        '专业技术服务业',
        '科技推广和应用服务业'
      )
    )
  ],
  // 利用状态全是"在用"，不登记这个字段；产业阶段有两条写坏的（docs/backlog.md），不列
  [
    'spec_cyp_wxxw',
    industryFields(
      null,
      pickValues(INDUSTRY_STAGES, '传统产业', '战略性新兴产业'),
      pickValues(
        INDUSTRY_KINDS,
        '食品制造业',
        '纺织服装、服饰业',
        '化学原料和化学制品制造业',
        '医药制造业',
        '橡胶和塑料制品业',
        '通用设备制造业',
        '专用设备制造业',
        '汽车制造业',
        '电气机械和器材制造业',
        '计算机、通信和其他电子设备制造业',
        '仪器仪表制造业',
        '金属制品、机械和设备修理业',
        '装卸搬运和仓储业',
        '软件和信息技术服务业',
        '专业技术服务业'
      )
    )
  ]
]);

/** 资源登记的过滤字段（取值字段和数值分档），按 code：登记表的是 registeredFilters，测试可以换成自己的登记 */
export type FilterRegistrationsOf = (code: string) => readonly (RegisteredField | RangeField)[];

const registeredFilters: FilterRegistrationsOf = code => REGISTERED_FIELDS.get(code) ?? [];

/** 登记的取值字段（不含数值分档）的属性名、取值（不含兜底）和多值的分隔符：过滤表达式按它匹配 */
export function registeredFieldOf(
  code: string,
  id: string,
  registrationsOf: FilterRegistrationsOf = registeredFilters
): RegisteredField | undefined {
  return registrationsOf(code).find(
    (field): field is RegisteredField => !('ranges' in field) && field.property === id
  );
}

/** 登记的数值分档字段：过滤表达式按它分档 */
export function rangeFieldOf(
  code: string,
  id: string,
  registrationsOf: FilterRegistrationsOf = registeredFilters
): RangeField | undefined {
  return registrationsOf(code).find((field): field is RangeField => 'ranges' in field && field.property === id);
}

/** 登记的字段能过滤的样子，按登记的先后：取值字段、分档字段各按自己的写法（不含分类字段） */
export function registeredFilterFields(
  code: string,
  registrationsOf: FilterRegistrationsOf = registeredFilters
): readonly FilterField[] {
  // 分档的"没有值"是一档，不是没对上字典的取值，不跟着 hideOther 去掉
  const { hideOther = false } = resourceStyle(code);
  return registrationsOf(code).map(field =>
    'ranges' in field ? rangeFilterField(field) : registeredFilterField(field, hideOther)
  );
}

/** 分档字段的各档：下限、叫法和存进条件的键（bandKeysOf） */
export function rangeBandsOf({ ranges }: RangeField): readonly RangeBandKey[] {
  return bandKeysOf(ranges);
}

/** 登记了过滤字段的资源（检查登记用） */
export function filterFieldCodes(): readonly string[] {
  return [...REGISTERED_FIELDS.keys()];
}

/** 登记的字段能过滤的样子：取值后面接兜底一项；有分组时兜底单独一组接在最后，界面上平铺。
 * hideOther（资源登记了 hideOther）时不接兜底：这个字段有条件时，列表以外的取值跟着不画 */
export function registeredFilterField(field: RegisteredField, hideOther: boolean = false): FilterField {
  const { property, label, values, groups, initial, otherLabel } = field;
  const other: FilterValue = { key: OTHER_ITEM, label: otherLabel ?? OTHER_LABEL };
  const tail = hideOther ? [] : [other];
  return {
    id: property,
    label,
    values: [...values.map(value => ({ key: value, label: value })), ...tail],
    ...(groups ? { groups: [...groups, ...tail.map(item => ({ name: item.label, keys: [item.key] }))] } : {}),
    ...(initial ? { initial } : {})
  };
}

/** 分档字段能过滤的样子：各档后面接兜底一项（没有数值的），没有分组和默认勾选，界面上平铺 */
export function rangeFilterField(field: RangeField): FilterField {
  const other: FilterValue = { key: OTHER_ITEM, label: field.otherLabel ?? NO_VALUE_LABEL };
  return {
    id: field.property,
    label: field.label,
    values: [...rangeBandsOf(field).map(({ key, label }) => ({ key, label })), other]
  };
}

const LANDUSE_CODES = new Set(LANDUSE_GROUPS.flatMap(group => group.classes.map(item => item.code)));

// 地类的分组：一级类（只留资源有的类），历史地类一组，未匹配的地类单独一项
function landuseGroups(items: readonly ClassItem[]): FilterGroup[] {
  const keys = new Set(items.map(item => item.key));
  const groups = LANDUSE_GROUPS.flatMap(group => {
    const kept = group.classes.map(item => item.code).filter(key => keys.has(key));
    return kept.length > 0 ? [{ name: group.name, keys: kept }] : [];
  });
  const legacy = items.filter(item => item.key.startsWith(legacyItem(''))).map(item => item.key);
  return [
    ...groups,
    ...(legacy.length > 0 ? [{ name: '历史地类', keys: legacy }] : []),
    ...(keys.has(OTHER_ITEM) ? [{ name: '未匹配的地类', keys: [OTHER_ITEM] }] : [])
  ];
}

// 分类字段：按基本专题的配色规则的取值，不随当前专题变；按取值、按数值分档的平铺，地类写编码、按一级类分组。
// 登记了专题的资源用基本专题的名称
function classField(code: string): FilterField | null {
  const style = resourceStyle(code);
  const { color: rule, themes } = style;
  if (!rule) {
    return null;
  }
  const items = listedClassItems(style, rule);
  if (rule.kind === 'values' || rule.kind === 'ranges') {
    const label = themes?.label ?? '分类';
    return { id: CLASS_FIELD, label, values: items.map(({ key, label: name }) => ({ key, label: name })) };
  }
  const values = items.map(({ key, label }) => (LANDUSE_CODES.has(key) ? { key, label, code: key } : { key, label }));
  return { id: CLASS_FIELD, label: themes?.label ?? '地类', values, groups: landuseGroups(items) };
}

const fieldCache = new Map<string, readonly FilterField[]>();

/** 资源能过滤的字段：分类字段在前，登记的字段在后；都没有时为空（过滤不可用） */
export function filterFieldsOf(code: string): readonly FilterField[] {
  const cached = fieldCache.get(code);
  if (cached) {
    return cached;
  }
  const registered = registeredFilterFields(code);
  const classification = classField(code);
  const fields = classification ? [classification, ...registered] : registered;
  fieldCache.set(code, fields);
  return fields;
}
