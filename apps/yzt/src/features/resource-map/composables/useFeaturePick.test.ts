import type { ExpressionSpecification } from '@maplibre/maplibre-gl-style-spec';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { bbox } from '@turf/bbox';
import { flushPromises, mount } from '@vue/test-utils';
import type { Point, Polygon, Position } from 'geojson';
import { HttpResponse, type JsonBodyType, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import type {
  CameraState,
  MapInputEvent,
  MapPointerEvent,
  RenderedFeature,
  ScreenPoint,
  ToolView,
  ViewKind
} from '@mx/map-core';
import type { CameraControl, CameraOperation, MapContext, MapViewport, SceneCapabilities } from '@mx/map-vue';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, nextTick, shallowRef } from 'vue';
import type { RegionScope } from '@/shared/map/region/region-scope';
import { FEATURE_PICK_TOOL } from '@/shared/map/toolbar/toolbar-items';
import type { ResourceTreeCategory, ResourceTreeLayer } from '@/shared/resource-catalog/api';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { byIdFields } from '@/shared/resource-catalog/test-data';
import { required } from '@/shared/testing/required';
import type { FeatureRecord } from '../api';
import { type FeatureFilter, NO_FILTER } from '../feature-filter';
import { CLASS_FIELD } from '../filter-fields';
import type { PickCandidate, PickResource } from '../feature-query';
import { type ResourceDisplay, type ResourceLayersState, resourceSourceId, withYearForAll } from '../resource-layers';
import type { PointMark } from '../point-shapes';
import type { LabelTarget } from '../labels';
import type { PointHighlightOf } from '../selection-style';
import { type PointMarkOf, tilesetOf } from '../style-registry';
import { type FeaturePick, hasMorePages, useFeaturePick } from './useFeaturePick';

// 五角星的高亮样式，描边是给的颜色（ADR 0159）
const STAR_HIGHLIGHT: PointHighlightOf = color => ({
  type: 'symbol',
  layout: { 'icon-image': 'resources-shape-star' },
  paint: { 'icon-halo-color': color }
});

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});

afterAll(() => {
  server.close();
});

function layer(code: string, geoType: ResourceTreeLayer['geoType'], ...yearList: [number, ...number[]]) {
  return { code, name: `${code} 的名称`, geoType, yearList };
}

const tree: ResourceTreeCategory[] = [
  {
    code: null,
    name: '测试',
    children: [
      layer('csxhjctb_lctl', 'Line', 2025),
      layer('bgdc_czcdyd', 'Polygon', 2021, 2022),
      layer('bgdc_dltb', 'Polygon', 2022),
      layer('szy_kt', 'Polygon', 2025)
    ]
  }
];
const CATALOG = buildCatalog(tree);

const display = (year: number): ResourceDisplay => ({
  added: true,
  checked: true,
  opacity: 1,
  year,
  labeled: false,
  filter: NO_FILTER
});

function withDisplay(state: ResourceLayersState, code: string, change: Partial<ResourceDisplay>): ResourceLayersState {
  const current = state.displays.get(code);
  if (!current) {
    throw new Error(`没有 ${code} 的显示状态`);
  }
  return { ...state, displays: new Map([...state.displays, [code, { ...current, ...change }]]) };
}

// 从上到下：城市道路（不能后端识别）、城镇村等用地（能后端识别，ADR 0048 第 1 节）、地类图斑、坑塘（不能查询）
const STATE: ResourceLayersState = {
  catalog: CATALOG,
  displays: new Map([
    ['csxhjctb_lctl', display(2025)],
    ['bgdc_czcdyd', display(2022)],
    ['bgdc_dltb', display(2022)],
    ['szy_kt', display(2025)]
  ]),
  order: ['csxhjctb_lctl', 'bgdc_czcdyd', 'bgdc_dltb', 'szy_kt']
};

const DLTB = 'resources-bgdc_dltb';
const CZCDYD = 'resources-bgdc_czcdyd';
const SZY = 'resources-szy_kt';

const guid = (index: number) => index.toString(16).padStart(32, '0');
const POINT = { type: 'Point', coordinates: [119.28, 33.82] };
const page = (total: number, list: unknown[]) => ({ total, list, pageNum: 1, pages: 1 });
const FAILURE = { success: false, code: 500, data: null, msg: '系统异常' };

function rendered(sourceId: string, id: number): RenderedFeature {
  return { sourceId, layerId: sourceId, properties: { guid: guid(id), name: `要素 ${id}` } };
}

// 地类图斑的渲染要素，带地类编码：要素过滤按它（ADR 0173）
function landuseFeature(id: number, dlbm: string): RenderedFeature {
  return { sourceId: DLTB, layerId: DLTB, properties: { guid: guid(id), dlbm } };
}

// 后端识别返回的地类图斑记录：从 start 起 n 个 guid，同一个地类编码（ADR 0173 的过滤按它）
function parcels(start: number, n: number, dlbm: string) {
  return Array.from({ length: n }, (_, index) => ({ guid: guid(start + index), bsm: String(start + index), dlbm }));
}

// 点选不截图
function noSnapshot(): never {
  throw new Error('点选不截图');
}

// 上下文里的就绪视图：工具视图加上视点高度、截图，点选用不到
function contextView(kind: ViewKind): MapViewport {
  return { ...toolView([], kind), eyeHeight: () => null, heading: () => null, snapshot: noSnapshot };
}

// 拾取：每像素 0.001 度，画布左上角是 (118, 33)；渲染要素按数据源返回给定的
function toolView(features: readonly RenderedFeature[], kind: ViewKind): ToolView {
  return {
    kind,
    pick: ({ x, y }) => ({ kind: 'hit', surface: 'map', lngLat: [118 + x / 1000, 33 - y / 1000] }),
    project: ([lng, lat]) => ({ x: (lng - 118) * 1000, y: (33 - lat) * 1000 }),
    queryRendered: (_area, { sources }) => features.filter(({ sourceId }) => sources.includes(sourceId))
  };
}

// 三维里 (100, 100) 点在一栋楼上：命中点的经纬度是楼脚下的 (118.2, 32.8)，投影回屏幕在 (200, 200)；只打地面时穿过楼
function modelView(): ToolView {
  const ground = toolView([], '3d');
  return {
    ...ground,
    pick: (point, options) =>
      point.x === 100 && point.y === 100 && !options?.ground
        ? { kind: 'hit', surface: 'model', lngLat: [118.2, 32.8], height: 30 }
        : ground.pick(point, options)
  };
}

function click(x = 100, y = 100, clickCount = 1): MapPointerEvent {
  const modifiers = { shift: false, ctrl: false, alt: false, meta: false };
  return { type: 'click', point: { x, y }, button: 0, clickCount, modifiers };
}

/** 后端识别：按图层编码和页码返回；记下请求 */
function mockIdentify(respond: (layerCode: string, pageNum: number) => JsonBodyType | Promise<JsonBodyType>) {
  const requests: { layerCode: string; pageNum: number; geometry: unknown }[] = [];
  server.use(
    mock.get('/backend/api/query/scope/geojson/page', async ({ request }) => {
      const params = new URL(request.url).searchParams;
      const layerCode = params.get('layerCode') ?? '';
      const pageNum = Number(params.get('pageNum'));
      requests.push({ layerCode, pageNum, geometry: JSON.parse(params.get('geometry') ?? 'null') });
      return HttpResponse.json(await respond(layerCode, pageNum));
    })
  );
  return requests;
}

// 条件是 "guid" = '…'，取出其中的 guid
const guidOf = (request: Request) => (new URL(request.url).searchParams.get('conditions') ?? '').slice(10, 42);
// 详情的属性接口按 id 查
const idOf = (request: Request) => new URL(request.url).searchParams.get('id') ?? '';

/** 详情：按 guid 返回属性和同一个点；fail 返回 true 时属性接口出错 */
function mockDetail(fail: () => boolean = () => false) {
  const requests: string[] = [];
  server.use(
    mock.get('/backend/api/query/attr/byId', ({ request }) => {
      requests.push(idOf(request));
      return HttpResponse.json(fail() ? FAILURE : byIdFields({ name: `详情 ${idOf(request)}` }));
    }),
    mock.get('/backend/api/query/scope/geojson', ({ request }) =>
      HttpResponse.json([{ guid: guidOf(request), geom: JSON.stringify(POINT) }])
    )
  );
  return requests;
}

/** 由测试放行的响应 */
function gate() {
  let release: (() => void) | undefined;
  const opened = new Promise<void>(resolve => {
    release = resolve;
  });
  return { opened, open: () => release?.() };
}

// 相机操作：开始新的作废旧的，没作废时立即执行
function fakeCamera(zoom: number) {
  const camera = shallowRef<CameraState>({ center: [119, 33], zoom, bearing: 0, pitch: 0 });
  const fitBounds = vi.fn<CameraControl['fitBounds']>();
  const flyTo = vi.fn<CameraControl['flyTo']>();
  const reveal = vi.fn<CameraControl['reveal']>();
  let current = new AbortController();
  const beginCameraOperation = vi.fn<() => CameraOperation>(() => {
    current.abort();
    const controller = new AbortController();
    current = controller;
    return {
      signal: controller.signal,
      run: action => {
        if (!controller.signal.aborted) {
          action({ fitBounds, flyTo, reveal });
        }
      }
    };
  });
  const runCameraOperation = vi.fn<MapContext['runCameraOperation']>(action => beginCameraOperation().run(action));
  const interrupt = () => current.abort();
  return { camera, fitBounds, flyTo, reveal, beginCameraOperation, runCameraOperation, interrupt };
}

function setup(
  zoom = 15,
  state = STATE,
  invalid: ReadonlyMap<string, readonly string[]> = new Map(),
  initialScope: RegionScope | null = null,
  onIdentifyStart = vi.fn<() => void>(),
  // 三维引擎的能力：默认同 app 注入的（三项都是 true，ADR 0157）
  sceneCapabilities: SceneCapabilities = { styleLayers: true, identify: true, splats: true },
  // 画在模型上面的资源（ADR 0161）：不给时不传这个选项
  overModels?: (code: string) => boolean,
  // 三维开了地形：不给时不传这个选项
  terrain = false
) {
  const fake = fakeCamera(zoom);
  // 区划裁剪的范围，可以由用例中途改变
  const scope = shallowRef(initialScope);
  const select = vi.fn<MapContext['select']>();
  // 视图和指针：跟随提示要视图就绪、指针在画布上
  const view = shallowRef<MapViewport | null>(contextView('2d'));
  const mapPointer = shallowRef<ScreenPoint | null>(null);
  const map = { useCamera: () => fake.camera, select, view, pointer: mapPointer, sceneCapabilities, ...fake };
  // 校验结果、三维里资源分组是否为空可以由用例中途改变
  const errors = shallowRef(invalid);
  const hidden = shallowRef(false);
  const resources = {
    state: shallowRef(state),
    errors,
    configErrors: computed(() => errors.value),
    hidden,
    hiddenInScene: computed(() => hidden.value),
    // 点资源按形状高亮的样式（ADR 0159）：默认没有，用例换成给定的样式
    pointHighlight: vi.fn<(code: string) => PointHighlightOf | null>(() => null),
    // 点画出的样子：默认没有，点选照旧按到点的距离
    pointMark: vi.fn<(code: string, zoom: number) => PointMarkOf | null>(() => null),
    // 标注图层要用的（ADR 0160）：默认没开标注，用例换成给定的
    labelTarget: vi.fn<(code: string) => LabelTarget | null>(() => null),
    // 三维里画成拉伸的面：默认没有，用例换成给定的
    extrudedInScene: vi.fn<(code: string) => boolean>(() => false),
    extrusionCap: vi.fn<(code: string) => ExpressionSpecification | null>(() => null)
  };
  let owner: FeaturePick | undefined;
  const Host = defineComponent({
    setup() {
      owner = useFeaturePick(map, resources, {
        scope: () => scope.value,
        onIdentifyStart,
        ...(overModels ? { overModels } : {}),
        ...(terrain ? { terrain } : {})
      });
      return () => null;
    }
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mount(Host, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } });
  if (!owner) {
    throw new Error('没有创建选择的拥有者');
  }
  const pick = owner.tools[FEATURE_PICK_TOOL];
  const send = (event: MapInputEvent, features: readonly RenderedFeature[] = [], kind: ViewKind = '2d') =>
    pick.handleInput?.(event, toolView(features, kind));
  return { owner, pick, send, select, resources, scope, onIdentifyStart, view, mapPointer, ...fake };
}

