// 不写 node 环境：经 feature-query 导入 @mx/map-tools（连着 TSX），node 环境加载不了（testing.md）
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type FeatureRecord, searchCondition, searchFeatures } from '@/features/resource-map/api';
import { OTHER_ITEM } from '@/features/resource-map/classification';
import { detailSpecOf } from '@/features/resource-map/detail-fields';
import {
  defaultFilterOf,
  type FeatureFilter,
  featurePasses,
  filterExpression
} from '@/features/resource-map/feature-filter';
import {
  featureAlert,
  featureRows,
  type PickResource,
  searchLabels,
  serverCandidates
} from '@/features/resource-map/feature-query';
import {
  CLASS_FIELD,
  filterFieldsOf,
  rangeBandsOf,
  rangeFieldOf,
  registeredFieldOf
} from '@/features/resource-map/filter-fields';
import { labelFieldsOf } from '@/features/resource-map/label-fields';
import { resourceSourceId } from '@/features/resource-map/resource-layers';
import { resourceStyle, themeChoices } from '@/features/resource-map/style-registry';
import { overlayMatcher, valueOverlaysOf } from '@/features/resource-map/value-overlays';
import { configureHttp } from '@/shared/http/configure';
import { required } from '@/shared/testing/required';
import { demoTileUrl } from './demo-resources';
import { decodeEnterprises, type DemoEnterprise, enterpriseFileSchema } from './enterprise-data';
import {
  DEMO_ENTERPRISE_CODE as CODE,
  DEMO_ENTERPRISE_NAME,
  DEMO_ENTERPRISE_TILESET,
  DEMO_ENTERPRISE_YEAR
} from './enterprise-resource';
import { createDemoAdapter } from './mock-backend';

// 企业点在 features/resource-map 几张登记表里的登记和 Mock 的数据对得上：数据或登记的写法不一样时，
// 地图上全画成"其他"、默认的过滤一家都不剩，单看登记表的检查查不出来

// 动态导入：类型检查不处理 520 KB 的 JSON
async function loadFile(): Promise<unknown> {
  const path = './enterprises.json';
  const module = (await import(/* @vite-ignore */ path)) as { default: unknown };
  return module.default;
}

// 颜色的色相（度）和饱和度（HSL）
function hueAndSaturation(hex: string): { hue: number; saturation: number } {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  if (chroma === 0) {
    return { hue: 0, saturation: 0 };
  }
  const sector = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return { hue: sector * 60, saturation: chroma / (1 - Math.abs(max + min - 1)) };
}

// 两个色相在色环上差几度
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

const raw = await loadFile();
const file = enterpriseFileSchema.parse(raw);
const enterprises = decodeEnterprises(raw, new Date(2026, 11, 1));
const [NORMAL] = file.statuses;
const ABNORMAL = file.statuses.slice(1);

type Properties = DemoEnterprise['properties'];

// 过滤条件编译一次，再对每家企业求值：和地图同一个表达式（featurePasses 每次都重新编译，3500 家太慢）
function passesWith(filter: FeatureFilter): (properties: Properties) => boolean {
  const compiled = featureFilter(required(filterExpression(CODE, filter), '过滤条件'), 'filter');
  return properties => compiled.filter({ zoom: 0 }, { type: 1, properties: { ...properties } });
}

const guidsWhere = (test: (properties: Properties) => boolean) =>
  enterprises.filter(({ properties }) => test(properties)).map(({ guid }) => guid);

const overlayOf = (id: string) => required(valueOverlaysOf(CODE).find(overlay => overlay.id === id), `叠加项 ${id}`);

