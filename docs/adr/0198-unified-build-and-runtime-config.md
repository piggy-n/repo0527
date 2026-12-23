# 0198. 取消分服务器打包与内外网分包：单一构建产物加运行时配置 `/runtime-config.json`

- 状态：已接受（用户 2026-12-22 确认：取消按服务器拆包，按方案 1A 全集直出；内外网合一按方案 B 采用运行时配置 `/runtime-config.json`）
- 日期：2026-12-22
- 取代：ADR 0032（公网与内网两套构建命令）、ADR 0164（三维模型清单按部署站点发布）
- 补充：ADR 0031（天地图配置改为运行时读取、仍以 `{ key } | null` 消费）、ADR 0165（内网服务器底图探测按运行时天地图配置决定）

## 背景

- 原测试服务器 `192.168.1.180` 迁移至 `192.168.1.166`，当前现役服务器收敛为两台：公网测试服 `192.168.1.166` 和内网 Windows 服务器 `192.168.15.111`（后端代理端口统一为 `18010`）。
- 此前每次发布需要区分“公网 / 内网”构建（`pnpm build`、`pnpm build:intranet`）以及按服务器设置 `YZT_SITE` 裁剪三维模型清单，打包与发版心智成本高、容易混淆覆盖同一 `dist/` 目录。
- 核查代码发现：
  1. 服务器之间的 IP、端口、磁盘路径、服务器底图、三维地形均已通过同源相对路径代理（`/backend/`、`/3dt/`、`/basemap/`、`/terrain/`）解耦，按服务器拆包唯一的作用只是构建期裁剪 `dist/3dt/manifest.json`；
  2. 全仓运行时代码中，公网与内网的唯一差异仅为天地图 WMTS 瓦片服务（且只有地图页 `withMapRuntime` / `useBasemap` 消费），字体、边界、区划定位、三维地形均已完全自托管或内置，不需要将全局 `appConfig` 改造成异步初始化；
  3. 缺失三维模型在渲染器（`SceneTilesetSync`、`SceneSplatSync`、`MapLibreView.#sceneSettled`）和图层面板中已具备单模型错误隔离（HTTP 404 或回退 HTML 均不重试、不阻塞地图打印与三维就绪、不影响其余模型）。

## 候选方案

| 议题 | 候选 | 选择与理由 |
|---|---|---|
| 取消分服务器打包 | 1A 全集直出；1B 运行时 `HEAD` 探测模型；1C 外置 `missing` JSON | **1A 全集直出**（用户确认）：`15.111` 已是全集，`1.166` 未全量部署的少量 3D Tiles 暂不补齐；渲染器与 UI 已隔离单模型加载失败，无阻塞问题，代码零额外探测负担。保留无站点概念的 `3dt:check` 工具（支持 `--allow-missing`）用于部署验收 |
| 取消内外网分包 | A 纯前端自动探测（先探 `/basemap/`，无再探天地图）；B 单一产物 + `/runtime-config.json`（默认内网态，公网 nginx 覆写）；C 维持双包 | **B 单一产物 + 运行时配置**（用户确认）：纯自动探测在内网未配 `/basemap/` 或临时故障时会向 `tianditu.gov.cn` 发起外联企图（不满足政务内网合规要求），冷启动遇防火墙丢包会卡死超时，外网每次进入固定产生 4 条 404。方案 B 仅打一个包，默认内网安全态（产物不含 key、内网零外联、内网 nginx 零改动），仅公网服 `1.166` 一次性配 3 行 nginx 覆写，兼得单包与 100% 内网合规、零探测延迟、零控制台 404 |

## 决定

### 1. 取消分服务器打包（取代 ADR 0164）

- 删除 `tools/site/` 中的站点清单（`sites.json`）与构建裁剪插件（`sitePlugin`），不再读取进程环境变量 `YZT_SITE`，`pnpm build` 始终发布全集 `public/3dt/manifest.json`。
- `site:check` 替换为无站点概念的 `pnpm --filter yzt 3dt:check <地址>`（`tools/3dt-check/`），核对服务器上的 `/3dt/manifest.json` 是否与仓库全集一致、各模型入口可达性及 LCC2 的 Range/ETag；对未放全量模型的服务器（如 `1.166`）提供 `--allow-missing`（全部缺失时仍判失败，防漏配 nginx `/3dt/`）。

