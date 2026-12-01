import { ArrowDown, ArrowLeft, ArrowUp } from '@element-plus/icons-vue';
import { useMediaQuery } from '@vueuse/core';
import { MxPanel, MxSection, MxTitle } from '@mx/ui';
import { ElAlert, ElButton, ElPopover, ElSkeleton, ElTable, ElTableColumn } from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import type { ResourceAttribute, ResourceDetail } from '../api';
import type { useResourceDetail } from '../composables/useResourceDetail';
import styles from './ResourceDetailPanel.module.scss';

type ResourceDetailOwner = ReturnType<typeof useResourceDetail>;
type MetadataItems = [label: string, value: string | number | null | undefined][];

// 宽度不超过 760 或高度不超过 700 时元数据默认收起，同一时间只展开一组，属性表留在主区
const COMPACT_DETAIL_QUERY = '(max-width: 760px), (max-height: 700px)';

// 空值和表格的全局样式一样显示 -
const EMPTY_VALUE = '-';

// 元数据固定占高：长值省略，点开看全文，不把属性表挤下去
function renderMetadata(items: MetadataItems) {
  return (
    <dl class={styles.metadata}>
      {items.map(([label, value]) => {
        const text = value === null || value === undefined || value === '' ? EMPTY_VALUE : String(value);
        return (
          <div class={styles.metadataItem} key={label}>
            <dt>{label}</dt>
            <dd>
              <ElPopover trigger="click" width={280} content={text}>
                {{
                  reference: () => (
                    <button type="button" class={styles.value} title={text} aria-label={`${label}：${text}`}>
                      {text}
                    </button>
                  )
                }}
              </ElPopover>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function datasetItems(data: ResourceDetail): MetadataItems {
  return [
    ['数据集名称', data.datasetName],
    ['数据生产年份', data.year],
    ['数据来源', data.submit_unit],
    ['数据集图层列表', data.datasets]
  ];
}

function layerItems(data: ResourceDetail): MetadataItems {
  return [
    ['图层名称', data.layerName],
    ['要素类型', data.elementType],
    ['记录数目', data.layerRecord?.toLocaleString('zh-CN')],
    ['平面坐标系', data.coordinate]
  ];
}

// 没有名称时不渲染，单元格由表格的全局样式显示 -
function renderAttributeName({ row }: { row: ResourceAttribute }) {
  return row.name ? <span class={styles.attributeName}>{row.name}</span> : null;
}

function renderAttributes(attributes: ResourceAttribute[]) {
  return (
    <MxSection class={styles.attributes} title="属性结构描述表">
      <ElTable class={styles.attributeTable} height="100%" data={attributes} emptyText="暂无属性结构">
        <ElTableColumn label="字段名称" minWidth="200">
          {{ default: renderAttributeName }}
        </ElTableColumn>
        <ElTableColumn prop="code" label="字段代码" minWidth="130" />
        <ElTableColumn prop="fieldType" label="字段类型" minWidth="100" />
        <ElTableColumn prop="fieldLength" label="字段长度" width="100" />
      </ElTable>
    </MxSection>
  );
}

/** 资源详情（只读）：在主区里替换列表显示，头部只有返回；属性规范的导入在查询配置里 */
export const ResourceDetailPanel = defineComponent({
  name: 'ResourceDetailPanel',
  props: {
    owner: { type: Object as PropType<ResourceDetailOwner>, required: true }
  },
  setup(props) {
    const showLoading = useDelayedFlag(() => props.owner.query.isLoading.value);
    const compact = useMediaQuery(COMPACT_DETAIL_QUERY);
    // 窄屏、矮屏时展开着的那一组元数据
    const expanded = ref<string | null>(null);

    function renderMetadataSection(title: string, items: MetadataItems) {
      const collapsed = compact.value && expanded.value !== title;
      const renderToggle = () => (
        <ElButton
          link
          icon={collapsed ? ArrowDown : ArrowUp}
          aria-label={`${collapsed ? '展开' : '收起'}${title}`}
          aria-expanded={!collapsed}
          onClick={() => {
            expanded.value = collapsed ? title : null;
          }}
        />
      );
      return (
        <MxSection class={styles.metadataSection} title={title} data-collapsed={collapsed || undefined}>
          {{
            // 只有窄屏、矮屏可以收起
            extra: compact.value ? renderToggle : undefined,
            default: () => (collapsed ? [] : [renderMetadata(items)])
          }}
        </MxSection>
      );
    }

    function renderBody() {
      const { owner } = props;
      const data = owner.detail.value;
      return (
        <>
          {owner.query.isError.value && (
            <ElAlert class={styles.notice} type="error" closable={false}>
              资源详情加载失败{data ? '，当前显示上次结果' : ''}
              <ElButton link type="primary" onClick={() => void owner.query.refetch()}>
                重试详情
              </ElButton>
            </ElAlert>
          )}
          {data && (
            <>
              <div class={styles.categoryRow}>
                <MxTitle level="section">数据分类</MxTitle>
                <span>{data.resourceName || EMPTY_VALUE}</span>
              </div>
              {renderMetadataSection('数据集元数据', datasetItems(data))}
              {renderMetadataSection('空间要素图层元数据', layerItems(data))}
              {renderAttributes(data.attributes)}
            </>
          )}
          {!data && showLoading.value && <ElSkeleton rows={8} animated aria-label="正在加载资源详情" />}
        </>
      );
    }

    return () => {
      const { owner } = props;
      const target = owner.target.value;
      return (
        <MxPanel
          headerTone="muted"
          class={styles.panel}
          title={target?.name ?? '资源详情'}
          description={`${target?.year ?? '年份未提供'} · 查看`}
          data-resource-detail
        >
          {{
            actions: () => (
              <ElButton icon={ArrowLeft} onClick={owner.close}>
                返回
              </ElButton>
            ),
            default: renderBody
          }}
        </MxPanel>
      );
    };
  }
});
