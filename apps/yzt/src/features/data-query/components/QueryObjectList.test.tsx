import { flushPromises, mount } from '@vue/test-utils';
import { ElTooltip } from 'element-plus';
import { describe, expect, it } from 'vitest';
import { newEntry } from '../query-layers';
import { RESULT_COLORS } from '../result-layers';
import { type ObjectRow, QueryObjectList } from './QueryObjectList';

const row = (code: string, year: number, checked: boolean): ObjectRow => ({
  entry: { ...newEntry(code, year), checked },
  name: code === 'bgdc_dltb' ? '地类图斑' : '水域线层',
  geometry: code === 'bgdc_dltb' ? 'fill' : 'line',
  conditions: 0
});

describe('QueryObjectList', () => {
  it('每行是勾选框、图例和名称；图例是对象的颜色；只有当前对象是蓝底', () => {
    const wrapper = mount(QueryObjectList, {
      props: { rows: [row('bgdc_dltb', 2022, true), row('csxhjctb_hydl', 2025, false)], current: 'csxhjctb_hydl_2025' }
    });
    const [first, second] = wrapper.findAll('[data-object-row]');
    expect([first, second].map(item => item?.get('[data-swatch]').attributes('data-swatch'))).toStrictEqual([
      RESULT_COLORS[0],
      RESULT_COLORS[0]
    ]);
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

  it('行尾标注与移除按钮使用统一组件 Tooltip，标注开启态文案简洁为“标注”；点击标注不切换当前对象', async () => {
    const rows: ObjectRow[] = [
      {
        ...row('bgdc_dltb', 2022, true),
        label: { kind: 'available', labeled: true, tip: '标注' }
      },
      {
        ...row('csxhjctb_hydl', 2025, true),
        label: { kind: 'paused', labeled: true, tip: '空间查询结果暂不支持标注' }
      }
    ];
    const wrapper = mount(QueryObjectList, {
      props: { rows, current: 'csxhjctb_hydl_2025', labelOpenKey: 'bgdc_dltb_2022' }
    });

    const firstBtn = wrapper.get('[data-label-trigger="bgdc_dltb_2022"]');
    const secondBtn = wrapper.get('[data-label-trigger="csxhjctb_hydl_2025"]');
    expect(firstBtn.attributes('disabled')).toBeUndefined();
    expect(firstBtn.attributes('aria-pressed')).toBe('true');
    expect(secondBtn.attributes('disabled')).toBeDefined();

    // 2 个标注按钮 + 2 个行尾移除按钮均采用无关闭延迟的组件 Tooltip，不使用原生 title
    const tooltips = wrapper.findAllComponents(ElTooltip);
    expect(tooltips.map(tip => [tip.props('content'), tip.props('hideAfter')])).toStrictEqual([
      ['标注', 0],
      ['移除', 0],
      ['空间查询结果暂不支持标注', 0],
      ['移除', 0]
    ]);
    expect(wrapper.get('button[aria-label="移除：地类图斑 2022"]').attributes('title')).toBeUndefined();

    await firstBtn.trigger('click');
    expect(wrapper.emitted('toggleLabel')).toStrictEqual([['bgdc_dltb_2022']]);
    expect(wrapper.emitted('select')).toBeUndefined();
  });
});
