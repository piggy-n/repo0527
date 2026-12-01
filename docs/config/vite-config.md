# vite.config.ts 配置说明

对应文件：`apps/yzt/vite.config.ts`
相关决策：ADR 0165 第 6 节（服务器底图的开发映射、代理和构建检查）、ADR 0164（按部署站点发布三维模型清单）、ADR 0001（TSX）、ADR 0008（接口同源代理）、ADR 0010（测试）、ADR 0016（@mx/ui 的 Sass 入口）、ADR 0143（libs 搬成包）、ADR 0137（资源的最小显示级别）、ADR 0141（未入库的本地文件）、ADR 0149 第 8 节（gaussian-splat-lite 的 LICENSE、NOTICE）

## 整体结构

配置导出的是一个函数 `defineConfig(({ mode }) => ({ ... }))`，而不是对象。因为代理配置要读取 `.env` 中的变量，而读取哪些文件取决于运行模式（`development` / `production` / `test`）。

`defineConfig` 从 `vitest/config` 导入，而不是从 `vite`。两者是同一个函数，前者的类型多了 `test` 字段。这样开发、构建、测试共用一份配置，插件、别名、`.env` 只写一次。

## 各项配置

| 配置 | 值 | 说明 |
|---|---|---|
| `plugins` | `vueJsx()`、`systemTitlePlugin()`、`iconsPlugin()`、`staticFiles`、`site`、`localFiles`、`thirdPartyNoticesPlugin()`、`buildOutputPlugin()` | `vueJsx` 用 Babel 编译 Vue 的 TSX（ADR 0001）；两个 generators 在测试模式下不启用：`systemTitlePlugin` 同步系统名称的 SVG 轮廓（见 [modules/system-title.md](../modules/system-title.md)），`iconsPlugin` 规范化图标并更新注册表（见 [modules/icons.md](../modules/icons.md)）；`staticFiles` 把资源的最小显示级别复制到产物，`site` 按部署站点发布三维模型清单，`localFiles` 只在开发服务器上提供未入库的模型、服务器底图和原型，`thirdPartyNoticesPlugin` 构建时随附第三方包的 LICENSE、NOTICE，`buildOutputPlugin` 只在构建时检查产物，都见下文 |
| `resolve.tsconfigPaths` | `true` | 直接读取 tsconfig 的 `paths`，路径别名只在一处定义 |
| `build.rolldownOptions.output.chunkFileNames` | 函数 | 包入口所在的分块按包名命名，见下文"分块的名字" |
| `server.port`、`server.strictPort` | 有 `PORT` 环境变量时取它，并且端口被占用时直接失败 | 见下文"开发服务器的端口" |
| `server.proxy` | `/backend/` → `PROXY_TARGET`；`/ai-backend/` → `AI_PROXY_TARGET`；设了 `YZT_3DT_PROXY` 时 `/3dt/` → 它；设了 `YZT_BASEMAP_PROXY` 时 `/basemap/` → 它 | 同源代理，见下文 |
| `test` | 见下文 | Vitest 的配置（ADR 0010） |

### 生成类插件（generators）

```ts
const generators =
  mode === 'test'
    ? []
    : [
        systemTitlePlugin(titleOutlineConfig(process.cwd(), env.VITE_APP_TITLE)),
        iconsPlugin(iconsPaths(process.cwd()))
      ];
```

- 两者都在 `buildStart` 钩子中运行：开发服务器启动时、构建开始时各一次。修改 `.env` 或 `vite.config.ts` 引用的文件（例如文字轮廓的清单 `paths.ts`）后开发服务器会自动重启，所以改名称后轮廓会自动更新；`iconsPlugin` 还会监听图标目录，放入或删除 SVG 时立即处理
- 测试模式（`mode === 'test'`，即 Vitest）下不加入：测试检查已提交的结果，不在运行时改动源文件
- `systemTitlePlugin` 从 `./tools/system-title/vite-plugin.ts` 导入，带 `.ts` 扩展名，因为同一份代码也由 Node 直接运行；`iconsPlugin` 从 workspace 包的 `@mx/icons/tools` 入口导入
- 同时开着多个开发服务器时，它们都会处理图标目录；`iconsPlugin` 对此做了容错，见 [modules/icons.md](../modules/icons.md)

