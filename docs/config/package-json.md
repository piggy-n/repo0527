# package.json 配置说明

对应文件：根目录 `package.json`、`apps/yzt/package.json`（`packages/*` 的见 [internal-packages.md](internal-packages.md)）
相关决策：ADR 0003（TypeScript 7）、ADR 0005（依赖维护）、ADR 0006（lint）、ADR 0143（catalog、串行测试）
脚本的详细用法见 [commands.md](../commands.md)

## 两个 package.json 的分工

pnpm workspace 里，每个目录都是一个独立的"包"，各自声明自己的依赖：

| 文件 | 身份 | 放什么 |
|---|---|---|
| 根 `package.json` | workspace 根 | 整个仓库共用的工具（lint、TS）、跨包脚本、pnpm 与 Node 的版本声明 |
| `apps/yzt/package.json` | 应用包 `yzt` | 应用自己的运行时依赖和构建工具 |
| `packages/*/package.json` | 内部包 `@mx/<name>` | 见 [internal-packages.md](internal-packages.md) |

判断一个依赖放哪里：只有一个包用到的放那个包；两个及以上的包用到的版本写进 `pnpm-workspace.yaml` 的 `catalog`，各包写 `catalog:`；对整个仓库生效的（oxlint 扫描所有文件）放根目录。往根目录安装依赖要加 `-w`，例如 `pnpm add -Dw oxlint`。

## 根 package.json

### name 与 private

```json
"name": "repo0527",
"private": true
```

`private: true` 防止根目录被误发布到 npm。workspace 根只是容器，本身不是可发布的包。

### scripts

| 脚本 | 内容 | 说明 |
|---|---|---|
| `build` | `pnpm -r build` | 构建所有包（公网部署） |
| `build:intranet` | `pnpm -r build:intranet` | 内网部署的构建，没有这个脚本的包被跳过（ADR 0032） |
| `typecheck` | `pnpm -r typecheck` | 检查所有包的类型 |
| `lint` | `oxlint` | 从根目录检查整个仓库 |
| `lint:fix` | `oxlint --fix` | 自动修复可以安全修复的问题 |
| `test` | `pnpm -r --workspace-concurrency=1 test` | 逐个包运行测试（ADR 0010、0143）：这些浏览器测试用软件 WebGL，不能让两个包同时开浏览器 |
| `test:changed` | `pnpm -r --workspace-concurrency=1 test:changed` | 逐个包只跑和改动相关的测试（ADR 0139、0143） |
| `deps:check` | `pnpm outdated -r --include-github-actions` | 检查过期的依赖和 GitHub Actions |
| `deps:update:within-range` | `pnpm -r update --include-github-actions` | 在版本范围内更新 |
| `deps:update:allow-major` | `pnpm update -r -i --latest --include-github-actions` | 交互式选择大版本升级 |
| `pnpm:update:project:latest` | 见 commands.md | 升级 pnpm 自身 |

`pnpm -r`（recursive）会在 workspace 的每个包里执行同名脚本，默认**不包括根目录自己**，所以根目录的 `build` 调用 `pnpm -r build` 不会无限递归。

`typecheck` 和 `build` 采用"根目录分发到各包"的写法，以后新增 `packages/*` 时，只要新包也有同名脚本，CI 不用改。`lint` 则直接在根目录运行一次，因为 oxlint 本来就是扫描整个仓库的。

### devEngines

```json
"devEngines": {
  "packageManager": { "name": "pnpm", "version": "^12", "onFail": "download" },
  "runtime": { "name": "node", "version": "^24", "onFail": "error" }
}
```

`devEngines` 声明"开发这个项目需要什么环境"。这是 npm 生态较新的标准字段，pnpm 会读取并校验。

`onFail` 决定版本不满足时怎么办：

| 值 | 行为 |
|---|---|
| `ignore` | 不检查 |
| `warn` | 打印警告，继续执行 |
| `error` | 直接失败 |
| `download` | 自动下载满足要求的版本来用 |

**packageManager 用 `download`**：本机的 pnpm 版本不对时，pnpm 会自动下载 12.x 来执行命令，并且在 lockfile 的 `packageManagerDependencies` 里锁定精确版本（当前是 12.14.0，含各平台二进制的校验和）。CI 里的 `pnpm/action-setup` 也读这个字段。

**runtime 用 `error`**：本机 Node 不是 24.x 时，所有 pnpm 命令都会直接报错。阶段一试过 `download`：pnpm 会把 Node 也精确锁进 lockfile（例如 `node@runtime:24.21.0`），并下载一份放进 `node_modules/.bin`。复现性最好，但下载要约 1 分钟，而且和 CI 的 `actions/setup-node` 重复装 Node，所以没有采用。CI 的 setup-node 通过 `node-version-file: package.json` 读取同一个声明。

