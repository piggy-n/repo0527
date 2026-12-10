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

  it('历史条件含已废弃代码时，全选框按有效末级项交集判断为半选而非全选', async () => {
    const wrapper = mount(FieldControl, {
      props: { field: LAND, value: { control: 'SELECT', values: ['0101', '0103', 'DEPRECATED'] } },
      attachTo: document.body
    });
    await wrapper.get('.el-select__wrapper').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[aria-label="全选地类编码"]')).not.toBeNull());
    expect(all().checked).toBe(false);
    expect(all().indeterminate).toBe(true);
  });

  it('父子同码或同名空代码节点不产生键冲突，全选与回显正常', async () => {
    const duplicated: AttributeField = {
      code: 'LX',
      name: '类型',
      control: 'SELECT',
      important: false,
      options: [
        {
          code: '其他',
          name: '其他',
          children: [
            { code: '其他', name: '其他', children: [] },
            { code: 'A1', name: '甲类', children: [] }
          ]
        },
        {
          code: '其他',
          name: '其他',
          children: [{ code: 'B1', name: '乙类', children: [] }]
        }
      ]
    };
    const wrapper = mount(FieldControl, {
      props: { field: duplicated, value: { control: 'SELECT', values: [] } },
      attachTo: document.body
    });
    await wrapper.get('.el-select__wrapper').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[aria-label="全选类型"]')).not.toBeNull());
    const marked = required(document.querySelector<HTMLElement>('[aria-label="全选类型"]'), '全选');
    const checkbox = marked instanceof HTMLInputElement ? marked : required(marked.querySelector('input'), '全选框');
    checkbox.click();
    await flushPromises();
    expect(wrapper.emitted('update')?.at(-1)).toStrictEqual([{ control: 'SELECT', values: ['其他', 'A1', 'B1'] }]);
  });

  it('多个不同分组下共享相同 code 的末级项，点击任意一个取消勾选时可正常取消而不弹回', async () => {
    const sharedLeaves: AttributeField = {
      code: 'LX',
      name: '类型',
      control: 'SELECT',
      important: false,
      options: [
        {
          code: 'G1',
          name: '第一类',
          children: [
            { code: '其他', name: '其他', children: [] },
            { code: 'A1', name: '甲类', children: [] }
          ]
        },
        {
          code: 'G2',
          name: '第二类',
          children: [{ code: '其他', name: '其他', children: [] }]
        }
      ]
    };
    const wrapper = mount(FieldControl, {
      props: { field: sharedLeaves, value: { control: 'SELECT', values: ['其他', 'A1'] } },
      attachTo: document.body
    });
    // 打开下拉并点击第一个分组下的“其他”复选框取消勾选，应将共享的“其他”从 values 中移除而保留 A1
    await wrapper.get('.el-select__wrapper').trigger('click');
    await vi.waitFor(() => expect(document.querySelectorAll('.el-tree-node').length).toBeGreaterThan(0));
    const closeButtons = wrapper.findAll('.el-tag__close');
    expect(closeButtons.length).toBeGreaterThanOrEqual(2);
    await required(closeButtons[0], '第一个标签关闭按钮').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('update')?.at(-1)).toStrictEqual([{ control: 'SELECT', values: ['A1'] }]);

    // 同步通过树复选框取消其中一个共享 code 节点，也应一次性取消该 code 而不弹回
    await wrapper.setProps({ value: { control: 'SELECT', values: ['其他', 'A1'] } });
    await flushPromises();
    const otherChecks = [...document.querySelectorAll<HTMLElement>('.el-tree-node__content')]
      .filter(row => row.textContent.trim() === '其他')
      .map(row => required(row.querySelector<HTMLInputElement>('input[type="checkbox"]'), '其他节点复选框'));
    expect(otherChecks.length).toBe(2);
    required(otherChecks[0], '第一个其他复选框').click();
    await flushPromises();
    expect(wrapper.emitted('update')?.at(-1)).toStrictEqual([{ control: 'SELECT', values: ['A1'] }]);
  });
});