### 不经过打包的文件

```ts
const staticFiles = viteStaticCopy({
  targets: [
    {
      src: 'src/features/resource-map/resource-min-zooms.json',
      dest: '.',
      rename: { stripBase: 3 }
    }
  ]
});
```

- `resource-min-zooms.json` 是资源的最小显示级别（ADR 0137）：源码导入它作为内置的层级，同时复制到产物根目录，部署时换这个文件就能改；不放进 `public/`，因为 Vite 不让源码导入 `public/` 的文件。`stripBase: 3` 去掉 `src/features/resource-map`，文件直接在 `dist/` 下。生产冒烟检查它确实进了产物
- 原来还把 Cesium 的运行时文件复制到产物的 `cesium/`，随引擎移除（ADR 0153）

### 未入库的本地文件

```ts
const modelProxy = env.YZT_3DT_PROXY;
const basemapProxy = env.YZT_BASEMAP_PROXY;
const localFiles = localFilesPlugin({
  ...(modelProxy ? {} : { '/3dt': localPath('3dt') }),
  ...(basemapProxy ? {} : { '/basemap': { directory: localPath('basemap'), fallthrough: false } }),
  '/design.local': localPath('design')
});
```

模型、服务器底图和原型放在仓库根目录的 `local/`，不放进 `public/`，构建就不会复制；开发服务器把这三个地址映射过去，地址和线上一致。目录划分、`YZT_LOCAL_DIR` 和具体行为见 [local-files.md](local-files.md)。设了 `YZT_3DT_PROXY` 时 `/3dt/` 不映射到本地目录，改由 `server.proxy` 整个代理到那台服务器（清单也从它取），本机没有的模型也能在开发服务器上加载；`YZT_BASEMAP_PROXY` 对 `/basemap/` 同样（ADR 0165）。

只写目录的映射，目录里没有的文件交给后面的中间件（`/3dt/manifest.json` 这样继续从 public 提供）。`/basemap` 写成 `fallthrough: false`：缺的文件由 sirv 直接回 404，不会被 Vite 的单页回落改写成 `index.html` 并回 200。读取器靠 404 认"这一块没有"，探测靠它认"这台没有这套底图"，和线上 nginx 的 `location /basemap/ { return 404; }` 一样（ADR 0165 第 5、6 节）。

### 按部署站点发布的清单

```ts
const site = sitePlugin(process.env.YZT_SITE);
```

`tools/site/vite-plugin.ts` 的 `sitePlugin`（ADR 0164，站点和用法见 [3dt-manifest.md](3dt-manifest.md)"按站点发布"）：

- 站点名直接读进程环境变量 `YZT_SITE`，不经过 `loadEnv`：写在 `.env`、`.env.local` 里不生效，忘了删的本地文件不会把构建悄悄绑到某台服务器
- 站点从 `tools/site/sites.json` 用 fs 读，不 import：它不是配置的依赖，改它时 `test:changed` 不会把全部测试都选上（Vitest 改到配置的依赖时全选）
- 构建：设了站点时 `configResolved` 校验站点和缺的模型（写错时打包之前就失败），日志写一行站点、模型数和缺的原因；全集不是合法的 JSON 时也在这里失败，写明 `public/3dt/manifest.json`；`writeBundle` 把全集去掉缺的模型、写到产物的 `3dt/manifest.json`，覆盖 Vite 从 public 复制的全集（Vite 8 在 `renderStart` 复制 public，`vite:prepare-out-dir`）；`closeBundle` 再读一遍，以后 Vite 改了复制的时机、产物被盖回全集时构建失败。没设站点时不改清单，日志写一行"发布全集"
- 开发服务器：设了站点时在 `configureServer` 里直接注册中间件回答 `/3dt/manifest.json`。Vite 8 先调各插件的 `configureServer`，再挂代理和 public 的中间件，所以它排在 `YZT_3DT_PROXY` 的代理、`localFiles`（插件也排在它前面）和 public 之前，清单来自工作区；每次请求重新读全集和站点，改了都不用重启
- 测试里不启用（`mode === 'test'`），`vite preview` 里也不启用（`isPreview`，它只提供构建好的产物）；`buildOutputPlugin` 不用改，`3dt/` 下仍然只有清单