常见替代方案：

| 方案 | 特点 |
|---|---|
| `packageManager: "pnpm@12.6.0"` | 传统写法，由 Corepack 读取；只能写精确版本 |
| `engines.node` | 主要用于约束"使用这个包的人"，默认只警告 |
| `.nvmrc` / `.node-version` | 给 nvm、fnm 等版本管理器读，pnpm 不校验 |
| Volta | 在 `package.json` 里用 `volta` 字段固定版本，需要安装 Volta |

### devDependencies

```json
"devDependencies": {
  "eslint-import-resolver-typescript": "^4.4.5",
  "eslint-plugin-boundaries": "^7.2.1",
  "@vitest/browser-playwright": "catalog:",
  "oxlint": "1.85.0",
  "oxlint-tsgolint": "7.0.2003",
  "typescript": "catalog:",
  "vitest": "catalog:"
}
```

| 依赖 | 版本写法 | 用途 |
|---|---|---|
| `oxlint` | 精确 | lint 主程序；依赖的 `jsPlugins` 处于 alpha 阶段，不承诺语义化版本 |
| `oxlint-tsgolint` | 精确 | 类型感知规则，内置 Go 版 TS，要和 TS 一样精确锁定 |
| `eslint-plugin-boundaries` | `^` | 依赖方向检查，通过 oxlint 的 `jsPlugins` 运行；它对 `handlebars`、`@boundaries/elements` 是精确依赖，这两个包的安全修复要随插件升级 |
| `eslint-import-resolver-typescript` | `^` | 让 boundaries 按 tsconfig 的 `paths` 解析 `@/`，按符号链接解析 `@mx/` |
| `typescript` | catalog，精确 | TS 不遵守语义化版本，小版本也可能带来新的类型错误 |
| `vitest`、`@vitest/browser-playwright` | catalog | 根目录的 `vitest.shared.ts`（应用和各个包共用的浏览器测试设置）要导入它们 |

版本写法的规则（ADR 0005）：

- `^1.2.3`：允许升级到 `<2.0.0` 的任意版本。适用于遵守语义化版本的包
- `1.2.3`：只用这个版本。适用于不遵守语义化版本的包
- `^0.x`：0.x 阶段小版本就可能有破坏性变化，按大版本对待

pnpm 会把 `eslint` 当作 `eslint-plugin-boundaries` 的 peer 依赖自动装上。项目实际不运行 ESLint，这是已知的代价（ADR 0006）。

## apps/yzt/package.json

