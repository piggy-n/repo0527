import { z } from 'zod';

// 演示的企业点（docs/demo/industry-space.md）：enterprises.json 由 tools/demo-enterprises 生成，按列存储；
// 这里校验格式，换成要素的属性（字段照第二批设计的 3.3，同时是给后端的建议）

/** 企业点的资源编码和年份：演示时由 Mock 插进资源树 */
export const DEMO_ENTERPRISE_CODE = 'csxhjctb_qyjy';
export const DEMO_ENTERPRISE_NAME = '企业点';
export const DEMO_ENTERPRISE_YEAR = 2026;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const columnsSchema = z.object({
  guid: z.array(z.string().regex(/^[0-9a-f]{32}$/)),
  lon: z.array(z.number()),
  lat: z.array(z.number()),
  name: z.array(z.string().min(1)),
  uscc: z.array(z.string().length(18)),
  /** industries 的序号 */
  industry: z.array(z.number().int().nonnegative()),
  /** statuses 的序号，-1 是登记状态为空 */
  status: z.array(z.number().int().min(-1)),
  /** tags 的位：第 i 位是 tags[i]，0 是没有标签 */
  tag: z.array(z.number().int().nonnegative()),
  /** 参保人数，null 是没有 */
  employees: z.array(z.number().int().nonnegative().nullable()),
  /** 注册资本，以万为单位，按原币 */
  capital: z.array(z.number().positive()),
  /** currencies 的序号 */
  currency: z.array(z.number().int().nonnegative()),
  /** 成立日期 yyyy-MM-dd，空串是没有 */
  founded: z.array(z.union([z.literal(''), z.string().regex(DATE_PATTERN)])),
  /** 所在产业面在 parcels 里的序号，-1 是不在产业面里 */
  parcel: z.array(z.number().int().min(-1))
});

export const enterpriseFileSchema = z
  .object({
    /** 生成时的参照日期：在建地块上的企业成立于它之前两年内 */
    asOf: z.string().regex(DATE_PATTERN),
    seed: z.number().int(),
    industries: z.array(z.string().min(1)).min(1),
    statuses: z.array(z.string().min(1)).min(1),
    tags: z.array(z.string().min(1)).min(1),
    /** 币种和折成人民币的汇率；第一项是人民币 */
    currencies: z.array(z.object({ name: z.string().min(1), rate: z.number().positive() })).min(1),
    /** 所在产业面的 guid */
    parcels: z.array(z.string()),
    columns: columnsSchema
  })
  .superRefine((file, context) => {
    const lengths = new Set(Object.values(file.columns).map(column => column.length));
    if (lengths.size !== 1) {
      context.addIssue({ code: 'custom', message: '各列的长度不一样' });
    }
  });

export type EnterpriseFile = z.infer<typeof enterpriseFileSchema>;
export type EnterpriseColumns = EnterpriseFile['columns'];

/** 一家企业：位置和要素的属性 */
export interface DemoEnterprise {
  readonly guid: string;
  readonly lngLat: readonly [number, number];
  /** 所在产业面的 guid；不在产业面里时为 null */
  readonly parcel: string | null;
  readonly properties: Readonly<Record<string, string | number>>;
}

const capitalFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

/** 注册资本的原文，如"2,000万(元)" */
export function capitalText(amount: number, currency: string): string {
  return `${capitalFormat.format(amount)}万(${currency})`;
}

/** 成立了几个整年；today 按当地日期算 */
export function fullYearsSince(founded: string, today: Date): number {
  const [year, month, day] = founded.split('-').map(Number);
  const passed = today.getMonth() + 1 > month || (today.getMonth() + 1 === month && today.getDate() >= day);
  return today.getFullYear() - year - (passed ? 0 : 1);
}

function itemAt<T>(items: readonly T[], index: number, what: string): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`${what}的序号 ${index} 超出范围`);
  }
  return item;
}

/** 校验文件，换成每家企业的属性；成立年数按 today 算（后端给的字段，Mock 按当天算） */
export function decodeEnterprises(raw: unknown, today: Date): DemoEnterprise[] {
  const file = enterpriseFileSchema.parse(raw);
  const { columns } = file;
  return columns.guid.map((guid, index): DemoEnterprise => {
    const at = <T>(column: readonly T[]) => itemAt(column, index, '列');
    const status = at(columns.status);
    const tag = at(columns.tag);
    const employees = at(columns.employees);
    const currency = itemAt(file.currencies, at(columns.currency), '币种');
    const capital = at(columns.capital);
    const founded = at(columns.founded);
    const parcel = at(columns.parcel);
    const tags = file.tags.filter((_, bit) => (tag & (1 << bit)) !== 0);
    const properties: Record<string, string | number> = {
      guid,
      qymc: at(columns.name),
      uscc: at(columns.uscc),
      hylb: itemAt(file.industries, at(columns.industry), '行业'),
      ...(status < 0 ? {} : { djzt: itemAt(file.statuses, status, '登记状态') }),
      ...(tags.length > 0 ? { yzqybq: tags.join('/') } : {}),
      ...(employees === null ? {} : { cbrs: `${employees}人`, cbrs_num: employees }),
      zczb: capitalText(capital, currency.name),
      zczb_num: Math.round(capital * currency.rate * 100) / 100,
      ...(founded === '' ? {} : { clrq: founded, clnx: fullYearsSince(founded, today) })
    };
    return {
      guid,
      lngLat: [at(columns.lon), at(columns.lat)],
      parcel: parcel < 0 ? null : itemAt(file.parcels, parcel, '产业面'),
      properties
    };
  });
}
