// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { bandKeysOf, type RangeBand } from './range-bands';

// 三档：5 以下、5～19、20 以上
const BANDS: readonly RangeBand[] = [{ label: '低' }, { min: 5, label: '中' }, { min: 20, label: '高' }];

describe('bandKeysOf：分档的键', () => {
  it('第一档从 0 起，键按本档和下一档的下限写，最后一档没有上限', () => {
    expect(bandKeysOf(BANDS)).toStrictEqual([
      { key: '0-5', label: '低', min: 0 },
      { key: '5-20', label: '中', min: 5 },
      { key: '20-', label: '高', min: 20 }
    ]);
  });

  it('键只看边界：改叫法时不变，改了一个边界时它两边的档都变', () => {
    const renamed = bandKeysOf([{ label: '少' }, { min: 5, label: '中等' }, { min: 20, label: '多' }]);
    expect(renamed.map(({ key }) => key)).toStrictEqual(['0-5', '5-20', '20-']);

    const moved = bandKeysOf([{ label: '低' }, { min: 8, label: '中' }, { min: 20, label: '高' }]);
    expect(moved.map(({ key }) => key)).toStrictEqual(['0-8', '8-20', '20-']);
  });

  it('档上别的字段原样带着（配色的颜色）', () => {
    const colored = bandKeysOf([
      { label: '低', color: '#111111' },
      { min: 5, label: '高', color: '#222222' }
    ]);
    expect(colored).toStrictEqual([
      { key: '0-5', label: '低', min: 0, color: '#111111' },
      { key: '5-', label: '高', min: 5, color: '#222222' }
    ]);
  });
});
