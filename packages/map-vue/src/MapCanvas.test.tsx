import type {
  CameraEventData,
  CameraState,
  GestureHandlerLike,
  MapLibreMapOptions,
  MapLike,
  MapMouseEventLike,
  MapMouseEventType,
  MapMoveEventLike,
  MapSession,
  MapTerrain,
  MapTool,
  MouseSchemes,
  PickResult,
  MapSubscription,
  RenderedFeatureLike,
  SourceDataEventLike,
  StyleGroup
} from '@mx/map-core';
import { MapLibreView } from '@mx/map-core';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, inject, KeepAlive, nextTick, provide, type Ref, ref, type ShallowRef } from 'vue';
import { INTERNAL_MAP_CONTEXT, type MapContext } from './context';
import { MapCanvas } from './MapCanvas';
import { type MapHandle, provideMap } from './provide-map';
import {
  MAP_MOUSE_SCHEMES,
  MAP_RUNTIME_PRELOAD,
  MAP_SCENE_ENGINE,
  MAP_TERRAIN,
  MAPLIBRE_ENGINE,
  type SceneEngine
} from './runtime';
import { useMap, useMapOverlay } from './use-map';

type Projection = Parameters<MapLike['setProjection']>[0];

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };
const JIANGSU: readonly [number, number, number, number] = [116.3, 30.7, 121.9, 35.2];

const BASEMAP: StyleGroup = {
  sources: {},
  layers: [{ id: 'basemap-background', type: 'background', paint: { 'background-color': '#eef2f7' } }]
};

interface FakeEvent {
  readonly error?: Error;
  readonly originalEvent?: unknown;
  readonly cause?: unknown;
  readonly point?: { readonly x: number; readonly y: number };
}

// 只模拟视图用到的行为：相机方法立即到位并同步触发 move；像 MapLibre 一样给容器加 class
// 手势开关只需要满足类型，这里的测试不关心它们
function fakeGesture(): GestureHandlerLike {
  let enabled = true;
  return {
    isEnabled: () => enabled,
    enable: () => void (enabled = true),
    disable: () => void (enabled = false)
  };
}

class FakeMap implements MapLike {
  readonly flyToCalls: unknown[] = [];
  readonly fitBoundsCalls: unknown[] = [];
  readonly #listeners = new Map<string, Set<(event: FakeEvent) => void>>();
  camera: { lng: number; lat: number; zoom: number; bearing: number; pitch: number };
  removed = false;
  onRemove: (() => void) | undefined;

  constructor(readonly options: MapLibreMapOptions) {
    const [lng, lat] = options.center as [number, number];
    this.camera = { lng, lat, zoom: options.zoom ?? 0, bearing: options.bearing ?? 0, pitch: options.pitch ?? 0 };
    (options.container as HTMLElement).classList.add('maplibregl-map');
  }

  addSource(): void {}
  removeSource(): void {}
  getSource(): unknown {
    return undefined;
  }
  addLayer(): void {}
  removeLayer(): void {}
  setPaintProperty(): void {}
  setLayoutProperty(): void {}
  setFilter(): void {}
  setLayerZoomRange(): void {}
  addImage(): void {}
  updateImage(): void {}
  removeImage(): void {}
  setStyle(): void {}

  on(type: 'style.load', listener: () => void): MapSubscription;
  on(type: 'error', listener: (event: { readonly error: Error }) => void): MapSubscription;
  on(type: 'dataloading' | 'sourcedata' | 'dataabort', listener: (event: SourceDataEventLike) => void): MapSubscription;
  on(type: 'move', listener: (event: MapMoveEventLike) => void): MapSubscription;
  on(type: 'movestart', listener: (event: MapMoveEventLike) => void): MapSubscription;
  on(type: 'moveend', listener: (event: MapMoveEventLike) => void): MapSubscription;
  on(type: 'resize', listener: () => void): MapSubscription;
  on(type: 'idle', listener: () => void): MapSubscription;
  on(type: MapMouseEventType, listener: (event: MapMouseEventLike) => void): MapSubscription;
  on(type: 'render' | 'webglcontextlost' | 'webglcontextrestored', listener: () => void): MapSubscription;
  on(type: string, listener: (event: never) => void): MapSubscription {
    const callback = listener as (event: FakeEvent) => void;
    const listeners = this.#listeners.get(type) ?? new Set();
    this.#listeners.set(type, listeners.add(callback));
    return { unsubscribe: () => listeners.delete(callback) };
  }

