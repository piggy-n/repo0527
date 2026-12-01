import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { MultiPolygon, Polygon, Position } from 'geojson';
import type { EnterpriseColumns, EnterpriseFile } from '../../src/app/demo/enterprise-data.ts';

// 演示的企业点（docs/demo/industry-space.md）：按 180 的产业面生成，纯函数，同样的输入和种子得到同样的结果。
// 名称和信用代码都是合成的；比例按第二批设计的 3.2（用户 2026-12-01 确认）

/** 一块产业面：属性取自 attr/page，几何取自 scope/geojson */
export interface Parcel {
  readonly guid: string;
  /** 产业类型，几项用"/"连 */
  readonly type: string;
  /** 利用状态：在用、在建、空置 */
  readonly status: string;
  /** 占地面积（平方米），0 是没有 */
  readonly farea: number;
  readonly geometry: Polygon | MultiPolygon;
}

/** 区县的边界（shared/map/boundary/data/jiangsu-county.json） */
export interface County {
  readonly name: string;
  /** 6 位区划代码 */
  readonly code: string;
  readonly geometry: Polygon | MultiPolygon;
}

export interface GenerateOptions {
  readonly total: number;
  readonly seed: number;
  /** 参照日期 yyyy-MM-dd：成立日期都不晚于它 */
  readonly asOf: string;
}

/** 行业取产业面里出现最多的几个标准大类 */
export const INDUSTRY_COUNT = 33;

// GB/T 4754-2017 国民经济行业分类的大类，按代码排；写法同 features/resource-map/filter-fields.ts 的 INDUSTRY_KINDS，
// 后面的词用来起企业名称
const STANDARD_INDUSTRIES: readonly (readonly [string, readonly string[]])[] = [
  ['农、林、牧、渔专业及辅助活动', ['农业科技']],
  ['农副食品加工业', ['粮油', '农产品']],
  ['食品制造业', ['食品']],
  ['酒、饮料和精制茶制造业', ['酒业', '饮品']],
  ['纺织业', ['纺织']],
  ['纺织服装、服饰业', ['服饰', '制衣']],
  ['皮革、毛皮、羽毛及其制品和制鞋业', ['皮革制品']],
  ['木材加工和木、竹、藤、棕、草制品业', ['木业']],
  ['家具制造业', ['家具']],
  ['造纸和纸制品业', ['纸业', '包装']],
  ['印刷和记录媒介复制业', ['印务']],
  ['文教、工美、体育和娱乐用品制造业', ['文体用品', '工艺品']],
  ['化学原料和化学制品制造业', ['化工', '化学']],
  ['医药制造业', ['药业', '生物医药']],
  ['化学纤维制造业', ['化纤']],
  ['橡胶和塑料制品业', ['塑业', '橡塑制品']],
  ['非金属矿物制品业', ['建材', '新材料']],
  ['黑色金属冶炼和压延加工业', ['钢铁', '特钢']],
  ['有色金属冶炼和压延加工业', ['铜业', '铝业']],
  ['金属制品业', ['金属制品', '五金']],
  ['通用设备制造业', ['机械', '精密机械', '动力设备']],
  ['专用设备制造业', ['装备', '专用设备', '智能装备']],
  ['汽车制造业', ['汽车部件', '汽车零部件']],
  ['铁路、船舶、航空航天和其他运输设备制造业', ['船舶配件', '航空科技']],
  ['电气机械和器材制造业', ['电气', '电机', '新能源科技']],
  ['计算机、通信和其他电子设备制造业', ['电子', '微电子', '通信科技']],
  ['仪器仪表制造业', ['仪器仪表', '测控技术']],
  ['废弃资源综合利用业', ['再生资源', '环保科技']],
  ['金属制品、机械和设备修理业', ['设备维修']],
  ['电力、热力生产和供应业', ['能源']],
  ['水的生产和供应业', ['水务']],
  ['建筑安装业', ['安装工程']],
  ['建筑装饰、装修和其他建筑业', ['装饰工程']],
  ['批发业', ['贸易']],
  ['道路运输业', ['运输']],
  ['多式联运和运输代理业', ['供应链']],
  ['装卸搬运和仓储业', ['物流', '仓储']],
  ['软件和信息技术服务业', ['软件', '信息技术']],
  ['研究和试验发展', ['检测技术', '技术研究']],
  ['专业技术服务业', ['工程技术', '检测']],
  ['科技推广和应用服务业', ['科技服务']],
  ['生态保护和环境治理业', ['环境工程']],
  ['机动车、电子产品和日用产品修理业', ['维修服务']],
  ['广播、电视、电影和录音制作业', ['影视']]
];

