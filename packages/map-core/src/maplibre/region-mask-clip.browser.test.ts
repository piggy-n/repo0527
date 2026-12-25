import type { Feature, Polygon } from 'geojson';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { MapSession } from '../session/map-session';
import type { StyleGroup } from '../style/style-model';
import { MapLibreView } from './maplibre-view';
import { CLIP_MASK_METADATA_KEY } from './region-mask-clip';
import type { SceneRenderer } from './scene-renderer';
import { SWIPE_METADATA_KEY } from './swipe-clip';
import { createTileTerrain } from './terrain';

// 真实 MapLibre 6.12 下的区划仅裁切业务图层契约测试（ADR 0199）：
// 验证 2D 墨卡托（含洞与静态不透明底图）、半透明业务层、3D 建筑拉伸 + Globe、3D 地形 RTT、卷帘共存和地图截图

const WAIT_TIMEOUT = 15_000;
const CENTER: readonly [number, number] = [118.78, 32.06];

// 带内部空洞的区划：外环 [118.73..118.83, 32.02..32.10]，中心洞 [118.765..118.795, 32.045..32.075]
const REGION_WITH_HOLE: Feature<Polygon> = {
  type: 'Feature',
  properties: {},
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [118.73, 32.02],
        [118.83, 32.02],
        [118.83, 32.1],
        [118.73, 32.1],
        [118.73, 32.02]
      ],
      [
        [118.765, 32.045],
        [118.765, 32.075],
        [118.795, 32.075],
        [118.795, 32.045],
        [118.765, 32.045]
      ]
    ]
  }
};

const FULL_POLY: Polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [118.5, 31.8],
      [119.1, 31.8],
      [119.1, 32.3],
      [118.5, 32.3],
      [118.5, 31.8]
    ]
  ]
};

// 区划外左侧的顶层标注区域（位于 640x480 z10.5 视野内）
const LABEL_PATCH: Polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [118.705, 32.04],
      [118.725, 32.04],
      [118.725, 32.08],
      [118.705, 32.08],
      [118.705, 32.04]
    ]
  ]
};

const GROUPS = ['basemap', 'resources', 'region-clip', 'basemap-labels'] as const;
type Group = (typeof GROUPS)[number];

const MASK_GROUP: StyleGroup = {
  sources: { 'region-clip': { type: 'geojson', data: REGION_WITH_HOLE } },
  layers: [
    {
      id: 'region-clip-mask',
      type: 'fill',
      source: 'region-clip',
      metadata: { [CLIP_MASK_METADATA_KEY]: true },
      paint: { 'fill-color': '#FFFFFF', 'fill-opacity': 0.999, 'fill-antialias': false }
    }
  ]
};

const TOP_LABELS_GROUP: StyleGroup = {
  sources: { 'basemap-labels': { type: 'geojson', data: LABEL_PATCH } },
  layers: [
    {
      id: 'basemap-labels-patch',
      type: 'fill',
      source: 'basemap-labels',
      paint: { 'fill-color': '#AA00AA', 'fill-opacity': 0.999 }
    }
  ]
};

function createSession(groups: Partial<Record<Group, StyleGroup>>, pitch = 0) {
  const session = new MapSession({
    groups: GROUPS,
    clipFrom: 'resources',
    camera: { center: CENTER, zoom: 10.5, bearing: 0, pitch }
  });
  session.style.setGroups(groups);
  onTestFinished(() => session[Symbol.dispose]());
  return session;
}

function createContainer() {
  const container = document.createElement('div');
  container.style.cssText = 'width: 640px; height: 480px';
  document.body.append(container);
  onTestFinished(() => container.remove());
  return container;
}

