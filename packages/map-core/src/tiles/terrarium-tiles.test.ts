// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { deferred } from '../view/view-lifecycle';
import { decodeTerrarium, type LoadTerrainTile, type TerrainTileJson, TerrariumTileReader } from './terrarium-tiles';

const SIZE = 4;
const JSON_URL = 'https://example.test/terrain/tiles.json';
const TILE_JSON: TerrainTileJson = { tiles: ['/terrain/{z}/{x}/{y}.png'], maxzoom: 2, bounds: [0, 0, 90, 60], tileSize: SIZE };

// 高度 = 列 + 行 × 10 + 瓦片 x × 100（像素在 i/4 处）
const loadTile: LoadTerrainTile = async url => {
  const [, x] = /\/2\/(\d+)\/(\d+)\.png$/.exec(url)?.map(Number) ?? [];
  return Float32Array.from({ length: SIZE * SIZE }, (_, i) => (i % SIZE) + Math.floor(i / SIZE) * 10 + x * 100);
};

function reader(overrides: { loadTile?: LoadTerrainTile; loadTileJson?: () => Promise<TerrainTileJson> } = {}) {
  const urls: string[] = [];
  let jsonLoads = 0;
  const instance = new TerrariumTileReader({
    url: JSON_URL,
    loadTileJson: overrides.loadTileJson ?? (async () => {
      jsonLoads++;
      return TILE_JSON;
    }),
    loadTile: async (url, size, signal) => {
      urls.push(url);
      return (overrides.loadTile ?? loadTile)(url, size, signal);
    }
  });
  return { instance, urls, jsonLoads: () => jsonLoads };
}

const signal = () => new AbortController().signal;

describe('decodeTerrarium', () => {
  it('(R × 256 + G + B / 256) − 32768', () => {
    expect([...decodeTerrarium(new Uint8ClampedArray([128, 0, 0, 255, 127, 255, 128, 255, 129, 100, 64, 255]))]).toEqual([
      0, -0.5, 356.25
    ]);
  });
});

describe('TerrariumTileReader', () => {
  it('读最细一级的瓦片双线性插值，瓦片地址按 TileJSON 的地址解析', async () => {
    const { instance, urls } = reader();
    // 第 2 级的瓦片 (2, 1) 从经度 0° 起，每像素 22.5°：经度 11.25° 在第 0 列和第 1 列正中间
    const height = await instance.heightAt(11.25, 50, signal());

    expect(urls).toEqual(['https://example.test/terrain/2/2/1.png']);
    // 列 0.5、x = 2；行是纬度 50° 在这块瓦片里的墨卡托位置
    const sin = Math.sin((50 * Math.PI) / 180);
    const row = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 4 * SIZE - SIZE;
    expect(height).toBeCloseTo(200 + 0.5 + row * 10, 6);
  });

  it('范围以外是 0，不读瓦片；TileJSON 只读一次', async () => {
    const { instance, urls, jsonLoads } = reader();

    expect(await instance.heightAt(100, 30, signal())).toBe(0);
    await instance.heightAt(10, 30, signal());
    expect(urls).toHaveLength(1);
    expect(jsonLoads()).toBe(1);
  });

  it('同一块瓦片同时要几次只读一次，读失败的下次重读', async () => {
    let failures = 1;
    const { instance, urls } = reader({
      loadTile: async (url, size, abort) => {
        if (failures > 0) {
          failures--;
          throw new Error('HTTP 503');
        }
        return loadTile(url, size, abort);
      }
    });

    const both = await Promise.allSettled([instance.heightAt(10, 30, signal()), instance.heightAt(10.1, 30.1, signal())]);
    expect(both.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(urls).toHaveLength(1);
    expect(await instance.heightAt(10, 30, signal())).toBeGreaterThan(200);
    expect(urls).toHaveLength(2);
  });

  it('自己的 signal 中止时以它的原因结束，共用的读取照常给别人用', async () => {
    const closed = deferred();
    const { instance, urls } = reader({
      loadTile: async (url, size, abort) => {
        await closed.promise;
        return loadTile(url, size, abort);
      }
    });
    const controller = new AbortController();
    const aborted = instance.heightAt(10, 30, controller.signal);
    const kept = instance.heightAt(10, 30, signal());
    controller.abort(new Error('换了位置'));
    closed.resolve();

    await expect(aborted).rejects.toThrow('换了位置');
    expect(await kept).toBeGreaterThan(200);
    expect(urls).toHaveLength(1);
  });
});
