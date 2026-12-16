import { createNanoEvents } from 'nanoevents';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { CameraState } from '../../camera/camera-model';
import { buildNavGrid } from '../../scene/nav/heightfield';
import type { Navigation } from '../../scene/nav/nav-build';
import { navigationFrame, toEcef } from '../../scene/nav/nav-frame';
import { NavGrid } from '../../scene/nav/nav-grid';
import { floorQuad, triangles, wallQuad } from '../../scene/nav/nav-testing';
import { labelRegions } from '../../scene/nav/regions';
import { NO_SCENE_ACTIVITY } from '../../scene/scene-activity';
import type {
  RoamStatus,
  RouteRoam,
  SceneContent,
  TilesetStatus,
  WalkRoam,
  WalkRoamStatus
} from '../../scene/scene-content-model';
import type { TilesetSphere } from '../../scene/tileset-camera';
import type { CameraEventData, GestureHandlerLike } from '../map-like';
import type { ScreenPoint } from '../../view/view-input';
import type { SceneLift, SceneMarker, ScenePick, SceneRenderer, SceneRendererEvents } from '../scene-renderer';
import { MapLibreRoam, type RoamMap } from './maplibre-roam';

const MODEL_AT: [number, number] = [120.66, 31.31];
const SAVED: CameraState = { center: [120.6, 31.3], zoom: 15, bearing: 10, pitch: 50 };
// 黑幕变黑的毫秒数（Blackout 的 FADE_OUT）
const FADE_OUT = 160;

class FakeGesture implements GestureHandlerLike {
  enabled = true;
  isEnabled(): boolean {
    return this.enabled;
  }
  enable(): void {
    this.enabled = true;
  }
  disable(): void {
    this.enabled = false;
  }
}

// 只记下漫游对地图做了什么：相机、上限、视场角、中心高度、手势
class FakeMap implements RoamMap {
  readonly calls: string[] = [];
  readonly canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 600 });
  camera: { center: [number, number]; zoom: number; bearing: number; pitch: number; elevation?: number } = {
    center: [...SAVED.center],
    zoom: SAVED.zoom,
    bearing: SAVED.bearing,
    pitch: SAVED.pitch
  };
  maxZoom = 18;
  maxPitch = 85;
  fov = 36.87;
  clamped = true;
  readonly dragPan = new FakeGesture();
  readonly scrollZoom = new FakeGesture();
  readonly boxZoom = new FakeGesture();
  readonly dragRotate = new FakeGesture();
  readonly keyboard = new FakeGesture();
  readonly doubleClickZoom = new FakeGesture();
  readonly touchZoomRotate = new FakeGesture();
  readonly touchPitch = new FakeGesture();
  // 画布的显示高度：用例改它模拟窗口变高
  height = 600;

  constructor() {
    Object.defineProperty(this.canvas, 'clientWidth', { value: 800 });
    Object.defineProperty(this.canvas, 'clientHeight', { get: () => this.height });
    // 漫游开始前的工具关掉了框选放大
    this.boxZoom.enabled = false;
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }
  getBearing(): number {
    return this.camera.bearing;
  }
  getPitch(): number {
    return this.camera.pitch;
  }
  jumpTo(
    camera: { center: [number, number]; zoom: number; bearing: number; pitch: number; elevation?: number },
    _eventData: CameraEventData
  ): void {
    this.calls.push(camera.elevation === 0 ? 'jumpTo ground' : 'jumpTo');
    this.camera = camera;
  }
  unproject(): { lng: number; lat: number } {
    return { lng: MODEL_AT[0], lat: MODEL_AT[1] };
  }
  getMaxZoom(): number {
    return this.maxZoom;
  }
  setMaxZoom(maxZoom: number): void {
    this.calls.push(`setMaxZoom ${maxZoom}`);
    this.maxZoom = maxZoom;
  }
  getMaxPitch(): number {
    return this.maxPitch;
  }
  setMaxPitch(maxPitch: number): void {
    this.calls.push(`setMaxPitch ${maxPitch}`);
    this.maxPitch = maxPitch;
  }
  getVerticalFieldOfView(): number {
    return this.fov;
  }
  setVerticalFieldOfView(fov: number): void {
    this.fov = fov;
  }
  getCenterClampedToGround(): boolean {
    return this.clamped;
  }
  setCenterClampedToGround(clamped: boolean): void {
    this.clamped = clamped;
  }
  getCenterElevation(): number {
    return this.camera.elevation ?? 0;
  }
  gestures(): boolean[] {
    return [this.dragPan, this.scrollZoom, this.boxZoom, this.dragRotate, this.keyboard].map(g => g.enabled);
  }
}

