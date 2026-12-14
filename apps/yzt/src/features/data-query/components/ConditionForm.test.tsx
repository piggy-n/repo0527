import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { required } from '@/shared/testing/required';
import type { AttributeField } from '../api';
import { EMPTY_CONDITIONS, type ObjectConditions, withField, withValue } from '../conditions';
import { ConditionForm } from './ConditionForm';

const NAME: AttributeField = { code: 'MC', name: '名称', control: 'INPUT', important: true, options: [] };
const AREA: AttributeField = { code: 'MJ', name: '面积', control: 'AREA', important: false, options: [] };
const FIELDS = [NAME, AREA];
// 表达式里的范围、对象和 SQL 的表名
const SUBJECT = { scope: '江苏省', subject: { name: '地类图斑', year: 2022 }, table: 'bgdc_dltb_2022' };

function mountForm(conditions: ObjectConditions) {
  return mount(ConditionForm, {
    props: { state: { status: 'ready', fields: FIELDS }, conditions, ...SUBJECT }
  });
}

const lastUpdate = (wrapper: ReturnType<typeof mountForm>) => {
  const events = wrapper.emitted('update') ?? [];
  return events.at(-1)?.[0];
};

const panel = () => required(document.querySelector('[data-condition-add]'), '添加条件的展开卡片');

const expandExpression = (wrapper: ReturnType<typeof mountForm>) =>
  wrapper.get('[data-condition-expression] button[aria-expanded]').trigger('click');

