import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import type { CameraState, MapInputEvent, MapPointerEvent, ToolView, ViewBounds } from '@mx/map-core';
import type { CameraControl, CameraOperation, MapViewport } from '@mx/map-vue';
import { DRAW_TOOL_IDS } from '@mx/map-tools';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref, shallowRef } from 'vue';
import { JIANGSU_BOUNDS } from '@/shared/map/jiangsu';
import type { RegionBoundaryLoader } from '@/shared/map/region/region-geometry';
import { resourceTreeResponse } from '@/shared/resource-catalog/test-data';
import { required } from '@/shared/testing/required';
import { type DataQuery, type SubmitResult, useDataQuery } from './useDataQuery';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// 测试的资源目录：地类图斑 2022（登记了条件字段，默认条件是地类编码）、水域线层 2023～2025（没登记）、公用设施点层 2025（点）
const PAGE = { total: 2, pageNum: 1, pages: 1, list: [{ bsm: '1', dlmc: '水田' }, { bsm: '2', dlmc: '旱地' }] };
const FEATURES = [
  { guid: 'a', geom: '{"type":"Point","coordinates":[118.1,32.9]}' },
  { guid: 'b', geom: '{"type":"Point","coordinates":[118.2,32.8]}' },
  { guid: 'c', geom: '{"type":"Point","coordinates":[118.15,32.85]}' }
];
const NANJING: ViewBounds = [118.35, 31.23, 119.24, 32.62];
const PARCEL_DEFAULT = "DLBM IN ('0101','0102','0103')";

// 记下每次查询的接口、图层、区划和条件
function mockBackend() {
  const requests: string[] = [];
  const record = (request: Request) => {
    const url = new URL(request.url);
    const query = url.searchParams;
    const region = query.get('xzqdm');
    requests.push(
      [url.pathname.replace('/backend/api/query/', ''), query.get('layerCode'), region, query.get('conditions')]
        .filter(item => item !== null)
        .join(' ')
    );
  };
  server.use(
    mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(resourceTreeResponse())),
    mock.get('*/resource-min-zooms.json', () => HttpResponse.json({})),
    mock.get('/backend/api/query/attr/page', ({ request }) => {
      record(request);
      return HttpResponse.json(PAGE);
    }),
    mock.get('/backend/api/query/scope/geojson', ({ request }) => {
      record(request);
      return HttpResponse.json(FEATURES);
    }),
    mock.get('/backend/api/query/scope/geojson/page', ({ request }) => {
      record(request);
      return HttpResponse.json(PAGE);
    })
  );
  return requests;
}

// 数据查询不截图
function noSnapshot(): never {
  throw new Error('数据查询不截图');
}

// 拾取：每像素 0.001 度，画布左上角是 (118, 33)
function toolView(): ToolView {
  return {
    kind: '2d',
    pick: ({ x, y }) => ({ kind: 'hit', surface: 'map', lngLat: [118 + x / 1000, 33 - y / 1000] }),
    project: () => null,
    queryRendered: () => []
  };
}

const pointer = (type: MapPointerEvent['type'], x: number, y: number): MapPointerEvent => ({
  type,
  point: { x, y },
  button: 0,
  clickCount: 1,
  modifiers: { shift: false, ctrl: false, alt: false, meta: false }
});

async function setup() {
  const requests = mockBackend();
  const fitBounds = vi.fn<CameraControl['fitBounds']>();
  const control: CameraControl = {
    fitBounds,
    flyTo: vi.fn<CameraControl['flyTo']>(),
    reveal: vi.fn<CameraControl['reveal']>()
  };
  const beginCameraOperation = (): CameraOperation => {
    const controller = new AbortController();
    return { signal: controller.signal, run: action => action(control) };
  };
  const activeTool = ref('browse');
  const map = {
    beginCameraOperation,
    useCamera: () => shallowRef<CameraState>({ center: [119, 33], zoom: 7, bearing: 0, pitch: 0 }),
    view: shallowRef<MapViewport | null>({
      ...toolView(),
      eyeHeight: () => null,
      heading: () => null,
      snapshot: noSnapshot
    }),
    pointer: shallowRef(null),
    activeTool,
    activateTool: (id: string) => {
      activeTool.value = id;
    },
    releaseTool: (id: string) => {
      if (activeTool.value === id) {
        activeTool.value = 'browse';
      }
    }
  };
  const loader: RegionBoundaryLoader = {
    load: async region => ({ code: region.code, geometry: { type: 'Polygon', coordinates: [] }, bounds: NANJING }),
    districtCodeAt: async () => null
  };
  const scoped: SubmitResult[] = [];
  let query: DataQuery | undefined;
  const Host = defineComponent({
    setup() {
      query = useDataQuery({ map, loader, onScopeSubmit: result => scoped.push(result) });
      return () => null;
    }
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  const owner = required(query, '数据查询的拥有者');
  // 等资源目录到了
  await vi.waitFor(() => expect(owner.catalogStatus.value).toBe('ready'));
  // 在地图上拖一个框：框选工具收到按下、移动、松开
  const dragBox = (from: [number, number], to: [number, number]) => {
    const tool = owner.scope.draw.tools[DRAW_TOOL_IDS.rectangle];
    const send = (event: MapInputEvent) => tool.handleInput?.(event, toolView());
    send(pointer('down', ...from));
    send(pointer('move', ...to));
    send(pointer('up', ...to));
  };
  return { query: owner, requests, fitBounds, activeTool, scoped, dragBox };
}

describe('能不能查询', () => {
  it('没有图层时提示选择；图层都没勾时提示勾选', async () => {
    const { query } = await setup();
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '请先在资源里选择图层' });

    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.setVisible('bgdc_dltb_2022', false);
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '请勾选要查询的图层' });
    expect(query.results.runs.value).toStrictEqual([]);
  });
});

