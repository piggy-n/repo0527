import { ArrowDown, ArrowUp, Close, Refresh, Search } from '@element-plus/icons-vue';
import { useMapOverlay } from '@mx/map-vue';
import { MxTitle } from '@mx/ui';
import { ElButton, ElInput, ElMessage, ElTooltip } from 'element-plus';
import { computed, defineComponent, type PropType, ref, watch } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import { LabelEditor } from '@/shared/map/label/LabelEditor';
import { LayerPopover } from '@/shared/map/layer-panel/LayerPopover';
import { useLightDismiss } from '@/shared/map/popover/useLightDismiss';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import { activeFields, EMPTY_CONDITIONS } from '../conditions';
import type { DataQuery, QueryMode } from '../composables/useDataQuery';
import type { QueryPresetPayload } from '../query-presets';
import { MAX_QUERY_OBJECTS } from '../result-layers';
import { ConditionForm } from './ConditionForm';
import { ObjectTabs } from './ObjectTabs';
import { QueryPresetsPopover } from './QueryPresetsPopover';
import { type ObjectRow, QueryObjectList, renderObjectSwatch } from './QueryObjectList';
import { ResourceYearTree } from './ResourceYearTree';
import { SavePresetPopover } from './SavePresetPopover';
import { ScopeStep } from './ScopeStep';
import styles from './DataQueryPanel.module.scss';

const MODES: readonly { readonly id: QueryMode; readonly label: string }[] = [
  { id: 'query', label: '条件查询' },
  { id: 'ai', label: '智能问数' }
];

type StepId = 'objects' | 'scope' | 'conditions';

const STEPS: Readonly<Record<StepId, { readonly no: number; readonly title: string }>> = {
  objects: { no: 1, title: '查询对象' },
  scope: { no: 2, title: '查询范围' },
  conditions: { no: 3, title: '属性条件' }
};

// 浮层内部的下拉框或取色器展开时放行 Esc，让子控件单步收起（含取色器取消重置），不抢先关闭外层浮层
const SUB_POPPER_SELECTOR = '.el-select__popper, .el-color-picker__panel';
function hasOpenSubPopper(): boolean {
  for (const el of document.querySelectorAll<HTMLElement>(SUB_POPPER_SELECTOR)) {
    if (el.getAttribute('aria-hidden') !== 'true' && el.style.display !== 'none') {
      return true;
    }
  }
  return false;
}

// 步骤标题栏右边的图标按钮，悬停看说明，移出立即关闭（同地图页的提示，用户 2026-12-09）；
// 外面包一层 span 接收悬停和移出，避免禁用态无提示或点击变禁用后提示框残留
const renderStepIcon = (key: string, icon: IconName, label: string, onClick: () => void, disabled = false) => (
  <ElTooltip key={key} {...MAP_TOOLTIP_PROPS} content={label} placement="top">
    <span class={styles.stepIconWrap}>
      <ElButton class={styles.stepIcon} link aria-label={label} disabled={disabled} onClick={onClick}>
        {{ icon: () => <SvgIcon name={icon} size={15} /> }}
      </ElButton>
    </span>
  </ElTooltip>
);

/**
 * 数据查询面板（原型 local/design/data-query-v3）：条件查询是 ① 查询对象 → ② 查询范围 → ③ 属性条件 → 查询，
 * 改了什么都只标记结果过时、点查询才查；选资源时面板换成资源目录。智能问数是独立的演示
 */
