import { ENTERPRISE_ABNORMAL } from './class-dictionaries';
import type { FieldFormat } from './field-format';

// 点选详情的字段：按 code 登记，一个资源一行（标题和分类字段、字段的先后和叫法、必显、格式、附注、隐藏的字段、
// 标题下面的警示条、搜索的字段）。登记了的资源，列出的字段排在前面，没列出的按接口返回的顺序接在后面，不做白名单；没登记的资源照
// ADR 0047 第 3 节，字段按接口返回的顺序，名称先用后端配的、再查三调的字段名表；有重要字段时详情默认只列重要字段
// （feature-query.ts 的 featureRows）。叫法由人确认后再登记；标题字段要是瓦片里有的（14 级以上候选用瓦片的属性）

/** 值下面灰色的附注：另一个字段的值，前后可以加字（成立日期下面的"成立 7 年"） */
export interface DetailNote {
  /** 附注字段，小写，要在 hidden 里 */
  readonly field: string;
  readonly prefix?: string;
  readonly suffix?: string;
}

/** 登记的一个字段 */
export interface DetailField {
  /** 属性名，小写；匹配时不分大小写 */
  readonly field: string;
  /** 叫法；后端配了名称时用后端的（用户 2026-12-08），不写时查三调的字段名表，再查不到显示字段编码 */
  readonly label?: string;
  /** 属性里没有这个字段时也列出，显示"-" */
  readonly always?: boolean;
  readonly format?: FieldFormat;
  /** 值下面灰色的附注：本字段没有值时不写，附注字段没有值时只写本字段；不和 format 同时用 */
  readonly note?: DetailNote;
}

/** 详情标题下面的警示条：这个字段的取值是其中一个时显示"叫法：原值" */
export interface DetailAlert {
  /** 属性名，小写，要在 fields 里（叫法用登记的） */
  readonly field: string;
  /** 命中的取值：整个取值相等的字符串才算，同不写分隔符的叠加项；字段不能是多值字段、数值分档 */
  readonly values: readonly string[];
}

/** 挂接汇总的一行 */
export type RelatedRow =
  /** 挂接的记录有几条，空一格接单位（"12 栋"） */
  | { readonly kind: 'count'; readonly label: string; readonly unit: string }
  /** 挂接记录这个字段的合计，按格式显示 */
  | { readonly kind: 'sum'; readonly label: string; readonly field: string; readonly format: FieldFormat }
  /** 挂接记录 field 的合计除以本要素的 of，写成百分比；digits 同百分比格式 */
  | {
      readonly kind: 'ratio';
      readonly label: string;
      readonly field: string;
      readonly of: string;
      readonly digits?: number;
    };

/**
 * 按本要素一个字段的前缀选挂接的资源：一个资源里几个市的要素挂各自的资源时用。字段的值去掉首尾空格后，
 * 按顺序取第一个对得上的前缀
 */
export interface RelatedChoice {
  /** 本要素上的字段，小写 */
  readonly field: string;
  readonly codes: readonly { readonly prefix: string; readonly code: string }[];
}

/** 按编号汇总挂接的资源：另一个资源的记录里 key 字段写着本要素的 guid，详情里汇总成几行 */
export interface RelatedSpec {
  /** 挂接的资源；按本要素的字段选时是 RelatedChoice */
  readonly code: string | RelatedChoice;
  /** 挂接资源上写着本要素 guid 的字段，小写 */
  readonly key: string;
  /** 这几行插在本资源哪个字段后面，要在 fields 里 */
  readonly after: string;
  readonly rows: readonly RelatedRow[];
}

/** 一个资源的详情字段 */
export interface DetailSpec {
  /** 名称（详情的标题、候选每行的名称）：按顺序取第一个有值的 */
  readonly title: readonly string[];
  /** 候选每行的分类：按顺序取第一个有值的，和名称相同时不写 */
  readonly category: readonly string[];
  /** 按这个顺序排在前面 */
  readonly fields: readonly DetailField[];
  /** 不列出的字段（主键和几何本来就不列） */
  readonly hidden?: readonly string[];
  /** 警示条；不写时没有 */
  readonly alert?: DetailAlert;
  /** 按编号汇总挂接的资源；不写时没有 */
  readonly related?: RelatedSpec;
}

/** 挂接汇总可能查的全部资源：登记检查按它逐个查 */
export function relatedCodes(spec: RelatedSpec): readonly string[] {
  return typeof spec.code === 'string' ? [spec.code] : spec.code.codes.map(({ code }) => code);
}

/** 资源的详情字段，按 code：登记表的是 detailSpecOf，开发页的样例可以换成自己的登记 */
export type DetailSpecOf = (code: string) => DetailSpec | null;

