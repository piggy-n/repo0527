import type { Point } from 'geojson';
import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, shallowRef } from 'vue';
import type { QueryPickList } from '../composables/useQueryFeaturePick';
import type { LocatedFeature, ResultDetailStatus, ResultFeatureDetail } from '../composables/useResultFeatureDetail';
import type { PickedQueryFeature } from '../query-pick';
import { type DetailPager, QueryFeatureDetail } from './QueryFeatureDetail';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };
const POINT: Point = { type: 'Point', coordinates: [118.8, 32.05] };
const TARGET: LocatedFeature = {
  layerCode: 'bgdc_dltb_2022',
  resourceCode: 'bgdc_dltb',
  resourceName: '地类图斑',
  year: 2022,
  guid: '0000007508924045a3420bf70c036cbb',
  record: { dlmc: '旱地', bsm: '3201' }
};

function mountDetail(
  initial: ResultDetailStatus | null,
  options: {
    readonly collapsed?: boolean;
    readonly pager?: DetailPager | null;
    readonly selected?: LocatedFeature | null;
    readonly candidates?: QueryPickList | null;
    readonly canGoBack?: boolean;
  } = {}
) {
  const selected = shallowRef<LocatedFeature | null>(options.selected === undefined ? TARGET : options.selected);
  const status = shallowRef<ResultDetailStatus | null>(initial);
  const relocate = vi.fn<() => void>();
  const retry = vi.fn<() => void>();
  const close = vi.fn<() => void>();
  const owner: ResultFeatureDetail = {
    selected,
    status: computed(() => status.value),
    locate: vi.fn<(target: LocatedFeature) => void>(),
    inspect: vi.fn<(target: LocatedFeature) => void>(),
    relocate,
    retry,
    close,
    deriveGroup: () => ({ sources: {}, layers: [] })
  };
  const collapsedEvents: boolean[] = [];
  const closedEvents: boolean[] = [];
  const chosen: PickedQueryFeature[] = [];
  let backCount = 0;
  let prevCount = 0;
  let nextCount = 0;
  const Host = defineComponent({
    setup() {
      provideMap({ groups: [], camera: CAMERA });
      return () => (
        <QueryFeatureDetail
          detail={owner}
          collapsed={options.collapsed ?? false}
          pager={options.pager ?? null}
          candidates={options.candidates ?? null}
          canGoBack={options.canGoBack ?? false}
          onPrev={() => (prevCount += 1)}
          onNext={() => (nextCount += 1)}
          onChoose={(item: PickedQueryFeature) => chosen.push(item)}
          onBack={() => (backCount += 1)}
          onUpdate:collapsed={(value: boolean) => collapsedEvents.push(value)}
          onClose={() => closedEvents.push(true)}
        />
      );
    }
  });
  return {
    wrapper: mount(Host),
    relocate,
    retry,
    collapsedEvents,
    closedEvents,
    chosen,
    getBackCount: () => backCount,
    getPrevCount: () => prevCount,
    getNextCount: () => nextCount
  };
}