type Owner = ReturnType<typeof setup>['owner'];

const kindOf = (owner: Owner) => owner.state.value.kind;

function candidatesOf(owner: Owner): readonly PickCandidate[] {
  const state = owner.state.value;
  return state.kind === 'candidates' ? state.list.candidates : [];
}

function listIdOf(owner: Owner): number | null {
  const state = owner.state.value;
  return state.kind === 'candidates' ? state.list.id : null;
}

function selectedGuid(owner: Owner): string | null {
  const state = owner.state.value;
  return state.kind === 'detail' ? state.candidate.guid : null;
}

function backOf(owner: Owner) {
  const state = owner.state.value;
  return state.kind === 'detail' ? state.back : undefined;
}

const highlighted = (owner: Owner) => owner.deriveGroup().sources.selection !== undefined;

function highlightColor(owner: Owner): unknown {
  const [fill] = owner.deriveGroup().layers;
  return fill?.type === 'fill' ? fill.paint?.['fill-color'] : undefined;
}

describe('useFeaturePick：识别', () => {
  it('14 级起点中一个渲染要素：直接进入详情，不定位；会话记下选中的要素，详情到了以后高亮', async () => {
    mockDetail();
    const { owner, send, select, fitBounds } = setup(15);

    expect(send(click(), [rendered(DLTB, 1)])).toBe(true);

    expect(owner.state.value).toMatchObject({ kind: 'detail', back: null });
    expect(selectedGuid(owner)).toBe(guid(1));
    expect(owner.detail.value).toStrictEqual({ kind: 'loading' });
    expect(highlighted(owner)).toBe(false);
    await nextTick();
    expect(select).toHaveBeenLastCalledWith([{ sourceId: DLTB, featureId: guid(1) }]);

    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    expect(owner.detail.value).toMatchObject({ detail: { properties: { name: `详情 ${guid(1)}` }, geometry: POINT } });
    expect(highlighted(owner)).toBe(true);
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('单击开始识别时通知页面（ADR 0053 第 4 节）；不识别的输入不通知；回调抛错不打断识别', () => {
    const { owner, send, onIdentifyStart } = setup(15);
    const features = [rendered(DLTB, 1), rendered(DLTB, 2)];

    send(click(100, 100, 2), features);
    send({ ...click(), button: 2 }, features);
    expect(onIdentifyStart).not.toHaveBeenCalled();

    send(click(), features);
    expect(onIdentifyStart).toHaveBeenCalledOnce();
    expect(kindOf(owner)).toBe('candidates');

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    onIdentifyStart.mockImplementation(() => {
      throw new Error('页面的回调出错');
    });
    send(click(), [rendered(DLTB, 3)]);
    expect(selectedGuid(owner)).toBe(guid(3));
    expect(consoleError).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it('点中多个要素时列出候选；双击的第二下、右键、拖动后的松手不识别', () => {
    const { owner, send } = setup(15);
    const features = [rendered(DLTB, 1), rendered(DLTB, 2)];

    expect(send(click(100, 100, 2), features)).toBe(false);
    expect(send({ ...click(), button: 2 }, features)).toBe(false);
    expect(send({ ...click(), type: 'up' }, features)).toBe(false);
    expect(kindOf(owner)).toBe('idle');

    send(click(), features);

    expect(owner.state.value).toMatchObject({ kind: 'candidates', list: { pages: null }, more: { kind: 'idle' } });
    expect(candidatesOf(owner).map(candidate => candidate.guid)).toStrictEqual([guid(1), guid(2)]);
  });

  it('级别不够时从上到下查后端：不能识别的跳过，第一个有结果的胜出；只有一个结果时直接进入详情并定位', async () => {
    const requests = mockIdentify((layerCode, pageNum) =>
      layerCode === 'bgdc_dltb_2022' && pageNum === 1 ? page(1, [{ guid: guid(7), dlmc: '水田' }]) : page(0, [])
    );
    mockDetail();
    const { owner, send, fitBounds } = setup(12);

    send(click(100, 100));

    expect(kindOf(owner)).toBe('identifying');
    await vi.waitFor(() => expect(kindOf(owner)).toBe('detail'));
    expect(requests).toStrictEqual([
      { layerCode: 'bgdc_czcdyd_2022', pageNum: 1, geometry: { type: 'Point', coordinates: [118.1, 32.9] } },
      { layerCode: 'bgdc_dltb_2022', pageNum: 1, geometry: { type: 'Point', coordinates: [118.1, 32.9] } }
    ]);
    expect(owner.state.value).toMatchObject({ candidate: { guid: guid(7), origin: 'server' }, back: null });

    await vi.waitFor(() => expect(fitBounds).toHaveBeenCalledOnce());
    expect(fitBounds).toHaveBeenCalledWith([119.28, 33.82, 119.28, 33.82], { maxZoom: 17 });
  });

  it('被校验拦下的资源不参与识别', () => {
    const { owner, send } = setup(15, STATE, new Map([['bgdc_dltb', ['图层不合法']]]));

    send(click(), [rendered(DLTB, 1), rendered(SZY, 2)]);

    expect(owner.state.value).toMatchObject({ kind: 'detail', candidate: { target: { sourceId: SZY } } });
  });

  it('二维 14 级起只用渲染要素：上面的资源为空、下面的命中时不发识别请求，全部为空时不发任何请求', async () => {
    const requests = mockIdentify(() => page(0, []));
    const { owner, send } = setup(14);

    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);
    expect(kindOf(owner)).toBe('candidates');
    send(click(), []);
    expect(kindOf(owner)).toBe('empty');

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(requests).toStrictEqual([]);
  });

  it('13.99 级仍查后端：有渲染要素也用后端的结果', async () => {
    const requests = mockIdentify(layerCode =>
      layerCode === 'bgdc_dltb_2022' ? page(1, [{ guid: guid(5) }]) : page(0, [])
    );
    mockDetail();
    const { owner, send } = setup(13.99);

    send(click(), [rendered(DLTB, 1)]);

    await vi.waitFor(() => expect(owner.state.value).toMatchObject({ candidate: { guid: guid(5), origin: 'server' } }));
    expect(requests.map(({ layerCode }) => layerCode)).toStrictEqual(['bgdc_czcdyd_2022', 'bgdc_dltb_2022']);
  });

  it('三维里照常识别（ADR 0157）：按三维的规则，能后端识别的资源查后端', async () => {
    const requests = mockIdentify(() => page(2, [{ guid: guid(1) }, { guid: guid(2) }]));
    const { owner, send, onIdentifyStart } = setup(16);

    expect(send(click(), [rendered(DLTB, 1)], '3d')).toBe(true);

    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    expect(onIdentifyStart).toHaveBeenCalledOnce();
    // 14 级以上的二维只用渲染要素、不发请求；三维仍查后端（ADR 0048），最上面的资源有结果就停下
    expect(requests.map(({ layerCode }) => layerCode)).toStrictEqual(['bgdc_czcdyd_2022']);
  });

  it('三维里点到模型上：页面给出的画在模型上面的资源按鼠标下的地面查，没给的照旧查模型脚下（ADR 0161）', async () => {
    const requests = mockIdentify(() => page(1, [{ guid: guid(1) }]));
    const over = setup(16, STATE, new Map(), null, vi.fn(), undefined, code => code === 'bgdc_czcdyd');
    over.pick.handleInput?.(click(), modelView());
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ layerCode: 'bgdc_czcdyd_2022', geometry: { type: 'Point', coordinates: [118.1, 32.9] } });

    const under = setup(16);
    under.pick.handleInput?.(click(), modelView());
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toMatchObject({ layerCode: 'bgdc_czcdyd_2022', geometry: { type: 'Point', coordinates: [118.2, 32.8] } });
  });

  it('引擎不能在三维里识别（identify 为 false）时三维期间不识别：单击、框选都不发请求、不通知页面，二维的结果不变（ADR 0080 第 5 节）', async () => {
    const requests = mockIdentify(() => page(2, [{ guid: guid(1) }, { guid: guid(2) }]));
    const { owner, send, onIdentifyStart } = setup(16, STATE, new Map(), null, vi.fn(), {
      styleLayers: false,
      identify: false,
      splats: true
    });
    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);
    const listed = owner.state.value;
    onIdentifyStart.mockClear();

    expect(send(click(), [], '3d')).toBe(false);
    send(pointer('down', FROM), [], '3d');
    send(pointer('move', TO), [], '3d');
    send(pointer('up', TO), [], '3d');
    await flushPromises();

    expect(owner.state.value).toBe(listed);
    expect(owner.boxDraft.value).toBeNull();
    expect(onIdentifyStart).not.toHaveBeenCalled();
    expect(requests).toStrictEqual([]);
  });

  it('三维里可以框选', () => {
    const { owner, send } = setup(16);

    expect(send(pointer('down', FROM), [], '3d')).toBe(true);
    send(pointer('move', TO), [], '3d');

    expect(owner.boxDraft.value).not.toBeNull();
  });

  it('点击位置没有要素时为 empty', async () => {
    mockIdentify(() => page(0, []));
    const { owner, send } = setup(12);

    send(click());

    await vi.waitFor(() => expect(kindOf(owner)).toBe('empty'));
  });

  it('查后端出错时为 failed，重试从失败的资源继续，上面的资源不再查', async () => {
    let failing = true;
    const requests = mockIdentify(layerCode => {
      if (layerCode === 'bgdc_dltb_2022' && failing) {
        return FAILURE;
      }
      return layerCode === 'bgdc_dltb_2022' ? page(2, [{ guid: guid(1) }, { guid: guid(2) }]) : page(0, []);
    });
    const { owner, send } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('failed'));
    expect(owner.state.value).toMatchObject({ target: { layerCode: 'bgdc_dltb_2022' }, error: { message: '系统异常' } });

    failing = false;
    owner.retry();

    expect(kindOf(owner)).toBe('identifying');
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    expect(requests.map(({ layerCode }) => layerCode)).toStrictEqual([
      'bgdc_czcdyd_2022',
      'bgdc_dltb_2022',
      'bgdc_dltb_2022'
    ]);
  });

  it('新的点击作废上一次识别：晚到的结果不显示', async () => {
    const slow = gate();
    mockIdentify(async () => {
      await slow.opened;
      return page(1, [{ guid: guid(9) }]);
    });
    const { owner, send, camera } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('identifying'));

    camera.value = { ...camera.value, zoom: 15 };
    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(kindOf(owner)).toBe('candidates');
    expect(candidatesOf(owner).map(candidate => candidate.guid)).toStrictEqual([guid(1), guid(2)]);
  });
});