### 构建产物检查

`tools/build-output/vite-plugin.ts` 的 `buildOutputPlugin` 只在 `build` 生效，每次公网、内网构建都会执行，不需要另跑命令：

- 检查全部分块的模块清单，禁止包含 `src/pages/dev/`；再检查磁盘文件，禁止残留 `Dev*Page` 文件、`design.local`、`3dt/` 下清单以外的内容、顶层的 `basemap/` 目录和任何 `.bundle`、`.bundlx` 文件（服务器底图，ADR 0165）。只检查、不清理：原型、模型数据和服务器底图不放在 `public/`（[local-files.md](local-files.md)），放错了构建失败，错误信息写明该放到哪里
- 从入口分块沿静态 `imports` 检查依赖，禁止包含 MapLibre（`maplibre-gl`）和 Three.js（`three`、`3d-tiles-renderer`，驾驶舱和 `@mx/map-three` 都只能在动态分块里，ADR 0147 第 7 节）；不遍历动态导入，地图运行时仍可按需加载、预加载。map-vue 的上下文会连带 maplibre-gl，所以给地图页包的那一层（注入预加载三维模块的函数和三维引擎的能力）也放在地图页的分块里（ADR 0079 第 2 节）
- 关闭天地图时，有效的 `VITE_TIANDITU_KEY` 必须为空；扫描文本产物，禁止残留按 `production` 模式读取的公网 key，错误只报告文件名。未调用的天地图地址模板允许保留，不以域名字符串代替运行时开关

检查失败会让构建失败。本机部署构建和 CI 使用同一套检查；CI 同时执行公网和内网构建。

### 第三方许可

`tools/third-party-notices/vite-plugin.ts` 的 `thirdPartyNoticesPlugin` 只在 `build` 生效，只处理带 NOTICE 的包：Apache-2.0 的包带了 NOTICE，分发时就要随附它。这样的包随附 NOTICE、LICENSE，以及两者指向的文件。构建时看全部分块的模块清单：用到的包在 `NOTICE_PACKAGES` 里列出的，把列出的文件从安装的那个版本里读出来，放到产物的 `licenses/<包名>/`，路径和文件名不变（NOTICE、LICENSE 里按文件名指向别的文件）。部署时的位置见 [deployment.md](../deployment.md) 的"第三方许可"。

| 包 | 带上的文件 | 说明 |
|---|---|---|
| `echarts` | `LICENSE`、`NOTICE`、`licenses/LICENSE-d3` | LICENSE 末尾指向 d3 的 BSD 3-Clause 全文 |
| `gaussian-splat-lite` | `LICENSE`、`NOTICE`、`THIRD_PARTY_LICENSES.md` | ADR 0149 第 8 节；NOTICE 指向的 THIRD_PARTY_LICENSES.md 是这个包的第三方许可全文和声明，包括 XGRIDS 对 LCC2 格式的声明，内容以文件为准 |

