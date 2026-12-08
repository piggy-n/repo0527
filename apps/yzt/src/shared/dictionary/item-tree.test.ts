// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { DictionaryItem } from './api';
import { dictionaryItemBranch, dictionaryItemLevel, type DictionaryItemNode, dictionaryItemTree } from './item-tree';

const item = (id: string, code: string, parentCode: string | null = null): DictionaryItem => ({
  id,
  categoryId: 'dict-1',
  parentCode,
  name: id,
  code,
  sort: 1,
  remark: ''
});

// 耕地(01)[水田(0101)、水浇地(0102)[渠灌地(010201)]]、林地(03)
const items = [
  item('耕地', '01'),
  item('水田', '0101', '01'),
  item('林地', '03'),
  item('水浇地', '0102', '01'),
  item('渠灌地', '010201', '0102')
];

// 只留名称、级别和下级，看树的形状
type Shape = [string, number, Shape[]?];
const shape = (nodes: readonly DictionaryItemNode[]): Shape[] =>
  nodes.map(node => (node.children ? [node.name, node.level, shape(node.children)] : [node.name, node.level]));

describe('dictionaryItemTree', () => {
  it('按上级代码（pdm）组成树，同级保持原来的先后，级别从 1 开始；没有下级的行不带 children', () => {
    const tree = dictionaryItemTree(items);

    expect(shape(tree)).toEqual([
      [
        '耕地',
        1,
        [
          ['水田', 2],
          ['水浇地', 2, [['渠灌地', 3]]]
        ]
      ],
      ['林地', 1]
    ]);
    expect(tree[1]).not.toHaveProperty('children');
  });

  it('没有字典项时是空数组', () => {
    expect(dictionaryItemTree([])).toEqual([]);
  });

  it('上级代码缺失的孤立项和环引用节点挂为一级展示，不静默丢弃', () => {
    const withOrphans = [
      item('耕地', '01'),
      item('孤立父项', '9901', '99'),
      item('孤立子项', '990101', '9901'),
      item('环甲', 'loop-a', 'loop-b'),
      item('环乙', 'loop-b', 'loop-a')
    ];
    const tree = dictionaryItemTree(withOrphans);
    expect(shape(tree)).toEqual([
      ['耕地', 1],
      ['孤立父项', 1, [['孤立子项', 2]]],
      ['环甲', 1, [['环乙', 2]]]
    ]);
  });

  it('多个代码为空的字典项均作为一级独立展示，不互相匹配成父子', () => {
    const withBlanks = [item('无代码甲', ''), item('无代码乙', ''), item('耕地', '01')];
    expect(shape(dictionaryItemTree(withBlanks))).toEqual([
      ['无代码甲', 1],
      ['无代码乙', 1],
      ['耕地', 1]
    ]);
    expect(dictionaryItemLevel(withBlanks, '无代码甲')).toBe(1);
    expect([...dictionaryItemBranch(withBlanks, '无代码甲')]).toEqual(['无代码甲']);
  });
});

describe('dictionaryItemLevel', () => {
  it('一级是 1、往下逐级加一，不存在的是 0', () => {
    expect(['耕地', '水浇地', '渠灌地', '缺失'].map(id => dictionaryItemLevel(items, id))).toEqual([1, 2, 3, 0]);
  });
});

describe('dictionaryItemBranch', () => {
  it('含自己和全部下级，不含同级；不存在时是空的', () => {
    expect([...dictionaryItemBranch(items, '耕地')].toSorted()).toEqual(['水浇地', '水田', '渠灌地', '耕地'].toSorted());
    expect([...dictionaryItemBranch(items, '水浇地')]).toEqual(['水浇地', '渠灌地']);
    expect([...dictionaryItemBranch(items, '林地')]).toEqual(['林地']);
    expect(dictionaryItemBranch(items, '缺失').size).toBe(0);
  });
});
