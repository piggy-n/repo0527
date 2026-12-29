import type { LngLat, RenderedFeature, ScreenPoint, ToolView } from '@mx/map-core';
import { describe, expect, it, vi } from 'vitest';
import { computed, effectScope, ref, shallowRef } from 'vue';
import { FEATURE_PICK_TOOL } from '@/shared/map/toolbar/toolbar-items';
import type { Resource } from '@/shared/resource-catalog/catalog';
import type { ResultPage } from '../api';
import { RESULT_COLORS, RESULT_GROUP } from '../result-layers';
import { useQueryFeaturePick } from './useQueryFeaturePick';
import type { LayerRun } from './useQueryResults';
import type { LocatedFeature } from './useResultFeatureDetail';

const GUID_A = 'a'.repeat(32);
const GUID_B = 'b'.repeat(32);

const DLTB: Resource = { code: 'bgdc_dltb', name: '地类图斑', geometry: 'fill', years: [2025], categoryId: '测试', index: 0 };
const XXP: Resource = { code: 'csxhjctb_xxp', name: '学校点层', geometry: 'circle', years: [2025], categoryId: '测试', index: 1 };
const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false } as const;

function makeRun(key: string, resource: Resource, color: string): LayerRun {
  return {
    key,
    code: resource.code,
    year: 2025,
    resourceName: resource.name,
    source: 'query',
    label: `${resource.name} 2025`,
    fileName: `${resource.name}-2025`,
    shape: resource.geometry === 'circle' ? 'point' : 'polygon',
    color,
    request: { kind: 'attribute', layerCode: key, xzqdm: '320000', conditions: '' },
    summary: { scope: { option: 'region', text: '江苏省' }, match: 'AND', clauses: [] }
  };
}

function makeView(features: readonly RenderedFeature[]): ToolView {
  return {
    kind: '2d',
    pick: () => ({ kind: 'miss' }),
    project: ([x, y]: LngLat): ScreenPoint => ({ x, y }),
    queryRendered: (_area, options) => features.filter(feature => options.sources.includes(feature.sourceId))
  };
}

function setup() {
  const scope = effectScope();
  const activeTool = ref<string>('browse');
  const releaseTool = vi.fn<(id: string) => void>(id => {
    if (activeTool.value === id) {
      activeTool.value = 'browse';
    }
  });
  const runs = shallowRef<readonly LayerRun[]>([]);
  const active = computed(() => runs.value[0] ?? null);
  const page = shallowRef<ResultPage | undefined>(undefined);
  const resultsRevision = ref(0);
  const selected = shallowRef<LocatedFeature | null>(null);
  const inspect = vi.fn<(target: LocatedFeature) => void>(target => {
    selected.value = target;
  });
  const closeDetail = vi.fn<() => void>(() => {
    selected.value = null;
  });

  const pick = scope.run(() =>
    useQueryFeaturePick({
      map: { activeTool, releaseTool },
      results: { runs, active, page: computed(() => page.value), revision: resultsRevision },
      detail: { selected, inspect, close: closeDetail },
      resourceOf: code => (code === DLTB.code ? DLTB : code === XXP.code ? XXP : undefined)
    })
  );
  if (!pick) {
    throw new Error('创建 useQueryFeaturePick 失败');
  }
  return {
    scope,
    activeTool,
    releaseTool,
    runs,
    resultsRevision,
    selected,
    inspect,
    closeDetail,
    pick
  };
}

