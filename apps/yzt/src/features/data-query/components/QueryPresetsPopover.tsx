import { Search } from '@element-plus/icons-vue';
import { MxTitle } from '@mx/ui';
import { ElButton, ElInput, ElOption, ElSelect, ElTooltip } from 'element-plus';
import { computed, defineComponent, nextTick, type PropType, ref } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import type { QueryPresets } from '../composables/useQueryPresets';
import {
  formatFullTimestamp,
  formatHistoryTime,
  type HistoryQueryRecord,
  type HistoryTimeFilter,
  matchesHistoryTime,
  matchesPresetKeyword,
  MAX_PRESET_NAME_LENGTH,
  presetConditionCount,
  type PresetObject,
  presetScopeText,
  type QueryPresetPayload,
  type SavedQueryPreset
} from '../query-presets';
import styles from './QueryPresetsPopover.module.scss';

type PresetTab = 'saved' | 'history';

const TIME_OPTIONS: readonly { readonly value: HistoryTimeFilter; readonly label: string }[] = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' }
];

function renderObjects(objects: readonly PresetObject[]) {
  return objects.map((item, index) => (
    <span key={`${item.code}_${item.year}`}>
      {index > 0 && <span class={styles.objectSep}>·</span>}
      <span>{item.name}</span>
      <span class={styles.objectYear}>{item.year}</span>
    </span>
  ));
}

function renderMetaRow(item: QueryPresetPayload) {
  const conditionCount = presetConditionCount(item.objects);
  const isShape = item.scope.kind === 'shape';
  return (
    <div class={styles.metaRow}>
      <span class={styles.scopeItem}>
        <SvgIcon name={isShape ? 'draw-rectangle' : 'map-coordinate-locate'} size={13} />
        <span class={styles.scopeText}>{presetScopeText(item.scope)}</span>
      </span>
      {conditionCount > 0 && (
        <span class={styles.condTag}>
          <SvgIcon name="layer-filter" size={11} />
          <span>{conditionCount} 条</span>
        </span>
      )}
    </div>
  );
}

function renderCardIcon(
  key: string,
  icon: IconName,
  label: string,
  onClick: (event: MouseEvent) => void,
  options: { readonly active?: boolean; readonly danger?: boolean; readonly testAttr?: string } = {}
) {
  return (
    <ElTooltip key={key} {...MAP_TOOLTIP_PROPS} content={label} placement="top">
      <span class={styles.iconBtnWrap}>
        <ElButton
          class={[styles.iconBtn, options.active && styles.iconBtnActive, options.danger && styles.iconBtnDanger]}
          link
          aria-label={label}
          data-preset-action={options.testAttr}
          onClick={(event: MouseEvent) => {
            event.stopPropagation();
            onClick(event);
          }}
        >
          {{ icon: () => <SvgIcon name={icon} size={14} /> }}
        </ElButton>
      </span>
    </ElTooltip>
  );
}

/**
 * 本地「查询方案 / 历史查询」贴边浮层（320px，限高位于结果面板上方、内部滚动）：
 * - 常用方案：标题最左侧展示置顶图标或 1/2/3 序号，右侧悬停展示置顶/重命名/删除图标
 * - 历史查询：以查询时间为头部主信息，下方仅展示一遍对象、范围与条件数
 * - 两个页签均支持关键词检索、历史时间筛选与清空确认
 */