const STANDARD_ORDER = new Map(STANDARD_INDUSTRIES.map(([name], index) => [name, index]));
const NAME_WORDS = new Map(STANDARD_INDUSTRIES);

// 产业类型里的脏写法映射到最接近的大类；"制造业""战略性新兴产业"没有对应的，按没写处理
const DIRTY_INDUSTRIES = new Map([
  ['专业设备制造业', '专用设备制造业'],
  ['纺织、服装服饰业', '纺织服装、服饰业']
]);

/** 登记状态：QY_JY 的原文（15.111 上的 5 种），第一项是正常经营 */
export const STATUSES = ['正常经营（开业/存续）', '异常：已吊销', '异常：已注销', '异常：经营异常', '异常：迁出'];

// 异常的四种占异常的比例
const ABNORMAL_WEIGHTS = [0.3, 0.4, 0.2, 0.1];

/** 优质企业标签，几项按这个顺序用"/"连 */
export const TAGS = ['专精特新', '高新技术企业', '上市公司', '独角兽'];

// 有标签的企业各标签的概率；一个都没抽中时是高新技术企业
const TAG_CHANCES = [0.45, 0.7, 0.1, 0.02];

/** 币种：第一项是人民币；外币按固定汇率折成人民币，只给过滤用 */
export const CURRENCIES = [
  { name: '元', rate: 1 },
  { name: '美元', rate: 7.1 },
  { name: '港元', rate: 0.91 },
  { name: '欧元', rate: 7.7 }
];

// 外币里各币种的比例
const FOREIGN_WEIGHTS = [0.7, 0.2, 0.1];

const RATIOS = {
  /** 放在地块外 300 米以内 */
  outside: 0.05,
  /** 异常（全部企业里） */
  abnormal: 0.06,
  /** 空置地块上的异常 */
  vacantAbnormal: 0.7,
  /** 登记状态为空 */
  emptyStatus: 0.005,
  /** 有标签（全部企业里，只给正常经营的） */
  tagged: 0.08,
  /** 没有参保人数 */
  noEmployees: 0.05,
  /** 参保人数是 0 */
  zeroEmployees: 0.25,
  /** 外币注册资本 */
  foreign: 0.05,
  /** 有成立日期 */
  founded: 0.54
};

const OUTSIDE_METERS = 300;
const METERS_PER_DEGREE = 111_320;

// 字号的两个字分别从这两组里取：几百种组合，三千多家企业里同一个字号会有好几家，方便演示搜索
const BRAND_FIRST = '华恒瑞鑫宏盛泰晨博创融嘉德安众锦远天新海光源达凯弘正通汇润丰益金星振腾升永立久晟'.split('');
const BRAND_SECOND = '科信力泽辉昌茂隆宇联威捷邦业阳峰成和美达诚利兴'.split('');

// 统一社会信用代码的字符和校验位的权重（GB 32100-2015）
const USCC_CHARS = '0123456789ABCDEFGHJKLMNPQRTUWXY';
const USCC_LIST = USCC_CHARS.split('');
const USCC_WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

/** 固定种子的随机数（mulberry32），0～1 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** 统一社会信用代码前 17 位的正确校验位 */
export function usccCheckChar(body: string): string {
  let sum = 0;
  for (const [index, char] of body.split('').entries()) {
    sum += USCC_CHARS.indexOf(char) * (USCC_WEIGHTS[index] ?? 0);
  }
  return USCC_CHARS.charAt((31 - (sum % 31)) % 31);
}

function standardOf(kind: string): string | null {
  const name = DIRTY_INDUSTRIES.get(kind) ?? kind;
  return STANDARD_ORDER.has(name) ? name : null;
}

const codeOrder = (name: string) => STANDARD_ORDER.get(name) ?? 0;

function standardKinds(parcel: Parcel): string[] {
  return [...new Set(parcel.type.split('/').flatMap(kind => standardOf(kind) ?? []))];
}

