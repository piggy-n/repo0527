import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { required } from '@/shared/testing/required';
import type { AttributeField } from '../api';
import { EMPTY_CONDITIONS, type ObjectConditions, withField, withValue } from '../conditions';
import { ConditionForm } from './ConditionForm';

const NAME: AttributeField = { code: 'MC', name: '名称', control: 'INPUT', important: true, options: [] };
const AREA: AttributeField = { code: 'MJ', name: '面积', control: 'AREA', important: false, options: [] };
const FIELDS = [NAME, AREA];

function mountForm(conditions: ObjectConditions) {
  return mount(ConditionForm, {
    props: { state: { status: 'ready', fields: FIELDS }, conditions, scope: '全省' }
  });
}

const lastUpdate = (wrapper: ReturnType<typeof mountForm>) => {
  const events = wrapper.emitted('update') ?? [];
  return events.at(-1)?.[0];
};

const panel = () => required(document.querySelector('[data-condition-add]'), '添加条件的展开卡片');

describe('ConditionForm', () => {
  // jsdom 没有 scrollIntoView：展开添加条件、闪一下时会调用
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn<() => void>();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('资源没有启用的字段：只显示没有可查询的字段，没有添加条件和条件表达式', () => {
    const wrapper = mount(ConditionForm, {
      props: { state: { status: 'ready', fields: [] }, conditions: EMPTY_CONDITIONS, scope: '江苏省' }
    });
    expect(wrapper.text()).toBe('没有可查询的字段');
    expect(wrapper.find('[data-condition-expression]').exists()).toBe(false);
  });

  it('默认一个条件也没有；重要字段带星，和其他字段一样能移出', async () => {
    expect(mountForm(EMPTY_CONDITIONS).find('[data-condition-field]').exists()).toBe(false);

    const both = withField(withField(EMPTY_CONDITIONS, 'MJ'), 'MC');
    const wrapper = mountForm(both);
    expect(wrapper.findAll('[data-condition-field]').map(item => item.attributes('data-condition-field'))).toStrictEqual([
      'MC',
      'MJ'
    ]);
    expect(wrapper.get('[data-condition-field="MC"]').find('[aria-label="重要字段"]').exists()).toBe(true);
    expect(wrapper.get('[data-condition-field="MJ"]').find('[aria-label="重要字段"]').exists()).toBe(false);

    await wrapper.get('button[aria-label="移除条件：名称"]').trigger('click');
    expect(lastUpdate(wrapper)).toStrictEqual(withField(EMPTY_CONDITIONS, 'MJ'));
  });

  it('输入框再加一项；几项之间的或 / 且点一下切换', async () => {
    const two = withValue(EMPTY_CONDITIONS, 'MC', {
      control: 'INPUT',
      items: [
        { operator: 'LIKE', text: '新桥' },
        { operator: 'LIKE', text: '湖熟' }
      ],
      join: 'OR'
    });
    const wrapper = mountForm(two);
    const join = wrapper.get('button[aria-label^="名称的几项之间"]');
    expect(join.text()).toBe('或');
    await join.trigger('click');
    expect(lastUpdate(wrapper)).toMatchObject({ values: { MC: { join: 'AND' } } });

    const add = wrapper.findAll('button').find(button => button.text() === '+ 再加一项');
    await add?.trigger('click');
    expect(lastUpdate(wrapper)).toMatchObject({ values: { MC: { items: { length: 3 } } } });
  });

  it('没有填值的条件时不显示条件表达式', () => {
    const wrapper = mountForm(withField(EMPTY_CONDITIONS, 'MC'));
    expect(wrapper.find('[data-condition-field="MC"]').exists()).toBe(true);
    expect(wrapper.find('[data-condition-expression]').exists()).toBe(false);
  });

  it('添加条件：就地展开，重要字段在前、带星，列出控件类型，能按名称搜索，点了加上', async () => {
    const wrapper = mount(ConditionForm, {
      props: { state: { status: 'ready', fields: FIELDS }, conditions: EMPTY_CONDITIONS, scope: '江苏省' },
      attachTo: document.body
    });
    const trigger = wrapper.findAll('button').find(button => button.text() === '+ 添加条件');
    await trigger?.trigger('click');
    await vi.waitFor(() => expect(panel().querySelectorAll('[role="option"]')).toHaveLength(2));
    const options = [...panel().querySelectorAll('[role="option"]')];
    expect(options.map(option => [option.textContent, option.querySelector('[aria-label="重要字段"]') !== null])).toStrictEqual([
      ['名称文本', true],
      ['面积面积', false]
    ]);

    const search = required(panel().querySelector('input'), '搜索框');
    search.value = '编号';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(panel().textContent).toContain('没有匹配的字段'));
    search.value = '面';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(panel().querySelectorAll('[role="option"]')).toHaveLength(1));
    required(panel().querySelector<HTMLElement>('[role="option"]'), '面积').click();
    expect(lastUpdate(wrapper)).toStrictEqual(withField(EMPTY_CONDITIONS, 'MJ'));
    // 加上以后收起，回到"添加条件"按钮
    await vi.waitFor(() => expect(document.querySelector('[data-condition-add]')).toBeNull());
  });

  it('条件表达式写出范围和条件；两个以上字段有值时才能选全部 / 任一满足', async () => {
    const one = withValue(EMPTY_CONDITIONS, 'MC', { control: 'INPUT', items: [{ operator: 'EQ', text: '甲' }], join: 'OR' });
    const wrapper = mountForm(one);
    expect(wrapper.get('[data-condition-expression]').text()).toContain('范围 全省且名称 等于 "甲"');
    expect(wrapper.find('[role="radiogroup"]').exists()).toBe(false);

    await wrapper.setProps({ conditions: withValue(one, 'MJ', { control: 'AREA', min: 1, max: null }) });
    const any = wrapper.findAll('[role="radio"]').find(radio => radio.text() === '任一满足');
    await any?.trigger('click');
    expect(lastUpdate(wrapper)).toMatchObject({ match: 'OR' });
  });
});
