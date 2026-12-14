import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import { ElOption, ElSelect } from 'element-plus';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, ref, shallowRef, type VNode } from 'vue';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import { type ResourceLayers, useResourceLayers } from '../composables/useResourceLayers';
import { type ResourceSymbols, useResourceSymbols } from '../composables/useResourceSymbols';
import { CLASS_FIELD } from '../filter-fields';
import { THEMED_CODE } from '../test-themes';
import { FeatureFilter } from './FeatureFilter';
import { LayerLegend } from './LayerLegend';
import { ResourceLegend } from './ResourceLegend';
import { BASE_THEME_KEY } from './ThemeTabs';

// 专题用测试的登记（test-themes.ts）：样式和过滤字段，不依赖真实资源登记的专题
vi.mock('../style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('../style-registry')>();
  const themes = await import('../test-themes');
  return {
    ...actual,
    resourceStyle: (code: string) => (code === themes.THEMED_CODE ? themes.THEMED_STYLE : actual.resourceStyle(code))
  };
});
vi.mock('../filter-fields', async importOriginal => {
  const actual = await importOriginal<typeof import('../filter-fields')>();
  const { OTHER_ITEM } = await import('../classification');
  const themes = await import('../test-themes');
  const registered = (code: string) => (code === themes.THEMED_CODE ? themes.THEMED_FIELDS : []);
  return {
    ...actual,
    registeredFieldOf: (code: string, id: string) =>
      code === themes.THEMED_CODE
        ? registered(code).find(field => field.property === id)
        : actual.registeredFieldOf(code, id),
    filterFieldsOf: (code: string) => [
      ...actual.filterFieldsOf(code),
      ...registered(code).map(({ property, label, values }) => ({
        id: property,
        label,
        values: [...values.map(value => ({ key: value, label: value })), { key: OTHER_ITEM, label: '未列出的取值' }]
      }))
    ]
  };
});

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };

// 登记了专题的面和没登记专题的线（按取值配色）
const CATALOG = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [
      { code: THEMED_CODE, name: '专题面', geoType: 'Polygon', yearList: [2026] },
      { code: 'csxhjctb_hydl', name: '水域线层', geoType: 'Line', yearList: [2025] }
    ]
  }
]);

// 页面同样的两个拥有者，加入两个资源；render 给出右侧"图例"页、图层浮层的图例或过滤
function mountWith(render: (layers: ResourceLayers, symbols: ResourceSymbols) => VNode) {
  let layersOwner: ResourceLayers | undefined;
  let symbolsOwner: ResourceSymbols | undefined;
  const Page = defineComponent(() => {
    const map = provideMap({ groups: ['resources'], camera: CAMERA });
    const catalog = shallowRef(CATALOG);
    const symbols = useResourceSymbols({ catalog });
    const layers = useResourceLayers(map, { catalog, tileBase: 'http://localhost/tiles/', symbols });
    layers.add([THEMED_CODE, 'csxhjctb_hydl']);
    layersOwner = layers;
    symbolsOwner = symbols;
    return () => render(layers, symbols);
  });
  const wrapper = mount(Page);
  return {
    wrapper,
    layers: required(layersOwner, '资源图层的拥有者'),
    symbols: required(symbolsOwner, '符号的拥有者')
  };
}

const tabsOf = (wrapper: VueWrapper, code: string) =>
  wrapper.findAll(`[data-legend="${code}"] [data-legend-theme], [data-layer-legend="${code}"] [data-legend-theme]`);
const selectedTab = (wrapper: VueWrapper) =>
  wrapper.findAll('[data-legend-theme]').find(tab => tab.attributes('aria-selected') === 'true')?.text();
const valuesOf = (wrapper: VueWrapper) => wrapper.findAll('[data-value]').map(item => item.attributes('data-value'));
const picker = (wrapper: VueWrapper) =>
  required(
    wrapper.findAllComponents(ElSelect).find(item => item.props('ariaLabel') === '选择要修改的类别'),
    '类别下拉'
  );