export const DataQueryPanel = defineComponent({
  name: 'DataQueryPanel',
  props: {
    query: { type: Object as PropType<DataQuery>, required: true },
    collapsed: { type: Boolean, default: false },
    /** 标注侧边浮层的可选下界（如底部结果面板顶边减留白），用于避让下方结果面板 */
    labelBottomLimit: { type: Function as PropType<() => number | null | undefined>, default: undefined }
  },
  emits: {
    submit: () => true,
    ask: () => true,
    'update:collapsed': (collapsed: boolean) => typeof collapsed === 'boolean'
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    const panelRef = ref<HTMLElement>();
    const saveTriggerRef = ref<HTMLElement>();
    const presetsTriggerRef = ref<HTMLElement>();
    const popoverHostRef = ref<HTMLElement>();
    const presetsPopoverRef = ref<{ cancelRenameIfEditing?: () => boolean }>();
    useMapOverlay(element, 'left');
    const keyword = ref('');
    // 资源目录默认不打开，点"选择资源""添加资源"才打开（用户 2026-12-09）
    const pickerOpen = ref(false);
    // 贴边浮层（保存当前、查询方案、图层标注）互斥展开
    const activePopover = ref<'none' | 'save' | 'presets' | 'label'>('none');
    const labelKey = ref<string | null>(null);
    const lastLabelKey = ref<string | null>(null);
    // 三个步骤都能收起（用户 2026-12-09），只记在面板里
    const folded = ref<ReadonlySet<StepId>>(new Set());
    const close = () => {
      pickerOpen.value = false;
      keyword.value = '';
    };
    const closePopover = () => {
      activePopover.value = 'none';
      labelKey.value = null;
    };
    const togglePopover = (target: 'save' | 'presets') => {
      labelKey.value = null;
      activePopover.value = activePopover.value === target ? 'none' : target;
    };
    const toggleLabelPopover = (key: string) => {
      if (activePopover.value === 'label' && labelKey.value === key) {
        closePopover();
        return;
      }
      labelKey.value = key;
      lastLabelKey.value = key;
      activePopover.value = 'label';
    };
    useLightDismiss({
      active: () => activePopover.value !== 'none',
      contains: target =>
        popoverHostRef.value?.contains(target) === true ||
        saveTriggerRef.value?.contains(target) === true ||
        presetsTriggerRef.value?.contains(target) === true ||
        (target instanceof Element &&
          (target.closest('[data-layer-popover]') !== null ||
            target.closest('[data-label-trigger]') !== null ||
            target.closest('.mx-query-presets-popper') !== null ||
            target.closest('.el-popper') !== null)),
      onOutside: closePopover,
      passEscape: hasOpenSubPopper,
      onEscape: () => {
        if (activePopover.value === 'presets' && presetsPopoverRef.value?.cancelRenameIfEditing?.()) {
          return;
        }
        closePopover();
      }
    });
    watch(
      () => [props.collapsed, props.query.mode.value, pickerOpen.value] as const,
      ([isCollapsed, currentMode, isPickerOpen]) => {
        if (isCollapsed || currentMode !== 'query' || isPickerOpen) {
          closePopover();
        }
      }
    );
    watch(
      () => props.query.layers.entries.value.length,
      count => {
        if (count === 0 && activePopover.value === 'save') {
          closePopover();
        }
      }
    );

    const handleSavePreset = (name: string) => {
      const created = props.query.savePreset(name);
      if (created) {
        closePopover();
        ElMessage.success({ message: '已保存常用方案', grouping: true });
      }
    };

    const handleApplyPreset = (target: QueryPresetPayload) => {
      const outcome = props.query.applyPreset(target);
      if (!outcome.ok) {
        ElMessage.warning({ message: outcome.reason, grouping: true });
        return;
      }
      closePopover();
      if (outcome.skipped > 0) {
        ElMessage.warning({ message: `已回填方案，跳过 ${outcome.skipped} 个不可用资源`, grouping: true });
      } else {
        ElMessage.success({ message: '已回填查询条件', grouping: true });
      }
    };

    const handlePromoteHistory = (id: string) => {
      const created = props.query.presets.promoteHistory(id);
      if (created) {
        ElMessage.success({ message: '已加入常用方案', grouping: true });
      }
    };
    // 摘要里点了条件：关掉资源目录、回到条件查询，并确保步骤 ③ 展开
    watch(
      () => props.query.focus.value,
      focus => {
        if (focus) {
          close();
          props.query.setMode('query');
          if (folded.value.has('conditions')) {
            const next = new Set(folded.value);
            next.delete('conditions');
            folded.value = next;
          }
        }
      }
    );

    const rows = computed((): ObjectRow[] => {
      const { query } = props;
      return query.layers.entries.value.map(entry => {
        const resource = query.resourceOf(entry.code);
        const state = query.fieldsOf(entry.key);
        return {
          entry,
          name: resource?.name ?? entry.code,
          geometry: resource?.geometry ?? 'fill',
          conditions: state.status === 'ready' ? activeFields(state.fields, entry.conditions).length : 0,
          label: query.labels.availabilityOf(entry)
        };
      });
    });

    const openLabelRow = computed(() => {
      if (activePopover.value !== 'label' || labelKey.value === null || folded.value.has('objects')) {
        return null;
      }
      const row = rows.value.find(item => item.entry.key === labelKey.value);
      return row && row.label?.kind === 'available' ? row : null;
    });
    // 对象取消勾选、移除或切到空间查询结果态时，自动关闭其标注浮层
    watch(openLabelRow, row => {
      if (activePopover.value === 'label' && row === null) {
        closePopover();
      }
    });

    const isOpen = (id: StepId) => !folded.value.has(id);
    const toggleStep = (id: StepId) => {
      const next = new Set(folded.value);
      if (!next.delete(id)) {
        next.add(id);
      }
      folded.value = next;
    };
    // 标题栏：序号、名称、标签，右边是操作图标和收起 / 展开；没有内容的步骤不能收起
    const renderStepHead = (id: StepId, extra: unknown[] = [], actions: unknown[] = [], foldable = true) => {
      const { no, title } = STEPS[id];
      const open = isOpen(id);
      return (
        <header class={styles.stepHead}>
          <span class={styles.stepNo}>{no}</span>
          <span class={styles.stepTitle}>{title}</span>
          {extra}
          <span class={styles.stepTools}>
            {actions}
            {foldable && (
              <ElTooltip
                key="fold"
                {...MAP_TOOLTIP_PROPS}
                content={open ? `收起${title}` : `展开${title}`}
                placement="right"
              >
                <ElButton
                  class={styles.stepIcon}
                  link
                  icon={open ? ArrowUp : ArrowDown}
                  aria-label={open ? `收起${title}` : `展开${title}`}
                  aria-expanded={open}
                  onClick={() => toggleStep(id)}
                />
              </ElTooltip>
            )}
          </span>
        </header>
      );
    };

    const currentEntry = computed(() => {
      const key = props.query.layers.current.value;
      return props.query.layers.entries.value.find(entry => entry.key === key) ?? null;
    });

    const renderObjects = () => {
      const { layers } = props.query;
      const count = layers.entries.value.length;
      const open = isOpen('objects');
      return (
        <section class={[styles.step, !open && styles.stepFolded]} data-query-step="objects">
          {renderStepHead(
            'objects',
            [!open && count > 0 && <span class={styles.stepSummary}>{count} 项</span>],
            // 清空对象时画的范围、shp 一起清掉（用户 2026-12-09）
            [count > 0 && renderStepIcon('clear', 'trash', '清空查询对象', props.query.clearObjects)]
          )}
          {!open ? null : count === 0 ? (
            <button type="button" class={styles.pickEmpty} onClick={() => (pickerOpen.value = true)}>
              + 选择资源
            </button>
          ) : (
            [
              <QueryObjectList
                key="list"
                rows={rows.value}
                current={layers.current.value}
                labelOpenKey={openLabelRow.value?.entry.key ?? null}
                onSelect={layers.setCurrent}
                onCheck={layers.setChecked}
                onMove={layers.moveTo}
                onToggleLabel={toggleLabelPopover}
                onRemove={layers.remove}
              />,
              <button
                key="add"
                type="button"
                class={[styles.dashed, styles.objectAdd, pickerOpen.value && styles.dashedOn]}
                aria-expanded={pickerOpen.value}
                onClick={() => (pickerOpen.value = !pickerOpen.value)}
              >
                + 添加资源
              </button>
            ]
          )}
        </section>
      );
    };

    const renderConditions = () => {
      const entry = currentEntry.value;
      const { query } = props;
      const many = query.layers.entries.value.length > 1;
      const state = entry ? query.fieldsOf(entry.key) : null;
      // 有字段才有"清除"；没填、没加条件时不能点
      const fields = state?.status === 'ready' ? state.fields : [];
      const open = isOpen('conditions');
      const dirty =
        entry !== null &&
        (entry.conditions.added.length > 0 ||
          entry.conditions.match === 'OR' ||
          activeFields(fields, entry.conditions).length > 0);
      return (
        <section
          class={[styles.step, !entry && styles.stepDisabled, entry && open && styles.stepConditions, !open && styles.stepFolded]}
          data-query-step="conditions"
        >
          {renderStepHead(
            'conditions',
            [
              // 没勾的对象不画预览、查询时跳过，条件留着（用户 2026-12-09）
              entry && !entry.checked && (
                <span class={styles.offTag} data-object-off>
                  未勾选
                </span>
              )
            ],
            [
              entry &&
                fields.length > 0 &&
                renderStepIcon('clear', 'trash', '清除属性条件', () => query.layers.setConditions(entry.key, EMPTY_CONDITIONS), !dirty)
            ],
            entry !== null
          )}
          {/* 几个对象时在这里换当前对象或快捷移除，① 里的蓝底、结果栏的页签跟着换 */}
          {entry && open && many && (
            <ObjectTabs
              class={styles.objectTabs}
              label="属性条件的对象"
              removable
              tabs={query.layers.entries.value.map(item => ({
                key: item.key,
                label: `${query.resourceOf(item.code)?.name ?? item.code} ${item.year}`,
                color: item.color,
                off: !item.checked
              }))}
              current={entry.key}
              onSelect={(key: string) => query.layers.setCurrent(key)}
              onRemove={query.layers.remove}
            />
          )}
          {/* 面板里只有属性条件卡片区在自己里面滚，条件关系与条件表达式固定在其下方（用户 2026-12-10） */}
          {entry && open && (
            <ConditionForm
              key={entry.key}
              class={styles.conditionsForm}
              state={state ?? { status: 'loading' }}
              conditions={entry.conditions}
              scope={query.scope.summary.value.text}
              subject={{ name: query.resourceOf(entry.code)?.name ?? entry.code, year: entry.year }}
              table={entry.key}
              focus={query.focus.value}
              onUpdate={conditions => query.layers.setConditions(entry.key, conditions)}
              onRetry={() => query.retryFields(entry.key)}
            />
          )}
        </section>
      );
    };

    const renderQuery = () => {
      const hasObjects = props.query.layers.entries.value.length > 0;
      const submitting = props.query.submitting.value;
      return [
        <div key="body" class={styles.body}>
          {renderObjects()}
          <section
            class={[styles.step, !hasObjects && styles.stepDisabled, !isOpen('scope') && styles.stepFolded]}
            data-query-step="scope"
          >
            {renderStepHead(
              'scope',
              [
                hasObjects && !isOpen('scope') && (
                  <span class={styles.stepSummary} title={props.query.scope.summary.value.text}>
                    {props.query.scope.summary.value.text}
                  </span>
                )
              ],
              [],
              hasObjects
            )}
            {hasObjects && isOpen('scope') && <ScopeStep scope={props.query.scope} />}
          </section>
          {renderConditions()}
        </div>,
        hasObjects && (
          <footer key="footer" class={styles.footer}>
            <ElButton type="primary" loading={props.query.busy.value} onClick={() => emit('submit')}>
              {submitting ? '查询中…' : props.query.stale.value ? '重新查询' : '查询'}
            </ElButton>
            {/* 查询执行期间右侧次按钮切换为取消查询，落定后恢复清空结果（与结果栏关闭行为一致） */}
            {submitting ? (
              <ElButton key="cancel-query" data-query-cancel onClick={props.query.cancelSubmit}>
                取消查询
              </ElButton>
            ) : (
              <ElButton
                key="clear-results"
                disabled={props.query.results.runs.value.length === 0}
                onClick={props.query.closeResults}
              >
                清空结果
              </ElButton>
            )}
          </footer>
        )
      ];
    };

    const renderAi = () => {
      const { natural } = props.query;
      const parsing = natural.parsing.value;
      const aiSubmitting = props.query.submitting.value && props.query.results.active.value?.source === 'ai';
      const working = parsing || aiSubmitting;
      return (
        <div class={styles.ai} data-query-ai>
          <ElInput
            type="textarea"
            rows={5}
            resize="none"
            modelValue={natural.text.value}
            disabled={working}
            aria-label="问题"
            onUpdate:modelValue={(value: string) => natural.setText(value)}
          />
          <div class={styles.aiActions}>
            <ElButton link type="primary" icon={Refresh} disabled={working} onClick={natural.nextExample}>
              换一组
            </ElButton>
            <div class={styles.aiSubmitGroup}>
              {working && (
                <ElButton key="ai-cancel" data-ai-cancel onClick={props.query.cancelSubmit}>
                  取消
                </ElButton>
              )}
              <ElButton
                key="ai-ask"
                type="primary"
                loading={working}
                disabled={natural.text.value.trim() === ''}
                onClick={() => emit('ask')}
              >
                {parsing ? '解析中…' : aiSubmitting ? '查询中…' : '提问'}
              </ElButton>
            </div>
          </div>
        </div>
      );
    };

    const renderPicker = () => {
      const { query } = props;
      let tree: unknown = <div class={styles.status}>加载中</div>;
      if (query.catalog.value) {
        tree = <ResourceYearTree catalog={query.catalog.value} layers={query.layers} search={keyword.value} />;
      } else if (query.catalogStatus.value === 'failed') {
        tree = (
          <div class={styles.status}>
            资源目录加载失败
            <ElButton link type="primary" onClick={query.retryCatalog}>
              重试
            </ElButton>
          </div>
        );
      }
      const count = query.layers.entries.value.length;
      return (
        <section class={styles.picker} aria-label="选择资源" data-resource-picker>
          <header class={styles.pickerHead}>
            <MxTitle level="panel">选择资源</MxTitle>
            <button type="button" class={styles.back} aria-label="返回" onClick={close}>
              <SvgIcon name="arrow-left" size={16} />
            </button>
          </header>
          <div class={styles.pickerSearch}>
            <ElInput
              modelValue={keyword.value}
              clearable
              prefixIcon={Search}
              placeholder="搜索资源"
              ariaLabel="搜索资源"
              onUpdate:modelValue={(value: string) => (keyword.value = value)}
            />
          </div>
          <div class={styles.pickerTree}>{tree}</div>
          <footer class={styles.pickerFoot}>
            <span>
              已选 {count} / {MAX_QUERY_OBJECTS}
            </span>
            <ElButton type="primary" disabled={count === 0} onClick={close}>
              完成
            </ElButton>
          </footer>
        </section>
      );
    };

    return () => {
      if (props.collapsed) {
        return (
          <div ref={element} class={styles.root} data-data-query-panel>
            <button
              type="button"
              class={styles.strip}
              aria-label="展开数据查询"
              onClick={() => emit('update:collapsed', false)}
            >
              <SvgIcon class={styles.stripIcon} name="panel-expand" size={16} />
              <span class={styles.stripLabel}>数据查询</span>
            </button>
          </div>
        );
      }
      const mode = props.query.mode.value;
      const hasObjects = props.query.layers.entries.value.length > 0;
      // 选资源时面板换成资源目录，占满所在列的高度
      if (mode === 'query' && pickerOpen.value) {
        return (
          <div ref={element} class={styles.root} data-data-query-panel>
            <div class={[styles.panel, styles.panelFull]}>{renderPicker()}</div>
          </div>
        );
      }
      const activeLabelRow = openLabelRow.value;
      const labelAnchor = (): HTMLElement | null => {
        const key = openLabelRow.value?.entry.key ?? lastLabelKey.value;
        void rows.value;
        return key
          ? (panelRef.value?.querySelector<HTMLElement>(`[data-object-row="${CSS.escape(key)}"]`) ?? null)
          : null;
      };
      return (
        <div ref={element} class={styles.root} data-data-query-panel>
          <div ref={panelRef} class={styles.panel}>
            <div class={styles.tabs} role="tablist" aria-label="查询方式">
              {MODES.map(item => {
                const on = mode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    class={[styles.tab, on && styles.tabOn]}
                    onClick={() => props.query.setMode(item.id)}
                  >
                    {item.label}
                  </button>
                );
              })}
              <span class={styles.tabFill} />
              <div class={styles.headerTools}>
                {mode === 'query' && [
                  <ElTooltip
                    key="save"
                    {...MAP_TOOLTIP_PROPS}
                    content={hasObjects ? '保存当前为方案' : '请先选择查询对象'}
                    placement="top"
                  >
                    <span ref={saveTriggerRef} class={styles.stepIconWrap}>
                      <ElButton
                        class={[styles.headerIcon, activePopover.value === 'save' && styles.headerIconActive]}
                        link
                        aria-label="保存当前为方案"
                        disabled={!hasObjects}
                        data-save-preset-trigger
                        onClick={() => togglePopover('save')}
                      >
                        {{ icon: () => <SvgIcon name="preset-save" size={16} /> }}
                      </ElButton>
                    </span>
                  </ElTooltip>,
                  <ElTooltip key="presets" {...MAP_TOOLTIP_PROPS} content="查询方案" placement="top">
                    <span ref={presetsTriggerRef} class={styles.stepIconWrap}>
                      <ElButton
                        class={[styles.headerIcon, activePopover.value === 'presets' && styles.headerIconActive]}
                        link
                        aria-label="查询方案"
                        data-query-presets-trigger
                        onClick={() => togglePopover('presets')}
                      >
                        {{ icon: () => <SvgIcon name="preset-list" size={16} /> }}
                      </ElButton>
                    </span>
                  </ElTooltip>
                ]}
                <ElTooltip key="collapse" {...MAP_TOOLTIP_PROPS} content="收起数据查询" placement="top">
                  <button
                    type="button"
                    class={styles.collapse}
                    aria-label="收起数据查询"
                    onClick={() => emit('update:collapsed', true)}
                  >
                    <SvgIcon name="panel-collapse" size={16} />
                  </button>
                </ElTooltip>
              </div>
            </div>
            {mode === 'query' ? renderQuery() : renderAi()}
          </div>
          {mode === 'query' && activePopover.value === 'save' && hasObjects && (
            <div ref={popoverHostRef} key="save-popover">
              <SavePresetPopover
                snapshot={props.query.presetSnapshot()}
                isShp={props.query.scope.scope.value?.kind === 'shp'}
                onSave={handleSavePreset}
                onClose={closePopover}
              />
            </div>
          )}
          {mode === 'query' && activePopover.value === 'presets' && (
            <div ref={popoverHostRef} key="presets-popover">
              <QueryPresetsPopover
                ref={presetsPopoverRef}
                presets={props.query.presets}
                onApply={handleApplyPreset}
                onPromote={handlePromoteHistory}
                onClose={closePopover}
              />
            </div>
          )}
          {mode === 'query' && (
            <LayerPopover
              key="label-popover"
              open={activeLabelRow !== null}
              panel={() => panelRef.value ?? null}
              anchor={labelAnchor}
              list={() => panelRef.value?.querySelector<HTMLElement>('[data-object-list]') ?? null}
              layout={() => [rows.value.length, folded.value.size, props.labelBottomLimit?.()]}
              bottomLimit={props.labelBottomLimit}
              width={300}
              label="图层标注"
              onClose={closePopover}
            >
              {{
                header: () =>
                  activeLabelRow
                    ? [
                        <span key="swatch" class={styles.objectSwatch}>
                          {renderObjectSwatch(activeLabelRow.geometry, activeLabelRow.entry.color)}
                        </span>,
                        <span key="name" class={styles.labelPopoverTitle} title={activeLabelRow.name}>
                          {activeLabelRow.name}
                        </span>,
                        <span key="year" class={styles.labelPopoverYear}>
                          {activeLabelRow.entry.year}
                        </span>,
                        <ElButton
                          key="close"
                          class={styles.labelPopoverClose}
                          link
                          icon={Close}
                          aria-label="关闭标注设置"
                          onClick={closePopover}
                        />
                      ]
                    : [],
                default: () =>
                  activeLabelRow
                    ? [
                        <LabelEditor
                          key={activeLabelRow.entry.key}
                          target={props.query.labels.targetOf(activeLabelRow.entry.key)}
                        />
                      ]
                    : []
              }}
            </LayerPopover>
          )}
        </div>
      );
    };
  }
});
