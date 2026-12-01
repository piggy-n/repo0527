import { defineComponent, type PropType } from 'vue';
import { TreeAction } from '@/shared/tree-row/TreeRow';
import type { ResourceDirectory } from '../api';
import { isResourceNode } from '../directory-tree';
import { useResourceCountQuery } from '../queries';

/**
 * 资源目录一行的行尾操作，做不了的直接不显示（用户 2026-12-01）：有下级的目录节点不能删除、不能调入资源；
 * 有资源的资源节点不能删除、不能新增下级。条数还在读时这两个先不显示，读失败时显示，点了以后照常再查一次
 * （查到的条数写回缓存，行尾跟着变）
 */
export const DirectoryActions = defineComponent({
  name: 'DirectoryActions',
  props: {
    node: { type: Object as PropType<ResourceDirectory>, required: true },
    disabled: Boolean,
    // 组件样例：不读条数（不请求接口），资源节点按没有资源显示
    skipCounts: Boolean
  },
  emits: {
    add: () => true,
    transfer: () => true,
    edit: () => true,
    remove: () => true
  },
  setup(props, { emit }) {
    const count = useResourceCountQuery(() =>
      isResourceNode(props.node) && !props.skipCounts ? props.node.name : null
    );

    // 资源节点下确定没有资源（或条数读失败，交给点了以后的检查）
    function empty(): boolean {
      if (props.skipCounts) {
        return true;
      }
      const data = count.data.value;
      if (data?.name === props.node.name) {
        return data.count === 0;
      }
      return data === undefined && count.isError.value;
    }

    return () => {
      const { node, disabled } = props;
      const resource = isResourceNode(node);
      const free = resource && empty();
      return [
        (!resource || free) && (
          <TreeAction
            key="add"
            icon="tree-node-add"
            label="新增下级"
            ariaLabel={`在${node.name}新增下级`}
            disabled={disabled}
            onClick={() => emit('add')}
          />
        ),
        resource && (
          <TreeAction
            key="transfer"
            icon="tree-node-transfer"
            label="调入资源"
            ariaLabel={`调入资源到${node.name}`}
            disabled={disabled}
            onClick={() => emit('transfer')}
          />
        ),
        <TreeAction
          key="edit"
          icon="tree-node-edit"
          label="编辑"
          ariaLabel={`编辑${node.name}`}
          disabled={disabled}
          onClick={() => emit('edit')}
        />,
        free && (
          <TreeAction
            key="remove"
            icon="trash"
            label="删除"
            ariaLabel={`删除${node.name}`}
            danger
            disabled={disabled}
            onClick={() => emit('remove')}
          />
        )
      ];
    };
  }
});