// 渲染器只记下抬高、光环和远处压暗；包围盒的最低处由用例设
class FakeRenderer implements SceneRenderer {
  readonly activity = NO_SCENE_ACTIVITY;
  readonly lifts: (SceneLift | null)[] = [];
  readonly markers: (SceneMarker | null)[] = [];
  readonly pointers: (SceneMarker | null)[] = [];
  fog = false;
  lowest: number | null = -6;
  readonly #emitter = createNanoEvents<SceneRendererEvents>();

  attach(): void {}
  detach(): void {}
  loseContext(): void {}
  prerender(): void {}
  render(): void {}
  endFrame(): void {}
  async addTileset(): Promise<TilesetSphere> {
    return { center: MODEL_AT, height: 0, radius: 10 };
  }
  updateTileset(): void {}
  removeTileset(): void {}
  async addSplat(): Promise<TilesetSphere> {
    return { center: MODEL_AT, height: 0, radius: 10 };
  }
  updateSplat(): void {}
  removeSplat(): void {}
  // 拾取到的表面和投影到的画布位置：由用例设
  hit: ScenePick | null = null;
  screen: ScreenPoint | null = null;
  pick(): ScenePick | null {
    return this.hit;
  }
  project(): ScreenPoint | null {
    return this.screen;
  }
  setLift(lift: SceneLift | null): void {
    this.lifts.push(lift);
  }
  lowestHeight(): number | null {
    return this.lowest;
  }
  // 贴地的平移（ADR 0170）：按模型由用例设
  readonly offsets = new Map<string, number>();
  offsetOf(id: string): number {
    return this.offsets.get(id) ?? 0;
  }
  setInteriorFog(enabled: boolean): void {
    this.fog = enabled;
  }
  setMarker(marker: SceneMarker | null): void {
    this.markers.push(marker);
  }
  setPointer(marker: SceneMarker | null): void {
    this.pointers.push(marker);
  }
  on<E extends keyof SceneRendererEvents>(event: E, callback: SceneRendererEvents[E]) {
    return this.#emitter.on(event, callback);
  }
  [Symbol.dispose](): void {}
}