### 2. 内外网合一：单一产物加 `/runtime-config.json`（取代 ADR 0032）

- **唯一生产构建命令**：全项目只保留 `pnpm build`（移除根与应用 `package.json` 的 `build:intranet`、删除 `.env.intranet`、CI 只构建一次后直接跑冒烟）。
- **默认内网安全态**：仓库提交 `apps/yzt/public/runtime-config.json` 为 `{ "tianditu": null }`，随构建原样进入 `dist/runtime-config.json`。内网服务器（`15.111`）nginx 零改动，直接读取该文件，零公网外发请求。
- **公网服务器覆写**：公网服务器（`1.166`）在 nginx `server` 块中配置精确匹配 `location = /runtime-config.json`，直接返回 `{ "tianditu": { "key": "<32位十六进制>" } }` 与 `Cache-Control: no-store`；后续整体覆盖 `dist/` 不会被冲掉，换 key 也无需重新打包。
- **前端加载与注入**：
  - `shared/config/runtime-config.ts` 的 `fetchRuntimeConfig()` 请求 `${BASE_URL}runtime-config.json?t=<时间戳>`，经 zod 严格校验（`tianditu` 为 `null` 或合法 32 位十六进制 key，不允许未知字段）；文件缺失、回退成网页、格式不合法或网络失败时打印一条 `[runtime-config]` 警告并安全回退到 `{ tianditu: null }`，绝不抛出或意外外联。
  - `app/map-framework.ts` 的 `loadBasemapRuntime()` 在 `withMapRuntime` 的 `Promise.all` 中与地图分块并行执行（文档级缓存一次，登录页空闲预加载共用）：读到 `tianditu !== null` 时直接跳过 `/basemap/` 探测，也不加载探测分块；为 `null` 时按 ADR 0165 探测 `/basemap/`。
  - `app/map-runtime-provider.ts` 将结果经 `TIANDITU_CONFIG` 与 `SERVER_BASEMAPS` 提供给地图页，`useBasemap` 通过 `inject(TIANDITU_CONFIG, null)` 消费；不再从 `appConfig` 读取编译期天地图变量。
- **本地开发与产物防泄漏检查**：
  - 从 `import-meta-env.ts`、`app-config.ts` 和 `.env` 中移除 `VITE_TIANDITU_ENABLED`、`VITE_TIANDITU_KEY`，在 `.env` 改用无 `VITE_` 前缀的 `DEV_TIANDITU_KEY`（绝不进入前端构建代码）。
  - `tools/runtime-config/vite-plugin.ts` 的 `runtimeConfigDevPlugin` 只在非 `intranet`、非 `test`、非 `preview` 的开发服务器生效：拦截 `/runtime-config.json` 返回开发用天地图配置；保留 `pnpm --filter yzt dev:intranet`（`vite --mode intranet`）跳过该中间件，使开发者本机仍可预览内网底图。
  - `tools/build-output/vite-plugin.ts` 在每次 `pnpm build` 强制检查：`dist/runtime-config.json` 必须存在且严格等于 `{ "tianditu": null }`；扫描全部文本产物禁止包含 `.env` 中的 `DEV_TIANDITU_KEY` 或个人覆盖残留的 `VITE_TIANDITU_KEY`。

## 后果

- 好处：发版从“按内外网 × 按站点多次打包”收敛为唯一一次 `pnpm build`，彻底消除发错包风险，CI 减少一次全量构建；产物物理不含天地图 key，内网合规性与安全性比原先更强；公网换 key 只需改 nginx 重载，免打包。
- 代价：公网部署（`1.166`）需要在 nginx 里一次性增加 3 行 `location = /runtime-config.json` 配置（漏配时会安全落回内网静态底图，一眼可见）；在未放全量三维模型的服务器上，全集清单里缺失的模型会显示在目录中，用户勾选后仅该模型行显示加载失败，其余功能不受影响。
- 冒烟测试在同一份生产产物上同时覆盖默认内网态、服务器底图、模拟公网覆写 `/runtime-config.json` 及配置损坏回退四条路径（`tools/smoke/runtime-config.spec.ts`）。
