import { getAdapter } from 'axios';
import { delay, HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';
import { http } from './client';
import { configureHttp, type HttpHooks } from './configure';
import { ApiError } from './errors';

const server = setupServer();
const userSchema = z.object({ name: z.string() });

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

// 捕获请求抛出的 ApiError，便于逐项断言
async function catchApiError(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason
  );
  if (!(error instanceof ApiError)) {
    throw new Error('预期抛出 ApiError');
  }
  return error;
}

function setupHooks() {
  const hooks = {
    onError: vi.fn<(error: ApiError) => void>(),
    onUnauthorized: vi.fn<NonNullable<HttpHooks['onUnauthorized']>>()
  };
  configureHttp(hooks);
  return hooks;
}

describe('http 成功', () => {
  it('返回按 schema 校验后的 data，类型由 schema 推断', async () => {
    server.use(mock.get('/backend/user', () => HttpResponse.json({ code: 200, msg: 'ok', data: { name: '张三' } })));

    const user = await http.get('/user', { schema: userSchema });

    expect(user).toEqual({ name: '张三' });
    expectTypeOf(user).toEqualTypeOf<{ name: string }>();
  });

  it('附加 getHeaders 返回的请求头和查询参数', async () => {
    configureHttp({ getHeaders: () => ({ token: 'abc' }) });
    server.use(
      mock.get('/backend/echo', ({ request }) => {
        const { searchParams } = new URL(request.url);
        return HttpResponse.json({
          code: 200,
          data: { token: request.headers.get('token'), year: searchParams.get('year') }
        });
      })
    );

    const result = await http.get('/echo', {
      schema: z.object({ token: z.string().nullable(), year: z.string().nullable() }),
      query: { year: 2026 }
    });

    expect(result).toEqual({ token: 'abc', year: '2026' });
  });

  it('post 发送 JSON 请求体', async () => {
    server.use(
      mock.post('/backend/users', async ({ request }) =>
        HttpResponse.json({ code: 200, data: await request.json() })
      )
    );

    const created = await http.post('/users', { name: '李四' }, { schema: userSchema });

    expect(created).toEqual({ name: '李四' });
  });
});

