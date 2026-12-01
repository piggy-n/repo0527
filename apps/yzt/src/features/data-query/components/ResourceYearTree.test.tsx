import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { nextTick } from 'vue';
import type { ResourceTreeCategory } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { resourceTreeData } from '@/shared/resource-catalog/test-data';
import { required } from '@/shared/testing/required';
import { useQueryLayers } from '../composables/useQueryLayers';
import { ResourceYearTree } from './ResourceYearTree';

// 测试数据：水域线层有 2023～2025 三年，其余资源各一年；海洋资源、公共库下面没有资源
const catalog = buildCatalog(resourceTreeData() as unknown as ResourceTreeCategory[], {});

function mountTree(search = '') {
  const layers = useQueryLayers();
  const wrapper = mount(ResourceYearTree, { props: { catalog, layers, search } });
  return { layers, wrapper };
}

const resourceRow = (wrapper: ReturnType<typeof mountTree>['wrapper'], code: string) =>
  wrapper.get(`[data-resource="${code}"]`);
const yearButtons = (wrapper: ReturnType<typeof mountTree>['wrapper'], code: string) =>
  resourceRow(wrapper, code).findAll('button');

describe('ResourceYearTree', () => {
  it('分类全部展开；没有资源的分类不显示', () => {
    const { wrapper } = mountTree();
    const text = wrapper.text();

    expect(text).toContain('基础库');
    expect(text).toContain('土地资源');
    expect(text).toContain('三区三线');
    expect(text).not.toContain('海洋资源');
    expect(text).not.toContain('公共库');
    expect(wrapper.find('[data-resource="csxhjctb_hydl"]').exists()).toBe(true);
  });

  it('资源名下面是它全部年份的标签，新的在前', () => {
    const { wrapper } = mountTree();
    expect(yearButtons(wrapper, 'csxhjctb_hydl').map(button => button.text())).toStrictEqual(['2025', '2024', '2023']);
  });

  it('点年份标签加入或移出这一年，标签显示按下', async () => {
    const { layers, wrapper } = mountTree();
    const button = required(yearButtons(wrapper, 'csxhjctb_hydl')[1], '2024 的标签');

    await button.trigger('click');
    expect(layers.entries.value.map(entry => entry.key)).toStrictEqual(['csxhjctb_hydl_2024']);
    expect(button.attributes('aria-pressed')).toBe('true');

    await button.trigger('click');
    expect(layers.entries.value).toStrictEqual([]);
    expect(button.attributes('aria-pressed')).toBe('false');
  });

  it('复选框三态：选了一部分是横杠；没全选时点了全选，全选时点了全不选', async () => {
    const { layers, wrapper } = mountTree();
    layers.toggleYear('csxhjctb_hydl', 2024);
    await nextTick();
    const row = resourceRow(wrapper, 'csxhjctb_hydl');
    expect(row.attributes('data-selection')).toBe('some');
    expect(row.find('.el-checkbox__input').classes()).toContain('is-indeterminate');

    await row.get('input[type="checkbox"]').setValue(true);
    expect(layers.entries.value.map(entry => entry.key)).toStrictEqual([
      'csxhjctb_hydl_2025',
      'csxhjctb_hydl_2023',
      'csxhjctb_hydl_2024'
    ]);
    expect(row.attributes('data-selection')).toBe('all');

    await row.get('input[type="checkbox"]').setValue(false);
    expect(layers.entries.value).toStrictEqual([]);
    expect(row.attributes('data-selection')).toBe('none');
  });

  it('点资源名同点复选框；点标签不会再触发一次', async () => {
    const { layers, wrapper } = mountTree();
    await resourceRow(wrapper, 'szy_kt').get('span[title="坑塘"]').trigger('click');
    expect(layers.selectionOf(required(catalog.resources.get('szy_kt'), '坑塘'))).toBe('all');

    await required(yearButtons(wrapper, 'bgdc_dltb')[0], '地类图斑 2022').trigger('click');
    expect(layers.entries.value.map(entry => entry.key)).toStrictEqual(['bgdc_dltb_2022', 'szy_kt_2025']);
  });

  it('加入了至少一年的资源整块标记为选中', async () => {
    const { layers, wrapper } = mountTree();
    expect(resourceRow(wrapper, 'csxhjctb_hydl').classes().some(name => name.includes('selected'))).toBe(false);
    layers.toggleYear('csxhjctb_hydl', 2023);
    await nextTick();
    expect(resourceRow(wrapper, 'csxhjctb_hydl').classes().some(name => name.includes('selected'))).toBe(true);
  });

  it('搜索：只留名称匹配的资源和它们的分类', async () => {
    const { wrapper } = mountTree();
    await wrapper.setProps({ search: '坑塘' });
    // ElTree 的过滤是异步逐层做的
    await flushPromises();

    expect(resourceRow(wrapper, 'szy_kt').isVisible()).toBe(true);
    expect(resourceRow(wrapper, 'csxhjctb_hydl').isVisible()).toBe(false);
    const shown = wrapper.findAll('.el-tree-node__content').filter(node => node.isVisible());
    expect(shown.map(node => node.text())).toStrictEqual(['基础库', '水资源', '坑塘2025']);
  });
});
