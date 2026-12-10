import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, shallowRef } from 'vue';
import type { QueryScope, QueryScopeOwner, ScopeOption } from '../composables/useQueryScope';
import { ScopeStep } from './ScopeStep';

// 只用到界面读的状态和几个操作
function fakeScope(
  option: ScopeOption,
  active: 'rectangle' | 'polygon' | null = null,
  currentScope: QueryScope | null = null,
  summaryText = '江苏省'
) {
  const stopDrawing = vi.fn<() => void>();
  const choose = vi.fn<(option: ScopeOption) => void>();
  const chooseFile = vi.fn<(file: File) => void>();
  const scope = {
    draw: { active: shallowRef(active) },
    scope: computed(() => currentScope),
    option: computed(() => option),
    region: shallowRef(null),
    summary: computed(() => ({ option, text: summaryText })),
    choose,
    chooseFile,
    setRegion: vi.fn<(code: string | null) => void>(),
    stopDrawing
  } as unknown as QueryScopeOwner;
  return { scope, stopDrawing, choose, chooseFile };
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

  it('点击 shp 只打开文件框不提前清掉原范围；未选文件占位与重选/重绘入口可用', async () => {
    const { scope, choose } = fakeScope('region');
    const wrapper = mount(ScopeStep, { props: { scope } });
    const input = wrapper.get<HTMLInputElement>('input[type="file"]').element;
    const clickSpy = vi.spyOn(input, 'click').mockImplementation(() => undefined);

    const shpRadio = wrapper.findAll('[role="radio"]').find(radio => radio.text() === 'shp');
    await shpRadio?.trigger('click');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(choose).not.toHaveBeenCalled();

    // 若处于 shp 待选文件状态，渲染明确的选择按钮而非空白
    const pending = mount(ScopeStep, { props: { scope: fakeScope('shp').scope } });
    expect(pending.text()).toContain('+ 选择 shp 文件');

    // 已画好范围或已选 shp 时，状态条提供“重绘”/“重选”按钮
    const drawn = fakeScope(
      'rectangle',
      null,
      {
        kind: 'shape',
        shape: { kind: 'rectangle', polygon: { type: 'Polygon', coordinates: [] }, pixelSize: 1 }
      },
      '框选区域'
    );
    const drawnWrapper = mount(ScopeStep, { props: { scope: drawn.scope } });
    const redraw = drawnWrapper.findAll('button').find(button => button.text() === '重绘');
    expect(redraw).toBeDefined();
    await redraw?.trigger('click');
    expect(drawn.choose).toHaveBeenCalledWith('rectangle');

    const shpFile = new File(['zip'], 'scope.zip');
    const uploaded = mount(ScopeStep, {
      props: { scope: fakeScope('shp', null, { kind: 'shp', file: { id: 1, file: shpFile } }, 'scope.zip').scope }
    });
    expect(uploaded.text()).toContain('重选');
  });
});
