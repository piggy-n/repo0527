// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { LAYER_HINTS } from './layer-hints';

// appConfig 在模块加载时读取环境变量，所以每个用例都要重新加载模块
async function loadAppConfig() {
  vi.resetModules();
  const { appConfig } = await import('./app-config');
  return appConfig;
}

describe('appConfig', () => {
  it('读取 .env 中的变量', async () => {
    const appConfig = await loadAppConfig();

    expect(appConfig.title).toBe('江苏省统一调查监测现状图');
    expect(appConfig.apiBaseUrl).toBe('/backend');
    expect(appConfig.loginPublicKey).toMatch(/^04[0-9a-f]{128}$/);
  });

  it('变量为空时加载即报错', async () => {
    vi.stubEnv('VITE_APP_TITLE', '');

    await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_APP_TITLE');
  });

  it.each([
    ['少了一位', `04${'a'.repeat(127)}`],
    ['缺少 04 前缀', 'a'.repeat(130)],
    ['含非十六进制字符', `04${'g'.repeat(128)}`]
  ])('SM2 公钥格式不对（%s）时加载即报错', async (_, key) => {
    vi.stubEnv('VITE_LOGIN_PUBLIC_KEY', key);

    await expect(loadAppConfig()).rejects.toThrow('VITE_LOGIN_PUBLIC_KEY 不是有效的 SM2 公钥');
  });

  it('离开页面后重置跟随开关；开关只能是 true 或 false（ADR 0114）', async () => {
    vi.stubEnv('VITE_PAGE_STATE_RESET', 'false');
    expect((await loadAppConfig()).pageStateReset).toBe(false);

    vi.stubEnv('VITE_PAGE_STATE_RESET', 'true');
    expect((await loadAppConfig()).pageStateReset).toBe(true);

    vi.stubEnv('VITE_PAGE_STATE_RESET', 'yes');
    await expect(loadAppConfig()).rejects.toThrow('VITE_PAGE_STATE_RESET 只能是 true 或 false');
  });

  it('二维、三维各一套已添加的资源跟随开关；开关只能是 true 或 false，不能漏写（ADR 0169）', async () => {
    vi.stubEnv('VITE_LAYERS_PER_DIMENSION', 'true');
    expect((await loadAppConfig()).layersPerDimension).toBe(true);

    vi.stubEnv('VITE_LAYERS_PER_DIMENSION', 'false');
    expect((await loadAppConfig()).layersPerDimension).toBe(false);

    vi.stubEnv('VITE_LAYERS_PER_DIMENSION', 'TRUE');
    await expect(loadAppConfig()).rejects.toThrow('VITE_LAYERS_PER_DIMENSION 只能是 true 或 false');

    vi.stubEnv('VITE_LAYERS_PER_DIMENSION', '');
    await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_LAYERS_PER_DIMENSION');
  });

  it('三维模型贴地跟随开关；开关只能是 true 或 false，不能漏写（ADR 0170）', async () => {
    vi.stubEnv('VITE_SCENE_GROUND_CLAMP', 'true');
    expect((await loadAppConfig()).sceneGroundClamp).toBe(true);

    vi.stubEnv('VITE_SCENE_GROUND_CLAMP', 'false');
    expect((await loadAppConfig()).sceneGroundClamp).toBe(false);

    vi.stubEnv('VITE_SCENE_GROUND_CLAMP', '1');
    await expect(loadAppConfig()).rejects.toThrow('VITE_SCENE_GROUND_CLAMP 只能是 true 或 false');

    vi.stubEnv('VITE_SCENE_GROUND_CLAMP', '');
    await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_SCENE_GROUND_CLAMP');
  });

  it('三维的地形：none 或 tianditu，tianditu 要开着天地图，内网（关着天地图）写成 tianditu 时启动就报错（ADR 0170）', async () => {
    vi.stubEnv('VITE_TIANDITU_ENABLED', 'true');
    vi.stubEnv('VITE_TIANDITU_KEY', 'a'.repeat(32));
    vi.stubEnv('VITE_SCENE_TERRAIN', 'tianditu');
    expect((await loadAppConfig()).sceneTerrain).toBe('tianditu');

    vi.stubEnv('VITE_SCENE_TERRAIN', 'none');
    expect((await loadAppConfig()).sceneTerrain).toBe('none');

    vi.stubEnv('VITE_SCENE_TERRAIN', 'cesium');
    await expect(loadAppConfig()).rejects.toThrow('VITE_SCENE_TERRAIN 只能是 none 或 tianditu');

    vi.stubEnv('VITE_SCENE_TERRAIN', '');
    await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_SCENE_TERRAIN');

    vi.stubEnv('VITE_TIANDITU_ENABLED', 'false');
    vi.stubEnv('VITE_SCENE_TERRAIN', 'tianditu');
    await expect(loadAppConfig()).rejects.toThrow('VITE_TIANDITU_ENABLED 关着天地图');
    vi.stubEnv('VITE_SCENE_TERRAIN', 'none');
    expect((await loadAppConfig()).sceneTerrain).toBe('none');
  });

  it('演示的 Mock 跟随开关，测试里默认关着；开关只能是 true 或 false，不能漏写', async () => {
    expect((await loadAppConfig()).demoMock).toBe(false);

    vi.stubEnv('VITE_DEMO_MOCK', 'true');
    expect((await loadAppConfig()).demoMock).toBe(true);

    vi.stubEnv('VITE_DEMO_MOCK', 'yes');
    await expect(loadAppConfig()).rejects.toThrow('VITE_DEMO_MOCK 只能是 true 或 false');

    vi.stubEnv('VITE_DEMO_MOCK', '');
    await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_DEMO_MOCK');
  });

  it('资源的最小显示级别跟随开关；开关只能是 true 或 false（ADR 0132）', async () => {
    vi.stubEnv('VITE_RESOURCE_MIN_ZOOM_ENABLED', 'true');
    expect((await loadAppConfig()).resourceMinZoomEnabled).toBe(true);

    vi.stubEnv('VITE_RESOURCE_MIN_ZOOM_ENABLED', 'false');
    expect((await loadAppConfig()).resourceMinZoomEnabled).toBe(false);

    vi.stubEnv('VITE_RESOURCE_MIN_ZOOM_ENABLED', 'off');
    await expect(loadAppConfig()).rejects.toThrow('VITE_RESOURCE_MIN_ZOOM_ENABLED 只能是 true 或 false');

    vi.stubEnv('VITE_RESOURCE_MIN_ZOOM_ENABLED', '');
    await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_RESOURCE_MIN_ZOOM_ENABLED');
  });

  describe('偏好的开关（ADR 0140）', () => {
    const ITEMS = [
      ['basemap', 'VITE_PREFERENCE_BASEMAP'],
      ['basemap-labels', 'VITE_PREFERENCE_BASEMAP_LABELS'],
      ['boundaries', 'VITE_PREFERENCE_BOUNDARIES'],
      ['resource-layers', 'VITE_PREFERENCE_RESOURCE_LAYERS'],
      ['resource-symbols', 'VITE_PREFERENCE_RESOURCE_SYMBOLS'],
      ['resource-panel', 'VITE_PREFERENCE_RESOURCE_PANEL'],
      ['scene-models', 'VITE_PREFERENCE_SCENE_MODELS'],
      ['current-layers', 'VITE_PREFERENCE_CURRENT_LAYERS']
    ] as const;
    const ALL_ON = Object.fromEntries(ITEMS.map(([name]) => [name, true]));
    const ALL_OFF = Object.fromEntries(ITEMS.map(([name]) => [name, false]));

    it('都打开时每一项都生效', async () => {
      expect((await loadAppConfig()).preferences).toStrictEqual(ALL_ON);
    });

    it.each(ITEMS)('%s 的分项开关关闭时只有它不生效', async (name, variable) => {
      vi.stubEnv(variable, 'false');

      expect((await loadAppConfig()).preferences).toStrictEqual({ ...ALL_ON, [name]: false });
    });

    it('总开关关闭时每一项都不生效，分项开关打开也一样', async () => {
      vi.stubEnv('VITE_PREFERENCES_ENABLED', 'false');

      expect((await loadAppConfig()).preferences).toStrictEqual(ALL_OFF);
    });

    it('总开关只能是 true 或 false，不能为空', async () => {
      vi.stubEnv('VITE_PREFERENCES_ENABLED', 'off');
      await expect(loadAppConfig()).rejects.toThrow('VITE_PREFERENCES_ENABLED 只能是 true 或 false');

      vi.stubEnv('VITE_PREFERENCES_ENABLED', '');
      await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_PREFERENCES_ENABLED');
    });

    it.each(ITEMS)('%s 的分项开关写错时加载即报错，总开关关闭时也一样', async (_, variable) => {
      vi.stubEnv(variable, 'yes');
      await expect(loadAppConfig()).rejects.toThrow(`${variable} 只能是 true 或 false`);

      vi.stubEnv('VITE_PREFERENCES_ENABLED', 'false');
      await expect(loadAppConfig()).rejects.toThrow(`${variable} 只能是 true 或 false`);

      vi.stubEnv(variable, '');
      await expect(loadAppConfig()).rejects.toThrow(`缺少环境变量 ${variable}`);
    });
  });

  describe('图层行内提示的开关（ADR 0167）', () => {
    const HINTS = [
      ['loading', 'VITE_LAYER_HINT_LOADING'],
      ['failed', 'VITE_LAYER_HINT_FAILED'],
      ['done', 'VITE_LAYER_HINT_DONE'],
      ['config-error', 'VITE_LAYER_HINT_CONFIG_ERROR'],
      ['minzoom', 'VITE_LAYER_HINT_MINZOOM'],
      ['covering', 'VITE_LAYER_HINT_COVERING']
    ] as const;
    const ALL = HINTS.map(([hint]) => hint);

    it('都打开时六类都显示；每一类都有自己的变量', async () => {
      expect(ALL).toStrictEqual([...LAYER_HINTS]);
      expect([...(await loadAppConfig()).layerHints]).toStrictEqual(ALL);
    });

    it.each(HINTS)('%s 的开关关闭时只少这一类', async (hint, variable) => {
      vi.stubEnv(variable, 'false');

      expect([...(await loadAppConfig()).layerHints]).toStrictEqual(ALL.filter(item => item !== hint));
    });

    it('总开关关闭时一类也不显示，分项开关打开也一样', async () => {
      vi.stubEnv('VITE_LAYER_HINTS_ENABLED', 'false');

      expect([...(await loadAppConfig()).layerHints]).toStrictEqual([]);
    });

    it('总开关只能是 true 或 false，不能为空', async () => {
      vi.stubEnv('VITE_LAYER_HINTS_ENABLED', 'off');
      await expect(loadAppConfig()).rejects.toThrow('VITE_LAYER_HINTS_ENABLED 只能是 true 或 false');

      vi.stubEnv('VITE_LAYER_HINTS_ENABLED', '');
      await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_LAYER_HINTS_ENABLED');
    });

    it.each(HINTS)('%s 的开关写错时加载即报错，总开关关闭时也一样', async (_, variable) => {
      vi.stubEnv(variable, 'yes');
      await expect(loadAppConfig()).rejects.toThrow(`${variable} 只能是 true 或 false`);

      vi.stubEnv('VITE_LAYER_HINTS_ENABLED', 'false');
      await expect(loadAppConfig()).rejects.toThrow(`${variable} 只能是 true 或 false`);

      vi.stubEnv(variable, '');
      await expect(loadAppConfig()).rejects.toThrow(`缺少环境变量 ${variable}`);
    });
  });

  describe('鼠标的操作方式（ADR 0168）', () => {
    it('二维、三维各一项：maplibre 或 cesium', async () => {
      vi.stubEnv('VITE_MAP_MOUSE_2D', 'maplibre');
      vi.stubEnv('VITE_MAP_MOUSE_3D', 'cesium');
      expect((await loadAppConfig()).mapMouse).toStrictEqual({ '2d': 'maplibre', '3d': 'cesium' });

      vi.stubEnv('VITE_MAP_MOUSE_2D', 'cesium');
      vi.stubEnv('VITE_MAP_MOUSE_3D', 'maplibre');
      expect((await loadAppConfig()).mapMouse).toStrictEqual({ '2d': 'cesium', '3d': 'maplibre' });
    });

    it.each(['VITE_MAP_MOUSE_2D', 'VITE_MAP_MOUSE_3D'])('%s 写错、为空时加载即报错', async variable => {
      vi.stubEnv(variable, 'Cesium');
      await expect(loadAppConfig()).rejects.toThrow(`${variable} 只能是 maplibre 或 cesium`);

      vi.stubEnv(variable, '');
      await expect(loadAppConfig()).rejects.toThrow(`缺少环境变量 ${variable}`);
    });
  });

  describe('天地图（ADR 0031）', () => {
    it('.env 中开启，带着 key', async () => {
      const appConfig = await loadAppConfig();

      expect(appConfig.tianditu).not.toBeNull();
      expect(appConfig.tianditu?.key).toMatch(/^[0-9a-f]{32}$/);
    });

    it('关闭时为 null，不要求 key', async () => {
      vi.stubEnv('VITE_TIANDITU_ENABLED', 'false');
      vi.stubEnv('VITE_TIANDITU_KEY', '');

      await expect(loadAppConfig()).resolves.toHaveProperty('tianditu', null);
    });

    it('关闭时即使有 key 也为 null', async () => {
      vi.stubEnv('VITE_TIANDITU_ENABLED', 'false');

      await expect(loadAppConfig()).resolves.toHaveProperty('tianditu', null);
    });

    it('开关为空时加载即报错', async () => {
      vi.stubEnv('VITE_TIANDITU_ENABLED', '');

      await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_TIANDITU_ENABLED');
    });

    it.each(['TRUE', 'False', '1', '0', 'yes', ' true'])('开关为 "%s" 时加载即报错', async value => {
      vi.stubEnv('VITE_TIANDITU_ENABLED', value);

      await expect(loadAppConfig()).rejects.toThrow('VITE_TIANDITU_ENABLED 只能是 true 或 false');
    });

    it('开启时缺少 key，加载即报错', async () => {
      vi.stubEnv('VITE_TIANDITU_KEY', '');

      await expect(loadAppConfig()).rejects.toThrow('缺少环境变量 VITE_TIANDITU_KEY');
    });

    it.each([
      ['少了一位', 'a'.repeat(31)],
      ['多了一位', 'a'.repeat(33)],
      ['含非十六进制字符', 'g'.repeat(32)]
    ])('开启时 key 格式不对（%s），加载即报错', async (_, key) => {
      vi.stubEnv('VITE_TIANDITU_KEY', key);

      await expect(loadAppConfig()).rejects.toThrow('VITE_TIANDITU_KEY 不是有效的天地图 key');
    });
  });
});