// 12 米见方的屋子：默认地板在地面以下 6 米，顶板在地面以下 2.5 米；局部系是 MODEL_AT 的东北天
function room(floor = -6, ceiling = -2.5): Navigation {
  const grid = new NavGrid(
    labelRegions(
      buildNavGrid([
        triangles(
          floorQuad(-6, -6, 6, 6, floor),
          floorQuad(-6, -6, 6, 6, ceiling),
          wallQuad(-6, -6, 6, -6, floor, ceiling),
          wallQuad(6, -6, 6, 6, floor, ceiling),
          wallQuad(6, 6, -6, 6, floor, ceiling),
          wallQuad(-6, 6, -6, -6, floor, ceiling)
        )
      ])
    )
  );
  const [lng, lat] = MODEL_AT;
  const lambda = (lng * Math.PI) / 180;
  const phi = (lat * Math.PI) / 180;
  const east = [-Math.sin(lambda), Math.cos(lambda), 0];
  const north = [-Math.sin(phi) * Math.cos(lambda), -Math.sin(phi) * Math.sin(lambda), Math.cos(phi)];
  const up = [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
  return { grid, frame: navigationFrame([...east, 0, ...north, 0, ...up, 0, ...toEcef(lng, lat, 0), 1]) };
}

const NAVIGATION = room();
// 屋子里离中心东边 5 米、北边 5 米的地板
const floorAt = (east: number, north: number): [number, number, number] => {
  const [lng, lat, height] = NAVIGATION.frame.toLngLat([east, north, -6]);
  return [lng, lat, height];
};

const route = (extra: Partial<RouteRoam> = {}): RouteRoam => ({
  kind: 'route',
  id: 'route-1',
  path: [floorAt(-4, 0), floorAt(4, 0)],
  playing: false,
  speed: 2,
  run: 0,
  ...extra
});

const walk = (extra: Partial<WalkRoam> = {}): WalkRoam => ({
  kind: 'walk',
  id: 'walk-1',
  navigation: NAVIGATION,
  spawn: { lng: floorAt(0, -3)[0], lat: floorAt(0, -3)[1], height: -6, heading: 0 },
  speed: 2,
  respawn: 0,
  unstuck: 0,
  paused: false,
  teleport: null,
  view: 'first',
  avatar: 'https://models.test/avatar.glb',
  ...extra
});

const UNDERGROUND = { tilesetId: 'room', surfaceOpacity: 0.25 } as const;
const content = (roam?: SceneContent['roam'], underground: SceneContent['underground'] = UNDERGROUND): SceneContent =>
  roam ? { tilesets: [], underground, roam } : { tilesets: [], underground };

// 漫游泼溅 tomb：会话隔离它（ADR 0156 R.5）
const isolatedTomb = (roam?: SceneContent['roam']): SceneContent =>
  roam
    ? { tilesets: [], underground: null, isolatedSplat: 'tomb', roam }
    : { tilesets: [], underground: null, isolatedSplat: 'tomb' };

function setup(tilesetState: TilesetStatus['state'] = 'ready') {
  const map = new FakeMap();
  const renderer = new FakeRenderer();
  const container = document.body.appendChild(document.createElement('div'));
  const statuses: (RoamStatus | null)[] = [];
  const takeovers: { engaged: boolean; lifted: boolean }[] = [];
  const flights: [CameraState, number][] = [];
  const state = { tileset: tilesetState };
  const roam = new MapLibreRoam({
    map,
    cameraTransform: () => ({
      getCameraAltitude: () => 1000,
      getCameraLngLat: () => ({ lng: MODEL_AT[0], lat: MODEL_AT[1] - 0.01 }),
      isPointOnMapSurface: () => true,
      isLocationOccluded: () => false
    }),
    container,
    renderer: () => renderer,
    tilesetState: () => state.tileset,
    currentCamera: () => SAVED,
    flyTo: (camera, duration) => flights.push([camera, duration]),
    onTakeover: change => takeovers.push(change),
    onStatus: status => statuses.push(status)
  });
  return {
    map,
    renderer,
    roam,
    statuses,
    takeovers,
    flights,
    state,
    get status() {
      return roam.status;
    },
    [Symbol.dispose]: () => {
      roam[Symbol.dispose]();
      container.remove();
    }
  };
}

const walkStatus = (status: RoamStatus | null): WalkRoamStatus => {
  if (status?.kind !== 'walk') {
    throw new Error('没有步行的状态');
  }
  return status;
};

// 人的位置和朝向，不含视场角
const placeOf = (player: WalkRoamStatus['player']) => [player?.x, player?.y, player?.floor, player?.yaw];

// 黑幕的不透明度；还没盖过黑幕时为 undefined
const overlay = (ctx: ReturnType<typeof setup>) => ctx.roam.container.querySelector('div')?.style.opacity;

// 推进 ms 毫秒：黑幕的定时器和逐帧推进都在里面
const advance = (ms: number) => vi.advanceTimersByTime(ms);

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance']
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MapLibreRoam (ADR 0147 §4)', () => {
  it('needs only what the MapLibre map offers', () => {
    expectTypeOf<MapLibreMap>().toExtend<RoamMap>();
  });

  it('enters a route under the blackout: takes over the map, lifts the underground model and places the eye', () => {
    using ctx = setup();
    ctx.roam.apply(content(route()), true);

    expect(ctx.status).toMatchObject({ kind: 'route', id: 'route-1', distance: 0, finished: false });
    expect(ctx.roam.engaged).toBe(false);
    expect(ctx.map.calls).toStrictEqual([]);

    advance(FADE_OUT);

    // 最低处 -6 米加眼高 1.6 米，要高出 0 米 2 米：抬高 ceil(6.4) = 7 米
    expect(ctx.renderer.lifts).toStrictEqual([{ modelId: 'room', meters: 7, backdrop: '#1e2226' }]);
    expect(ctx.takeovers).toStrictEqual([{ engaged: true, lifted: true }]);
    expect(ctx.roam.lift).toBe(7);
    expect([ctx.map.maxZoom, ctx.map.maxPitch, ctx.map.clamped]).toStrictEqual([24, 180, false]);
    expect(ctx.map.fov).toBeCloseTo(60, 9);
    expect(ctx.map.gestures()).toStrictEqual([false, false, false, false, false]);
    // 视点在路线的起点上一个眼高，相机按抬高后的位置
    expect(ctx.map.camera.elevation).toBeGreaterThan(0);
    const session = ctx.roam.sessionCamera(600);
    expect(session?.center[0]).toBeCloseTo(floorAt(-4, 0)[0], 6);
  });

  it('plays the route frame by frame, reports progress every half meter and the end', () => {
    using ctx = setup();
    ctx.roam.apply(content(route()), true);
    advance(FADE_OUT);
    ctx.roam.apply(content(route({ playing: true })), true);
    advance(1000);

    const status = ctx.status;
    expect(status?.kind === 'route' && status.distance).toBeGreaterThan(1.5);
    expect(status?.kind === 'route' && status.distance).toBeLessThan(2.5);
    const distances = ctx.statuses.flatMap(item => (item?.kind === 'route' ? [item.distance] : []));
    expect(distances.slice(1).every((distance, index) => distance - (distances[index] ?? 0) >= 0.5)).toBe(true);

    advance(5000);
    const end = ctx.status;
    expect(end?.kind === 'route' && end.finished).toBe(true);
    expect(end?.kind === 'route' ? end.distance : NaN).toBeCloseTo(8, 3);
  });

  it('turns at most 60° a second and slows down while turning: a route that doubles back (ADR 0156 R.5)', () => {
    using ctx = setup();
    // 往东 8 米再折回来 8 米：掉头处"前方 4 米"的点一下子换到背后
    const back = route({ path: [floorAt(-4, 0), floorAt(4, 0), floorAt(-4, 0)], speed: 4 });
    ctx.roam.apply(content(back), true);
    advance(FADE_OUT);
    ctx.roam.apply(content({ ...back, playing: true }), true);
    const bearings: number[] = [];
    const times: number[] = [];
    const started = performance.now();
    while (performance.now() - started < 20_000 && !(ctx.status?.kind === 'route' && ctx.status.finished)) {
      advance(16);
      bearings.push(ctx.map.camera.bearing);
      times.push(performance.now());
    }
    const turns = bearings.slice(1).map((bearing, index) => {
      const difference = ((((bearing - (bearings[index] ?? 0)) % 360) + 540) % 360) - 180;
      return Math.abs(difference);
    });
    // 每帧转过的角度不超过 60°/秒乘这一帧的时长（假的计时器一帧约 16 毫秒，不完全相等）；一共转过 180°
    const rates = turns.map((turn, index) => (turn / ((times[index + 1] ?? 0) - (times[index] ?? 0))) * 1000);
    expect(Math.max(...rates)).toBeLessThanOrEqual(60 * 1.02);
    expect(turns.reduce((sum, turn) => sum + turn, 0)).toBeGreaterThan(170);
    // 16 米按 4 米/秒是 4 秒；掉头的 3 秒里放慢，总共多于 5 秒
    expect(performance.now() - started).toBeGreaterThan(5000);
  });

  it('leaves under the blackout: restores the map, then flies back to the camera before the roam', () => {
    using ctx = setup();
    ctx.roam.apply(content(route()), true);
    advance(FADE_OUT);
    ctx.map.calls.length = 0;

    ctx.roam.apply(content(), true);
    expect(ctx.status).toBeNull();
    expect(ctx.roam.engaged).toBe(true);

    advance(FADE_OUT);
    expect(ctx.roam.engaged).toBe(false);
    expect(ctx.renderer.lifts.at(-1)).toBeNull();
    expect(ctx.takeovers.at(-1)).toStrictEqual({ engaged: false, lifted: false });
    // 相机先放到上限以内（地表以上、俯角不超过 60°）再收紧上限
    expect(ctx.map.calls).toStrictEqual(['jumpTo ground', 'setMaxZoom 18', 'setMaxPitch 85']);
    expect(ctx.map.camera.pitch).toBeLessThanOrEqual(60);
    expect([ctx.map.clamped, ctx.map.fov]).toStrictEqual([true, 36.87]);
    // 工具关掉的框选放大不打开
    expect(ctx.map.gestures()).toStrictEqual([true, true, false, true, true]);
    expect(ctx.flights).toStrictEqual([[SAVED, 1200]]);
    expect(ctx.roam.sessionCamera(600)).toBeNull();
  });

  it('isolates a roamed splat without lifting it: the 2D layers hide, only the splat is drawn (ADR 0156 R.5)', () => {
    using ctx = setup();
    ctx.roam.apply(isolatedTomb(route()), true);
    advance(FADE_OUT);

    expect(ctx.renderer.lifts).toStrictEqual([{ modelId: 'tomb', meters: 0, backdrop: '#1e2226' }]);
    expect(ctx.takeovers).toStrictEqual([{ engaged: true, lifted: true }]);
    expect(ctx.roam.lift).toBe(0);

    ctx.roam.apply(isolatedTomb(), true);
    advance(FADE_OUT);
    expect(ctx.renderer.lifts.at(-1)).toBeNull();
    expect(ctx.takeovers.at(-1)).toStrictEqual({ engaged: false, lifted: false });
  });

  it('places the camera at a ground-clamped splat where it is drawn, below its real height (ADR 0170)', () => {
    using plain = setup();
    plain.roam.apply(isolatedTomb(route()), true);
    advance(FADE_OUT);
    using clamped = setup();
    clamped.renderer.offsets.set('tomb', -33.5);
    clamped.roam.apply(isolatedTomb(route()), true);
    advance(FADE_OUT);

    expect(clamped.roam.lift).toBe(0);
    expect(clamped.roam.shift).toBe(-33.5);
    expect((clamped.map.camera.elevation ?? 0) - (plain.map.camera.elevation ?? 0)).toBeCloseTo(-33.5, 6);
    expect(clamped.map.camera.center).toStrictEqual(plain.map.camera.center);
  });

  it('lifts a shifted model by its drawn lowest point; the camera adds the lift and the shift (ADR 0170)', () => {
    using ctx = setup();
    ctx.renderer.offsets.set('room', -5);
    ctx.roam.apply(content(route()), true);
    advance(FADE_OUT);

    // 画面上的最低处 -6 - 5 = -11 米，加眼高 1.6 米要高出 0 米 2 米：抬高 ceil(11.4) = 12 米
    expect(ctx.roam.lift).toBe(12);
    expect(ctx.roam.shift).toBe(7);
  });

  it('stops at once without flying back when another positioning takes over', () => {
    using ctx = setup();
    ctx.roam.apply(content(route({ playing: true })), true);
    advance(FADE_OUT + 200);

    ctx.roam.detach();

    expect(ctx.roam.engaged).toBe(false);
    expect(ctx.renderer.lifts.at(-1)).toBeNull();
    expect(ctx.flights).toStrictEqual([]);
    const reported = ctx.statuses.length;
    advance(1000);
    expect(ctx.statuses).toHaveLength(reported);
    // 拥有者随后撤掉漫游：只报告结束
    ctx.roam.apply(content(), true);
    advance(FADE_OUT);
    expect(ctx.status).toBeNull();
    expect(ctx.flights).toStrictEqual([]);
  });

  it('waits for the underground tileset before lifting it; without an underground model nothing is lifted', () => {
    using ctx = setup('loading');
    ctx.renderer.lowest = null;
    ctx.roam.apply(content(route()), true);
    advance(FADE_OUT);
    expect(ctx.roam.engaged).toBe(false);

    ctx.renderer.lowest = -6;
    ctx.state.tileset = 'ready';
    ctx.roam.onSceneStatus();
    advance(FADE_OUT);
    expect(ctx.roam.lift).toBe(7);

    using plain = setup();
    plain.roam.apply(content(route(), null), true);
    advance(FADE_OUT);
    expect(plain.roam.engaged).toBe(true);
    expect(plain.roam.lift).toBe(0);
    expect(plain.renderer.lifts).toStrictEqual([null]);
    expect(plain.takeovers).toStrictEqual([{ engaged: true, lifted: false }]);
  });

  it('walks: spawns at the manifest point, lands, moves with W and reports the player in real coordinates', () => {
    using ctx = setup();
    ctx.roam.apply(content(walk()), true);
    expect(walkStatus(ctx.status).phase).toBe('entering');

    advance(FADE_OUT);
    const landed = walkStatus(ctx.status);
    expect(landed.phase).toBe('walking');
    expect(ctx.renderer.fog).toBe(true);
    // 出生点在清单的位置，视点在地板上方一个眼高：真实的高度，不带抬高量
    expect(landed.player?.floor).toBeCloseTo(-6, 1);
    expect(Math.hypot((landed.player?.x ?? 0) - 0, (landed.player?.y ?? 0) + 3)).toBeLessThan(0.5);
    const eye = ctx.roam.sessionCamera(600);
    expect(eye?.center[1]).toBeCloseTo(floorAt(0, -3)[1], 5);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    advance(1000);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
    // 朝北走了约 2 米（2 米/秒）
    expect(walkStatus(ctx.status).player?.y).toBeGreaterThan(-1.5);
  });

  it('hovering walkable ground shows the ground ring and the distance instead of the cursor; elsewhere not-allowed', () => {
    using ctx = setup();
    ctx.roam.apply(content(walk()), true);
    advance(FADE_OUT);
    const canvas = ctx.map.canvas;
    const label = () => ctx.roam.container.querySelector<HTMLElement>('[data-walk-pointer-label]');

    // 出生点在 (0, -3)，指着北边 4 米外的地板（落点对到导航网格的格子上）
    const [lng, lat] = floorAt(0, 1);
    ctx.renderer.hit = { lngLat: [lng, lat], height: -6 };
    ctx.renderer.screen = { x: 400, y: 420 };
    ctx.roam.container.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 400, clientY: 400 }));
    advance(50);
    const ring = ctx.renderer.pointers.at(-1);
    expect(ring?.lngLat[0]).toBeCloseTo(lng, 5);
    expect(ring?.lngLat[1]).toBeCloseTo(lat, 5);
    expect(ring?.height).toBeCloseTo(-6, 1);
    expect(canvas.style.cursor).toBe('none');
    expect(label()?.textContent).toBe('前进4米');
    expect(label()?.hidden).toBe(false);

    // 指着天上：去不了，撤掉落点圈和距离，显示禁用光标
    ctx.renderer.hit = null;
    ctx.roam.container.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 400, clientY: 100 }));
    advance(50);
    expect(ctx.renderer.pointers.at(-1)).toBeNull();
    expect(canvas.style.cursor).toBe('not-allowed');
    expect(label()?.hidden).toBe(true);
  });

  it('hides the ground ring with the default cursor while walking to a clicked spot; a new click still counts', () => {
    using ctx = setup();
    ctx.roam.apply(content(walk()), true);
    advance(FADE_OUT);
    const canvas = ctx.map.canvas;
    const { container } = ctx.roam;
    const pointer = (type: string, x: number, y: number) =>
      container.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y }));

    // 出生点在 (0, -3)，指着北边 4 米外的地板，点下去走过去（2 米/秒）
    const [lng, lat] = floorAt(0, 1);
    ctx.renderer.hit = { lngLat: [lng, lat], height: -6 };
    ctx.renderer.screen = { x: 400, y: 420 };
    pointer('pointermove', 400, 400);
    advance(50);
    expect(ctx.renderer.pointers.at(-1)).not.toBeNull();
    pointer('pointerdown', 400, 400);
    pointer('pointerup', 400, 400);
    expect(ctx.renderer.pointers.at(-1)).toBeNull();
    expect(canvas.style.cursor).toBe('');

    // 走的路上指着别处也不显示
    pointer('pointermove', 420, 400);
    advance(500);
    expect(ctx.renderer.pointers.at(-1)).toBeNull();
    expect(canvas.style.cursor).toBe('');
    expect(ctx.roam.container.querySelector<HTMLElement>('[data-walk-pointer-label]')?.hidden).toBe(true);

    // 半路点东边的地板：改去那里
    const [eastLng, eastLat] = floorAt(3, -1);
    ctx.renderer.hit = { lngLat: [eastLng, eastLat], height: -6 };
    pointer('pointerdown', 420, 400);
    pointer('pointerup', 420, 400);
    advance(20);
    expect(walkStatus(ctx.status).player?.target?.x).toBeCloseTo(3, 0);

    // 走到了：落点圈回来
    advance(3000);
    expect(walkStatus(ctx.status).player?.target).toBeNull();
    expect(ctx.renderer.pointers.at(-1)).not.toBeNull();
    expect(canvas.style.cursor).toBe('none');
  });

  it('teleports to a spot of the indoor map under a blink; paused walking ignores keys', () => {
    using ctx = setup();
    ctx.roam.apply(content(walk()), true);
    advance(FADE_OUT);

    ctx.roam.apply(content(walk({ teleport: { count: 1, spot: { x: 4, y: 4, floor: -6 } } })), true);
    advance(FADE_OUT + 50);
    const player = walkStatus(ctx.status).player;
    expect(player?.x).toBeCloseTo(4, 0);
    expect(player?.y).toBeCloseTo(4, 0);

    ctx.roam.apply(content(walk({ paused: true, teleport: { count: 1, spot: { x: 4, y: 4, floor: -6 } } })), true);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    advance(500);
    expect(walkStatus(ctx.status).player?.y).toBeCloseTo(player?.y ?? NaN, 3);
  });

  it('hands over from a route to a walk without leaving the model: one takeover, the same lift', () => {
    using ctx = setup();
    ctx.roam.apply(content(route()), true);
    advance(FADE_OUT);

    ctx.roam.apply(content(walk()), true);
    advance(FADE_OUT);

    expect(walkStatus(ctx.status).phase).toBe('walking');
    expect(ctx.takeovers).toStrictEqual([{ engaged: true, lifted: true }]);
    expect(ctx.renderer.lifts).toHaveLength(1);
    // 换手时视点就在屋子里：从脚下附近开始，不是清单的出生点
    const player = walkStatus(ctx.status).player;
    expect(Math.hypot((player?.x ?? 0) + 4, player?.y ?? 0)).toBeLessThan(1);
  });

  it('suspends when the view leaves 3D: the camera goes straight back', () => {
    using ctx = setup();
    ctx.roam.apply(content(walk()), true);
    advance(FADE_OUT);

    ctx.roam.suspend();

    expect(ctx.roam.engaged).toBe(false);
    expect(ctx.map.camera).toMatchObject({ center: SAVED.center, zoom: SAVED.zoom, pitch: SAVED.pitch, elevation: 0 });
    expect(ctx.flights).toStrictEqual([]);
  });

  it('pauses with the page: no frames, keys forgotten; resuming puts the camera back at the eye', () => {
    using ctx = setup();
    ctx.roam.apply(content(walk()), true);
    advance(FADE_OUT);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    ctx.roam.pause();
    const before = walkStatus(ctx.status).player?.y;
    advance(1000);
    expect(walkStatus(ctx.status).player?.y).toBe(before);

    ctx.map.camera = { center: [0, 0], zoom: 3, bearing: 0, pitch: 0 };
    ctx.roam.resume();
    advance(100);
    expect(ctx.map.camera.zoom).toBeGreaterThan(20);
    expect(walkStatus(ctx.status).player?.y).toBe(before);
  });

  describe('the canvas changes height while standing still: MapLibre keeps the zoom and moves the camera', () => {
    // 相机到画布中心的距离和画布高度成正比：高度 600 变 900，同一个视点的缩放大 log2(1.5)
    const TALLER = Math.log2(900 / 600);

    it('puts a standing walk back at its eye; the player stays, the horizontal field of view follows the width', () => {
      using ctx = setup();
      ctx.roam.apply(content(walk()), true);
      advance(FADE_OUT + 500);
      const { zoom, center } = ctx.map.camera;
      const before = walkStatus(ctx.status).player;

      ctx.map.height = 900;
      ctx.roam.onResize();
      advance(100);

      expect(ctx.map.camera.zoom).toBeCloseTo(zoom + TALLER, 9);
      expect(ctx.map.camera.center[0]).toBeCloseTo(center[0], 9);
      const after = walkStatus(ctx.status).player;
      expect(placeOf(after)).toStrictEqual(placeOf(before));
      // 画布变高、宽度不变：水平视场角变小
      expect(after?.hfov).toBeLessThan(before?.hfov ?? 0);
      expect(walkStatus(ctx.status).phase).toBe('walking');
    });

    it('puts a paused route back at its eye', () => {
      using ctx = setup();
      ctx.roam.apply(content(route()), true);
      advance(FADE_OUT + 500);
      const { zoom } = ctx.map.camera;
      const status = ctx.status;

      ctx.map.height = 900;
      ctx.roam.onResize();

      expect(ctx.map.camera.zoom).toBeCloseTo(zoom + TALLER, 9);
      expect(ctx.status).toBe(status);
    });

    it('leaves the camera alone while paused (the page is inactive)', () => {
      using ctx = setup();
      ctx.roam.apply(content(walk()), true);
      advance(FADE_OUT + 500);
      ctx.roam.pause();
      ctx.map.height = 0;
      ctx.map.calls.length = 0;
      ctx.roam.onResize();
      expect(ctx.map.calls).toStrictEqual([]);
    });
  });

  describe('a roam that goes straight on to another model lifts or isolates that model', () => {
    const OTHER_ROUTE = route({ id: 'route-2' });

    it('isolates the new splat instead of the old one', () => {
      using ctx = setup();
      ctx.roam.apply(isolatedTomb(route()), true);
      advance(FADE_OUT);

      ctx.roam.apply({ tilesets: [], underground: null, isolatedSplat: 'hall', roam: OTHER_ROUTE }, true);
      advance(FADE_OUT);

      expect(ctx.renderer.lifts.at(-1)).toStrictEqual({ modelId: 'hall', meters: 0, backdrop: '#1e2226' });
      expect(ctx.takeovers.at(-1)).toStrictEqual({ engaged: true, lifted: true });
      expect(ctx.roam.engaged).toBe(true);
      expect(ctx.status).toMatchObject({ kind: 'route', id: 'route-2' });
    });

    it('lifts another underground model by its own depth', () => {
      using ctx = setup();
      ctx.roam.apply(content(route()), true);
      advance(FADE_OUT);
      expect(ctx.roam.lift).toBe(7);

      // 最低处 -30 米加眼高 1.6 米，要高出 0 米 2 米：抬高 ceil(30.4) = 31 米
      ctx.renderer.lowest = -30;
      ctx.roam.apply(content(OTHER_ROUTE, { tilesetId: 'deep', surfaceOpacity: 0.25 }), true);
      advance(FADE_OUT);

      expect(ctx.roam.lift).toBe(31);
      expect(ctx.renderer.lifts.at(-1)).toStrictEqual({ modelId: 'deep', meters: 31, backdrop: '#1e2226' });
    });

    it('drops the lift for a model above the ground', () => {
      using ctx = setup();
      ctx.roam.apply(content(route()), true);
      advance(FADE_OUT);

      ctx.roam.apply(content(OTHER_ROUTE, null), true);
      advance(FADE_OUT);

      expect(ctx.roam.engaged).toBe(true);
      expect(ctx.roam.lift).toBe(0);
      expect(ctx.renderer.lifts.at(-1)).toBeNull();
      expect(ctx.takeovers.at(-1)).toStrictEqual({ engaged: true, lifted: false });
    });
  });

  describe('a new roam cancels the entry still under way before preparing', () => {
    it('a walk that finds no spawn: the route still darkening does not take over afterwards', () => {
      // 地板在地面以上 50 米：要遮盖的网格只往地面以下找，又没有清单的出生点
      const nowhere = walk({ id: 'walk-2', navigation: room(50, 53.5), spawn: null });
      using ctx = setup();
      ctx.roam.apply(content(route()), true);
      advance(FADE_OUT / 4);
      ctx.roam.apply(content(nowhere), true);
      expect(walkStatus(ctx.status).phase).toBe('failed');
      advance(FADE_OUT * 2);

      expect(ctx.roam.engaged).toBe(false);
      expect(ctx.renderer.lifts).toStrictEqual([]);
      expect(ctx.takeovers).toStrictEqual([]);
      expect(ctx.map.gestures()).toStrictEqual([true, true, false, true, true]);
      expect(overlay(ctx)).toBe('0');
    });

    it('a walk that finds no spawn: the route waiting for its tileset does not go in once the tileset is ready', () => {
      using ctx = setup('loading');
      ctx.renderer.lowest = null;
      ctx.roam.apply(content(route()), true);
      ctx.roam.apply(content(walk({ id: 'walk-2', navigation: room(50, 53.5), spawn: null })), true);
      expect(walkStatus(ctx.status).phase).toBe('failed');

      ctx.renderer.lowest = -6;
      ctx.state.tileset = 'ready';
      ctx.roam.onSceneStatus();
      advance(FADE_OUT * 2);

      expect(ctx.roam.engaged).toBe(false);
      expect(ctx.renderer.lifts).toStrictEqual([]);
      expect(ctx.takeovers).toStrictEqual([]);
      expect(ctx.map.gestures()).toStrictEqual([true, true, false, true, true]);
    });

    it('a route that waits for its tileset: the route still darkening does not take over meanwhile', () => {
      using ctx = setup();
      ctx.roam.apply(content(route()), true);
      advance(FADE_OUT / 4);
      ctx.renderer.lowest = null;
      ctx.state.tileset = 'loading';
      ctx.roam.apply(content(route({ id: 'route-2' }), { tilesetId: 'deep', surfaceOpacity: 0.25 }), true);
      advance(FADE_OUT * 2);

      expect(ctx.roam.engaged).toBe(false);
      expect(ctx.renderer.lifts).toStrictEqual([]);
      expect(overlay(ctx)).toBe('0');

      ctx.renderer.lowest = -30;
      ctx.state.tileset = 'ready';
      ctx.roam.onSceneStatus();
      advance(FADE_OUT);
      expect(ctx.renderer.lifts).toStrictEqual([{ modelId: 'deep', meters: 31, backdrop: '#1e2226' }]);
    });
  });
});