describe('专题标签（右侧"图例"页）', () => {
  it('登记了专题、按类别配色、展开时在子图例最上面一行；只写专题名，当前专题选中；没登记专题的资源没有', () => {
    const { wrapper } = mountWith((layers, symbols) => <ResourceLegend layers={layers} symbols={symbols} />);

    const content = required(wrapper.get(`[data-legend="${THEMED_CODE}"]`).element.lastElementChild, '展开的内容');
    expect(content.firstElementChild?.hasAttribute('data-legend-themes')).toBe(true);
    expect(tabsOf(wrapper, THEMED_CODE).map(tab => tab.text())).toStrictEqual(['类型', '阶段', '标签']);
    expect(tabsOf(wrapper, THEMED_CODE).map(tab => tab.attributes('aria-selected'))).toStrictEqual([
      'true',
      'false',
      'false'
    ]);
    expect(wrapper.get('[data-legend-themes]').attributes('role')).toBe('tablist');
    expect(tabsOf(wrapper, 'csxhjctb_hydl')).toHaveLength(0);
  });

  it('点了立即切换：子图例换成这个专题的类别，再点基本专题回来；点选中的不动', async () => {
    const { wrapper, symbols } = mountWith((layers, owner) => <ResourceLegend layers={layers} symbols={owner} />);
    expect(valuesOf(wrapper).slice(0, 3)).toStrictEqual(['a', 'b', '$other']);

    await wrapper.get('[data-legend-theme="stage"]').trigger('click');
    expect(symbols.themeOf(THEMED_CODE)).toBe('stage');
    expect(selectedTab(wrapper)).toBe('阶段');
    expect(valuesOf(wrapper).slice(0, 4)).toStrictEqual(['传统', '新兴', '未来', '$other']);
    // 没进样式设置
    expect(wrapper.find('[data-legend-settings]').exists()).toBe(false);

    const overrides = symbols.overrides.value;
    await wrapper.get('[data-legend-theme="stage"]').trigger('click');
    expect(symbols.overrides.value).toBe(overrides);

    await wrapper.get(`[data-legend-theme="${BASE_THEME_KEY}"]`).trigger('click');
    expect(symbols.themeOf(THEMED_CODE)).toBeUndefined();
    expect(symbols.overrides.value.has(THEMED_CODE)).toBe(false);
  });

  it('统一配色时没有专题标签（没有子图例）', async () => {
    const { wrapper, symbols } = mountWith((layers, owner) => <ResourceLegend layers={layers} symbols={owner} />);
    symbols.setMode(THEMED_CODE, 'uniform');
    await nextTick();

    expect(wrapper.find('[data-legend-themes]').exists()).toBe(false);
  });

  it('样式设置的类别列当前专题的类别，编辑器对着这个专题的取值；切专题时之前选的类别清掉', async () => {
    const { wrapper } = mountWith((layers, owner) => <ResourceLegend layers={layers} symbols={owner} />);
    // 在基本专题里点了"其他"进设置，再返回；两个专题都有"其他"（键 $other）
    await wrapper.get('[data-value="$other"] button').trigger('click');
    expect(picker(wrapper).props('modelValue')).toBe('$other');
    await required(wrapper.findAll('button').find(item => item.text() === '返回图例'), '返回图例').trigger('click');

    await wrapper.get('[data-legend-theme="stage"]').trigger('click');
    await wrapper.get(`[data-legend="${THEMED_CODE}"] [data-legend-settings-button]`).trigger('click');
    expect(picker(wrapper).props('modelValue')).toBe('传统');
    const editor = wrapper.get('[data-symbol-editor]');
    expect(editor.attributes('data-symbol-editor')).toBe('传统');
    expect(editor.attributes('data-symbol-theme')).toBe('stage');
    const options = picker(wrapper)
      .findAllComponents(ElOption)
      .map(option => option.props('value'));
    expect(options).toStrictEqual(['传统', '新兴', '未来', '$other']);
    // 下拉框前面是选中这一类的符号，按这个专题取
    expect(picker(wrapper).find('[data-swatch]').exists()).toBe(true);
  });

  it('改过专题算改过："恢复整个图层默认"可以点，点了回到基本专题', async () => {
    const { wrapper, symbols } = mountWith((layers, owner) => <ResourceLegend layers={layers} symbols={owner} />);
    await wrapper.get('[data-legend-theme="stage"]').trigger('click');
    await wrapper.get(`[data-legend="${THEMED_CODE}"] [data-legend-settings-button]`).trigger('click');

    const reset = wrapper.get('button[aria-label="恢复专题面整个图层的默认符号"]');
    expect(reset.attributes('disabled')).toBeUndefined();
    await reset.trigger('click');
    expect(symbols.themeOf(THEMED_CODE)).toBeUndefined();
  });
});

// 图层的图例浮层：标题栏的"样式设置"按下时是样式设置
function mountLayer() {
  const configuring = ref(false);
  const mounted = mountWith((layers, symbols) => (
    <LayerLegend
      layers={layers}
      symbols={symbols}
      code={THEMED_CODE}
      configuring={configuring.value}
      onUpdate:configuring={(value: boolean) => (configuring.value = value)}
    />
  ));
  return { ...mounted, configuring };
}