  fire(type: string, event: FakeEvent = {}): void {
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event);
    }
  }

  resizes = 0;
  resize(): void {
    this.resizes++;
  }

  getCenter() {
    return { lng: this.camera.lng, lat: this.camera.lat };
  }
  getZoom(): number {
    return this.camera.zoom;
  }
  getBearing(): number {
    return this.camera.bearing;
  }
  getPitch(): number {
    return this.camera.pitch;
  }

  jumpTo(camera: { center: [number, number]; zoom: number }, eventData: CameraEventData): void {
    this.moveTo(camera.center, camera.zoom, eventData);
  }

  easeTo(): void {}

  cameraForBounds(): undefined {
    return undefined;
  }

  flyTo(camera: { center?: [number, number]; zoom?: number }, eventData: CameraEventData): void {
    this.flyToCalls.push(camera);
    this.moveTo(camera.center ?? [this.camera.lng, this.camera.lat], camera.zoom ?? this.camera.zoom, eventData);
  }

  // 和拾取、投影一样每 100 像素 1 度
  panBy([x, y]: [number, number], _options: unknown, eventData: CameraEventData): void {
    this.moveTo([this.camera.lng + x / 100, this.camera.lat - y / 100], this.camera.zoom, eventData);
  }

  fitBounds(bounds: [number, number, number, number], options: unknown, eventData: CameraEventData): void {
    this.fitBoundsCalls.push(options);
    const [west, south, east, north] = bounds;
    this.moveTo([(west + east) / 2, (south + north) / 2], this.camera.zoom, eventData);
  }

  // 拾取、投影用固定换算：画布左上角 (0, 0) 是 (118, 33)，每 100 像素 1 度
  unproject([x, y]: [number, number]) {
    return { lng: 118 + x / 100, lat: 33 - y / 100 };
  }
  queryRenderedFeatures(): RenderedFeatureLike[] {
    return [];
  }
  project([lng, lat]: [number, number]) {
    return { x: (lng - 118) * 100, y: (33 - lat) * 100 };
  }
  readonly canvas = document.createElement('canvas');
  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }
  readonly canvasContainer = document.createElement('div');
  getCanvasContainer(): HTMLElement {
    return this.canvasContainer;
  }
  readonly dragPan = fakeGesture();
  readonly doubleClickZoom = fakeGesture();
  readonly boxZoom = fakeGesture();
  readonly scrollZoom = { ...fakeGesture(), setWheelZoomRate: () => undefined, setZoomRate: () => undefined };
  // 漫游接管地图时才用到（ADR 0147 第 4 节），这里的测试不漫游
  readonly dragRotate = fakeGesture();
  readonly keyboard = fakeGesture();
  readonly touchZoomRotate = fakeGesture();
  readonly touchPitch = fakeGesture();
  maxZoom = 22;
  getMaxZoom(): number {
    return this.maxZoom;
  }
  setMaxZoom(maxZoom: number): void {
    this.maxZoom = maxZoom;
  }
  getVerticalFieldOfView(): number {
    return 36.87;
  }
  setVerticalFieldOfView(): void {}
  getCenterClampedToGround(): boolean {
    return true;
  }
  setCenterClampedToGround(): void {}
  getCenterElevation(): number {
    return 0;
  }
  terrain: ReturnType<MapLike['getTerrain']> = null;
  getTerrain(): ReturnType<MapLike['getTerrain']> {
    return this.terrain;
  }
  setTerrain(terrain: ReturnType<MapLike['getTerrain']>): void {
    this.terrain = terrain;
  }

  getLayer(): unknown {
    return undefined;
  }
  moveLayer(): void {}
  getLayersOrder(): string[] {
    return [];
  }
  triggerRepaint(): void {}
  redraw(): void {}
  getPixelRatio(): number {
    return 1;
  }
  setPixelRatio(): void {}
  projection: Projection | undefined;
  getProjection(): Projection | undefined {
    return this.projection;
  }
  setProjection(projection: Projection): void {
    this.projection = projection;
  }
  maxPitch = 60;
  getMaxPitch(): number {
    return this.maxPitch;
  }
  setMaxPitch(maxPitch: number): void {
    this.maxPitch = maxPitch;
  }
  readonly _camera = {
    transform: {
      getCameraAltitude: () => 1000,
      getCameraLngLat: () => ({ lng: this.camera.lng, lat: this.camera.lat }),
      isPointOnMapSurface: () => true,
      isLocationOccluded: () => false
    }
  };
  remove(): void {
    this.onRemove?.();
    this.removed = true;
  }

  /** 模拟用户拖动：带原始的 DOM 事件 */
  drag(lng: number, lat: number): void {
    this.moveTo([lng, lat], this.camera.zoom, { originalEvent: new MouseEvent('mousemove') });
  }

  moveTo([lng, lat]: [number, number], zoom: number, event: FakeEvent): void {
    this.camera = { ...this.camera, lng, lat, zoom };
    this.fire('move', event);
  }
}

// 创建假地图并记下来，测试里按顺序取用
function createFakeMap(maps: FakeMap[]): (options: MapLibreMapOptions) => FakeMap {
  return options => {
    const map = new FakeMap(options);
    maps.push(map);
    return map;
  };
}

// 立即可知的结果：还没结束的 Promise 得到 'pending'，测试因断言失败而不是超时
async function settled(promise: Promise<unknown>): Promise<unknown> {
  return Promise.race([
    promise.then(
      value => ({ resolved: value }),
      (error: unknown) => ({ rejected: error })
    ),
    new Promise(resolve => setTimeout(() => resolve('pending'), 0))
  ]);
}