describe('http 失败', () => {
  it('业务码不是 200：business，提示后端的 msg', async () => {
    const hooks = setupHooks();
    server.use(mock.get('/backend/user', () => HttpResponse.json({ code: 500, msg: '图层不存在' })));

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error).toMatchObject({ kind: 'business', code: 500, message: '图层不存在' });
    expect(hooks.onError).toHaveBeenCalledWith(error);
  });

  it('业务码 401：unauthorized，只触发 onUnauthorized', async () => {
    const hooks = setupHooks();
    server.use(mock.get('/backend/user', () => HttpResponse.json({ code: 401, msg: '用户未登录' })));

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error).toMatchObject({ kind: 'unauthorized', message: '登录状态已过期，请重新登录' });
    expect(hooks.onUnauthorized).toHaveBeenCalledWith(error, { headers: {} });
    expect(hooks.onError).not.toHaveBeenCalled();
  });

  it('silent 不影响 onUnauthorized', async () => {
    const hooks = setupHooks();
    server.use(mock.get('/backend/user', () => HttpResponse.json({ code: 401, msg: '用户未登录' })));

    await catchApiError(http.get('/user', { schema: userSchema, silent: true }));

    expect(hooks.onUnauthorized).toHaveBeenCalledOnce();
  });

  it('HTTP 401：同样是 unauthorized', async () => {
    const hooks = setupHooks();
    server.use(mock.get('/backend/user', () => new HttpResponse(null, { status: 401 })));

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error).toMatchObject({ kind: 'unauthorized', status: 401 });
    expect(hooks.onUnauthorized).toHaveBeenCalledOnce();
  });

  it('onUnauthorized 收到的是请求发出时附加的请求头', async () => {
    const hooks = setupHooks();
    let token = 'old';
    configureHttp({ ...hooks, getHeaders: () => ({ token }) });
    server.use(
      mock.get('/backend/user', async () => {
        await delay(20);
        return HttpResponse.json({ code: 401, msg: '用户未登录' });
      })
    );

    const pending = catchApiError(http.get('/user', { schema: userSchema }));
    token = 'new';
    const error = await pending;

    expect(hooks.onUnauthorized).toHaveBeenCalledWith(error, { headers: { token: 'old' } });
  });

  it('登录凭据已过期：不发出请求，按 unauthorized 处理', async () => {
    const hooks = setupHooks();
    configureHttp({ ...hooks, getHeaders: () => ({ token: 'expired' }), isCredentialExpired: () => true });
    const requests: string[] = [];
    server.use(
      mock.get('/backend/user', ({ request }) => {
        requests.push(request.url);
        return HttpResponse.json({ code: 200, data: { name: '张三' } });
      })
    );

    const error = await catchApiError(http.get('/user', { schema: userSchema, silent: true }));

    expect(requests).toEqual([]);
    expect(error).toMatchObject({ kind: 'unauthorized', message: '登录状态已过期，请重新登录', url: '/user' });
    expect(hooks.onUnauthorized).toHaveBeenCalledWith(error, { headers: { token: 'expired' } });
    expect(hooks.onError).not.toHaveBeenCalled();
  });

  it('HTTP 状态码错误：http，没有 msg 时按状态码提示', async () => {
    setupHooks();
    server.use(mock.get('/backend/user', () => new HttpResponse(null, { status: 404 })));

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error).toMatchObject({ kind: 'http', status: 404, message: '请求错误，未找到该资源' });
  });

  it('HTTP 状态码错误：响应体有 msg 时优先使用', async () => {
    server.use(mock.get('/backend/user', () => HttpResponse.json({ msg: '数据库连接失败' }, { status: 500 })));

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error).toMatchObject({ kind: 'http', status: 500, message: '数据库连接失败' });
  });

  it('data 不符合 schema：invalid-response', async () => {
    server.use(mock.get('/backend/user', () => HttpResponse.json({ code: 200, data: { name: 1 } })));

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error.kind).toBe('invalid-response');
  });

  it('响应没有外层结构：invalid-response', async () => {
    server.use(mock.get('/backend/user', () => HttpResponse.json({ name: '张三' })));

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error.kind).toBe('invalid-response');
  });

  it('网络错误：network', async () => {
    server.use(mock.get('/backend/user', () => HttpResponse.error()));

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error).toMatchObject({ kind: 'network', message: '网络出现问题，请稍后再试' });
  });

  it('超时：timeout', async () => {
    server.use(
      mock.get('/backend/user', async () => {
        await delay(200);
        return HttpResponse.json({ code: 200, data: { name: '张三' } });
      })
    );

    const error = await catchApiError(http.get('/user', { schema: userSchema, timeout: 20 }));

    expect(error.kind).toBe('timeout');
  });

  it('取消：canceled，不触发任何回调', async () => {
    const hooks = setupHooks();
    server.use(
      mock.get('/backend/user', async () => {
        await delay(200);
        return HttpResponse.json({ code: 200, data: { name: '张三' } });
      })
    );
    const controller = new AbortController();

    const pending = catchApiError(http.get('/user', { schema: userSchema, signal: controller.signal }));
    controller.abort();
    const error = await pending;

    expect(error.kind).toBe('canceled');
    expect(hooks.onError).not.toHaveBeenCalled();
    expect(hooks.onUnauthorized).not.toHaveBeenCalled();
  });

  it('传入已经取消的 signal：不发请求，直接 canceled', async () => {
    const controller = new AbortController();
    controller.abort();

    // 没有注册任何接口，真的发出请求会因 onUnhandledRequest: 'error' 而失败
    const error = await catchApiError(http.get('/user', { schema: userSchema, signal: controller.signal }));

    expect(error.kind).toBe('canceled');
  });

  it('silent 请求不触发 onError', async () => {
    const hooks = setupHooks();
    server.use(mock.get('/backend/user', () => HttpResponse.json({ code: 500, msg: '图层不存在' })));

    await catchApiError(http.get('/user', { schema: userSchema, silent: true }));

    expect(hooks.onError).not.toHaveBeenCalled();
  });
});

describe('没有信封的接口（envelope: false）', () => {
  const pageSchema = z.object({ total: z.number(), list: z.array(userSchema) });

  it('成功时整体按 schema 校验：对象和数组都可以', async () => {
    server.use(
      mock.get('/backend/page', () => HttpResponse.json({ total: 1, list: [{ name: '张三' }], pageNum: 1 })),
      mock.get('/backend/list', () => HttpResponse.json([{ name: '李四' }]))
    );

    const page = await http.get('/page', { schema: pageSchema, envelope: false });
    const list = await http.get('/list', { schema: z.array(userSchema), envelope: false });

    expect(page).toStrictEqual({ total: 1, list: [{ name: '张三' }] });
    expect(list).toStrictEqual([{ name: '李四' }]);
  });

  it('出错时返回的信封按业务错误处理：业务码不是 200', async () => {
    const hooks = setupHooks();
    server.use(
      mock.get('/backend/failed', () => HttpResponse.json({ success: false, code: 500, data: null, msg: '系统异常' })),
      mock.get('/backend/coded', () => HttpResponse.json({ code: 500, msg: '查询失败' }))
    );

    const failed = await catchApiError(http.get('/failed', { schema: pageSchema, envelope: false }));
    const coded = await catchApiError(http.get('/coded', { schema: pageSchema, envelope: false }));

    expect([failed.kind, failed.code, failed.message]).toStrictEqual(['business', 500, '系统异常']);
    expect([coded.kind, coded.code, coded.message]).toStrictEqual(['business', 500, '查询失败']);
    expect(hooks.onError).toHaveBeenCalledTimes(2);
  });

  it('业务码 401 仍按 unauthorized 处理；返回体不符合 schema 时是 invalid-response', async () => {
    const hooks = setupHooks();
    server.use(
      mock.get('/backend/expired', () => HttpResponse.json({ code: 401, msg: '登录已过期' })),
      mock.get('/backend/page', () => HttpResponse.json({ total: '1', list: [] }))
    );

    const expired = await catchApiError(http.get('/expired', { schema: pageSchema, envelope: false }));
    const invalid = await catchApiError(http.get('/page', { schema: pageSchema, envelope: false }));

    expect(expired.kind).toBe('unauthorized');
    expect(hooks.onUnauthorized).toHaveBeenCalledOnce();
    expect(invalid.kind).toBe('invalid-response');
  });

  it('默认仍要求信封：没有信封的成功返回是 invalid-response', async () => {
    server.use(mock.get('/backend/page', () => HttpResponse.json({ total: 1, list: [] })));

    const error = await catchApiError(http.get('/page', { schema: pageSchema }));

    expect(error.kind).toBe('invalid-response');
  });
});

