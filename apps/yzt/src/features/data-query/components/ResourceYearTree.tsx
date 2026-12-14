import { ElCheckbox, ElTree, type TreeNodeData } from 'element-plus';
import { computed, defineComponent, type PropType, ref, watch } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import type { CatalogCategory, Resource, ResourceCatalog, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { QueryLayers } from '../composables/useQueryLayers';
import { notifyLayerToggle } from './query-messages';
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
 * 数据查询的资源目录（ADR 0176 第 3 节）：资源一行是几何图标、名称和行尾的三态复选框（同现状底图的资源树，用户 2026-11-30），
 * 下一行是它全部年份的标签（新的在前）。点标签加入或移出这一年；点资源这一行（复选框只是图形）没全选时全选、全选时全不选。
 * 加入了没有只看复选框和标签，没有底色。分类默认全部展开，搜索时只留匹配的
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

    let filtered = false;
    watch(
      () => [tree.value, props.search.trim(), nodes.value] as const,
      ([instance, value]) => {
        if (!instance || (value === '' && !filtered)) {
          return;
        }
        filtered = value !== '';
        instance.filter(value);
      },
      { flush: 'post' }
    );

    // 点资源这一行：全选或全不选（行尾的复选框不接指针，点在框上也是点在行上）；分类由 ElTree 展开、收起
    const onNodeClick = (data: TreeNodeData) => {
      const key: unknown = data.key;
      const resource =
        typeof key === 'string' && key.startsWith(RESOURCE_PREFIX)
          ? props.catalog.resources.get(key.slice(RESOURCE_PREFIX.length))
          : undefined;
      if (resource) {
        notifyLayerToggle(props.layers.toggleAll(resource));
      }
    };

    const renderResource = (resource: Resource) => {
      const { layers } = props;
      const selection = layers.selectionOf(resource);
      return (
        <div class={styles.resource} data-resource={resource.code} data-selection={selection}>
          <div class={styles.line}>
            <SvgIcon class={styles.icon} name={GEOMETRY_ICONS[resource.geometry]} size={16} />
            <span class={styles.name} title={resource.name}>
              {resource.name}
            </span>
            {/* 行尾的复选框只是图形，单击的是整行；加入了几年写成看不见的文字 */}
            {selection !== 'none' && (
              <span class={styles.hiddenText}>{selection === 'all' ? '已加入全部年份' : '已加入部分年份'}</span>
            )}
            <span class={styles.end} aria-hidden="true">
              <ElCheckbox
                class={['checkbox-quiet', styles.check]}
                modelValue={selection === 'all'}
                indeterminate={selection === 'some'}
                tabindex={-1}
              />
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
                  onClick={() => notifyLayerToggle(layers.toggleYear(resource.code, year))}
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