/** 产业面里出现最多的 count 个标准大类（按块数，几项的地块每项都算），按大类代码排；一样多时代码小的在前 */
export function topIndustries(parcels: readonly Parcel[], count = INDUSTRY_COUNT): string[] {
  const counts = new Map<string, number>();
  for (const parcel of parcels) {
    for (const kind of standardKinds(parcel)) {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  }
  const top = [...counts].toSorted(([a, x], [b, y]) => y - x || codeOrder(a) - codeOrder(b)).slice(0, count);
  return top.map(([name]) => name).toSorted((a, b) => codeOrder(a) - codeOrder(b));
}

interface Random {
  next: () => number;
  pick: <T>(items: readonly T[]) => T;
  weighted: (weights: readonly number[]) => number;
  between: (min: number, max: number) => number;
}

function randomOf(seed: number): Random {
  const next = mulberry32(seed);
  const weighted = (weights: readonly number[]) => {
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let target = next() * total;
    for (const [index, weight] of weights.entries()) {
      target -= weight;
      if (target < 0) {
        return index;
      }
    }
    return weights.length - 1;
  };
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(next() * items.length)];
    if (item === undefined) {
      throw new Error('不能从空列表里取');
    }
    return item;
  };
  return { next, pick, weighted, between: (min, max) => min + next() * (max - min) };
}

/** 按面积分配企业数：最大余数法，合计正好是 total；没有面积的地块不放 */
export function allocate(areas: readonly number[], total: number): number[] {
  const sum = areas.reduce((all, area) => all + Math.max(area, 0), 0);
  if (sum <= 0) {
    return areas.map(() => 0);
  }
  const exact = areas.map(area => (Math.max(area, 0) / sum) * total);
  const counts = exact.map(Math.floor);
  const left = total - counts.reduce((all, count) => all + count, 0);
  const byRemainder = exact.map((value, index) => ({ index, rest: value - Math.floor(value) }));
  byRemainder.sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of byRemainder.slice(0, left)) {
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts;
}

interface Bounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

function outerRings(geometry: Polygon | MultiPolygon): Position[][] {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons.flatMap(([outer]) => (outer ? [outer] : []));
}

function boundsOf(geometry: Polygon | MultiPolygon): Bounds {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of outerRings(geometry)) {
    for (const [lng = 0, lat = 0] of ring) {
      west = Math.min(west, lng);
      east = Math.max(east, lng);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
  }
  return { west, south, east, north };
}

const inBounds = ([lng, lat]: Position, { west, south, east, north }: Bounds) =>
  lng !== undefined && lat !== undefined && lng >= west && lng <= east && lat >= south && lat <= north;

interface Shape {
  readonly geometry: Polygon | MultiPolygon;
  readonly bounds: Bounds;
}

const shapeOf = (geometry: Polygon | MultiPolygon): Shape => ({ geometry, bounds: boundsOf(geometry) });

const contains = (shape: Shape, point: Position) =>
  inBounds(point, shape.bounds) && booleanPointInPolygon(point, shape.geometry);

const rounded = (value: number) => Math.round(value * 1e6) / 1e6;

function pointInside(shape: Shape, random: Random): Position {
  const { west, south, east, north } = shape.bounds;
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const point = [rounded(random.between(west, east)), rounded(random.between(south, north))];
    if (contains(shape, point)) {
      return point;
    }
  }
  throw new Error('地块太窄，撒不进点');
}

// 地块外 300 米以内：从外环上的一个顶点往随机方向挪 20～300 米，落在地块外为止
function pointOutside(shape: Shape, random: Random): Position | null {
  const vertices = outerRings(shape.geometry).flat();
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const [lng = 0, lat = 0] = random.pick(vertices);
    const meters = random.between(20, OUTSIDE_METERS);
    const angle = random.between(0, 2 * Math.PI);
    const dLat = (meters * Math.sin(angle)) / METERS_PER_DEGREE;
    const dLng = (meters * Math.cos(angle)) / (METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180));
    const point = [rounded(lng + dLng), rounded(lat + dLat)];
    if (!contains(shape, point)) {
      return point;
    }
  }
  return null;
}

function countyAt(counties: readonly (County & Shape)[], point: Position): County | null {
  return counties.find(county => contains(county, point)) ?? null;
}

