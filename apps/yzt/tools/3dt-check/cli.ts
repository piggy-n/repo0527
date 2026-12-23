import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runCheck } from './check.ts';
import { CheckError } from './errors.ts';

// 核对一台服务器上部署的三维模型清单和模型数据（ADR 0198）：在 apps/yzt 下运行 pnpm 3dt:check <地址>，用法见 docs/commands.md

const HELP = `核对服务器上部署的三维模型清单与数据（ADR 0198，docs/config/3dt-manifest.md）

用法：pnpm --filter yzt 3dt:check <地址> [选项]
  或：pnpm --filter yzt 3dt:check --origin <地址> [选项]

  <地址>、--origin <地址>   前端的地址，如 http://192.168.15.111:5173 或 http://192.168.1.166:5173
  --allow-missing           允许部分模型未部署在磁盘上（404 / 回退网页记为未部署，不判失败；全部缺失时仍失败）
  --timeout <秒>            每个请求的超时，默认 15
  --help、-h                显示这段说明

核对三件事，只读、不写文件：
  1. 服务器上的 /3dt/manifest.json 是否与仓库全集一致
  2. 每个模型的入口（tileset.json，白膜的每种效果，.lcc2 索引）能否取到
  3. 每个能取到的 LCC2 的第一个数据块发两段 Range：206、有 Content-Range、不压缩、两次的 ETag 相同（docs/deployment.md）
全部通过时退出码 0，否则 1
`;

function parseOptions(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        origin: { type: 'string' },
        'allow-missing': { type: 'boolean', default: false },
        timeout: { type: 'string', default: '15' },
        help: { type: 'boolean', short: 'h', default: false }
      }
    });
  } catch (error) {
    throw new CheckError(error instanceof Error ? error.message : String(error));
  }
}

function isHttp(origin: string): boolean {
  return URL.canParse(origin) && ['http:', 'https:'].includes(new URL(origin).protocol);
}

async function main(): Promise<number> {
  const { values, positionals } = parseOptions(process.argv.slice(2));
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (positionals.length > 1) {
    throw new CheckError(`只能给一个服务器地址，现在是 ${positionals.length} 个；用法见 --help`);
  }
  const origin = values.origin ?? positionals[0];
  if (origin === undefined) {
    throw new CheckError('要给出前端服务器的地址（如 http://192.168.15.111:5173），用法见 --help');
  }
  if (!isHttp(origin)) {
    throw new CheckError(`地址要写成 http://主机:端口：${origin}`);
  }
  const timeout = Number(values.timeout);
  if (!(timeout > 0)) {
    throw new CheckError(`--timeout 要是大于 0 的秒数：${values.timeout}`);
  }
  const catalogText = readFileSync(resolve(import.meta.dirname, '../../public/3dt/manifest.json'), 'utf8');
  const passed = await runCheck({
    catalogText,
    origin,
    allowMissing: values['allow-missing'],
    timeout: timeout * 1000,
    log: line => console.log(line)
  });
  return passed ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof CheckError) {
    console.error(`[3dt:check] ${error.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
}
