import { describe, expect, it } from 'vitest';
import { defaultExpandedKeys, expandableKeys, type TreeAccess } from './default-expanded';

interface Node {
  readonly id: string;
  readonly children?: readonly Node[];
}

const access: TreeAccess<Node> = { keyOf: node => node.id, childrenOf: node => node.children };

const tree: Node[] = [
  { id: '空', children: [] },
  {
    id: '基础库',
    children: [
      { id: '海洋', children: [] },
      { id: '土地', children: [{ id: '三调' }, { id: '耕地' }] },
      { id: '森林', children: [{ id: '林草湿' }] }
    ]
  },
  { id: '专题库', children: [{ id: '监测', children: [{ id: '城市' }] }] }
];

const expanded = (...chosen: string[]) => defaultExpandedKeys(tree, access, node => chosen.includes(node.id));

describe('defaultExpandedKeys', () => {
  it('只展开选中的节点所在的路径，有多个就都展开', () => {
    expect(expanded('林草湿')).toStrictEqual(['基础库', '森林']);
    expect(expanded('耕地', '城市')).toStrictEqual(['基础库', '土地', '专题库', '监测']);
  });

  it('选中的分类自己不展开；选中顶层的节点时都收起', () => {
    expect(expanded('森林')).toStrictEqual(['基础库']);
    expect(expanded('专题库')).toStrictEqual([]);
  });

  it('没有选中的、选中的不在树里时展开第一条路径，跳过空分类', () => {
    expect(expanded()).toStrictEqual(['基础库', '土地']);
    expect(expanded('没有这个')).toStrictEqual(['基础库', '土地']);
  });

  it('第一个节点就是末级、没有末级时不展开', () => {
    expect(defaultExpandedKeys([{ id: '甲' }, ...tree], access)).toStrictEqual([]);
    expect(defaultExpandedKeys([{ id: '空', children: [] }], access)).toStrictEqual([]);
    expect(defaultExpandedKeys([], access)).toStrictEqual([]);
  });
});

it('expandableKeys 列出有下级的分类', () => {
  expect(expandableKeys(tree, access)).toStrictEqual(['基础库', '土地', '森林', '专题库', '监测']);
});
