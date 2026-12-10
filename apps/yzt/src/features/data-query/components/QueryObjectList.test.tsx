import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';
import { newEntry } from '../query-layers';
import { type ObjectRow, QueryObjectList } from './QueryObjectList';

const row = (code: string, year: number, checked: boolean): ObjectRow => ({
  entry: { ...newEntry(code, year), checked },
  name: code === 'bgdc_dltb' ? '地类图斑' : '水域线层',
  geometry: 'fill',
  swatch: code === 'bgdc_dltb' ? h('i', { 'data-swatch': code }) : null,
  conditions: 0,
  total: null,
  loading: false
});

describe('QueryObjectList', () => {
  it('每行是勾选框、图例和名称；页面给不出图例的画几何图标；只有当前对象是蓝底', () => {
    const wrapper = mount(QueryObjectList, {
      props: { rows: [row('bgdc_dltb', 2022, true), row('csxhjctb_hydl', 2025, false)], current: 'csxhjctb_hydl_2025' }
    });
    const [first, second] = wrapper.findAll('[data-object-row]');
    expect(first?.find('[data-swatch="bgdc_dltb"]').exists()).toBe(true);
    expect(second?.find('[data-swatch]').exists()).toBe(false);
    expect(wrapper.findAll('input[type="checkbox"]').map(input => (input.element as HTMLInputElement).checked)).toStrictEqual([
      true,
      false
    ]);
    expect(wrapper.findAll('[aria-selected="true"]').map(item => item.attributes('data-object-row'))).toStrictEqual([
      'csxhjctb_hydl_2025'
    ]);
  });

  it('点勾选框只勾选，不换当前对象；点行换当前对象', async () => {
    const wrapper = mount(QueryObjectList, {
      props: { rows: [row('bgdc_dltb', 2022, true), row('csxhjctb_hydl', 2025, true)], current: 'bgdc_dltb_2022' },
      attachTo: document.body
    });
    const second = wrapper.get('[data-object-row="csxhjctb_hydl_2025"]');
    // 原生的点击：勾选框切换，冒泡到行上会被拦下
    (second.get('.el-checkbox').element as HTMLElement).click();
    await flushPromises();
    expect(wrapper.emitted('check')).toStrictEqual([['csxhjctb_hydl_2025', false]]);
    expect(wrapper.emitted('select')).toBeUndefined();

    await second.trigger('click');
    expect(wrapper.emitted('select')).toStrictEqual([['csxhjctb_hydl_2025']]);
  });
});