describe('useFeaturePick：候选与详情', () => {
  it('从列表进入详情时记下视角，详情到了以后定位并闪烁两次；返回时回到进入前的视角', async () => {
    mockDetail();
    const { owner, send, camera, fitBounds, flyTo } = setup(15);
    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);
    const list = owner.state.value.kind === 'candidates' ? owner.state.value.list : null;
    const entered = camera.value;
    const [, second] = candidatesOf(owner);
    if (!second) {
      throw new Error('应有两个候选');
    }
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    owner.choose(second);

    expect(owner.state.value).toStrictEqual({ kind: 'detail', candidate: second, back: { list, camera: entered } });
    await vi.waitFor(() => expect(fitBounds).toHaveBeenCalledWith([119.28, 33.82, 119.28, 33.82], { maxZoom: 17 }));
    const colors = [highlightColor(owner)];
    for (let step = 0; step < 4; step++) {
      vi.advanceTimersByTime(200);
      colors.push(highlightColor(owner));
    }
    expect(colors).toStrictEqual(['#ff7875', '#f5222d', '#ff7875', '#f5222d', '#f5222d']);

    camera.value = { center: [120, 32], zoom: 17, bearing: 0, pitch: 0 };
    owner.back();

    expect(owner.state.value).toStrictEqual({ kind: 'candidates', list, more: { kind: 'idle' } });
    expect(flyTo).toHaveBeenCalledWith(entered, { padding: 0 });
    expect(highlighted(owner)).toBe(false);
  });

  it('换了要素以后，上一个要素的详情不当作这个要素的', async () => {
    mockDetail();
    const { owner, send } = setup(15);
    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);
    const [first, second] = candidatesOf(owner);
    if (!first || !second) {
      throw new Error('应有两个候选');
    }
    owner.choose(first);
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    owner.back();

    owner.choose(second);

    expect(owner.detail.value).toStrictEqual({ kind: 'loading' });
    expect(highlighted(owner)).toBe(false);
    await vi.waitFor(() => expect(owner.detail.value).toMatchObject({ detail: { properties: { name: `详情 ${guid(2)}` } } }));
  });

  it('只能选择当前列表里的候选', () => {
    mockDetail();
    const { owner, send } = setup(15);
    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);
    const [stale] = candidatesOf(owner);
    if (!stale) {
      throw new Error('应有候选');
    }

    send(click(), [rendered(DLTB, 3), rendered(DLTB, 4)]);
    expect(() => owner.choose(stale)).toThrow('只能选择当前候选列表里的要素');
    send(click(), [rendered(DLTB, 5)]);
    expect(() => owner.choose(stale)).toThrow('只能选择当前候选列表里的要素');
  });

  it('只有一个候选但还有下一页时列出候选，不直接进入详情', async () => {
    // 第一页的其他记录没有 guid
    mockIdentify(layerCode =>
      layerCode === 'bgdc_dltb_2022' ? page(31, [{ guid: guid(1) }, { guid: null }]) : page(0, [])
    );
    const { owner, send } = setup(12);

    send(click());

    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    expect(candidatesOf(owner)).toHaveLength(1);
  });

  it('后端结果多于一页时可以加载更多：已经列出的不重复，失败后可以再加载，加载完不再请求', async () => {
    let failing = true;
    const records = Array.from({ length: 32 }, (_, index) => ({ guid: guid(index) }));
    const requests = mockIdentify((layerCode, pageNum) => {
      if (layerCode !== 'bgdc_dltb_2022') {
        return page(0, []);
      }
      if (pageNum === 2 && failing) {
        return FAILURE;
      }
      // 第二页和第一页的最后一条重复
      return page(32, pageNum === 1 ? records.slice(0, 30) : records.slice(29));
    });
    const { owner, send } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    expect(owner.state.value).toMatchObject({ list: { pages: { loaded: 1, total: 32 } } });
    const listId = listIdOf(owner);

    owner.loadMore();
    owner.loadMore();

    expect(owner.state.value).toMatchObject({ more: { kind: 'loading' } });
    await vi.waitFor(() => expect(owner.state.value).toMatchObject({ more: { kind: 'failed' } }));
    failing = false;
    owner.loadMore();
    await vi.waitFor(() => expect(candidatesOf(owner)).toHaveLength(32));
    expect(owner.state.value).toMatchObject({ list: { pages: { loaded: 2, total: 32 } }, more: { kind: 'idle' } });
    expect(candidatesOf(owner).map(candidate => candidate.guid)).toStrictEqual(records.map(record => record.guid));
    // 加载更多是同一份列表，面板据此保留滚动位置
    expect(listIdOf(owner)).toBe(listId);

    owner.loadMore();
    const pageNums = requests.filter(({ layerCode }) => layerCode === 'bgdc_dltb_2022').map(({ pageNum }) => pageNum);
    expect(pageNums).toStrictEqual([1, 2, 2]);

    // 再点一次是新一轮，列表换了身份
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    expect(listIdOf(owner)).not.toBe(listId);
  });

  it('每个资源都先查接口；接口报错时属性用候选的，不高亮、不定位，重试不再查', async () => {
    const requests = mockDetail(() => true);
    const { owner, send, fitBounds } = setup(15);
    send(click(), [rendered(SZY, 1), rendered(SZY, 2)]);
    const [first] = candidatesOf(owner);
    if (!first) {
      throw new Error('应有候选');
    }

    owner.choose(first);
    expect(owner.detail.value).toStrictEqual({ kind: 'loading' });
    await vi.waitFor(() => expect(owner.detail.value).toStrictEqual({ kind: 'fallback' }));
    owner.locate();
    owner.retry();

    expect(requests).toStrictEqual([guid(1)]);
    expect(highlighted(owner)).toBe(false);
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('接口查不到这条（空数组）时同样用候选的属性', async () => {
    server.use(
      mock.get('/backend/api/query/attr/byId', () => HttpResponse.json([])),
      mock.get('/backend/api/query/scope/geojson', () => HttpResponse.json([]))
    );
    const { owner, send } = setup(15);
    send(click(), [rendered(SZY, 1)]);
    await vi.waitFor(() => expect(owner.detail.value).toStrictEqual({ kind: 'fallback' }));
    expect(highlighted(owner)).toBe(false);
  });

  it('详情到了以后定位到要素时定位并闪烁', async () => {
    const requests = mockDetail();
    const { owner, send, fitBounds } = setup(15);
    send(click(), [rendered(DLTB, 1)]);

    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    expect(requests).toStrictEqual([guid(1)]);
    expect(fitBounds).not.toHaveBeenCalled();
    owner.locate();
    expect(fitBounds).toHaveBeenCalledWith([119.28, 33.82, 119.28, 33.82], { maxZoom: 17 });
    expect(highlightColor(owner)).toBe('#ff7875');

    // 换了选择时停止闪烁
    send(click(), [rendered(DLTB, 2)]);
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    expect(highlightColor(owner)).toBe('#f5222d');
  });

  it('从列表选中后马上点中别的要素：不再按上一次选中定位', async () => {
    mockDetail();
    const { owner, send, fitBounds } = setup(15);
    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);
    const [first] = candidatesOf(owner);
    if (!first) {
      throw new Error('应有候选');
    }

    owner.choose(first);
    send(click(), [rendered(DLTB, 3)]);

    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    expect(selectedGuid(owner)).toBe(guid(3));
    expect(fitBounds).not.toHaveBeenCalled();
  });
});