describe('全省和行政区', () => {
  it('没选范围时每个勾着的图层按全省查，带各自的条件；页签按图层列表的顺序，结果表只查当前页签，定位到全省', async () => {
    const { query, requests, fitBounds } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('csxhjctb_hydl', 2024);
    query.layers.setVisible('csxhjctb_hydl_2024', false);

    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    expect(query.results.runs.value.map(run => [run.label, run.request.conditions])).toStrictEqual([
      ['水域线层-2025', ''],
      ['地类图斑-2022', PARCEL_DEFAULT]
    ]);
    expect(requests).toStrictEqual(['attr/page csxhjctb_hydl_2025 320000 ']);
    expect(fitBounds).toHaveBeenCalledWith(JIANGSU_BOUNDS, { maxZoom: 14 });

    query.results.setActive('bgdc_dltb_2022');
    await flushPromises();
    expect(requests.at(-1)).toBe(`attr/page bgdc_dltb_2022 320000 ${PARCEL_DEFAULT}`);
    expect(query.results.page.value?.list).toHaveLength(2);
  });

  it('结果列：登记了的用登记的列，没登记的按返回的字段', async () => {
    const { query } = await setup();
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.submit();
    await flushPromises();
    expect(query.results.columns.value.map(column => column.prop)).toContain('tbmj');

    query.results.setActive('csxhjctb_hydl_2025');
    await flushPromises();
    expect(query.results.columns.value).toStrictEqual([
      { prop: 'bsm', label: 'bsm' },
      { prop: 'dlmc', label: 'dlmc' }
    ]);
  });

  it('选了行政区、有勾着的图层时直接查询：按区划代码查，定位到区划', async () => {
    const { query, requests, scoped, fitBounds } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.setRegion('320100');
    await flushPromises();

    expect(scoped).toStrictEqual([{ kind: 'submitted' }]);
    expect(requests).toStrictEqual([`attr/page bgdc_dltb_2022 320100 ${PARCEL_DEFAULT}`]);
    expect(fitBounds).toHaveBeenLastCalledWith(NANJING, { maxZoom: 14 });
  });
});

describe('画的范围', () => {
  it('没画完时按正在用的方式提示；还没有勾着的图层时画完只提示', async () => {
    const { query, scoped, dragBox } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.setVisible('bgdc_dltb_2022', false);
    query.scope.draw.toggle('rectangle');
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '请勾选要查询的图层' });

    query.layers.setVisible('bgdc_dltb_2022', true);
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '请先完成框选' });

    query.layers.setVisible('bgdc_dltb_2022', false);
    dragBox([100, 100], [300, 200]);
    expect(scoped).toStrictEqual([{ kind: 'scoped' }]);
    expect(query.results.runs.value).toStrictEqual([]);
  });

  it('画完、有勾着的图层时直接查询：每个图层带条件查空间接口，画在地图上，报画了几个，定位到放大一倍的外包框', async () => {
    const { query, requests, scoped, dragBox, fitBounds } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.toggleYear('csxhjctb_gyssp', 2025);
    query.scope.draw.toggle('rectangle');
    dragBox([100, 100], [300, 200]);
    await flushPromises();

    expect(scoped).toStrictEqual([{ kind: 'submitted' }]);
    expect(requests.toSorted()).toStrictEqual([
      `scope/geojson bgdc_dltb_2022 ${PARCEL_DEFAULT}`,
      'scope/geojson csxhjctb_gyssp_2025 ',
      'scope/geojson/page csxhjctb_gyssp_2025 '
    ]);
    expect(query.results.drawn.value).toStrictEqual({ status: 'success', total: 6 });
    expect(Object.keys(query.results.deriveGroup().sources)).toStrictEqual([
      'query-result-bgdc_dltb_2022',
      'query-result-csxhjctb_gyssp_2025'
    ]);
    const [west, south, east, north] = required(fitBounds.mock.calls[0]?.[0], '定位的范围');
    expect([west, south, east, north].map(value => Number(value.toFixed(3)))).toStrictEqual([118, 32.75, 118.4, 32.95]);
  });

  it('开始画新的范围、选了行政区时，上一次的结果作废', async () => {
    const { query, dragBox } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.draw.toggle('rectangle');
    dragBox([100, 100], [300, 200]);
    await flushPromises();
    expect(query.results.runs.value).toHaveLength(1);

    query.scope.draw.toggle('rectangle');
    const tool = query.scope.draw.tools[DRAW_TOOL_IDS.rectangle];
    tool.handleInput?.(pointer('down', 10, 10), toolView());
    tool.handleInput?.(pointer('move', 60, 60), toolView());
    expect(query.results.runs.value).toStrictEqual([]);
  });
});

describe('预览与重置', () => {
  it('预览只画勾着的图层，点资源画点', async () => {
    const { query } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.toggleYear('csxhjctb_gyssp', 2025);
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.setVisible('csxhjctb_hydl_2025', false);

    expect(query.derivePreview().layers.map(layer => layer.id)).toStrictEqual([
      'query-preview-bgdc_dltb_2022-fill',
      'query-preview-bgdc_dltb_2022-line',
      'query-preview-csxhjctb_gyssp_2025-point'
    ]);
  });

  it('重置清空图层、范围和结果，结束绘制', async () => {
    const { query, activeTool } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.setRegion('320100');
    await flushPromises();
    query.scope.draw.toggle('polygon');

    query.reset();
    expect(query.layers.entries.value).toStrictEqual([]);
    expect(query.scope.scope.value).toBeNull();
    expect(query.results.runs.value).toStrictEqual([]);
    expect(activeTool.value).toBe('browse');
  });
});
