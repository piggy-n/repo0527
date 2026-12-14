// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { DictionaryItem } from './api';
import { dictionaryItemLevel, type DictionaryItemNode, dictionaryItemTree, filterDictionaryItems } from './item-tree';

const item = (id: string, code: string, parentId: string | null = null): DictionaryItem => ({
  id,
  categoryId: 'dict-1',
  parentId,
  name: id,
  code,
  sort: 1,
  remark: ''
});

// 耕地[水田、水浇地[渠灌地]]、林地
const items = [
  item('耕地', '01'),
  item('水田', '0101', '耕地'),
  item('林地', '03'),
  item('水浇地', '0102', '耕地'),
  item('渠灌地', '010201', '水浇地')
];

// 只留名称、级别和下级，看树的形状
type Shape = [string, number, Shape[]?];
const shape = (nodes: readonly DictionaryItemNode[]): Shape[] =>
  nodes.map(node => (node.children ? [node.name, node.level, shape(node.children)] : [node.name, node.level]));

describe('dictionaryItemTree', () => {
  it('按上级 ID（pdm）与 id 组成树，同级保持原来的先后，级别从 1 开始；没有下级的行不带 children', () => {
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

  it('上级 ID 缺失的孤立项和环引用节点挂为一级展示，不静默丢弃', () => {
    const withOrphans = [
      item('耕地', '01'),
      item('孤立父项', '9901', 'missing-id'),
      item('孤立子项', '990101', '孤立父项'),
      item('环甲', 'loop-a', '环乙'),
      item('环乙', 'loop-b', '环甲')
    ];
    const tree = dictionaryItemTree(withOrphans);
    expect(shape(tree)).toEqual([
      ['耕地', 1],
      ['孤立父项', 1, [['孤立子项', 2]]],
      ['环甲', 1, [['环乙', 2]]]
    ]);
  });

  it('代码为空的父项同样按 id 挂载子项，多个无代码一级项互不影响', () => {
    const withBlanks = [
      item('农用地', ''),
      item('耕地', '01', '农用地'),
      item('无代码子项', '', '耕地'),
      item('无代码一级', '')
    ];
    expect(shape(dictionaryItemTree(withBlanks))).toEqual([
      ['农用地', 1, [['耕地', 2, [['无代码子项', 3]]]]],
      ['无代码一级', 1]
    ]);
    expect(dictionaryItemLevel(withBlanks, '无代码子项')).toBe(3);
  });
});

describe('dictionaryItemLevel', () => {
  it('一级是 1、往下逐级加一，不存在的是 0', () => {
    expect(['耕地', '水浇地', '渠灌地', '缺失'].map(id => dictionaryItemLevel(items, id))).toEqual([1, 2, 3, 0]);
  });

  it('上级 ID 成环时和树里显示的级别一致：环里先出现的挂为一级，往下逐级加一', () => {
    const cycle = [item('环甲', 'a', '环丙'), item('环乙', 'b', '环甲'), item('环丙', 'c', '环乙')];

    expect(shape(dictionaryItemTree(cycle))).toEqual([['环甲', 1, [['环乙', 2, [['环丙', 3]]]]]]);
    expect(['环甲', '环乙', '环丙'].map(id => dictionaryItemLevel(cycle, id))).toEqual([1, 2, 3]);
  });
});

const filter = (keyword: string, level: number | null = null) => {
  const { rows, matched } = filterDictionaryItems(dictionaryItemTree(items), { keyword, level });
  return { rows: shape(rows), matched: [...matched] };
};

describe('filterDictionaryItems', () => {
  it('名称或代码包含关键词的行连同上级留下，上级不算符合', () => {
    expect(filter('渠灌')).toEqual({ rows: [['耕地', 1, [['水浇地', 2, [['渠灌地', 3]]]]]], matched: ['渠灌地'] });
    expect(filter(' 03 ')).toEqual({ rows: [['林地', 1]], matched: ['林地'] });
  });

  it('按层级筛选，和关键词同时符合', () => {
    expect(filter('', 1)).toEqual({ rows: [['耕地', 1], ['林地', 1]], matched: ['耕地', '林地'] });
    expect(filter('水', 2)).toEqual({ rows: [['耕地', 1, [['水田', 2], ['水浇地', 2]]]], matched: ['水田', '水浇地'] });
    expect(filter('水', 1)).toEqual({ rows: [], matched: [] });
  });
});
