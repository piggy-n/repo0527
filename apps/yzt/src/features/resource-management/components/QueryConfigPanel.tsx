import { ArrowLeft, Link } from '@element-plus/icons-vue';
import { MxPanel, MxSection } from '@mx/ui';
import {
  ElAlert,
  ElButton,
  ElMessage,
  ElSkeleton,
  ElSwitch,
  ElTable,
  ElTableColumn,
  ElTag
} from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import { EXCEL_ACCEPT } from '@/shared/file-transfer/excel';
import type { QueryConfigRow, useQueryConfig } from '../composables/useQueryConfig';
import { QUERY_CONTROL_LABELS } from '../query-config';
import { FieldNameCell } from './FieldNameCell';
import styles from './QueryConfigPanel.module.scss';

type QueryConfigOwner = ReturnType<typeof useQueryConfig>;

// 字段没有名称时用代码，作为控件的无障碍名称
function fieldLabel(row: QueryConfigRow) {
  return row.name || row.code;
}

// 控件类型由后端根据字段类型和是否关联字典返回，只读展示
function renderControl({ row }: { row: QueryConfigRow }) {
  return QUERY_CONTROL_LABELS[row.control];
}

/** 行内开关（启用、重要字段）：状态只跟随接口记录，提交中禁用防重复、延迟显示加载图标 */
const FieldSwitch = defineComponent({
  name: 'FieldSwitch',
  props: {
    checked: Boolean,
    pending: Boolean,
    disabled: Boolean,
    label: { type: String, required: true }
  },
  emits: {
    toggle: () => true
  },
  setup(props, { emit }) {
    const loading = useDelayedFlag(() => props.pending);

    function requestChange() {
      emit('toggle');
      return false;
    }

    return () => (
      <ElSwitch
        modelValue={props.checked}
        disabled={props.disabled || props.pending}
        loading={loading.value}
        aria-label={props.label}
        beforeChange={requestChange}
      />
    );
  }
});

/**
 * 资源的查询配置：在主区里替换列表显示，头部只有"返回"。每行即时生效：控件类型由后端只读展示，
 * 字段名称、启用状态、重要字段与关联字典直连后端；属性规范的导入紧跟"属性结构描述表"标题
 */
export const QueryConfigPanel = defineComponent({
  name: 'QueryConfigPanel',
  props: {
    owner: { type: Object as PropType<QueryConfigOwner>, required: true }
  },
  setup(props) {
    const showLoading = useDelayedFlag(() => props.owner.query.isLoading.value);
    const fileInput = ref<HTMLInputElement>();

    // 名称马上显示新的，后台保存；失败时拥有者撤掉待保存名称回到原值，这里提示原因
    async function rename(row: QueryConfigRow, value: string) {
      const error = await props.owner.renameField(row.attrId, value);
      if (error) {
        ElMessage.error(error);
      }
    }

    async function toggleEnabled(row: QueryConfigRow) {
      const error = await props.owner.toggleEnabled(row.attrId);
      if (error) {
        ElMessage.error(error);
      }
    }

    async function toggleImportant(row: QueryConfigRow) {
      const error = await props.owner.toggleImportant(row.attrId);
      if (error) {
        ElMessage.error(error);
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
      // 改名、关联保存中、导入中和字段加载失败时不能导入
      const disabled =
        owner.savingNames.value || owner.linkPending.value || owner.importer.pending.value || owner.query.isError.value;
      return (
        <>
          <input
            ref={fileInput}
            hidden
            type="file"
            accept={EXCEL_ACCEPT}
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

    function renderName({ row }: { row: QueryConfigRow }) {
      return (
        <FieldNameCell
          name={row.name}
          code={row.code}
          saving={row.savingName}
          disabled={props.owner.importer.pending.value}
          onCommit={(value: string) => void rename(row, value)}
        />
      );
    }

    function renderEnabled({ row }: { row: QueryConfigRow }) {
      const { owner } = props;
      return (
        <FieldSwitch
          checked={row.enabled}
          pending={row.savingStatus}
          disabled={owner.importer.pending.value || owner.query.isError.value}
          label={`${fieldLabel(row)}启用`}
          onToggle={() => void toggleEnabled(row)}
        />
      );
    }

    function renderImportant({ row }: { row: QueryConfigRow }) {
      const { owner } = props;
      return (
        <FieldSwitch
          checked={row.important}
          pending={row.savingImportant}
          disabled={owner.importer.pending.value || owner.query.isError.value}
          label={`${fieldLabel(row)}重要字段`}
          onToggle={() => void toggleImportant(row)}
        />
      );
    }

    // 选择框没有关联字典时"未关联"用警告色提醒；已关联直接展示后端返回的 dictName
    function renderDictionary({ row }: { row: QueryConfigRow }) {
      const { owner } = props;
      const linkedLabel = row.dictionaryName ?? row.dictionaryId;
      return (
        <div class={styles.dictionaryCell}>
          {row.dictionaryId !== null && linkedLabel !== null ? (
            <ElTag type="success" class={styles.dictionaryTag}>
              <span title={linkedLabel}>{linkedLabel}</span>
            </ElTag>
          ) : (
            <ElTag type={row.control === 'SELECT' ? 'warning' : 'info'}>未关联</ElTag>
          )}
          <ElButton
            class={styles.linkButton}
            size="small"
            type="primary"
            plain
            icon={Link}
            disabled={owner.importer.pending.value || owner.query.isError.value}
            aria-label={`${fieldLabel(row)}关联字典`}
            onClick={() => owner.startLink(row.attrId)}
          />
        </div>
      );
    }

    function renderBody() {
      const { owner } = props;
      const loaded = owner.fields.value !== undefined;
      return (
        <>
          {owner.query.isError.value && (
            <ElAlert class={styles.notice} type="error" closable={false}>
              字段加载失败{loaded ? '，当前显示上次结果' : ''}
              <ElButton link type="primary" onClick={() => void owner.query.refetch()}>
                重试字段
              </ElButton>
            </ElAlert>
          )}
          {loaded ? (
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
        <ElTable class={styles.table} height="100%" data={owner.rows.value} rowKey="attrId" emptyText="暂无字段">
          <ElTableColumn label="字段名称" minWidth="180">
            {{ default: renderName }}
          </ElTableColumn>
          <ElTableColumn prop="code" label="字段代码" minWidth="130" showOverflowTooltip />
          <ElTableColumn prop="fieldType" label="字段类型" width="100" align="center" />
          <ElTableColumn label="控件类型" width="120" align="center">
            {{ default: renderControl }}
          </ElTableColumn>
          <ElTableColumn label="启用状态" width="100" align="center">
            {{ default: renderEnabled }}
          </ElTableColumn>
          <ElTableColumn label="重要字段" width="100" align="center">
            {{ default: renderImportant }}
          </ElTableColumn>
          <ElTableColumn label="关联字典" minWidth="180" align="center">
            {{ default: renderDictionary }}
          </ElTableColumn>
        </ElTable>
      );
    }

    // 导入中或关联字典提交中不能离开；改名和启停照常离开，结果记在原来的资源上
    function renderHeaderActions() {
      const { owner } = props;
      return (
        <ElButton
          icon={ArrowLeft}
          disabled={owner.importer.pending.value || owner.linkPending.value}
          onClick={() => owner.close()}
        >
          返回
        </ElButton>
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
