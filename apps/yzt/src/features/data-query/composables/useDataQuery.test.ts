import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import type { CameraState, MapInputEvent, MapPointerEvent, SelectedFeature, ToolView, ViewBounds } from '@mx/map-core';
import type { CameraControl, CameraOperation, MapViewport } from '@mx/map-vue';
import { DRAW_TOOL_IDS } from '@mx/map-tools';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, ref, shallowRef } from 'vue';
import { JIANGSU_BOUNDS } from '@/shared/map/jiangsu';
import type { RegionBoundaryLoader } from '@/shared/map/region/region-geometry';
import { regionTreeResponse } from '@/shared/map/region/test-data';
import { resourceTreeData, resourceTreeResponse } from '@/shared/resource-catalog/test-data';
import { required } from '@/shared/testing/required';
import { EMPTY_CONDITIONS, withValue } from '../conditions';
import { type DataQuery, useDataQuery } from './useDataQuery';

const server = setupServer(
  mock.get('/backend/api/query/region/tree', () => HttpResponse.json(regionTreeResponse()))
);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// 测试的资源目录：地类图斑 2022（字段：地类编码关联了字典、坐落单位名称），水域线层 2023～2025、公用设施点层 2025（没有字段）
const PAGE = { total: 2, pageNum: 1, pages: 1, list: [{ bsm: '1', dlmc: '水田' }, { bsm: '2', dlmc: '旱地' }] };
const FEATURES = [
  { guid: 'a', geom: '{"type":"Point","coordinates":[118.1,32.9]}' },
  { guid: 'b', geom: '{"type":"Point","coordinates":[118.2,32.8]}' },
  { guid: 'c', geom: '{"type":"Point","coordinates":[118.15,32.85]}' }
];
const NANJING: ViewBounds = [118.35, 31.23, 119.24, 32.62];

// attribute-dict 的一行，同 2026-12-08 实测的结构
const fieldRow = (code: string, name: string, extra: Record<string, unknown>) => ({
  attrId: code,
  name,
  code,
  fieldType: 'Char',
  enable: 'true',
  dict: null,
  dictName: null,
  control: 'INPUT',
  dictItems: [],
  ...extra
});

const PARCEL_FIELDS = [
  fieldRow('DLBM', '地类编码', {
    control: 'SELECT',
    dict: 'd1',
    enableImportant: 'true',
    dictItems: [
      {
        mc: '耕地',
        dm: '01',
        xh: 1,
        children: [
          { mc: '水田', dm: '0101', xh: 1, children: [] },
          { mc: '旱地', dm: '0103', xh: 2, children: [] }
        ]
      }
    ]
  }),
  fieldRow('ZLDWMC', '坐落单位名称', {}),
  fieldRow('TBMJ', '图斑面积', { control: 'AREA' }),
  fieldRow('BZ', '-', { enable: 'false' })
];

