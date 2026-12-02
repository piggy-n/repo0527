// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { DemoBuildings } from './building-data';
import type { DemoData } from './demo-features';
import type { DemoEnterprise } from './enterprise-data';
import { required } from '@/shared/testing/required';
import { createDemoTileProtocol } from './mock-tiles';
import { TEST_BUILDINGS } from './test-buildings';
import { TEST_ENTERPRISES } from './test-enterprises';

// 解码和画出来由浏览器测试（mock-tiles.browser.test.ts）看；这里看哪些瓦片有内容、各资源分开读数据、取消和重读

// 经纬度所在的瓦片
function tileAt([lng, lat]: readonly [number, number], z: number): readonly [number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return [x, y];
}

const WUXI: readonly [number, number] = [120.35, 31.5];
const WUXI_BUILDING: readonly [number, number] = [120.36, 31.51];
const ENTERPRISES = 'csxhjctb_qyjy_2026';
const BUILDINGS = 'csxhjctb_jdz_2026';
const url = (z: number, [x, y]: readonly [number, number], tileset = ENTERPRISES) =>
  `yzt-demo://tiles/${tileset}/${z}/${x}/${y}`;
const text = (data: ArrayBuffer) => new TextDecoder().decode(data);
const unread = (what: string) => () => Promise.reject(new Error(`不该读${what}的数据`));

// 测试的数据；没给的资源读的时候报错
function testData(data: Partial<DemoData>): DemoData {
  return { enterprises: unread('企业点'), buildings: unread('单体建筑'), ...data };
}

const enterprisesOnly = () => testData({ enterprises: () => Promise.resolve(TEST_ENTERPRISES) });

describe('createDemoTileProtocol', () => {
  it('有企业的瓦片编码成矢量瓦片：图层名是瓦片集名，带着属性', async () => {
    const protocol = createDemoTileProtocol(enterprisesOnly());

    const { data } = await protocol({ url: url(12, tileAt(WUXI, 12)) }, new AbortController());

    expect(data.byteLength).toBeGreaterThan(0);
    expect(text(data)).toContain(ENTERPRISES);
    expect(text(data)).toContain('无锡华科机械有限公司');
    expect(text(data)).not.toContain('宿迁恒信汽车部件有限公司');
  });

  it('单体建筑的瓦片是它自己的图层，带着楼的属性；不读企业点的数据', async () => {
    const protocol = createDemoTileProtocol(testData({ buildings: () => Promise.resolve(TEST_BUILDINGS) }));

    const { data } = await protocol({ url: url(15, tileAt(WUXI_BUILDING, 15), BUILDINGS) }, new AbortController());

    expect(text(data)).toContain(BUILDINGS);
    expect(text(data)).not.toContain(ENTERPRISES);
    // 无锡的两栋在这块瓦片里，宿迁的一栋不在；属性里有所在地块
    expect(TEST_BUILDINGS.buildings.map(({ guid }) => text(data).includes(guid))).toStrictEqual([true, true, false]);
    expect(text(data)).toContain(required(TEST_BUILDINGS.parcels[0], '无锡的地块').guid);
  });

  it('没有要素的瓦片、超过数据源最大级别的瓦片是 0 字节', async () => {
    const protocol = createDemoTileProtocol({
      enterprises: () => Promise.resolve(TEST_ENTERPRISES),
      buildings: () => Promise.resolve(TEST_BUILDINGS)
    });

    const empty = await protocol({ url: url(12, tileAt([110, 25], 12)) }, new AbortController());
    const tooDeep = await protocol({ url: url(16, tileAt(WUXI, 16)) }, new AbortController());
    const noBuilding = await protocol({ url: url(15, tileAt(WUXI, 15), BUILDINGS) }, new AbortController());

    expect(empty.data.byteLength).toBe(0);
    expect(tooDeep.data.byteLength).toBe(0);
    expect(noBuilding.data.byteLength).toBe(0);
  });

  it('不是演示资源的地址以错误结束', async () => {
    const protocol = createDemoTileProtocol(enterprisesOnly());

    const otherTileset = url(12, tileAt(WUXI, 12), 'csxhjctb_cyp_2026');

    await expect(protocol({ url: otherTileset }, new AbortController())).rejects.toThrow('不是演示资源的瓦片');
    await expect(protocol({ url: 'yzt-demo://tiles/x' }, new AbortController())).rejects.toThrow('不是演示资源的瓦片');
  });

  it('各资源的数据只读一次，各瓦片共用；读失败时这个资源的下一块瓦片重新读', async () => {
    const enterprises = vi
      .fn<() => Promise<readonly DemoEnterprise[]>>()
      .mockRejectedValueOnce(new Error('读不到'))
      .mockResolvedValue(TEST_ENTERPRISES);
    const buildings = vi.fn<() => Promise<DemoBuildings>>().mockResolvedValue(TEST_BUILDINGS);
    const protocol = createDemoTileProtocol({ enterprises, buildings });

    await expect(protocol({ url: url(12, tileAt(WUXI, 12)) }, new AbortController())).rejects.toThrow('读不到');
    await protocol({ url: url(12, tileAt(WUXI, 12)) }, new AbortController());
    await protocol({ url: url(8, tileAt(WUXI, 8)) }, new AbortController());
    await protocol({ url: url(12, tileAt(WUXI, 12), BUILDINGS) }, new AbortController());
    await protocol({ url: url(15, tileAt(WUXI_BUILDING, 15), BUILDINGS) }, new AbortController());

    expect(enterprises).toHaveBeenCalledTimes(2);
    expect(buildings).toHaveBeenCalledOnce();
  });

  it('数据读到时瓦片已经取消：以取消结束，不编码', async () => {
    const controller = new AbortController();
    const protocol = createDemoTileProtocol(
      testData({
        enterprises: () => {
          controller.abort();
          return Promise.resolve(TEST_ENTERPRISES);
        }
      })
    );

    const error = await protocol({ url: url(12, tileAt(WUXI, 12)) }, controller).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(DOMException);
    expect(error).toHaveProperty('name', 'AbortError');
  });
});