describe('useQueryFeaturePick', () => {
  it('无结果时不可点选；清空结果后自动退出点选工具并清理候选列表', async () => {
    const { scope, activeTool, releaseTool, runs, pick } = setup();
    expect(pick.enabled.value).toBe(false);
    expect(pick.active.value).toBe(false);

    runs.value = [makeRun('bgdc_dltb_2025', DLTB, RESULT_COLORS[0])];
    activeTool.value = FEATURE_PICK_TOOL;
    expect(pick.enabled.value).toBe(true);
    expect(pick.active.value).toBe(true);

    runs.value = [];
    await Promise.resolve();
    expect(releaseTool).toHaveBeenCalledWith(FEATURE_PICK_TOOL);
    expect(pick.active.value).toBe(false);
    scope.stop();
  });

  it('单要素命中直接调用 inspect（不飞行）；空白处点击保持现状不误关', () => {
    const { scope, activeTool, runs, inspect, selected, pick } = setup();
    const run = makeRun('bgdc_dltb_2025', DLTB, RESULT_COLORS[0]);
    runs.value = [run];
    activeTool.value = FEATURE_PICK_TOOL;
    const tool = pick.tools[FEATURE_PICK_TOOL];

    const hitView = makeView([
      {
        sourceId: `${RESULT_GROUP}-${run.key}`,
        layerId: `${RESULT_GROUP}-${run.key}-fill`,
        properties: { guid: GUID_A, dlmc: '水田' }
      }
    ]);
    tool.handleInput?.({ type: 'click', button: 0, clickCount: 1, point: { x: 100, y: 100 }, modifiers: NO_MODIFIERS }, hitView);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(selected.value?.guid).toBe(GUID_A);
    expect(pick.candidates.value).toBeNull();
    expect(pick.canGoBack.value).toBe(false);
    expect(pick.revision.value).toBe(1);

    // 点空白处：不关闭已打开的详情，revision 不变
    tool.handleInput?.({ type: 'click', button: 0, clickCount: 1, point: { x: 200, y: 200 }, modifiers: NO_MODIFIERS }, makeView([]));
    expect(selected.value?.guid).toBe(GUID_A);
    expect(pick.revision.value).toBe(1);
    scope.stop();
  });

  it('多要素重叠命中展示候选列表，支持选入详情、返回列表与 Esc 两步退出', async () => {
    const { scope, activeTool, releaseTool, runs, inspect, closeDetail, selected, pick } = setup();
    const runA = makeRun('bgdc_dltb_2025', DLTB, RESULT_COLORS[0]);
    const runB = makeRun('csxhjctb_xxp_2025', XXP, RESULT_COLORS[1]);
    runs.value = [runA, runB];
    activeTool.value = FEATURE_PICK_TOOL;
    const tool = pick.tools[FEATURE_PICK_TOOL];

    const multiView = makeView([
      {
        sourceId: `${RESULT_GROUP}-${runA.key}`,
        layerId: `${RESULT_GROUP}-${runA.key}-fill`,
        properties: { guid: GUID_A, dlmc: '旱地' }
      },
      {
        sourceId: `${RESULT_GROUP}-${runB.key}`,
        layerId: `${RESULT_GROUP}-${runB.key}-point`,
        properties: { guid: GUID_B, name: '实验小学' },
        geometry: { type: 'Point', coordinates: [100, 100] }
      }
    ]);
    tool.handleInput?.({ type: 'click', button: 0, clickCount: 1, point: { x: 100, y: 100 }, modifiers: NO_MODIFIERS }, multiView);

    expect(selected.value).toBeNull();
    expect(pick.candidates.value?.items.map(item => item.guid)).toStrictEqual([GUID_A, GUID_B]);
    expect(pick.canGoBack.value).toBe(false);

    // 选入第二条进入详情
    const second = pick.candidates.value?.items[1];
    if (!second) {
      throw new Error('缺少第二条候选');
    }
    pick.choose(second);
    expect(inspect).toHaveBeenCalledWith(second);
    expect(pick.candidates.value).toBeNull();
    expect(pick.canGoBack.value).toBe(true);

    // 返回列表：关闭单要素高亮并恢复候选列表
    pick.back();
    await Promise.resolve();
    expect(closeDetail).toHaveBeenCalled();
    expect(selected.value).toBeNull();
    expect(pick.candidates.value?.items).toHaveLength(2);
    expect(pick.canGoBack.value).toBe(false);

    // 第一次 Esc 关闭候选列表（留在点选态）；第二次 Esc 退出点选工具
    tool.handleInput?.({ type: 'key', key: 'Escape' }, multiView);
    expect(pick.candidates.value).toBeNull();
    expect(activeTool.value).toBe(FEATURE_PICK_TOOL);

    tool.handleInput?.({ type: 'key', key: 'Escape' }, multiView);
    expect(releaseTool).toHaveBeenCalledWith(FEATURE_PICK_TOOL);
    expect(activeTool.value).toBe('browse');
    scope.stop();
  });

  it('移出某个结果图层时自动从候选列表裁剪；表格定位 clearList 清理返回列表状态', async () => {
    const { scope, activeTool, runs, pick } = setup();
    const runA = makeRun('bgdc_dltb_2025', DLTB, RESULT_COLORS[0]);
    const runB = makeRun('csxhjctb_xxp_2025', XXP, RESULT_COLORS[1]);
    runs.value = [runA, runB];
    activeTool.value = FEATURE_PICK_TOOL;
    const tool = pick.tools[FEATURE_PICK_TOOL];

    const multiView = makeView([
      {
        sourceId: `${RESULT_GROUP}-${runA.key}`,
        layerId: `${RESULT_GROUP}-${runA.key}-fill`,
        properties: { guid: GUID_A }
      },
      {
        sourceId: `${RESULT_GROUP}-${runB.key}`,
        layerId: `${RESULT_GROUP}-${runB.key}-point`,
        properties: { guid: GUID_B },
        geometry: { type: 'Point', coordinates: [100, 100] }
      }
    ]);
    tool.handleInput?.({ type: 'click', button: 0, clickCount: 1, point: { x: 100, y: 100 }, modifiers: NO_MODIFIERS }, multiView);
    expect(pick.candidates.value?.items).toHaveLength(2);

    // 移出学校点层后，候选列表仅保留地类图斑
    runs.value = [runA];
    await Promise.resolve();
    expect(pick.candidates.value?.items.map(item => item.guid)).toStrictEqual([GUID_A]);

    pick.clearList();
    expect(pick.candidates.value).toBeNull();
    scope.stop();
  });
});
