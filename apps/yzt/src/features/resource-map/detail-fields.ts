import { ENTERPRISE_ABNORMAL } from './class-dictionaries';
import type { FieldFormat } from './field-format';

// 点选详情的字段：按 code 登记，一个资源一行（标题和分类字段、字段的先后和叫法、必显、格式、附注、隐藏的字段、
// 标题下面的警示条、搜索的字段）。登记了的资源，列出的字段排在前面，没列出的按接口返回的顺序接在后面，不做白名单；没登记的资源照
// ADR 0047 第 3 节，字段按接口返回的顺序，名称查三调的字段名表。叫法由人确认后再登记；标题字段要是瓦片里有的（14 级以上候选用瓦片的属性）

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
  /** 叫法；不写时查三调的字段名表，再查不到显示字段编码 */
  readonly label?: string;
  /** 没有值时也留在有值的那组，显示"-"；属性里没有这个字段时也列出 */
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

/** 要素搜索的字段：属性名，小写，都要在 fields 里、写了叫法（搜索框的提示用） */
export interface SearchSpec {
  /** 名称：按包含查 */
  readonly name: string;
  /** 统一社会信用代码：输入是 18 位代码时按它精确查；不写时都按名称查 */
  readonly code?: string;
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

/** 按编号汇总挂接的资源：另一个资源的记录里 key 字段写着本要素的 guid，详情里汇总成几行 */
export interface RelatedSpec {
  /** 挂接的资源 */
  readonly code: string;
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
  /** 要素搜索（全省，不按区划）；不写时这个资源不能搜 */
  readonly search?: SearchSpec;
  /** 按编号汇总挂接的资源；不写时没有 */
  readonly related?: RelatedSpec;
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
      hidden: INDUSTRY_HIDDEN,
      // 挂接的单体建筑（演示的 Mock，楼上的 cya_guid 是所在产业面的 guid），接在占地面积后面；建筑密度是楼的基底占地面积
      // 合计除以地块的占地面积；没有楼时建筑总面积写"-"（面积格式 0 算没有值）
      related: {
        code: 'csxhjctb_jdz',
        key: 'cya_guid',
        after: 'farea',
        rows: [
          { kind: 'count', label: '建筑数量', unit: '栋' },
          { kind: 'sum', label: '建筑总面积', field: 'gbarea', format: { kind: 'area', zeroIsEmpty: true } },
          { kind: 'ratio', label: '建筑密度', field: 'farea', of: 'farea', digits: 1 }
        ]
      }
    }
  ],
  // 点没有占地面积（全是 -9999），不登记，留在没有值的一组
  [
    'csxhjctb_cyp',
    { title: ['type', 'ccn'], category: ['ccn'], fields: [...INDUSTRY_FIELDS, ...INDUSTRY_TAIL], hidden: INDUSTRY_HIDDEN }
  ],
  // 企业点（演示的 Mock，字段照第二批设计的 3.3）：业务字段都必显，人数、资本、成立日期照原文显示；
  // 登记状态异常的标题下面一条警示（取值同过滤的异常一组和地图的置灰），成立日期下面一行"成立 N 年"
  // （后端算好的 clnx，Mock 按当天算，前端不推算）；只给过滤用的数值字段和成立年数不列；
  // 搜索按企业名称包含查，输入 18 位统一社会信用代码时按代码精确查（用户 2026-12-01）
  [
    'csxhjctb_qyjy',
    {
      title: ['qymc'],
      category: ['hylb'],
      fields: [
        { field: 'qymc', label: '企业名称', always: true },
        { field: 'uscc', label: '统一社会信用代码', always: true },
        { field: 'hylb', label: '行业类别', always: true },
        { field: 'djzt', label: '登记状态', always: true },
        { field: 'yzqybq', label: '优质企业标签', always: true },
        { field: 'cbrs', label: '参保人数', always: true },
        { field: 'zczb', label: '注册资本', always: true },
        { field: 'clrq', label: '成立日期', always: true, note: { field: 'clnx', prefix: '成立 ', suffix: ' 年' } }
      ],
      hidden: ['cbrs_num', 'zczb_num', 'clnx'],
      alert: { field: 'djzt', values: ENTERPRISE_ABNORMAL },
      search: { name: 'qymc', code: 'uscc' }
    }
  ],
  // 单体建筑（演示的 Mock）：楼没有名称，标题用资源名；四项都必显，两个面积 0 算没有值；所在产业面的 guid 不列
  [
    'csxhjctb_jdz',
    {
      title: [],
      category: [],
      fields: [
        { field: 'dscs', label: '地上层数', always: true, format: { kind: 'number', unit: '层' } },
        { field: 'height', label: '建筑高度', always: true, format: { kind: 'number', unit: '米', digits: 1 } },
        { field: 'gbarea', label: '建筑总面积', always: true, format: { kind: 'area', zeroIsEmpty: true } },
        { field: 'farea', label: '基底占地面积', always: true, format: { kind: 'area', zeroIsEmpty: true } }
      ],
      hidden: ['cya_guid']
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