export const QueryPresetsPopover = defineComponent({
  name: 'QueryPresetsPopover',
  props: {
    presets: { type: Object as PropType<QueryPresets>, required: true }
  },
  emits: {
    apply: (item: QueryPresetPayload) => typeof item === 'object',
    promote: (id: string) => typeof id === 'string',
    close: () => true
  },
  setup(props, { emit, expose }) {
    const activeTab = ref<PresetTab>('saved');
    const keyword = ref('');
    const timeFilter = ref<HistoryTimeFilter>('all');
    const clearConfirmOpen = ref(false);
    const renamingId = ref<string | null>(null);
    const renameDraft = ref('');
    const renameInputRef = ref<{ focus?: () => void; select?: () => void }>();

    // Esc 关闭浮层前优先取消内联重命名编辑态
    expose({
      cancelRenameIfEditing: () => {
        if (renamingId.value === null) {
          return false;
        }
        renamingId.value = null;
        return true;
      }
    });

    const filteredSaved = computed(() =>
      props.presets.saved.value.filter(item => matchesPresetKeyword(item, keyword.value))
    );

    const filteredHistory = computed(() =>
      props.presets.history.value.filter(
        item => matchesPresetKeyword(item, keyword.value) && matchesHistoryTime(item.savedAt, timeFilter.value)
      )
    );

    const switchTab = (tab: PresetTab) => {
      activeTab.value = tab;
      clearConfirmOpen.value = false;
      renamingId.value = null;
    };

    const startRename = (item: SavedQueryPreset) => {
      renamingId.value = item.id;
      renameDraft.value = item.name;
      void nextTick(() => {
        renameInputRef.value?.focus?.();
        renameInputRef.value?.select?.();
      });
    };

    const commitRename = (id: string) => {
      const trimmed = renameDraft.value.trim();
      if (trimmed !== '') {
        props.presets.rename(id, trimmed);
      }
      renamingId.value = null;
    };

    const cancelRename = () => {
      renamingId.value = null;
    };

    const confirmClear = () => {
      if (activeTab.value === 'saved') {
        props.presets.clearSaved();
      } else {
        props.presets.clearHistory();
      }
      clearConfirmOpen.value = false;
    };

    const handlePromote = (id: string) => {
      emit('promote', id);
      activeTab.value = 'saved';
    };

    const renderSavedList = () => {
      const total = props.presets.saved.value.length;
      const items = filteredSaved.value;
      if (items.length === 0) {
        return (
          <div class={styles.empty} data-presets-empty>
            {total === 0 ? '暂无常用方案' : '无匹配结果'}
          </div>
        );
      }
      let seq = 0;
      return items.map(item => {
        const isRenaming = renamingId.value === item.id;
        const orderNumber = item.pinned ? null : ++seq;
        return (
          <div
            key={item.id}
            class={styles.card}
            role="button"
            tabindex={0}
            data-preset-card={item.id}
            onClick={() => {
              if (!isRenaming) {
                emit('apply', item);
              }
            }}
            onKeydown={(event: KeyboardEvent) => {
              if (event.target !== event.currentTarget) {
                return;
              }
              if (!isRenaming && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                emit('apply', item);
              }
            }}
          >
            <div class={styles.cardHead}>
              {item.pinned ? (
                <ElTooltip key="pin" {...MAP_TOOLTIP_PROPS} content="已置顶" placement="top">
                  <span class={styles.pinBadge} data-preset-pinned>
                    <SvgIcon name="pin" size={12} />
                  </span>
                </ElTooltip>
              ) : (
                <span key="seq" class={styles.seqBadge} data-preset-seq>
                  {orderNumber}
                </span>
              )}
              {isRenaming ? (
                <div
                  key="rename"
                  class={styles.renameRow}
                  onClick={(event: MouseEvent) => event.stopPropagation()}
                >
                  <ElInput
                    ref={renameInputRef}
                    size="small"
                    maxlength={MAX_PRESET_NAME_LENGTH}
                    modelValue={renameDraft.value}
                    aria-label="重命名方案"
                    data-preset-rename-input
                    onUpdate:modelValue={(value: string) => (renameDraft.value = value)}
                    onKeydown={(event: KeyboardEvent | Event) => {
                      if (event instanceof KeyboardEvent) {
                        if (event.key === 'Enter' && !event.isComposing) {
                          commitRename(item.id);
                        } else if (event.key === 'Escape') {
                          cancelRename();
                        }
                      }
                    }}
                  />
                  <ElButton size="small" type="primary" data-preset-rename-save onClick={() => commitRename(item.id)}>
                    确定
                  </ElButton>
                </div>
              ) : (
                [
                  <span key="title" class={styles.cardTitle} title={item.name}>
                    {item.name}
                  </span>,
                  <div key="actions" class={styles.cardActions}>
                    {renderCardIcon(
                      'pin',
                      'pin',
                      item.pinned ? '取消置顶' : '置顶',
                      () => props.presets.togglePin(item.id),
                      { active: item.pinned, testAttr: 'pin' }
                    )}
                    {renderCardIcon('rename', 'tree-node-edit', '重命名', () => startRename(item), {
                      testAttr: 'rename'
                    })}
                    {renderCardIcon('delete', 'trash', '删除', () => props.presets.removeSaved(item.id), {
                      danger: true,
                      testAttr: 'delete'
                    })}
                  </div>
                ]
              )}
            </div>
            <div class={styles.cardBody}>
              <div class={styles.objectsLine}>{renderObjects(item.objects)}</div>
              {renderMetaRow(item)}
            </div>
          </div>
        );
      });
    };

    const renderHistoryList = () => {
      const total = props.presets.history.value.length;
      const items = filteredHistory.value;
      if (items.length === 0) {
        return (
          <div class={styles.empty} data-presets-empty>
            {total === 0 ? '暂无历史查询' : '无匹配结果'}
          </div>
        );
      }
      return items.map((item: HistoryQueryRecord) => (
        <div
          key={item.id}
          class={styles.card}
          role="button"
          tabindex={0}
          data-history-card={item.id}
          onClick={() => emit('apply', item)}
          onKeydown={(event: KeyboardEvent) => {
            if (event.target !== event.currentTarget) {
              return;
            }
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              emit('apply', item);
            }
          }}
        >
          <div class={styles.cardHead}>
            <ElTooltip {...MAP_TOOLTIP_PROPS} content={formatFullTimestamp(item.savedAt)} placement="top">
              <span class={styles.historyTime} data-history-time>
                <SvgIcon name="clock" size={12} />
                <span>{formatHistoryTime(item.savedAt)}</span>
              </span>
            </ElTooltip>
            <div class={styles.cardActions}>
              {renderCardIcon('promote', 'star', '存为常用方案', () => handlePromote(item.id), { testAttr: 'promote' })}
              {renderCardIcon('delete', 'trash', '删除', () => props.presets.removeHistory(item.id), {
                danger: true,
                testAttr: 'delete'
              })}
            </div>
          </div>
          <div class={styles.historySubject}>{renderObjects(item.objects)}</div>
          {renderMetaRow(item)}
        </div>
      ));
    };

    return () => {
      const isSaved = activeTab.value === 'saved';
      const savedCount = props.presets.saved.value.length;
      const historyCount = props.presets.history.value.length;
      const currentCount = isSaved ? savedCount : historyCount;
      const clearLabel = isSaved ? '清空常用方案' : '清空历史查询';

      return (
        <section class={styles.popover} role="dialog" aria-label="查询方案" data-query-presets-popover>
          <header class={styles.head}>
            <MxTitle level="section">查询方案</MxTitle>
            <ElButton class={styles.iconBtn} link aria-label="关闭" onClick={() => emit('close')}>
              {{ icon: () => <SvgIcon name="close" size={15} /> }}
            </ElButton>
          </header>

          <div class={styles.tabRow}>
            <div class={styles.tabs} role="tablist" aria-label="方案分类">
              <button
                type="button"
                role="tab"
                aria-selected={isSaved}
                class={[styles.tabBtn, isSaved && styles.tabActive]}
                data-presets-tab="saved"
                onClick={() => switchTab('saved')}
              >
                <span>常用方案</span>
                <span class={styles.tabCount}>({savedCount})</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!isSaved}
                class={[styles.tabBtn, !isSaved && styles.tabActive]}
                data-presets-tab="history"
                onClick={() => switchTab('history')}
              >
                <span>历史查询</span>
                <span class={styles.tabCount}>({historyCount})</span>
              </button>
            </div>
            <ElTooltip {...MAP_TOOLTIP_PROPS} content={clearLabel} placement="top">
              <span class={styles.iconBtnWrap}>
                <ElButton
                  class={[styles.iconBtn, styles.iconBtnDanger]}
                  link
                  aria-label={clearLabel}
                  disabled={currentCount === 0}
                  data-presets-clear
                  onClick={() => (clearConfirmOpen.value = true)}
                >
                  {{ icon: () => <SvgIcon name="trash" size={15} /> }}
                </ElButton>
              </span>
            </ElTooltip>
          </div>

          {clearConfirmOpen.value && (
            <div class={styles.confirmBar} data-presets-clear-confirm>
              <span class={styles.confirmText}>
                {isSaved ? `清空全部 ${savedCount} 个常用方案？` : `清空全部 ${historyCount} 条历史查询？`}
              </span>
              <span class={styles.confirmActions}>
                <ElButton size="small" type="danger" data-presets-clear-ok onClick={confirmClear}>
                  清空
                </ElButton>
                <ElButton size="small" onClick={() => (clearConfirmOpen.value = false)}>
                  取消
                </ElButton>
              </span>
            </div>
          )}

          <div class={styles.filterRow}>
            <ElInput
              class={styles.searchInput}
              size="small"
              clearable
              prefixIcon={Search}
              modelValue={keyword.value}
              placeholder={isSaved ? '搜索名称、对象或区域' : '搜索对象或区域'}
              aria-label="搜索方案"
              data-presets-search
              onUpdate:modelValue={(value: string) => (keyword.value = value)}
            />
            {!isSaved && (
              <ElSelect
                class={styles.timeSelect}
                popperClass="mx-query-presets-popper"
                size="small"
                modelValue={timeFilter.value}
                aria-label="时间范围"
                data-presets-time-filter
                onUpdate:modelValue={(value: HistoryTimeFilter) => (timeFilter.value = value)}
              >
                {TIME_OPTIONS.map(item => (
                  <ElOption key={item.value} value={item.value} label={item.label} />
                ))}
              </ElSelect>
            )}
          </div>

          <div class={styles.list} data-presets-list>
            {isSaved ? renderSavedList() : renderHistoryList()}
          </div>
        </section>
      );
    };
  }
});