```json
{
  "name": "yzt",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "dev:intranet": "vite --mode intranet",
    "build": "vite build",
    "build:intranet": "vite build --mode intranet",
    "preview": "vite preview",
    "typecheck": "tsc -b",
    "test": "vitest run",
    "test:unit": "vitest run --project unit",
    "test:browser": "vitest run --project browser",
    "test:changed": "vitest run --changed main --passWithNoTests",
    "test:browser:install": "playwright install --only-shell chromium",
    "test:smoke": "playwright test --config tools/smoke/playwright.config.ts",
    "test:watch": "vitest",
    "title:generate": "node tools/system-title/cli.ts",
    "boundaries:generate": "node tools/boundaries/cli.ts",
    "basemap:generate": "node tools/static-basemap/cli.ts",
    "measure:map-load": "vite build && node tools/measure-map-load/cli.ts",
    "measure:3d": "node tools/measure-3d/cli.ts",
    "lcc2:register": "node tools/lcc2-register/cli.ts",
    "site:check": "node tools/site/cli.ts",
    "probe:resource-classes": "node tools/probe-resource-classes/cli.ts",
    "scope-files:generate": "node tools/scope-test-files/cli.ts",
    "symbols:import": "node tools/symbol-defaults/cli.ts",
    "land-space:data": "node tools/land-space-data/convert.ts",
    "icons": "yzt-icons src/assets/icons src/shared/icons/icons.json"
  },
  "dependencies": {
    "@element-plus/icons-vue": "catalog:",
    "@maplibre/geojson-vt": "^6.1.2",
    "@maplibre/maplibre-gl-style-spec": "catalog:",
    "@maplibre/vt-pbf": "^4.3.2",
    "@tanstack/vue-query": "^5.104.1",
    "@turf/bbox": "^7.4.0",
    "@turf/bbox-clip": "^7.4.0",
    "@turf/boolean-intersects": "^7.4.0",
    "@turf/boolean-point-in-polygon": "catalog:",
    "@turf/intersect": "^7.4.0",
    "@turf/simplify": "catalog:",
    "@turf/union": "^7.4.0",
    "@vue/devtools-api": "^8.2.1",
    "@vueuse/core": "catalog:",
    "@mx/icons": "workspace:*",
    "@mx/map-core": "workspace:*",
    "@mx/map-tools": "workspace:*",
    "@mx/map-vue": "workspace:*",
    "@mx/theme": "workspace:*",
    "@mx/ui": "workspace:*",
    "@mx/utils": "workspace:*",
    "axios": "^1.20.0",
    "core-js": "^3.50.0",
    "d3-force": "3.0.0",
    "d3-geo": "3.1.1",
    "d3-polygon": "3.0.1",
    "docx-preview": "0.4.1",
    "dompurify": "^3.4.17",
    "echarts": "^6.1.0",
    "element-plus": "catalog:",
    "fflate": "^0.8.3",
    "geographiclib-geodesic": "catalog:",
    "gsap": "3.13.0",
    "idb-keyval": "^6.3.0",
    "jwt-decode": "^4.0.0",
    "maplibre-gl": "catalog:",
    "marked": "^18.1.1",
    "nanoevents": "catalog:",
    "pinia": "^4.0.3",
    "polylabel": "^2.1.0",
    "shpjs": "^6.2.0",
    "sm-crypto-v2": "^1.15.1",
    "sortablejs": "^1.15.7",
    "three": "catalog:",
    "vue": "catalog:",
    "vue-router": "^5.3.1",
    "zod": "^4.6.7"
  },
  "devDependencies": {
    "@mx/map-three": "workspace:*",
    "@types/d3-force": "3.0.10",
    "@types/d3-geo": "3.1.1",
    "@types/d3-polygon": "3.0.2",
    "@types/geojson": "catalog:",
    "@types/node": "catalog:",
    "@types/polylabel": "^2.0.0",
    "@types/sortablejs": "^1.15.9",
    "@types/three": "catalog:",
    "@vitejs/plugin-vue-jsx": "catalog:",
    "@vitest/browser-playwright": "catalog:",
    "@vue/test-utils": "catalog:",
    "jsdom": "catalog:",
    "msw": "^2.15.0",
    "opentype.js": "^2.0.0",
    "playwright": "catalog:",
    "proj4": "^2.22.0",
    "sass-embedded": "catalog:",
    "sirv": "^3.0.2",
    "typescript": "catalog:",
    "vite": "catalog:",
    "vite-plugin-static-copy": "^4.1.1",
    "vitest": "catalog:"
  }
}
```

新增的 `test:smoke` 使用已有 `playwright` 包提供的 `playwright/test`，访问内网生产构建；与 Vitest 分开运行，不增加依赖。运行前先执行 `pnpm build:intranet`，用法见 [commands.md](../commands.md)，范围见 ADR 0065。

`test:changed` 只跑和改动相关的测试，基准固定为 `main`，供验证分级的级别 1、2 使用（ADR 0139）；`--passWithNoTests` 让没有选中测试的改动不算失败。平时用根目录的 `pnpm test:changed`，它在每个包里各执行一次，改包里的代码时包自己的测试和依赖它的包、web 的测试都能选中（ADR 0143）。

### name

`yzt` 和内部包 `@mx/<name>` 使用同一个作用域，一眼能看出属于同一个项目。脚本里用 `pnpm --filter yzt <脚本>` 指定在哪个包里执行。

### type: module

让包里的 `.js` 文件按 ES 模块处理。根目录同样写了：没有它，Vite 加载配置时把根目录的 `vitest.shared.ts` 当成 CommonJS 并打印警告。Vite 的配置文件、以后可能出现的脚本都用 `import` / `export`，不用 CommonJS 的 `require`。

### dependencies 与 devDependencies

写 `catalog:` 的依赖，版本在 `pnpm-workspace.yaml` 的 `catalog`（两个及以上的包用到，ADR 0143，见 [pnpm-workspace.md](pnpm-workspace.md)）。下文说到的版本号以那里为准。

对于由 Vite 打包的应用，两者都会被安装，区别主要是语义：

- `dependencies`：代码运行时真正用到、会被打进产物的包，例如 `vue`
- `devDependencies`：只在开发和构建时使用的工具，例如 `vite`、`typescript`

保持这种区分，能让人一眼看出"用户浏览器里会跑哪些库"。以后如果把某个模块拆成独立包，这个区分也会直接影响使用方安装什么。

### 各依赖的选择理由

