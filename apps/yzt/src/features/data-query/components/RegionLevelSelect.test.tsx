import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { nextTick, ref } from 'vue';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import { required } from '@/shared/testing/required';
import type { LayerRun } from '../composables/useQueryResults';
import { deriveCustomRegionScope, type SelectableCustomRegionScope } from '../stat-region';
import { RegionLevelSelect } from './RegionLevelSelect';

function makeScope(xzqdm: string): SelectableCustomRegionScope {
  const run: LayerRun = {
    key: 'bgdc_dltb_2025',
    code: 'bgdc_dltb',
    year: 2025,
    resourceName: '地类图斑',
    source: 'query',
    label: '地类图斑 2025',
    fileName: '地类图斑-2025',
    shape: 'polygon',
    color: '#00A6A6',
    request: { kind: 'attribute', layerCode: 'bgdc_dltb_2025', xzqdm, conditions: '' },
    summary: { scope: { option: 'region', text: xzqdm === '320000' ? '江苏省' : '南京市' }, match: 'AND', clauses: [] }
  };
  const scope = deriveCustomRegionScope(run, LOCAL_REGION_CATALOG);
  if (scope.kind !== 'selectable') {
    throw new Error('期望可选作用域');
  }
  return scope;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('RegionLevelSelect 行政区划同级多选器', () => {
  it('省级两列：每列均带全选，选市不联动区县且右列区县互斥置灰；清空后选区县则左列市级置灰且支持跨市多选', async () => {
    const scope = makeScope('320000');
    const selected = ref<readonly string[]>([]);
    const wrapper = mount(
      () => (
        <RegionLevelSelect
          scope={scope}
          modelValue={selected.value}
          onUpdate:modelValue={next => {
            selected.value = next;
          }}
        />
      ),
      { attachTo: document.body }
    );
    await nextTick();

    // 触发框初始显示占位，点开浮层
    expect(wrapper.get('[data-custom-region-trigger]').text()).toContain('全部（江苏省）');
    await wrapper.get('[data-custom-region-trigger]').trigger('click');
    await nextTick();

    const pop = required(document.body.querySelector<HTMLElement>('[data-region-level-popover]'), '区划浮层');
    // 勾选左列南京市复选框：仅选 320100 本身，不联动其下属区县；右列区县自动锁定置灰并显示「已选市级」
    const nanjingCheck = required(pop.querySelector<HTMLInputElement>('[data-region-check="320100"] input'), '南京复选框');
    nanjingCheck.click();
    await nextTick();
    expect(selected.value).toStrictEqual(['320100']);
    expect(pop.querySelector('[data-region-level-locked="district"]')?.textContent?.trim()).toBe('已选市级');

    // 点击右列玄武区：因已选市级，互斥被拦下不写入
    required(pop.querySelector<HTMLElement>('[data-region-district="320102"]'), '玄武区行').click();
    await nextTick();
    expect(selected.value).toStrictEqual(['320100']);

    // 点击左列顶部「全选」：一键选中全部 13 个设区市，触发框紧凑折叠为 首项 +12
    const allCitiesCheck = required(
      pop.querySelector<HTMLInputElement>('[data-region-select-all="city"] input'),
      '设区市全选'
    );
    allCitiesCheck.click();
    await nextTick();
    expect(selected.value).toHaveLength(LOCAL_REGION_CATALOG.cities.length);
    expect(wrapper.get('[data-region-tag-first]').text()).toBe('南京市');
    expect(wrapper.get('[data-region-tag-extra]').text()).toBe('+12');

    // 点击清空：恢复双列均可选
    required(pop.querySelector<HTMLButtonElement>('[data-region-clear-all]'), '清空按钮').click();
    await nextTick();
    expect(selected.value).toStrictEqual([]);
    expect(pop.querySelector('[data-region-level-locked="district"]')).toBeNull();

    // 点击右列南京区县「全选」：选中南京全部 11 区，左列市级复选框置灰并显示「已选区县」与南京计数微标 11
    const allNanjingDist = required(
      pop.querySelector<HTMLInputElement>('[data-region-select-all="district"] input'),
      '区县全选'
    );
    allNanjingDist.click();
    await nextTick();
    const njCount = LOCAL_REGION_CATALOG.districtsOf('320100').length;
    expect(selected.value).toHaveLength(njCount);
    expect(pop.querySelector('[data-region-level-locked="city"]')?.textContent?.trim()).toBe('已选区县');
    expect(pop.querySelector('[data-region-sub-count="320100"]')?.textContent?.trim()).toBe(String(njCount));

    // 左列市级置灰时仍可点击「苏州市」行切换查看苏州区县并跨市勾选姑苏区
    required(pop.querySelector<HTMLElement>('[data-region-city="320500"]'), '苏州市行').click();
    await nextTick();
    required(pop.querySelector<HTMLElement>('[data-region-district="320508"]'), '姑苏区行').click();
    await nextTick();
    expect(selected.value).toHaveLength(njCount + 1);
    expect(selected.value).toContain('320508');
    expect(pop.querySelector('[data-region-sub-count="320500"]')?.textContent?.trim()).toBe('1');
  });

  it('市级快照呈单列区县并支持顶部一键全选与取消全选', async () => {
    const scope = makeScope('320100');
    const selected = ref<readonly string[]>([]);
    const wrapper = mount(
      () => (
        <RegionLevelSelect
          scope={scope}
          modelValue={selected.value}
          onUpdate:modelValue={next => {
            selected.value = next;
          }}
        />
      ),
      { attachTo: document.body }
    );
    await nextTick();

    await wrapper.get('[data-custom-region-trigger]').trigger('click');
    await nextTick();

    const pop = required(document.body.querySelector<HTMLElement>('[data-region-level-popover]'), '市级单列浮层');
    expect(pop.querySelector('[data-region-column="city"]')).toBeNull();
    expect(pop.querySelector('[data-region-column="district"]')).not.toBeNull();

    const allDist = required(
      pop.querySelector<HTMLInputElement>('[data-region-select-all="district"] input'),
      '单列全选'
    );
    allDist.click();
    await nextTick();
    expect(selected.value).toHaveLength(LOCAL_REGION_CATALOG.districtsOf('320100').length);

    allDist.click();
    await nextTick();
    expect(selected.value).toStrictEqual([]);
  });

  it('搜索过滤时全选仅作用于当前可见结果；无匹配项时同步清空右列并禁用全选；触发框清空按钮不嵌套在触发 button 内', async () => {
    const scope = makeScope('320000');
    const selected = ref<readonly string[]>(['320100']);
    const wrapper = mount(
      () => (
        <RegionLevelSelect
          scope={scope}
          modelValue={selected.value}
          onUpdate:modelValue={next => {
            selected.value = next;
          }}
        />
      ),
      { attachTo: document.body }
    );
    await nextTick();

    // 清空按钮是原生 button 且与触发 button 平级，不构成交互元素嵌套
    const triggerBtn = wrapper.get<HTMLButtonElement>('[data-custom-region-trigger]').element;
    const clearBtn = wrapper.get<HTMLButtonElement>('[data-region-trigger-clear]').element;
    expect(clearBtn.tagName).toBe('BUTTON');
    expect(triggerBtn.contains(clearBtn)).toBe(false);

    // 打开浮层并搜索「苏州」：仅显示苏州市，点市级全选只追加苏州市并保留已选南京市，不勾选全省其余 11 市
    await wrapper.get('[data-custom-region-trigger]').trigger('click');
    await nextTick();
    const pop = required(document.body.querySelector<HTMLElement>('[data-region-level-popover]'), '区划浮层');
    const searchInput = required(pop.querySelector<HTMLInputElement>('input[aria-label="搜索行政区划"]'), '搜索框');
    searchInput.value = '苏州';
    searchInput.dispatchEvent(new Event('input'));
    await nextTick();

    const citySelectAll = required(
      pop.querySelector<HTMLInputElement>('[data-region-select-all="city"] input'),
      '设区市全选'
    );
    citySelectAll.click();
    await nextTick();
    expect(selected.value).toStrictEqual(['320100', '320500']);

    // 搜索无匹配关键字：左右两列均置空，两个全选框均禁用
    searchInput.value = '不存在的区划';
    searchInput.dispatchEvent(new Event('input'));
    await nextTick();
    expect(pop.querySelectorAll('[data-region-city]')).toHaveLength(0);
    expect(pop.querySelectorAll('[data-region-district]')).toHaveLength(0);
    expect(citySelectAll.disabled).toBe(true);
    const distSelectAll = required(
      pop.querySelector<HTMLInputElement>('[data-region-select-all="district"] input'),
      '区县全选'
    );
    expect(distSelectAll.disabled).toBe(true);

    // 点击触发框上的平级清空按钮直接清空选中项
    clearBtn.click();
    await nextTick();
    expect(selected.value).toStrictEqual([]);
  });
});