describe('useFeaturePick：清除', () => {
  it('Esc、离开点选工具时清除，会话的选择跟着清除', async () => {
    mockDetail();
    const { owner, send, pick, select } = setup(15);
    send(click(), [rendered(DLTB, 1)]);
    await nextTick();
    expect(select).toHaveBeenLastCalledWith([{ sourceId: DLTB, featureId: guid(1) }]);

    expect(send({ type: 'key', key: 'Escape' })).toBe(true);

    expect(kindOf(owner)).toBe('idle');
    await nextTick();
    expect(select).toHaveBeenLastCalledWith([]);

    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);
    pick.deactivate?.();
    expect(kindOf(owner)).toBe('idle');
  });

  it('关闭作废进行中的识别：晚到的结果不显示', async () => {
    const slow = gate();
    mockIdentify(async () => {
      await slow.opened;
      return page(1, [{ guid: guid(1) }]);
    });
    const { owner, send } = setup(12);
    send(click());

    owner.close();
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(kindOf(owner)).toBe('idle');
  });

  it('选中的资源取消勾选、换年份时清除；改透明度不影响；顺序变了时不能再返回列表', async () => {
    const { owner, send, resources } = setup(15);
    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);

    resources.state.value = withDisplay(resources.state.value, 'bgdc_dltb', { opacity: 0.5 });
    await nextTick();
    expect(kindOf(owner)).toBe('candidates');
    const [first] = candidatesOf(owner);
    if (!first) {
      throw new Error('应有候选');
    }
    owner.choose(first);
    // 目录重新合并时顺序数组换了，内容没变
    resources.state.value = { ...resources.state.value, order: [...resources.state.value.order] };
    await nextTick();
    expect(kindOf(owner)).toBe('detail');
    expect(backOf(owner)).not.toBeNull();

    resources.state.value = { ...resources.state.value, order: resources.state.value.order.toReversed() };
    await nextTick();
    expect(kindOf(owner)).toBe('detail');
    expect(backOf(owner)).toBeNull();

    resources.state.value = withDisplay(resources.state.value, 'bgdc_dltb', { checked: false });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');

    resources.state.value = STATE;
    send(click(), [rendered('resources-bgdc_czcdyd', 1)]);
    expect(kindOf(owner)).toBe('detail');
    resources.state.value = withDisplay(resources.state.value, 'bgdc_czcdyd', { year: 2021 });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });

  it('过滤着的地类图斑 13.99 级照样查后端（ADR 0173）：瓦片不带 guid，后端的结果按条件筛，只剩一个时进入详情', async () => {
    const requests = mockIdentify(layerCode =>
      layerCode === 'bgdc_dltb_2022'
        ? page(2, [
            { guid: guid(1), bsm: '1', dlbm: '0102', dlmc: '水浇地' },
            { guid: guid(2), bsm: '2', dlbm: '0101', dlmc: '水田' }
          ])
        : page(0, [])
    );
    mockDetail();
    const { owner, send, resources } = setup(13.99);
    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101'] } });
    // 条件变了的作废在下一轮处理，先让它过去再点
    await nextTick();

    // 14 级以下地类图斑的瓦片只有 bsm、dlbm、dlmc，没有 guid（ADR 0050）：渲染要素列不出候选
    send(click(), [{ sourceId: DLTB, layerId: DLTB, properties: { bsm: '2', dlbm: '0101', dlmc: '水田' } }]);

    await vi.waitFor(() =>
      expect(owner.state.value).toMatchObject({ kind: 'detail', candidate: { guid: guid(2), origin: 'server' } })
    );
    expect(requests.map(({ layerCode }) => layerCode)).toStrictEqual(['bgdc_czcdyd_2022', 'bgdc_dltb_2022']);
  });

  it('过滤着时后端的一页一个都不符合：接着查下一页；加载更多同样接着筛，数量写还没筛的', async () => {
    const requests = mockIdentify((layerCode, pageNum) => {
      if (layerCode !== 'bgdc_dltb_2022') {
        return page(0, []);
      }
      const misses = parcels(pageNum * 100, pageNum === 3 ? 9 : 29, '0102');
      return page(70, pageNum === 1 ? [...misses, ...parcels(150, 1, '0102')] : [...misses, ...parcels(pageNum, 1, '0101')]);
    });
    const { owner, send, resources } = setup(12);
    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101'] } });
    // 条件变了的作废在下一轮处理，先让它过去再点
    await nextTick();

    dragBox(send);
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    expect(owner.state.value).toMatchObject({ list: { mode: 'box', pages: { loaded: 2, total: 70, filtered: true } } });
    expect(candidatesOf(owner).map(({ guid: id }) => id)).toStrictEqual([guid(2)]);

    owner.loadMore();
    await vi.waitFor(() => expect(owner.state.value).toMatchObject({ more: { kind: 'idle' }, list: { pages: { loaded: 3 } } }));
    expect(candidatesOf(owner).map(({ guid: id }) => id)).toStrictEqual([guid(2), guid(3)]);
    const dltb = requests.filter(({ layerCode }) => layerCode === 'bgdc_dltb_2022').map(({ pageNum }) => pageNum);
    expect(dltb).toStrictEqual([1, 2, 3]);
  });

  it('过滤着时连查 5 页（150 个）都不符合：当作这个资源没有结果', async () => {
    const requests = mockIdentify((layerCode, pageNum) =>
      layerCode === 'bgdc_dltb_2022' ? page(1000, parcels(pageNum * 100, 30, '0102')) : page(0, [])
    );
    const { owner, send, resources } = setup(13.99);
    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101'] } });
    // 条件变了的作废在下一轮处理，先让它过去再点
    await nextTick();

    send(click(), []);
    await vi.waitFor(() => expect(kindOf(owner)).toBe('empty'));
    const dltb = requests.filter(({ layerCode }) => layerCode === 'bgdc_dltb_2022').map(({ pageNum }) => pageNum);
    expect(dltb).toStrictEqual([1, 2, 3, 4, 5]);
  });

  it('过滤着时框选按后端的总数拦（ADR 0050、0173）：超过 5000 个提示缩小范围、只查一页；单击不拦', async () => {
    const requests = mockIdentify((layerCode, pageNum) =>
      layerCode === 'bgdc_dltb_2022' ? page(20000, parcels(pageNum * 100, 30, '0102')) : page(0, [])
    );
    const filtered = withDisplay(STATE, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101'] } });
    const boxed = setup(12, filtered);
    const clicked = setup(12, filtered);
    const dltbPages = () =>
      requests.filter(({ layerCode }) => layerCode === 'bgdc_dltb_2022').map(({ pageNum }) => pageNum);

    // 渲染要素只有符合条件的，估数远小于后端要统计的
    dragBox(boxed.send, [landuseFeature(1, '0101')]);
    await vi.waitFor(() => expect(kindOf(boxed.owner)).toBe('too-many'));
    expect(boxed.owner.state.value).toMatchObject({ target: { sourceId: DLTB }, estimate: 20000 });
    expect(dltbPages()).toStrictEqual([1]);

    clicked.send(click(), []);
    await vi.waitFor(() => expect(kindOf(clicked.owner)).toBe('empty'));
    expect(dltbPages()).toStrictEqual([1, 1, 2, 3, 4, 5]);
  });

  it('过滤条件变了（ADR 0173）：列表作废；详情里的要素还在时保留、不能再返回列表，被过滤掉时关闭', async () => {
    const { owner, send, resources } = setup(15);
    send(click(), [landuseFeature(1, '0101'), landuseFeature(2, '0102')]);
    expect(kindOf(owner)).toBe('candidates');
    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101', '0102'] } });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');

    send(click(), [landuseFeature(1, '0101'), landuseFeature(2, '0102')]);
    const [first] = candidatesOf(owner);
    if (!first) {
      throw new Error('应有候选');
    }
    owner.choose(first);
    expect(backOf(owner)).not.toBeNull();
    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101'] } });
    await nextTick();
    expect(kindOf(owner)).toBe('detail');
    expect(backOf(owner)).toBeNull();

    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0102'] } });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });

  it('识别中过滤条件变了时作废（ADR 0173）：晚到的结果按旧条件筛过，不能显示', async () => {
    mockIdentify(() => new Promise(() => {}));
    const { owner, send, resources } = setup(12);
    send(click());
    expect(kindOf(owner)).toBe('identifying');

    resources.state.value = withDisplay(resources.state.value, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0101'] } });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });

  it('识别中参与识别的资源变了时作废，只改透明度不影响', async () => {
    mockIdentify(() => new Promise(() => {}));
    const { owner, send, resources } = setup(12);
    send(click());

    resources.state.value = withDisplay(resources.state.value, 'szy_kt', { opacity: 0.3 });
    await nextTick();
    expect(kindOf(owner)).toBe('identifying');
    resources.state.value = withDisplay(resources.state.value, 'szy_kt', { checked: false });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });
});

function pointer(type: MapPointerEvent['type'], { x, y }: ScreenPoint, button = 0): MapPointerEvent {
  const modifiers = { shift: false, ctrl: false, alt: false, meta: false };
  return { type, point: { x, y }, button, clickCount: 1, modifiers };
}

const FROM: ScreenPoint = { x: 100, y: 100 };
const TO: ScreenPoint = { x: 200, y: 160 };

type Send = ReturnType<typeof setup>['send'];

// 从 FROM 拖到 TO 松手，松手时框里有这些渲染要素
function dragBox(send: Send, features: readonly RenderedFeature[] = [], kind: ViewKind = '2d') {
  send(pointer('down', FROM));
  send(pointer('move', TO));
  return send(pointer('up', TO), features, kind);
}

const manyOf = (sourceId: string, n: number) => Array.from({ length: n }, (_, index) => rendered(sourceId, index));

function layerIds(owner: Owner): string[] {
  return owner.deriveGroup().layers.map(({ id }) => id);
}

describe('useFeaturePick：框选', () => {
  it('点选工具是十字光标，关掉拖动平移和 Shift 框选放大，按住 Ctrl 临时拖动地图（ADR 0056）', () => {
    const { pick } = setup(15);

    expect(pick.cursor).toBe('crosshair');
    expect(pick.gestures).toStrictEqual({ dragPan: false, boxZoom: false });
    expect(pick.panModifier).toBe('ctrl');
  });

  it('Mac 上按住 ⌘ 临时拖动，提示里也写 ⌘', () => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh)');
    try {
      const { owner, pick, mapPointer } = setup(15);
      pick.activate?.();
      mapPointer.value = { x: 1, y: 1 };

      expect(pick.panModifier).toBe('meta');
      expect(owner.hint.value?.lines[1]).toBe('按住 ⌘ 拖动地图，Esc 取消或清除结果');
    } finally {
      userAgent.mockRestore();
    }
  });

  it('进入点/框选时打开鼠标旁的提示：视图就绪、指针在画布上、没有在框选时显示', () => {
    const { owner, pick, send, view, mapPointer } = setup(15);
    mapPointer.value = { x: 50, y: 60 };
    expect(owner.hint.value).toBeNull();

    pick.activate?.();
    expect(owner.hint.value).toStrictEqual({
      point: { x: 50, y: 60 },
      lines: ['单击查看要素，拖动框选', '按住 Ctrl 拖动地图，Esc 取消或清除结果']
    });

    mapPointer.value = null;
    expect(owner.hint.value).toBeNull();
    mapPointer.value = { x: 70, y: 80 };
    const ready = view.value;
    view.value = null;
    expect(owner.hint.value).toBeNull();
    view.value = ready;
    expect(owner.hint.value?.point).toStrictEqual({ x: 70, y: 80 });

    // 框选中显示的是矩形
    send(pointer('down', FROM));
    expect(owner.hint.value).not.toBeNull();
    send(pointer('move', TO));
    expect(owner.hint.value).toBeNull();
    // 取消的框选不算用过
    send({ type: 'key', key: 'Escape' });
    expect(owner.hint.value).not.toBeNull();
  });

  it('引擎不能在三维里识别时，三维里提示点/框选不可用和怎样拖动地图，单击后照样显示（ADR 0080 第 5 节）', () => {
    const { owner, pick, send, view, mapPointer } = setup(15, STATE, new Map(), null, vi.fn(), {
      styleLayers: false,
      identify: false,
      splats: true
    });
    view.value = contextView('3d');
    mapPointer.value = { x: 50, y: 60 };
    pick.activate?.();

    send(click(), [], '3d');

    expect(owner.hint.value).toStrictEqual({
      point: { x: 50, y: 60 },
      lines: ['三维模式暂不支持点/框选', '切换到二维后使用，按住 Ctrl 拖动地图']
    });
  });

  it('三维里的提示和二维一样（ADR 0157）', () => {
    const flat = setup(15);
    flat.mapPointer.value = { x: 50, y: 60 };
    flat.pick.activate?.();
    const { owner, pick, view, mapPointer } = setup(15);
    view.value = contextView('3d');
    mapPointer.value = { x: 50, y: 60 };
    pick.activate?.();

    expect(owner.hint.value).toStrictEqual(flat.owner.hint.value);
    expect(owner.hint.value?.lines).toStrictEqual(['单击查看要素，拖动框选', '按住 Ctrl 拖动地图，Esc 取消或清除结果']);
  });

  it('第一次单击识别后关闭提示，直到下次进入；临时拖动、Esc 不算用过', () => {
    const { owner, pick, send, mapPointer } = setup(15);
    mapPointer.value = { x: 50, y: 60 };
    pick.activate?.();

    // 临时拖动时工具只收到移动
    send(pointer('move', TO));
    send({ type: 'key', key: 'Escape' });
    expect(owner.hint.value).not.toBeNull();

    send(click(100, 100), [rendered(DLTB, 1)]);
    expect(owner.hint.value).toBeNull();
    send({ type: 'key', key: 'Escape' });
    expect(owner.hint.value).toBeNull();

    pick.deactivate?.();
    expect(owner.hint.value).toBeNull();
    pick.activate?.();
    expect(owner.hint.value).not.toBeNull();
  });

  it('框选识别后同样关闭提示', () => {
    const { owner, pick, send, mapPointer } = setup(15);
    mapPointer.value = { x: 50, y: 60 };
    pick.activate?.();

    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);
    mapPointer.value = TO;

    expect(owner.hint.value).toBeNull();
  });

  it('拖动不小于 3 像素开始框选，浮层显示框；松手后按框识别，这次手势派生的单击不识别', () => {
    const { owner, send } = setup(15);
    // 右键拖动不框选
    send(pointer('down', FROM, 2));
    send(pointer('move', TO));
    expect(owner.boxDraft.value).toBeNull();

    send(pointer('down', FROM));
    send(pointer('move', { x: 102, y: 100 }));
    expect(owner.boxDraft.value).toBeNull();
    send(pointer('move', { x: 103, y: 100 }));
    expect(owner.boxDraft.value).toStrictEqual({ from: FROM, to: { x: 103, y: 100 } });
    send(pointer('move', TO));
    expect(owner.boxDraft.value).toStrictEqual({ from: FROM, to: TO });

    expect(send(pointer('up', TO), [rendered(DLTB, 1), rendered(DLTB, 2)])).toBe(true);
    expect(owner.boxDraft.value).toBeNull();
    expect(owner.state.value).toMatchObject({ kind: 'candidates', list: { mode: 'box', pages: null } });
    expect(candidatesOf(owner).map(candidate => candidate.guid)).toStrictEqual([guid(1), guid(2)]);

    expect(send(click(200, 160), [rendered(DLTB, 3)])).toBe(false);
    expect(candidatesOf(owner)).toHaveLength(2);
  });

  it('下一次按下后单击恢复', () => {
    mockDetail();
    const { owner, send } = setup(15);
    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);

    send(pointer('down', FROM));
    send(pointer('up', FROM));
    send(click(100, 100), [rendered(DLTB, 3)]);

    expect(selectedGuid(owner)).toBe(guid(3));
  });

  it('Esc 先取消正在画的框、不改变已有的结果，松手也不再识别；没有手势时关闭', () => {
    const { owner, send } = setup(15);
    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);
    send(pointer('down', FROM));
    send(pointer('move', TO));

    send({ type: 'key', key: 'Escape' });

    expect(owner.boxDraft.value).toBeNull();
    expect(send(pointer('up', TO), [rendered(DLTB, 5)])).toBe(false);
    expect(candidatesOf(owner)).toHaveLength(2);
    send({ type: 'key', key: 'Escape' });
    expect(kindOf(owner)).toBe('idle');
  });

  it('离开画布、地图移动、窗口失焦时取消这次框选', async () => {
    const { owner, send, camera } = setup(15);
    const startDrawing = () => {
      send(pointer('down', FROM));
      send(pointer('move', TO));
      expect(owner.boxDraft.value).not.toBeNull();
    };

    startDrawing();
    send(pointer('leave', TO));
    expect(owner.boxDraft.value).toBeNull();

    startDrawing();
    camera.value = { ...camera.value, zoom: 15.5 };
    await nextTick();
    expect(owner.boxDraft.value).toBeNull();

    startDrawing();
    window.dispatchEvent(new Event('blur'));
    expect(owner.boxDraft.value).toBeNull();
    expect(send(pointer('up', TO), [rendered(DLTB, 1)])).toBe(false);
    expect(kindOf(owner)).toBe('idle');
  });

  it('视图不再就绪（页面被缓存时暂停）时取消这次框选，工具不变；恢复后照常框选（ADR 0063）', async () => {
    const { owner, send, view } = setup(15);
    const viewport = view.value;
    send(pointer('down', FROM));
    send(pointer('move', TO));
    expect(owner.boxDraft.value).not.toBeNull();

    view.value = null;
    await nextTick();
    expect(owner.boxDraft.value).toBeNull();
    view.value = viewport;
    await nextTick();
    expect(send(pointer('up', TO), [rendered(DLTB, 1)])).toBe(false);
    expect(kindOf(owner)).toBe('idle');

    send(pointer('down', FROM));
    send(pointer('move', TO));
    expect(owner.boxDraft.value).not.toBeNull();
  });

  it('拖动途中关闭或离开点选工具时，正在画的框消失', () => {
    const { owner, send, pick } = setup(15);

    send(pointer('down', FROM));
    send(pointer('move', TO));
    owner.close();
    expect(owner.boxDraft.value).toBeNull();

    send(pointer('down', FROM));
    send(pointer('move', TO));
    pick.deactivate?.();
    expect(owner.boxDraft.value).toBeNull();
  });

  it('框里只有一个要素时直接进入详情，不移动相机', () => {
    mockDetail();
    const { owner, send, beginCameraOperation } = setup(15);

    dragBox(send, [rendered(DLTB, 1)]);

    expect(selectedGuid(owner)).toBe(guid(1));
    expect(beginCameraOperation).not.toHaveBeenCalled();
  });

  it('框里的渲染要素去重后超过 5000 个时提示缩小范围，不请求后端', async () => {
    const requests = mockIdentify(() => page(0, []));
    const { owner, send } = setup(15);

    dragBox(send, manyOf(DLTB, 5001));
    expect(owner.state.value).toMatchObject({ kind: 'too-many', target: { sourceId: DLTB }, estimate: 5001 });

    // 低级别能后端识别的资源超过上限时同样不请求
    const lower = setup(12);
    dragBox(lower.send, manyOf(CZCDYD, 5001));
    expect(lower.owner.state.value).toMatchObject({ kind: 'too-many', target: { sourceId: CZCDYD } });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(requests).toStrictEqual([]);
  });

  it('14 级以下登记的数据集查后端：框的四角拾取成多边形，按页加载', async () => {
    const records = Array.from({ length: 30 }, (_, index) => ({ guid: guid(index + 1) }));
    const requests = mockIdentify((layerCode, pageNum) => {
      if (layerCode !== 'bgdc_dltb_2022') {
        return page(0, []);
      }
      return pageNum === 1 ? page(45, records) : page(45, [{ guid: guid(99) }]);
    });
    const { owner, send } = setup(12);

    dragBox(send);

    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    expect(owner.state.value).toMatchObject({ list: { mode: 'box', pages: { loaded: 1, total: 45 } } });
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [118.1, 32.9],
          [118.2, 32.9],
          [118.2, 32.84],
          [118.1, 32.84],
          [118.1, 32.9]
        ]
      ]
    };
    expect(requests.map(({ layerCode, geometry }) => [layerCode, geometry])).toStrictEqual([
      ['bgdc_czcdyd_2022', polygon],
      ['bgdc_dltb_2022', polygon]
    ]);
    owner.loadMore();
    await vi.waitFor(() => expect(candidatesOf(owner)).toHaveLength(31));
  });

  it('框选列表时会话选中列表里的全部要素，进入一个的详情时只有它，返回后恢复；单击的列表不算选中', async () => {
    mockDetail();
    const { owner, send, select } = setup(15);
    const both = [
      { sourceId: DLTB, featureId: guid(1) },
      { sourceId: DLTB, featureId: guid(2) }
    ];

    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);
    await nextTick();
    expect(select).toHaveBeenLastCalledWith(both);

    const [first] = candidatesOf(owner);
    if (!first) {
      throw new Error('应有候选');
    }
    owner.choose(first);
    await nextTick();
    expect(select).toHaveBeenLastCalledWith([both[0]]);
    owner.back();
    await nextTick();
    expect(select).toHaveBeenLastCalledWith(both);

    send(pointer('down', FROM));
    send(pointer('up', FROM));
    send(click(100, 100), [rendered(DLTB, 3), rendered(DLTB, 4)]);
    await nextTick();
    expect(select).toHaveBeenLastCalledWith([]);
  });

  it('批量高亮：框选列表时在资源的瓦片上按 guid 过滤，进入详情时收起、返回后恢复', () => {
    mockDetail();
    const { owner, send } = setup(15);
    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);

    const group = owner.deriveGroup();
    expect(group.sources).toStrictEqual({});
    expect(group.layers.map(({ id }) => id)).toStrictEqual([
      'selection-batch-fill',
      'selection-batch-line',
      'selection-batch-circle'
    ]);
    expect(group.layers[0]).toMatchObject({
      source: DLTB,
      'source-layer': 'bgdc_dltb_2022',
      filter: ['all', expect.anything(), ['match', ['get', 'guid'], [guid(1), guid(2)], true, false]]
    });

    const [first] = candidatesOf(owner);
    if (!first) {
      throw new Error('应有候选');
    }
    owner.choose(first);
    expect(layerIds(owner)).toStrictEqual([]);
    owner.back();
    expect(layerIds(owner)).toHaveLength(3);

    // 单击得到的列表不批量高亮
    send(pointer('down', FROM));
    send(pointer('up', FROM));
    send(click(100, 100), [rendered(DLTB, 3), rendered(DLTB, 4)]);
    expect(kindOf(owner)).toBe('candidates');
    expect(layerIds(owner)).toStrictEqual([]);
  });

  it('三维里资源分组为空时（ADR 0147）批量高亮跟着撤下，不引用不在样式里的数据源；框选结果保留，回到二维再画', () => {
    mockDetail();
    const { owner, send, resources } = setup(15);
    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);
    expect(layerIds(owner)).toHaveLength(3);

    resources.hidden.value = true;

    expect(layerIds(owner)).toStrictEqual([]);
    expect(candidatesOf(owner)).toHaveLength(2);

    resources.hidden.value = false;

    expect(layerIds(owner)).toHaveLength(3);
  });

  it('面、线的批量高亮不读点的高亮样式（ADR 0159）', () => {
    mockDetail();
    const { owner, send, resources } = setup(15);
    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);

    expect(owner.deriveGroup().layers.at(-1)).toMatchObject({ id: 'selection-batch-circle' });
    expect(resources.pointHighlight).not.toHaveBeenCalled();
  });

  it('批量高亮和资源用同一个最小显示级别，级别跟着目录走（ADR 0137）', () => {
    mockDetail();
    const { owner, send } = setup(15, { ...STATE, catalog: buildCatalog(tree, { bgdc_dltb: 11 }) });

    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);

    expect(owner.deriveGroup().layers[0]).toMatchObject({ minzoom: 11 });
  });

  it('提示要素过多时，这个资源取消勾选就清除', async () => {
    const { owner, send, resources } = setup(15);
    dragBox(send, manyOf(DLTB, 5001));

    resources.state.value = withDisplay(resources.state.value, 'szy_kt', { opacity: 0.4 });
    await nextTick();
    expect(kindOf(owner)).toBe('too-many');
    resources.state.value = withDisplay(resources.state.value, 'bgdc_dltb', { checked: false });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });

  it('资源不再显示时批量高亮立刻不出图层，不等列表清除，和资源分组一起变化', () => {
    const { owner, send, resources } = setup(15);
    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);

    resources.state.value = withDisplay(resources.state.value, 'bgdc_dltb', { checked: false });

    expect(kindOf(owner)).toBe('candidates');
    expect(layerIds(owner)).toStrictEqual([]);
  });

  it('列表显示期间资源被校验拦下时不出批量高亮；别的资源被拦下不影响', () => {
    const { owner, send, resources } = setup(15);
    dragBox(send, [rendered(DLTB, 1), rendered(DLTB, 2)]);

    resources.errors.value = new Map([['bgdc_czcdyd', ['图层不合法']]]);
    expect(layerIds(owner)).toHaveLength(3);
    resources.errors.value = new Map([['bgdc_dltb', ['图层不合法']]]);
    expect(layerIds(owner)).toStrictEqual([]);
  });
});

