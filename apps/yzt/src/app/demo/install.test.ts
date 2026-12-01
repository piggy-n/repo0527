// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { demoTileUrl } from './enterprise-resource';
import { DEMO_HTTP_MOCK, demoHttpHooks, demoTileProtocol, installDemoTiles } from './install';
import type { DemoTileProtocol } from './mock-tiles';

type AddProtocol = (name: string, action: DemoTileProtocol) => void;

describe('演示的 Mock 的安装', () => {
  it('开关关着时（测试里默认关着）不装：没有 mock，不注册协议', () => {
    const addProtocol = vi.fn<AddProtocol>();

    installDemoTiles(addProtocol);

    expect(demoHttpHooks()).toStrictEqual({});
    expect(addProtocol).not.toHaveBeenCalled();
  });

  it('开关打开时 configureHttp 拿到 mock，地图页注册企业点瓦片的协议', () => {
    const addProtocol = vi.fn<AddProtocol>();

    installDemoTiles(addProtocol, true);

    expect(demoHttpHooks(true)).toStrictEqual({ mock: DEMO_HTTP_MOCK });
    expect(DEMO_HTTP_MOCK.mapUrl).toBe(demoTileUrl);
    expect(addProtocol).toHaveBeenCalledExactlyOnceWith('yzt-demo', demoTileProtocol);
  });
});
