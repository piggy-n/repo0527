// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { detailSpecOf } from '@/features/resource-map/detail-fields';
import { defaultFilterOf, featurePasses } from '@/features/resource-map/feature-filter';
import { CLASS_FIELD, filterFieldsOf, registeredFieldOf } from '@/features/resource-map/filter-fields';
import { labelFieldsOf } from '@/features/resource-map/label-fields';
import { resourceStyle, themeChoices } from '@/features/resource-map/style-registry';
import { required } from '@/shared/testing/required';
import { decodeEnterprises, enterpriseFileSchema } from './enterprise-data';
import { DEMO_ENTERPRISE_CODE as CODE } from './enterprise-resource';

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

    expect(hueAndSaturation('#9AA0A6').saturation).toBeLessThan(0.3);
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

  it('详情、标注、过滤登记的字段都是 Mock 给出的属性', () => {
    const given = new Set(enterprises.flatMap(({ properties }) => Object.keys(properties)));
    const spec = required(detailSpecOf(CODE), '企业点的详情字段');
    const used = [
      ...spec.title,
      ...spec.category,
      ...spec.fields.map(({ field }) => field),
      ...(spec.hidden ?? []),
      ...labelFieldsOf(CODE).map(({ field }) => field),
      ...filterFieldsOf(CODE).flatMap(({ id }) => (id === CLASS_FIELD ? [] : [id]))
    ];

    expect(spec.title).toStrictEqual(['qymc']);
    expect(spec.category).toStrictEqual(['hylb']);
    expect(labelFieldsOf(CODE).map(({ field }) => field)).toStrictEqual(['qymc', 'hylb']);
    expect(used.filter(field => !given.has(field))).toStrictEqual([]);
  });
});
