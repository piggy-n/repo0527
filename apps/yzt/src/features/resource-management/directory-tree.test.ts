// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ResourceDirectory } from './api';
import {
  ancestorPath,
  descendantIds,
  directoryNames,
  findDirectory,
  findDirectoryByName,
  isResourceNode,
  nextSort,
  resourceNodes,
  topmostIds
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

  it('按 ID、按名称找节点和它的上级；上级路径不含自己，顶层是空字符串', () => {
    const urban = findDirectory(TREE, 'urban');
    expect(urban?.ancestors.map(node => node.id)).toEqual(['base', 'land']);
    expect(ancestorPath(urban)).toBe('基础库 / 土地资源');
    expect(ancestorPath(findDirectory(TREE, 'three'))).toBe('');
    expect(ancestorPath(undefined)).toBe('');
    expect(findDirectory(TREE, 'missing')).toBeUndefined();
    expect(findDirectoryByName(TREE, '变更调查')?.node.id).toBe('change');
    expect(findDirectoryByName(TREE, '变更调查')?.ancestors.map(node => node.name)).toEqual(['基础库', '土地资源']);
  });

  it('下级的 ID、全树名称', () => {
    expect(descendantIds(TREE[0])).toEqual(['land', 'change', 'urban', 'water']);
    expect(descendantIds(TREE[1])).toEqual([]);
    expect([...directoryNames(TREE)]).toEqual(['基础库', '土地资源', '变更调查', '城市细化监测', '水资源', '三区三线']);
  });

  it('新增排在同级最后：最大的 sort 加 1；没有同级或都没有 sort 时是 0', () => {
    expect(nextSort(TREE)).toBe(20);
    expect(nextSort([])).toBe(0);
    expect(nextSort([{ id: 'a', name: 'a' }, { id: 'b', name: 'b', sort: null }])).toBe(0);
  });

  it('勾选里只留最上层的，按树的顺序', () => {
    expect(topmostIds(TREE, new Set(['urban', 'three', 'land', 'water']))).toEqual(['land', 'water', 'three']);
    expect(topmostIds(TREE, new Set(['missing']))).toEqual([]);
  });
});
