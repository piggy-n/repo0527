import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Plugin, runnerImport } from 'vite';
import type { ImportSymbolDefaults } from '../../src/features/resource-map/symbol-defaults/contract.ts';
import { parseCommand, USAGE } from './args.ts';

// 把控制台片段导出的图例样式合并进发布的默认符号（ADR 0154）。合并、校验和差异在 import.ts 里，用的是页面的 schema
// 和登记表；应用的模块导入时不写扩展名，Node 直接加载不了，所以交给 Vite 加载
const APP_DIR = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULTS_FILE = 'src/features/resource-map/resource-symbol-defaults.json';
const IMPORT_MODULE = 'src/features/resource-map/symbol-defaults/import.ts';

// geographiclib-geodesic 是压缩过的 CommonJS，Node 认不出它的具名导出；import.ts 经 @mx/map-core 的入口间接加载它
// （labels.ts 从 map-core 导入值以后，2026-12-16），换成一个 ESM 包装。runnerImport 把裸导入全部外部化，插件之前就
// 交给 Node，所以这个包要写进 noExternal
const GEODESIC = 'geographiclib-geodesic';
const GEODESIC_WRAPPER = '\0geographiclib-geodesic-esm';
const geodesicAsEsm: Plugin = {
  name: 'symbols-import-geodesic-esm',
  enforce: 'pre',
  resolveId: id => (id === GEODESIC ? GEODESIC_WRAPPER : null),
  load: id =>
    id === GEODESIC_WRAPPER
      ? [
          "import { createRequire } from 'node:module';",
          `const { Geodesic } = createRequire(${JSON.stringify(resolve(APP_DIR, 'package.json'))})('${GEODESIC}');`,
          'export { Geodesic };'
        ].join('\n')
      : null
};

async function main(): Promise<void> {
  const command = parseCommand(process.argv.slice(2));
  if (!command) {
    console.log(USAGE);
    return;
  }
  // pnpm --filter 在 apps/yzt 下运行脚本：导出文件的相对路径按运行 pnpm 时所在的目录解析
  const exported = readFileSync(resolve(process.env.INIT_CWD ?? process.cwd(), command.file), 'utf8');
  const defaultsFile = resolve(APP_DIR, DEFAULTS_FILE);
  const { module } = await runnerImport<{ importSymbolDefaults: ImportSymbolDefaults }>(
    resolve(APP_DIR, IMPORT_MODULE),
    {
      root: APP_DIR,
      logLevel: 'error',
      // runnerImport 不加载 vite.config.ts，应用的路径别名仍需从 tsconfig 读取
      resolve: { tsconfigPaths: true },
      plugins: [geodesicAsEsm],
      environments: { inline: { resolve: { noExternal: [GEODESIC] } } }
    }
  );
  const result = module.importSymbolDefaults({
    exported,
    current: readFileSync(defaultsFile, 'utf8'),
    ...(command.login === undefined ? {} : { login: command.login }),
    ...(command.only === undefined ? {} : { only: command.only })
  });
  console.log(result.report.join('\n'));
  if (!result.changed) {
    return;
  }
  if (command.write) {
    writeFileSync(defaultsFile, result.next);
    console.log(`\n已写入 ${DEFAULTS_FILE}，用 git diff 检查后提交`);
  } else {
    console.log(`\n只打印了差异，没有写入；确认后加 --write 写入 ${DEFAULTS_FILE}`);
  }
}

try {
  await main();
} catch (error) {
  console.error(`[symbols:import] ${error instanceof Error ? error.message : String(error)}（--help 看用法）`);
  process.exitCode = 1;
}