// 记下每次查询的接口、图层、区划和条件
function mockBackend() {
  const requests: string[] = [];
  const record = (request: Request) => {
    const url = new URL(request.url);
    const query = url.searchParams;
    requests.push(
      [url.pathname.replace('/backend/api/query/', ''), query.get('layerCode'), query.get('xzqdm'), query.get('conditions')]
        .filter(item => item !== null)
        .join(' ')
    );
  };
  server.use(
    mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(resourceTreeResponse())),
    mock.get('*/resource-min-zooms.json', () => HttpResponse.json({})),
    mock.get('/backend/resource-management/layer/attribute-dict', ({ request }) => {
      const property = new URL(request.url).searchParams.get('property');
      return HttpResponse.json({ code: 200, success: true, data: property === 'bgdc_dltb' ? PARCEL_FIELDS : [] });
    }),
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

async function setup(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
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
  const select = vi.fn<(features: readonly SelectedFeature[]) => void>();
  const map = {
    beginCameraOperation,
    select,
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
  let query: DataQuery | undefined;
  const Host = defineComponent({
    setup() {
      query = useDataQuery({ map, loader });
      return () => null;
    }
  });
  const wrapper = mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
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
  // 地类图斑的字段到了以后选上水田、旱地所在的"耕地"
  const chooseFarmland = async () => {
    await vi.waitFor(() => expect(owner.fieldsOf('bgdc_dltb_2022').status).toBe('ready'));
    owner.layers.setConditions(
      'bgdc_dltb_2022',
      withValue(EMPTY_CONDITIONS, 'DLBM', { control: 'SELECT', values: ['0101', '0103'] })
    );
  };
  return { query: owner, requests, fitBounds, select, activeTool, dragBox, chooseFarmland, queryClient, wrapper };
}

const FARMLAND = "DLBM IN ('0101','0103')";

describe('能不能查询', () => {
  it('没有查询对象时提示选资源；选了 shp 还没选文件、框选还没画完时提示', async () => {
    const { query } = await setup();
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '请先选择资源' });

    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.choose('shp');
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '请选择 shp 文件' });
    query.scope.choose('rectangle');
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '请先完成框选' });
    expect(query.results.runs.value).toStrictEqual([]);
  });

  it('范围默认是行政区的江苏省；选回江苏省、点行政区都回到全省', async () => {
    const { scope } = (await setup()).query;
    expect([scope.option.value, scope.summary.value.text, scope.signature.value]).toStrictEqual([
      'region',
      '江苏省',
      'province'
    ]);
    scope.setRegion('320100');
    expect([scope.region.value, scope.summary.value.text]).toStrictEqual(['320100', '南京市']);
    scope.setRegion('320000');
    expect([scope.region.value, scope.signature.value]).toStrictEqual([null, 'province']);
    scope.choose('shp');
    scope.choose('region');
    expect([scope.option.value, scope.check()]).toStrictEqual([
      'region',
      { ok: true, target: { kind: 'attribute', xzqdm: '320000' } }
    ]);
  });

  it('清空查询对象：画的范围、shp 和正在画的一起清掉，行政区保留', async () => {
    const { query, activeTool, dragBox } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.choose('rectangle');
    dragBox([100, 100], [200, 200]);
    expect(query.scope.scope.value?.kind).toBe('shape');
    query.clearObjects();
    expect([query.layers.entries.value, query.scope.scope.value, query.scope.option.value]).toStrictEqual([[], null, 'region']);

    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.chooseFile(new File(['zip'], 'scope.zip'));
    query.clearObjects();
    expect(query.scope.scope.value).toBeNull();

    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.choose('polygon');
    query.clearObjects();
    expect(activeTool.value).toBe('browse');

    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.setRegion('320100');
    query.clearObjects();
    expect(query.scope.region.value).toBe('320100');
  });

  it('看不到范围这一步时结束正在画的框，画好的保留', async () => {
    const { query, activeTool } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.choose('rectangle');
    expect(activeTool.value).toBe(DRAW_TOOL_IDS.rectangle);
    query.scope.stopDrawing();
    expect(activeTool.value).toBe('browse');
  });

  it('字段只要启用的，重要的在前，没起名的用代码；关联了字典的是选择框', async () => {
    const { query } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    await vi.waitFor(() => expect(query.fieldsOf('bgdc_dltb_2022').status).toBe('ready'));
    const state = query.fieldsOf('bgdc_dltb_2022');
    expect(state.status === 'ready' && state.fields.map(field => [field.code, field.control, field.important])).toStrictEqual([
      ['DLBM', 'SELECT', true],
      ['ZLDWMC', 'INPUT', false],
      ['TBMJ', 'AREA', false]
    ]);
  });

  it('共用缓存重新进入页面时刷新字段配置，不会永久停在旧配置', async () => {
    const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = await setup(sharedClient);
    first.query.layers.toggleYear('bgdc_dltb', 2022);
    await vi.waitFor(() => expect(first.query.fieldsOf('bgdc_dltb_2022').status).toBe('ready'));
    first.wrapper.unmount();

    const updated = [...PARCEL_FIELDS, fieldRow('QSDWMC', '权属单位名称', {})];
    const second = await setup(sharedClient);
    server.use(
      mock.get('/backend/resource-management/layer/attribute-dict', () =>
        HttpResponse.json({ code: 200, success: true, data: updated })
      )
    );
    second.query.layers.toggleYear('bgdc_dltb', 2022);
    await vi.waitFor(() => {
      const state = second.query.fieldsOf('bgdc_dltb_2022');
      expect(state.status === 'ready' && state.fields.some(field => field.code === 'QSDWMC')).toBe(true);
    });
  });

  it('已有属性条件但字段仍在加载或加载失败时阻止提交，避免静默丢失条件；面积最小值大于最大值时提示', async () => {
    const { query } = await setup();
    let releaseFields: (() => void) | undefined;
    server.use(
      mock.get(
        '/backend/resource-management/layer/attribute-dict',
        () =>
          new Promise(resolve => {
            releaseFields = () => resolve(HttpResponse.json({ code: 200, success: true, data: PARCEL_FIELDS }));
          })
      )
    );
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.setConditions(
      'bgdc_dltb_2022',
      withValue(EMPTY_CONDITIONS, 'DLBM', { control: 'SELECT', values: ['0101'] })
    );
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '属性字段加载中，请稍后再试' });

    await vi.waitFor(() => expect(releaseFields).toBeDefined());
    required(releaseFields, '字段请求释放回调')();
    await vi.waitFor(() => expect(query.fieldsOf('bgdc_dltb_2022').status).toBe('ready'));
    query.layers.setConditions(
      'bgdc_dltb_2022',
      withValue(EMPTY_CONDITIONS, 'TBMJ', { control: 'AREA', min: 500, max: 100 })
    );
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '图斑面积的最小值不能大于最大值' });

    // 字段失败但已设条件时同样拦截
    server.use(
      mock.get('/backend/resource-management/layer/attribute-dict', () =>
        HttpResponse.json({ code: 500, success: false, msg: '失败', data: null })
      )
    );
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    await vi.waitFor(() => expect(query.fieldsOf('csxhjctb_hydl_2025').status).toBe('failed'));
    query.layers.setChecked('bgdc_dltb_2022', false);
    query.layers.setConditions(
      'csxhjctb_hydl_2025',
      withValue(EMPTY_CONDITIONS, 'MC', { control: 'INPUT', items: [{ operator: 'EQ', text: '长江' }], join: 'OR' })
    );
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '属性字段加载失败，请重试后再查询' });
  });

  it('没勾的对象不画预览、不参与查询；都没勾时提示', async () => {
    const { query, requests } = await setup();
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.setChecked('csxhjctb_hydl_2025', false);
    expect(Object.keys(query.derivePreview().sources)).toStrictEqual(['query-preview-bgdc_dltb_2022']);
    expect(query.layers.current.value).toBe('bgdc_dltb_2022');

    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    expect(requests).toStrictEqual(['attr/page bgdc_dltb_2022 320000 ']);

    query.layers.setChecked('bgdc_dltb_2022', false);
    expect(query.stale.value).toBe(true);
    expect(query.submit()).toStrictEqual({ kind: 'invalid', reason: '请勾选要查询的资源' });
  });
});