- 文件不入库，每次构建从 `node_modules` 读，清单里的文件升级后自然是新版本的内容
- 构建只在两种情况下失败，错误写明包名和文件：产物里有带 NOTICE（`NOTICE`、`NOTICE.txt` 等）的包，却完全不在清单里；清单里列的文件不存在了（升级后改名或删掉）。新加这样的包时，先看它的 NOTICE、LICENSE 里还指向哪些文件，再一起写进清单
- 检查不到、要人工核对的：清单里的包升级后 NOTICE、LICENSE 新指向的文件（`echarts` 写的是 `^`，小版本会自己升）；NOTICE 不叫 `NOTICE*` 的包；Worker 里的依赖（Worker 单独打包，不在主构建的分块里）；[deployment.md](../deployment.md) 的表。2026-11-11 装的依赖里带 NOTICE 的只有这两个包和 Playwright、TypeScript 这类开发工具
- 清单里的包没进产物时不带它的文件；同一个包打进了两个版本时构建失败（只带一个版本的文件不对）
- 范围之外：其余依赖的许可没有随产物提供，包括没有 NOTICE 的 Apache-2.0 包（3d-tiles-renderer、idb-keyval、docx-preview 等）的 LICENSE，以及 MIT、BSD 包的版权声明。要不要提供、怎么提供还没定，记在 [backlog](../backlog.md)。Vite 自带的 `build.license` 只收集 LICENSE、不收 NOTICE，这里没有用

### 测试

`test` 下分成两个项目（`test.projects`，ADR 0040）：`unit` 是 jsdom 和 Node 里的测试，`browser` 是真实浏览器里的测试。两个项目都写了 `extends: true`，继承上面的插件、别名和 Sass 配置。两个项目共用的字段写在 `test` 下：

| 字段 | 值 | 说明 |
|---|---|---|
| `fsModuleCache` | `true` | 把转换结果缓存到根目录的 `node_modules/.vitest-cache`，之后的运行跳过转换，见下文"测试耗时" |
| `unstubEnvs` | `true` | 每个用例结束后撤销 `vi.stubEnv`。已用对照实验验证：关掉后，一个用例修改的环境变量会泄漏到下一个用例 |
| `env` | `VITE_RESOURCE_MIN_ZOOM_ENABLED`、`VITE_PREFERENCES_ENABLED`、八个 `VITE_PREFERENCE_*`、`VITE_LAYER_HINTS_ENABLED`、六个 `VITE_LAYER_HINT_*`，都是 `'true'`；`VITE_MAP_MOUSE_2D`、`VITE_MAP_MOUSE_3D` 是 `'maplibre'`、`'cesium'`（同提交的 `.env`）；`VITE_LAYERS_PER_DIMENSION` 是 `'false'`（提交的 `.env` 是 true）；`VITE_SCENE_GROUND_CLAMP` 是 `'true'`、`VITE_SCENE_TERRAIN` 是 `'none'`（测试不请求天地图，ADR 0170）；`VITE_DEMO_MOCK` 是 `'false'`（演示分支的 Mock，要它的用例自己打开） | 固定部署时决定的开关：很多用例依赖"有最小显示级别""偏好照常恢复""行内提示都显示""二三维共用一套已添加的资源"的行为，改 `.env` 不影响测试（ADR 0132、0140、0167、0169）。测试开关本身的用例用 `vi.stubEnv` 覆盖 |

`unit` 项目：

| 字段 | 值 | 说明 |
|---|---|---|
| `include` | `['src/**/*.test.{ts,tsx}', 'tools/**/*.test.ts']` | 测试文件和源文件放在一起；`tools/` 下是 Node 端的检查测试，例如图标是否已规范化 |
| `exclude` | 默认值加上 `src/**/*.browser.test.{ts,tsx}` | 浏览器测试只在 `browser` 项目里跑 |
| `environment` | `'jsdom'` | 在 Node 里模拟 DOM，挂载组件用。不用 DOM 的测试文件在第一行写 `// @vitest-environment node` 改用 Node 环境，见下文"测试耗时" |
| `setupFiles` | `['src/test-setup.ts']` | 每个测试文件运行前执行。里面调用 `@vue/test-utils` 的 `enableAutoUnmount(afterEach)`：每个用例结束后卸载用 `mount` 挂载的组件，查询、定时器、ResizeObserver 随之停止，进行中的查询被取消，不会有晚到的请求落到下一个用例（之前出现过 MSW 报"没有匹配的处理函数"）。用例里手动 `unmount()` 过的组件会再卸载一次，这一版 Vue 下是空操作，不报错也不警告。已用对照实验验证：去掉这一项后，前一个用例挂载的组件没有被卸载。另外把发布的默认符号 `resource-symbol-defaults.json` 换成空的（ADR 0154）：它是随时会换的导入数据，其他测试按代码算出的默认符号断言；测试文件自己 `vi.mock` 同一个文件时用它自己的（`symbol-defaults.test.ts`），`?raw` 读原文不受影响。已验证：写进一份默认符号、去掉这一项后，`style-registry.test.ts` 里断言默认颜色的 4 个用例失败 |
| `server.deps.inline` | `['element-plus']` | 让 Vitest 处理 element-plus，而不是交给 Node 直接加载。不加的话，Element 表单的校验在测试中永远通过，见下文 |

