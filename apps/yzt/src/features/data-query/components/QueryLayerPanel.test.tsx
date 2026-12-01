import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import type { ResourceTreeCategory } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { resourceTreeData } from '@/shared/resource-catalog/test-data';
import { useQueryLayers } from '../composables/useQueryLayers';
import { QueryLayerPanel } from './QueryLayerPanel';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };
const catalog = buildCatalog(resourceTreeData() as unknown as ResourceTreeCategory[], {});

function mountPanel() {
  const layers = useQueryLayers();
  const Page = defineComponent(() => {
    provideMap({ groups: [], camera: CAMERA });
    return () =>
      h(
        QueryLayerPanel,
        {
          catalog,
          status: 'ready',
          layers
        },
        { footer: () => [h('span', { 'data-slot': 'footer' }, '查询')] }
      );
  });
  return { wrapper: mount(Page), layers };
}

const rowOf = (wrapper: ReturnType<typeof mountPanel>['wrapper'], key: string) =>
  wrapper.get(`[data-current-row="${key}"]`);
const tool = (wrapper: ReturnType<typeof mountPanel>['wrapper'], key: string) => wrapper.get(`[data-tool="${key}"]`);

describe('QueryLayerPanel', () => {
  it('没有图层时一行说明；底栏由页面给出', () => {
    const { wrapper } = mountPanel();
    expect(wrapper.text()).toContain('可以在资源列表中选择多个图层查询');
    expect(wrapper.get('footer').text()).toBe('查询');
  });

  it('点年份标签加入图层：一行是名称、年份、筛选条件、移除；没登记字段的资源不能设条件', async () => {
    const { wrapper, layers } = mountPanel();
    await wrapper.get('[aria-label="地类图斑 2022"]').trigger('click');
    layers.toggleYear('csxhjctb_hydl', 2024);
    await nextTick();

    const parcel = rowOf(wrapper, 'bgdc_dltb_2022');
    expect(parcel.text()).toContain('地类图斑');
    expect(parcel.text()).toContain('2022');
    expect(parcel.get('[aria-label="地类图斑2022的筛选条件"]').attributes('disabled')).toBeUndefined();
    expect(rowOf(wrapper, 'csxhjctb_hydl_2024').get('[aria-label="水域线层2024的筛选条件"]').attributes()).toHaveProperty(
      'disabled'
    );
  });

  it('点筛选条件：选中这一行，在面板右边打开这个图层的条件；再点或点关闭收起', async () => {
    const { wrapper, layers } = mountPanel();
    layers.toggleYear('bgdc_dltb', 2022);
    layers.toggleYear('szy_kt', 2025);
    await nextTick();
    const button = rowOf(wrapper, 'bgdc_dltb_2022').get('[aria-label="地类图斑2022的筛选条件"]');

    await button.trigger('click');
    expect(layers.selected.value).toBe('bgdc_dltb_2022');
    expect(button.attributes('aria-pressed')).toBe('true');
    const popover = wrapper.get('[role="dialog"]');
    expect(popover.attributes('aria-label')).toBe('地类图斑2022的筛选条件');
    expect(popover.text()).toContain('地类图斑-2022');
    expect(popover.find('[data-condition="DLBM"]').exists()).toBe(true);

    await popover.get('[aria-label="关闭筛选条件"]').trigger('click');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    await button.trigger('click');
    await button.trigger('click');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });

  it('条件只改这个图层：删掉条件；移出图层时浮层关上', async () => {
    const { wrapper, layers } = mountPanel();
    layers.toggleYear('bgdc_dltb', 2022);
    await nextTick();
    await rowOf(wrapper, 'bgdc_dltb_2022').get('[aria-label="地类图斑2022的筛选条件"]').trigger('click');

    await wrapper.get('[aria-label="删除条件：地类编码"]').trigger('click');
    expect(layers.entries.value[0]?.conditions).toStrictEqual([]);
    expect(wrapper.get('[role="dialog"]').text()).toContain('没有条件时查询范围内的全部数据');

    layers.remove('bgdc_dltb_2022');
    await nextTick();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });

  it('移除', async () => {
    const { wrapper, layers } = mountPanel();
    layers.toggleYear('szy_kt', 2025);
    await nextTick();
    await rowOf(wrapper, 'szy_kt_2025').get('[aria-label="移除：坑塘2025"]').trigger('click');
    expect(layers.entries.value).toStrictEqual([]);
  });

  it('排序的工具栏：没有选中时不能用；对着选中的行，到头的不能用', async () => {
    const { wrapper, layers } = mountPanel();
    layers.toggleYear('a', 2025);
    layers.toggleYear('b', 2025);
    layers.toggleYear('c', 2025);
    layers.select(null);
    await nextTick();
    expect(['up', 'down', 'top', 'bottom'].map(key => tool(wrapper, key).attributes('aria-disabled'))).toStrictEqual([
      'true',
      'true',
      'true',
      'true'
    ]);

    await rowOf(wrapper, 'a_2025').trigger('click');
    expect(tool(wrapper, 'down').attributes('aria-disabled')).toBe('true');
    await tool(wrapper, 'top').trigger('click');
    expect(layers.entries.value.map(entry => entry.key)).toStrictEqual(['a_2025', 'c_2025', 'b_2025']);
    expect(tool(wrapper, 'up').attributes('aria-disabled')).toBe('true');
    expect(tool(wrapper, 'bottom').attributes('aria-disabled')).toBe('false');
  });
});
