import { ArrowDown, ArrowUp, Delete, Refresh, Search } from '@element-plus/icons-vue';
import { useResizeObserver } from '@vueuse/core';
import { useMapOverlay } from '@mx/map-vue';
import { MxTitle } from '@mx/ui';
import { ElButton, ElInput, ElTooltip } from 'element-plus';
import { type Component, computed, defineComponent, type PropType, ref, watch } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import { activeFields, EMPTY_CONDITIONS } from '../conditions';
import type { DataQuery, QueryMode } from '../composables/useDataQuery';
import { MAX_QUERY_OBJECTS } from '../result-layers';
import { ConditionForm } from './ConditionForm';
import { ObjectTabs } from './ObjectTabs';
import { type ObjectRow, QueryObjectList } from './QueryObjectList';
import { ResourceYearTree } from './ResourceYearTree';
import { ScopeStep } from './ScopeStep';
import styles from './DataQueryPanel.module.scss';

const MODES: readonly { readonly id: QueryMode; readonly label: string }[] = [
  { id: 'query', label: '条件查询' },
  { id: 'ai', label: '智能问数' }
];

// 对象多或矮屏时属性条件区的保底可见高度；内容不足该高度时按实际内容高度，避免出现多余空白
const CONDITIONS_MIN_HEIGHT = 140;

type StepId = 'objects' | 'scope' | 'conditions';

const STEPS: Readonly<Record<StepId, { readonly no: number; readonly title: string }>> = {
  objects: { no: 1, title: '查询对象' },
  scope: { no: 2, title: '查询范围' },
  conditions: { no: 3, title: '属性条件' }
};

// 步骤标题栏右边的图标按钮，悬停看说明，移出立即关闭（同地图页的提示，用户 2026-12-09）；
// 外面包一层 span 接收悬停和移出，避免禁用态无提示或点击变禁用后提示框残留
const renderStepIcon = (key: string, icon: Component, label: string, onClick: () => void, disabled = false) => (
  <ElTooltip key={key} {...MAP_TOOLTIP_PROPS} content={label} placement="top">
    <span class={styles.stepIconWrap}>
      <ElButton class={styles.stepIcon} link icon={icon} aria-label={label} disabled={disabled} onClick={onClick} />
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
    collapsed: { type: Boolean, default: false }
  },
  emits: {
    submit: () => true,
    ask: () => true,
    'update:collapsed': (collapsed: boolean) => typeof collapsed === 'boolean'
  },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    useMapOverlay(element, 'left');
    const keyword = ref('');
    // 资源目录默认不打开，点"选择资源""添加资源"才打开（用户 2026-12-09）
    const pickerOpen = ref(false);
    // 三个步骤都能收起（用户 2026-12-09），只记在面板里
    const folded = ref<ReadonlySet<StepId>>(new Set());
    const conditionsContent = ref<HTMLElement>();
    const conditionsContentHeight = ref(0);
    useResizeObserver(conditionsContent, entries => {
      const entry = entries[0];
      if (entry) {
        const borderHeight = entry.borderBoxSize?.[0]?.blockSize;
        conditionsContentHeight.value = Math.ceil(borderHeight ?? entry.contentRect.height);
      }
    });
    watch(conditionsContent, el => {
      if (!el) {
        conditionsContentHeight.value = 0;
      }
    });
    const conditionsMinHeight = computed(() =>
      conditionsContentHeight.value > 0
        ? `${Math.min(conditionsContentHeight.value, CONDITIONS_MIN_HEIGHT)}px`
        : undefined
    );
    const close = () => {
      pickerOpen.value = false;
      keyword.value = '';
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
          conditions: state.status === 'ready' ? activeFields(state.fields, entry.conditions).length : 0
        };
      });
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
            [count > 0 && renderStepIcon('clear', Delete, '清空查询对象', props.query.clearObjects)]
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
                onSelect={layers.setCurrent}
                onCheck={layers.setChecked}
                onMove={layers.moveTo}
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
                renderStepIcon('clear', Delete, '清除属性条件', () => query.layers.setConditions(entry.key, EMPTY_CONDITIONS), !dirty)
            ],
            entry !== null
          )}
          {/* 几个对象时在这里换当前对象，① 里的蓝底、结果栏的页签跟着换（用户 2026-12-09） */}
          {entry && open && many && (
            <ObjectTabs
              class={styles.objectTabs}
              label="属性条件的对象"
              tabs={query.layers.entries.value.map(item => ({
                key: item.key,
                label: `${query.resourceOf(item.code)?.name ?? item.code} ${item.year}`,
                color: item.color,
                off: !item.checked
              }))}
              current={entry.key}
              onSelect={(key: string) => query.layers.setCurrent(key)}
            />
          )}
          {/* 面板里只有属性条件在自己里面滚，其余照常列出（用户 2026-12-09） */}
          {entry && open && (
            <div
              class={styles.conditionsScroll}
              style={conditionsMinHeight.value ? { minHeight: conditionsMinHeight.value } : undefined}
              data-conditions-scroll
            >
              <div ref={conditionsContent}>
                <ConditionForm
                  key={entry.key}
                  state={state ?? { status: 'loading' }}
                  conditions={entry.conditions}
                  scope={query.scope.summary.value.text}
                  subject={{ name: query.resourceOf(entry.code)?.name ?? entry.code, year: entry.year }}
                  table={entry.key}
                  focus={query.focus.value}
                  onUpdate={conditions => query.layers.setConditions(entry.key, conditions)}
                  onRetry={() => query.retryFields(entry.key)}
                />
              </div>
            </div>
          )}
        </section>
      );
    };

    const renderQuery = () => {
      const hasObjects = props.query.layers.entries.value.length > 0;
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
              查询
            </ElButton>
            {/* 同结果栏的关闭：清掉结果区和地图上的结果（用户 2026-12-09） */}
            <ElButton disabled={props.query.results.runs.value.length === 0} onClick={props.query.closeResults}>
              清空结果
            </ElButton>
          </footer>
        )
      ];
    };

    const renderAi = () => {
      const { natural } = props.query;
      const parsing = natural.parsing.value;
      return (
        <div class={styles.ai} data-query-ai>
          <ElInput
            type="textarea"
            rows={5}
            resize="none"
            modelValue={natural.text.value}
            disabled={parsing}
            aria-label="问题"
            onUpdate:modelValue={(value: string) => natural.setText(value)}
          />
          <div class={styles.aiActions}>
            <ElButton link type="primary" icon={Refresh} disabled={parsing} onClick={natural.nextExample}>
              换一组
            </ElButton>
            <ElButton
              type="primary"
              loading={parsing}
              disabled={natural.text.value.trim() === ''}
              onClick={() => emit('ask')}
            >
              提问
            </ElButton>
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
      // 选资源时面板换成资源目录，占满所在列的高度
      if (mode === 'query' && pickerOpen.value) {
        return (
          <div ref={element} class={styles.root} data-data-query-panel>
            <div class={[styles.panel, styles.panelFull]}>{renderPicker()}</div>
          </div>
        );
      }
      return (
        <div ref={element} class={styles.root} data-data-query-panel>
          <div class={styles.panel}>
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
              <button
                type="button"
                class={styles.collapse}
                aria-label="收起数据查询"
                onClick={() => emit('update:collapsed', true)}
              >
                <SvgIcon name="panel-collapse" size={16} />
              </button>
            </div>
            {mode === 'query' ? renderQuery() : renderAi()}
          </div>
        </div>
      );
    };
  }
});
