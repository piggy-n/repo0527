import { Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createTileTerrain, TERRAIN_SOURCE_ID } from './terrain';

// 真实的 MapLibre 和贴地取高度读同一份静态 terrarium 瓦片（ADR 0183）：fetch 换成在浏览器里生成 PNG，不请求网络

const WAIT_TIMEOUT = 10_000;
const SIZE = 256;
const MAX_ZOOM = 12;
const ORIGIN = 'https://terrain.test';
const AT: readonly [number, number] = [117.18, 34.266];

// 线性的地形：插值没有误差，编码精确到 1/256 米
const terrainAt = (lng: number, lat: number) => 100 + (lng - 117) * 1000 + (lat - 34) * 500;

async function tilePng(z: number, x: number, y: number): Promise<Blob> {
  const rgba = new Uint8ClampedArray(SIZE * SIZE * 4);
  const world = 2 ** z * SIZE;
  for (let row = 0; row < SIZE; row++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * SIZE + row)) / world))) * 180) / Math.PI;
    for (let column = 0; column < SIZE; column++) {
      const lng = ((x * SIZE + column) / world) * 360 - 180;
      const value = terrainAt(lng, lat) + 32768;
      const whole = Math.floor(value);
      const i = (row * SIZE + column) * 4;
      rgba.set([whole >> 8, whole & 0xff, Math.floor((value - whole) * 256), 255], i);
    }
  }
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('2D 画布创建不了');
  }
  context.putImageData(new ImageData(rgba, SIZE, SIZE), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

const TILE_JSON = {
  tilejson: '3.0.0',
  tiles: [`${ORIGIN}/{z}/{x}/{y}.png`],
  minzoom: 5,
  maxzoom: MAX_ZOOM,
  bounds: [115, 30, 122, 36],
  encoding: 'terrarium',
  tileSize: SIZE
};

const requested: string[] = [];

async function fakeFetch(input: RequestInfo | URL): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  requested.push(url);
  if (url === `${ORIGIN}/tiles.json`) {
    return Response.json(TILE_JSON);
  }
  const tile = new RegExp(`^${ORIGIN}/(\\d+)/(\\d+)/(\\d+)\\.png$`).exec(url);
  if (!tile) {
    return new Response(null, { status: 404 });
  }
  const [z, x, y] = tile.slice(1).map(Number);
  return new Response(await tilePng(z, x, y), { headers: { 'Content-Type': 'image/png' } });
}

function whenIdle(map: MapLibreMap): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${WAIT_TIMEOUT} 毫秒内没等到 idle`)), WAIT_TIMEOUT);
    map.once('idle', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

describe('静态地形瓦片（真实的 MapLibre）', () => {
  it('MapLibre 读回的地形高度和贴地取的高度都等于数据的高度，不请求最细一级以下的瓦片', async () => {
    vi.stubGlobal('fetch', fakeFetch);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const terrain = createTileTerrain({ url: `${ORIGIN}/tiles.json` });
    const container = document.createElement('div');
    container.style.cssText = 'width: 512px; height: 512px';
    document.body.append(container);
    const map = new MapLibreMap({
      container,
      style: {
        version: 8,
        sources: { [TERRAIN_SOURCE_ID]: terrain.source },
        layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#ffffff' } }],
        terrain: { source: TERRAIN_SOURCE_ID, exaggeration: 1 }
      },
      center: [...AT],
      zoom: 14,
      fadeDuration: 0,
      interactive: false,
      attributionControl: false
    });
    onTestFinished(() => {
      map.remove();
      container.remove();
    });
    const errors: unknown[] = [];
    map.on('error', event => errors.push(event.error));
    await whenIdle(map);

    expect(errors).toEqual([]);
    const expected = terrainAt(...AT);
    const rendered = map.queryTerrainElevation([...AT]);
    expect(rendered).not.toBeNull();
    expect(Math.abs((rendered ?? 0) - expected)).toBeLessThan(1);
    const sampled = await terrain.heightAt(AT, new AbortController().signal);
    expect(Math.abs(sampled - expected)).toBeLessThan(0.1);
    const zooms = requested.flatMap(url => /\/(\d+)\/\d+\/\d+\.png$/.exec(url)?.slice(1) ?? []).map(Number);
    expect(zooms.length).toBeGreaterThan(0);
    expect(Math.max(...zooms)).toBe(MAX_ZOOM);
  });
});
