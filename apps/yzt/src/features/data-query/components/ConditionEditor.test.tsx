import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { type Condition, newCondition } from '../conditions';
import type { ConditionPatch } from '../composables/useQueryLayers';
import { type ConditionField, TEXT_OPERATORS } from '../layer-fields';
import { ConditionEditor } from './ConditionEditor';

const TYPE: ConditionField = { label: '类型', field: 'TYPE', type: 'multiple', options: [], initial: ['小学'] };
const NAME: ConditionField = { label: '名称', field: 'NAME', type: 'input', operators: TEXT_OPERATORS };
const GRADE: ConditionField = { label: '等级', field: 'GRADE', type: 'single', options: [] };

function mountEditor(conditions: readonly Condition[], fields: readonly ConditionField[] = []) {
  const events: { add: string[]; remove: number[]; update: [number, ConditionPatch][] } = {
    add: [],
    remove: [],
    update: []
  };
  const wrapper = mount(ConditionEditor, {
    props: {
      conditions,
      fields,
      sql: 'SELECT * FROM t',
      emptyText: '没有条件',
      onAdd: (field: string) => events.add.push(field),
      onRemove: (key: number) => events.remove.push(key),
      onUpdate: (key: number, patch: ConditionPatch) => events.update.push([key, patch])
    }
  });
  return { wrapper, events };
}

describe('ConditionEditor', () => {
  it('没有条件时写说明；没有能加的字段时"添加查询条件"不能点', () => {
    const { wrapper } = mountEditor([]);
    expect(wrapper.text()).toContain('没有条件');
    const add = wrapper.findAll('button').find(button => button.text() === '添加查询条件');
    expect(add?.attributes()).toHaveProperty('disabled');
  });

  it('条件之间是 AND / OR，最后一个没有；改连接、删除都报告给拥有者', async () => {
    const conditions = [newCondition(TYPE, 1), newCondition(NAME, 2), newCondition(GRADE, 3)];
    const { wrapper, events } = mountEditor(conditions);
    expect(wrapper.findAll('[data-condition]').map(item => item.attributes('data-condition'))).toStrictEqual([
      'TYPE',
      'NAME',
      'GRADE'
    ]);
    expect(wrapper.findAll('.el-radio-group')).toHaveLength(2);

    await wrapper.findAll('input[type="radio"][value="OR"]')[0]?.setValue(true);
    await wrapper.get('[aria-label="删除条件：名称"]').trigger('click');
    expect(events.update).toStrictEqual([[1, { link: 'OR' }]]);
    expect(events.remove).toStrictEqual([2]);
  });

  it('文字的条件：运算符和值两个控件，输入的值报告给拥有者', async () => {
    const { wrapper, events } = mountEditor([newCondition(NAME, 7)]);
    expect(wrapper.findAll('[data-condition="NAME"] .el-select')).toHaveLength(1);

    await wrapper.get('[data-condition="NAME"] input.el-input__inner:not([readonly])').setValue('小学');
    expect(events.update.at(-1)).toStrictEqual([7, { value: '小学' }]);
  });

  it('显示 SQL 语句：点了才显示，只读', async () => {
    const { wrapper } = mountEditor([]);
    expect(wrapper.find('textarea').exists()).toBe(false);
    await wrapper.findAll('button').find(button => button.text() === '显示 SQL 语句')?.trigger('click');
    expect(wrapper.get('textarea').attributes()).toHaveProperty('readonly');
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('SELECT * FROM t');
  });
});
