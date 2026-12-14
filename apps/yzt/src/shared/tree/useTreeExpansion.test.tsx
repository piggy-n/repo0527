import { flushPromises, mount } from '@vue/test-utils';
import { ElTree, type TreeInstance } from 'element-plus';
import { describe, expect, it } from 'vitest';
import { defineComponent, nextTick, ref } from 'vue';
import { required } from '../testing/required';
import { useTreeExpansion } from './useTreeExpansion';

interface Node {
  readonly id: string;
  readonly name: string;
  readonly children?: readonly Node[];
}

const NODES: readonly Node[] = [
  { id: 'cat-1', name: '分类一', children: [{ id: 'leaf-1', name: '叶一' }] },
  { id: 'cat-2', name: '分类二', children: [{ id: 'leaf-2', name: '叶二' }] },
  { id: 'cat-3', name: '分类三', children: [{ id: 'leaf-3', name: '叶三' }] }
];

describe('useTreeExpansion', () => {
  it('已挂载且数据未变时，reset 会收回手工展开的历史节点，reveal 会立即展开新增上级', async () => {
    const chosen = ref<string>('leaf-1');
    let expansion: ReturnType<typeof useTreeExpansion<Node>> | undefined;

    const Host = defineComponent({
      setup() {
        const tree = ref<TreeInstance>();
        const api = useTreeExpansion<Node>({
          tree,
          nodes: () => NODES,
          keyOf: node => node.id,
          childrenOf: node => node.children,
          isChosen: node => node.id === chosen.value
        });
        expansion = api;
        return () => (
          <ElTree
            ref={tree}
            data={[...NODES]}
            nodeKey="id"
            props={{ label: 'name', children: 'children' }}
            defaultExpandedKeys={api.keys.value}
            autoExpandParent={false}
            onNode-expand={api.onExpand}
            onNode-collapse={api.onCollapse}
          />
        );
      }
    });

    const wrapper = mount(Host);
    const treeExpansion = required(expansion, '树展开拥有者');
    await nextTick();

    const expandedNames = () =>
      wrapper.findAll('.el-tree-node.is-expanded > .el-tree-node__content').map(el => el.text().trim());
    const row = (name: string) =>
      required(
        wrapper.findAll('.el-tree-node__content').find(el => el.text().trim() === name),
        `${name}行`
      );

    expect(expandedNames()).toStrictEqual(['分类一']);

    // 手工展开“分类二”
    await row('分类二').trigger('click');
    await nextTick();
    expect(expandedNames()).toStrictEqual(['分类一', '分类二']);

    // 切换目标并调用 reset()：即使树未重建、nodes 未变，也应收起“分类二”并按新默认只展开“分类三”
    chosen.value = 'leaf-3';
    treeExpansion.reset();
    await flushPromises();
    expect(expandedNames()).toStrictEqual(['分类三']);

    // reveal 新增上级：已挂载树立即展开对应分类
    treeExpansion.reveal(['cat-2']);
    await flushPromises();
    expect(expandedNames()).toStrictEqual(['分类二', '分类三']);
  });
});