type Adapter = NonNullable<HttpHooks['mock']>['adapter'];

// 演示的 Mock 自己回答：返回体原样交给 axios
const respond =
  (body: unknown): Adapter =>
  config =>
    Promise.resolve({ data: body, status: 200, statusText: 'OK', headers: {}, config });

function setupMock(adapter: Adapter) {
  const hooks = { ...setupHooks(), getHeaders: () => ({ token: 'abc' }), mock: { adapter, mapUrl: () => null } };
  configureHttp(hooks);
  return hooks;
}

describe('演示的 Mock（HttpHooks.mock）', () => {
  it('请求交给它的适配器，不发出真实请求；请求头、查询参数和取消信号照常带上，返回体照常解析', async () => {
    // 没有注册任何接口：请求真的发出时 MSW 按 onUnhandledRequest: 'error' 报错
    const adapter = vi.fn<Adapter>(respond({ code: 200, data: { name: '演示' } }));
    setupMock(adapter);

    const user = await http
      .get('/user', { schema: userSchema, query: { year: 2026 } })
      .catch((error: unknown) => error);

    expect(adapter).toHaveBeenCalledOnce();
    expect(user).toEqual({ name: '演示' });
    const [config] = adapter.mock.calls[0] ?? [];
    expect(config?.url).toBe('/user');
    expect(config?.params).toEqual({ year: 2026 });
    expect(config?.headers.get('token')).toBe('abc');
    expect(config?.signal).toBeInstanceOf(AbortSignal);
  });

  it('登录已过期时照旧不发出请求：适配器不被调用，按 unauthorized 处理', async () => {
    const adapter = vi.fn<Adapter>(respond({ code: 200, data: { name: '演示' } }));
    const hooks = setupMock(adapter);
    configureHttp({ ...hooks, isCredentialExpired: () => true });

    const error = await catchApiError(http.get('/user', { schema: userSchema }));

    expect(error.kind).toBe('unauthorized');
    expect(adapter).not.toHaveBeenCalled();
    expect(hooks.onUnauthorized).toHaveBeenCalledOnce();
  });

  it('适配器回的失败信封照常按业务错误处理和提示', async () => {
    const hooks = setupMock(respond({ code: 500, msg: 'Mock 没有实现' }));

    const error = await catchApiError(http.get('/page', { schema: z.unknown(), envelope: false }));

    expect(error).toMatchObject({ kind: 'business', code: 500, message: 'Mock 没有实现' });
    expect(hooks.onError).toHaveBeenCalledWith(error);
  });

  it('调用方取消时适配器拿到的信号随之中止，结果是 canceled，不提示', async () => {
    let received: AbortSignal | undefined;
    const hooks = setupMock(
      config =>
        new Promise((_, reject) => {
          received = config.signal instanceof AbortSignal ? config.signal : undefined;
          received?.addEventListener('abort', () => reject(new Error('已中止')), { once: true });
        })
    );
    const controller = new AbortController();

    const pending = catchApiError(http.get('/user', { schema: userSchema, signal: controller.signal }));
    controller.abort();
    const error = await pending;

    expect(received?.aborted).toBe(true);
    expect(error.kind).toBe('canceled');
    expect(hooks.onError).not.toHaveBeenCalled();
  });

  it('适配器可以把请求交给默认的适配器：照常发出', async () => {
    setupMock(config => getAdapter(['xhr', 'fetch'])(config));
    server.use(mock.get('/backend/user', () => HttpResponse.json({ code: 200, data: { name: '张三' } })));

    await expect(http.get('/user', { schema: userSchema })).resolves.toEqual({ name: '张三' });
  });
});