// 从视图的截图画布读取指定经纬度对应的 RGBA 像素
function samplePixels(
  view: MapLibreView<Group>,
  points: Record<string, readonly [number, number]>,
  omitGroups: readonly string[] = []
): Record<string, number[]> {
  const { image, width, height } = view.snapshot({ omitGroups });
  const context = image.getContext('2d');
  if (!context) {
    throw new Error('无法获取截图上下文');
  }
  const scaleX = image.width / width;
  const scaleY = image.height / height;
  const results: Record<string, number[]> = {};
  for (const [name, lngLat] of Object.entries(points)) {
    const projected = view.project(lngLat);
    const x = Math.round(projected.x * scaleX);
    const y = Math.round(projected.y * scaleY);
    results[name] = [...context.getImageData(x, y, 1, 1).data];
  }
  return results;
}

const terrainAt = (lng: number, lat: number) => 200 + (lng - 118.7) * 500 + (lat - 32.0) * 500;

const noop = () => undefined;
const neverCalled = () => Promise.reject(new Error('not implemented'));

function stubSceneRenderer(): SceneRenderer {
  return {
    activity: new Map(),
    attach: noop,
    detach: noop,
    prerender: noop,
    render: noop,
    endFrame: noop,
    loseContext: noop,
    addTileset: neverCalled,
    updateTileset: noop,
    removeTileset: noop,
    addSplat: neverCalled,
    updateSplat: noop,
    removeSplat: noop,
    pick: () => null,
    project: () => null,
    setLift: noop,
    lowestHeight: () => null,
    offsetOf: () => 0,
    setInteriorFog: noop,
    setMarker: noop,
    setPointer: noop,
    on: () => noop,
    [Symbol.dispose]: noop
  };
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${WAIT_TIMEOUT} ms 内未完成渲染`)), WAIT_TIMEOUT);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

const isGreen = ([r, g, b]: number[]) => r < 20 && g > 150 && b < 20;
const isRed = ([r, g, b]: number[]) => r > 200 && g < 30 && b < 30;
const isBlue = ([r, g, b]: number[]) => r < 30 && g < 30 && b > 200;
const isPurple = ([r, g, b]: number[]) => r > 150 && g < 30 && b > 150;

describe('RegionMaskClip（真实 MapLibre 6.12 端到端）', () => {
  it('2D 墨卡托：静态不透明底图 + 半透明业务层 + 含洞区划 + 顶层注记；撤掉区划后全图显示业务层', async () => {
    const session = createSession({
      basemap: {
        sources: { 'basemap-land': { type: 'geojson', data: FULL_POLY } },
        layers: [
          { id: 'basemap-bg', type: 'background', paint: { 'background-color': '#222222' } },
          // 模拟静态底图的不透明陆地层（fill-opacity: 1 走 opaque pass）
          { id: 'basemap-land', type: 'fill', source: 'basemap-land', paint: { 'fill-color': '#00AA00', 'fill-opacity': 1 } }
        ]
      },
      resources: {
        sources: { 'resources-a': { type: 'geojson', data: FULL_POLY } },
        layers: [
          // 红色 0.5 叠在绿色 #00AA00 上，区划内理论像素为 [128, 85, 0, 255]
          { id: 'resources-a', type: 'fill', source: 'resources-a', paint: { 'fill-color': '#FF0000', 'fill-opacity': 0.5 } }
        ]
      },
      'region-clip': MASK_GROUP,
      'basemap-labels': TOP_LABELS_GROUP
    });
    const view = new MapLibreView({
      session,
      container: createContainer(),
      mapOptions: { fadeDuration: 0, interactive: false }
    });
    onTestFinished(() => view[Symbol.dispose]());
    await withTimeout(view.whenReady());
    await withTimeout(view.whenComplete());

    const points = {
      inside: [118.745, 32.06] as const,
      hole: [118.78, 32.06] as const,
      outside: [118.88, 32.06] as const,
      outsideLabel: [118.715, 32.06] as const
    };
    const clipped = samplePixels(view, points);
    expect(clipped.inside[0]).toBeGreaterThan(115);
    expect(clipped.inside[0]).toBeLessThan(140);
    expect(clipped.inside[1]).toBeGreaterThan(75);
    expect(clipped.inside[1]).toBeLessThan(95);
    expect(isGreen(clipped.hole)).toBe(true);
    expect(isGreen(clipped.outside)).toBe(true);
    expect(isPurple(clipped.outsideLabel)).toBe(true);

    // 截图省略 region-clip 分组时暂停合成层，区划外业务层完整露出而不被抹成纯底图
    const omitted = samplePixels(view, { outside: points.outside }, ['region-clip']);
    expect(omitted.outside[0]).toBeGreaterThan(115);
    expect(omitted.outside[1]).toBeLessThan(95);

    // 回到全省（撤掉区划掩码）：区划外立即恢复业务层混合色
    session.style.setGroup('region-clip', { sources: {}, layers: [] });
    await withTimeout(view.whenComplete());
    const unclipped = samplePixels(view, { outside: points.outside });
    expect(unclipped.outside[0]).toBeGreaterThan(115);
    expect(unclipped.outside[1]).toBeLessThan(95);
  });

  it('3D 拉伸（fill-extrusion）+ Globe 投影 + 俯角 50°：仅裁切业务图层，保留底图与顶层注记', async () => {
    const session = createSession(
      {
        basemap: {
          sources: {},
          layers: [{ id: 'basemap-bg', type: 'background', paint: { 'background-color': '#00AA00' } }]
        },
        resources: {
          sources: { 'resources-building': { type: 'geojson', data: FULL_POLY } },
          layers: [
            {
              id: 'resources-building',
              type: 'fill-extrusion',
              source: 'resources-building',
              paint: { 'fill-extrusion-color': '#FF0000', 'fill-extrusion-height': 10, 'fill-extrusion-opacity': 1 }
            }
          ]
        },
        'region-clip': MASK_GROUP,
        'basemap-labels': TOP_LABELS_GROUP
      },
      50
    );
    const view = new MapLibreView({
      session,
      container: createContainer(),
      mapOptions: { fadeDuration: 0, interactive: false },
      loadSceneRenderer: () => Promise.resolve(stubSceneRenderer)
    });
    onTestFinished(() => view[Symbol.dispose]());
    view.setKind('3d');
    await withTimeout(view.whenReady());
    await withTimeout(view.whenComplete());

    const pixels = samplePixels(view, {
      inside: [118.745, 32.06],
      hole: [118.78, 32.06],
      outside: [118.88, 32.06],
      outsideLabel: [118.715, 32.06]
    });
    expect(pixels.inside[0]).toBeGreaterThan(150);
    expect(pixels.inside[1]).toBeLessThan(40);
    expect(isGreen(pixels.hole)).toBe(true);
    expect(isGreen(pixels.outside)).toBe(true);
    expect(isPurple(pixels.outsideLabel)).toBe(true);
  });

  it('3D 地形（Terrain RTT Drape）+ Globe 投影：区划内贴地业务显示，区划外保留带地形底图与顶层注记', async () => {
    const ORIGIN = 'https://terrain-region-clip.test';
    const SIZE = 256;
    const tilePng = async (z: number, x: number, y: number) => {
      const rgba = new Uint8ClampedArray(SIZE * SIZE * 4);
      const world = 2 ** z * SIZE;
      for (let row = 0; row < SIZE; row++) {
        const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * SIZE + row)) / world))) * 180) / Math.PI;
        for (let col = 0; col < SIZE; col++) {
          const lng = ((x * SIZE + col) / world) * 360 - 180;
          const value = terrainAt(lng, lat) + 32768;
          const whole = Math.floor(value);
          rgba.set([whole >> 8, whole & 0xff, Math.floor((value - whole) * 256), 255], (row * SIZE + col) * 4);
        }
      }
      const canvas = new OffscreenCanvas(SIZE, SIZE);
      canvas.getContext('2d')?.putImageData(new ImageData(rgba, SIZE, SIZE), 0, 0);
      return canvas.convertToBlob({ type: 'image/png' });
    };
    const origFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === `${ORIGIN}/tiles.json`) {
        return Response.json({
          tilejson: '3.0.0',
          tiles: [`${ORIGIN}/{z}/{x}/{y}.png`],
          minzoom: 5,
          maxzoom: 12,
          bounds: [118, 31, 120, 33],
          encoding: 'terrarium',
          tileSize: SIZE
        });
      }
      const match = new RegExp(`^${ORIGIN}/(\\d+)/(\\d+)/(\\d+)\\.png$`).exec(url);
      if (match) {
        return new Response(await tilePng(Number(match[1]), Number(match[2]), Number(match[3])), {
          headers: { 'Content-Type': 'image/png' }
        });
      }
      return origFetch(input);
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const terrain = createTileTerrain({ url: `${ORIGIN}/tiles.json` });
    const session = createSession(
      {
        basemap: {
          sources: {},
          layers: [{ id: 'basemap-bg', type: 'background', paint: { 'background-color': '#00AA00' } }]
        },
        resources: {
          sources: { 'resources-a': { type: 'geojson', data: FULL_POLY } },
          layers: [
            { id: 'resources-a', type: 'fill', source: 'resources-a', paint: { 'fill-color': '#FF0000', 'fill-opacity': 0.999 } }
          ]
        },
        'region-clip': MASK_GROUP,
        'basemap-labels': TOP_LABELS_GROUP
      },
      45
    );
    const view = new MapLibreView({
      session,
      container: createContainer(),
      mapOptions: { fadeDuration: 0, interactive: false },
      terrain,
      terrainEnabled: true,
      loadSceneRenderer: () => Promise.resolve(stubSceneRenderer)
    });
    onTestFinished(() => view[Symbol.dispose]());
    view.setKind('3d');
    await withTimeout(view.whenReady());
    await withTimeout(view.whenComplete());

    const pixels = samplePixels(view, {
      inside: [118.745, 32.06],
      hole: [118.78, 32.06],
      outside: [118.88, 32.06],
      outsideLabel: [118.715, 32.06]
    });
    expect(isRed(pixels.inside)).toBe(true);
    expect(isGreen(pixels.hole)).toBe(true);
    expect(isGreen(pixels.outside)).toBe(true);
    expect(isPurple(pixels.outsideLabel)).toBe(true);
  });

  it('与多时相卷帘（setSwipe）共存：区划内左红右蓝，区划外左右两侧均完整还原底图', async () => {
    const session = createSession({
      basemap: {
        sources: {},
        layers: [{ id: 'basemap-bg', type: 'background', paint: { 'background-color': '#00AA00' } }]
      },
      resources: {
        sources: { 'resources-a': { type: 'geojson', data: FULL_POLY } },
        layers: [
          {
            id: 'resources-left',
            type: 'fill',
            source: 'resources-a',
            metadata: { [SWIPE_METADATA_KEY]: 'left' },
            paint: { 'fill-color': '#FF0000', 'fill-opacity': 0.999 }
          },
          {
            id: 'resources-right',
            type: 'fill',
            source: 'resources-a',
            metadata: { [SWIPE_METADATA_KEY]: 'right' },
            paint: { 'fill-color': '#0000FF', 'fill-opacity': 0.999 }
          }
        ]
      },
      'region-clip': MASK_GROUP
    });
    const view = new MapLibreView({
      session,
      container: createContainer(),
      mapOptions: { fadeDuration: 0, interactive: false }
    });
    onTestFinished(() => view[Symbol.dispose]());
    view.setSwipe(0.5);
    await withTimeout(view.whenReady());
    await withTimeout(view.whenComplete());

    const pixels = samplePixels(view, {
      insideLeft: [118.745, 32.06],
      insideRight: [118.815, 32.06],
      outsideLeft: [118.71, 32.06],
      outsideRight: [118.88, 32.06]
    });
    expect(isRed(pixels.insideLeft)).toBe(true);
    expect(isBlue(pixels.insideRight)).toBe(true);
    expect(isGreen(pixels.outsideLeft)).toBe(true);
    expect(isGreen(pixels.outsideRight)).toBe(true);
  });
});