| 依赖 | 说明 | 常见替代 |
|---|---|---|
| `element-plus` | UI 组件库。组件显式具名导入，JS 由打包工具 tree-shake；样式全量引入 `dist/index.css`（约 345 KB，gzip 约 46 KB），主题映射见 [design/theme.md](../design/theme.md) | Naive UI、Ant Design Vue |
| `vue-router` | 路由，手写路由表、history 模式（ADR 0007）。5.x 把文件路由插件并进了核心包，所以会带来 unplugin、chokidar 等构建期依赖，本项目不启用文件路由，它们不会打进产物 | 4.6.x（旧版本线） |
| `pinia` | 状态管理，只用 setup store（约定见 `.claude/rules/state.md`）。4.x 只提供 ESM | 3.x（支持 CommonJS，本项目用不到） |
| `@vue/devtools-api` | Pinia 4 的必需 peer 依赖，提供开发者工具集成。pnpm 会自动补装 peer，这里显式声明是为了让依赖关系一目了然；生产构建中不会用到 | — |
| `@element-plus/icons-vue` | Element 的图标组件。它本来就是 element-plus 的依赖，但 pnpm 不允许 import 没有声明的包，所以要自己声明 | — |
| `@tanstack/vue-query` | 接口数据的查询与缓存（ADR 0017）：取消旧请求、按 key 缓存、变更后失效、会话结束时统一清理。依赖 `vue-demi`（安装脚本不执行，见 pnpm-workspace.md）和 6.x 的 `@vue/devtools-api`（只在开发环境使用，不进生产包）；生产入口包 gzip 后增加约 8.5 KB | 现有 `http` 加每页的组合式函数、VueUse 的 `useAsyncState` |
| `@vueuse/core` | 组合式工具集，按需具名导入，未用到的函数会被 tree-shake。目前在 `packages/ui` 的分栏布局中用 `useMediaQuery`（窄屏断点）、`useResizeObserver`（侧栏内容显示后写回滚动位置），在 `packages/map-vue` 的 `useShownElementSize` 中用 `useElementSize`，在 `packages/map-tools` 的绘制工具中用 `useEventListener`，都会在作用域销毁时自动移除监听。element-plus 2.14.6 内部依赖 15.0.0，所以这里也用 15，打包时只有一份；15.0.0 还没出过补丁版本，但它已经随 Element 在项目中运行，选 14 反而会多打包一份 | 手写 matchMedia、ResizeObserver 的封装 |
| `vite` | 开发服务器与构建工具，8.x 内部使用 Rolldown 打包 | webpack、Rsbuild |
| `@vitejs/plugin-vue-jsx` | 用 Babel 编译 Vue 的 TSX，支持 Vue 专有的 JSX 语义 | `@vitejs/plugin-vue`（SFC，ADR 0001 未采用） |
| `vite-plugin-static-copy` | 把源码里的资源的最小显示级别 `resource-min-zooms.json` 复制到产物根目录（ADR 0137），见 [vite-config.md](vite-config.md)"不经过打包的文件"。只有应用用到，版本写在这里，不在 catalog；原来还复制 Cesium 的运行时文件，随引擎移除（ADR 0153） | 放进 `public/`（源码就导入不了它）、自己写插件 |
| `sirv` | 开发服务器把 `/3dt/*`、`/design.local/*` 映射到未入库的 `local/`（ADR 0141），见 [local-files.md](local-files.md)。Vite 提供 `public/` 用的也是它 | 手写中间件 |
| `sass-embedded` | 编译 `*.module.scss`；通过嵌入协议调用原生 Dart Sass，比纯 JS 版 `sass` 快 | `sass`、Less、原生 CSS |
| `@mx/icons` | workspace 内部包（ADR 0014）。`workspace:*` 表示始终使用本仓库 `packages/icons` 的当前代码，pnpm 用符号链接连接，见 [internal-packages.md](internal-packages.md) | — |
| `axios` | HTTP 请求，只在 `shared/http/client.ts` 中使用（ADR 0011） | ky、原生 fetch |
| `zod` | 接口返回值的校验与类型推断（ADR 0011） | valibot、手写类型守卫 |
| `idb-keyval` | 偏好存在 IndexedDB，只用 `createStore`、`get`、`set`、`del`，只在 `shared/storage/idb-store.ts` 中使用；一个数据库只放一个仓库（ADR 0042） | localStorage（同步、阻塞主线程、容量小）、idb（完整的封装，用不到事务和索引） |
| `jwt-decode` | 读取登录 token 的过期时间，只在 `shared/auth/token.ts` 中使用；不校验签名（ADR 0015） | 手写 base64url 解码 |
| `sm-crypto-v2` | 登录密码的 SM2 加密，只在 `features/auth/password.ts` 中使用；底层是 `@noble/curves`，已与旧项目的 sm-crypto 交叉验证兼容（ADR 0015） | sm-crypto |
| `maplibre-gl` | 二维地图（ADR 0002、0019），只在 map-core 的适配器和 app 的装配中导入。6.x 只提供 ESM，Worker 由 app 用 `?worker&url` 导入后交给 `setWorkerUrl`；依赖里的 `@types/geojson`、`@maplibre/maplibre-gl-style-spec` 不会暴露给应用，要用时自己声明，版本与它保持一致。主模块约 1 MB、Worker 510 KB，地图页必须懒加载 | mapbox-gl（2.0 起为专有许可）、OpenLayers |
| `three`、`@types/three` | 驾驶舱的江苏地图（`shared/dashboard/map`，ADR 0163），和三维（`packages/map-three`，ADR 0147）共用；版本写在 catalog，沿用原来的精确版本。lint 只对 `packages/map-three` 和 `shared/dashboard/map` 放开（见 [oxlintrc.md](oxlintrc.md)），产物检查要求它只在动态分块里 | — |
| `gaussian-splat-lite` | LCC2 高斯泼溅（ADR 0149），只在 `packages/map-three` 中导入（lint 检查，驾驶舱也不能用），单独分块，第一次加载 LCC2 模型时才下载。Apache-2.0，基于 Three.js（要求 0.187 以上），支持 LCC2 的流式 LOD，LICENSE、NOTICE 由构建从安装的包里带进产物的 `licenses/`（[vite-config.md](vite-config.md)"第三方许可"）。一个人维护、发版很快，精确锁定在 PoC 验证过的 1.6.1，按"发布满 3 天"升级、不跟最新；它会在渲染回调以外调用 GL，每次升级重跑 GL 监听（[map-three.md](../modules/map-three.md)"高斯泼溅"） | XGRIDS 的 LCC Web SDK（AppKey 绑定域名，要在线授权）、自己写读取和渲染 |
| `@maplibre/maplibre-gl-style-spec` | MapLibre 样式规范的工具：map-core 用它的 `diff` 对比样式快照（ADR 0022），以后在三维和 Worker 里求值表达式和过滤条件（ADR 0021、0024）。它本来就是 maplibre-gl 的依赖，pnpm 不允许使用没有声明的包，所以自己声明；版本范围与 maplibre-gl 声明的相同（`^26.4.4`），两者解析到同一个版本，只打包一份 | 手写求值器（旧项目的做法，ADR 0020） |
| `@types/geojson` | GeoJSON 的类型，并提供全局命名空间 `GeoJSON`：style-spec 和 maplibre-gl 的声明文件依赖它，要在 tsconfig 的 `types` 中加载，否则相关类型会悄悄变成错误类型（见 [tsconfig.md](tsconfig.md)）。版本范围与 maplibre-gl 依赖的相同 | — |
| `geographiclib-geodesic` | 椭球面上的距离和面积（ADR 0024 第 4 条、ADR 0035），在 map-core 的测量、`shared/map/area`（自定义范围的面积、周长，在 Worker 里运行，不能导入 map-core 的入口）和驾驶舱地图的比例尺（`shared/dashboard/map/map-view.ts`）中使用。Karney 算法的作者维护，MIT 许可，自带类型；只有 CommonJS 格式的压缩包（32 KB），由 Vite 预构建处理。参数是先纬度后经度，map-core 的封装负责转换 | geodesy（Vincenty，没有椭球面积）、turf（球面） |
| `@turf/bbox` | 选中要素的外包范围，定位时 `fitBounds` 用（ADR 0047），只在 `features/resource-map/feature-query.ts` 中使用。turf v7 的单个包，自带类型；依赖 `@turf/helpers`、`@turf/meta` | 自己遍历坐标 |
| `@turf/boolean-point-in-polygon` | 判断点在哪个区县的多边形里（ADR 0037，`shared/map/region`）；发给后端的几何的有效性检查（ADR 0051，`packages/map-tools/src/query-geometry.ts`）。turf v7 的单个包（按需安装，不用 `@turf/turf` 全家桶），自带类型，处理洞和多面；依赖 `@turf/helpers`、`@turf/invariant` 和 `point-in-polygon-hao` | 自己写射线法 |
| `@turf/intersect` | 识别范围和区划求交（ADR 0051，`shared/map/region/region-scope.ts`）；自定义范围与区县求交、自己和自己求交整理成有效的面（ADR 0121，`shared/map/area`）。turf v7 的单个包，自带类型；底层是 `polyclip-ts`（0.x，用 `bignumber.js` 做精确计算） | 差集、手写多边形裁剪 |
| `@turf/boolean-intersects` | 要素的几何和区划范围是否相交（ADR 0051），只在 `shared/map/region/region-scope.ts` 中使用。turf v7 的单个包，处理点、线、面和多部分的几何 | 只判断要素的一个顶点 |
| `@turf/bbox-clip` | 求交前先按识别范围的外包矩形裁掉区划远处的边（Sutherland–Hodgman），在 `shared/map/region/region-scope.ts` 和 `shared/map/area/area-coverage.ts`（节点多的自定义范围先裁到区县的外包框）中使用；南京市界的求交从约 140 ms 降到 1～20 ms（见 modules/shared-map.md"区划裁剪"） | 直接求交、自己写矩形裁剪 |
| `@turf/simplify` | Douglas-Peucker 算法简化：发给后端的几何放不进地址时（ADR 0051 第 4 节，`packages/map-tools/src/query-geometry.ts`，简化不保证结果有效，由同一个文件里的有效性检查把关）；节点多的自定义范围在分析前简化、缩略图的轮廓（ADR 0121，`shared/map/area/area-geometry.ts`） | 自己写简化 |
| `@turf/union` | 被瓦片切开的面合成一块（资源叠加项的徽标每块地一个），只在 `shared/map/polygon-anchor.ts` 中使用。turf v7 的单个包，版本同其他 turf 包，自带类型；底层同 `@turf/intersect`，是 `polyclip-ts`（依赖都已经在锁文件里）。有退化输入时可能抛错，调用方退回最大的一片 | `@turf/intersect`（只能求交）、直接用 `polyclip-ts`（要另外声明一个 0.x 的包） |
| `polylabel` | 面的不可达极点（离边最远的内部点），给资源叠加项的徽标找地块中间的位置，只在 `shared/map/polygon-anchor.ts` 中使用。Mapbox 的库，MapLibre 给面放标注用的也是这个算法；ISC 许可，纯 ESM，依赖 `tinyqueue` 3（锁文件里原有）；不带类型。精度太粗时直接返回角点、距离为 0，调用方按短边限制精度 | `@turf/point-on-feature`（不保证在中间）、`@turf/center-of-mass`（凹多边形可能落在外面） |
| `@types/polylabel` | polylabel 的类型（它不自带），只在开发时使用；2.x 对应 polylabel 2，签名对照过 `polylabel.js`（环的数组、精度，返回带 `distance` 的坐标） | — |
| `@maplibre/geojson-vt`、`@maplibre/vt-pbf` | 只在演示分支：企业点的 Mock 瓦片（[industry-space](../demo/industry-space.md)），把 3500 个点按要的瓦片切开（geojson-vt）、编码成 MVT（vt-pbf），只在 `app/demo/mock-tiles.ts` 中使用，开关打开、第一次请求企业点瓦片时才加载。两个都是 maplibre-gl 6.12 自己的依赖，版本同它用的（6.1.2、4.3.2，锁文件里原有，用 `pnpm add --offline` 安装），自带类型；挑到 `main` 时不带过去 | 手写只编点的编码器（约 80 行，参考 `tools/probe-resource-classes/test-tile.ts`） |
| `shpjs` | 读 Shapefile 的 .shp，按 .prj 用 proj4 转为经纬度（ADR 0121），只在 `shared/map/area/area-file.ts` 中使用，在 Worker 里按需动态导入。MIT 许可；6.x 是纯 ESM，依赖 `proj4`、`but-unzip`、`parsedbf`；不带类型声明，只在 `shared/map/area/shpjs.d.ts` 声明用到的 `parseShp`（`tsconfig.worker.json` 要包含这个文件） | 自己写 .shp 解析和投影换算、`shapefile`（不读 .prj，2019 年后没有发布） |
| `fflate` | 解压上传的 Shapefile 压缩包（ADR 0121），只在 `shared/map/area/area-file.ts` 中使用：先只读目录、按解压后的大小拦下过大的压缩包，再解压用得上的文件。MIT 许可，无依赖，自带类型；0.x 的小版本按大版本对待。依赖树里原有同一版本 | shpjs 自带的解压（读不到目录，说不清缺了哪个文件）、JSZip |
| `d3-force` | 资源管理"自助取数"知识图谱的力导布局（ADR 0089、0126），只在 `features/resource-management/extraction/graph-layout.ts` 中使用，随关系图的运行时懒加载。精确锁定旧项目 D3 7.9 的子包版本，和 `d3-geo`、`d3-polygon` 一样；依赖 `d3-dispatch`、`d3-quadtree`、`d3-timer`。类型来自 `@types/d3-force` | ECharts 自带的力导（坐标和旧页面不同）、G6 4（ADR 0089） |
| `sortablejs` | 资源图层面板的拖动排序（ADR 0054）：资源图层面板下段"图层"，二维资源和三维模型平铺在一个列表里、一个实例（ADR 0161，取代 ADR 0157 的两组），只在 `shared/composables/useSortableList.ts` 中使用（测试可以导入它来模拟放下）。只认手柄、每个列表一个实例，放下后先把 DOM 还原，再把位置交给拥有者，由 Vue 重新渲染；MIT 许可，无依赖。没有用 `@vueuse/integrations` 的 `useSortable`：它默认直接改数组，我们的顺序在拥有者里，自己包一层更直接，也少一个依赖 | ElTree 自带的拖放、自己写指针事件（ADR 0054） |
| `@types/sortablejs` | SortableJS 的类型（它不自带），只在开发时使用 | — |
| `marked` | AI 对话的回答是 Markdown（表格、列表、加粗），转成 HTML；只在 `features/ai-chat/markdown.ts` 中使用，随 AI 对话页懒加载。旧项目用的同一个库；自带类型，无依赖 | markdown-it |
| `dompurify` | 净化 marked 转出的 HTML 再用 `innerHTML` 显示，标签白名单沿用旧项目，属性只留 `href`、`title`；只在 `features/ai-chat/markdown.ts` 中使用。旧项目用的同一个库，自带类型 | 只转义、不渲染 Markdown |
| `nanoevents` | 地图内核的带类型事件（ADR 0023）。实现只有 25 行，无依赖；`on` 返回取消订阅的函数，直接登记到释放栈。map-core 对外只暴露自己的 `Unsubscribe` 类型，不暴露它的类型 | mitt（`on` 不返回取消函数，2023 年后没有发布）、`EventTarget` |
| `core-js` | 补齐资源释放的标准接口：只在 `app/main.ts` 的最前面引入 `es/symbol/dispose`、`es/disposable-stack` 两个模块（ADR 0023）。入口包实测增加 21.8 KB（gzip 7.9 KB）。安装脚本不执行（见 pnpm-workspace.md）；lint 的 `no-unassigned-import` 已放行 `core-js/**` | 在 utils 里自己实现约 60 行 |
| `msw` | 测试中在网络层模拟接口，只用 `msw/node`；安装脚本不放行（见 pnpm-workspace.md） | axios-mock-adapter |
| `proj4` | LCC2 配准工具 `tools/lcc2-register/` 把 EPSG 投影坐标换成经纬度（ADR 0149 第 4 节）；只是开发依赖，运行时代码不能导入（lint 的 `no-restricted-imports`，见 [oxlintrc.md](oxlintrc.md)），清单里存换算好的摆放。和 `shpjs` 带进来的是同一份 2.22.0，自带类型 | 运行时按 `offset` 换算（ADR 0149 没有采用）、手写高斯投影 |
| `opentype.js` | 解析字体、把系统名称转成 SVG 轮廓，只在 `tools/system-title/` 中使用（ADR 0012）；2.0 没有自带类型，用本地的最小声明 | fontkit、harfbuzzjs |
| `vitest` | 测试运行器，复用 `vite.config.ts`（ADR 0010） | Jest |
| `@vitest/browser-playwright` | Vitest 浏览器模式的 Playwright 驱动（ADR 0040），会带上 `@vitest/browser`。它对 `vitest` 的依赖是精确版本，两者要一起升级 | WebdriverIO 驱动、Vitest 默认的 preview（不能无界面运行） |
| `playwright` | 浏览器测试用来启动 Chromium（ADR 0040），版本独立管理（驱动对它的依赖是 `*`）。浏览器本身不随依赖安装，第一次要运行 `test:browser:install`。加载耗时的实测脚本 `tools/measure-map-load/` 也用它驱动本机的 Edge（见 modules/perf.md） | — |
| `@vue/test-utils` | Vue 官方的组件挂载与交互库 | — |
| `jsdom` | 测试时在 Node 里模拟 DOM | happy-dom（ADR 0010 有实测对比） |
| `@types/node` | 只给 `vite.config.ts` 提供 Node 类型 | — |
| `typescript` | 提供 `tsc` 命令，和根目录一样引用 catalog 的精确版本 | — |