`browser` 项目（ADR 0040）：

| 字段 | 值 | 说明 |
|---|---|---|
| `include` | `['src/**/*.browser.test.{ts,tsx}']` | 只有依赖真实引擎或真实布局的用例 |
| `setupFiles` | `['src/test-setup.ts', 'src/test-setup.browser.ts']` | 后者调用 app 的 `setupMapRuntime()`：Worker 地址、Worker 数量和 MapLibre 的 CSS 与生产用同一份装配 |
| `browser` | `vitest.shared.ts` 的 `browserTestOptions` | 下面几项，应用和各个包共用一份（ADR 0143） |
| `browser.enabled` | `true` | 默认是 `false`：不写的话这些用例仍在 Node / jsdom 里跑（读 Vitest 5.0.2 的源码确认：`resolved.browser.enabled ??= false`） |
| `browser.provider` | `playwright({ launchOptions: { args: ['--use-angle=swiftshader'] } })` | Playwright 驱动 Chromium；显式选软件渲染，减少本机和 CI 之间渲染后端的差异 |
| `browser.headless` | `true` | 不弹出浏览器窗口，CI 也能跑 |
| `browser.viewport` | `1280 × 800` | 固定视口；用例自己的容器尺寸另外写死 |
| `browser.screenshotFailures` | `false` | 默认失败时往仓库目录的 `.vitest/attachments` 写截图；不做截图比对，CI 也不上传附件，所以关掉 |
| `browser.instances` | `[{ browser: 'chromium' }]` | 只用 Chromium（ADR 0040） |

没有开启 `globals`，测试文件显式导入 `describe`、`it`、`expect`，和 AGENTS.md"不使用自动导入"一致。Vitest 5 默认开启 `clearMocks`，每个用例之间会清空 mock 的调用记录。

#### 浏览器测试（5C.1a 实测）

- Playwright 1.64 自带的 Chromium 156 无界面版默认就用 SwiftShader 软件渲染 WebGL2，Windows 上有显卡、不加参数也是如此（渲染器是 `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)`）。环境用例 `src/browser-environment.browser.test.ts` 检查 WebGL2 能否创建并输出渲染器和浏览器版本
- 浏览器只装无界面版（`pnpm --filter yzt test:browser:install`），Windows 上解压后约 280 MB，放在用户目录的 Playwright 缓存里
- CI（ubuntu-latest）第一次运行就通过，Linux 上的软件渲染没有问题：安装浏览器和系统依赖 14 s，`pnpm test` 54 s
- 同一个测试文件的用例共用一个页面：每个用例自己创建容器，结束时移除；`using` 释放视图和会话
- 在本会话的终端里，Vitest 自动换成了不打印通过用例日志的简洁报告器，环境用例输出的渲染器信息要加 `--reporter=default` 才看得到；CI 用默认报告器，日志照常显示
- 阶段五曾出现运行中预构建触发重载，清缓存后未复现，当时没有额外配置。驾驶舱验收时公共下载能力间接引入 `axios`，完整回归再次出现 `Vite unexpectedly reloaded a test`；Linux 干净环境进一步暴露 Vue Query、Disposable polyfill、中文语言包、JWT、Pinia 和路由的延迟发现。现在仅在 `browser` 项目将这八个已观察到的入口加入 `optimizeDeps.include`，避免运行中补预构建；修改后必须以新的 Vite 浏览器缓存验证，不能只跑暖缓存
- 驾驶舱加入后，MapLibre 与 Three.js 的软件 WebGL 测试并行出现渲染超时；`browser` 项目设置 `fileParallelism: false`，逐文件运行并保留原有超时断言。普通单元测试的并行方式不变，不改变生产构建或业务行为