// 名称前面的地名：无锡的县级市用它的名字，其余区写"无锡"；宿迁一律写"宿迁"（设计 3.2）
function placeName(county: County | null): string {
  if (county?.code.startsWith('3202')) {
    return county.name.endsWith('市') ? county.name.slice(0, -1) : '无锡';
  }
  return '宿迁';
}

function dateOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

const DAY = 86_400_000;

function foundedDate(random: Random, asOf: number, recent: boolean): string {
  if (recent) {
    return dateOf(asOf - Math.floor(random.next() * 730) * DAY);
  }
  // 1993 年以后，越近越多
  const years = 33 * random.next() ** 1.6;
  return dateOf(asOf - Math.floor(years * 365.25) * DAY);
}

function employeesOf(random: Random): number | null {
  const roll = random.next();
  if (roll < RATIOS.noEmployees) {
    return null;
  }
  if (roll < RATIOS.noEmployees + RATIOS.zeroEmployees) {
    return 0;
  }
  const band = random.weighted([0.4, 0.35, 0.12, 0.12, 0.01]);
  const [min, max] = [
    [1, 10],
    [10, 50],
    [50, 100],
    [100, 1000],
    [1000, 5000]
  ][band] ?? [1, 10];
  return Math.floor(random.between(min, max));
}

function capitalOf(random: Random, listed: boolean): { amount: number; currency: number } {
  const foreign = random.next() < RATIOS.foreign;
  const currency = foreign ? 1 + random.weighted(FOREIGN_WEIGHTS) : 0;
  const raw = Math.exp(random.between(Math.log(foreign ? 10 : 3), Math.log(foreign ? 5000 : 20_000)));
  const scaled = listed ? raw * 20 : raw;
  // 多数是整数，少数带两位小数
  const amount = random.next() < 0.15 ? Math.round(scaled * 100) / 100 : Math.max(1, Math.round(scaled));
  return { amount, currency };
}

function tagsOf(random: Random): number {
  const bits = TAG_CHANCES.reduce((mask, chance, bit) => (random.next() < chance ? mask | (1 << bit) : mask), 0);
  return bits === 0 ? 1 << TAGS.indexOf('高新技术企业') : bits;
}

function guidOf(random: Random): string {
  return Array.from({ length: 32 }, () => Math.floor(random.next() * 16).toString(16)).join('');
}

// 18 位：9（工商）1（企业）+ 区划代码 + MA + 7 位，校验位故意算错，不会撞上真实企业
function usccOf(random: Random, regionCode: string): string {
  const body = `91${regionCode}MA${Array.from({ length: 7 }, () => random.pick(USCC_LIST)).join('')}`;
  const correct = usccCheckChar(body);
  const wrong = USCC_CHARS.charAt((USCC_CHARS.indexOf(correct) + 1 + Math.floor(random.next() * 30)) % 31);
  return `${body}${wrong}`;
}

// 登记状态的序号：按异常的概率抽，少数为空（-1）
function statusOf(random: Random, abnormalChance: number): number {
  const roll = random.next();
  if (roll < abnormalChance) {
    return 1 + random.weighted(ABNORMAL_WEIGHTS);
  }
  return roll < abnormalChance + RATIOS.emptyStatus ? -1 : 0;
}

// 地名 + 两字字号 + 行业词 + 有限公司（上市公司是股份有限公司），不和已有的重名
function uniqueName(
  random: Random,
  names: Set<string>,
  place: string,
  words: readonly string[],
  listed: boolean
): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const brand = `${random.pick(BRAND_FIRST)}${random.pick(BRAND_SECOND)}`;
    const name = `${place}${brand}${random.pick(words)}${listed ? '股份' : ''}有限公司`;
    if (!names.has(name)) {
      names.add(name);
      return name;
    }
  }
  throw new Error('起不出不重名的企业名称');
}

interface Planned {
  readonly parcel: Parcel;
  readonly shape: Shape;
  readonly outside: boolean;
}

