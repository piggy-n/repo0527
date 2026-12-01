import { ElCheckbox, ElTree, type TreeNodeData } from 'element-plus';
import { computed, defineComponent, type PropType, ref, watch } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import type { CatalogCategory, Resource, ResourceCatalog, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { QueryLayers } from '../composables/useQueryLayers';
import styles from './ResourceYearTree.module.scss';

/** 树的节点：分类，或者一个资源 */
interface TreeNode {
  readonly key: string;
  readonly label: string;
  readonly resource?: Resource;
  readonly children?: readonly TreeNode[];
}

const GEOMETRY_ICONS: Readonly<Record<ResourceGeometry, IconName>> = {
  fill: 'geometry-polygon',
  line: 'geometry-line',
  circle: 'geometry-point'
};

const TREE_PROPS = { label: 'label', children: 'children' } as const;

const RESOURCE_PREFIX = 'resource:';

// 分类下面没有资源时不显示
function categoryNode(category: CatalogCategory, catalog: ResourceCatalog): TreeNode | null {
  const children = category.children.flatMap((child): TreeNode[] => {
    if (child.kind === 'category') {
      const node = categoryNode(child, catalog);
      return node ? [node] : [];
    }
    const resource = catalog.resources.get(child.code);
    return resource ? [{ key: `${RESOURCE_PREFIX}${resource.code}`, label: resource.name, resource }] : [];
  });
  return children.length > 0 ? { key: `category:${category.id}`, label: category.name, children } : null;
}

const descending = (years: readonly number[]) => years.toSorted((a, b) => b - a);

// 进来时图层是空的，同现状底图展开全部分类（ADR 0094）
function categoryKeys(list: readonly TreeNode[]): string[] {
  return list.flatMap(node => (node.children ? [node.key, ...categoryKeys(node.children)] : []));
}

// 名称包含搜索的文字；分类下面有匹配的资源时 ElTree 自己留着分类并展开
function matches(value: string, data: TreeNodeData): boolean {
  return value === '' || (typeof data.label === 'string' && data.label.includes(value));
}

/**
 * 数据查询的资源目录（ADR 0176 第 3 节，原型 local/design/resource-year/ 的 ①）：资源一行是三态复选框、几何图标、名称，
 * 下一行是它全部年份的标签（新的在前）。点标签加入或移出这一年；复选框没全选时全选、全选时全不选，点资源名同点复选框；
 * 加入了至少一年时整块浅蓝底。分类默认全部展开，搜索时只留匹配的
 */
export const ResourceYearTree = defineComponent({
  name: 'ResourceYearTree',
  props: {
    catalog: { type: Object as PropType<ResourceCatalog>, required: true },
    layers: { type: Object as PropType<QueryLayers>, required: true },
    /** 搜索的文字：名称包含它的资源和分类 */
    search: { type: String, default: '' }
  },
  setup(props) {
    const tree = ref<InstanceType<typeof ElTree>>();
    const nodes = computed(() =>
      props.catalog.categories.flatMap(category => {
        const node = categoryNode(category, props.catalog);
        return node ? [node] : [];
      })
    );
    const expanded = computed(() => categoryKeys(nodes.value));

    watch(
      () => [props.search.trim(), nodes.value] as const,
      ([value]) => tree.value?.filter(value),
      { flush: 'post' }
    );

    // 点资源名同点复选框；分类由 ElTree 展开、收起
    const onNodeClick = (data: TreeNodeData) => {
      const key: unknown = data.key;
      const resource =
        typeof key === 'string' && key.startsWith(RESOURCE_PREFIX)
          ? props.catalog.resources.get(key.slice(RESOURCE_PREFIX.length))
          : undefined;
      if (resource) {
        props.layers.toggleAll(resource);
      }
    };

    const renderResource = (resource: Resource) => {
      const { layers } = props;
      const selection = layers.selectionOf(resource);
      return (
        <div
          class={[styles.resource, selection !== 'none' && styles.selected]}
          data-resource={resource.code}
          data-selection={selection}
        >
          <div class={styles.line}>
            <span class={styles.check} onClick={(event: MouseEvent) => event.stopPropagation()}>
              <ElCheckbox
                class="checkbox-quiet"
                modelValue={selection === 'all'}
                indeterminate={selection === 'some'}
                aria-label={`${resource.name}的全部年份`}
                onChange={() => layers.toggleAll(resource)}
              />
            </span>
            <SvgIcon class={styles.icon} name={GEOMETRY_ICONS[resource.geometry]} size={16} />
            <span class={styles.name} title={resource.name}>
              {resource.name}
            </span>
          </div>
          <div class={styles.years} onClick={(event: MouseEvent) => event.stopPropagation()}>
            {descending(resource.years).map(year => {
              const on = layers.has(resource.code, year);
              return (
                <button
                  key={year}
                  type="button"
                  class={[styles.year, on && styles.on]}
                  aria-pressed={on}
                  aria-label={`${resource.name} ${year}`}
                  onClick={() => layers.toggleYear(resource.code, year)}
                >
                  {year}
                </button>
              );
            })}
          </div>
        </div>
      );
    };

    return () => (
      <ElTree
        ref={tree}
        class={styles.tree}
        data={nodes.value}
        nodeKey="key"
        props={TREE_PROPS}
        defaultExpandedKeys={expanded.value}
        filterNodeMethod={matches}
        emptyText="没有匹配的资源"
        onNode-click={onNodeClick}
      >
        {{
          default: ({ data }: { data: TreeNode }) =>
            data.resource ? (
              renderResource(data.resource)
            ) : (
              <span class={styles.category} title={data.label}>
                {data.label}
              </span>
            )
        }}
      </ElTree>
    );
  }
});
