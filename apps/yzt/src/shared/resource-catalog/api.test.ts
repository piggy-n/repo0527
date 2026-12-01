import { HttpResponse, type JsonBodyType, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureHttp } from '../http/configure';
import { ApiError } from '../http/errors';
import { required } from '../testing/required';
import { fetchResourceMinZooms, fetchResourceTree } from './api';
import { builtInMinZooms } from './min-zooms';
import { resourceTreeData, resourceTreeResponse } from './test-data';

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  configureHttp({});
});

afterAll(() => {
  server.close();
});

function mockTree(body: JsonBodyType = resourceTreeResponse()) {
  server.use(mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(body)));
}

describe('fetchResourceMinZooms', () => {
  const MIN_ZOOMS_URL = '*/resource-min-zooms.json';

  it('读部署的配置，不经过 /backend；空表就是都不限制（ADR 0137）', async () => {
    const urls: string[] = [];
    let body: JsonBodyType = { csxhjctb_lrdl: 12 };
    server.use(
      mock.get(MIN_ZOOMS_URL, ({ request }) => {
        urls.push(new URL(request.url).pathname);
        return HttpResponse.json(body);
      })
    );

    await expect(fetchResourceMinZooms()).resolves.toStrictEqual({ csxhjctb_lrdl: 12 });
    expect(urls).toStrictEqual(['/resource-min-zooms.json']);

    body = {};
    await expect(fetchResourceMinZooms()).resolves.toStrictEqual({});
  });

  it.each([
    ['文件缺失', () => new HttpResponse(null, { status: 404 })],
    ['nginx 回退成 index.html', () => HttpResponse.html('<!doctype html><title>现状图</title>')],
    ['级别超过数据源的最大级别', () => HttpResponse.json({ csxhjctb_lrdl: 16 })],
    ['不是对象', () => HttpResponse.json([8])],
    ['网络失败', () => HttpResponse.error()]
  ])('%s：用构建时带上的层级，不抛错，不退回到不限制', async (_, respond) => {
    server.use(mock.get(MIN_ZOOMS_URL, respond));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(fetchResourceMinZooms()).resolves.toStrictEqual(builtInMinZooms());
    expect(warn).toHaveBeenCalledOnce();
  });

  it('请求被取消时照样抛出，不当成读取失败', async () => {
    server.use(mock.get(MIN_ZOOMS_URL, () => HttpResponse.json({})));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const controller = new AbortController();
    controller.abort();

    await expect(fetchResourceMinZooms(controller.signal)).rejects.toBeInstanceOf(ApiError);
    expect(warn).not.toHaveBeenCalled();
  });

  it('关闭开关时不请求，都不限制（ADR 0132）', async () => {
    let requests = 0;
    server.use(
      mock.get(MIN_ZOOMS_URL, () => {
        requests += 1;
        return HttpResponse.json({ csxhjctb_lrdl: 12 });
      })
    );
    vi.resetModules();
    vi.stubEnv('VITE_RESOURCE_MIN_ZOOM_ENABLED', 'false');
    const disabled = await import('./api');

    await expect(disabled.fetchResourceMinZooms()).resolves.toStrictEqual({});
    expect(requests).toBe(0);
  });
});

describe('fetchResourceTree', () => {
  it('按实测结构解析：分类带 children（可能为空），图层没有；丢弃未声明的 resource 字段', async () => {
    mockTree();

    const tree = await fetchResourceTree();

    expect(tree.map(({ code, name }) => [code, name])).toStrictEqual([
      [null, '基础库'],
      [null, '公共库'],
      ['sqsx', '三区三线']
    ]);
    const [land] = tree[0]?.children ?? [];
    expect(land && 'children' in land ? land.children[2] : undefined).toStrictEqual({
      code: 'bgdc_dltb',
      name: '地类图斑',
      geoType: 'Polygon',
      yearList: [2022]
    });
    expect(tree[0]?.children[1]).toStrictEqual({ code: null, name: '海洋资源', children: [] });
  });

  it.each([
    ['几何类型是 null（2026-11-18 192.168.1.180 的 bgdc_dltb_czc）', { geoType: null }],
    ['几何类型不在 Polygon、Line、Point 之内', { geoType: 'MultiPolygon' }],
    ['年份列表为空', { yearList: [] }]
  ])('%s：只跳过这个图层，打一条警告，别的资源照常', async (_, broken) => {
    mockTree();
    const expected = await fetchResourceTree();
    const data = resourceTreeData();
    const land = required(data[0]?.children[0], '基础库下的土地资源');
    if (!('children' in land)) {
      throw new Error('土地资源应当是分类');
    }
    const layer = { code: 'bgdc_dltb_czc', name: 'DLTB_CZC', geoType: 'Polygon', resource: '土地资源', yearList: [2021] };
    const invalid = { ...layer, ...broken };
    land.children.splice(1, 0, invalid);
    mockTree(resourceTreeResponse(data));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(fetchResourceTree()).resolves.toStrictEqual(expected);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('资源树'), [invalid]);
  });

  it.each([
    ['分类的 children 不是数组', [{ code: null, name: '基础库', children: null }]],
    ['分类里有不是对象的节点', [{ code: null, name: '基础库', children: ['bgdc_dltb'] }]],
    ['不是数组', { code: null, name: '基础库', children: [] }]
  ])('%s：结构不对，整棵树格式不符', async (_, data) => {
    mockTree(resourceTreeResponse(data));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(fetchResourceTree()).rejects.toMatchObject({ kind: 'invalid-response' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('业务码不是 200：抛出 ApiError，不弹全局提示（失败由资源列表显示并重试）', async () => {
    const onError = vi.fn<(error: ApiError) => void>();
    configureHttp({ onError });
    mockTree({ code: 500, msg: '系统异常', success: false, data: null });

    await expect(fetchResourceTree()).rejects.toBeInstanceOf(ApiError);
    expect(onError).not.toHaveBeenCalled();
  });
});
