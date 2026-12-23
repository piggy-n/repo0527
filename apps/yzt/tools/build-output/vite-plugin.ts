import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnv, normalizePath, type Plugin, type ResolvedConfig, type Rolldown } from 'vite';

// 地图引擎只能经由动态导入出现：MapLibre 和三维的 Three.js（ADR 0147 第 7 节）
const MAP_ENGINES = [
  { name: 'MapLibre', path: '/node_modules/maplibre-gl/' },
  { name: 'Three.js', path: '/node_modules/three/' },
  { name: '3d-tiles-renderer', path: '/node_modules/3d-tiles-renderer/' }
];

const RUNTIME_CONFIG_FILE = 'runtime-config.json';

/** 只检查入口的静态依赖，地图运行时的动态导入不在此范围 */
function checkEntryImports(bundle: Rolldown.OutputBundle): void {
  const pending = Object.values(bundle).filter(item => item.type === 'chunk' && item.isEntry);
  const visited = new Set<string>();
  while (pending.length > 0) {
    const chunk = pending.pop();
    if (!chunk || chunk.type !== 'chunk' || visited.has(chunk.fileName)) {
      continue;
    }
    visited.add(chunk.fileName);
    const engine = MAP_ENGINES.find(({ path }) => chunk.moduleIds.some(id => normalizePath(id).includes(path)));
    if (engine) {
      throw new Error(`[build-output] 入口静态依赖包含 ${engine.name}：${chunk.fileName}`);
    }
    for (const name of chunk.imports) {
      const dependency = bundle[name];
      if (dependency?.type === 'chunk') {
        pending.push(dependency);
      }
    }
  }
}

/** 产物自带的运行时配置必须是内网安全默认值 { "tianditu": null }，公网部署由 nginx 覆写（ADR 0198） */
function checkRuntimeConfig(outputDir: string): void {
  const file = resolve(outputDir, RUNTIME_CONFIG_FILE);
  if (!existsSync(file)) {
    throw new Error(`[build-output] 产物缺少默认的运行时配置：${RUNTIME_CONFIG_FILE}（应放在 public/${RUNTIME_CONFIG_FILE}）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`[build-output] 产物里的 ${RUNTIME_CONFIG_FILE} 不是合法的 JSON`);
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length !== 1 ||
    !('tianditu' in parsed) ||
    parsed.tianditu !== null
  ) {
    throw new Error(`[build-output] 产物里的 ${RUNTIME_CONFIG_FILE} 必须是 {"tianditu":null}，不能把公网天地图 key 打进产物`);
  }
}

/** 检查磁盘上的实际产物，也覆盖 public 中原样复制的文件 */
function checkFiles(directory: string, keys: readonly string[], prefix = ''): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = `${prefix}${entry.name}`;
    const path = resolve(directory, entry.name);
    if (entry.name === 'design.local' || /^Dev.*Page(?:-|\.)/.test(entry.name)) {
      throw new Error(`[build-output] 产物包含开发专用文件：${name}（原型放在 local/design，见 ADR 0141）`);
    }
    if (prefix === '3dt/' && entry.name !== 'manifest.json') {
      throw new Error(`[build-output] 产物包含 3DT 模型数据：${name}（模型放在 local/3dt，见 ADR 0141）`);
    }
    // 服务器底图由 nginx 从数据目录提供，产物里不能有（ADR 0165 第 5、6 节）
    if (prefix === '' && entry.name === 'basemap' && entry.isDirectory()) {
      throw new Error(`[build-output] 产物包含服务器底图：${name}/（底图放在 local/basemap，见 ADR 0165）`);
    }
    if (/\.(?:bundle|bundlx)$/i.test(entry.name)) {
      throw new Error(`[build-output] 产物包含紧凑缓存的瓦片：${name}（底图放在 local/basemap，见 ADR 0165）`);
    }
    if (entry.isDirectory()) {
      checkFiles(path, keys, `${name}/`);
    } else if (keys.length > 0 && /\.(?:[cm]?js|css|html|json|map|svg|txt)$/i.test(entry.name)) {
      const content = readFileSync(path, 'utf8');
      if (keys.some(key => content.includes(key))) {
        // 只报告文件名，不把 key 写进日志
        throw new Error(`[build-output] 构建产物包含天地图 key：${name}`);
      }
    }
  }
}

/** 构建完成时检查产物：没有开发页、本地设计稿、3DT 模型数据和服务器底图，入口依赖不含地图引擎，运行时配置默认内网且不含天地图 key */
export function buildOutputPlugin(): Plugin {
  let config: ResolvedConfig;
  let forbiddenKeys: string[] = [];

  return {
    name: 'yzt:build-output',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
      // 生产产物不携带天地图 key：开发用的 DEV_TIANDITU_KEY 或个人覆盖里残留的 VITE_TIANDITU_KEY 都不能出现在产物中（ADR 0198）
      const env = loadEnv('production', config.envDir, '');
      const candidates = [env.DEV_TIANDITU_KEY, env.VITE_TIANDITU_KEY, config.env.VITE_TIANDITU_KEY].filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0
      );
      forbiddenKeys = [...new Set(candidates.map(value => value.trim()))];
    },
    writeBundle: {
      order: 'post',
      sequential: true,
      handler(options, bundle) {
        const outputDir = resolve(config.root, options.dir ?? config.build.outDir);
        const devPages = `${normalizePath(resolve(config.root, 'src/pages/dev'))}/`;
        for (const item of Object.values(bundle)) {
          if (item.type === 'chunk' && item.moduleIds.some(id => normalizePath(id).startsWith(devPages))) {
            throw new Error(`[build-output] 产物包含开发页面：${item.fileName}`);
          }
        }
        checkEntryImports(bundle);
        checkRuntimeConfig(outputDir);
        checkFiles(outputDir, forbiddenKeys);
        config.logger.info('[build-output] 产物检查通过');
      }
    }
  };
}
