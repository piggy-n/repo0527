import { Search } from '@element-plus/icons-vue';
import { ElInput, ElOption, ElSelect, type SelectInstance, vLoading } from 'element-plus';
import { defineComponent, type PropType, ref, type VNode, watch } from 'vue';
import { useDelayedFlag } from '@/shared/composables/useDelayedFlag';
import type { FeatureSearch, FeatureSearchState } from '../composables/useFeatureSearch';
import { featureLabel, type PickCandidate, type SearchLabels } from '../feature-query';
import styles from './FeatureSearchPanel.module.scss';
import { errorMessage, PanelNotice, PanelState } from './PanelNotice';

type SearchResults = Extract<FeatureSearchState, { kind: 'results' }>;

// 名称里第一次出现的关键字标出来；按代码精确查时不标（写法同区划定位）
function marked(text: string, match: string | null): (VNode | string)[] {
  const index = match ? text.indexOf(match) : -1;
  if (!match || index < 0) {
    return [text];
  }
  return [text.slice(0, index), <mark>{match}</mark>, text.slice(index + match.length)];
}

/**
 * 搜索框的提示：登记的字段叫法，如"企业名称、统一社会信用代码"，前面有放大镜，不再写"搜索"（294 宽的面板里放得下）；
 * 不知道叫法时写"搜索"
 */
export function placeholderOf(labels: SearchLabels | null): string {
  return labels ? [labels.name, labels.code].filter(Boolean).join('、') : '搜索';
}

/** 搜索框的读屏名称：写全，如"搜索企业名称、统一社会信用代码" */
export function ariaLabelOf(labels: SearchLabels | null): string {
  return labels ? `搜索${placeholderOf(labels)}` : '搜索';
}

// 后端的结果都查过了：按查过的条数判断，不看 hasMore（显示旧结果时它是 false），数量和"没有找到"同一个依据
const scannedAll = ({ total, scanned }: SearchResults) => scanned >= total;

/**
 * 结果的数量（写法同点选的候选）：过滤着时后端的总数是筛之前的，查完了才写"共"，没查完写筛出的和还没筛的；
 * 不过滤时没查完写总数和列出的。显示旧结果时说法不变
 */
export function countText(results: SearchResults): string {
  const { candidates, total, scanned, filtered } = results;
  if (scannedAll(results)) {
    return `共 ${candidates.length} 个`;
  }
  const rest = total - scanned;
  return filtered ? `已筛出 ${candidates.length} 个，${rest} 个未筛` : `共 ${total} 个，已列出 ${candidates.length} 个`;
}

/**
 * 要素搜索的内容（用户 2026-12-01）：资源（能搜的多于一个时）和搜索框吸在顶上，下面是数量、结果、加载更多。
 * 放在功能组的标签里，标题、关闭、滚动由外壳负责（ADR 0070）；状态和操作在拥有者里，点一行发出 open，由页面交给点选拥有者
 */