`@types/node` 要跟随 Node 运行时的大版本（当前是 24），不要随 latest 升到 26。`pnpm deps:check` 会一直把它列为可升级，这是预期行为。

## 暂不修复的安全告警

下面两个中危告警（2026-11-04 用 `pnpm audit` 和官方公告核对，2026-11-14 复核）只来自开发依赖，`pnpm audit --prod` 没有公告，受影响的代码在这个项目里不会执行，所以不强制覆盖版本，等上游换大版本：

| 告警 | 安装的版本 → 修复版本 | 谁依赖它 | 为什么不受影响 |
|---|---|---|---|
| [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)，`minimatch` 处理构造的模式时占用大量 CPU 和内存 | 10.2.6 → 11.0.1 | `eslint`、`@eslint/config-array`（`eslint-plugin-boundaries` 的 peer）；`editorconfig`、`glob`（`js-beautify` 的命令行） | 项目不运行 ESLint（ADR 0006），boundaries 和它用到的解析器都不加载 `eslint`、`minimatch`；`js-beautify` 只有命令行（`js/src/cli.js`、`js/lib/cli.js`）加载 `glob`、`editorconfig`，项目不用它的命令行，`@vue/test-utils` 的产物只在注释里提到 `js-beautify`。触发还要攻击者能传入 glob 模式 |
| [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)，`glob` 取消后仍在后台遍历目录 | 13.0.6 → 14.0.2 | `js-beautify`（`@vue/test-utils` 的依赖） | 同上，只有命令行加载。触发还要给 `glob` 传 `AbortSignal` 并依赖它限制开销 |

