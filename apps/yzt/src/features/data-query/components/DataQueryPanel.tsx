import { Refresh, Search } from '@element-plus/icons-vue';
import { useMapOverlay } from '@mx/map-vue';
import { MxTitle } from '@mx/ui';
import { ElButton, ElInput, ElOption, ElSelect } from 'element-plus';
import { computed, defineComponent, type PropType, ref, type VNode, watch } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { activeFields, EMPTY_CONDITIONS } from '../conditions';
import type { DataQuery, QueryMode } from '../composables/useDataQuery';
import { ConditionForm } from './ConditionForm';
import { type ObjectRow, QueryObjectList } from './QueryObjectList';
import { ResourceYearTree } from './ResourceYearTree';
import { ScopeStep } from './ScopeStep';
import styles from './DataQueryPanel.module.scss';

const MODES: readonly { readonly id: QueryMode; readonly label: string }[] = [
  { id: 'query', label: '条件查询' },
  { id: 'ai', label: '智能问数' }
];

const renderStepHead = (no: number, title: string, extra: unknown[] = []) => (
  <header class={styles.stepHead}>
    <span class={styles.stepNo}>{no}</span>
    <span class={styles.stepTitle}>{title}</span>
    {extra}
  </header>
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
    /** 查询对象行首的图例，页面给出现状底图的默认样子（ADR 0187）；不给时画几何类型的图标 */
    renderSwatch: { type: Function as PropType<(resource: Resource, year: number) => VNode | null>, default: undefined }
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
    const close = () => {
      pickerOpen.value = false;
    };
    // 摘要里点了条件：关掉资源目录、回到条件查询
    watch(
      () => props.query.focus.value,
      focus => {
        if (focus) {
          pickerOpen.value = false;
          props.query.setMode('query');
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
          swatch: resource && props.renderSwatch ? props.renderSwatch(resource, entry.year) : null,
          conditions: state.status === 'ready' ? activeFields(state.fields, entry.conditions).length : 0
        };
      });
    });

    const currentEntry = computed(() => {
      const key = props.query.layers.current.value;
      return props.query.layers.entries.value.find(entry => entry.key === key) ?? null;
    });

    const renderObjects = () => {
      const { layers } = props.query;
      const count = layers.entries.value.length;
      return (
        <section class={styles.step} data-query-step="objects">
          {renderStepHead(1, '查询对象', [
            count > 0 && <span class={styles.stepCount}>{count}</span>,
            count > 0 && (
              <ElButton class={styles.stepAction} link type="primary" onClick={layers.clear}>
                清空
              </ElButton>
            )
          ])}
          {count === 0 ? (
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
      const dirty =
        entry !== null &&
        (entry.conditions.added.length > 0 ||
          entry.conditions.match === 'OR' ||
          activeFields(fields, entry.conditions).length > 0);
      return (
        <section class={[styles.step, !entry && styles.stepDisabled]} data-query-step="conditions">
          {renderStepHead(3, '属性条件', [
            // 几个对象时在这里也能换当前对象，① 里的蓝底跟着换
            entry && many && (
              <ElSelect
                class={styles.stepSelect}
                modelValue={entry.key}
                size="small"
                aria-label="属性条件的对象"
                onUpdate:modelValue={(key: string) => query.layers.setCurrent(key)}
              >
                {query.layers.entries.value.map(item => (
                  <ElOption
                    key={item.key}
                    class={!item.checked && styles.optionOff}
                    value={item.key}
                    label={`${query.resourceOf(item.code)?.name ?? item.code} ${item.year}`}
                  />
                ))}
              </ElSelect>
            ),
            // 没勾的对象不画预览、查询时跳过，条件留着（用户 2026-12-09）
            entry && !entry.checked && (
              <span class={styles.offTag} data-object-off>
                未勾选
              </span>
            ),
            entry && fields.length > 0 && (
              <ElButton
                class={styles.stepAction}
                link
                type="primary"
                disabled={!dirty}
                onClick={() => query.layers.setConditions(entry.key, EMPTY_CONDITIONS)}
              >
                清除
              </ElButton>
            )
          ])}
          {entry && (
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
          )}
        </section>
      );
    };

    const renderQuery = () => {
      const hasObjects = props.query.layers.entries.value.length > 0;
      return [
        <div key="body" class={styles.body}>
          {renderObjects()}
          <section class={[styles.step, !hasObjects && styles.stepDisabled]} data-query-step="scope">
            {renderStepHead(2, '查询范围')}
            {hasObjects && <ScopeStep scope={props.query.scope} />}
          </section>
          {renderConditions()}
        </div>,
        hasObjects && (
          <footer key="footer" class={styles.footer}>
            <ElButton type="primary" loading={props.query.busy.value} onClick={() => emit('submit')}>
              查询
              {props.query.stale.value && <span class={styles.staleDot} aria-label="条件已改动" />}
            </ElButton>
            <ElButton onClick={props.query.reset}>重置</ElButton>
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
            <span>已选 {count}</span>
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