// 分档字段：每家企业按地图的表达式通过了哪几档（应当正好一档），和按数值在 JS 里算的档不一样的
function misbanded(id: string): string[] {
  const bands = rangeBandsOf(required(rangeFieldOf(CODE, id), `分档字段 ${id}`));
  const keys = [...bands.map(({ key }) => key), OTHER_ITEM];
  const tests = keys.map(key => [key, passesWith({ [id]: [key] })] as const);
  const expected = (value: unknown) =>
    typeof value === 'number' && value >= 0
      ? (bands.findLast(({ min }) => value >= min)?.key ?? OTHER_ITEM)
      : OTHER_ITEM;
  return enterprises.flatMap(({ guid, properties }) => {
    const hits = tests.filter(([, test]) => test(properties)).map(([key]) => key);
    const want = expected(properties[id]);
    const right = hits.length === 1 && hits[0] === want;
    return right ? [] : [`${guid} ${String(properties[id])}：落在 ${hits.join('、')}，应为 ${want}`];
  });
}

// 过滤字段各项的名称
const filterLabels = (id: string) =>
  required(filterFieldsOf(CODE).find(field => field.id === id), `过滤字段 ${id}`).values.map(({ label }) => label);

// 分档字段各档的下限
const bandMins = (id: string) =>
  rangeBandsOf(required(rangeFieldOf(CODE, id), `分档字段 ${id}`)).map(({ min }) => min);

// 数据里这个属性的值有哪几种类型
const typesOf = (id: string) => [...new Set(enterprises.map(({ properties }) => typeof properties[id]))].toSorted();

// 详情有没有警示条
const alerted = (properties: Properties) => featureAlert(CODE, properties) !== null;

// 成立日期那一行
const foundedRow = (properties: Properties) => featureRows(CODE, properties).filled.find(({ key }) => key === 'clrq');

// 按登记的搜索字段拼条件，经 Mock 的接口搜，一次取全部（只看搜得到哪些，分页由 queries.test 管）
async function searched(keyword: string): Promise<FeatureRecord[]> {
  const spec = required(detailSpecOf(CODE)?.search, '企业点的搜索字段');
  const { conditions } = required(searchCondition(spec, keyword), `${keyword} 的搜索条件`);
  const page = await searchFeatures(DEMO_ENTERPRISE_TILESET, conditions, { pageNum: 1, pageSize: enterprises.length });
  return page.list;
}

// 搜索结果里列出来的 guid：同拥有者，按这个过滤条件经 serverCandidates 筛
function listedWith(filter: FeatureFilter): (records: readonly FeatureRecord[]) => string[] {
  const target: PickResource = {
    resource: {
      code: CODE,
      name: DEMO_ENTERPRISE_NAME,
      geometry: 'circle',
      years: [DEMO_ENTERPRISE_YEAR],
      categoryId: '基础库 / 城市细化监测',
      index: 0
    },
    year: DEMO_ENTERPRISE_YEAR,
    sourceId: resourceSourceId(CODE),
    layerCode: DEMO_ENTERPRISE_TILESET,
    filter
  };
  return records => serverCandidates(target, records).map(({ guid }) => guid);
}

