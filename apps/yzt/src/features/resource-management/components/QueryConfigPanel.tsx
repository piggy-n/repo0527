import { ArrowLeft, EditPen, Link } from '@element-plus/icons-vue';
import { MxPanel } from '@mx/ui';
import {
  ElAlert,
  ElButton,
  ElMessage,
  ElOption,
  ElSelect,
  ElSkeleton,
  ElSwitch,
  ElTable,
  ElTableColumn,
  ElTag
} from 'element-plus';
import { defineComponent, type PropType } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import type { QueryConfigRow, useQueryConfig } from '../composables/useQueryConfig';
import { QUERY_CONTROL_LABELS, QUERY_CONTROLS, type QueryControl } from '../query-config';
import styles from './QueryConfigPanel.module.scss';

type QueryConfigOwner = ReturnType<typeof useQueryConfig>;

// 字段没有名称时用代码，作为控件的无障碍名称
function fieldLabel(row: QueryConfigRow) {
  return row.name || row.code;
}

/** 资源的查询配置：在主区里替换列表显示；修改入口在头部，草稿和保存由拥有者（useQueryConfig）处理 */
export const QueryConfigPanel = defineComponent({
  name: 'QueryConfigPanel',
  props: {
    owner: { type: Object as PropType<QueryConfigOwner>, required: true }
  },
  emits: {
    // 去字典项管理；未关联时是 null
    configureDictionary: (_dictionaryId: string | null) => true
  },
  setup(props, { emit }) {
    const showLoading = useDelayedFlag(() => props.owner.query.isLoading.value);

    function save() {
      if (props.owner.save()) {
        ElMessage.success('查询配置已保存');
      }
    }

    function renderControl({ row }: { row: QueryConfigRow }) {
      const { owner } = props;
      if (!owner.editing.value) {
        return <span>{QUERY_CONTROL_LABELS[row.config.control]}</span>;
      }
      return (
        <ElSelect
          aria-label={`${fieldLabel(row)}控件类型`}
          modelValue={row.config.control}
          onUpdate:modelValue={(control: QueryControl) => owner.setControl(row.code, control)}
        >
          {QUERY_CONTROLS.map(control => (
            <ElOption key={control} label={QUERY_CONTROL_LABELS[control]} value={control} />
          ))}
        </ElSelect>
      );
    }

    function renderEnabled({ row }: { row: QueryConfigRow }) {
      const { owner } = props;
      return (
        <ElSwitch
          modelValue={row.config.enabled}
          disabled={!owner.editing.value}
          aria-label={`${fieldLabel(row)}启用`}
          onUpdate:modelValue={(enabled: string | number | boolean) => owner.setEnabled(row.code, enabled === true)}
        />
      );
    }

    function renderDictionary({ row }: { row: QueryConfigRow }) {
      const { owner } = props;
      return (
        <div class={styles.dictionaryCell}>
          {row.dictionary ? (
            <ElTag type="success" class={styles.dictionaryTag}>
              <span title={row.dictionary.name}>{row.dictionary.name}</span>
            </ElTag>
          ) : (
            <ElTag type="info">未关联</ElTag>
          )}
          {owner.editing.value && (
            <ElButton
              class={styles.linkButton}
              size="small"
              type="primary"
              plain
              icon={Link}
              aria-label={`${fieldLabel(row)}关联字典`}
              onClick={() => owner.startLink(row.code)}
            />
          )}
        </div>
      );
    }

    function renderActions({ row }: { row: QueryConfigRow }) {
      return (
        <ElButton link type="primary" onClick={() => emit('configureDictionary', row.dictionary?.id ?? null)}>
          配置字典项
        </ElButton>
      );
    }

    function renderBody() {
      const { owner } = props;
      const loaded = owner.detail.value !== undefined;
      return (
        <>
          {owner.error.value && (
            <ElAlert class={styles.notice} type="error" title={owner.error.value} closable={false} />
          )}
          {owner.query.isError.value && (
            <ElAlert class={styles.notice} type="error" closable={false}>
              字段加载失败{loaded ? '，当前显示上次结果' : ''}
              <ElButton link type="primary" onClick={() => void owner.query.refetch()}>
                重试字段
              </ElButton>
            </ElAlert>
          )}
          {loaded || owner.editing.value ? (
            <ElTable class={styles.table} height="100%" data={owner.rows.value} rowKey="code" emptyText="暂无字段">
              <ElTableColumn prop="name" label="字段名称" minWidth="160" showOverflowTooltip />
              <ElTableColumn prop="code" label="字段代码" minWidth="130" showOverflowTooltip />
              <ElTableColumn prop="fieldType" label="字段类型" width="100" align="center" />
              <ElTableColumn label="控件类型" width="150" align="center">
                {{ default: renderControl }}
              </ElTableColumn>
              <ElTableColumn label="启用状态" width="100" align="center">
                {{ default: renderEnabled }}
              </ElTableColumn>
              <ElTableColumn label="关联字典" minWidth="180" align="center">
                {{ default: renderDictionary }}
              </ElTableColumn>
              <ElTableColumn label="操作" width="110" align="center">
                {{ default: renderActions }}
              </ElTableColumn>
            </ElTable>
          ) : (
            showLoading.value && <ElSkeleton rows={8} animated aria-label="正在加载字段" />
          )}
        </>
      );
    }

    // 按钮各包一层 span：间距只由 MxPanel 的头部和底栏决定，不叠加 Element 相邻按钮的外边距
    function renderHeaderActions() {
      const { owner } = props;
      const loaded = owner.detail.value !== undefined && !owner.query.isError.value;
      return (
        <>
          <span>
            <ElButton icon={ArrowLeft} onClick={() => void owner.close()}>
              返回
            </ElButton>
          </span>
          {!owner.editing.value && (
            <span>
              <ElButton type="primary" icon={EditPen} disabled={!loaded} onClick={owner.beginEdit}>
                修改
              </ElButton>
            </span>
          )}
        </>
      );
    }

    function renderFooter() {
      const { owner } = props;
      return (
        <>
          <span>
            <ElButton onClick={() => void owner.cancelEdit()}>取消编辑</ElButton>
          </span>
          <span>
            <ElButton type="primary" disabled={!owner.dirty.value} onClick={save}>
              保存
            </ElButton>
          </span>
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
          title={target?.name ?? '查询配置'}
          description={`${target?.year ?? '年份未提供'} · 查询配置`}
          data-query-config
        >
          {{
            actions: renderHeaderActions,
            default: renderBody,
            // 查看时不留空的底栏
            footer: owner.editing.value ? renderFooter : undefined
          }}
        </MxPanel>
      );
    };
  }
});
