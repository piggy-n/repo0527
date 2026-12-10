import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, ref, shallowRef } from 'vue';
import type { QueryExport } from '../composables/useQueryExport';
import type { LayerRun, QueryResults, RunSource } from '../composables/useQueryResults';
import { QueryResultPanel } from './QueryResultPanel';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };

function makeRun(source: RunSource): LayerRun {
  return {
    key: 'bgdc_dltb_2022',
    source,
    label: '地类图斑 2022',
    color: '#F5222D',
    fileName: '地类图斑-2022',
    shape: 'polygon',
    columns: [{ prop: 'dlmc', label: '地类名称' }],
    request: { kind: 'attribute', layerCode: 'bgdc_dltb_2022', xzqdm: '320000', conditions: "DLBM IN ('0101')" },
    summary: {
      scope: { option: 'region', text: '江苏省' },
      match: 'AND',
      clauses: [
        {
          join: '',
          tokens: [
            { kind: 'field', text: '地类编码', field: 'DLBM' },
            { kind: 'operator', text: '属于' },
            { kind: 'value', text: '水田' }
          ]
        }
      ]
    }
  };
}

function mountPanel(source: RunSource, focusable = true, stale = false) {
  const run = makeRun(source);
  const focused: [string, string][] = [];
  const result: QueryResults = {
    runs: shallowRef([run]),
    active: computed(() => run),
    columns: computed(() => run.columns ?? []),
    page: computed(() => ({ total: 1, pageNum: 1, pages: 1, list: [{ dlmc: '水田' }] })),
    total: computed(() => 1),
    pageNum: ref(1),
    initialLoading: computed(() => false),
    refreshing: computed(() => false),
    spatialLoading: computed(() => false),
    isError: ref(false),
    drawn: shallowRef(null),
    revision: ref(1),
    submit: () => undefined,
    clear: () => undefined,
    drop: () => undefined,
    reorder: () => undefined,
    setActive: () => undefined,
    setPage: () => undefined,
    refresh: async () => undefined,
    deriveGroup: () => ({ sources: {}, layers: [] })
  };
  const exporter: QueryExport = {
    exporting: ref(false),
    blocked: computed(() => null),
    formats: shallowRef(['excel']),
    run: async () => false
  };
  const Host = defineComponent({
    setup() {
      provideMap({ groups: [], camera: CAMERA });
      return () => (
        <QueryResultPanel
          result={result}
          exporter={exporter}
          view="expanded"
          stale={stale}
          focusable={focusable}
          onFocus={(key: string, field: string) => focused.push([key, field])}
        />
      );
    }
  });
  return { wrapper: mount(Host, { attachTo: document.body }), focused };
}

describe('QueryResultPanel 摘要跳转与导出弹框', () => {
  // jsdom 没有 scrollIntoView：对象页签把当前的滚到看得见时会调用
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn<() => void>();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('条件查询且对象仍在列表中时，字段可点击并带上对象 key 和字段代码', async () => {
    const { wrapper, focused } = mountPanel('query', true);
    const button = wrapper.get('[data-query-summary] button');
    expect(button.text()).toBe('地类编码');
    await button.trigger('click');
    expect(focused).toStrictEqual([['bgdc_dltb_2022', 'DLBM']]);
  });

  it('智能问数或对象已移出列表（focusable 为 false）时，摘要中的字段名不可点击', () => {
    const ai = mountPanel('ai', true);
    expect(ai.wrapper.find('[data-query-summary] button').exists()).toBe(false);
    expect(ai.wrapper.get('[data-query-summary]').text()).toContain('地类编码');

    const removed = mountPanel('query', false);
    expect(removed.wrapper.find('[data-query-summary] button').exists()).toBe(false);
  });

  it('导出弹框标明当前对象名称，结果过时时给出说明', async () => {
    const { wrapper } = mountPanel('query', true, true);
    await wrapper.get('button[aria-label="导出"]').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[data-export-dialog]')).not.toBeNull());
    const text = document.querySelector('[data-export-dialog]')?.textContent ?? '';
    expect(text).toContain('地类图斑 2022');
    expect(text).toContain('本次导出上次查询结果');
  });
});
