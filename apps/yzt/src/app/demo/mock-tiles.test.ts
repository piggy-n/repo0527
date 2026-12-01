// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { DemoEnterprise } from './enterprise-data';
import { createDemoTileProtocol } from './mock-tiles';
import { TEST_ENTERPRISES } from './test-enterprises';

// 解码和画出来由浏览器测试（mock-tiles.browser.test.ts）看；这里看哪些瓦片有内容、取消和重读

// 经纬度所在的瓦片
function tileAt([lng, lat]: readonly [number, number], z: number): readonly [number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return [x, y];
}

const WUXI: readonly [number, number] = [120.35, 31.5];
const url = (z: number, [x, y]: readonly [number, number], tileset = 'csxhjctb_qyjy_2026') =>
  `yzt-demo://tiles/${tileset}/${z}/${x}/${y}`;
const text = (data: ArrayBuffer) => new TextDecoder().decode(data);

describe('createDemoTileProtocol', () => {
  it('有企业的瓦片编码成矢量瓦片：图层名是瓦片集名，带着属性', async () => {
    const protocol = createDemoTileProtocol(() => Promise.resolve(TEST_ENTERPRISES));

    const { data } = await protocol({ url: url(12, tileAt(WUXI, 12)) }, new AbortController());

    expect(data.byteLength).toBeGreaterThan(0);
    expect(text(data)).toContain('csxhjctb_qyjy_2026');
    expect(text(data)).toContain('无锡华科机械有限公司');
    expect(text(data)).not.toContain('宿迁恒信汽车部件有限公司');
  });

  it('没有企业的瓦片、超过数据源最大级别的瓦片是 0 字节', async () => {
    const protocol = createDemoTileProtocol(() => Promise.resolve(TEST_ENTERPRISES));

    const empty = await protocol({ url: url(12, tileAt([110, 25], 12)) }, new AbortController());
    const tooDeep = await protocol({ url: url(16, tileAt(WUXI, 16)) }, new AbortController());

    expect(empty.data.byteLength).toBe(0);
    expect(tooDeep.data.byteLength).toBe(0);
  });

  it('不是企业点的地址以错误结束', async () => {
    const protocol = createDemoTileProtocol(() => Promise.resolve(TEST_ENTERPRISES));

    const otherTileset = url(12, tileAt(WUXI, 12), 'csxhjctb_cyp_2026');

    await expect(protocol({ url: otherTileset }, new AbortController())).rejects.toThrow('不是演示的企业点瓦片');
    await expect(protocol({ url: 'yzt-demo://tiles/x' }, new AbortController())).rejects.toThrow('不是演示的企业点瓦片');
  });

  it('数据只读一次，各瓦片共用；读失败时下一块瓦片重新读', async () => {
    const load = vi
      .fn<() => Promise<readonly DemoEnterprise[]>>()
      .mockRejectedValueOnce(new Error('读不到'))
      .mockResolvedValue(TEST_ENTERPRISES);
    const protocol = createDemoTileProtocol(load);

    await expect(protocol({ url: url(12, tileAt(WUXI, 12)) }, new AbortController())).rejects.toThrow('读不到');
    await protocol({ url: url(12, tileAt(WUXI, 12)) }, new AbortController());
    await protocol({ url: url(8, tileAt(WUXI, 8)) }, new AbortController());

    expect(load).toHaveBeenCalledTimes(2);
  });

  it('数据读到时瓦片已经取消：以取消结束，不编码', async () => {
    const controller = new AbortController();
    const protocol = createDemoTileProtocol(() => {
      controller.abort();
      return Promise.resolve(TEST_ENTERPRISES);
    });

    const error = await protocol({ url: url(12, tileAt(WUXI, 12)) }, controller).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(DOMException);
    expect(error).toHaveProperty('name', 'AbortError');
  });
});
