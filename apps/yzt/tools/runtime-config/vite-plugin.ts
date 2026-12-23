import type { Plugin, ResolvedConfig } from 'vite';

const RUNTIME_CONFIG_FILE = 'runtime-config.json';
const TIANDITU_KEY_PATTERN = /^[0-9a-f]{32}$/i;

/**
 * 本地开发服务器的运行时配置中间件（ADR 0198）：生产产物和 vite preview 始终使用 dist/runtime-config.json（默认内网安全态）；
 * 本地 dev（非 intranet 模式）且设置了 DEV_TIANDITU_KEY 时，拦截 /runtime-config.json 返回开发用的天地图配置
 */
export function runtimeConfigDevPlugin(devTiandituKey: string | undefined): Plugin {
  let config: ResolvedConfig;
  let responseBody: string | null = null;

  return {
    name: 'yzt:runtime-config-dev',
    apply: (_config, { command, mode, isPreview }) =>
      command === 'serve' && mode !== 'test' && mode !== 'intranet' && isPreview !== true,
    configResolved(resolved) {
      config = resolved;
      const key = devTiandituKey?.trim();
      if (!key) {
        responseBody = null;
        return;
      }
      if (!TIANDITU_KEY_PATTERN.test(key)) {
        throw new Error(`[runtime-config] 环境变量 DEV_TIANDITU_KEY 不是有效的天地图 key（应为 32 位十六进制）`);
      }
      responseBody = JSON.stringify({ tianditu: { key } });
    },
    configureServer(server) {
      if (responseBody === null) {
        return;
      }
      const body = responseBody;
      const url = `${config.base}${RUNTIME_CONFIG_FILE}`;
      server.middlewares.use((request, response, next) => {
        if (request.url?.split('?')[0] !== url) {
          next();
          return;
        }
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.end(body);
      });
    }
  };
}
