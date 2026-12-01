import type { FieldFormat } from './field-format';

// 点选详情的字段：按 code 登记，一个资源一行（标题和分类字段、字段的先后和叫法、必显、格式、隐藏的字段）。
// 登记了的资源，列出的字段排在前面，没列出的按接口返回的顺序接在后面，不做白名单；没登记的资源照 ADR 0047 第 3 节，
// 字段按接口返回的顺序，名称查三调的字段名表。叫法由人确认后再登记；标题字段要是瓦片里有的（14 级以上候选用瓦片的属性）

/** 登记的一个字段 */
export interface DetailField {
  /** 属性名，小写；匹配时不分大小写 */
  readonly field: string;
  /** 叫法；不写时查三调的字段名表，再查不到显示字段编码 */
  readonly label?: string;
  /** 没有值时也留在有值的那组，显示"-"；属性里没有这个字段时也列出 */
  readonly always?: boolean;
  readonly format?: FieldFormat;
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
}

const ROWS: readonly (readonly [code: string, spec: DetailSpec])[] = [];

const SPECS: ReadonlyMap<string, DetailSpec> = new Map(ROWS);

/** 资源登记的详情字段；没登记时为 null */
export function detailSpecOf(code: string): DetailSpec | null {
  return SPECS.get(code) ?? null;
}

/** 登记了详情字段的资源 */
export function detailCodes(): string[] {
  return [...SPECS.keys()];
}
