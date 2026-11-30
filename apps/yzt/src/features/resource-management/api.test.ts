import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureHttp } from '@/shared/http/configure';
import { ApiError } from '@/shared/http/errors';
import {
  changeResourceDirectory, fetchResourceDetail, fetchResourceDirectory, fetchResourcePage, fetchResourceYears,
  saveResourceDetail, setResourceStatus
} from './api';
import { resourceDetailResponse, resourceDirectoryResponse, resourcePageResponse, resourceYearsResponse } from './test-data';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  configureHttp({});
});
afterAll(() => server.close());

describe('资源启停接口', () => {
  it('POST query 同时传编码后的 ID 和字符串状态，不带正文且沿用鉴权头', async () => {
    const received: unknown[] = [];
    configureHttp({ getHeaders: () => ({ Authorization: 'resource-session' }) });
    server.use(mock.post('/backend/resource-management/layer/status', async ({ request }) => {
      received.push({
        query: Object.fromEntries(new URL(request.url).searchParams),
        body: await request.text(),
        authorization: request.headers.get('Authorization')
      });
      return HttpResponse.json({ code: 200 });
    }));
    await setResourceStatus('图层 / &?', true);
    await setResourceStatus('图层 / &?', false);
    expect(received).toEqual([
      { query: { id: '图层 / &?', status: 'true' }, body: '', authorization: 'resource-session' },
      { query: { id: '图层 / &?', status: 'false' }, body: '', authorization: 'resource-session' }
    ]);
  });

  it('启停失败保留服务端原因，交给页面提示', async () => {
    const onError = vi.fn<() => void>();
    configureHttp({ onError });
    server.use(mock.post('/backend/resource-management/layer/status', () =>
      HttpResponse.json({ code: 500, msg: '图层状态修改失败' })));
    await expect(setResourceStatus('layer-1', false)).rejects.toMatchObject({ kind: 'business', message: '图层状态修改失败' });
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('资源详情接口', () => {
  it('GET 用 query ID，保留属性的 null 和扩展字段；PUT 同时传编码参数和数组正文', async () => {
    const id = '资源 / &?';
    const received: unknown[] = [];
    const response = resourceDetailResponse(id);
    server.use(
      mock.get('/backend/resource-management/layer/struct', ({ request }) => {
        received.push(new URL(request.url).searchParams.get('id'));
        return HttpResponse.json(response);
      }),
      mock.put('/backend/resource-management/layer/edit-struct', async ({ request }) => {
        received.push({ query: Object.fromEntries(new URL(request.url).searchParams), body: await request.json() });
        return HttpResponse.json({ code: 200 });
      })
    );
    const detail = await fetchResourceDetail(id);
    expect(detail.attributes).toEqual(response.data.attributes);
    await saveResourceDetail({ id, resourceName: '水 / &? 资源', attributes: detail.attributes });
    expect(received).toEqual([id, { query: { id, resourceName: '水 / &? 资源' }, body: response.data.attributes }]);
  });

  it('错误身份和损坏的属性不能进入编辑缓存，空属性表合法', async () => {
    server.use(mock.get('/backend/resource-management/layer/struct', () =>
      HttpResponse.json(resourceDetailResponse('other'))));
    await expect(fetchResourceDetail('layer-1')).rejects.toMatchObject({ kind: 'invalid-response' });
    server.use(mock.get('/backend/resource-management/layer/struct', () =>
      HttpResponse.json({ code: 200, data: { ...resourceDetailResponse().data, attributes: [{ code: 'broken' }] } })));
    await expect(fetchResourceDetail('layer-1')).rejects.toMatchObject({ kind: 'invalid-response' });
    server.use(mock.get('/backend/resource-management/layer/struct', () =>
      HttpResponse.json({ code: 200, data: { ...resourceDetailResponse().data, attributes: [] } })));
    expect((await fetchResourceDetail('layer-1')).attributes).toEqual([]);
  });

  it('保存失败沿用服务端原因，不弹全局重复提示', async () => {
    const onError = vi.fn<() => void>();
    configureHttp({ onError });
    server.use(mock.put('/backend/resource-management/layer/edit-struct', () =>
      HttpResponse.json({ code: 500, msg: '属性保存失败' })));
    await expect(saveResourceDetail({ id: 'layer-1', resourceName: '土地资源', attributes: [] }))
      .rejects.toMatchObject({ kind: 'business', message: '属性保存失败' });
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('资源目录写接口', () => {
  it('新增传完整旧业务参数（顶层的上级是 null），重命名仅传 id/name，调整传 ids/parentId，删除使用 query 且无 body', async () => {
    const received: unknown[] = [];
    server.use(mock.post('/backend/resource-management/menu/:action', async ({ request, params }) => {
      received.push({ action: params.action, query: new URL(request.url).searchParams.get('id'), body: await request.text() });
      return HttpResponse.json({ code: 200, data: null });
    }));
    await changeResourceDirectory({ kind: 'add', parentId: 'base', name: '水 / 土资源', sort: 3 });
    await changeResourceDirectory({ kind: 'add', parentId: null, name: '顶层目录', sort: 0 });
    await changeResourceDirectory({ kind: 'rename', id: 'land', name: '新名称' });
    await changeResourceDirectory({ kind: 'move', ids: ['land', 'water'], parentId: null });
    await changeResourceDirectory({ kind: 'remove', id: '目录 / &?' });
    expect(received).toEqual([
      {
        action: 'add',
        query: null,
        body: JSON.stringify({
          name: '水 / 土资源',
          code: '水 / 土资源',
          parentId: 'base',
          public: false,
          sort: 3,
          children: []
        })
      },
      {
        action: 'add',
        query: null,
        body: JSON.stringify({ name: '顶层目录', code: '顶层目录', parentId: null, public: false, sort: 0, children: [] })
      },
      { action: 'edit', query: null, body: JSON.stringify({ id: 'land', name: '新名称' }) },
      { action: 'move', query: null, body: JSON.stringify({ ids: ['land', 'water'], parentId: null }) },
      { action: 'delete', query: '目录 / &?', body: '' }
    ]);
  });

  it('成功不假设 data 的形状；业务失败保留服务端原因且不重复全局提示', async () => {
    const onError = vi.fn<() => void>();
    configureHttp({ onError });
    server.use(mock.post('/backend/resource-management/menu/add', () => HttpResponse.json({ code: 200 })));
    await expect(changeResourceDirectory({ kind: 'add', parentId: 'base', name: '新目录', sort: 0 })).resolves.toBeUndefined();
    server.use(mock.post('/backend/resource-management/menu/add', () =>
      HttpResponse.json({ code: 500, msg: '同名目录不允许新增' })));
    await expect(changeResourceDirectory({ kind: 'add', parentId: 'base', name: '新目录', sort: 0 }))
      .rejects.toMatchObject({ kind: 'business', message: '同名目录不允许新增' });
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('资源管理读取接口', () => {
  it('目录保留层级、接口顺序及空分组，允许可选图标和 null code', async () => {
    server.use(mock.get('/backend/resource-center/tree', () => HttpResponse.json(resourceDirectoryResponse())));

    const tree = await fetchResourceDirectory();

    expect(tree.map(node => node.id)).toEqual(['base', 'public', 'three']);
    expect(tree[0]).toMatchObject({ parentId: null, code: null });
    expect(tree[0]?.children?.map(node => node.id)).toEqual(['land', 'water']);
    expect(tree[0]?.children?.[0]).toMatchObject({ children: null, iconSelected: '土地资源1@1x.png' });
    expect(tree[2]).toMatchObject({ id: 'three', children: null });
  });

  it('年份直接使用字符串 label/value 和后端顺序，丢弃未使用字段', async () => {
    server.use(mock.get('/backend/resource-center/year/list', () => HttpResponse.json(resourceYearsResponse())));

    await expect(fetchResourceYears()).resolves.toEqual([
      { label: '2025', value: '2025' }, { label: '2024', value: '2024' }, { label: '2023', value: '2023' }
    ]);
  });

  it('列表通过 POST JSON 传目录名称、页码与筛选，沿用 shared 的鉴权头', async () => {
    const received: unknown[] = [];
    configureHttp({ getHeaders: () => ({ Authorization: 'test-resource-session' }) });
    server.use(mock.post('/backend/resource-management/layer/page', async ({ request }) => {
      received.push({
        body: await request.json(),
        query: new URL(request.url).search,
        authorization: request.headers.get('Authorization'),
        contentType: request.headers.get('Content-Type')
      });
      return HttpResponse.json(resourcePageResponse({ pageNum: 2 }));
    }));

    await fetchResourcePage({ resource: '土地资源', pageNum: 2, pageSize: 10, layerName: '地类图斑', year: '2024' });
    await fetchResourcePage({ resource: '水资源', pageNum: 1, pageSize: 20, layerName: undefined, year: undefined });

    expect(received).toEqual([
      { body: { resource: '土地资源', pageNum: 2, pageSize: 10, layerName: '地类图斑', year: '2024' },
        query: '', authorization: 'test-resource-session', contentType: 'application/json' },
      { body: { resource: '水资源', pageNum: 1, pageSize: 20 },
        query: '', authorization: 'test-resource-session', contentType: 'application/json' }
    ]);
  });

  it('解析数字年份、布尔切片和字符串启停，不把 false 字符串当真', async () => {
    server.use(mock.post('/backend/resource-management/layer/page', () => HttpResponse.json(resourcePageResponse())));

    const page = await fetchResourcePage({ resource: '土地资源', pageNum: 1, pageSize: 10 });

    expect(page).toMatchObject({ total: 24, pageNum: 1, pageSize: 10, pages: 3 });
    expect(page.list[0]).toEqual({
      id: '土地资源-1', name: '土地资源记录1', year: 2025, datasetName: '年度调查数据集', resourceName: '土地资源',
      layerCode: 'LAYER_1', datasetCode: 'DATASET', hasSlice: false, enabled: true
    });
    expect(page.list[1]?.hasSlice).toBe(true);
    expect(page.list[2]?.enabled).toBe(false);
  });

  it('保留后端修正后的 pageNum，接受 pages=0 的空结果', async () => {
    server.use(mock.post('/backend/resource-management/layer/page', () =>
      HttpResponse.json(resourcePageResponse({ pageNum: 999, total: 21 }))));
    await expect(fetchResourcePage({ resource: '土地资源', pageNum: 999, pageSize: 10 }))
      .resolves.toMatchObject({ pageNum: 3, pages: 3, total: 21, list: [{ id: '土地资源-21' }] });

    server.use(mock.post('/backend/resource-management/layer/page', () =>
      HttpResponse.json(resourcePageResponse({ total: 0 }))));
    await expect(fetchResourcePage({ resource: '气象', pageNum: 1, pageSize: 10 }))
      .resolves.toEqual({ pageNum: 1, pageSize: 10, pages: 0, total: 0, list: [] });
  });

  it.each([
    ['目录结构错误', '/backend/resource-center/tree', fetchResourceDirectory, { code: 200, data: [{ name: '缺少 ID' }] }],
    ['年份结构错误', '/backend/resource-center/year/list', fetchResourceYears,
      { code: 200, data: [{ label: '2025', value: 2025 }] }]
  ] as const)('%s 不降级为空数据', async (_name, url, fetchData, response) => {
    server.use(mock.get(url, () => HttpResponse.json(response)));
    await expect(fetchData()).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('列表字段或分页结构不合法时抛出 invalid-response', async () => {
    const response = resourcePageResponse();
    server.use(mock.post('/backend/resource-management/layer/page', () => HttpResponse.json({
      ...response, data: { ...response.data, list: [{ ...response.data.list[0], enable: 'unknown' }] }
    })));
    await expect(fetchResourcePage({ resource: '土地资源', pageNum: 1, pageSize: 10 }))
      .rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('业务失败由页面处理，但 silent 不绕过 401 会话处理', async () => {
    const onError = vi.fn<() => void>();
    const onUnauthorized = vi.fn<() => void>();
    configureHttp({ onError, onUnauthorized });
    server.use(mock.get('/backend/resource-center/tree', () => HttpResponse.json({ code: 500, msg: '目录加载失败' })));
    const error = await fetchResourceDirectory().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'business', message: '目录加载失败' });
    expect(onError).not.toHaveBeenCalled();

    server.use(mock.get('/backend/resource-center/year/list', () => HttpResponse.json({ code: 401 })));
    await expect(fetchResourceYears()).rejects.toMatchObject({ kind: 'unauthorized' });
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it.each([
    ['目录', fetchResourceDirectory],
    ['年份', fetchResourceYears],
    ['列表', (signal: AbortSignal) => fetchResourcePage({ resource: '土地资源', pageNum: 1, pageSize: 10 }, signal)]
  ] as const)('%s 传递取消信号，不产生普通错误或会话提示', async (_name, fetchData) => {
    const onError = vi.fn<() => void>();
    const onUnauthorized = vi.fn<() => void>();
    configureHttp({ onError, onUnauthorized });
    const controller = new AbortController();
    controller.abort();

    await expect(fetchData(controller.signal)).rejects.toMatchObject({ kind: 'canceled' });
    expect(onError).not.toHaveBeenCalled();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