describe('专题标签（图层的图例浮层）', () => {
  it('子图例最上面一行，点了切换；样式设置里没有，类别列当前专题的', async () => {
    const { wrapper, symbols, configuring } = mountLayer();
    const legend = wrapper.get(`[data-layer-legend="${THEMED_CODE}"]`);
    expect(legend.findAll('[data-legend-theme]').map(tab => tab.text())).toStrictEqual(['类型', '阶段', '标签']);

    await legend.get('[data-legend-theme="stage"]').trigger('click');
    expect(symbols.themeOf(THEMED_CODE)).toBe('stage');
    expect(valuesOf(wrapper).slice(0, 4)).toStrictEqual(['传统', '新兴', '未来', '$other']);

    configuring.value = true;
    await nextTick();
    expect(wrapper.find('[data-legend-themes]').exists()).toBe(false);
    expect(picker(wrapper).props('modelValue')).toBe('传统');
    expect(wrapper.get('[data-symbol-editor]').attributes('data-symbol-theme')).toBe('stage');
  });

  it('点了一类进设置后再切专题，选的类别清掉（两个专题都有的"其他"也不留）', async () => {
    const { wrapper, configuring } = mountLayer();
    await wrapper.get('[data-value="$other"] button').trigger('click');
    expect(configuring.value).toBe(true);
    expect(picker(wrapper).props('modelValue')).toBe('$other');

    configuring.value = false;
    await nextTick();
    await wrapper.get('[data-legend-theme="stage"]').trigger('click');
    configuring.value = true;
    await nextTick();
    expect(picker(wrapper).props('modelValue')).toBe('传统');
  });

  it('右侧"图例"页选的类别，在图层浮层切了专题以后不再算数，进设置时是新专题的第一类', async () => {
    const { wrapper } = mountWith((layers, symbols) => (
      <div>
        <ResourceLegend layers={layers} symbols={symbols} />
        <LayerLegend layers={layers} symbols={symbols} code={THEMED_CODE} configuring={false} />
      </div>
    ));
    // 右侧图例里点了"其他"进设置，再返回；两个专题都有"其他"（键 $other）
    await wrapper.get('[data-resource-legend] [data-value="$other"] button').trigger('click');
    expect(picker(wrapper).props('modelValue')).toBe('$other');
    await required(wrapper.findAll('button').find(item => item.text() === '返回图例'), '返回图例').trigger('click');

    await wrapper.get(`[data-layer-legend="${THEMED_CODE}"] [data-legend-theme="stage"]`).trigger('click');
    await wrapper.get(`[data-legend="${THEMED_CODE}"] [data-legend-settings-button]`).trigger('click');
    expect(picker(wrapper).props('modelValue')).toBe('传统');
  });

  it('统一配色时浮层没有图例内容，也没有专题标签', async () => {
    const { wrapper, symbols } = mountLayer();
    symbols.setMode(THEMED_CODE, 'uniform');
    await nextTick();

    expect(wrapper.find('[data-legend-themes]').exists()).toBe(false);
  });
});

describe('过滤浮层的符号跟着专题', () => {
  it('基本专题时符号画在分类字段上；切到别的专题时画在同属性的字段上，分类字段不画', async () => {
    const { wrapper, symbols } = mountWith((layers, owner) => (
      <FeatureFilter layers={layers} symbols={owner} code={THEMED_CODE} />
    ));
    const swatched = (key: string) => wrapper.get(`[data-filter-value="${key}"]`).find('[data-swatch]').exists();
    const field = (id: string) => wrapper.get(`[data-filter-field="${id}"]`).trigger('click');
    expect(wrapper.findAll('[data-filter-field]').map(tab => tab.text())).toStrictEqual(['类型', '阶段', '标签']);

    expect([swatched('a'), swatched('$other')]).toStrictEqual([true, true]);
    await field('stage');
    expect(swatched('传统')).toBe(false);

    symbols.setTheme(THEMED_CODE, 'stage');
    await nextTick();
    expect([swatched('传统'), swatched('$other')]).toStrictEqual([true, true]);
    await field(CLASS_FIELD);
    expect([swatched('a'), swatched('$other')]).toStrictEqual([false, false]);
    // 多值字段和专题的整值匹配对不上，不画
    symbols.setTheme(THEMED_CODE, 'tag');
    await field('tags');
    expect(swatched('甲')).toBe(false);
  });
});
