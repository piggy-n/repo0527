import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { yearColor } from '@/features/resource-map/year-styles';
import { required } from '@/shared/testing/required';
import { SwipeYearTags } from './SwipeYearTags';

// jsdom 把内联的 HEX 颜色读成 rgb()
const hexToRgb = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
};

const ENTRIES = {
  left: [
    { code: 'a', name: '甲', year: 2023 },
    { code: 'b', name: '名称很长的乙图层', year: 2023 }
  ],
  right: [{ code: 'a', name: '甲', year: 2025 }]
};

const mountTags = (props: Partial<{ open: boolean; position: number; entries: typeof ENTRIES }> = {}) =>
  mount(SwipeYearTags, {
    props: { entries: ENTRIES, position: 0.5, width: 1440, bounds: { left: 360, right: 1100 }, ...props }
  });

describe('SwipeYearTags', () => {
  it('收起时每侧一行去重的年份，挨着分隔条；不列图层', () => {
    const wrapper = mountTags();
    const left = wrapper.get('[data-swipe-tags="left"]');
    const right = wrapper.get('[data-swipe-tags="right"]');

    expect(left.text()).toBe('2023');
    expect(right.text()).toBe('2025');
    expect(left.attributes('style')).toContain('right: 732px');
    expect(right.attributes('style')).toContain('left: 732px');
    expect(wrapper.find('li').exists()).toBe(false);
    expect(left.get('button').attributes('aria-expanded')).toBe('false');
  });

  it('展开时每行 色块 · 年份 · 图层名，名称悬停看全名；点按钮发出切换', async () => {
    const wrapper = mountTags({ open: true });
    const rows = wrapper.get('[data-swipe-tags="left"]').findAll('li');

    expect(rows.map(row => row.text())).toStrictEqual(['2023甲', '2023名称很长的乙图层']);
    expect(required(rows[1], '第二行').get('[title]').attributes('title')).toBe('名称很长的乙图层');
    const swatch = required(rows[0], '第一行').get('i').element as HTMLElement;
    expect(swatch.style.backgroundColor).toBe(hexToRgb(yearColor(2023)));

    await wrapper.get('[data-swipe-tags="right"] button').trigger('click');
    expect(wrapper.emitted('update:open')).toStrictEqual([[false]]);
  });

  it('一侧没有对比的年份、放不下时这一侧不显示', () => {
    expect(mountTags({ entries: { left: [], right: ENTRIES.right } }).find('[data-swipe-tags="left"]').exists()).toBe(
      false
    );
    // 分隔条离资源面板太近
    const near = mountTags({ position: 0.3 });
    expect(near.find('[data-swipe-tags="left"]').exists()).toBe(false);
    expect(near.find('[data-swipe-tags="right"]').exists()).toBe(true);
  });
});
