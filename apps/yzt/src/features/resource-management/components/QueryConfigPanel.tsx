import { ArrowLeft, Link } from '@element-plus/icons-vue';
import { MxPanel, MxSection } from '@mx/ui';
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
import { defineComponent, nextTick, type PropType, type Ref, ref } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import type { QueryConfigRow, useQueryConfig } from '../composables/useQueryConfig';
import { QUERY_CONTROL_LABELS, QUERY_CONTROLS, type QueryControl } from '../query-config';
import styles from './QueryConfigPanel.module.scss';

type QueryConfigOwner = ReturnType<typeof useQueryConfig>;

// 字段没有名称时用代码，作为控件的无障碍名称
function fieldLabel(row: QueryConfigRow) {
  return row.name || row.code;
}

// 等换上来的按钮渲染后再把焦点交给它
function focusAction(action: Ref<HTMLElement | undefined>) {
  void nextTick(() => action.value?.querySelector('button')?.focus());
}

/**
 * 资源的查询配置：在主区里替换列表显示。头部查看时是"返回""编辑"，编辑时原位换成"取消编辑""保存"，不显示"返回"；
 * 属性规范的导入紧跟"属性结构描述表"标题；草稿、保存和导入由拥有者（useQueryConfig）处理
 */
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
    const fileInput = ref<HTMLInputElement>();
    // 进出编辑时头部的按钮整组换掉，焦点交给换上来的那个，不掉到页面上
    const editAction = ref<HTMLElement>();
    const cancelAction = ref<HTMLElement>();

    function beginEdit() {
      props.owner.beginEdit();
      // 保存这时还不能点，焦点给取消编辑
      if (props.owner.editing.value) {
        focusAction(cancelAction);
      }
    }

    async function cancelEdit() {
      await props.owner.cancelEdit();
      if (!props.owner.editing.value) {
        focusAction(editAction);
      }
    }

    function save() {
      if (props.owner.save()) {
        ElMessage.success('查询配置已保存');
        focusAction(editAction);
      }
    }

    // 选了文件直接上传；清空输入框，失败后能再选同一个文件
    function selectFile(event: Event) {
      if (!(event.target instanceof HTMLInputElement)) {
        return;
      }
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) {
        void props.owner.importer.upload(file);
      }
    }

    function importText(): string {
      const { stage, percent, message } = props.owner.importer;
      if (stage.value === 'sending') {
        return percent.value === null ? '正在上传…' : `正在上传 ${percent.value}%`;
      }
      return stage.value === 'processing' ? '文件已发送，正在处理…' : message.value;
    }

    function renderImportStatus() {
      const { stage } = props.owner.importer;
      const text = importText();
      if (!text) {
        return null;
      }
      return (
        <p
          class={[
            styles.importStatus,
            stage.value === 'error' && styles.importError,
            stage.value === 'success' && styles.importSuccess
          ]}
          role={stage.value === 'error' ? 'alert' : 'status'}
          title={text}
        >
          {text}
        </p>
      );
    }

    function renderImportEntry() {
      const { owner } = props;
      // 编辑中、导入中和字段加载失败时不能导入
      const disabled = owner.editing.value || owner.importer.pending.value || owner.query.isError.value;
      return (
        <>
          <input
            ref={fileInput}
            hidden
            type="file"
            accept=".xlsx,.xls"
            aria-label="属性规范 Excel 文件"
            disabled={disabled}
            onChange={selectFile}
          />
          <ElButton link type="primary" disabled={disabled} onClick={() => fileInput.value?.click()}>
            导入
          </ElButton>
          <span class={styles.importHint}>（支持 .xlsx、.xls）</span>
        </>
      );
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

    // 去字典项管理会离开本页，导入中不能离开，同头部的"返回"
    function renderActions({ row }: { row: QueryConfigRow }) {
      return (
        <ElButton
          link
          type="primary"
          disabled={props.owner.importer.pending.value}
          onClick={() => emit('configureDictionary', row.dictionary?.id ?? null)}
        >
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
            <MxSection class={styles.attributes} title="属性结构描述表">
              {{
                extra: renderImportEntry,
                default: () => (
                  <>
                    {renderImportStatus()}
                    {renderTable()}
                  </>
                )
              }}
            </MxSection>
          ) : (
            showLoading.value && <ElSkeleton rows={8} animated aria-label="正在加载字段" />
          )}
        </>
      );
    }

    function renderTable() {
      const { owner } = props;
      return (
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
      );
    }

    // 按钮各包一层 span：间距只由 MxPanel 的头部决定，不叠加 Element 相邻按钮的外边距；整组换掉时各带 key，不复用按钮
    function renderHeaderActions() {
      const { owner } = props;
      if (owner.editing.value) {
        return (
          <>
            <span key="cancel" ref={cancelAction}>
              <ElButton onClick={() => void cancelEdit()}>取消编辑</ElButton>
            </span>
            <span key="save">
              <ElButton type="primary" disabled={!owner.dirty.value} onClick={save}>
                保存
              </ElButton>
            </span>
          </>
        );
      }
      // 导入中不能离开，也不能编辑
      const importing = owner.importer.pending.value;
      const loaded = owner.detail.value !== undefined && !owner.query.isError.value;
      return (
        <>
          <span key="back">
            <ElButton icon={ArrowLeft} disabled={importing} onClick={() => void owner.close()}>
              返回
            </ElButton>
          </span>
          <span key="edit" ref={editAction}>
            <ElButton type="primary" disabled={!loaded || importing} onClick={beginEdit}>
              {{ icon: () => <SvgIcon name="tree-node-edit" />, default: () => '编辑' }}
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
            default: renderBody
          }}
        </MxPanel>
      );
    };
  }
});
