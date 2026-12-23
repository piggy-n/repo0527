// @vitest-environment node
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { diffModels, entriesOf, parseCatalog, rangeProblems, runCheck } from './check.ts';

const CATALOG = JSON.stringify({
  models: [
    { id: 'oblique-a', tileset: 'xuzhou/3dtiles/a/tileset.json' },
    {
      id: 'white-b',
      effects: [
        { id: 'plain', tileset: 'suzhou/3dtiles/b/plain/tileset.json' },
        { id: 'tech', tileset: 'suzhou/3dtiles/b/tech/tileset.json' }
      ]
    },
    { id: 'splat-c', lcc2: 'xuzhou/lcc2/c/c.lcc2' }
  ]
});

let closing: (() => Promise<void>) | undefined;

async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  closing = () => new Promise<void>(resolve => server.close(() => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('没有拿到端口');
  }
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await closing?.();
  closing = undefined;
});

function serveRange(request: IncomingMessage, response: ServerResponse, options: { status?: number; etag?: string; gzip?: boolean } = {}) {
  const { status = 206, etag = '"same"', gzip = false } = options;
  const total = 4 * 1024 * 1024;
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
  if (status === 200 || !range) {
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', ETag: etag });
    response.end(Buffer.alloc(16));
    return;
  }
  const start = Number(range[1]);
  const end = Number(range[2]);
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'Content-Range': `bytes ${start}-${end}/${total}`,
    ETag: etag
  };
  if (gzip) {
    headers['Content-Encoding'] = 'gzip';
  }
  response.writeHead(status, headers);
  response.end(Buffer.alloc(end - start + 1));
}

describe('3dt:check（ADR 0198）', () => {
  it('解析清单和模型入口、计算清单差异', () => {
    const models = parseCatalog(`\uFEFF${CATALOG}`);
    expect(models).toHaveLength(3);
    expect(models.flatMap(entriesOf).map(entry => entry.label)).toStrictEqual([
      'oblique-a',
      'white-b/plain',
      'white-b/tech',
      'splat-c'
    ]);
    expect(diffModels([models[0], { id: 'extra' }], [models[0], models[2]])).toStrictEqual({
      onlyOnServer: ['extra'],
      onlyExpected: ['splat-c'],
      changed: []
    });
  });

  it('清单一致、入口齐全且 LCC2 支持 Range 时检查通过', async () => {
    const origin = await startServer((request, response) => {
      const path = request.url ?? '';
      if (path === '/3dt/manifest.json') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(CATALOG);
      } else if (path === '/3dt/xuzhou/lcc2/c/c.lcc2') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ root: { splatFiles: ['data/0_0.sog'] } }));
      } else if (path === '/3dt/xuzhou/lcc2/c/data/0_0.sog') {
        serveRange(request, response);
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{}');
      }
    });

    const lines: string[] = [];
    const ok = await runCheck({ catalogText: CATALOG, origin, allowMissing: false, timeout: 5000, log: line => lines.push(line) });

    expect(ok).toBe(true);
    expect(lines.join('\n')).toContain('与仓库全集一致（3 个模型）');
    expect(lines.join('\n')).toContain('检查通过');
  });

  it('缺少部分模型时默认失败；带 --allow-missing 时通过并列出未部署模型', async () => {
    const origin = await startServer((request, response) => {
      const path = request.url ?? '';
      if (path === '/3dt/manifest.json') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(CATALOG);
      } else if (path === '/3dt/xuzhou/3dtiles/a/tileset.json') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{}');
      } else if (path.startsWith('/3dt/suzhou/')) {
        response.writeHead(404);
        response.end();
      } else {
        response.writeHead(200, { 'Content-Type': 'text/html' });
        response.end('<!doctype html>');
      }
    });

    const strictLines: string[] = [];
    expect(
      await runCheck({ catalogText: CATALOG, origin, allowMissing: false, timeout: 5000, log: line => strictLines.push(line) })
    ).toBe(false);

    const partialLines: string[] = [];
    expect(
      await runCheck({ catalogText: CATALOG, origin, allowMissing: true, timeout: 5000, log: line => partialLines.push(line) })
    ).toBe(true);
    expect(partialLines.join('\n')).toContain('未部署的模型（2/3）：white-b、splat-c');
  });

  it('带 --allow-missing 但全集一个都取不到时仍失败（防止漏配 /3dt/ alias）', async () => {
    const origin = await startServer((request, response) => {
      if (request.url === '/3dt/manifest.json') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(CATALOG);
      } else {
        response.writeHead(404);
        response.end();
      }
    });

    const lines: string[] = [];
    expect(
      await runCheck({ catalogText: CATALOG, origin, allowMissing: true, timeout: 5000, log: line => lines.push(line) })
    ).toBe(false);
    expect(lines.join('\n')).toContain('全集里的模型在这台服务器上都取不到');
  });

  it('服务器清单与仓库全集不一致时失败并输出差异', async () => {
    const origin = await startServer((request, response) => {
      if (request.url === '/3dt/manifest.json') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ models: [{ id: 'oblique-a', tileset: 'xuzhou/3dtiles/a/tileset.json' }] }));
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{}');
      }
    });

    const lines: string[] = [];
    expect(
      await runCheck({ catalogText: CATALOG, origin, allowMissing: true, timeout: 5000, log: line => lines.push(line) })
    ).toBe(false);
    expect(lines.join('\n')).toContain('服务器上少了：white-b、splat-c');
  });

  it('LCC2 数据块返回 200、被压缩或 ETag 变化时检查失败', () => {
    expect(
      rangeProblems(
        { status: 200, contentRange: null, contentEncoding: null, etag: '"a"' },
        null
      )
    ).toContain('第一段返回 200，不是 206：库会把整个文件下载下来');
    expect(
      rangeProblems(
        { status: 206, contentRange: 'bytes 0-4095/5000000', contentEncoding: 'gzip', etag: '"a"' },
        { status: 206, contentRange: 'bytes 2097152-2101247/5000000', contentEncoding: null, etag: '"b"' }
      )
    ).toStrictEqual([
      '第一段压缩了（Content-Encoding: gzip）：库不用 Range',
      '两段的 ETag 不同（"a"、"b"）：数据块会加载失败'
    ]);
  });
});
