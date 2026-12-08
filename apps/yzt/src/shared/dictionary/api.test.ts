import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureHttp } from '../http/configure';
import {
  addDictionaryItem,
  addDictionaryNode,
  deleteDictionaryItem,
  deleteDictionaryNode,
  editDictionaryItem,
  editDictionaryNode,
  fetchDictionaryItems,
  fetchDictionaryTree
} from './api';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  configureHttp({});
});
afterAll(() => server.close());

describe('字典分类与字典接口', () => {
  it('GET /zd-category/tree 不带空 keyword，带关键词时透传 query 并解析两级树', async () => {
    const queries: string[] = [];
    server.use(
      mock.get('/backend/zd-category/tree', ({ request }) => {
        queries.push(new URL(request.url).search);
        return HttpResponse.json({
          code: 200,
          data: [
            {
              id: 'cat-1',
              name: '国土调查',
              parentId: null,
              children: [{ id: 'dict-1', name: '地类编码', parentId: 'cat-1', children: null }]
            },
            { id: 'cat-2', name: '空分类', parentId: null, children: null }
          ]
        });
      })
    );

    const all = await fetchDictionaryTree('   ');
    await fetchDictionaryTree('  分类一 ');

    expect(queries).toEqual(['', '?keyword=%E5%88%86%E7%B1%BB%E4%B8%80']);
    expect(all).toEqual([
      { id: 'cat-1', name: '国土调查', dictionaries: [{ id: 'dict-1', name: '地类编码', categoryId: 'cat-1' }] },
      { id: 'cat-2', name: '空分类', dictionaries: [] }
    ]);
  });

  it('增删改分类/字典发送约定的路径、方法和入参', async () => {
    const received: unknown[] = [];
    server.use(
      mock.post('/backend/zd-category/:action', async ({ request, params }) => {
        received.push({
          action: params.action,
          query: new URL(request.url).searchParams.get('id'),
          body: await request.text()
        });
        return HttpResponse.json({ code: 200, data: true });
      })
    );

    await addDictionaryNode({ name: '子分类', parentId: null });
    await editDictionaryNode({ id: 'cat-1', name: '子分类改名', parentId: 'root' });
    await deleteDictionaryNode('cat / &?');

    expect(received).toEqual([
      { action: 'add', query: null, body: JSON.stringify({ name: '子分类', parentId: null }) },
      { action: 'edit', query: null, body: JSON.stringify({ id: 'cat-1', name: '子分类改名', parentId: 'root' }) },
      { action: 'delete', query: 'cat / &?', body: '' }
    ]);
  });
});

describe('字典项接口', () => {
  it('GET /type/item/list 按 xh 升序稳定排序，空 pdm 转为 null，null dm 与 bz 转为空串', async () => {
    const received: (string | null)[] = [];
    server.use(
      mock.get('/backend/type/item/list', ({ request }) => {
        received.push(new URL(request.url).searchParams.get('categoryId'));
        return HttpResponse.json({
          code: 200,
          data: [
            { id: 'i-2', categoryId: 'dict-1', mc: '水田', dm: '0101', xh: 2, bz: null, pdm: '01' },
            { id: 'i-3', categoryId: 'dict-1', mc: '无代码项', dm: null, xh: 3, bz: null, pdm: null },
            { id: 'i-1', categoryId: 'dict-1', mc: '耕地', dm: '01', xh: 1, bz: '一级类', pdm: '' }
          ]
        });
      })
    );

    const items = await fetchDictionaryItems('dict-1');

    expect(received).toEqual(['dict-1']);
    expect(items).toEqual([
      { id: 'i-1', categoryId: 'dict-1', parentCode: null, name: '耕地', code: '01', sort: 1, remark: '一级类' },
      { id: 'i-2', categoryId: 'dict-1', parentCode: '01', name: '水田', code: '0101', sort: 2, remark: '' },
      { id: 'i-3', categoryId: 'dict-1', parentCode: null, name: '无代码项', code: '', sort: 3, remark: '' }
    ]);
  });

  it('增删改字典项发送约定的路径和参数；非法结构不降级为空列表', async () => {
    const received: unknown[] = [];
    server.use(
      mock.post('/backend/type/item/:action', async ({ request, params }) => {
        received.push({
          action: params.action,
          query: new URL(request.url).searchParams.get('id'),
          body: await request.text()
        });
        return HttpResponse.json({ code: 200, data: null });
      }),
      mock.get('/backend/type/item/list', () => HttpResponse.json({ code: 200, data: [{ mc: '缺字段' }] }))
    );

    await addDictionaryItem({ categoryId: 'dict-1', mc: '字典项一', dm: 'zdx', xh: 1, bz: '备注', pdm: null });
    await addDictionaryItem({ categoryId: 'dict-1', mc: '无代码项', dm: null, xh: 2, bz: '', pdm: null });
    await editDictionaryItem({ id: 'i-1', categoryId: 'dict-1', mc: '字典项二', dm: 'zdx', xh: 2, bz: '', pdm: '01' });
    await deleteDictionaryItem('item / &?');

    expect(received).toEqual([
      {
        action: 'add',
        query: null,
        body: JSON.stringify({ categoryId: 'dict-1', mc: '字典项一', dm: 'zdx', xh: 1, bz: '备注', pdm: null })
      },
      {
        action: 'add',
        query: null,
        body: JSON.stringify({ categoryId: 'dict-1', mc: '无代码项', dm: null, xh: 2, bz: '', pdm: null })
      },
      {
        action: 'edit',
        query: null,
        body: JSON.stringify({ id: 'i-1', categoryId: 'dict-1', mc: '字典项二', dm: 'zdx', xh: 2, bz: '', pdm: '01' })
      },
      { action: 'delete', query: 'item / &?', body: '' }
    ]);
    await expect(fetchDictionaryItems('dict-1')).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('读取接口传递取消信号且不触发全局错误提示', async () => {
    const onError = vi.fn<() => void>();
    configureHttp({ onError });
    const controller = new AbortController();
    controller.abort();

    await expect(fetchDictionaryTree(undefined, controller.signal)).rejects.toMatchObject({ kind: 'canceled' });
    await expect(fetchDictionaryItems('dict-1', controller.signal)).rejects.toMatchObject({ kind: 'canceled' });
    expect(onError).not.toHaveBeenCalled();
  });
});