describe('全部点查询才查', () => {
  it('加资源、选行政区、画范围都不查询，只在点查询时查', async () => {
    const { query, requests, dragBox } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.setRegion('320100');
    query.scope.choose('rectangle');
    dragBox([100, 100], [300, 200]);
    await flushPromises();
    expect(requests).toStrictEqual([]);
    expect(query.results.runs.value).toStrictEqual([]);

    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    expect(requests.toSorted()).toStrictEqual(['scope/geojson bgdc_dltb_2022 ', 'scope/geojson/page bgdc_dltb_2022 ']);
  });

  it('每个对象按全省查，带各自的条件；顺序同列表，结果区看当前对象，定位到全省', async () => {
    const { query, requests, fitBounds, chooseFarmland } = await setup();
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    await chooseFarmland();

    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    expect(query.results.runs.value.map(run => [run.label, run.request.conditions])).toStrictEqual([
      ['地类图斑 2022', FARMLAND],
      ['水域线层 2025', '']
    ]);
    expect(query.results.active.value?.key).toBe('bgdc_dltb_2022');
    // 只请求当前对象的结果表，别的对象换过去才请求
    expect(requests).toStrictEqual([`attr/page bgdc_dltb_2022 320000 ${FARMLAND}`]);
    expect(fitBounds).toHaveBeenCalledWith(JIANGSU_BOUNDS, { maxZoom: 14 });
  });

  it('结果的摘要记下查询时的范围和条件，之后改了不变', async () => {
    const { query, chooseFarmland } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    await chooseFarmland();
    query.scope.setRegion('320100');
    query.submit();

    const summary = query.results.active.value?.summary;
    expect(summary).toStrictEqual({
      scope: { option: 'region', text: '南京市' },
      match: 'AND',
      clauses: [
        {
          join: '',
          field: 'DLBM',
          control: 'SELECT',
          valueText: '水田、旱地',
          tokens: [
            { kind: 'field', text: '地类编码', field: 'DLBM' },
            { kind: 'operator', text: '属于' },
            { kind: 'value', text: '水田、旱地' }
          ]
        }
      ]
    });
    query.layers.setConditions('bgdc_dltb_2022', EMPTY_CONDITIONS);
    expect(query.results.active.value?.summary).toBe(summary);
  });

  it('关掉结果（结果栏的关闭、底部的清空结果）：结果清掉，也不再标过时；对象和范围保留', async () => {
    const { query } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.submit();
    query.scope.setRegion('320100');
    expect(query.stale.value).toBe(true);

    query.closeResults();
    expect(query.results.runs.value).toStrictEqual([]);
    expect(query.stale.value).toBe(false);
    expect(query.layers.entries.value.map(entry => entry.key)).toStrictEqual(['bgdc_dltb_2022']);
    expect(query.scope.summary.value.text).not.toBe('江苏省');
  });
});

describe('移出查过的对象', () => {
  it('它的结果随之去掉、报一次，剩下的结果不算过时；没查过的移出不报', async () => {
    const { query } = await setup();
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.submit();
    const [parcel] = query.results.runs.value.map(run => run.label);
    expect(query.results.active.value?.key).toBe('bgdc_dltb_2022');

    query.layers.remove('bgdc_dltb_2022');
    await nextTick();
    expect(query.results.runs.value.map(run => run.key)).toStrictEqual(['csxhjctb_hydl_2025']);
    expect(query.results.active.value?.key).toBe('csxhjctb_hydl_2025');
    expect(query.removedResults.value).toStrictEqual({ labels: [parcel] });
    expect(query.stale.value).toBe(false);

    const reported = query.removedResults.value;
    query.layers.toggleYear('bgdc_dltb', 2023);
    query.layers.remove('bgdc_dltb_2023');
    await nextTick();
    expect(query.removedResults.value).toBe(reported);
  });

  it('一次移出几个查过的对象合并成一次；都移出时结果清空、不再过时', async () => {
    const { query } = await setup();
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.submit();
    const labels = query.results.runs.value.map(run => run.label);

    query.layers.clear();
    await nextTick();
    expect(query.results.runs.value).toStrictEqual([]);
    expect(query.removedResults.value).toStrictEqual({ labels });
    expect(query.stale.value).toBe(false);
  });

  it('通过结果页签移除条件查询对象时与 ① 行尾移除一致（同步移除对象、预览层与结果并提示）', async () => {
    const { query } = await setup();
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.submit();

    query.removeResult('bgdc_dltb_2022');
    await nextTick();
    expect(query.layers.entries.value.map(entry => entry.key)).toStrictEqual(['csxhjctb_hydl_2025']);
    expect(query.results.runs.value.map(run => run.key)).toStrictEqual(['csxhjctb_hydl_2025']);
    expect(query.results.active.value?.key).toBe('csxhjctb_hydl_2025');
    expect(query.removedResults.value).toStrictEqual({ labels: ['地类图斑 2022'] });
    expect(query.stale.value).toBe(false);
    // 剩余对象仍有查询结果，暂隐藏其重复预览层；清空结果后恢复预览
    expect(Object.keys(query.derivePreview().sources)).toStrictEqual([]);
    query.closeResults();
    expect(Object.keys(query.derivePreview().sources)).toStrictEqual(['query-preview-csxhjctb_hydl_2025']);
  });
});

describe('结果过时', () => {
  it('改了条件或范围就过时，再查以后不过时；只调顺序不算', async () => {
    const { query, chooseFarmland } = await setup();
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    await chooseFarmland();
    expect(query.stale.value).toBe(false);
    query.submit();
    expect(query.stale.value).toBe(false);

    query.layers.moveTo('bgdc_dltb_2022', 1);
    expect(query.stale.value).toBe(false);

    query.layers.setConditions('bgdc_dltb_2022', EMPTY_CONDITIONS);
    expect(query.stale.value).toBe(true);
    query.submit();
    expect(query.stale.value).toBe(false);

    query.scope.setRegion('320100');
    expect(query.stale.value).toBe(true);
  });

});

describe('预览', () => {
  it('预览画未查出结果的查询对象，点资源画点；已有查询结果的对象自动隐藏预览，清空结果后恢复', async () => {
    const { query } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.toggleYear('csxhjctb_gyssp', 2025);

    // 图层从下往上画：列表最上面的最后画
    expect(query.derivePreview().layers.map(layer => layer.id)).toStrictEqual([
      'query-preview-bgdc_dltb_2022-fill',
      'query-preview-bgdc_dltb_2022-line',
      'query-preview-csxhjctb_gyssp_2025-point'
    ]);

    // 查询后已有结果的对象自动隐藏浅色预览，避免与结果层叠放重绘
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    expect(query.derivePreview().layers).toStrictEqual([]);

    // 期间新加入尚未查询的对象立即画预览，已查对象保持隐藏
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    expect(Object.keys(query.derivePreview().sources)).toStrictEqual(['query-preview-csxhjctb_hydl_2025']);

    // 清空结果后全部勾中对象的预览恢复显示
    query.closeResults();
    expect(Object.keys(query.derivePreview().sources)).toStrictEqual([
      'query-preview-bgdc_dltb_2022',
      'query-preview-csxhjctb_gyssp_2025',
      'query-preview-csxhjctb_hydl_2025'
    ]);
  });
});