export const FeatureSearchPanel = defineComponent({
  name: 'FeatureSearchPanel',
  directives: { loading: vLoading },
  props: {
    search: { type: Object as PropType<FeatureSearch>, required: true },
    /** 资源详情里正在看的要素（候选的 key），对应的一行标为当前 */
    selectedKey: { type: String as PropType<string | null>, default: null },
    /** 隐藏（切走、收起、页面停用）时为 false：收起资源的下拉（PanelSlotProps 的 active） */
    active: { type: Boolean, default: true }
  },
  emits: { open: (candidate: PickCandidate) => typeof candidate.key === 'string' },
  setup(props, { emit }) {
    const element = ref<HTMLElement>();
    const layerSelect = ref<SelectInstance>();
    // 很快回来的搜索不转圈、不出遮罩；遮罩只在显示着旧结果时有，后台重查当前条件时没有（docs/modules/table.md）
    const searching = useDelayedFlag(() => props.search.state.value.kind === 'searching');
    const updating = useDelayedFlag(() => {
      const state = props.search.state.value;
      return state.kind === 'results' && state.stale;
    });

    watch(
      () => props.active,
      active => {
        if (!active) {
          layerSelect.value?.blur();
        }
      }
    );

    // 结果跟着外壳滚动：新的一组结果从头显示，加载更多时不动滚动位置；用实际的滚动祖先（同图例）
    const scrollContainer = () => {
      let parent = element.value?.parentElement;
      while (parent && !['auto', 'scroll'].includes(getComputedStyle(parent).overflowY)) {
        parent = parent.parentElement;
      }
      return parent;
    };
    watch(
      () => {
        const state = props.search.state.value;
        return state.kind === 'results' && !state.stale ? `${state.key.layerCode}|${state.key.conditions}` : null;
      },
      (current, previous) => {
        const scroller = scrollContainer();
        if (current !== null && current !== previous && props.active && scroller) {
          scroller.scrollTop = 0;
        }
      },
      { flush: 'post' }
    );

    const onKeydown = (event: KeyboardEvent | Event) => {
      if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing) {
        props.search.submit();
      }
    };

    const renderHead = () => {
      const { targets, target, labels, keyword, state } = props.search;
      return (
        <div key="head" class={styles.head}>
          {targets.value.length > 1 && (
            <ElSelect
              key="layer"
              ref={layerSelect}
              modelValue={target.value?.resource.code}
              aria-label="搜索的图层"
              onUpdate:modelValue={(code: unknown) => {
                if (typeof code === 'string') {
                  props.search.choose(code);
                }
              }}
            >
              {targets.value.map(({ resource }) => (
                <ElOption key={resource.code} label={resource.name} value={resource.code} />
              ))}
            </ElSelect>
          )}
          <ElInput
            key="keyword"
            modelValue={keyword.value}
            prefixIcon={Search}
            clearable
            maxlength={50}
            disabled={state.value.kind === 'unavailable'}
            placeholder={placeholderOf(labels.value)}
            aria-label={ariaLabelOf(labels.value)}
            onUpdate:modelValue={props.search.input}
            onKeydown={onKeydown}
          />
        </div>
      );
    };

    const renderResult = (candidate: PickCandidate, match: string | null) => {
      const label = featureLabel(candidate.target.resource.code, candidate.properties);
      const current = candidate.key === props.selectedKey;
      return (
        <li key={candidate.key}>
          <button
            type="button"
            class={[styles.result, current && styles.current]}
            aria-current={current ? 'true' : undefined}
            title={[label.name, label.category].filter(Boolean).join(' · ') || undefined}
            onClick={() => emit('open', candidate)}
          >
            <span class={[styles.name, !label.name && styles.unnamed]}>
              {label.name ? marked(label.name, match) : '未命名'}
            </span>
            {label.category && <span class={styles.category}>{label.category}</span>}
          </button>
        </li>
      );
    };

    const renderMore = ({ hasMore, more }: SearchResults) => {
      if (!hasMore) {
        return null;
      }
      if (more.kind === 'failed') {
        return (
          <PanelNotice
            key="more"
            tone="error"
            text={`加载失败：${errorMessage(more.error)}`}
            action="重试"
            onAction={props.search.retry}
          />
        );
      }
      const loading = more.kind === 'loading';
      return (
        <div key="more" class={styles.more}>
          <button type="button" class={styles.link} disabled={loading} onClick={props.search.loadMore}>
            {loading ? '正在加载…' : '加载更多'}
          </button>
        </div>
      );
    };

    const renderResults = (state: SearchResults) => {
      const { key, candidates, stale } = state;
      return [
        <div key="body" class={styles.body} v-loading={updating.value} aria-busy={stale}>
          {candidates.length === 0 && scannedAll(state) ? (
            <PanelState text={`没有找到"${key.text}"`} />
          ) : (
            [
              <div class={styles.meta}>{countText(state)}</div>,
              <ul class={styles.results} aria-label="搜索结果">
                {candidates.map(candidate => renderResult(candidate, key.match))}
              </ul>
            ]
          )}
        </div>,
        renderMore(state)
      ];
    };

    const renderBody = () => {
      const state = props.search.state.value;
      switch (state.kind) {
        case 'unavailable':
          return <PanelState key="state" text="没有可搜索的图层" />;
        case 'idle':
          return null;
        case 'searching':
          return searching.value ? <PanelState key="state" text="正在搜索…" loading /> : null;
        case 'failed':
          return (
            <PanelNotice
              key="failed"
              tone="error"
              text={`搜索失败：${errorMessage(state.error)}`}
              action="重试"
              onAction={props.search.retry}
            />
          );
        case 'results':
          return renderResults(state);
      }
      return null;
    };

    return () => (
      <div ref={element} class={styles.panel} data-feature-search-panel>
        {renderHead()}
        {renderBody()}
      </div>
    );
  }
});