#### 为什么要 inline element-plus

阶段二写登录表单的测试时发现：表单什么都没填，`ElForm` 的 `validate()` 却返回 `true`。排查过程（均已实测）：

1. Vitest 默认把 `node_modules` 里的包交给 Node 直接加载（externalize），不经过 Vite
2. element-plus 的 ESM 代码 `import AsyncValidator from 'async-validator'`。async-validator 没有 `exports` 字段，Node 按 `main` 加载它的 CommonJS 版本，默认导出拿到的是整个 `module.exports`，也就是 `{ default: Schema }`，多包了一层
3. `new AsyncValidator(...)` 因此抛出 `TypeError: AsyncValidator is not a constructor`。`ElFormItem` 把这个异常当作校验失败 reject，但 reject 的值是异常对象上并不存在的 `fields`，即 `undefined`
4. `ElForm` 把各项 reject 的值展开合并成出错字段；展开 `undefined` 得到空对象，于是判定"没有出错的字段"，`validate()` 返回 `true`，控制台也没有任何输出

浏览器中由 Vite 打包，走的是 async-validator 的 ESM 版本，不受影响。只在测试中出现，而且表现为"测试通过"，所以很隐蔽。

加入 `server.deps.inline` 后，element-plus 由 Vitest 处理，它对 async-validator 的导入会经过 Vitest 的 CommonJS 兼容处理，校验恢复正常。去掉这一项，`useLoginForm` 的 3 个校验用例会失败（已验证）。

代价：element-plus 每次运行都要重新转换，本机上全部测试从约 6 秒增加到约 20 秒。也试过依赖预构建（`deps.optimizer` 的 `client`、`ssr`，单独使用或与 inline 一起），校验仍然返回 `true`，没有采用。阶段五开启 `fsModuleCache` 后，转换结果缓存在磁盘上，只有第一次运行需要转换。

#### 测试耗时（阶段五 5A.0 实测）

阶段四结束时记下的约 51 秒没有复现：2026-10-09 不开缓存跑了 5 次，是 32～40 秒；只跑阶段三就有的 37 个文件也要约 38 秒，所以变慢不是阶段四新增的测试造成的，那次大概是机器负载高时测的。波动在 ±4 秒左右，比较时要多跑几次。

Vitest 5 运行结束时会打印各部分所占的比例：导入 32～36%、转换 28～31%、创建 jsdom 26%，跑用例只占 8%。每个测试文件隔离运行，都要重新创建 jsdom、重新导入 element-plus（它必须由 Vitest 处理，见上文），所以时间花在每个文件的准备上。

| 做法 | 结果 | 结论 |
|---|---|---|
| `fsModuleCache` | 第一次运行写缓存，之后约 25 秒（快约 25%）；第一次没有稳定变慢 | 采用，CI 里同样开启 |
| 不用 DOM 的文件用 Node 环境 | 单个文件从 1.14 秒降到 0.26 秒；整体再快 2～3 秒 | 采用：19 个文件在第一行写 `// @vitest-environment node` |
| `pool: 'vmThreads'`（每个工作线程只建一次 jsdom） | 13 个文件失败：MSW、axios 和结构化克隆在不同的 VM 上下文之间出问题 | 不用 |
| `isolate: false`（各文件共享环境和模块） | 20 多个文件失败：模块里的状态（Pinia、查询缓存、会话）在文件之间共享 | 不用 |
| `pool: 'threads'`、减少并行数 | 只差 1～2 秒，在波动范围内 | 不改 |

**缓存的失效**：缓存键由模块的路径和内容、Vite 配置（root、mode、resolve、插件名、配置文件本身的内容）、`NODE_ENV` 和 Vitest 版本组成（2026-10-09 读 Vitest 5.0.2 的源码确认），不包含插件的选项；用到 `import.meta.glob` 的模块不缓存。缓存放在 `node_modules` 里，重装依赖时自然清掉。改了插件的选项、或怀疑测试用的是旧的转换结果时，执行 `pnpm --filter yzt exec vitest --clearCache`（同时清掉用于排序的运行记录）。