项目代码也没有直接导入这两个包。GitHub 上对应的 Dependabot 告警按"Vulnerable code is not actually used"关闭，备注指向本节。

**为什么不用 `pnpm.overrides`**：`js-beautify` 的最新版 2.0.3 仍声明 `glob` ^13.0.6、`editorconfig` ^3.0.2，`minimatch` 10 也没有修复版本，不覆盖就去不掉。强制覆盖要同时跨两个大版本：`minimatch` 11 删了 `makeRe()`、`regexp`、`AST` 等接口，模式的内部结构也变了，`glob` 13 不能直接配它，`glob` 14 也改了接口。这些代码不执行，所以既消除不了实际风险，测试也验证不了覆盖后是否还能用。

**上游已有的修复（2026-11-14 核对）**：

- `glob` 13.0.7（`v13-legacy` 标签）补上了这个修复，在 `js-beautify` 的版本范围内；但公告的受影响范围仍是 `<=14.0.1`，装上后 `pnpm audit` 和 Dependabot 照样会报
- `eslint` 10.15.0、`@eslint/config-array` 0.23.6 改用 `minimatch` 11，2026-11-13 发布，2026-11-16 过冷却期；`eslint` 是 boundaries 的 peer，在范围内升级就能换上
- `editorconfig` 4.0.0 也改用 `minimatch` 11，但 `js-beautify` 还没跟进

