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

function mountTree(search = '', added: readonly string[] = []) {
  const layers = useQueryLayers();
  added.forEach(code => layers.toggleAll(required(catalog.resources.get(code), code)));
  const wrapper = mount(ResourceYearTree, { props: { catalog, layers, search } });
  return { layers, wrapper };
}

const resourceRow = (wrapper: ReturnType<typeof mountTree>['wrapper'], code: string) =>
  wrapper.get(`[data-resource="${code}"]`);
const yearButtons = (wrapper: ReturnType<typeof mountTree>['wrapper'], code: string) =>
  resourceRow(wrapper, code).findAll('button');

describe('ResourceYearTree', () => {
  it('默认展开第一条路径；已加入资源时展开它们所在的分类，之后的加入不改展开', async () => {
    const expanded = (wrapper: ReturnType<typeof mountTree>['wrapper']) =>
      wrapper
        .findAll('.el-tree-node.is-expanded > .el-tree-node__content')
        .map(node => node.text());
    expect(expanded(mountTree().wrapper)).toStrictEqual(['基础库', '土地资源']);

    const { layers, wrapper } = mountTree('', ['szy_kt']);
    expect(expanded(wrapper)).toStrictEqual(['基础库', '水资源']);
    layers.toggleYear('bgdc_dltb', 2022);
    await nextTick();
    expect(expanded(wrapper)).toStrictEqual(['基础库', '水资源']);
  });

  it('没有资源的分类不显示', () => {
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

  it('名称后面的复选框三态：选了一部分是横杠；点这一行没全选时全选，全选时全不选', async () => {
    const { layers, wrapper } = mountTree();
    layers.toggleYear('csxhjctb_hydl', 2024);
    await nextTick();
    const row = resourceRow(wrapper, 'csxhjctb_hydl');
    const name = row.get('span[title="水域线层"]');
    expect(row.attributes('data-selection')).toBe('some');
    expect(row.find('.el-checkbox__input').classes()).toContain('is-indeterminate');
    // 同现状底图的资源树：复选框在名称后面，只是图形
    expect(name.element.compareDocumentPosition(row.get('.el-checkbox').element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(row.find('span[aria-hidden="true"] .el-checkbox').exists()).toBe(true);

    await name.trigger('click');
    expect(layers.entries.value.map(entry => entry.key)).toStrictEqual([
      'csxhjctb_hydl_2025',
      'csxhjctb_hydl_2023',
      'csxhjctb_hydl_2024'
    ]);
    expect(row.attributes('data-selection')).toBe('all');

    await name.trigger('click');
    expect(layers.entries.value).toStrictEqual([]);
    expect(row.attributes('data-selection')).toBe('none');
  });

  it('点资源名、行尾的空白都是全选；点标签不会再触发一次', async () => {
    const { layers, wrapper } = mountTree();
    await wrapper.get('span[title="水资源"]').trigger('click');
    await resourceRow(wrapper, 'szy_kt').get('span[title="坑塘"]').trigger('click');
    expect(layers.selectionOf(required(catalog.resources.get('szy_kt'), '坑塘'))).toBe('all');

    await required(yearButtons(wrapper, 'bgdc_dltb')[0], '地类图斑 2022').trigger('click');
    expect(layers.entries.value.map(entry => entry.key)).toStrictEqual(['bgdc_dltb_2022', 'szy_kt_2025']);
  });

  it('加入了没有只看复选框和标签，没有底色；读屏写加入了几年', async () => {
    const { layers, wrapper } = mountTree();
    const row = () => resourceRow(wrapper, 'csxhjctb_hydl');
    expect(row().text()).not.toContain('已加入');
    layers.toggleYear('csxhjctb_hydl', 2023);
    await nextTick();
    expect(row().classes().some(name => name.includes('selected'))).toBe(false);
    expect(row().text()).toContain('已加入部分年份');
    layers.toggleAll(required(catalog.resources.get('csxhjctb_hydl'), '水域线层'));
    await nextTick();
    expect(row().text()).toContain('已加入全部年份');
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

  it('首次挂载即带有搜索词时立即执行过滤（目录重开或异步加载后挂载不漏滤）', async () => {
    const { wrapper } = mountTree('坑塘');
    await flushPromises();
    expect(resourceRow(wrapper, 'szy_kt').isVisible()).toBe(true);
    expect(resourceRow(wrapper, 'csxhjctb_hydl').isVisible()).toBe(false);
  });

  it('搜索命中分类名时保留该分类下全部资源，且搜索不区分大小写', async () => {
    const data = resourceTreeData();
    const water = data[0]?.children.find(child => child.name === '水资源');
    if (water && 'children' in water) {
      water.children.push({
        code: 'szy_dem',
        name: 'DEM高程',
        geoType: 'Polygon',
        resource: '水资源',
        yearList: [2025]
      });
    }
    const customCatalog = buildCatalog(data as unknown as ResourceTreeCategory[], {});
    const layers = useQueryLayers();
    const wrapper = mount(ResourceYearTree, { props: { catalog: customCatalog, layers, search: '' } });

    // 搜分类名“水资源”：其下“坑塘”与“DEM高程”均保留，不出现空壳分类
    const nodeVisible = (code: string) => {
      const node = wrapper.get<HTMLElement>(`[data-key="resource:${code}"]`);
      return node.element.style.display !== 'none' && !node.classes().includes('is-hidden');
    };
    await wrapper.setProps({ search: '水资源' });
    await flushPromises();
    expect(nodeVisible('szy_kt')).toBe(true);
    expect(nodeVisible('szy_dem')).toBe(true);
    expect(nodeVisible('csxhjctb_hydl')).toBe(false);

    // 搜小写“dem”：能匹配大写“DEM高程”，同分类下不匹配的“坑塘”隐藏
    await wrapper.setProps({ search: 'dem' });
    await flushPromises();
    expect(nodeVisible('szy_dem')).toBe(true);
    expect(nodeVisible('szy_kt')).toBe(false);
  });
});
