import { type CustomLayerInterface, type LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it, onTestFinished } from 'vitest';
import { SWIPE_METADATA_KEY, SwipeClip, swipeSideOf } from './swipe-clip';

// 真实的 MapLibre 里卷帘的裁剪（ADR 0195）：左边的图层只画在分隔条左边、右边的只画在右边；不带地形

const WAIT_TIMEOUT = 10_000;
const AT: readonly [number, number] = [117.18, 34.266];

const AREA = {
  type: 'geojson' as const,
  data: {
    type: 'Polygon' as const,
    coordinates: [
      [
        [116, 33],
        [119, 33],
        [119, 36],
        [116, 36],
        [116, 33]
      ]
    ]
  }
};

type Kind = 'fill' | 'circle' | 'line';

function sideLayer(id: string, side: 'left' | 'right', color: string, kind: Kind): LayerSpecification {
  const metadata = { [SWIPE_METADATA_KEY]: side };
  if (kind === 'circle') {
    return { id, type: 'circle', source: 'dot', metadata, paint: { 'circle-color': color, 'circle-opacity': 0.999, 'circle-radius': 900 } };
  }
  if (kind === 'line') {
    return { id, type: 'line', source: 'band', metadata, paint: { 'line-color': color, 'line-opacity': 0.999, 'line-width': 400 } };
  }
  return { id, type: 'fill', source: 'area', metadata, paint: { 'fill-color': color, 'fill-opacity': 0.999 } };
}

// 最上面读像素：左右各取一点（分隔条在 position）
function probe(samples: { left: number[]; right: number[] }, position: number): CustomLayerInterface {
  return {
    id: 'probe',
    type: 'custom',
    render(gl) {
      const pixel = new Uint8Array(4);
      const y = Math.round(gl.drawingBufferHeight * 0.5);
      const width = gl.drawingBufferWidth;
      gl.readPixels(Math.round(width * position * 0.5), y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      samples.left = [...pixel];
      gl.readPixels(Math.round(width * (position + (1 - position) * 0.5)), y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      samples.right = [...pixel];
    }
  };
}

function waitIdle(map: MapLibreMap): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('没等到 idle')), WAIT_TIMEOUT);
    map.once('idle', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function render(kind: Kind, enabled: boolean, position: number) {
  const container = document.createElement('div');
  container.style.cssText = 'width: 600px; height: 400px';
  document.body.append(container);
  const left = sideLayer('left', 'left', '#ff0000', kind);
  const right = sideLayer('right', 'right', '#0000ff', kind);
  const map = new MapLibreMap({
    container,
    style: {
      version: 8,
      sources: {
        area: AREA,
        dot: { type: 'geojson', data: { type: 'Point', coordinates: [...AT] } },
        band: { type: 'geojson', data: { type: 'LineString', coordinates: [[116, AT[1]], [119, AT[1]]] } }
      },
      layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#ffffff' } }, left, right]
    },
    center: [...AT],
    zoom: 13,
    fadeDuration: 0,
    interactive: false,
    attributionControl: false
  });
  onTestFinished(() => {
    map.remove();
    container.remove();
  });
  await new Promise<void>(resolve => map.once('load', () => resolve()));
  const samples = { left: [] as number[], right: [] as number[] };
  map.addLayer(probe(samples, position));
  const sides = new Map([left, right].map(layer => [layer.id, swipeSideOf(layer)]));
  const clip = new SwipeClip(map);
  clip.setPosition(position);
  clip.sync(enabled, id => sides.get(id) ?? null);
  const idle = waitIdle(map);
  map.triggerRepaint();
  await idle;
  return samples;
}

const isRed = ([r, g, b]: number[]) => r > 200 && g < 60 && b < 60;
const isBlue = ([r, g, b]: number[]) => b > 200 && r < 60 && g < 60;

describe('SwipeClip（真实的 MapLibre）', () => {
  for (const kind of ['fill', 'line', 'circle'] as const) {
    it(`${kind}：左边的只在左边、右边的只在右边`, async () => {
      const samples = await render(kind, true, 0.3);
      expect({ left: isRed(samples.left), right: isBlue(samples.right) }).toStrictEqual({ left: true, right: true });
    });
  }

  it('不裁时两边都画，右边的盖在上面', async () => {
    const samples = await render('fill', false, 0.3);
    expect({ left: isBlue(samples.left), right: isBlue(samples.right) }).toStrictEqual({ left: true, right: true });
  });
});