// 产业面、产业点（用户 2026-11-30 给的字段表）：业务字段在前、都必显，后面是变化前的地类和数据年份（沿用三调的叫法）；
// cc 和 ccn 重复、changetype 全是"-"，不列；ifcon 含义不明，没登记，按接口顺序接在后面显示编码
const INDUSTRY_FIELDS: readonly DetailField[] = [
  { field: 'ccn', label: '空间类型', always: true },
  { field: 'status', label: '利用状态', always: true },
  { field: 'stage', label: '产业阶段', always: true },
  { field: 'type', label: '产业类型', always: true }
];
const INDUSTRY_TAIL: readonly DetailField[] = [{ field: 'dlmc' }, { field: 'dlbm' }, { field: 'sjnf' }];
const INDUSTRY_HIDDEN: readonly string[] = ['cc', 'changetype'];
// 产业空间（试点）的产业面、产业点：区县代码只用来选挂接的资源，不列
const DISTRICT_HIDDEN: readonly string[] = [...INDUSTRY_HIDDEN, 'xzqdm'];

// 分区县的产业面、产业点（180 的 spec_*）：字段同上，多了地块名称 name（全有值），作标题；
// 宿豫区的面另有图纸、核实意见这类加工字段，含义待确认，按接口顺序接在后面
const DISTRICT_PARCEL: DetailSpec = {
  title: ['name', 'type', 'ccn'],
  category: ['ccn'],
  fields: [
    { field: 'name', label: '名称', always: true },
    ...INDUSTRY_FIELDS,
    { field: 'farea', label: '占地面积', always: true, format: { kind: 'area', zeroIsEmpty: true } },
    ...INDUSTRY_TAIL
  ],
  hidden: DISTRICT_HIDDEN
};
// 产业面（2026-12-15 由宿豫、滨湖、新吴三个区县的合成）挂接所在市的单体建筑：楼上的 cya_guid 是所在产业面的 guid，
// 按区县代码 xzqdm 的前 4 位选宿迁、无锡的楼；接在占地面积后面，建筑密度是楼的基底占地面积合计除以地块的占地面积，
// 没有楼时建筑总面积写"-"
const PARCEL: DetailSpec = {
  ...DISTRICT_PARCEL,
  related: {
    code: {
      field: 'xzqdm',
      codes: [
        { prefix: '3213', code: 'spec_jza_sq' },
        { prefix: '3202', code: 'spec_jza_wx' }
      ]
    },
    key: 'cya_guid',
    after: 'farea',
    rows: [
      { kind: 'count', label: '建筑数量', unit: '栋' },
      { kind: 'sum', label: '建筑总面积', field: 'gbarea', format: { kind: 'area', zeroIsEmpty: true } },
      { kind: 'ratio', label: '建筑密度', field: 'farea', of: 'farea', digits: 1 }
    ]
  }
};
const DISTRICT_POINT: DetailSpec = {
  title: ['name', 'type', 'ccn'],
  category: ['ccn'],
  fields: [{ field: 'name', label: '名称', always: true }, ...INDUSTRY_FIELDS, ...INDUSTRY_TAIL],
  hidden: DISTRICT_HIDDEN
};

// 企业点的标签列（后端的列名，docs/modules/industry-enterprise-fields.md"优质企业标签"），两市各有一部分；没有标签的不显示
const tag = (field: string, label: string): DetailField => ({ field, label });
const ZJTX = tag('zjtx', '专精特新');
const GXJSQY = tag('gxjsqy', '高新技术企业');
const KYXZQY = tag('kyxzqy', '科技型中小企业');
const DLQY = tag('dlqy', '瞪羚');
const DDJQ = tag('ddjq', '独角兽');
const WUXI_TAGS: readonly DetailField[] = [
  ZJTX,
  GXJSQY,
  KYXZQY,
  DLQY,
  DDJQ,
  tag('pddjq', '培育独角兽'),
  tag('ssgs', '上市公司'),
  tag('yyqy', '雏鹰'),
  tag('lsgc', '绿色工厂'),
  tag('znzzsfgc', '智能制造示范工厂')
];
const SUQIAN_TAGS: readonly DetailField[] = [
  ZJTX,
  GXJSQY,
  KYXZQY,
  DLQY,
  DDJQ,
  tag('djgj', '单项冠军'),
  tag('qyjszx', '企业技术中心'),
  tag('yfjg', '研发机构')
];
const ENTERPRISE_HIDDEN: readonly string[] = ['jyzt', 'djzt_fz'];