describe('企业点的登记和 Mock 的数据', () => {
  it('按行业类别（hylb）配色：字典的取值就是数据的 33 个行业，先后一样；图例不出专题标签，分类字段叫行业类别', () => {
    const { color, themes } = resourceStyle(CODE);

    expect(color?.kind === 'values' ? [color.property, color.entries.map(entry => entry.value)] : null).toStrictEqual([
      'hylb',
      file.industries
    ]);
    expect(themes?.label).toBe('行业类别');
    expect(themeChoices(resourceStyle(CODE))).toStrictEqual([]);
    expect(filterFieldsOf(CODE)[0]).toMatchObject({ id: CLASS_FIELD, label: '行业类别' });
  });

  it('行业的颜色避开灰色（异常置灰）、叠加的红和选中的红：饱和度至少 0.3，色相离两种红至少 20 度', () => {
    const { color } = resourceStyle(CODE);
    const reds = ['#D6004A', '#F5222D'].map(hex => hueAndSaturation(hex).hue);
    const near = (color?.kind === 'values' ? color.entries : []).filter(({ color: hex }) => {
      const { hue, saturation } = hueAndSaturation(hex);
      return saturation < 0.3 || reds.some(red => hueGap(hue, red) < 20);
    });

    expect(hueAndSaturation(required(overlayOf('abnormal').tint, '异常的改色').color).saturation).toBeLessThan(0.3);
    expect(near.map(({ label, color: hex }) => `${label} ${hex}`)).toStrictEqual([]);
  });

  it('登记状态（djzt）的取值就是数据里的几种原文，默认只勾正常经营', () => {
    const field = registeredFieldOf(CODE, 'djzt');

    expect(field?.values).toStrictEqual(file.statuses);
    expect(field?.initial).toStrictEqual([NORMAL]);
  });

  it('第一次加入时只显示正常经营的企业：异常的、登记状态为空的都不显示', () => {
    const filter = defaultFilterOf(filterFieldsOf(CODE));
    const shown = enterprises.filter(({ properties }) => featurePasses(CODE, filter, properties));
    const blank = enterprises.filter(({ properties }) => properties.djzt === undefined);

    expect(blank.length).toBeGreaterThan(0);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBe(enterprises.filter(({ properties }) => properties.djzt === NORMAL).length);
  });

  it('过滤字段依次是行业类别、登记状态、优质企业标签、参保人数、注册资本；人数、资本按档，最后是"没有值"', () => {
    expect(filterFieldsOf(CODE).map(({ id, label }) => [id, label])).toStrictEqual([
      [CLASS_FIELD, '行业类别'],
      ['djzt', '登记状态'],
      ['yzqybq', '优质企业标签'],
      ['cbrs_num', '参保人数'],
      ['zczb_num', '注册资本']
    ]);
    expect(filterLabels('yzqybq')).toStrictEqual([...file.tags, '无标签']);
    expect(filterLabels('cbrs_num')).toStrictEqual(['10 人以下', '10～49 人', '50～99 人', '100 人以上', '没有值']);
    expect(filterLabels('zczb_num')).toStrictEqual(['100 万以下', '100～499 万', '500～999 万', '1000 万以上', '没有值']);
    // 档的边界和名称对得上
    expect([bandMins('cbrs_num'), bandMins('zczb_num')]).toStrictEqual([
      [0, 10, 50, 100],
      [0, 100, 500, 1000]
    ]);
    // 分档字段不当取值字段用，取值字段也不当分档
    expect([registeredFieldOf(CODE, 'cbrs_num'), rangeFieldOf(CODE, 'djzt')]).toStrictEqual([undefined, undefined]);
  });

  it('优质企业标签：取值就是数据的 4 种标签，按"/"的多值字段；只勾"无标签"时显示的正好是没有标签的企业', () => {
    const field = registeredFieldOf(CODE, 'yzqybq');
    const listed = guidsWhere(passesWith({ yzqybq: ['上市公司'] }));

    expect([field?.values, field?.separator]).toStrictEqual([file.tags, '/']);
    expect(guidsWhere(passesWith({ yzqybq: [OTHER_ITEM] }))).toStrictEqual(
      guidsWhere(({ yzqybq }) => yzqybq === undefined)
    );
    expect(listed.length).toBeGreaterThan(0);
    expect(listed).toStrictEqual(guidsWhere(({ yzqybq }) => String(yzqybq).split('/').includes('上市公司')));
  });

  it('参保人数、注册资本按档过滤：每家企业正好落在一档，和按数值算的一样；没有人数的算"没有值"，资本都有', () => {
    const unbanded = (id: string) => guidsWhere(passesWith({ [id]: [OTHER_ITEM] }));

    expect([typesOf('cbrs_num'), typesOf('zczb_num')]).toStrictEqual([['number', 'undefined'], ['number']]);
    expect(misbanded('cbrs_num')).toStrictEqual([]);
    expect(misbanded('zczb_num')).toStrictEqual([]);
    expect(unbanded('cbrs_num').length).toBeGreaterThan(0);
    expect(unbanded('cbrs_num')).toStrictEqual(guidsWhere(({ cbrs_num: count }) => count === undefined));
    // Mock 没有缺注册资本的，"没有值"一家也没有；改了生成工具时这里提醒
    expect(unbanded('zczb_num')).toStrictEqual([]);
  });

  it('异常：过滤的"异常"一组、详情的警示条、地图的置灰是同一组取值，按 MapLibre 求值对每一家企业结果一致', () => {
    const spec = required(detailSpecOf(CODE), '企业点的详情字段');
    const tint = overlayOf('abnormal');
    const greyed = overlayMatcher(tint);
    const grouped = passesWith({ djzt: ABNORMAL });
    const group = registeredFieldOf(CODE, 'djzt')?.groups?.find(({ name }) => name === '异常');

    expect(guidsWhere(properties => alerted(properties) !== greyed(properties))).toStrictEqual([]);
    expect(guidsWhere(properties => alerted(properties) !== grouped(properties))).toStrictEqual([]);
    expect(guidsWhere(alerted).length).toBeGreaterThan(0);
    expect(guidsWhere(alerted)).toStrictEqual(guidsWhere(({ djzt }) => ABNORMAL.includes(String(djzt))));
    expect([spec.alert?.field, tint.property]).toStrictEqual(['djzt', 'djzt']);
    expect([group?.keys, spec.alert?.values, tint.values]).toStrictEqual([ABNORMAL, ABNORMAL, ABNORMAL]);
    expect(featureAlert(CODE, { djzt: '异常：已注销' })).toBe('登记状态：异常：已注销');
  });

  it('优质企业的小标命中的正是有标签的企业，都是正常经营；默认过滤下看不到灰点，星都在', () => {
    const quality = overlayOf('quality');
    const starOn = overlayMatcher(quality);
    const starred = guidsWhere(starOn);
    const shown = passesWith(defaultFilterOf(filterFieldsOf(CODE)));
    const greyed = overlayMatcher(overlayOf('abnormal'));
    const shownGuids = new Set(guidsWhere(shown));

    expect(valueOverlaysOf(CODE).map(({ id }) => id)).toStrictEqual(['abnormal', 'quality']);
    expect([quality.property, quality.values, quality.separator]).toStrictEqual([
      'yzqybq',
      registeredFieldOf(CODE, 'yzqybq')?.values,
      '/'
    ]);
    expect(starred.length).toBeGreaterThan(0);
    expect(starred).toStrictEqual(guidsWhere(({ yzqybq }) => yzqybq !== undefined));
    expect(guidsWhere(properties => starOn(properties) && properties.djzt !== NORMAL)).toStrictEqual([]);
    expect(guidsWhere(properties => shown(properties) && greyed(properties))).toStrictEqual([]);
    expect(starred.filter(guid => !shownGuids.has(guid))).toStrictEqual([]);
  });

  it('成立日期下面一行"成立 N 年"：有成立日期的都有年数，0 年照写；没有成立日期的整行"-"', () => {
    const dated = enterprises.filter(({ properties }) => properties.clrq !== undefined);
    const undated = enterprises.filter(({ properties }) => properties.clrq === undefined);
    const wrong = dated.filter(
      ({ properties }) => foundedRow(properties)?.secondary !== `成立 ${String(properties.clnx)} 年`
    );
    const filled = undated.filter(({ properties }) => {
      const row = foundedRow(properties);
      return row?.value !== null || row.secondary !== undefined;
    });

    expect(wrong.map(({ guid }) => guid)).toStrictEqual([]);
    expect(dated.some(({ properties }) => properties.clnx === 0)).toBe(true);
    expect(undated.length).toBeGreaterThan(0);
    expect(filled.map(({ guid }) => guid)).toStrictEqual([]);
  });

  it('详情、标注、过滤、搜索登记的字段都是 Mock 给出的属性', () => {
    const given = new Set(enterprises.flatMap(({ properties }) => Object.keys(properties)));
    const spec = required(detailSpecOf(CODE), '企业点的详情字段');
    const used = [
      ...spec.title,
      ...spec.category,
      ...spec.fields.map(({ field }) => field),
      ...(spec.hidden ?? []),
      ...labelFieldsOf(CODE).map(({ field }) => field),
      ...filterFieldsOf(CODE).flatMap(({ id }) => (id === CLASS_FIELD ? [] : [id])),
      ...[spec.search?.name, spec.search?.code].flatMap(field => field ?? [])
    ];

    expect(spec.title).toStrictEqual(['qymc']);
    expect(spec.category).toStrictEqual(['hylb']);
    expect(labelFieldsOf(CODE).map(({ field }) => field)).toStrictEqual(['qymc', 'hylb']);
    expect(spec.search).toStrictEqual({ name: 'qymc', code: 'uscc' });
    expect(searchLabels(CODE)).toStrictEqual({ name: '企业名称', code: '统一社会信用代码' });
    expect(used.filter(field => !given.has(field))).toStrictEqual([]);
  });
});