/** 页面：provideMap 并绑定底图，渲染画布和一个读 useMap 的子组件 */
function setup(
  options: {
    showCanvas?: boolean;
    onChildSetup?: (context: MapContext) => void;
    tools?: Readonly<Record<string, MapTool>>;
  } = {}
) {
  const showCanvas = ref(options.showCanvas ?? true);
  const paused = ref(false);
  const maps: FakeMap[] = [];
  const errors: unknown[] = [];
  const observed: { context?: MapContext; session?: MapSession<string> } = {};

  const Child = defineComponent(() => {
    observed.context = useMap();
    observed.session = inject(INTERNAL_MAP_CONTEXT)?.session;
    options.onChildSetup?.(observed.context);
    return () => null;
  });

  const createMap = createFakeMap(maps);

  const Page = defineComponent(() => {
    const map = provideMap({ groups: ['basemap'], camera: CAMERA, onError: error => errors.push(error) });
    map.bindStyle({ basemap: () => BASEMAP });
    if (options.tools) {
      map.registerTools(options.tools);
    }
    return () => (
      <div>
        {showCanvas.value && <MapCanvas class={['page-map', paused.value && 'is-paused']} createMap={createMap} />}
        <Child />
      </div>
    );
  });

  const wrapper = mount(Page);
  const { context, session } = observed;
  if (!context || !session) {
    throw new Error('子组件没有拿到上下文');
  }
  return { wrapper, showCanvas, paused, maps, errors, context, session };
}

// 页面放在 KeepAlive 里，shown 为 false 时停用（缓存），为 true 时激活
function setupCached(createMap: (options: MapLibreMapOptions) => FakeMap) {
  const shown = ref(true);
  let handle: MapHandle<'basemap'> | undefined;
  const Page = defineComponent({
    name: 'CachedMapPage',
    setup() {
      handle = provideMap({ groups: ['basemap'], camera: CAMERA, onError: () => undefined });
      handle.bindStyle({ basemap: () => BASEMAP });
      return () => <MapCanvas createMap={createMap} />;
    }
  });
  mount(defineComponent(() => () => <KeepAlive>{shown.value ? <Page /> : null}</KeepAlive>));
  if (!handle) {
    throw new Error('没有挂载');
  }
  return { shown, handle };
}

// 加载三维模块的次数由用例控制：fail 为真时下载失败
function maplibrePage(
  options: {
    fail?: boolean;
    preload?: (load: () => Promise<unknown>) => void;
    sceneMaxZoom?: number;
    mouse?: MouseSchemes;
    terrain?: MapTerrain;
    terrainOn?: Ref<boolean>;
    deferPreload?: Ref<boolean>;
  } = {}
) {
  const maps: FakeMap[] = [];
  const loads = { count: 0, fail: options.fail ?? false };
  const engine: SceneEngine = {
    capabilities: MAPLIBRE_ENGINE.capabilities,
    loadRenderer: () => {
      loads.count++;
      return loads.fail ? Promise.reject(new Error('三维模块下载失败')) : new Promise(() => undefined);
    }
  };
  let map: MapHandle<'basemap'> | undefined;
  const Page = defineComponent(() => {
    map = provideMap({ groups: ['basemap'], camera: CAMERA, onError: () => undefined });
    return () => (
      <MapCanvas
        createMap={createFakeMap(maps)}
        sceneMaxZoom={options.sceneMaxZoom}
        terrain={options.terrainOn?.value ?? true}
        deferPreload={options.deferPreload?.value ?? false}
      />
    );
  });
  // 引擎和预加载像 app 一样由页面外面的一层提供：provideMap 从上层取三维引擎的能力
  const wrapper = mount(
    defineComponent(() => {
      provide(MAP_SCENE_ENGINE, engine);
      if (options.preload) {
        provide(MAP_RUNTIME_PRELOAD, options.preload);
      }
      if (options.mouse) {
        provide(MAP_MOUSE_SCHEMES, options.mouse);
      }
      if (options.terrain) {
        provide(MAP_TERRAIN, options.terrain);
      }
      return () => <Page />;
    })
  );
  const handle = map;
  if (!handle) {
    throw new Error('没有创建地图句柄');
  }
  return { maps, loads, engine, map: handle, wrapper };
}

