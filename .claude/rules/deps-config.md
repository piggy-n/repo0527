---
paths:
  - "**/package.json"
  - "pnpm-workspace.yaml"
  - "pnpm-lock.yaml"
  - ".github/**"
  - ".oxlintrc.json"
  - "apps/yzt/.env*"
  - "apps/yzt/vite.config.ts"
  - "apps/yzt/tsconfig*.json"
  - "packages/*/tsconfig*.json"
  - "packages/*/vitest.config.ts"
  - "tsconfig.package*.json"
  - "vitest.shared.ts"
  - "apps/yzt/src/shared/config/**"
---

# 依赖、配置与 CI

## 依赖维护（ADR 0005）

- 一般依赖用 `^`；不遵守语义化版本的包精确锁定：TypeScript、oxlint（`jsPlugins` 处于 alpha 阶段）、oxlint-tsgolint（内置 TS）
- 0.x 版本的包，小版本升级按大版本对待
- 新版本发布满 3 天（`minimumReleaseAge: 4320`）才能安装，防止装到刚发布的恶意版本；紧急安全补丁用 `minimumReleaseAgeExclude` 临时豁免该版本，冷却期过后删除豁免
- Node 与 pnpm 的版本在根 `package.json` 的 `devEngines` 中声明，CI 从这里读取；`@types/node` 跟随 Node 的大版本，不随 latest 升级
- workflow 中的 Actions 用 commit SHA 固定并注释版本号，随 `pnpm deps:check` 一起检查更新
- 小版本和补丁：CI 通过后合并
- 大版本：先读 Breaking Changes 和迁移指南再决定；等出过几个补丁版本再升；一次只升一个包，单独提交，并在提交说明里写明迁移内容
- 每月手动检查一次（`pnpm deps:check`），接入 Renovate 后改为每周自动处理；安全告警随时处理
- 两个及以上的包用到的依赖在 `pnpm-workspace.yaml` 的 `catalog` 写版本，包里写 `catalog:`（ADR 0143）；只有一个包用到的写在那个包里
- `pnpm-lock.yaml` 必须提交
- 依赖的安装脚本默认不执行，是否放行在 `pnpm-workspace.yaml` 的 `allowBuilds` 中逐个决定

## 配置与环境变量

- 路径别名只在 tsconfig 的 `paths` 中配置，Vite 通过 `resolve.tsconfigPaths` 读取，不另配 `resolve.alias`
- 自定义环境变量只在 `shared/config/app-config.ts` 中读取和校验，其他代码使用 `appConfig`；Vite 内置的 `DEV`、`PROD`、`MODE`、`BASE_URL` 可以直接读取。新增变量要在 `shared/config/import-meta-env.ts` 中声明类型
- `VITE_` 开头的变量会写进构建产物，不能放密钥；只给 `vite.config.ts` 用的变量不加 `VITE_` 前缀
- 新增开关先按 `docs/config/overview.md` 的"新增一个开关时放哪"选类别，并在总览登记；所有部署都一样的产品开关只放 `shared/config/<主题>-options.ts`，只写类型和常量、不导入别的模块（Node 直接运行的工具也会读），不进 `.env`，也不散放在页面、feature 或包里
- 不再分公网/内网构建（无 `.env.intranet` 和 `build:intranet`，ADR 0198，取代 ADR 0032）：生产只有唯一构建 `pnpm build`，自带 `public/runtime-config.json`（`{ "tianditu": null }`，内网安全态），公网服务器通过 nginx 覆盖 `/runtime-config.json` 启用天地图；本地开发通过 `.env` 的 `DEV_TIANDITU_KEY`（无 `VITE_` 前缀，仅 dev 中间件注入）启用天地图，`dev:intranet`（`vite --mode intranet`）跳过该中间件以在本地预览内网态；区分生产与开发用 `PROD` / `DEV`，不用 `MODE`
- tsconfig 不开启 `incremental`：TS 7.0.2 的增量检查在 `declare global` 文件变化后会给出过期结果（ADR 0009）

## CI

- CI 用 GitHub Actions：冻结安装 → 类型检查 → lint → 安装浏览器 → 测试 → 生产构建及产物检查 → 生产产物冒烟（ADR 0005、0040、0065、0198）；构建检查开发页、入口静态依赖、`dist/runtime-config.json` 为 `{ "tianditu": null }` 且无天地图 key 泄漏，并拒绝 `public/` 里的开发原型、`3dt/` 下 `manifest.json` 以外的模型数据和服务器底图的缓存（顶层 `basemap/`、`.bundle`、`.bundlx`，ADR 0165；只检查、不清理，放错构建失败，原型放 `local/design`、模型放 `local/3dt`、底图放 `local/basemap`；`3dt/manifest.json` 照常发布），见 docs/config/vite-config.md
