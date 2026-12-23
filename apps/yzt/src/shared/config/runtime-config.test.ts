import { HttpResponse, type JsonBodyType, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../http/errors';
import { DEFAULT_RUNTIME_CONFIG, fetchRuntimeConfig } from './runtime-config';

const server = setupServer();
const FILE_URL = '*/runtime-config.json';
const VALID_KEY = '0123456789abcdef0123456789abcdef';

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

describe('fetchRuntimeConfig（ADR 0198）', () => {
  it('读发布目录的文件，不经过 /backend，每次带时间戳绕过缓存', async () => {
    const requests: URL[] = [];
    let body: JsonBodyType = { tianditu: null };
    server.use(
      mock.get(FILE_URL, ({ request }) => {
        requests.push(new URL(request.url));
        return HttpResponse.json(body);
      })
    );

    await expect(fetchRuntimeConfig()).resolves.toStrictEqual({ tianditu: null });
    body = { tianditu: { key: VALID_KEY } };
    await expect(fetchRuntimeConfig()).resolves.toStrictEqual({ tianditu: { key: VALID_KEY } });
    expect(requests.map(url => url.pathname)).toStrictEqual(['/runtime-config.json', '/runtime-config.json']);
    expect(requests.every(url => url.searchParams.has('t'))).toBe(true);
  });

  it.each<[string, () => Response]>([
    ['文件缺失', () => new HttpResponse(null, { status: 404 })],
    ['nginx 回退成 index.html', () => HttpResponse.html('<!doctype html><title>现状图</title>')],
    ['空对象缺少 tianditu', () => HttpResponse.json({})],
    ['多余的未知字段', () => HttpResponse.json({ tianditu: null, extra: true })],
    ['天地图 key 少一位', () => HttpResponse.json({ tianditu: { key: 'a'.repeat(31) } })],
    ['天地图 key 多一位', () => HttpResponse.json({ tianditu: { key: 'a'.repeat(33) } })],
    ['天地图 key 含非十六进制字符', () => HttpResponse.json({ tianditu: { key: 'g'.repeat(32) } })],
    ['网络失败', () => HttpResponse.error()]
  ])('%s：打印警告并回退到内网默认（不请求天地图）', async (_, respond) => {
    server.use(mock.get(FILE_URL, respond));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(fetchRuntimeConfig()).resolves.toStrictEqual(DEFAULT_RUNTIME_CONFIG);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('请求被取消时照样抛出，不当成读取失败', async () => {
    server.use(mock.get(FILE_URL, () => HttpResponse.json({ tianditu: { key: VALID_KEY } })));
    using warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const controller = new AbortController();
    controller.abort();

    await expect(fetchRuntimeConfig(controller.signal)).rejects.toBeInstanceOf(ApiError);
    expect(warn).not.toHaveBeenCalled();
  });
});
