import { describe, expect, it, vi } from 'vitest';

// appConfig 和这一页的地形都在模块里只建一次：每个用例重新加载
async function loadPageTerrain() {
  vi.resetModules();
  const { pageTerrain } = await import('./map-terrain');
  return pageTerrain;
}

describe('pageTerrain（ADR 0170、0183）', () => {
  it('部署没有配地形时为 null', async () => {
    vi.stubEnv('VITE_SCENE_TERRAIN', 'none');
    const pageTerrain = await loadPageTerrain();

    expect(pageTerrain()).toBeNull();
  });

  it('配了静态瓦片时给出读 TileJSON 的 raster-dem 数据源，地址按页面解析，一个页面只建一个', async () => {
    vi.stubEnv('VITE_SCENE_TERRAIN', 'tiles');
    vi.stubEnv('VITE_SCENE_TERRAIN_URL', '/terrain/jiangsu-alos/tiles.json');
    const pageTerrain = await loadPageTerrain();

    const terrain = pageTerrain();
    expect(terrain?.source).toEqual({
      type: 'raster-dem',
      url: `${location.origin}/terrain/jiangsu-alos/tiles.json`,
      encoding: 'terrarium'
    });
    expect(pageTerrain()).toBe(terrain);
  });
});
