// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { SWIPE_TAG_MAX, summaryYears, swipeTagRooms } from './swipe-year-tags';

describe('swipeTagRooms', () => {
  const bounds = { left: 360, right: 1200 };

  it('两侧各到分隔条留一个间距，最宽 320', () => {
    expect(swipeTagRooms(720, bounds)).toStrictEqual({ left: SWIPE_TAG_MAX, right: SWIPE_TAG_MAX });
    expect(swipeTagRooms(600, bounds)).toStrictEqual({ left: 228, right: SWIPE_TAG_MAX });
  });

  it('空位不到 96 的一侧不显示', () => {
    expect(swipeTagRooms(460, bounds)).toStrictEqual({ left: null, right: SWIPE_TAG_MAX });
    expect(swipeTagRooms(1100, bounds).right).toBeNull();
    // 正好 96 时还显示
    expect(swipeTagRooms(468, bounds).left).toBe(96);
  });
});

describe('summaryYears', () => {
  const years = [2019, 2020, 2021, 2022, 2023, 2024, 2025];

  it('放得下时全写', () => {
    expect(summaryYears([2023, 2025], 200)).toStrictEqual({ shown: [2023, 2025], more: 0 });
  });

  it('放不下时留一个位置写 +N', () => {
    expect(summaryYears(years, 320)).toStrictEqual({ shown: [2019, 2020, 2021, 2022, 2023], more: 2 });
  });

  it('再窄也至少写一年', () => {
    expect(summaryYears(years, 96)).toStrictEqual({ shown: [2019], more: 6 });
  });
});