describe('hasMorePages', () => {
  it('已加载的页数乘每页条数小于总数时还有更多', () => {
    const geometry: Point = { type: 'Point', coordinates: [119, 33] };
    expect(hasMorePages(null)).toBe(false);
    expect(hasMorePages({ geometry, loaded: 1, total: 31, filtered: false })).toBe(true);
    expect(hasMorePages({ geometry, loaded: 1, total: 30, filtered: false })).toBe(false);
  });
});

// 经纬度的矩形
function rect(west: number, south: number, east: number, north: number): Polygon {
  const ring: Position[] = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
  ];
  return { type: 'Polygon', coordinates: [ring] };
}

// 带几何的渲染要素：区划裁剪时按几何判断在不在范围里
function shapedAt(sourceId: string, id: number, geometry: Polygon): RenderedFeature {
  return { ...rendered(sourceId, id), geometry };
}

// 区划盖住单击位置 (118.1, 32.9) 和框（118.1～118.2、32.84～32.9）的左半边
const SCOPE: RegionScope = rect(118, 32.8, 118.15, 33);

// 同样的区划挖了 40 个小洞，和框求交后坐标太多，简化也压不下来
const HOLED: RegionScope = {
  type: 'Polygon',
  coordinates: [
    SCOPE.type === 'Polygon' ? (SCOPE.coordinates[0] ?? []) : [],
    ...Array.from({ length: 40 }, (_, index) => {
      const [x, y] = [118.102 + (index % 8) * 0.005, 32.842 + Math.floor(index / 8) * 0.01];
      return (rect(x, y, x + 0.001, y + 0.001).coordinates[0] ?? []).toReversed();
    })
  ]
};

describe('useFeaturePick：区划裁剪（ADR 0051）', () => {
  it('单击在区划外（遮罩上）时关闭现有的结果、不识别；区划里照常，区划外的渲染要素不算', () => {
    const { owner, send } = setup(15, STATE, new Map(), SCOPE);
    send(click(100, 100), [
      shapedAt(DLTB, 1, rect(118.09, 32.89, 118.11, 32.91)),
      shapedAt(DLTB, 2, rect(118.09, 32.89, 118.11, 32.91)),
      shapedAt(DLTB, 3, rect(118.2, 32.89, 118.3, 32.91))
    ]);
    expect(candidatesOf(owner).map(({ guid: id }) => id)).toStrictEqual([guid(1), guid(2)]);

    send(click(300, 100), [shapedAt(DLTB, 3, rect(118.2, 32.89, 118.4, 32.91))]);
    expect(kindOf(owner)).toBe('idle');
  });

  it('框整个在区划外时关闭现有的结果', () => {
    const { owner, send } = setup(15, STATE, new Map(), rect(118.5, 32.8, 118.6, 33));
    send(click(550, 100), [
      shapedAt(DLTB, 1, rect(118.54, 32.89, 118.56, 32.91)),
      shapedAt(DLTB, 2, rect(118.54, 32.89, 118.56, 32.91))
    ]);
    expect(kindOf(owner)).toBe('candidates');

    dragBox(send, [shapedAt(DLTB, 3, rect(118.12, 32.85, 118.13, 32.86))]);
    expect(kindOf(owner)).toBe('idle');
  });

  it('查后端时用框和区划求交后的范围', async () => {
    const requests = mockIdentify(layerCode =>
      layerCode === 'bgdc_dltb_2022' ? page(1, [{ guid: guid(1) }]) : page(0, [])
    );
    mockDetail();
    const { owner, send } = setup(12, STATE, new Map(), SCOPE);

    dragBox(send);

    await vi.waitFor(() => expect(kindOf(owner)).toBe('detail'));
    const [first] = requests;
    expect(first?.geometry && bbox(first.geometry as Polygon)).toStrictEqual([118.1, 32.84, 118.15, 32.9]);
  });

  it('求交范围整理不出来时提示范围太复杂，不请求后端；这个资源取消勾选就清除', async () => {
    const requests = mockIdentify(() => page(0, []));
    const { owner, send, resources } = setup(12, STATE, new Map(), HOLED);

    dragBox(send);

    expect(owner.state.value).toMatchObject({ kind: 'too-complex', target: { sourceId: CZCDYD }, mode: 'box' });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(requests).toStrictEqual([]);
    resources.state.value = withDisplay(resources.state.value, 'bgdc_czcdyd', { checked: false });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });

  it('换区划、回到全省、边界加载完成时关闭结果', async () => {
    const twoParcels = [
      shapedAt(DLTB, 1, rect(118.09, 32.89, 118.11, 32.91)),
      shapedAt(DLTB, 2, rect(118.09, 32.89, 118.11, 32.91))
    ];
    const { owner, send, scope } = setup(15);
    send(click(100, 100), twoParcels);
    expect(kindOf(owner)).toBe('candidates');

    scope.value = SCOPE;
    await nextTick();
    expect(kindOf(owner)).toBe('idle');

    send(click(100, 100), twoParcels);
    scope.value = rect(117, 32, 119, 34);
    await nextTick();
    expect(kindOf(owner)).toBe('idle');

    send(click(100, 100), twoParcels);
    scope.value = null;
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });
});