/** 生成企业点：每块产业面按占地面积分到几家，撒在地块里，约 5% 放在地块外 300 米以内 */
export function generateEnterprises(
  parcels: readonly Parcel[],
  counties: readonly County[],
  { total, seed, asOf }: GenerateOptions
): EnterpriseFile {
  const random = randomOf(seed);
  // 按 guid 排：接口返回的顺序变了，结果不变
  const sorted = parcels.toSorted((a, b) => (a.guid < b.guid ? -1 : a.guid > b.guid ? 1 : 0));
  const shapes = sorted.map(parcel => shapeOf(parcel.geometry));
  const countyShapes = counties.map(county => ({ ...county, ...shapeOf(county.geometry) }));
  const industries = topIndustries(sorted);
  const industryIndex = new Map(industries.map((name, index) => [name, index]));
  const weights = industries.map(name => sorted.filter(parcel => standardKinds(parcel).includes(name)).length);
  const asOfTime = Date.parse(`${asOf}T00:00:00Z`);

  const counts = allocate(
    sorted.map(parcel => parcel.farea),
    total
  );
  // 先定每家企业在哪块地、放不放在地块外，再算异常的概率
  const planned: Planned[] = sorted.flatMap((parcel, index) =>
    Array.from({ length: counts[index] ?? 0 }, () => ({
      parcel,
      shape: shapes[index] ?? shapeOf(parcel.geometry),
      outside: random.next() < RATIOS.outside
    }))
  );
  // 异常的概率：空置地块上大多异常，其余地块的概率让全部企业里约 6%
  const vacant = planned.filter(item => item.parcel.status === '空置').length;
  const otherAbnormal = Math.max(
    0.01,
    (RATIOS.abnormal * planned.length - RATIOS.vacantAbnormal * vacant) / Math.max(1, planned.length - vacant)
  );
  const tagChance = RATIOS.tagged / (1 - RATIOS.abnormal - RATIOS.emptyStatus);

  const columns: EnterpriseColumns = {
    guid: [],
    lon: [],
    lat: [],
    name: [],
    uscc: [],
    industry: [],
    status: [],
    tag: [],
    employees: [],
    capital: [],
    currency: [],
    founded: [],
    parcel: []
  };
  const parcelGuids: string[] = [];
  const parcelSlots = new Map<string, number>();
  // 所在产业面按位置判断：放在地块外的可能落进别的地块；不在产业面里时为 -1
  const parcelAt = (point: Position) => {
    const guid = sorted.find((_, index) => {
      const candidate = shapes[index];
      return candidate !== undefined && contains(candidate, point);
    })?.guid;
    if (guid === undefined) {
      return -1;
    }
    const slot = parcelSlots.get(guid) ?? parcelGuids.push(guid) - 1;
    parcelSlots.set(guid, slot);
    return slot;
  };
  const names = new Set<string>();

  for (const { parcel, shape, outside } of planned) {
    const point = (outside ? pointOutside(shape, random) : null) ?? pointInside(shape, random);
    const [lon = 0, lat = 0] = point;
    const kinds = standardKinds(parcel).filter(kind => industryIndex.has(kind));
    const industry = kinds.length > 0 ? random.pick(kinds) : (industries[random.weighted(weights)] ?? '');
    const building = parcel.status === '在建';
    // 在建地块上的企业是近两年成立的，照常经营
    const status = building ? 0 : statusOf(random, parcel.status === '空置' ? RATIOS.vacantAbnormal : otherAbnormal);
    const tag = status === 0 && random.next() < tagChance ? tagsOf(random) : 0;
    const listed = (tag & (1 << TAGS.indexOf('上市公司'))) !== 0;
    const founded = building || random.next() < RATIOS.founded ? foundedDate(random, asOfTime, building) : '';
    const county = countyAt(countyShapes, point);
    const name = uniqueName(random, names, placeName(county), NAME_WORDS.get(industry) ?? ['科技'], listed);
    const { amount, currency } = capitalOf(random, listed);

    columns.guid.push(guidOf(random));
    columns.lon.push(lon);
    columns.lat.push(lat);
    columns.name.push(name);
    columns.uscc.push(usccOf(random, county?.code ?? (lon < 119 ? '321300' : '320200')));
    columns.industry.push(industryIndex.get(industry) ?? 0);
    columns.status.push(status);
    columns.tag.push(tag);
    columns.employees.push(employeesOf(random));
    columns.capital.push(amount);
    columns.currency.push(currency);
    columns.founded.push(founded);
    columns.parcel.push(parcelAt(point));
  }

  return {
    asOf,
    seed,
    industries,
    statuses: STATUSES,
    tags: TAGS,
    currencies: CURRENCIES,
    parcels: parcelGuids,
    columns
  };
}