**Node 环境**：在 Node 环境下也能通过的测试文件——纯逻辑、包里的会话与 Worker 通信层、`tools/` 下的 Node 脚本——在第一行写 `// @vitest-environment node`。忘了写只是慢一点；写了但实际用到 DOM，会因为 `document` 未定义而直接失败，不会悄悄通过。Node 和 jsdom 有细小差别，例如 `DOMException` 在 Node 和浏览器里都是 `Error` 的实例，在 jsdom 里不是（Worker 通信层的错误处理两种都兼容）。

**大库在文件开头导入**：Vitest 不给收集阶段（导入测试文件和它的静态依赖）计时，只限制 Worker 启动的时间（2026-10-29 读 Vitest 5.0.5 的源码确认），用例里第一次导入大库的时间算进用例的超时。所以要导入整个大库的测试在文件开头静态导入，用例里的动态导入拿到的是模块表里已有的模块，不靠加大用例的超时。这条来自 Cesium：交给 Node 直接加载约 1400 个 ESM 文件，2026-10-28/29 全量测试的负载下在用例里第一次导入用了 28～41 秒（引擎已移除，ADR 0153）。

### 包的 Sass 入口

没有 Sass 相关的配置：样式写 `@use '@mx/ui'`，Vite 解析 Sass 时带 `sass` 条件，找到包的 `exports` 里的 `_index.scss`（ADR 0143），见 [internal-packages.md](internal-packages.md) 的"Sass 入口"。原来用 `loadPaths` 指向 `src/libs` 的做法，每个应用都要绑定目录结构，已经去掉。

已验证：开发服务器和生产构建中，顶部栏的 `@media (width < #{ui.$compact})` 都编译成了 `(width < 1200px)`。

**测试中读取 Sass 入口**：`packages/ui/src/breakpoints.test.ts` 用 `import sassEntry from './_index.scss?raw'` 读取原文，检查其中的 `$compact` 与 TS 常量一致。Vitest 默认把所有样式请求（包括带 `?raw` 的）替换成空字符串，实测拿到的是 `""`；`test.css.include` 列出的文件才交给 Vite 正常处理，所以 `packages/ui/vitest.config.ts` 只放行这个入口。

### 分块的名字

包的入口都是 `src/index.ts`，Rolldown 按目录给这样的分块命名，默认都会叫 `src-xxx.js`。`chunkName` 只对默认名是 `src` 的分块，从 `moduleIds` 里找 `packages/<名字>/src/index.ts`，换成包名（ADR 0143）。不能用 `facadeModuleId`：map-core 的分块不是某个入口的外观，它是 `null`（2026-11-05 实测）。

只改文件名，不改分块的划分。冒烟按名字找的分块（`LoginPage`、`CurrentMapPage`、`map-runtime`）不受影响。

### 读取环境变量

```ts
const env = loadEnv(mode, process.cwd(), '');
```

- 配置文件运行在 Node 里，此时 `import.meta.env` 还没有加载 `.env`，所以要用 `loadEnv` 手动读取
- 第三个参数是变量前缀，传空字符串表示读取全部变量，这样才能读到不带 `VITE_` 前缀的 `PROXY_TARGET`
- `process.cwd()` 在 `pnpm --filter yzt dev` 下就是 `apps/yzt`，和 Vite 默认的 `envDir` 一致

### 代理

```ts
proxy: {
  [`${apiBaseUrl}/`]: {
    target: env.PROXY_TARGET,
    changeOrigin: true,
    rewrite: path => path.slice(apiBaseUrl.length)
  }
}
```