describe('QueryFeatureDetail', () => {
  it('默认仅展示重要字段，点击“显示全部”展开全部字段，再点切回；点击聚焦按钮触发重新定位', async () => {
    const { wrapper, relocate } = mountDetail({
      kind: 'ready',
      detail: {
        geometry: POINT,
        fields: [
          { code: 'dlmc', name: '地类名称', important: true },
          { code: 'tbmj', name: '图斑面积', important: true },
          { code: 'bsm', name: '标识码', important: false },
          { code: 'wybm', name: null, important: false }
        ],
        properties: { dlmc: '旱地', tbmj: 155.19, bsm: '3201', wybm: -9999 }
      }
    });

    expect(wrapper.get('h3').text()).toBe('旱地');
    expect(wrapper.text()).toContain('地类图斑 · 2022');
    expect(wrapper.findAll('dt').map(dt => dt.text())).toStrictEqual(['地类名称', '图斑面积']);

    const toggle = wrapper.findAll('button').find(button => button.text() === '显示全部');
    expect(toggle).toBeDefined();
    await toggle?.trigger('click');
    expect(wrapper.findAll('dt').map(dt => dt.text())).toStrictEqual(['地类名称', '图斑面积', '标识码', '唯一编码']);
    expect(wrapper.findAll('dd').at(-1)?.text()).toBe('-');

    const back = wrapper.findAll('button').find(button => button.text() === '只显示重要字段');
    expect(back).toBeDefined();
    await back?.trigger('click');
    expect(wrapper.findAll('dt').map(dt => dt.text())).toStrictEqual(['地类名称', '图斑面积']);

    await wrapper.get('button[aria-label="定位到要素"]').trigger('click');
    expect(relocate).toHaveBeenCalledTimes(1);
  });

  it('无重要字段时直接展示全部且不显示展开按钮', () => {
    const { wrapper } = mountDetail({
      kind: 'ready',
      detail: {
        geometry: POINT,
        fields: [
          { code: 'dlmc', name: '地类名称', important: false },
          { code: 'custom_f', name: null, important: false }
        ],
        properties: { dlmc: '旱地', custom_f: '值' }
      }
    });
    expect(wrapper.findAll('dt').map(dt => dt.text())).toStrictEqual(['地类名称', 'custom_f']);
    expect(wrapper.findAll('button').some(button => button.text() === '显示全部')).toBe(false);
  });

  it('加载失败时展示错误提示并支持点击重试；收起和关闭按钮发出对应事件', async () => {
    const { wrapper, retry, collapsedEvents, closedEvents } = mountDetail({
      kind: 'failed',
      error: new Error('系统异常')
    });
    expect(wrapper.get('[data-detail-error]').text()).toContain('系统异常');
    expect(wrapper.get('button[aria-label="定位到要素"]').attributes('disabled')).toBeDefined();

    await wrapper.findAll('button').find(button => button.text() === '重试')?.trigger('click');
    expect(retry).toHaveBeenCalledTimes(1);

    await wrapper.get('button[aria-label="收起资源详情"]').trigger('click');
    await wrapper.get('button[aria-label="关闭资源详情"]').trigger('click');
    expect(collapsedEvents).toStrictEqual([true]);
    expect(closedEvents).toStrictEqual([true]);
  });

  it('标题栏连续核查翻页器在多条可定位要素时展示序号并响应上一条/下一条，首尾禁用、单条或收起时隐藏', async () => {
    const ready: ResultDetailStatus = {
      kind: 'ready',
      detail: {
        geometry: POINT,
        fields: [{ code: 'dlmc', name: '地类名称', important: true }],
        properties: { dlmc: '旱地' }
      }
    };

    // 正常多条中间态
    const middle = mountDetail(ready, { pager: { index: 2, total: 4, hasPrev: true, hasNext: true } });
    expect(middle.wrapper.get('[data-detail-pager-count]').text()).toBe('2 / 4');
    await middle.wrapper.get('button[aria-label="上一条"]').trigger('click');
    await middle.wrapper.get('button[aria-label="下一条"]').trigger('click');
    expect(middle.getPrevCount()).toBe(1);
    expect(middle.getNextCount()).toBe(1);

    // 首条禁用上一条
    const first = mountDetail(ready, { pager: { index: 1, total: 4, hasPrev: false, hasNext: true } });
    expect(first.wrapper.get('button[aria-label="上一条"]').attributes('disabled')).toBeDefined();
    expect(first.wrapper.get('button[aria-label="下一条"]').attributes('disabled')).toBeUndefined();

    // 单条或收起时不显示翻页器
    const single = mountDetail(ready, { pager: { index: 1, total: 1, hasPrev: false, hasNext: false } });
    expect(single.wrapper.find('[data-detail-pager]').exists()).toBe(false);
    const folded = mountDetail(ready, { collapsed: true, pager: { index: 2, total: 4, hasPrev: true, hasNext: true } });
    expect(folded.wrapper.find('[data-detail-pager]').exists()).toBe(false);
  });

  it('多要素重叠命中时展示候选列表，点击候选项发出 choose；从列表进入详情时显示返回列表并隐藏表格翻页器', async () => {
    const itemA: PickedQueryFeature = {
      ...TARGET,
      key: 'a',
      color: '#13A8A8',
      distance: 0
    };
    const itemB: PickedQueryFeature = {
      layerCode: 'csxhjctb_xxp_2025',
      resourceCode: 'csxhjctb_xxp',
      resourceName: '学校点层',
      year: 2025,
      guid: '0000007508924045a3420bf70c036cbc',
      record: { name: '琅琊路小学' },
      key: 'b',
      color: '#F57C16',
      distance: 2
    };
    const listView = mountDetail(null, {
      selected: null,
      candidates: { id: 1, items: [itemA, itemB] }
    });
    expect(listView.wrapper.get('[data-query-pick-candidates]').text()).toContain('命中要素');
    expect(listView.wrapper.text()).toContain('共 2 个');
    expect(listView.wrapper.text()).toContain('学校点层 2025');
    await listView.wrapper.get(`[data-pick-candidate="${itemB.guid}"]`).trigger('click');
    expect(listView.chosen).toStrictEqual([itemB]);

    const fromList = mountDetail(
      {
        kind: 'ready',
        detail: {
          geometry: POINT,
          fields: [{ code: 'dlmc', name: '地类名称', important: true }],
          properties: { dlmc: '旱地' }
        }
      },
      {
        canGoBack: true,
        pager: { index: 1, total: 3, hasPrev: false, hasNext: true }
      }
    );
    expect(fromList.wrapper.find('[data-detail-pager]').exists()).toBe(false);
    const backBtn = fromList.wrapper.findAll('button').find(button => button.text().includes('返回列表'));
    expect(backBtn).toBeDefined();
    await backBtn?.trigger('click');
    expect(fromList.getBackCount()).toBe(1);
  });

  it('空间查询等缺少业务标题属性的候选条目附带尾段短标识以区分同名要素', () => {
    const itemA: PickedQueryFeature = {
      ...TARGET,
      guid: '0000007508924045a3420bf70c036cbb',
      record: { guid: '0000007508924045a3420bf70c036cbb' },
      key: 'a',
      color: '#13A8A8',
      distance: 0
    };
    const itemB: PickedQueryFeature = {
      ...TARGET,
      guid: '0000007508924045a3420bf70c036cbc',
      record: { guid: '0000007508924045a3420bf70c036cbc' },
      key: 'b',
      color: '#13A8A8',
      distance: 0
    };
    const { wrapper } = mountDetail(null, {
      selected: null,
      candidates: { id: 2, items: [itemA, itemB] }
    });
    const labels = wrapper.findAll('[data-pick-candidate]').map(btn => btn.text());
    expect(labels[0]).toContain('地类图斑 #036cbb');
    expect(labels[1]).toContain('地类图斑 #036cbc');
    expect(labels[0]).not.toBe(labels[1]);
  });
});