describe('useFeaturePick：年份变化（ADR 0052 第 4 节）', () => {
  it('批量设置没改到当前结果的资源时保留结果，改到时关闭', async () => {
    const { owner, send, resources } = setup(15);
    send(click(), [rendered(DLTB, 1), rendered(DLTB, 2)]);

    // 地类图斑只有 2022 年，批量设成 2021 只改到城镇村等用地
    resources.state.value = withYearForAll(resources.state.value, 2021);
    await nextTick();
    expect(kindOf(owner)).toBe('candidates');

    send(click(), [rendered(CZCDYD, 1), rendered(CZCDYD, 2)]);
    expect(owner.state.value).toMatchObject({ kind: 'candidates', list: { target: { year: 2021 } } });
    resources.state.value = withYearForAll(resources.state.value, 2022);
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });

  it('识别进行中换年份：作废，晚到的结果不显示、不定位', async () => {
    const slow = gate();
    mockIdentify(async () => {
      await slow.opened;
      return page(1, [{ guid: guid(9) }]);
    });
    mockDetail();
    const { owner, send, resources, fitBounds } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('identifying'));

    resources.state.value = withYearForAll(resources.state.value, 2021);
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(kindOf(owner)).toBe('idle');
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('加载更多进行中换年份：关闭列表，晚到的一页不出现', async () => {
    const slow = gate();
    const records = Array.from({ length: 32 }, (_, index) => ({ guid: guid(index) }));
    mockIdentify(async (layerCode, pageNum) => {
      if (layerCode !== 'bgdc_czcdyd_2022') {
        return page(0, []);
      }
      if (pageNum === 2) {
        await slow.opened;
      }
      return page(32, pageNum === 1 ? records.slice(0, 30) : records.slice(30));
    });
    const { owner, send, resources } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    owner.loadMore();
    expect(owner.state.value).toMatchObject({ more: { kind: 'loading' } });

    resources.state.value = withYearForAll(resources.state.value, 2021);
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(kindOf(owner)).toBe('idle');
  });

  it('详情请求进行中换年份：关闭详情，晚到的详情不高亮、不定位', async () => {
    const slow = gate();
    server.use(
      mock.get('/backend/api/query/attr/byId', async () => {
        await slow.opened;
        return HttpResponse.json(byIdFields({ name: '详情' }));
      }),
      mock.get('/backend/api/query/scope/geojson', async ({ request }) => {
        await slow.opened;
        return HttpResponse.json([{ guid: guidOf(request), geom: JSON.stringify(POINT) }]);
      })
    );
    const { owner, send, resources, fitBounds } = setup(15);
    send(click(), [rendered(CZCDYD, 1), rendered(CZCDYD, 2)]);
    const [first] = candidatesOf(owner);
    if (!first) {
      throw new Error('应有候选');
    }
    owner.choose(first);
    expect(owner.detail.value?.kind).toBe('loading');

    resources.state.value = withYearForAll(resources.state.value, 2021);
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(kindOf(owner)).toBe('idle');
    expect(highlighted(owner)).toBe(false);
    expect(fitBounds).not.toHaveBeenCalled();
  });
});

// 同一处点中的两个渲染要素
const twoRoads = (first: number) => [rendered(DLTB, first), rendered(DLTB, first + 1)];

describe('useFeaturePick：被面板挡住时露出来（设计稿 5D.6）', () => {
  it('单击点中一个渲染要素：面板按结果渲染以后让点中的位置露出来，不定位', async () => {
    mockDetail();
    const { send, reveal, fitBounds } = setup(15);

    send(click(), [rendered(DLTB, 1)]);
    expect(reveal).not.toHaveBeenCalled();
    await nextTick();

    expect(reveal).toHaveBeenCalledOnce();
    expect(reveal).toHaveBeenCalledWith([118.1, 32.9]);
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('单击点中多个渲染要素：列出候选后露出来', async () => {
    const { send, reveal } = setup(15);

    send(click(200, 100), twoRoads(1));
    await nextTick();

    expect(reveal).toHaveBeenCalledOnce();
    expect(reveal).toHaveBeenCalledWith([118.2, 32.9]);
  });

  it('后端识别出多个：用等待之前开始的那次相机操作露出来', async () => {
    mockIdentify(layerCode =>
      layerCode === 'bgdc_dltb_2022' ? page(2, [{ guid: guid(1) }, { guid: guid(2) }]) : page(0, [])
    );
    const { owner, send, reveal, beginCameraOperation } = setup(12);

    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    await nextTick();

    expect(reveal).toHaveBeenCalledWith([118.1, 32.9]);
    expect(beginCameraOperation).toHaveBeenCalledOnce();
  });

  it('框选、没有结果、后端识别出一个（要定位）时不露出来', async () => {
    mockIdentify(layerCode => (layerCode === 'bgdc_dltb_2022' ? page(1, [{ guid: guid(7) }]) : page(0, [])));
    mockDetail();
    const boxed = setup(15);
    dragBox(boxed.send, twoRoads(1));
    expect(kindOf(boxed.owner)).toBe('candidates');
    const empty = setup(15);
    empty.send(click(), []);
    expect(kindOf(empty.owner)).toBe('empty');
    await nextTick();
    expect(boxed.reveal).not.toHaveBeenCalled();
    expect(empty.reveal).not.toHaveBeenCalled();

    const far = setup(12);
    far.send(click());
    await vi.waitFor(() => expect(far.fitBounds).toHaveBeenCalledOnce());
    expect(far.reveal).not.toHaveBeenCalled();
  });

  it('面板渲染之前关闭了结果、用户移动了地图、又点了别处：这一次不露出来', async () => {
    const { owner, send, reveal, interrupt } = setup(15);

    send(click(), twoRoads(1));
    owner.close();
    await nextTick();
    send(click(), twoRoads(1));
    interrupt();
    await nextTick();
    expect(reveal).not.toHaveBeenCalled();

    send(click(100, 100), twoRoads(1));
    send(click(300, 100), twoRoads(3));
    await nextTick();
    expect(reveal).toHaveBeenCalledOnce();
    expect(reveal).toHaveBeenCalledWith([118.3, 32.9]);
  });
});

describe('useFeaturePick：和其他操作的交错', () => {
  it('后端识别等待期间发起了别的定位（默认视角、坐标定位）：识别晚到的单个结果不再定位', async () => {
    const slow = gate();
    mockIdentify(async layerCode => {
      await slow.opened;
      return layerCode === 'bgdc_dltb_2022' ? page(1, [{ guid: guid(1) }]) : page(0, []);
    });
    mockDetail();
    const { owner, send, fitBounds, flyTo, runCameraOperation } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('identifying'));

    runCameraOperation(control => control.flyTo({ center: [119, 33], zoom: 8 }));
    slow.open();
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));

    expect(flyTo).toHaveBeenCalledOnce();
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('规划本身出错（如几何求交）：先作废上一轮识别，显示失败，可以重试；上一轮晚到的结果不出现', async () => {
    const slow = gate();
    mockIdentify(async layerCode => {
      await slow.opened;
      return layerCode === 'bgdc_dltb_2022' ? page(1, [{ guid: guid(1) }]) : page(0, []);
    });
    mockDetail();
    const { owner, send, pick } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('identifying'));

    // 第二次单击时规划抛错，第一次抛错后恢复正常
    let failing = true;
    const view = toolView([], '2d');
    const flaky: ToolView = {
      ...view,
      queryRendered: (area, options) => {
        if (failing) {
          failing = false;
          throw new Error('求交失败');
        }
        return view.queryRendered(area, options);
      }
    };
    expect(() => pick.handleInput?.(click(), flaky)).not.toThrow();
    expect(owner.state.value).toMatchObject({ kind: 'failed', target: null });
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(owner.state.value).toMatchObject({ kind: 'failed', target: null });

    owner.retry();
    await vi.waitFor(() => expect(kindOf(owner)).toBe('detail'));
  });

  it('加载更多进行中开始新一轮识别：晚到的一页不进入新的列表', async () => {
    const slow = gate();
    const records = Array.from({ length: 32 }, (_, index) => ({ guid: guid(index) }));
    mockIdentify(async (layerCode, pageNum) => {
      if (layerCode !== 'bgdc_czcdyd_2022') {
        return page(0, []);
      }
      if (pageNum === 2) {
        await slow.opened;
      }
      return page(32, pageNum === 1 ? records.slice(0, 30) : records.slice(30));
    });
    const { owner, send } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    const firstRound = listIdOf(owner);
    owner.loadMore();
    expect(owner.state.value).toMatchObject({ more: { kind: 'loading' } });

    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    expect(listIdOf(owner)).not.toBe(firstRound);
    expect(owner.state.value).toMatchObject({ list: { pages: { loaded: 1 } }, more: { kind: 'idle' } });
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(candidatesOf(owner)).toHaveLength(30);
    expect(owner.state.value).toMatchObject({ list: { pages: { loaded: 1 } }, more: { kind: 'idle' } });
  });

  it('没有别的定位时，后端识别出的单个要素照常定位', async () => {
    mockIdentify(layerCode => (layerCode === 'bgdc_dltb_2022' ? page(1, [{ guid: guid(1) }]) : page(0, [])));
    mockDetail();
    const { owner, send, fitBounds } = setup(12);
    send(click());

    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    expect(fitBounds).toHaveBeenCalledOnce();
  });

  it('后端识别为空、转用下面资源的渲染要素：等待期间发起的定位不被作废，晚到的结果不再移动相机（2026-10-16 评审发现）', async () => {
    const slow = gate();
    mockIdentify(async () => {
      await slow.opened;
      return page(0, []);
    });
    const { owner, send, reveal, beginCameraOperation } = setup(12);
    // 上面两个资源查后端，坑塘不能查询，用渲染要素
    send(click(), [rendered(SZY, 3)]);
    expect(kindOf(owner)).toBe('identifying');

    const later = beginCameraOperation();
    slow.open();
    await vi.waitFor(() => expect(kindOf(owner)).toBe('detail'));
    await nextTick();

    expect(later.signal.aborted).toBe(false);
    expect(reveal).not.toHaveBeenCalled();
  });

  it('后端识别为空、转用渲染要素，期间没有别的定位：用点击时开始的那次相机操作露出来', async () => {
    mockIdentify(() => page(0, []));
    const { owner, send, reveal, beginCameraOperation } = setup(12);
    send(click(), [rendered(SZY, 3)]);

    await vi.waitFor(() => expect(kindOf(owner)).toBe('detail'));
    await nextTick();

    expect(reveal).toHaveBeenCalledWith([118.1, 32.9]);
    expect(beginCameraOperation).toHaveBeenCalledOnce();
  });

  it('单击时拾取点中的位置抛错：先作废上一轮识别，显示失败，可以重试；上一轮晚到的结果不出现（2026-10-16 评审发现）', async () => {
    const slow = gate();
    mockIdentify(async layerCode => {
      await slow.opened;
      return layerCode === 'bgdc_dltb_2022' ? page(1, [{ guid: guid(1) }]) : page(0, []);
    });
    mockDetail();
    const { owner, send, pick } = setup(12);
    send(click());
    expect(kindOf(owner)).toBe('identifying');

    // 第二次单击时拾取抛错，第一次抛错后恢复正常
    let failing = true;
    const view = toolView([], '2d');
    const flaky: ToolView = {
      ...view,
      pick: point => {
        if (failing) {
          failing = false;
          throw new Error('拾取失败');
        }
        return view.pick(point);
      }
    };
    expect(() => pick.handleInput?.(click(), flaky)).not.toThrow();
    expect(owner.state.value).toMatchObject({ kind: 'failed', target: null });
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(owner.state.value).toMatchObject({ kind: 'failed', target: null });

    owner.retry();
    await vi.waitFor(() => expect(kindOf(owner)).toBe('detail'));
  });
});

// 从别处打开要素时交给拥有者的资源：同点选的构造，年份、过滤条件、目录可以和显示状态不同
function targetOf(code: string, year: number, filter: FeatureFilter = NO_FILTER, catalog = CATALOG): PickResource {
  const resource = required(catalog.resources.get(code), `测试目录里的 ${code}`);
  return { resource, year, sourceId: resourceSourceId(code), layerCode: tilesetOf(code, year), filter };
}

const PADDY_ONLY: FeatureFilter = { [CLASS_FIELD]: ['0101'] };

// open 的两种错误：资源没画在地图上；记录没有 guid、被当前条件滤掉
const notDrawn = ({ resource }: PickResource) => `${resource.name}没有画在地图上，不能打开它的要素`;
const NOT_OPENABLE = '只能打开有 guid、符合当前过滤条件的要素';

// 调用抛出的错误信息；没抛错时为 null
function thrownBy(action: () => void): string | null {
  try {
    action();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe('useFeaturePick：从别处打开（open）', () => {
  it('进入详情、不能返回，详情到了以后定位并闪烁；会话记下选中的要素；不通知页面开始识别', async () => {
    mockDetail();
    const { owner, select, fitBounds, onIdentifyStart } = setup(12);

    owner.open(targetOf('bgdc_dltb', 2022), { guid: guid(5), dlmc: '水田' });

    expect(owner.state.value).toMatchObject({
      kind: 'detail',
      back: null,
      candidate: { guid: guid(5), origin: 'server', properties: { dlmc: '水田' }, target: { sourceId: DLTB } }
    });
    await nextTick();
    expect(select).toHaveBeenLastCalledWith([{ sourceId: DLTB, featureId: guid(5) }]);
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    expect(fitBounds).toHaveBeenCalledOnce();
    expect(fitBounds).toHaveBeenCalledWith([119.28, 33.82, 119.28, 33.82], { maxZoom: 17 });
    expect(highlightColor(owner)).toBe('#ff7875');
    expect(onIdentifyStart).not.toHaveBeenCalled();
  });

  it('作废进行中的识别：晚到的结果不显示', async () => {
    const slow = gate();
    mockIdentify(async () => {
      await slow.opened;
      return page(1, [{ guid: guid(9) }]);
    });
    mockDetail();
    const { owner, send, fitBounds } = setup(12);
    send(click());
    expect(kindOf(owner)).toBe('identifying');

    owner.open(targetOf('bgdc_dltb', 2022), { guid: guid(5) });
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(selectedGuid(owner)).toBe(guid(5));
    expect(fitBounds).toHaveBeenCalledOnce();
  });

  it('作废进行中的加载更多：晚到的一页不回到列表', async () => {
    const slow = gate();
    const records = Array.from({ length: 32 }, (_, index) => ({ guid: guid(index) }));
    mockIdentify(async (layerCode, pageNum) => {
      if (layerCode !== 'bgdc_czcdyd_2022') {
        return page(0, []);
      }
      if (pageNum === 2) {
        await slow.opened;
      }
      return page(32, pageNum === 1 ? records.slice(0, 30) : records.slice(30));
    });
    mockDetail();
    const { owner, send } = setup(12);
    send(click());
    await vi.waitFor(() => expect(kindOf(owner)).toBe('candidates'));
    owner.loadMore();
    expect(owner.state.value).toMatchObject({ more: { kind: 'loading' } });

    owner.open(targetOf('bgdc_dltb', 2022), { guid: guid(40) });
    slow.open();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(owner.state.value).toMatchObject({ kind: 'detail', back: null, candidate: { guid: guid(40) } });
  });

  it('资源没画在地图上、年份或过滤条件对不上、被校验拦下，记录没有 guid、被当前条件滤掉时抛错：什么也不变，进行中的识别照常', async () => {
    const slow = gate();
    mockIdentify(async layerCode => {
      await slow.opened;
      return layerCode === 'bgdc_czcdyd_2022' ? page(1, [{ guid: guid(9) }]) : page(0, []);
    });
    mockDetail();
    const filtered = withDisplay(STATE, 'bgdc_dltb', { filter: PADDY_ONLY });
    const withoutParcels = buildCatalog(
      tree.map(category => ({ ...category, children: category.children.filter(({ code }) => code !== 'bgdc_dltb') }))
    );
    const land = targetOf('bgdc_dltb', 2022);
    const lastYear = targetOf('bgdc_czcdyd', 2021);
    const paddy = targetOf('bgdc_dltb', 2022, PADDY_ONLY);
    const valid = new Map<string, readonly string[]>();
    // 用例名、显示状态、校验结果、交给 open 的资源和记录、预期的错误
    type Case = [string, ResourceLayersState, typeof valid, PickResource, FeatureRecord, string];
    const cases: Case[] = [
      ['没加入', withDisplay(STATE, 'bgdc_dltb', { added: false }), valid, land, { guid: guid(5) }, notDrawn(land)],
      ['取消勾选', withDisplay(STATE, 'bgdc_dltb', { checked: false }), valid, land, { guid: guid(5) }, notDrawn(land)],
      ['年份和显示的不同', STATE, valid, lastYear, { guid: guid(5) }, notDrawn(lastYear)],
      ['不在目录里', { ...STATE, catalog: withoutParcels }, valid, land, { guid: guid(5) }, notDrawn(land)],
      ['被校验拦下', STATE, new Map([['bgdc_dltb', ['图层不合法']]]), land, { guid: guid(5) }, notDrawn(land)],
      ['过滤条件和显示的不同', filtered, valid, land, { guid: guid(5), dlbm: '0101' }, notDrawn(land)],
      ['记录没有 guid', STATE, valid, land, { bsm: '5', dlbm: '0101' }, NOT_OPENABLE],
      ['被当前条件滤掉', filtered, valid, paddy, { guid: guid(5), dlbm: '0103' }, NOT_OPENABLE]
    ];

    // 每个用例一个拥有者，识别进行中时打开
    const runs = cases.map(([name, state, invalid, target, record]) => {
      const { owner, send, beginCameraOperation } = setup(12, state, invalid);
      send(click());
      const before = owner.state.value;
      const started = beginCameraOperation.mock.calls.length;
      const error = thrownBy(() => owner.open(target, record));
      const outcome = {
        name,
        error,
        kind: kindOf(owner),
        kept: owner.state.value === before,
        operations: beginCameraOperation.mock.calls.length - started
      };
      return { owner, outcome };
    });
    expect(runs.map(({ outcome }) => outcome)).toStrictEqual(
      cases.map(([name, , , , , error]) => ({ name, error, kind: 'identifying', kept: true, operations: 0 }))
    );
    slow.open();

    const owners = runs.map(({ owner }) => owner);
    await vi.waitFor(() => expect(owners.map(selectedGuid)).toStrictEqual(cases.map(() => guid(9))));
  });

  it('级别低于资源的最小显示级别也能打开', async () => {
    mockDetail();
    const catalog = buildCatalog(tree, { bgdc_dltb: 15 });
    const { owner, fitBounds } = setup(10, { ...STATE, catalog });

    owner.open(targetOf('bgdc_dltb', 2022, NO_FILTER, catalog), { guid: guid(5) });

    expect(selectedGuid(owner)).toBe(guid(5));
    await vi.waitFor(() => expect(fitBounds).toHaveBeenCalledOnce());
  });

  it('再打开同一个要素照样定位', async () => {
    mockDetail();
    const { owner, fitBounds } = setup(15);
    const target = targetOf('bgdc_dltb', 2022);
    owner.open(target, { guid: guid(5) });
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    expect(fitBounds).toHaveBeenCalledOnce();

    owner.open(target, { guid: guid(5) });
    await nextTick();

    expect(fitBounds).toHaveBeenCalledTimes(2);
  });

  it('详情到之前用户发起了别的定位：不再定位', async () => {
    mockDetail();
    const { owner, fitBounds, interrupt } = setup(15);

    owner.open(targetOf('bgdc_dltb', 2022), { guid: guid(5) });
    interrupt();
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    await nextTick();

    expect(selectedGuid(owner)).toBe(guid(5));
    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('打开以后要素被过滤掉、资源取消勾选：关闭', async () => {
    mockDetail();
    const paddyOrIrrigated = { [CLASS_FIELD]: ['0101', '0102'] };
    const { owner, resources } = setup(15, withDisplay(STATE, 'bgdc_dltb', { filter: paddyOrIrrigated }));
    owner.open(targetOf('bgdc_dltb', 2022, paddyOrIrrigated), { guid: guid(5), dlbm: '0101' });

    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { filter: PADDY_ONLY });
    await nextTick();
    expect(selectedGuid(owner)).toBe(guid(5));
    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { filter: { [CLASS_FIELD]: ['0102'] } });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');

    resources.state.value = STATE;
    await nextTick();
    owner.open(targetOf('bgdc_dltb', 2022), { guid: guid(6) });
    resources.state.value = withDisplay(STATE, 'bgdc_dltb', { checked: false });
    await nextTick();
    expect(kindOf(owner)).toBe('idle');
  });
});

// selection 分组的数据
function dataOf(owner: Owner) {
  const source = owner.deriveGroup().sources.selection;
  return source?.type === 'geojson' ? source.data : undefined;
}

describe('useFeaturePick：点资源（ADR 0159）', () => {
  // 公用设施点层放在最上面
  const pointTree: ResourceTreeCategory[] = [
    { code: null, name: '测试', children: [layer('csxhjctb_gyssp', 'Point', 2025), ...(tree[0]?.children ?? [])] }
  ];
  const POINT_STATE: ResourceLayersState = {
    catalog: buildCatalog(pointTree),
    displays: new Map([['csxhjctb_gyssp', display(2025)], ...STATE.displays]),
    order: ['csxhjctb_gyssp', ...STATE.order]
  };
  const GYSSP = 'resources-csxhjctb_gyssp';
  // 屏幕上 (x, y) 处的点，每像素 0.001 度（同 toolView）
  const pointAt = (id: number, x: number, y: number, cc: string): RenderedFeature => ({
    sourceId: GYSSP,
    layerId: GYSSP,
    properties: { guid: guid(id), cc },
    geometry: { type: 'Point', coordinates: [118 + x / 1000, 33 - y / 1000] }
  });

  it('单个选中点资源的要素：按资源的形状高亮，数据带着点选时的属性', async () => {
    mockDetail();
    const { owner, send, resources } = setup(15, POINT_STATE);
    resources.pointHighlight.mockImplementation(() => STAR_HIGHLIGHT);

    send(click(), [pointAt(1, 100, 100, '080901')]);
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    const group = owner.deriveGroup();

    expect(resources.pointHighlight).toHaveBeenCalledWith('csxhjctb_gyssp');
    expect(group.layers.at(-1)).toMatchObject({
      id: 'selection-point',
      type: 'symbol',
      source: 'selection',
      layout: { 'icon-image': 'resources-shape-star' },
      paint: { 'icon-halo-color': '#f5222d' }
    });
    expect(dataOf(owner)).toMatchObject({ properties: { guid: guid(1), cc: '080901' }, geometry: POINT });
  });

  it('详情就绪后资源的状态、符号变了（拖透明度、预览颜色），selection 的数据还是同一个对象，数据源不重发', async () => {
    mockDetail();
    const { owner, send, resources } = setup(15, POINT_STATE);
    resources.pointHighlight.mockImplementation(code => {
      // 和真的拥有者一样读资源的状态
      void resources.state.value;
      return code === 'csxhjctb_gyssp' ? STAR_HIGHLIGHT : null;
    });
    send(click(), [pointAt(1, 100, 100, '080901')]);
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    const before = dataOf(owner);

    resources.state.value = withDisplay(resources.state.value, 'csxhjctb_gyssp', { opacity: 0.5 });

    expect(before).toBeDefined();
    expect(dataOf(owner)).toBe(before);
  });

  it('框选点资源：批量高亮按资源取样式，点是 symbol 图层，画在资源的瓦片上', () => {
    mockDetail();
    const { owner, send, resources } = setup(15, POINT_STATE);
    resources.pointHighlight.mockImplementation(code => (code === 'csxhjctb_gyssp' ? STAR_HIGHLIGHT : null));
    // 框是 (100, 100)～(200, 160)，点要在框里
    dragBox(send, [pointAt(1, 120, 120, '080901'), pointAt(2, 150, 130, '080901')]);

    expect(owner.deriveGroup().layers.at(-1)).toMatchObject({
      id: 'selection-batch-point',
      type: 'symbol',
      source: GYSSP,
      layout: { 'icon-image': 'resources-shape-star' },
      paint: { 'icon-halo-color': '#f5222d' }
    });
    expect(resources.pointHighlight).toHaveBeenCalledWith('csxhjctb_gyssp');
  });

  it('面、线的单个选中不读点的高亮样式', async () => {
    mockDetail();
    const { owner, send, resources } = setup(15, POINT_STATE);

    send(click(), [rendered(DLTB, 1)]);
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    owner.deriveGroup();

    expect(resources.pointHighlight).not.toHaveBeenCalled();
  });

  it('点选按画出的形状算距离：点在定位针的针头上时针排在前面；离画出的形状超过 10 像素的点不算', () => {
    const { owner, send, resources } = setup(15, POINT_STATE);
    // 080905 是 icon-size 2 的定位针，其他是 icon-size 1 的圆，描边都是 1
    const pin: PointMark = { shape: 'pin', iconSize: 2, strokeWidth: 1 };
    const circle: PointMark = { shape: 'circle', iconSize: 1, strokeWidth: 1 };
    resources.pointMark.mockImplementation(code =>
      code === 'csxhjctb_gyssp' ? properties => (properties.cc === '080905' ? pin : circle) : null
    );

    send(click(), [
      // 针尖在点击处下方 12.8 像素，针头的中心正好在点击处
      pointAt(1, 100, 112.8, '080905'),
      // 圆心在右边 7 像素：到圆的边 2 像素
      pointAt(2, 107, 100, '080901'),
      // 圆心在下方 25 像素：到圆的边 20 像素，超过容差
      pointAt(3, 100, 125, '080901')
    ]);

    expect(resources.pointMark).toHaveBeenCalledWith('csxhjctb_gyssp', 15);
    const candidates = candidatesOf(owner);
    expect(candidates.map(({ guid: id }) => id)).toStrictEqual([guid(1), guid(2)]);
    expect(candidates[0]?.distance).toBe(0);
    expect(candidates[1]?.distance).toBeCloseTo(2, 6);
  });
});

describe('useFeaturePick：三维里拉伸的面', () => {
  // 只有村级调查区画在地图上，当作三维里拉伸的面：能查详情、不做后端范围识别
  const BUILDINGS: ResourceLayersState = {
    catalog: buildCatalog([{ code: null, name: '测试', children: [layer('bgdc_cjdcq', 'Polygon', 2023)] }]),
    displays: new Map([['bgdc_cjdcq', display(2023)]]),
    order: ['bgdc_cjdcq']
  };
  const CJDCQ = 'resources-bgdc_cjdcq';
  // 拥有者给的楼高
  const CAP: ExpressionSpecification = ['to-number', ['get', 'top'], 0];

  it('点选只取最前面一个：按渲染要素的先后（深度从近到远）直接进入前面那栋的详情；拥有者不认可时照旧列出候选', () => {
    const { owner, send, resources } = setup(16, BUILDINGS);
    const front = shallowRef(true);
    resources.extrudedInScene.mockImplementation(code => front.value && code === 'bgdc_cjdcq');

    send(click(), [rendered(CJDCQ, 1), rendered(CJDCQ, 2)], '3d');

    expect(resources.extrudedInScene).toHaveBeenCalledWith('bgdc_cjdcq');
    expect(selectedGuid(owner)).toBe(guid(1));

    front.value = false;
    send(click(), [rendered(CJDCQ, 1), rendered(CJDCQ, 2)], '3d');

    expect(candidatesOf(owner).map(({ guid: id }) => id)).toStrictEqual([guid(1), guid(2)]);
  });

  it('开了地形时点在楼上先取楼：排在楼上面的面让到后面；不开时照旧取排在上面的面', () => {
    // 坑塘排在村级调查区（拉伸的面）上面，点击位置两个都有
    const STACKED: ResourceLayersState = {
      catalog: buildCatalog([
        { code: null, name: '测试', children: [layer('szy_kt', 'Polygon', 2025), layer('bgdc_cjdcq', 'Polygon', 2023)] }
      ]),
      displays: new Map([
        ['szy_kt', display(2025)],
        ['bgdc_cjdcq', display(2023)]
      ]),
      order: ['szy_kt', 'bgdc_cjdcq']
    };
    const features = [rendered('resources-szy_kt', 7), rendered(CJDCQ, 1)];
    const pickWith = (terrain: boolean) => {
      const { owner, send, resources } = setup(16, STACKED, new Map(), null, vi.fn(), undefined, undefined, terrain);
      resources.extrudedInScene.mockImplementation(code => code === 'bgdc_cjdcq');
      send(click(), features, '3d');
      return selectedGuid(owner);
    };

    expect(pickWith(true)).toBe(guid(1));
    expect(pickWith(false)).toBe(guid(7));
  });

  it('有区划时框选：楼身在框里、足迹在框的地面以外（区划里）的楼照样选中；拥有者不认可时按框和区划的交集', () => {
    const { owner, send, resources } = setup(16, BUILDINGS, new Map(), SCOPE);
    const front = shallowRef(true);
    resources.extrudedInScene.mockImplementation(code => front.value && code === 'bgdc_cjdcq');
    // 框的地面是 118.1～118.2、32.84～32.9，足迹在它南边（离相机近，楼身立进框里）
    const below = shapedAt(CJDCQ, 1, rect(118.11, 32.82, 118.12, 32.83));

    dragBox(send, [below], '3d');

    expect(selectedGuid(owner)).toBe(guid(1));

    front.value = false;
    dragBox(send, [below], '3d');

    expect(selectedGuid(owner)).toBeNull();
  });

  it('选中的楼画楼顶的顶盖（楼高来自拥有者），不画地面的填充和描边；拥有者不给楼高时（二维）照旧', async () => {
    mockDetail();
    const { owner, send, resources } = setup(16, BUILDINGS);
    const cap = shallowRef<ExpressionSpecification | null>(CAP);
    resources.extrusionCap.mockImplementation(code => (code === 'bgdc_cjdcq' ? cap.value : null));

    send(click(), [rendered(CJDCQ, 1)], '3d');
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));

    expect(owner.deriveGroup().layers).toMatchObject([
      { id: 'selection-cap', type: 'fill-extrusion', source: 'selection', paint: { 'fill-extrusion-base': CAP } }
    ]);
    expect(resources.extrusionCap).toHaveBeenCalledWith('bgdc_cjdcq');

    cap.value = null;

    expect(layerIds(owner)).toStrictEqual(['selection-fill', 'selection-line', 'selection-circle']);
  });

  it('框选的楼画楼顶的顶盖：画在资源的瓦片上、按 guid 过滤，不画地面的填充和描边', () => {
    const { owner, send, resources } = setup(16, BUILDINGS);
    resources.extrusionCap.mockImplementation(code => (code === 'bgdc_cjdcq' ? CAP : null));

    dragBox(send, [rendered(CJDCQ, 1), rendered(CJDCQ, 2)], '3d');

    expect(owner.deriveGroup().layers).toMatchObject([
      {
        id: 'selection-batch-cap',
        type: 'fill-extrusion',
        source: CJDCQ,
        'source-layer': 'bgdc_cjdcq_2023',
        filter: ['all', expect.anything(), ['match', ['get', 'guid'], [guid(1), guid(2)], true, false]]
      }
    ]);
  });

  it('线的选中、框选不读楼高', async () => {
    mockDetail();
    const { owner, send, resources } = setup(15);

    send(click(), [rendered('resources-csxhjctb_lctl', 3)]);
    await vi.waitFor(() => expect(owner.detail.value?.kind).toBe('ready'));
    owner.deriveGroup();
    dragBox(send, [rendered('resources-csxhjctb_lctl', 1), rendered('resources-csxhjctb_lctl', 2)]);
    expect(layerIds(owner)).toHaveLength(3);

    expect(resources.extrusionCap).not.toHaveBeenCalled();
  });
});

describe('加强标注（ADR 0160）', () => {
  // 地类图斑开着标注时的标注图层参数
  const LANDUSE_LABEL: LabelTarget = {
    code: 'bgdc_dltb',
    geometry: 'fill',
    source: DLTB,
    sourceLayer: 'bgdc_dltb_2022',
    filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
    minzoom: undefined,
    label: {
      field: 'dlmc',
      font: 'regular',
      size: 12,
      color: '#1F2937',
      haloColor: '#FFFFFF',
      haloWidth: 1.5,
      placement: 'center',
      minzoom: 15,
      maxzoom: 20,
      overlap: false
    },
    reach: null,
    opacity: 1
  };

  it('查询详情里正在看的要素、所在资源开着标注：加强它，不等详情到；资源关了标注、关闭详情时没有', () => {
    mockDetail();
    const { owner, send, resources } = setup();
    const labeled = shallowRef(true);
    resources.labelTarget.mockImplementation(code => (labeled.value && code === 'bgdc_dltb' ? LANDUSE_LABEL : null));

    send(click(), [rendered(DLTB, 1)]);

    expect(owner.state.value.kind).toBe('detail');
    expect(owner.labelEmphasis.value).toStrictEqual({ code: 'bgdc_dltb', guid: guid(1) });
    expect(owner.deriveLabelsGroup().layers).toMatchObject([
      {
        id: 'selection-labels-bgdc_dltb',
        source: DLTB,
        filter: ['all', LANDUSE_LABEL.filter, ['==', ['to-string', ['get', 'guid']], guid(1)]]
      }
    ]);

    labeled.value = false;
    expect(owner.labelEmphasis.value).toBeNull();
    expect(owner.deriveLabelsGroup().layers).toStrictEqual([]);

    labeled.value = true;
    owner.close();
    expect(owner.labelEmphasis.value).toBeNull();
  });

  it('点在开着标注的资源的文字上：选中文字的要素，面板里排在上面的资源不再先命中', () => {
    mockDetail();
    const { owner, send, resources } = setup();
    resources.labelTarget.mockImplementation(code => (code === 'bgdc_dltb' ? LANDUSE_LABEL : null));
    const label: RenderedFeature = { ...rendered(DLTB, 2), layerId: 'resource-labels-bgdc_dltb' };

    send(click(), [rendered(CZCDYD, 1), label]);

    const current = owner.state.value;
    const chosen = current.kind === 'detail' ? [current.candidate.target.resource.code, current.candidate.guid] : [];
    expect(chosen).toStrictEqual(['bgdc_dltb', guid(2)]);
  });

  it('框选的列表不加强标注', () => {
    const { owner, send, resources } = setup();
    resources.labelTarget.mockImplementation(() => ({ ...LANDUSE_LABEL, code: 'szy_kt', source: SZY }));

    dragBox(send, [rendered(SZY, 1), rendered(SZY, 2)]);

    expect(owner.state.value.kind).toBe('candidates');
    expect(owner.labelEmphasis.value).toBeNull();
    expect(owner.deriveLabelsGroup().layers).toStrictEqual([]);
  });
});