describe('企业点的搜索（经 Mock 的接口，真实的 Mock 数据）', () => {
  beforeAll(() => {
    const adapter = createDemoAdapter({
      enterprises: () => Promise.resolve(enterprises),
      buildings: () => Promise.reject(new Error('不该读单体建筑的数据')),
      districtCodeAt: () => Promise.reject(new Error('不该判断所在的区县')),
      fallback: () => Promise.reject(new Error('不该交给默认的适配器'))
    });
    configureHttp({ mock: { adapter, mapUrl: demoTileUrl } });
  });

  afterAll(() => {
    configureHttp({});
  });

  it('每家企业按 18 位统一社会信用代码（小写也行）都只搜到它自己；默认过滤下列出的正是正常经营的', async () => {
    const listed = listedWith(defaultFilterOf(filterFieldsOf(CODE)));
    const results = await Promise.all(
      enterprises.map(async ({ guid, properties }) => {
        const found = await searched(String(properties.uscc).toLowerCase());
        return { guid, found: found.map(record => record.guid), listed: listed(found) };
      })
    );

    expect(
      results.filter(({ guid, found }) => found.length !== 1 || found[0] !== guid).map(({ guid }) => guid)
    ).toStrictEqual([]);
    expect(results.filter(({ listed: shown }) => shown.length > 0).map(({ guid }) => guid)).toStrictEqual(
      guidsWhere(({ djzt }) => djzt === NORMAL)
    );
  });

  it('按名称片段搜到名称里带它的企业；默认过滤下异常的、登记状态为空的都列不出，勾上"异常"一组才列出异常的', async () => {
    // 字号"众峰"的几家里正常经营、异常、登记状态为空的都有（重新生成数据以后先看下面第一条还成立）
    const keyword = '众峰';
    const named = (test: (properties: Properties) => boolean) =>
      guidsWhere(properties => String(properties.qymc).includes(keyword) && test(properties));
    const normal = named(({ djzt }) => djzt === NORMAL);
    const abnormal = named(({ djzt }) => ABNORMAL.includes(String(djzt)));
    const blank = named(({ djzt }) => djzt === undefined);

    const found = await searched(keyword);

    expect([normal.length > 0, abnormal.length > 0, blank.length > 0]).toStrictEqual([true, true, true]);
    expect(found.map(record => record.guid)).toStrictEqual(named(() => true));
    expect(listedWith(defaultFilterOf(filterFieldsOf(CODE)))(found)).toStrictEqual(normal);
    expect(listedWith({ djzt: ABNORMAL })(found)).toStrictEqual(abnormal);
  });
});