// 单体建筑（spec_jza_*）：没有名称；层数、高度、面积在前，加工用的编码和标记不列，套数、保障房这类字段含义待确认，
// 按接口顺序接在后面；所在产业面的 guid（cya_guid）由产业面详情汇总，楼的详情里不列
const BUILDING: DetailSpec = {
  title: [],
  category: [],
  fields: [
    { field: 'dscs', label: '地上层数', always: true, format: { kind: 'number', unit: '层' } },
    { field: 'height', label: '建筑高度', always: true, format: { kind: 'number', unit: '米', digits: 1 } },
    { field: 'gbarea', label: '建筑总面积', always: true, format: { kind: 'area', zeroIsEmpty: true } },
    { field: 'farea', label: '基底占地面积', always: true, format: { kind: 'area', zeroIsEmpty: true } }
  ],
  hidden: ['cc', 'changetype', 'objectid', 'prctag', 'cya_guid']
};

const ROWS: readonly (readonly [code: string, spec: DetailSpec])[] = [
  [
    'csxhjctb_cya',
    {
      title: ['type', 'ccn'],
      category: ['ccn'],
      fields: [
        ...INDUSTRY_FIELDS,
        { field: 'farea', label: '占地面积', always: true, format: { kind: 'area', zeroIsEmpty: true } },
        ...INDUSTRY_TAIL
      ],
      hidden: INDUSTRY_HIDDEN
    }
  ],
  // 点没有占地面积（全是 -9999），不登记，留在没有值的一组
  [
    'csxhjctb_cyp',
    { title: ['type', 'ccn'], category: ['ccn'], fields: [...INDUSTRY_FIELDS, ...INDUSTRY_TAIL], hidden: INDUSTRY_HIDDEN }
  ],
  ['spec_cya', PARCEL],
  ['spec_cyp', DISTRICT_POINT],
  ['spec_jza_sq', BUILDING],
  ['spec_jza_wx', BUILDING],
  // 企业点（15.111 2026-12-15 全量）：登记状态、标签两市统一，行业、资本、人数还各是各的写法；登记状态异常时标题下面一条警示，
  // 取值同过滤的异常一组和地图的置灰。标签是一个标签一列、取值"是"，按后端给的名称列出，没有标签的不显示；
  // 统一后用不到的原始状态 jyzt、状态分组 djzt_fz 和加工过程的字段不列
  [
    'spec_sel_wx',
    {
      title: ['qymc'],
      category: ['hylb'],
      fields: [
        { field: 'qymc', label: '企业名称', always: true },
        { field: 'uscc', label: '统一社会信用代码', always: true },
        { field: 'hylb', label: '行业', always: true },
        { field: 'djzt', label: '登记状态', always: true },
        { field: 'zczb', label: '注册资本', always: true },
        { field: 'cbrs', label: '参保人数', always: true },
        { field: 'clrq', label: '成立日期', always: true },
        ...WUXI_TAGS,
        { field: 'qylx', label: '企业类型' },
        { field: 'sjzb', label: '实缴资本' },
        { field: 'zcdz', label: '注册地址' },
        { field: 'ssqx', label: '所属区县' }
      ],
      hidden: [...ENTERPRISE_HIDDEN, 'ppjb', 'ppdz', 'dzly', 'srcfile', 'srcsheet', 'lng_wgs84', 'lat_wgs84', 'xh', 'sssf', 'sscs'],
      alert: { field: 'djzt', values: ENTERPRISE_ABNORMAL }
    }
  ],
  [
    'spec_sel_sq',
    {
      title: ['qymc'],
      category: ['lx'],
      fields: [
        { field: 'qymc', label: '企业名称', always: true },
        { field: 'uscc', label: '统一社会信用代码', always: true },
        { field: 'lx', label: '行业', always: true },
        { field: 'djzt', label: '登记状态', always: true },
        { field: 'zczb_wy', label: '注册资本', always: true, format: { kind: 'number', unit: '万元', digits: 2 } },
        { field: 'clrq', label: '成立日期', always: true },
        ...SUQIAN_TAGS,
        { field: 'jd', label: '产业阶段' },
        { field: 'kj', label: '空间类型' },
        { field: 'fddbr_fzr', label: '法定代表人' },
        { field: 'zs_jycss', label: '住所' },
        { field: 'sd', label: '属地' },
        { field: 'jyfw', label: '经营范围' }
      ],
      hidden: [...ENTERPRISE_HIDDEN, 'jyfwzy'],
      alert: { field: 'djzt', values: ENTERPRISE_ABNORMAL }
    }
  ]
];

const SPECS: ReadonlyMap<string, DetailSpec> = new Map(ROWS);

/** 资源登记的详情字段；没登记时为 null */
export function detailSpecOf(code: string): DetailSpec | null {
  return SPECS.get(code) ?? null;
}

/** 登记了详情字段的资源 */
export function detailCodes(): string[] {
  return [...SPECS.keys()];
}
