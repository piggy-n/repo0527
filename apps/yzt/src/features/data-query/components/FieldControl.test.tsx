import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { required } from '@/shared/testing/required';
import type { AttributeField } from '../api';
import { FieldControl } from './FieldControl';

const LAND: AttributeField = {
  code: 'DLBM',
  name: '地类编码',
  control: 'SELECT',
  important: true,
  options: [
    {
      code: '01',
      name: '耕地',
      children: [
        { code: '0101', name: '水田', children: [] },
        { code: '0103', name: '旱地', children: [] }
      ]
    },
    { code: '03', name: '林地', children: [] }
  ]
};

// 全选的勾选框：Element 把 aria-label 放在外层或输入框上，都按它找到输入框
const all = () => {
  const marked = required(document.querySelector<HTMLElement>('[aria-label="全选地类编码"]'), '全选');
  return marked instanceof HTMLInputElement ? marked : required(marked.querySelector('input'), '全选的输入框');
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('FieldControl 的字典选择', () => {
  it('下拉的上面有搜索和全选：全选选上全部末级项，再点一次清空', async () => {
    const wrapper = mount(FieldControl, {
      props: { field: LAND, value: { control: 'SELECT', values: [] } },
      attachTo: document.body
    });
    await wrapper.get('.el-select__wrapper').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('input[aria-label="搜索地类编码"]')).not.toBeNull());

    all().click();
    await flushPromises();
    expect(wrapper.emitted('update')?.at(-1)).toStrictEqual([{ control: 'SELECT', values: ['0101', '0103', '03'] }]);

    await wrapper.setProps({ value: { control: 'SELECT', values: ['0101', '0103', '03'] } });
    expect(all().checked).toBe(true);
    all().click();
    await flushPromises();
    expect(wrapper.emitted('update')?.at(-1)).toStrictEqual([{ control: 'SELECT', values: [] }]);
  });
});