**什么时候再看**：2026-11-16 之后的那次 `pnpm deps:check` 在范围内升级，换上 `eslint` 10.15.0 和 `glob` 13.0.7，`eslint` 那条路径不再带进 `minimatch` 10，但 `js-beautify` 那条还在，两个告警都不会消失；`js-beautify` 换到 `glob` 14 或 `editorconfig` 4 后正常升级，并删掉这一节。平时每月 `pnpm deps:check` 时跑一次 `pnpm audit`。以下情况要提前处理：项目开始运行 ESLint 或 `js-beautify` 的命令行、直接使用这两个包，或者出现新的告警。

## 修改时的检查清单

- 新增依赖前，先确认现有依赖里没有同类库（AGENTS.md）；再查 `pnpm-lock.yaml` 里是否已经有其他包间接依赖它，有的话优先选同一版本，避免打包两份
- 升级 element-plus 后：检查它依赖的 `@vueuse/core` 版本，调整 `pnpm-workspace.yaml` catalog 里 `@vueuse/core` 的范围，各包保留 `catalog:`；安装后用 `pnpm why @vueuse/core -r` 确认只有一份
- 往根目录装依赖加 `-w`；精确锁定加 `-E`
- 改了 `devEngines.runtime`：同步检查 CI 能否装到对应的 Node，`@types/node` 的大版本是否一致
- 升级 `typescript`：只改 `pnpm-workspace.yaml` 的 catalog 一处，各包保留 `"typescript": "catalog:"`；安装后核对整个 workspace 解析到同一版本（`pnpm why typescript -r`）；同时评估 `oxlint-tsgolint` 是否要跟着升
- 安装时出现 `ERR_PNPM_IGNORED_BUILDS`：在 `pnpm-workspace.yaml` 的 `allowBuilds` 里逐个决定，见 [pnpm-workspace.md](pnpm-workspace.md)