describe('MapCanvas', () => {
  it('挂载后用会话的完整快照创建视图；外层接收页面的 class，MapLibre 加在内层容器上的 class 不会被冲掉', async () => {
    const { wrapper, maps, paused } = setup();

    expect(maps).toHaveLength(1);
    const style = maps[0]?.options.style as { layers: { id: string }[] };
    expect(style.layers.map(({ id }) => id)).toEqual(['basemap-background']);

    const root = wrapper.find('.page-map');
    const container = maps[0]?.options.container as HTMLElement;
    expect(root.element.firstElementChild).toBe(container);
    expect(root.classes().some(name => name.includes('_root_'))).toBe(true);

    paused.value = true;
    await nextTick();

    expect(root.classes()).toContain('is-paused');
    expect(container.classList.contains('maplibregl-map')).toBe(true);
  });

  it('视图状态：画布挂载前是 idle，创建后 initializing，加载完成后 ready；画布卸载后回到 idle；视图入口只在 ready 时有值', async () => {
    const atChildSetup: unknown[] = [];
    const { context, maps, showCanvas } = setup({
      onChildSetup: map => atChildSetup.push(map.viewState.value, map.view.value)
    });

    expect(atChildSetup).toEqual(['idle', null]);
    expect(context.viewState.value).toBe('initializing');
    expect(context.view.value).toBeNull();

    maps[0]?.fire('style.load');
    expect(context.viewState.value).toBe('ready');
    expect(context.view.value).not.toBeNull();

    showCanvas.value = false;
    await nextTick();

    expect(context.viewState.value).toBe('idle');
    expect(context.view.value).toBeNull();
    expect(maps[0]?.removed).toBe(true);
  });

  it('视图的受限入口：冻结，只有 kind、pick、project、queryRendered、三维的读数和截图，转发给视图；移动相机通过相机操作', () => {
    const { context, maps, session } = setup();
    maps[0]?.fire('style.load');
    const viewport = context.view.value;
    if (!viewport) {
      throw new Error('没有视图');
    }

    expect(Object.isFrozen(viewport)).toBe(true);
    const keys = ['eyeHeight', 'heading', 'kind', 'pick', 'project', 'queryRendered', 'snapshot'];
    expect(Object.keys(viewport).toSorted()).toEqual(keys);
    expect(Symbol.dispose in viewport).toBe(false);

    context.runCameraOperation(camera => camera.flyTo({ center: [120.6, 31.3] }));

    expect(maps[0]?.flyToCalls).toHaveLength(1);
    expect(session.camera.current.center).toEqual([120.6, 31.3]);
    // 假地图的换算：画布左上角是 (118, 33)，每 100 像素 1 度
    expect(viewport.pick({ x: 100, y: 200 })).toStrictEqual({ kind: 'hit', surface: 'map', lngLat: [119, 31] });
    expect(viewport.project([119, 31])).toStrictEqual({ x: 100, y: 200 });
    expect(viewport.queryRendered({ x: 100, y: 200 }, { sources: ['missing'] })).toStrictEqual([]);
    // 二维视图没有视点高度、朝向这两项能力（ADR 0080 第 6 节、ADR 0086）
    expect(viewport.eyeHeight()).toBeNull();
    expect(viewport.heading()).toBeNull();
  });

  it('只读：给 view、viewState、相机引用赋值不生效', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let camera: Readonly<ShallowRef<CameraState>> | undefined;
      const { context } = setup({ onChildSetup: map => (camera = map.useCamera()) });
      const viewport = context.view.value;

      // @ts-expect-error 只读
      context.view.value = null;
      // @ts-expect-error 只读
      context.viewState.value = 'ready';
      if (camera) {
        // @ts-expect-error 只读
        camera.value = { ...CAMERA, zoom: 12 };
      }

      expect(context.view.value).toBe(viewport);
      expect(context.viewState.value).toBe('initializing');
      expect(camera?.value.zoom).toBe(CAMERA.zoom);
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      warn.mockRestore();
    }
  });

  it('whenReady：画布还没挂载时就开始等，加载完成后结束', async () => {
    let early: Promise<void> | undefined;
    const { maps } = setup({
      onChildSetup: map => {
        early = map.whenReady();
      }
    });
    if (!early) {
      throw new Error('没有开始等待');
    }

    expect(await settled(early)).toBe('pending');

    maps[0]?.fire('style.load');

    expect(await settled(early)).toEqual({ resolved: undefined });
  });

  it('whenReady：signal 中止时以它的原因结束；视图失败时以失败的原因结束', async () => {
    const { context, maps } = setup();
    const controller = new AbortController();
    const timeout = new DOMException('等待超时', 'TimeoutError');
    const aborted = context.whenReady(controller.signal);
    const failed = context.whenReady();

    controller.abort(timeout);
    maps[0]?.fire('error', { error: new Error('整份样式没有通过校验') });

    expect(await settled(aborted)).toEqual({ rejected: timeout });
    expect(context.viewState.value).toBe('failed');
    expect(await settled(failed)).toEqual({ rejected: new Error('整份样式没有通过校验') });
  });

  it('whenReady：等待中视图被释放、或者上下文被释放时以 AbortError 结束', async () => {
    const withCanvas = setup();
    const waitingForLoad = withCanvas.context.whenReady();
    const withoutCanvas = setup({ showCanvas: false });
    const caller = new AbortController();
    const removeListener = vi.spyOn(caller.signal, 'removeEventListener');
    const waitingForView = withoutCanvas.context.whenReady(caller.signal);

    withCanvas.wrapper.unmount();
    withoutCanvas.wrapper.unmount();

    const results = [await settled(waitingForLoad), await settled(waitingForView)];
    expect(results.map(result => (result as { rejected?: DOMException }).rejected?.name)).toEqual([
      'AbortError',
      'AbortError'
    ]);
    // 因上下文释放而结束时，调用方 signal 上的监听也要移除
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('useCamera：拖动地图时更新，调用方卸载后不再更新；不在作用域里调用时抛错', async () => {
    const showProbe = ref(true);
    let camera: Readonly<ShallowRef<CameraState>> | undefined;
    const Probe = defineComponent(() => {
      camera = useMap().useCamera();
      return () => null;
    });
    let mapHandle: MapContext | undefined;
    const maps: FakeMap[] = [];
    mount(
      defineComponent(() => {
        mapHandle = provideMap({ groups: ['basemap'], camera: CAMERA });
        return () => (
          <div>
            <MapCanvas createMap={createFakeMap(maps)} />
            {showProbe.value && <Probe />}
          </div>
        );
      })
    );
    maps[0]?.fire('style.load');

    maps[0]?.drag(120.6, 31.3);
    expect(camera?.value.center).toEqual([120.6, 31.3]);

    showProbe.value = false;
    await nextTick();
    maps[0]?.drag(118.8, 32.05);

    expect(camera?.value.center).toEqual([120.6, 31.3]);
    expect(() => mapHandle?.useCamera()).toThrow('useCamera 只能在组件的 setup 或 effectScope 中调用');
  });

  it('卸载时先释放视图（地图 remove 时会话还在），后释放会话', () => {
    const { wrapper, maps, session } = setup();
    let sessionAliveAtRemove: boolean | undefined;
    const map = maps[0];
    if (map) {
      map.onRemove = () => {
        try {
          session.style.on('change', () => undefined)();
          sessionAliveAtRemove = true;
        } catch {
          sessionAliveAtRemove = false;
        }
      };
    }

    wrapper.unmount();

    expect(sessionAliveAtRemove).toBe(true);
    expect(() => session.style.on('change', () => undefined)).toThrow('StyleModel 已释放');
  });

  it('视图运行中的错误交给 provideMap 的 onError', () => {
    const { maps, errors } = setup();
    maps[0]?.fire('style.load');
    const tileError = new Error('瓦片 404');

    maps[0]?.fire('error', { error: tileError });

    expect(errors).toEqual([tileError]);
  });

  it('必须放在 provideMap 的组件里；一个上下文只能有一个二维画布，多出来的视图会被释放', () => {
    // setup 抛错后 Vue 会提示组件没有渲染函数，这里不关心
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(() => mount(MapCanvas)).toThrow('MapCanvas 必须放在调用了 provideMap 的组件里面');
    } finally {
      warn.mockRestore();
    }

    const maps: FakeMap[] = [];
    const createMap = createFakeMap(maps);
    const TwoCanvases = defineComponent(() => {
      provideMap({ groups: ['basemap'], camera: CAMERA });
      return () => (
        <div>
          <MapCanvas createMap={createMap} />
          <MapCanvas createMap={createMap} />
        </div>
      );
    });

    expect(() => mount(TwoCanvases)).toThrow('一个地图上下文的每种视图只能有一个画布：2d');
    expect(maps.map(map => map.removed)).toEqual([false, true]);
  });

  it('悬浮元素登记后，相机控制的 fitBounds、flyTo 避开它；明确传入时以传入的为准；元素卸载后不再避开', async () => {
    const showPanel = ref(true);
    const Panel = defineComponent(() => {
      const element = ref<HTMLElement>();
      useMapOverlay(element, 'left');
      return () => <aside ref={element} />;
    });
    const maps: FakeMap[] = [];
    let handle: MapHandle<'basemap'> | undefined;
    // 量尺寸时只算在文档里的元素
    const host = document.body.appendChild(document.createElement('div'));
    try {
      mount(
        defineComponent(() => {
          handle = provideMap({ groups: ['basemap'], camera: CAMERA });
          return () => (
            <div>
              <MapCanvas createMap={createFakeMap(maps)} />
              {showPanel.value && <Panel />}
            </div>
          );
        }),
        { attachTo: host }
      );
      const map = maps[0];
      const panel = host.querySelector('aside');
      if (!map || !panel || !handle) {
        throw new Error('没有挂载');
      }
      // jsdom 不做布局，矩形由测试给出
      vi.spyOn(map.options.container as HTMLElement, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 0, width: 1440, height: 620 })
      );
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 16, y: 16, width: 320, height: 588 })
      );
      map.fire('style.load');

      handle.runCameraOperation(camera => camera.fitBounds(JIANGSU));
      expect(map.fitBoundsCalls.at(-1)).toEqual({ padding: { top: 16, right: 16, bottom: 16, left: 352 } });
      expect(handle.overlayPadding().left).toBe(352);
      // 左边留 352、右边 16：目标放在画布中心往右 168 的地方
      handle.runCameraOperation(camera => camera.flyTo({ center: [120.6, 31.3] }));
      expect(map.flyToCalls.at(-1)).toEqual({ center: [120.6, 31.3], offset: [168, 0] });
      handle.runCameraOperation(camera => camera.flyTo({ center: [120.6, 31.3] }, { padding: 0 }));
      expect(map.flyToCalls.at(-1)).toEqual({ center: [120.6, 31.3], offset: [0, 0] });

      showPanel.value = false;
      await nextTick();
      handle.runCameraOperation(camera => {
        camera.fitBounds(JIANGSU);
        camera.flyTo({ center: [120.6, 31.3] });
      });

      expect(map.fitBoundsCalls.at(-1)).toEqual({ padding: { top: 16, right: 16, bottom: 16, left: 16 } });
      expect(map.flyToCalls.at(-1)).toEqual({ center: [120.6, 31.3], offset: [0, 0] });
    } finally {
      host.remove();
    }
  });

  it('登记的作用域销毁时注销：元素还在文档里也不再避开', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    // 由外部管理的元素：登记它的组件卸载后，元素仍然在文档里
    const external = host.appendChild(document.createElement('aside'));
    vi.spyOn(external, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 1104, y: 16, width: 320, height: 588 })
    );
    const registered = ref(true);
    const Registrar = defineComponent(() => {
      useMapOverlay(ref(external), 'right');
      return () => null;
    });
    const maps: FakeMap[] = [];
    let handle: MapHandle<'basemap'> | undefined;
    try {
      mount(
        defineComponent(() => {
          handle = provideMap({ groups: ['basemap'], camera: CAMERA });
          return () => (
            <div>
              <MapCanvas createMap={createFakeMap(maps)} />
              {registered.value && <Registrar />}
            </div>
          );
        }),
        { attachTo: host }
      );
      vi.spyOn(maps[0]?.options.container as HTMLElement, 'getBoundingClientRect').mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 0, width: 1440, height: 620 })
      );
      expect(handle?.overlayPadding().right).toBe(352);

      registered.value = false;
      await nextTick();

      expect(external.isConnected).toBe(true);
      expect(handle?.overlayPadding().right).toBe(16);
    } finally {
      host.remove();
    }
  });

  it('失败原因：样式失败时是 style，出现新版本重新加载后清空；样式失败时 retry 不重建', async () => {
    const { context, maps, session } = setup();
    const invalid = new Error('layers[0].paint.line-width: number expected');

    maps[0]?.fire('error', { error: invalid });
    expect(context.viewState.value).toBe('failed');
    expect(context.failure.value).toEqual({ kind: 'style', error: invalid });

    context.retry();
    await nextTick();
    expect(maps).toHaveLength(1);

    session.style.setGroup('basemap', { sources: {}, layers: [] });
    await nextTick();
    expect(context.viewState.value).toBe('initializing');
    expect(context.failure.value).toBeNull();
  });

  it('引擎失败后 retry：在同一个容器里重新创建视图；没有失败时 retry 什么也不做', async () => {
    let attempts = 0;
    const maps: FakeMap[] = [];
    const createMap = (options: MapLibreMapOptions) => {
      attempts++;
      if (attempts === 1) {
        throw new Error('创建地图失败');
      }
      const map = new FakeMap(options);
      maps.push(map);
      return map;
    };
    let handle: MapHandle<'basemap'> | undefined;
    const wrapper = mount(
      defineComponent(() => {
        handle = provideMap({ groups: ['basemap'], camera: CAMERA, onError: () => undefined });
        return () => <MapCanvas createMap={createMap} />;
      })
    );
    if (!handle) {
      throw new Error('没有挂载');
    }
    const container = wrapper.find('[class*="_container_"]').element;
    expect(handle.failure.value).toEqual({ kind: 'engine', cause: 'unknown', error: new Error('创建地图失败') });

    // 重建时要先释放旧视图，否则挂上新视图会抛错
    handle.retry();
    await expect(nextTick()).resolves.toBeUndefined();

    expect(attempts).toBe(2);
    expect(maps[0]?.options.container).toBe(container);
    expect(handle.viewState.value).toBe('initializing');
    expect(handle.failure.value).toBeNull();

    maps[0]?.fire('style.load');
    handle.retry();
    await nextTick();
    expect(attempts).toBe(2);
    expect(handle.viewState.value).toBe('ready');
  });

  describe('所在页面被 KeepAlive 缓存（ADR 0063）', () => {
    it('停用时暂停视图，激活时恢复并先调整尺寸；视图不重建，停用期间的定位等激活后再执行', async () => {
      const maps: FakeMap[] = [];
      const { shown, handle } = setupCached(createFakeMap(maps));
      maps[0]?.fire('style.load');
      expect(handle.viewState.value).toBe('ready');

      shown.value = false;
      await nextTick();
      expect(handle.viewState.value).toBe('paused');
      expect(handle.view.value).toBeNull();
      handle.runCameraOperation(camera => camera.flyTo({ center: [118.8, 32.05], zoom: 10 }));
      expect(maps[0]?.flyToCalls).toStrictEqual([]);
      const resizesBefore = maps[0]?.resizes ?? 0;

      shown.value = true;
      await nextTick();
      expect(maps).toHaveLength(1);
      expect(maps[0]?.resizes).toBe(resizesBefore + 1);
      expect(handle.viewState.value).toBe('ready');
      expect(maps[0]?.flyToCalls).toMatchObject([{ center: [118.8, 32.05], zoom: 10 }]);
    });

    it('第一次挂载时的激活不恢复视图：没有暂停过', () => {
      const maps: FakeMap[] = [];
      setupCached(createFakeMap(maps));

      expect(maps[0]?.resizes).toBe(0);
    });

    it('停用期间引擎失败后重试：新视图以暂停状态创建，激活时恢复', async () => {
      let attempts = 0;
      const maps: FakeMap[] = [];
      const { shown, handle } = setupCached(options => {
        attempts++;
        if (attempts === 1) {
          throw new Error('创建地图失败');
        }
        const map = new FakeMap(options);
        maps.push(map);
        return map;
      });
      shown.value = false;
      await nextTick();

      handle.retry();
      await nextTick();
      maps[0]?.fire('style.load');
      expect(handle.viewState.value).toBe('paused');
      shown.value = true;
      await nextTick();

      expect(handle.viewState.value).toBe('ready');
    });
  });

  it('useMapOverlay 必须放在 provideMap 的组件里', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const Orphan = defineComponent(() => {
        useMapOverlay(ref<HTMLElement>(), 'left');
        return () => null;
      });
      expect(() => mount(Orphan)).toThrow('useMapOverlay 必须放在调用了 provideMap 的组件里面');
    } finally {
      warn.mockRestore();
    }
  });

  it('释放视图出错、报告器也抛错时，画布照常卸载，会话照常释放', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dispose = vi.spyOn(MapLibreView.prototype, Symbol.dispose).mockImplementation(() => {
      throw new Error('释放视图失败');
    });
    try {
      let session: MapSession<string> | undefined;
      const Probe = defineComponent(() => {
        session = inject(INTERNAL_MAP_CONTEXT)?.session;
        return () => null;
      });
      const maps: FakeMap[] = [];
      const wrapper = mount(
        defineComponent(() => {
          provideMap({
            groups: ['basemap'],
            camera: CAMERA,
            onError: () => {
              throw new Error('报告器出错');
            }
          });
          return () => (
            <div>
              <MapCanvas createMap={createFakeMap(maps)} />
              <Probe />
            </div>
          );
        })
      );

      expect(() => wrapper.unmount()).not.toThrow();
      expect(() => session?.style.on('change', () => undefined)).toThrow('StyleModel 已释放');
    } finally {
      dispose.mockRestore();
      consoleError.mockRestore();
    }
  });
  describe('交互工具（ADR 0034）', () => {
    it('页面登记的工具通过上下文激活、退出；activeTool 随之变化', () => {
      const { context } = setup({ tools: { measure: { persistent: false }, pick: { persistent: true } } });
      expect(context.activeTool.value).toBe('browse');

      context.activateTool('pick');
      context.activateTool('measure');
      expect(context.activeTool.value).toBe('measure');

      context.releaseTool('measure');
      expect(context.activeTool.value).toBe('pick');
      expect(() => context.activateTool('area')).toThrow('未登记的工具：area');
    });

    it('activeTool 只读：赋值不生效', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const { context } = setup();

        // @ts-expect-error 只读
        context.activeTool.value = 'measure';

        expect(context.activeTool.value).toBe('browse');
        expect(warn).toHaveBeenCalledOnce();
      } finally {
        warn.mockRestore();
      }
    });

    it('地图上的点击经视图交给当前工具，工具用拾取得到经纬度', () => {
      const picked: PickResult[] = [];
      const { context, maps } = setup({
        tools: {
          probe: {
            persistent: false,
            handleInput: (event, view) => {
              if (event.type === 'click') {
                picked.push(view.pick(event.point));
              }
            }
          }
        }
      });
      maps[0]?.fire('style.load');
      context.activateTool('probe');

      maps[0]?.fire('click', { point: { x: 100, y: 200 }, originalEvent: new MouseEvent('click') });

      expect(picked).toStrictEqual([{ kind: 'hit', surface: 'map', lngLat: [119, 31] }]);
    });
  });

  describe('同一个视图担任三维（ADR 0147 第 2 节）', () => {
    it('同一个视图担任三维：切到三维不重建、不隐藏，第一次切到三维时加载三维模块', async () => {
      const { maps, loads, map, wrapper } = maplibrePage();
      maps[0]?.fire('style.load');
      await nextTick();
      expect(loads.count).toBe(0);

      map.setDimension('3d');
      await nextTick();

      expect(maps).toHaveLength(1);
      expect(loads.count).toBe(1);
      expect(map.viewState.value).toBe('initializing');
      expect(wrapper.get('[data-map-view-state]').attributes('style')).toBeUndefined();
      expect(map.sceneCapabilities).toStrictEqual({ styleLayers: true, identify: true, splats: true });
    });

    it('鼠标操作方式按 app 注入的（ADR 0168）：三维用 Cesium 式时切到三维关掉 MapLibre 的旋转手势，切回二维打开', async () => {
      const { maps, map } = maplibrePage({ mouse: { '2d': 'maplibre', '3d': 'cesium' } });
      maps[0]?.fire('style.load');
      await nextTick();
      expect(maps[0]?.dragRotate.isEnabled()).toBe(true);

      map.setDimension('3d');
      expect(maps[0]?.dragRotate.isEnabled()).toBe(false);
      map.setDimension('2d');
      expect(maps[0]?.dragRotate.isEnabled()).toBe(true);
    });

    it('地形按 app 注入的（ADR 0170）：切到三维时打开，切回二维关掉；没有注入时不开', async () => {
      const terrain: MapTerrain = {
        source: { type: 'raster-dem', tiles: ['test-terrain://{z}/{x}/{y}'], encoding: 'terrarium' },
        heightAt: async () => 0
      };
      const { maps, map } = maplibrePage({ terrain });
      maps[0]?.fire('style.load');
      await nextTick();
      expect(maps[0]?.terrain).toBeNull();

      map.setDimension('3d');
      expect(maps[0]?.terrain).toMatchObject({ exaggeration: 1 });
      map.setDimension('2d');
      expect(maps[0]?.terrain).toBeNull();

      const plain = maplibrePage();
      plain.maps[0]?.fire('style.load');
      await nextTick();
      plain.map.setDimension('3d');
      expect(plain.maps[0]?.terrain).toBeNull();
    });

    it('地形开关（ADR 0193）：关着时三维里也不开，打开后开；开关只是页面的状态，不重建地图', async () => {
      const terrain: MapTerrain = {
        source: { type: 'raster-dem', tiles: ['test-terrain://{z}/{x}/{y}'], encoding: 'terrarium' },
        heightAt: async () => 0
      };
      const terrainOn = ref(false);
      const { maps, map } = maplibrePage({ terrain, terrainOn });
      maps[0]?.fire('style.load');
      await nextTick();
      map.setDimension('3d');
      expect(maps[0]?.terrain).toBeNull();

      terrainOn.value = true;
      await nextTick();
      expect(maps[0]?.terrain).toMatchObject({ exaggeration: 1 });
      terrainOn.value = false;
      await nextTick();
      expect(maps[0]?.terrain).toBeNull();
      expect(maps).toHaveLength(1);
    });

    it('没有注入时二三维都是 MapLibre 自带的', async () => {
      const { maps, map } = maplibrePage();
      maps[0]?.fire('style.load');
      await nextTick();
      map.setDimension('3d');
      expect(maps[0]?.dragRotate.isEnabled()).toBe(true);
    });

    it('三维的缩放上限交给视图：切到三维时用它，切回二维时回到地图选项的上限', async () => {
      const { maps, map } = maplibrePage({ sceneMaxZoom: 20 });
      maps[0]?.fire('style.load');
      await nextTick();
      expect(maps[0]?.maxZoom).toBe(22);

      map.setDimension('3d');
      expect(maps[0]?.maxZoom).toBe(20);
      map.setDimension('2d');
      expect(maps[0]?.maxZoom).toBe(22);
    });

    it('三维模块加载失败只让三维失败：切回二维可用，三维里重试只重新加载模块、不重建地图', async () => {
      const { maps, loads, map } = maplibrePage({ fail: true });
      maps[0]?.fire('style.load');
      map.setDimension('3d');
      await settled(Promise.resolve());
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(map.viewState.value).toBe('failed');
      expect(map.failure.value?.kind).toBe('module');

      map.setDimension('2d');
      expect(map.viewState.value).toBe('ready');
      expect(map.failure.value).toBeNull();

      map.setDimension('3d');
      loads.fail = false;
      map.retry();
      await nextTick();

      expect(loads.count).toBe(2);
      expect(map.viewState.value).toBe('initializing');
      expect(maps).toHaveLength(1);
      expect(maps[0]?.removed).toBe(false);
    });

    it('二维第一次画面稳定以后，把加载三维模块的函数交给预加载', async () => {
      const preload = vi.fn<(load: () => Promise<unknown>) => void>();
      const { maps, engine } = maplibrePage({ preload });
      maps[0]?.fire('style.load');
      await nextTick();
      expect(preload).not.toHaveBeenCalled();

      maps[0]?.fire('idle');
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(preload).toHaveBeenCalledOnce();
      expect(preload).toHaveBeenCalledWith(engine.loadRenderer);
    });

    it('等二维稳定期间切到三维不预加载：三维模块已经在加载', async () => {
      const preload = vi.fn<(load: () => Promise<unknown>) => void>();
      const { maps, map } = maplibrePage({ preload });
      maps[0]?.fire('style.load');
      await nextTick();

      map.setDimension('3d');
      maps[0]?.fire('idle');
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(preload).not.toHaveBeenCalled();
    });

    it('deferPreload 为 true 时跳过暂缓期间的 idle，解除并再次空闲后才触发预加载', async () => {
      const preload = vi.fn<(load: () => Promise<unknown>) => void>();
      const deferPreload = ref(true);
      const { maps, engine } = maplibrePage({ preload, deferPreload });
      maps[0]?.fire('style.load');
      await nextTick();

      // 首屏边界暂缓期间的 idle 不提前拉取后台分块
      maps[0]?.fire('idle');
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(preload).not.toHaveBeenCalled();

      // 放行后等本轮业务图层空闲再触发预加载
      deferPreload.value = false;
      await nextTick();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(preload).not.toHaveBeenCalled();

      maps[0]?.fire('idle');
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(preload).toHaveBeenCalledOnce();
      expect(preload).toHaveBeenCalledWith(engine.loadRenderer);
    });
  });
});
