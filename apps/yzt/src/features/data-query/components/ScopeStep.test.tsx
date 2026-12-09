import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, shallowRef } from 'vue';
import type { QueryScopeOwner, ScopeOption } from '../composables/useQueryScope';
import { ScopeStep } from './ScopeStep';

// 只用到界面读的状态和几个操作
function fakeScope(option: ScopeOption, active: 'rectangle' | 'polygon' | null = null) {
  const stopDrawing = vi.fn<() => void>();
  const choose = vi.fn<(option: ScopeOption) => void>();
  const scope = {
    draw: { active: shallowRef(active) },
    scope: computed(() => null),
    option: computed(() => option),
    region: shallowRef(null),
    summary: computed(() => ({ option, text: '江苏省' })),
    choose,
    chooseFile: vi.fn<(file: File) => void>(),
    setRegion: vi.fn<(code: string | null) => void>(),
    stopDrawing
  } as unknown as QueryScopeOwner;
  return { scope, stopDrawing, choose };
}

describe('ScopeStep', () => {
  it('四个选项，没有全省；行政区默认显示江苏省', async () => {
    const { scope } = fakeScope('region');
    const wrapper = mount(ScopeStep, { props: { scope } });
    expect(wrapper.findAll('[role="radio"]').map(radio => radio.text())).toStrictEqual([
      '行政区',
      '框选',
      '多边形',
      'shp'
    ]);
    // 级联选择框的文字在挂载后的下一轮才填上
    await vi.waitFor(() => expect(wrapper.get<HTMLInputElement>('.el-cascader input').element.value).toBe('江苏省'));
  });

  it('画的时候提示在地图上绘制；取消回到行政区', async () => {
    const { scope, choose } = fakeScope('rectangle', 'rectangle');
    const wrapper = mount(ScopeStep, { props: { scope } });
    expect(wrapper.text()).toContain('请在地图上绘制矩形');
    const cancel = wrapper.findAll('button').find(button => button.text() === '取消');
    await cancel?.trigger('click');
    expect(choose).toHaveBeenCalledWith('region');
  });

  it('卸载时（清空查询对象、换页签、选资源、收起面板）结束绘制', () => {
    const { scope, stopDrawing } = fakeScope('polygon', 'polygon');
    const wrapper = mount(ScopeStep, { props: { scope } });
    expect(wrapper.text()).toContain('请在地图上绘制多边形');
    expect(stopDrawing).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(stopDrawing).toHaveBeenCalledTimes(1);
  });
});
