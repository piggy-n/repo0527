// @vitest-environment node
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ConfigEnv, Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { runtimeConfigDevPlugin } from './vite-plugin.ts';

const VALID_KEY = '0123456789abcdef0123456789abcdef';

function applyOf(plugin: Plugin): (config: unknown, env: ConfigEnv) => boolean {
  if (typeof plugin.apply !== 'function') {
    throw new Error('插件的 apply 不是函数');
  }
  return plugin.apply as (config: unknown, env: ConfigEnv) => boolean;
}

function invokeConfigureServer(
  plugin: Plugin,
  base: string
): ((req: Partial<IncomingMessage>, res: Partial<ServerResponse>, next: () => void) => void)[] {
  const middlewares: ((req: Partial<IncomingMessage>, res: Partial<ServerResponse>, next: () => void) => void)[] = [];
  const configResolved = plugin.configResolved;
  if (typeof configResolved === 'function') {
    void configResolved.call(undefined as never, { base } as unknown as ResolvedConfig);
  }
  const configureServer = plugin.configureServer;
  if (typeof configureServer === 'function') {
    void configureServer.call(undefined as never, {
      middlewares: {
        use: (fn: (req: Partial<IncomingMessage>, res: Partial<ServerResponse>, next: () => void) => void) => {
          middlewares.push(fn);
        }
      }
    } as unknown as ViteDevServer);
  }
  return middlewares;
}

describe('runtimeConfigDevPlugin（ADR 0198）', () => {
  it('只在非 intranet、非 test、非 preview 的开发服务器生效', () => {
    const apply = applyOf(runtimeConfigDevPlugin(VALID_KEY));

    expect(apply({}, { command: 'serve', mode: 'development', isPreview: false })).toBe(true);
    expect(apply({}, { command: 'serve', mode: 'intranet', isPreview: false })).toBe(false);
    expect(apply({}, { command: 'serve', mode: 'test', isPreview: false })).toBe(false);
    expect(apply({}, { command: 'serve', mode: 'production', isPreview: true })).toBe(false);
    expect(apply({}, { command: 'build', mode: 'production', isPreview: false })).toBe(false);
  });

  it('设了合法的 DEV_TIANDITU_KEY 时拦截 /runtime-config.json（含查询参数），其他路径放行', () => {
    const [middleware] = invokeConfigureServer(runtimeConfigDevPlugin(VALID_KEY), '/');
    expect(middleware).toBeDefined();

    const headers = new Map<string, string>();
    let body = '';
    const next = vi.fn<() => void>();
    middleware(
      { url: '/runtime-config.json?t=123456' },
      {
        setHeader: (name: string, value: string | number | readonly string[]) => {
          headers.set(name, String(value));
          return undefined as unknown as ServerResponse;
        },
        end: ((chunk?: unknown) => {
          body = typeof chunk === 'string' ? chunk : '';
        }) as ServerResponse['end']
      },
      next
    );

    expect(next).not.toHaveBeenCalled();
    expect(headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(headers.get('Cache-Control')).toBe('no-store');
    expect(JSON.parse(body)).toStrictEqual({ tianditu: { key: VALID_KEY } });

    middleware({ url: '/scene-tier.json' }, {}, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it.each([undefined, '', '   '])('未设或清空 DEV_TIANDITU_KEY（%j）时不注册中间件，回退到 public 文件', key => {
    expect(invokeConfigureServer(runtimeConfigDevPlugin(key), '/')).toStrictEqual([]);
  });

  it('DEV_TIANDITU_KEY 格式不对时在启动阶段即抛错', () => {
    const plugin = runtimeConfigDevPlugin('invalid-key');
    expect(() => invokeConfigureServer(plugin, '/')).toThrow('DEV_TIANDITU_KEY 不是有效的天地图 key');
  });
});