| 字段 | 说明 |
|---|---|
| 键 `/backend/` | 以它开头的请求才转发。带上结尾的 `/`，避免误匹配 `/backend-xxx` 这样的页面路径 |
| `target` | 后端地址 |
| `changeOrigin` | 把请求头中的 `Host` 改成目标地址，有些后端或网关会校验它 |
| `rewrite` | 去掉 `/backend` 前缀：`/backend/system/upms/user/detail` → `/system/upms/user/detail` |

`vite preview` 的 `preview.proxy` 默认沿用 `server.proxy`，所以 `PROXY_TARGET` 写在所有模式共用的 `.env` 里，而不是 `.env.development`，本地预览生产构建时也能连到后端。

已验证：通过开发服务器请求 `/backend/system/upms/user/detail`，后端返回 `{"code":401,"msg":"用户未登录"}`；和接口同名的页面路径 `/resource-management` 仍然返回页面。

AI 对话的后端是另一个服务，用同样的写法加了第二条：`/ai-backend/` → `AI_PROXY_TARGET`，去掉 `/ai-backend` 前缀（变量见 [env.md](env.md)，模块见 [modules/ai-chat.md](../modules/ai-chat.md)）。2026-10-28 验收时把两个目标都指向本机的模拟接口，确认 `/ai-backend/api/sessions` 转到了 AI 的目标；真实的 AI 后端还没有联调。

模型和服务器底图另有两条，只在设了变量时加：`YZT_3DT_PROXY` 时 `/3dt/` → 它，`YZT_BASEMAP_PROXY` 时 `/basemap/` → 它，都不改路径（地址和服务器上一样），`changeOrigin` 同上。Vite 8.3.5 内嵌的 http-proxy-3 原样转发 `Range` 请求头，206 和 `Content-Range` 原样写回。已验证（2026-11-17，用真实的 `vite.config.ts` 起开发服务器，代理到 `192.168.15.111:5173`）：`.bundlx` 200、81952 字节；`.bundle` 的 Range 回 206，`Content-Range` 的起点对；不存在的文件、没配的前缀和 `/basemap/` 本身回 404。两条在 `vite preview` 里同样生效。

### 开发服务器的端口

```ts
...(env.PORT ? { port: Number(env.PORT), strictPort: true } : {}),
```

- Vite 本身不读 `PORT` 环境变量。Claude 桌面端预览开发服务器时（`.claude/launch.json` 设了 `autoPort: true`），由工具挑一个空闲端口并通过 `PORT` 传入，多个会话可以各开各的服务器
- 有 `PORT` 时开启 `strictPort`：端口被占用就直接失败，不自动换到下一个端口，否则工具等的端口上没有服务器
- 没有 `PORT` 时（平时在终端运行 `pnpm --filter yzt dev`）不受影响，仍是默认的 5173，被占用时自动换端口
- 换了端口就是另一个源，localStorage 里的登录会话不共享，要重新登录

## 修改时的检查清单

- 新增代理规则：同步更新 `docs/deployment.md` 中的 nginx 示例，保持开发和生产一致
- 新增映射到 `local/` 的地址：同时写进 [local-files.md](local-files.md) 和 `docs/deployment.md`（线上怎么提供）
- 新增插件：确认它不依赖 TS 的 JS API（ADR 0003），并在本文登记；插件对测试同样生效，改完运行 `pnpm test`
- 修改插件的选项：测试的转换缓存不包含插件选项，先执行 `pnpm --filter yzt exec vitest --clearCache` 再运行测试
- 改动路径别名：只改 tsconfig 的 `paths`，不要在这里加 `resolve.alias`
- 新增包的 Sass 入口：不用改这里，写在包的 `exports` 的 `sass` 条件里，见 [internal-packages.md](internal-packages.md) 的"Sass 入口"
- 新增或升级带 NOTICE 的依赖：看它的 NOTICE、LICENSE 里指向哪些文件，同步 `thirdPartyNoticesPlugin` 的 `NOTICE_PACKAGES` 和 `docs/deployment.md` 的"第三方许可"。构建只拦得住两种遗漏：带 NOTICE 的包完全没列，或者列的文件不存在了；清单里的包升级后新指向的文件、Worker 里的依赖、deployment.md 的表都要人工核对
