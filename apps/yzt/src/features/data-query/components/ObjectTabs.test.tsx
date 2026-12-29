import { flushPromises, mount } from '@vue/test-utils';
import { ElTooltip } from 'element-plus';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RESULT_COLORS } from '../result-layers';
import { type ObjectTab, ObjectTabs } from './ObjectTabs';

const makeTab = (index: number, label = `地类图斑 ${2020 + index}`): ObjectTab => ({
  key: `layer_${index}`,
  label,
  color: RESULT_COLORS[0]
});

describe('ObjectTabs', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn<() => void>();
  });

  it('展开后页签减至 1 个时自动收起，不残留无意义的收起按钮；标签文本变化会重新测量溢出', async () => {
    const wrapper = mount(ObjectTabs, {
      props: { tabs: [makeTab(1), makeTab(2), makeTab(3)], current: 'layer_1', label: '测试页签' }
    });
    const list = wrapper.get('[role="tablist"]').element;
    let simulatedScrollWidth = 400;
    Object.defineProperty(list, 'clientWidth', { configurable: true, get: () => 200 });
    Object.defineProperty(list, 'scrollWidth', { configurable: true, get: () => simulatedScrollWidth });

    // 先触发重测让溢出控制栏出现，再点击展开全部
    await wrapper.setProps({ tabs: [makeTab(1), makeTab(2), makeTab(3), makeTab(4)] });
    await flushPromises();
    const expandButton = wrapper.get('button[aria-label="展开全部"]');
    await expandButton.trigger('click');
    expect(wrapper.find('button[aria-label="收起"]').exists()).toBe(true);

    // 页签减至 1 个时自动退出展开状态，不再残留“收起”箭头
    simulatedScrollWidth = 100;
    await wrapper.setProps({ tabs: [makeTab(1)] });
    await flushPromises();
    expect(wrapper.find('button[aria-label="收起"]').exists()).toBe(false);
    expect(wrapper.find('button[aria-label="展开全部"]').exists()).toBe(false);

    // 个数不变但标签文本变长溢出时重新测量并出现展开按钮
    await wrapper.setProps({ tabs: [makeTab(1, '短'), makeTab(2, '短')] });
    await flushPromises();
    expect(wrapper.find('button[aria-label="展开全部"]').exists()).toBe(false);
    simulatedScrollWidth = 360;
    await wrapper.setProps({ tabs: [makeTab(1, '很长的中文资源名称 2022'), makeTab(2, '另一个很长的资源名称 2023')] });
    await flushPromises();
    expect(wrapper.find('button[aria-label="展开全部"]').exists()).toBe(true);
  });

  it('开启 removable 时每个页签后显示 × 按钮，点击仅触发 remove 不误触发 select', async () => {
    const wrapper = mount(ObjectTabs, {
      props: {
        tabs: [makeTab(1), makeTab(2)],
        current: 'layer_1',
        label: '可移除页签',
        removable: true
      }
    });

    await wrapper.get('button[aria-label="移除页签：地类图斑 2022"]').trigger('click');
    expect(wrapper.emitted('remove')).toStrictEqual([['layer_2']]);
    expect(wrapper.emitted('select')).toBeUndefined();

    await wrapper.get('[data-object-tab="layer_2"]').trigger('click');
    expect(wrapper.emitted('select')).toStrictEqual([['layer_2']]);
  });

  it('带属性条件的页签显示筛选微标且不附带组件或原生重复提示，移除按钮使用统一组件 Tooltip', () => {
    const wrapper = mount(ObjectTabs, {
      props: {
        tabs: [
          {
            key: 'layer_1',
            label: '地类图斑 2025',
            color: RESULT_COLORS[0],
            filtered: true
          },
          { key: 'layer_2', label: '城镇村等用地 2025', color: RESULT_COLORS[1], filtered: false }
        ],
        current: 'layer_1',
        label: '查询结果的对象',
        removable: true
      }
    });

    const first = wrapper.get('[data-object-tab="layer_1"]');
    const second = wrapper.get('[data-object-tab="layer_2"]');
    const badge = first.get('[data-tab-filtered]');
    expect(badge.attributes('title')).toBeUndefined();
    expect(first.attributes('title')).toBeUndefined();
    expect(second.find('[data-tab-filtered]').exists()).toBe(false);
    expect(second.attributes('title')).toBeUndefined();
    // 仅 2 个移除按钮带统一 ElTooltip，漏斗微标不再套用组件 Tooltip
    const tooltips = wrapper.findAllComponents(ElTooltip);
    expect(tooltips).toHaveLength(2);
    expect(tooltips.every(tip => tip.props('content') === '移除' && tip.props('hideAfter') === 0)).toBe(true);
    expect(wrapper.get('button[aria-label="移除页签：地类图斑 2025"]').attributes('title')).toBeUndefined();
  });
});