describe('重复提交、定位与摘要跳转', () => {
  it('同一条件再点查询时 busy 生效、重新请求空间要素并再次发出绘制结果', async () => {
    const { query, requests, dragBox } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.choose('rectangle');
    dragBox([100, 100], [300, 200]);

    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await vi.waitFor(() => expect(query.results.drawn.value).toStrictEqual({ status: 'success', total: 3 }));
    const firstDrawn = query.results.drawn.value;
    expect(requests.filter(item => item.startsWith('scope/geojson '))).toHaveLength(1);

    let releaseSecond: (() => void) | undefined;
    server.use(
      mock.get(
        '/backend/api/query/scope/geojson',
        () =>
          new Promise(resolve => {
            releaseSecond = () => resolve(HttpResponse.json(FEATURES));
          })
      )
    );
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    // 同条件二次提交时立即进入 busy，防止重复提交
    expect(query.busy.value).toBe(true);
    await vi.waitFor(() => expect(releaseSecond).toBeDefined());
    required(releaseSecond, '第二次空间要素请求释放回调')();
    await vi.waitFor(() => expect(query.results.drawn.value).not.toBe(firstDrawn));
    expect(query.results.drawn.value).toStrictEqual({ status: 'success', total: 3 });
    expect(query.busy.value).toBe(false);
  });

  it('SHP 查询命中 0 条或失败时清空待定位回调，后续缓存刷新不意外触发地图定位', async () => {
    const { query, fitBounds, queryClient } = await setup();
    let shpFeatures: unknown[] = [];
    server.use(
      mock.post('/backend/api/query/scope/shp/page', () => HttpResponse.json({ total: 0, pageNum: 1, pages: 0, list: [] })),
      mock.post('/backend/api/query/scope/shp', () => HttpResponse.json(shpFeatures))
    );
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.chooseFile(new File(['zip'], 'empty.zip'));
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await vi.waitFor(() => expect(query.results.drawn.value).toStrictEqual({ status: 'success', total: 0 }));
    expect(fitBounds).not.toHaveBeenCalled();

    // 即使之后缓存被刷新并返回非空要素，也不应再触发上一次残留的定位
    shpFeatures = FEATURES;
    await queryClient.refetchQueries();
    await flushPromises();
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('摘要点击跳回表单时同步切换当前对象；已移出的对象不触发跳转', async () => {
    const { query, chooseFarmland } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    await chooseFarmland();
    query.submit();
    expect(query.results.active.value?.source).toBe('query');

    // 新增未查询对象 C，当前对象变成 C，但结果仍显示 bgdc_dltb_2022
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    expect(query.layers.current.value).toBe('csxhjctb_hydl_2025');
    expect(query.results.active.value?.key).toBe('bgdc_dltb_2022');

    query.focusField('bgdc_dltb_2022', 'DLBM');
    expect(query.layers.current.value).toBe('bgdc_dltb_2022');
    expect(query.focus.value).toStrictEqual({ key: 'bgdc_dltb_2022', field: 'DLBM' });

    // 移出后不再触发跳转
    const previousFocus = query.focus.value;
    query.layers.remove('bgdc_dltb_2022');
    query.focusField('bgdc_dltb_2022', 'DLBM');
    expect(query.focus.value).toBe(previousFocus);
    expect(query.layers.current.value).toBe('csxhjctb_hydl_2025');
  });

  it('智能问数按目录对齐实际年份并标记来源为 ai', async () => {
    vi.useFakeTimers();
    try {
      const tree = resourceTreeData();
      const land = tree[0]?.children[0];
      if (land && 'children' in land) {
        land.children.push({
          code: 'bgdc_czcdyd',
          name: '城镇村等用地',
          geoType: 'Polygon',
          resource: '土地资源',
          yearList: [2022]
        });
      }
      server.use(mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(resourceTreeResponse(tree))));
      const { query, requests } = await setup();
      // 用自定义带 bgdc_czcdyd(2022) 的目录覆盖 setup 默认的 mock，再重拉目录
      server.use(mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(resourceTreeResponse(tree))));
      query.retryCatalog();
      await vi.waitFor(() => expect(query.resourceOf('bgdc_czcdyd')?.years).toStrictEqual([2022]));

      query.natural.setText('查询江苏省城镇村等用地类型为202、202A的数据');
      const asking = query.ask();
      await vi.advanceTimersByTimeAsync(2500);
      expect(await asking).toStrictEqual({ kind: 'submitted' });
      await flushPromises();
      expect(query.results.active.value?.source).toBe('ai');
      expect(query.results.active.value?.key).toBe('bgdc_czcdyd_2022');
      expect(query.results.active.value?.label).toBe('城镇村等用地 2022');
      expect(requests.at(-1)).toBe("attr/page bgdc_czcdyd_2022 320000 CZCLX IN ('202','202A')");
    } finally {
      vi.useRealTimers();
    }
  });

  it('拖动调整 ① 顺序同步重排结果页签，且移除当前对象只触发一次分页请求', async () => {
    const { query, requests } = await setup();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('csxhjctb_gyssp', 2025);
    // 列表顺序：[gyssp, hydl, dltb]，当前在 gyssp
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    expect(query.results.runs.value.map(run => run.key)).toStrictEqual([
      'csxhjctb_gyssp_2025',
      'csxhjctb_hydl_2025',
      'bgdc_dltb_2022'
    ]);

    // 把 dltb 拖到最上面 -> [dltb, gyssp, hydl]，结果页签随之重排且 revision 不变
    const revisionBefore = query.results.revision.value;
    query.layers.moveTo('bgdc_dltb_2022', 0);
    await flushPromises();
    expect(query.results.runs.value.map(run => run.key)).toStrictEqual([
      'bgdc_dltb_2022',
      'csxhjctb_gyssp_2025',
      'csxhjctb_hydl_2025'
    ]);
    expect(query.results.revision.value).toBe(revisionBefore);

    // 移除当前对象 gyssp：layers.current 切到第一项 dltb，只发一次 dltb 的分页请求（不白发 hydl）
    const before = requests.length;
    query.layers.remove('csxhjctb_gyssp_2025');
    await flushPromises();
    expect(query.results.active.value?.key).toBe('bgdc_dltb_2022');
    expect(requests.slice(before)).toStrictEqual(['attr/page bgdc_dltb_2022 320000 ']);
  });

  it('当前焦点在未勾选对象上提交查询时，左侧焦点自动同步到查询结果对象；切到智能问数隐藏预览层', async () => {
    const { query } = await setup();
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    // 当前在 bgdc_dltb_2022，将其取消勾选后提交
    query.layers.setChecked('bgdc_dltb_2022', false);
    expect(query.layers.current.value).toBe('bgdc_dltb_2022');
    // 切到智能问数隐藏未查对象的条件查询预览层，切回条件查询恢复
    expect(Object.keys(query.derivePreview().sources)).toStrictEqual(['query-preview-csxhjctb_hydl_2025']);
    query.setMode('ai');
    expect(query.derivePreview().layers).toStrictEqual([]);
    query.setMode('query');
    expect(Object.keys(query.derivePreview().sources)).toStrictEqual(['query-preview-csxhjctb_hydl_2025']);

    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    expect(query.results.active.value?.key).toBe('csxhjctb_hydl_2025');
    expect(query.layers.current.value).toBe('csxhjctb_hydl_2025');
    // 查询成功后已查对象自动隐藏浅色预览
    expect(query.derivePreview().layers).toStrictEqual([]);
  });

  it('多图层空间查询部分失败时，drawn 报告 partial 及失败数', async () => {
    const { query, dragBox } = await setup();
    server.use(
      mock.get('/backend/api/query/scope/geojson', ({ request }) => {
        const code = new URL(request.url).searchParams.get('layerCode');
        if (code === 'csxhjctb_hydl_2025') {
          return HttpResponse.json({ success: false, code: 500, msg: '系统异常', data: null });
        }
        return HttpResponse.json(FEATURES);
      })
    );
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.scope.choose('rectangle');
    dragBox([100, 100], [300, 200]);

    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await vi.waitFor(() =>
      expect(query.results.drawn.value).toStrictEqual({ status: 'partial', total: 3, failed: 1 })
    );
  });

  it('动态全量表头：复用 attribute-dict（含未启用项）映射名称、重要字段在前、无名称与未配置字段回退字段代码，隐藏 guid 和 region_code', async () => {
    const { query } = await setup();
    server.use(
      mock.get('/backend/api/query/attr/page', () =>
        HttpResponse.json({
          total: 1,
          pageNum: 1,
          pages: 1,
          list: [
            {
              guid: '0000007508924045a3420bf70c036cbb',
              region_code: '320100',
              extra_col: '扩展值',
              bz: '测试备注',
              zldwmc: '某村',
              dlbm: '旱地',
              tbmj: 155.19
            }
          ]
        })
      )
    );
    query.layers.toggleYear('bgdc_dltb', 2022);
    await vi.waitFor(() => expect(query.fieldsOf('bgdc_dltb_2022').status).toBe('ready'));
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await vi.waitFor(() => expect(query.results.page.value?.list).toHaveLength(1));

    // DLBM 重要在前，其余配置项按序（未启用的 BZ 名称为 "-" 回退字段代码 bz），记录中多出的 extra_col 接在最后
    expect(query.results.columns.value).toStrictEqual([
      { prop: 'dlbm', label: '地类编码', important: true, enabled: true, named: true },
      { prop: 'zldwmc', label: '坐落单位名称', important: false, enabled: true, named: true },
      { prop: 'tbmj', label: '图斑面积', important: false, enabled: true, named: true, numeric: true },
      { prop: 'bz', label: 'bz', important: false, enabled: false, named: false },
      { prop: 'extra_col', label: 'extra_col', important: false, enabled: false, named: false }
    ]);
  });

  it('点击行定位：调用 attr/byId 与 scope/geojson 拉取详情并飞行定位、高亮要素；清空结果或重新提交查询后自动关闭详情与高亮', async () => {
    const GUID = '0000007508924045a3420bf70c036cbb';
    const { query, fitBounds, select } = await setup();
    const row = { guid: GUID, bsm: '1', dlmc: '水田' };
    server.use(
      mock.get('/backend/api/query/attr/page', () =>
        HttpResponse.json({ total: 1, pageNum: 1, pages: 1, list: [row] })
      ),
      mock.get('/backend/api/query/attr/byId', ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get('layerCode')).toBe('bgdc_dltb_2022');
        expect(url.searchParams.get('id')).toBe(GUID);
        return HttpResponse.json([
          { code: 'dlmc', name: '地类名称', value: '水田', important: 'true' },
          { code: 'bsm', name: '标识码', value: '1', important: 'false' }
        ]);
      }),
      mock.get('/backend/api/query/scope/geojson', () =>
        HttpResponse.json([
          {
            guid: GUID,
            geom: '{"type":"Polygon","coordinates":[[[118.7,32.0],[118.8,32.0],[118.8,32.1],[118.7,32.1],[118.7,32.0]]]}'
          }
        ])
      )
    );

    query.layers.toggleYear('bgdc_dltb', 2022);
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await vi.waitFor(() => expect(query.results.page.value?.list).toHaveLength(1));
    fitBounds.mockClear();

    query.locateRow(row);
    await vi.waitFor(() => expect(query.detail.status.value?.kind).toBe('ready'));
    await nextTick();
    expect(fitBounds).toHaveBeenCalledWith([118.7, 32.0, 118.8, 32.1], { maxZoom: 17 });
    expect(select).toHaveBeenCalledWith([{ sourceId: 'selection', featureId: GUID }]);
    const highlightGroup = query.detail.deriveGroup();
    expect(Object.keys(highlightGroup.sources)).toStrictEqual(['selection']);
    // 静态稳定高亮（不闪烁切换为浅红）
    expect(highlightGroup.layers[0]).toMatchObject({ paint: { 'fill-color': '#f5222d' } });

    // 点选 inspect 仅静态高亮，不自动缩放飞行
    fitBounds.mockClear();
    query.detail.inspect({
      layerCode: 'bgdc_dltb_2022',
      resourceCode: 'bgdc_dltb',
      resourceName: '地类图斑',
      year: 2022,
      guid: GUID,
      record: row
    });
    await nextTick();
    expect(fitBounds).not.toHaveBeenCalled();
    expect(query.detail.deriveGroup().layers[0]).toMatchObject({ paint: { 'fill-color': '#f5222d' } });

    // 清空结果自动关闭详情并撤掉高亮
    query.closeResults();
    expect(query.detail.selected.value).toBeNull();
    expect(query.detail.deriveGroup().layers).toStrictEqual([]);
  });

  it('切换结果页签的同步窗口内不串用上一个对象的 page、columns 与 isError', async () => {
    const { query } = await setup();
    let failFirst = false;
    server.use(
      mock.get('/backend/api/query/attr/page', ({ request }) => {
        const layerCode = new URL(request.url).searchParams.get('layerCode');
        if (layerCode === 'bgdc_dltb_2022') {
          if (failFirst) {
            return HttpResponse.json({ code: 500, msg: '失败' });
          }
          return HttpResponse.json({
            total: 1,
            pageNum: 1,
            pages: 1,
            list: [{ guid: '0000007508924045a3420bf70c036cbb', dlbm: '水田', dltb_only: '甲' }]
          });
        }
        return HttpResponse.json({
          total: 1,
          pageNum: 1,
          pages: 1,
          list: [{ guid: '0000007508924045a3420bf70c036cbc', hydl_only: '河道' }]
        });
      })
    );
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    query.layers.toggleYear('bgdc_dltb', 2022);
    await vi.waitFor(() => expect(query.fieldsOf('bgdc_dltb_2022').status).toBe('ready'));
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await vi.waitFor(() => expect(query.results.page.value?.list).toHaveLength(1));
    expect(query.results.columns.value.map(c => c.prop)).toContain('dltb_only');

    // 同步切到第二个对象：未等下一轮调度时，page 与 columns 都不应残留第一个对象的字段与记录
    query.showResult('csxhjctb_hydl_2025');
    expect(query.results.page.value).toBeUndefined();
    expect(query.results.columns.value.map(c => c.prop)).not.toContain('dltb_only');

    // 第一个对象加载失败后，同步切到第二个对象不应串入第一个对象的 isError
    await vi.waitFor(() => expect(query.results.page.value?.list).toHaveLength(1));
    failFirst = true;
    query.showResult('bgdc_dltb_2022');
    await query.results.refresh();
    await vi.waitFor(() => expect(query.results.isError.value).toBe(true));

    query.showResult('csxhjctb_hydl_2025');
    expect(query.results.isError.value).toBe(false);
  });

  it('要素详情从失败要素切换到新要素的同步窗口内返回 loading，不串入上一要素的失败状态', async () => {
    const GUID_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const GUID_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const { query } = await setup();
    server.use(
      mock.get('/backend/api/query/attr/page', () =>
        HttpResponse.json({
          total: 2,
          pageNum: 1,
          pages: 1,
          list: [
            { guid: GUID_A, dlmc: '甲' },
            { guid: GUID_B, dlmc: '乙' }
          ]
        })
      ),
      mock.get('/backend/api/query/attr/byId', ({ request }) => {
        const id = new URL(request.url).searchParams.get('id');
        if (id === GUID_A) {
          return HttpResponse.json({ code: 500, msg: '详情加载失败' });
        }
        return HttpResponse.json([{ code: 'dlmc', name: '地类名称', value: '乙', important: 'true' }]);
      }),
      mock.get('/backend/api/query/scope/geojson', () =>
        HttpResponse.json([{ guid: GUID_B, geom: '{"type":"Point","coordinates":[119.1,32.1]}' }])
      )
    );

    query.layers.toggleYear('bgdc_dltb', 2022);
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await vi.waitFor(() => expect(query.results.page.value?.list).toHaveLength(2));

    // 先定位失败的要素 A
    query.locateRow({ guid: GUID_A, dlmc: '甲' });
    await vi.waitFor(() => expect(query.detail.status.value?.kind).toBe('failed'));

    // 紧接着定位新要素 B：同步读取应立刻为 loading，不能残留要素 A 的 failed
    query.locateRow({ guid: GUID_B, dlmc: '乙' });
    expect(query.detail.status.value).toStrictEqual({ kind: 'loading' });

    await vi.waitFor(() => expect(query.detail.status.value?.kind).toBe('ready'));
  });

  it('页面重新挂载后 SHP 文件 fileId 全局单调递增，不与上一次挂载的文件缓存撞车', async () => {
    const sharedClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = await setup(sharedClient);
    first.query.scope.chooseFile(new File(['a'], 'a.zip'));
    const firstScope = first.query.scope.scope.value;
    const firstId = required(firstScope?.kind === 'shp' ? firstScope.file.id : null, '首次挂载 fileId');
    first.wrapper.unmount();

    const second = await setup(sharedClient);
    second.query.scope.chooseFile(new File(['b'], 'b.zip'));
    const secondScope = second.query.scope.scope.value;
    const secondId = required(secondScope?.kind === 'shp' ? secondScope.file.id : null, '再次挂载 fileId');
    expect(secondId).toBeGreaterThan(firstId);
  });

  it('applyPreset 静默移除旧结果且保留同对象配色；SHP 范围查询不伪造全省历史记录', async () => {
    const { query } = await setup();
    server.use(
      mock.post('/backend/api/query/scope/shp/page', () => HttpResponse.json(PAGE)),
      mock.post('/backend/api/query/scope/shp', () => HttpResponse.json(FEATURES))
    );

    // 提交两个对象：[hydl(色1), dltb(色0)]
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.toggleYear('csxhjctb_hydl', 2025);
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    const dltbRunColor = required(
      query.results.runs.value.find(run => run.key === 'bgdc_dltb_2022')?.color,
      '地类图斑结果颜色'
    );
    expect(query.presets.history.value).toHaveLength(1);

    // 回填含 gyssp（新）与 dltb（保留）的方案：移出 hydl 不应触发 removedResults 冲突提示，且 dltb 保持原配色
    const applied = query.applyPreset({
      objects: [
        {
          code: 'csxhjctb_gyssp',
          year: 2025,
          name: '公用设施点层',
          checked: true,
          conditions: EMPTY_CONDITIONS,
          conditionCount: 0
        },
        {
          code: 'bgdc_dltb',
          year: 2022,
          name: '地类图斑',
          checked: true,
          conditions: EMPTY_CONDITIONS,
          conditionCount: 0
        }
      ],
      currentKey: 'bgdc_dltb_2022',
      scope: { kind: 'province' }
    });
    await nextTick();
    expect(applied).toStrictEqual({ ok: true, skipped: 0 });
    expect(query.removedResults.value).toBeNull();
    expect(query.results.runs.value.map(run => run.key)).toStrictEqual(['bgdc_dltb_2022']);
    const dltbEntry = required(
      query.layers.entries.value.find(entry => entry.key === 'bgdc_dltb_2022'),
      '回填后的地类图斑对象'
    );
    const gysspEntry = required(
      query.layers.entries.value.find(entry => entry.key === 'csxhjctb_gyssp_2025'),
      '回填后的新对象'
    );
    expect(dltbEntry.color).toBe(dltbRunColor);
    expect(gysspEntry.color).not.toBe(dltbRunColor);

    // SHP 范围查询不写入伪造的“江苏省”历史记录
    query.scope.chooseFile(new File(['zip'], 'local.zip'));
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    expect(query.presets.history.value).toHaveLength(1);
  });

  it('取消条件查询：首次取消中止请求、关闭结果、恢复预览且不写历史；重查取消回退至上次结果并保持过时状态', async () => {
    const abortSpy = vi.spyOn(XMLHttpRequest.prototype, 'abort');
    let pageCalls = 0;
    const pendingReleases: (() => void)[] = [];
    let holdPage = true;
    const { query } = await setup();
    server.use(
      mock.get('/backend/api/query/attr/page', async () => {
        pageCalls += 1;
        if (holdPage) {
          await new Promise<void>(resolve => {
            pendingReleases.push(resolve);
          });
        }
        return HttpResponse.json(PAGE);
      })
    );

    try {
      query.layers.toggleYear('bgdc_dltb', 2022);
      expect(query.submit()).toStrictEqual({ kind: 'submitted' });
      await vi.waitFor(() => expect(pageCalls).toBe(1));
      expect(query.submitting.value).toBe(true);

      // 首次查询中途取消：真正触发 XHR abort，关闭结果区，恢复左侧预览且不写入历史查询
      const abortsBeforeFirst = abortSpy.mock.calls.length;
      query.cancelSubmit();
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBeforeFirst);
      await vi.waitFor(() => expect(query.submitting.value).toBe(false));
      expect(query.results.runs.value).toStrictEqual([]);
      expect(query.stale.value).toBe(false);
      expect(query.presets.history.value).toHaveLength(0);
      expect(Object.keys(query.derivePreview().sources)).toHaveLength(1);

      // 放行完成首次查询：正常展示结果并写入 1 条历史
      holdPage = false;
      expect(query.submit()).toStrictEqual({ kind: 'submitted' });
      await vi.waitFor(() => expect(query.results.page.value?.total).toBe(2));
      await vi.waitFor(() => expect(query.presets.history.value).toHaveLength(1));

      // 修改范围（切到南京市）后重新查询并中途取消：恢复上次全省结果且保留 stale=true 便于用户再次重新查询
      holdPage = true;
      query.scope.setRegion('320100');
      expect(query.stale.value).toBe(true);
      expect(query.submit()).toStrictEqual({ kind: 'submitted' });
      await vi.waitFor(() => expect(pageCalls).toBe(3));
      expect(query.submitting.value).toBe(true);

      const abortsBeforeRequery = abortSpy.mock.calls.length;
      query.cancelSubmit();
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBeforeRequery);
      await vi.waitFor(() => expect(query.submitting.value).toBe(false));
      expect(query.results.runs.value).toHaveLength(1);
      expect(query.results.active.value?.request).toMatchObject({ kind: 'attribute', xzqdm: '320000' });
      expect(query.stale.value).toBe(true);
      expect(query.presets.history.value).toHaveLength(1);

      // 还原范围回全省、同条件重查中途取消：中止刷新且不陷入循环重拉，结果仍保持正常
      query.scope.setRegion(null);
      expect(query.stale.value).toBe(false);
      const countBeforeSame = pageCalls;
      expect(query.submit()).toStrictEqual({ kind: 'submitted' });
      await vi.waitFor(() => expect(pageCalls).toBeGreaterThan(countBeforeSame));
      expect(query.submitting.value).toBe(true);
      const abortsBeforeSame = abortSpy.mock.calls.length;
      query.cancelSubmit();
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBeforeSame);
      await vi.waitFor(() => expect(query.submitting.value).toBe(false));
      expect(query.busy.value).toBe(false);
      expect(query.results.isError.value).toBe(false);
      expect(query.results.page.value?.total).toBe(2);
    } finally {
      for (const release of pendingReleases) {
        release();
      }
      abortSpy.mockRestore();
    }
  });

  it('取消空间范围查询（框选与 SHP）：同时中止分页与要素请求、清理待定位回调且不发出空间绘制结果提示', async () => {
    const abortSpy = vi.spyOn(XMLHttpRequest.prototype, 'abort');
    let featureCalls = 0;
    let shpFeatureCalls = 0;
    const pendingReleases: (() => void)[] = [];
    const { query, dragBox, fitBounds } = await setup();
    server.use(
      mock.get('/backend/api/query/scope/geojson/page', async () => {
        await new Promise<void>(resolve => {
          pendingReleases.push(resolve);
        });
        return HttpResponse.json(PAGE);
      }),
      mock.get('/backend/api/query/scope/geojson', async () => {
        featureCalls += 1;
        await new Promise<void>(resolve => {
          pendingReleases.push(resolve);
        });
        return HttpResponse.json(FEATURES);
      }),
      mock.post('/backend/api/query/scope/shp/page', async () => {
        await new Promise<void>(resolve => {
          pendingReleases.push(resolve);
        });
        return HttpResponse.json(PAGE);
      }),
      mock.post('/backend/api/query/scope/shp', async () => {
        shpFeatureCalls += 1;
        await new Promise<void>(resolve => {
          pendingReleases.push(resolve);
        });
        return HttpResponse.json(FEATURES);
      })
    );

    try {
      query.layers.toggleYear('bgdc_dltb', 2022);
      query.scope.choose('rectangle');
      dragBox([100, 100], [300, 200]);
      expect(query.submit()).toStrictEqual({ kind: 'submitted' });
      await vi.waitFor(() => expect(featureCalls).toBe(1));
      expect(query.submitting.value).toBe(true);

      const abortsBefore = abortSpy.mock.calls.length;
      query.cancelSubmit();
      // 同时中止分页与空间要素两个在途 XHR 请求
      expect(abortSpy.mock.calls.length - abortsBefore).toBeGreaterThanOrEqual(2);
      await flushPromises();
      expect(query.submitting.value).toBe(false);
      expect(query.results.runs.value).toStrictEqual([]);
      expect(query.results.drawn.value).toBeNull();

      // SHP 范围查询取消：同时中止分页与要素请求，并清空待定位回调不触发 fitBounds
      fitBounds.mockClear();
      query.scope.chooseFile(new File(['zip'], 'cancel.zip'));
      expect(query.submit()).toStrictEqual({ kind: 'submitted' });
      await vi.waitFor(() => expect(shpFeatureCalls).toBe(1));
      const abortsBeforeShp = abortSpy.mock.calls.length;
      query.cancelSubmit();
      expect(abortSpy.mock.calls.length - abortsBeforeShp).toBeGreaterThanOrEqual(2);
      for (const release of pendingReleases.splice(0)) {
        release();
      }
      await flushPromises();
      expect(query.submitting.value).toBe(false);
      expect(query.results.runs.value).toStrictEqual([]);
      expect(query.results.drawn.value).toBeNull();
      expect(fitBounds).not.toHaveBeenCalled();
    } finally {
      for (const release of pendingReleases) {
        release();
      }
      abortSpy.mockRestore();
    }
  });

  it('多对象查询取消时，同时中止当前与非当前页签的在途分页查询以及关联图层的统计聚合查询', async () => {
    const abortSpy = vi.spyOn(XMLHttpRequest.prototype, 'abort');
    const { query, queryClient } = await setup();
    const pendingReleases: (() => void)[] = [];
    let otherPageAborted = false;
    let statAborted = false;

    server.use(
      mock.get('/backend/api/query/attr/page', async () => {
        await new Promise<void>(resolve => {
          pendingReleases.push(resolve);
        });
        return HttpResponse.json(PAGE);
      })
    );

    try {
      query.layers.toggleYear('csxhjctb_hydl', 2025);
      query.layers.toggleYear('bgdc_dltb', 2022);
      expect(query.submit()).toStrictEqual({ kind: 'submitted' });
      await vi.waitFor(() => expect(pendingReleases).toHaveLength(1));

      // 切到第二个对象，并同时模拟非当前对象（bgdc_dltb_2022）的分页查询与统计聚合查询仍在途
      query.showResult('csxhjctb_hydl_2025');
      await vi.waitFor(() => expect(pendingReleases).toHaveLength(2));
      const inactiveRun = required(
        query.results.runs.value.find(run => run.key === 'bgdc_dltb_2022'),
        '非当前页签对象'
      );
      const otherPageFetch = queryClient
        .query({
          queryKey: ['data-query', 'page', { request: inactiveRun.request, pageNum: 2, pageSize: 100 }],
          queryFn: ({ signal }) =>
            new Promise<never>((_, reject) => {
              signal.addEventListener('abort', () => {
                otherPageAborted = true;
                reject(new DOMException('已取消', 'AbortError'));
              });
            })
        })
        .catch(() => undefined);
      const statFetch = queryClient
        .query({
          queryKey: ['data-query-stat', 'aggregate', { layerCode: 'bgdc_dltb_2022', property: 'BGDC_DLTB' }],
          queryFn: ({ signal }) =>
            new Promise<never>((_, reject) => {
              signal.addEventListener('abort', () => {
                statAborted = true;
                reject(new DOMException('已取消', 'AbortError'));
              });
            })
        })
        .catch(() => undefined);

      const abortsBefore = abortSpy.mock.calls.length;
      query.cancelSubmit();
      await Promise.all([otherPageFetch, statFetch]);
      await flushPromises();

      // 当前页签 XHR、非当前页签在途分页查询与关联图层统计聚合查询全部中止
      expect(abortSpy.mock.calls.length - abortsBefore).toBeGreaterThanOrEqual(1);
      expect(otherPageAborted).toBe(true);
      expect(statAborted).toBe(true);
      expect(queryClient.isFetching({ queryKey: ['data-query', 'page'] })).toBe(0);
    } finally {
      for (const release of pendingReleases) {
        release();
      }
      abortSpy.mockRestore();
    }
  });
});