describe('ConditionForm', () => {
  // jsdom 没有 scrollIntoView：展开添加条件、闪一下时会调用
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn<() => void>();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('资源没有启用的字段：提示查询全部数据，没有添加条件；表达式照常，是全量查询、SQL 没有 WHERE', async () => {
    const wrapper = mount(ConditionForm, {
      props: { state: { status: 'ready', fields: [] }, conditions: EMPTY_CONDITIONS, ...SUBJECT }
    });
    expect(wrapper.text()).toContain('未配置筛选字段，查询全部数据');
    expect(wrapper.findAll('button').some(button => button.text() === '+ 添加条件')).toBe(false);
    await expandExpression(wrapper);
    expect(wrapper.get('[data-condition-sentence]').text()).toBe('查询江苏省范围内2022年 地类图斑数据');
    await wrapper.findAll('[role="radio"]').find(radio => radio.text() === 'SQL')?.trigger('click');
    expect(wrapper.get('[data-condition-sql]').text()).toBe('SELECT * FROM bgdc_dltb_2022');
  });

  it('默认一个条件也没有；按加上的先后列出并显示顺次序号；重要字段带星，和其他字段一样能移出', async () => {
    expect(mountForm(EMPTY_CONDITIONS).find('[data-condition-field]').exists()).toBe(false);

    const both = withField(withField(EMPTY_CONDITIONS, 'MJ'), 'MC');
    const wrapper = mountForm(both);
    expect(wrapper.findAll('[data-condition-field]').map(item => item.attributes('data-condition-field'))).toStrictEqual([
      'MJ',
      'MC'
    ]);
    expect(wrapper.findAll('[data-condition-index]').map(item => item.text())).toStrictEqual(['1.', '2.']);
    expect(wrapper.get('[data-condition-field="MC"]').find('[aria-label="重要字段"]').exists()).toBe(true);
    expect(wrapper.get('[data-condition-field="MJ"]').find('[aria-label="重要字段"]').exists()).toBe(false);

    await wrapper.get('button[aria-label="移除条件：名称"]').trigger('click');
    const afterRemove = lastUpdate(wrapper);
    expect(afterRemove).toStrictEqual(withField(EMPTY_CONDITIONS, 'MJ'));
    await wrapper.setProps({ conditions: withField(EMPTY_CONDITIONS, 'MC') });
    expect(wrapper.findAll('[data-condition-index]').map(item => item.text())).toStrictEqual(['1.']);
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

  it('没有填值的条件时表达式是全量查询', async () => {
    const wrapper = mountForm(withField(EMPTY_CONDITIONS, 'MC'));
    expect(wrapper.find('[data-condition-field="MC"]').exists()).toBe(true);
    await expandExpression(wrapper);
    expect(wrapper.get('[data-condition-sentence]').text()).toBe('查询江苏省范围内2022年 地类图斑数据');
  });

  it('添加条件：就地展开，重要字段在前、带星，列出控件类型，能按名称搜索，点了加上', async () => {
    const wrapper = mount(ConditionForm, {
      props: { state: { status: 'ready', fields: FIELDS }, conditions: EMPTY_CONDITIONS, ...SUBJECT },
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
    // 支持按字段代码不区分大小写搜索
    search.value = 'mj';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(panel().querySelectorAll('[role="option"]')).toHaveLength(1));
    required(panel().querySelector<HTMLElement>('[role="option"]'), '面积').click();
    expect(lastUpdate(wrapper)).toStrictEqual(withField(EMPTY_CONDITIONS, 'MJ'));
    // 加上以后收起，回到"添加条件"按钮
    await vi.waitFor(() => expect(document.querySelector('[data-condition-add]')).toBeNull());
  });

  it('条件表达式为纯预览区：收起时仅留标题与展开，展开后切换表达式与 SQL；条件关系在已添加 ≥ 2 条条件时独立于滚动区外、位于条件表达式正上方', async () => {
    const one = withValue(withField(EMPTY_CONDITIONS, 'MC'), 'MC', {
      control: 'INPUT',
      items: [{ operator: 'EQ', text: '甲' }],
      join: 'OR'
    });
    const wrapper = mountForm(one);
    const expression = () => wrapper.get('[data-condition-expression]');
    expect(expression().find('h3').text()).toBe('条件表达式');
    expect(expression().find('[data-condition-sentence]').exists()).toBe(false);
    expect(expression().find('[role="radiogroup"]').exists()).toBe(false);
    expect(wrapper.find('[data-condition-match]').exists()).toBe(false);

    const toggle = expression().get('button[aria-expanded]');
    expect(toggle.text()).toBe('展开');
    await toggle.trigger('click');
    // 段与段之间的空隙是样式的间距，文字里没有空格
    expect(expression().get('[data-condition-sentence]').text()).toBe('查询江苏省范围内2022年 地类图斑数据，且满足：名称等于"甲"');
    const sql = expression().findAll('[role="radio"]').find(radio => radio.text() === 'SQL');
    await sql?.trigger('click');
    expect(expression().get('[data-condition-sql]').text()).toBe("SELECT * FROM bgdc_dltb_2022\nWHERE MC = '甲'");
    await expression().get('button[aria-expanded]').trigger('click');
    expect(expression().find('[data-condition-sql]').exists()).toBe(false);
    expect(expression().find('[role="radiogroup"]').exists()).toBe(false);

    // 筛选条件标题与“+ 添加条件”均独立于滚动区外；添加第 2 条条件（即使尚未填值）即在滚动区外、条件表达式正上方显示蓝色竖杠标题“条件关系”及全部 / 任一满足
    const oneAddBar = wrapper.get('[data-condition-add-bar]');
    expect(wrapper.get('[data-conditions-scroll]').element.contains(oneAddBar.element)).toBe(false);
    expect(
      wrapper.get('[data-conditions-scroll]').element.compareDocumentPosition(oneAddBar.element) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await wrapper.setProps({ conditions: withField(one, 'MJ') });
    const listHead = wrapper.get('[data-condition-list-head]');
    const scroll = wrapper.get('[data-conditions-scroll]');
    const matchSection = wrapper.get('[data-condition-match]');
    expect(listHead.get('h3').text()).toBe('筛选条件');
    expect(scroll.element.contains(listHead.element)).toBe(false);
    expect(listHead.element.compareDocumentPosition(scroll.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scroll.element.contains(matchSection.element)).toBe(false);
    expect(matchSection.get('h3').text()).toBe('条件关系');
    expect(
      matchSection.element.compareDocumentPosition(expression().element) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(expression().find('[role="radiogroup"]').exists()).toBe(false);
    const any = matchSection.findAll('[role="radio"]').find(radio => radio.text() === '任一满足');
    await any?.trigger('click');
    expect(lastUpdate(wrapper)).toMatchObject({ match: 'OR' });
  });

  it('切换对象重新挂载时只消费匹配当前对象的 focus 并闪一次，不匹配或其他对象不闪', async () => {
    const conditions = withField(EMPTY_CONDITIONS, 'MC');
    const otherFocus = { key: 'other_2022', field: 'MC' };
    const mismatch = mount(ConditionForm, {
      props: { state: { status: 'ready', fields: FIELDS }, conditions, ...SUBJECT, focus: otherFocus }
    });
    expect(mismatch.get('[data-condition-field="MC"]').classes().some(name => name.includes('flash'))).toBe(false);

    const ownFocus = { key: SUBJECT.table, field: 'MC' };
    const matched = mount(ConditionForm, {
      props: { state: { status: 'ready', fields: FIELDS }, conditions, ...SUBJECT, focus: ownFocus }
    });
    expect(matched.get('[data-condition-field="MC"]').classes().some(name => name.includes('flash'))).toBe(true);
    matched.unmount();

    // 同一个已消费的 focus 对象再次挂载不再误闪
    const remounted = mount(ConditionForm, {
      props: { state: { status: 'ready', fields: FIELDS }, conditions, ...SUBJECT, focus: ownFocus }
    });
    expect(remounted.get('[data-condition-field="MC"]').classes().some(name => name.includes('flash'))).toBe(false);
  });

  it('筛选条件与条件关系各自支持独立折叠/展开，结果摘要聚焦时自动展开已收起的筛选条件', async () => {
    const both = withField(withField(EMPTY_CONDITIONS, 'MC'), 'MJ');
    const wrapper = mountForm(both);
    const listToggle = () => wrapper.get('[data-condition-list-head] button[aria-expanded]');
    const matchToggle = () => wrapper.get('[data-condition-match] button[aria-expanded]');

    // 默认均为展开态
    expect(listToggle().text()).toBe('收起');
    expect(listToggle().attributes('aria-expanded')).toBe('true');
    expect(matchToggle().text()).toBe('收起');
    expect(matchToggle().attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('[data-conditions-scroll]').exists()).toBe(true);
    expect(wrapper.find('[data-condition-match] [role="radiogroup"]').exists()).toBe(true);

    // 收起筛选条件不影响条件关系
    await listToggle().trigger('click');
    expect(listToggle().text()).toBe('展开');
    expect(listToggle().attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('[data-conditions-scroll]').exists()).toBe(false);
    expect(wrapper.find('[data-condition-add-bar]').exists()).toBe(false);
    expect(wrapper.find('[data-condition-match] [role="radiogroup"]').exists()).toBe(true);

    // 收起条件关系不影响筛选条件状态
    await matchToggle().trigger('click');
    expect(matchToggle().text()).toBe('展开');
    expect(matchToggle().attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('[data-condition-match] [role="radiogroup"]').exists()).toBe(false);
    expect(wrapper.find('[data-conditions-scroll]').exists()).toBe(false);

    // 再次展开条件关系，筛选条件保持收起
    await matchToggle().trigger('click');
    expect(wrapper.find('[data-condition-match] [role="radiogroup"]').exists()).toBe(true);
    expect(wrapper.find('[data-conditions-scroll]').exists()).toBe(false);

    // 从结果摘要聚焦某字段时自动展开已收起的筛选条件并闪烁
    await wrapper.setProps({ focus: { key: SUBJECT.table, field: 'MC' } });
    expect(listToggle().text()).toBe('收起');
    expect(wrapper.find('[data-conditions-scroll]').exists()).toBe(true);
    expect(wrapper.get('[data-condition-field="MC"]').classes().some(name => name.includes('flash'))).toBe(true);
  });
});
