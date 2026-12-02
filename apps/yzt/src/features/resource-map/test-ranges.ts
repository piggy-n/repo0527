import type { RangeBand } from './range-bands';
import type { ResourceStyle } from './style-registry';

// 测试用的数值分档配色：不依赖登记表里真实资源的数据。测试用 vi.mock 把它接到 resourceStyle 上
// （这个文件只导入类型，mock 的工厂里能导入）

/** 按数值分档配色的假资源 */
export const RANGED_CODE = 'test_ranged';

/**
 * 基本专题"得分"（score）四档：5 以下、5～19、20～59、60 以上，兜底不写叫法（"没有值"）；
 * 另一个专题"深度"（depth）两档，兜底叫"未测"
 */
export const RANGED_STYLE: ResourceStyle = {
  color: {
    kind: 'ranges',
    property: 'score',
    bands: [
      { label: '5 以下', color: '#C8E6C9' },
      { min: 5, label: '5～19', color: '#81C784' },
      { min: 20, label: '20～59', color: '#388E3C' },
      { min: 60, label: '60 以上', color: '#1B5E20' }
    ],
    fallback: '#BDBDBD'
  },
  themes: {
    label: '得分',
    others: [
      {
        id: 'depth',
        label: '深度',
        color: {
          kind: 'ranges',
          property: 'depth',
          bands: [
            { label: '浅', color: '#90CAF9' },
            { min: 3, label: '深', color: '#1565C0' }
          ],
          fallback: '#9E9E9E',
          otherLabel: '未测'
        }
      }
    ]
  }
};

/** 测试登记的样式，按 code；不是测试的资源时为 undefined */
export function testRangedStyle(code: string): ResourceStyle | undefined {
  return code === RANGED_CODE ? RANGED_STYLE : undefined;
}

/**
 * 分档哪里不合要求（过滤的分档字段、分档配色共用）：至少两档，第一档不写下限，后面的档都有下限、大于 0、
 * 比上一档大（档连续、不重叠）；where 写在每条前面
 */
export function bandProblems(where: string, bands: readonly RangeBand[]): string[] {
  const problems = bands.length < 2 ? [`${where}：至少要两档`] : [];
  for (const [index, { min }] of bands.entries()) {
    const nth = `第 ${index + 1} 档`;
    const previous = bands[index - 1]?.min ?? 0;
    if (index === 0) {
      if (min !== undefined) {
        problems.push(`${where}：第一档不写下限`);
      }
    } else if (min === undefined) {
      problems.push(`${where}：${nth}没有下限`);
    } else if (!Number.isFinite(min) || min <= 0) {
      problems.push(`${where}：${nth}的下限 ${min} 要大于 0`);
    } else if (min <= previous) {
      problems.push(`${where}：${nth}的下限 ${min} 不大于上一档的 ${previous}`);
    }
  }
  return problems;
}
