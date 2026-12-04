// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { required } from '@/shared/testing/required';
import type { ResourceDirectory } from './api';
import {
  ancestorPath,
  directoryIds,
  findAddedDirectory,
  findDirectory,
  isResourceNode,
  nextSort,
  resourceNodes,
  siblingDirectories
} from './directory-tree';

// 基础库 → 土地资源 → 变更调查、城市细化监测；空数组的下级也是资源节点；顶层的三区三线没有下级
const TREE: ResourceDirectory[] = [
  {
    id: 'base',
    name: '基础库',
    sort: 0,
    children: [
      {
        id: 'land',
        name: '土地资源',
        sort: 1,
        children: [
          { id: 'change', name: '变更调查', sort: 1, children: null },
          { id: 'urban', name: '城市细化监测', sort: 2 }
        ]
      },
      { id: 'water', name: '水资源', sort: 4, children: [] }
    ]
  },
  { id: 'three', name: '三区三线', sort: 19, children: null }
];

describe('资源目录树', () => {
  it('没有下级（null、缺省、空数组）的是资源节点，按树的顺序列出', () => {
    expect(TREE.map(isResourceNode)).toEqual([false, true]);
    expect(resourceNodes(TREE).map(node => node.id)).toEqual(['change', 'urban', 'water', 'three']);
  });

  it('按 ID 找节点和它的上级；上级路径不含自己，顶层是空字符串', () => {
    const urban = findDirectory(TREE, 'urban');
    expect(urban?.ancestors.map(node => node.id)).toEqual(['base', 'land']);
    expect(ancestorPath(urban)).toBe('基础库 / 土地资源');
    expect(ancestorPath(findDirectory(TREE, 'three'))).toBe('');
    expect(ancestorPath(undefined)).toBe('');
    expect(findDirectory(TREE, 'missing')).toBeUndefined();
  });

  it('按父级获取同级目录，按既有 ID 集合精准定位父子重名或跨级重名的新增节点', () => {
    expect(siblingDirectories(TREE, null).map(node => node.id)).toEqual(['base', 'three']);
    expect(siblingDirectories(TREE, 'base').map(node => node.id)).toEqual(['land', 'water']);
    expect(siblingDirectories(TREE, 'missing')).toEqual([]);

    const before = directoryIds(TREE);
    expect([...before]).toEqual(['base', 'land', 'change', 'urban', 'water', 'three']);
    // 模拟在「基础库」下新增与父级同名的「基础库」，以及在「三区三线」下新增与跨级同名的「水资源」
    const base = required(TREE[0], '基础库');
    const three = required(TREE[1], '三区三线');
    const after: ResourceDirectory[] = [
      {
        ...base,
        children: [...(base.children ?? []), { id: 'new-dup-parent', name: '基础库', parentId: 'base' }]
      },
      {
        ...three,
        children: [{ id: 'new-dup-cross', name: '水资源', parentId: 'three' }]
      },
      { id: 'new-top', name: '水资源', parentId: null }
    ];
    const dupParent = findAddedDirectory(after, 'base', '基础库', before);
    expect(dupParent?.node.id).toBe('new-dup-parent');
    expect(dupParent?.ancestors.map(node => node.id)).toEqual(['base']);

    const dupCross = findAddedDirectory(after, 'three', '水资源', before);
    expect(dupCross?.node.id).toBe('new-dup-cross');
    expect(dupCross?.ancestors.map(node => node.id)).toEqual(['three']);

    const dupTop = findAddedDirectory(after, null, '水资源', before);
    expect(dupTop?.node.id).toBe('new-top');
    expect(dupTop?.ancestors).toEqual([]);
  });

  it('新增排在同级最后：最大的 sort 加 1；没有同级或都没有 sort 时是 0', () => {
    expect(nextSort(TREE)).toBe(20);
    expect(nextSort([])).toBe(0);
    expect(nextSort([{ id: 'a', name: 'a' }, { id: 'b', name: 'b', sort: null }])).toBe(0);
  });
});
