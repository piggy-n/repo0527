# 常用命令说明

所有命令都在**仓库根目录**执行。每条命令按四部分说明：作用、什么时候用、执行了什么、注意事项。

脚本定义在根目录和 `apps/yzt` 的 `package.json` 里，字段说明见 [config/package-json.md](config/package-json.md)。

## 速查表

| 场景 | 命令 |
|---|---|
| 刚 clone / 切分支 / 拉代码后 | `pnpm install` |
| 第一次运行浏览器测试前（每台机器一次，升级 playwright 后再运行一次） | `pnpm --filter yzt test:browser:install` |
| 本地开发 | `pnpm --filter yzt dev` |
| 本地开发（内网配置，不请求天地图） | `pnpm --filter yzt dev:intranet` |
| 改完代码的常规检查（级别 1，见 ADR 0139） | `pnpm typecheck` → `pnpm lint` → `pnpm test:changed` |
| 全量检查（级别 3，和 CI 相同，需已安装浏览器） | `pnpm typecheck` → `pnpm lint` → `pnpm test` → `pnpm build` → `pnpm build:intranet` → `pnpm --filter yzt test:smoke` |
| 自动修复 lint 问题 | `pnpm lint:fix` |
| 写代码时持续运行测试 | `pnpm --filter yzt test:watch` |
| 只跑单元测试 / 只跑浏览器测试 | `pnpm --filter yzt test:unit` / `pnpm --filter yzt test:browser` |
| 生产产物的浏览器冒烟（只跑某个文件时后面加文件名） | `pnpm build:intranet` → `pnpm --filter yzt test:smoke` |
| 内网部署的构建 | `pnpm build:intranet` |
| 给某台服务器构建（三维模型清单按部署站点去掉缺的模型，ADR 0164） | `$env:YZT_SITE = '15-111'; pnpm build:intranet; Remove-Item Env:YZT_SITE` |
| 发布后核对服务器上的三维模型清单和模型 | `pnpm --filter yzt site:check <站点>` |
| 预览构建产物 | `pnpm --filter yzt preview` |
| 实测"点击登录 → 地图第一次加载完成"、"第一次切到三维" | `pnpm --filter yzt measure:map-load` |
| 三维的性能实测、高斯泼溅的预算（显卡机器上，ADR 0149 L.3） | `pnpm --filter yzt measure:3d` |
| 算 LCC2 模型在清单里的摆放（ADR 0149） | `pnpm --filter yzt lcc2:register <索引> --datum <米>` |
| 估计三维模型贴地的参照点（ADR 0170） | `pnpm --filter yzt 3dt:ground [模型 ID ...] --origin <服务器>` |
| 由 DEM 生成三维地形的静态瓦片（ADR 0183） | `pnpm --filter yzt terrain:tiles --input <DEM.gd>` |
| 探查资源的分类字段、瓦片是否合并（只读，要能连后端） | `pnpm --filter yzt probe:resource-classes` |
| 生成自定义监测范围的验收文件 | `pnpm --filter yzt scope-files:generate` |
| 把调好的图例样式作为默认（先用控制台片段导出，ADR 0154） | `pnpm --filter yzt symbols:import <导出文件>`，确认后加 `--write` |
| 从《指标汇总.xlsx》重新生成综合分析驾驶舱的数据 | `pnpm --filter yzt land-space:data <xlsx 路径>` |
| 每月检查依赖 | `pnpm deps:check` |
| 范围内升级 | `pnpm deps:update:within-range` |
| 大版本升级 | `pnpm deps:update:allow-major` |
| 处理安全告警 | `pnpm audit` → `pnpm why -r <包>`，见"依赖维护" |
| 升级 pnpm 自身 | `pnpm pnpm:update:project:latest` |

---

## 一、安装依赖

### `pnpm install`

**作用**：按 `package.json` 和 `pnpm-lock.yaml` 安装整个 workspace 的依赖。

**什么时候用**：

- 刚 clone 仓库
- 拉取代码或切换分支后，别人改过依赖
- 手动修改过 `package.json`

**执行了什么**：

1. 检查 pnpm 和 Node 的版本是否满足 `devEngines`；pnpm 不满足会自动下载，Node 不满足直接报错
2. 按 `minimumReleaseAge` 校验 lockfile 里每个包的发布时间（日志里的 "Verifying lockfile against supply-chain policies"）
3. 解析依赖；`package.json` 有变化时更新 lockfile
4. 从全局存储把包链接到各个包的 `node_modules`
5. 按 `allowBuilds` 决定是否执行依赖的安装脚本

**注意事项**：

- 报 `ERR_PNPM_IGNORED_BUILDS`：有新依赖带安装脚本，要在 `pnpm-workspace.yaml` 的 `allowBuilds` 里做选择，见 [config/pnpm-workspace.md](config/pnpm-workspace.md)
- 报 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`：某个版本发布不满 3 天。等几天，或者在紧急情况下用 `minimumReleaseAgeExclude` 临时豁免
- 报 "This project requires Node.js ^24"：本机 Node 版本不对，切换到 24.x
- 本机的全局配置用的是 npmmirror 镜像，CI 用 npm 官方源。lockfile 只记录校验和、不记录下载地址，所以两边可以共用

### `pnpm install --frozen-lockfile`

**作用**：严格按 lockfile 安装，不允许修改 lockfile。

**什么时候用**：CI 里使用；本地想确认"lockfile 和 `package.json` 是否一致"时也可以用。

**执行了什么**：和 `pnpm install` 相同，但 lockfile 需要更新时直接失败。

**注意事项**：CI 失败在这一步，通常是改了 `package.json` 却没提交更新后的 `pnpm-lock.yaml`。

### `pnpm add`

**作用**：添加新依赖。

**什么时候用**：需要引入新库时。先确认现有依赖里没有同类库（AGENTS.md）。

**常见写法**：

```bash
pnpm --filter yzt add lodash-es
```

给应用添加运行时依赖。

```bash
pnpm --filter yzt add -D some-tool
```

给应用添加开发依赖。

```bash
pnpm add -Dw some-lint-tool
```

给根目录添加整个仓库共用的工具，`-w` 表示 workspace 根。

```bash
pnpm add -Dw -E some-tool
```

精确锁定版本，用于不遵守语义化版本的包。

**注意事项**：

- 不指定版本时，pnpm 会选择满足冷却期的最新版本，所以可能比 npm 上的 latest 旧一点，这是预期行为
- 指定了一个发布不满 3 天的版本会直接失败
- 大版本升级要单独提交，并在提交说明里写明迁移内容（ADR 0005）

---

## 二、开发与预览

### `pnpm --filter yzt dev`

**作用**：启动 Vite 开发服务器，修改代码后浏览器自动更新（HMR）。

**什么时候用**：日常开发。

**执行了什么**：在 `apps/yzt` 里运行 `vite`。Vite 按需编译浏览器请求的模块：TSX 交给 `@vitejs/plugin-vue-jsx`（Babel），`*.module.scss` 交给 sass-embedded，`@/` 别名按 tsconfig 的 `paths` 解析。

**注意事项**：

- **开发服务器不做类型检查**。Vite 只把 TS 转成 JS，类型错误不会阻止页面运行。类型问题要看编辑器提示，或者运行 `pnpm typecheck`
- 默认端口是 5173，被占用时 Vite 会自动换下一个端口，以终端输出的地址为准；设了 `PORT` 环境变量时用它，被占用时直接失败（供 Claude 桌面端的预览分配端口，见 [config/vite-config.md](config/vite-config.md)"开发服务器的端口"）
- `--filter yzt` 指定在哪个包里运行；也可以 `cd apps/yzt` 后执行 `pnpm dev`
- 模型（`/3dt/*`）、服务器底图（`/basemap/*`）和原型（`/design.local/*`）从未入库的 `local/` 提供；在 worktree 里运行时用 `YZT_LOCAL_DIR` 指回主目录，要从服务器取模型、底图时设 `YZT_3DT_PROXY`、`YZT_BASEMAP_PROXY`，见 [config/local-files.md](config/local-files.md)

### `pnpm --filter yzt dev:intranet`

**作用**：用内网部署的配置启动开发服务器，地图不向天地图发任何请求。

**什么时候用**：开发或检查内网环境下的行为，例如没有天地图的矢量和影像，底图只有静态底图、无底图和探测到的服务器底图；`local/basemap` 或 `YZT_BASEMAP_PROXY` 提供了标准时默认标准，否则默认静态底图（ADR 0133、0165）。

**执行了什么**：运行 `vite --mode intranet`，在 `.env` 之上加载 `.env.intranet`（ADR 0032）。

**注意事项**：和 `dev` 用同一个默认端口，同时运行两个时用 `--port` 指定另一个端口。

### `pnpm --filter yzt preview`

**作用**：在本地启动一个静态服务器，预览 `pnpm build` 的产物。

**什么时候用**：想确认构建产物能正常运行，例如检查资源路径、懒加载的模块。

**执行了什么**：用 `vite preview` 托管 `apps/yzt/dist`。

**注意事项**：必须先运行 `pnpm build` 或 `pnpm build:intranet`，预览的是最近一次构建的产物；它只用于本地检查，不能当生产服务器。

### `pnpm --filter yzt title:generate`

**作用**：重新生成系统名称（取自 `.env` 的 `VITE_APP_TITLE`）和登录页 `WELCOME!` 的 SVG 轮廓。

**什么时候用**：修改了系统名称或 `tools/system-title/paths.ts` 中的文字清单，而开发服务器没有开着时。开着的话，开发服务器会因为 `.env` 或配置文件变化自动重启并重新生成，不需要手动运行。

**执行了什么**：Node 直接运行 `tools/system-title/cli.ts`，读取 `public/fonts/YouSheBiaoTiHei-2.ttf`，对清单中的每段文字，文字或字间距变了才写入 `src/shared/system-title/` 下对应的 JSON。

**注意事项**：需要本机有优设标题黑字体文件（不入库），缺少时退出码为 1；生成后记得提交 JSON。详见 [modules/system-title.md](modules/system-title.md)。

### `pnpm --filter yzt boundaries:generate <目录>`

**作用**：把旧项目的省、市、县界 GeoJSON 转换成地图用的边界数据（ADR 0033）。

**什么时候用**：边界的原始数据更新时。平时不用运行，转换结果已经提交。

**执行了什么**：Node 直接运行 `tools/boundaries/cli.ts`，读取目录下的 `江苏省界.json`、`江苏省市界.json`、`江苏省县界.json`，坐标保留 6 位小数、属性只留名称和代码，写入 `src/shared/map/boundary/data/`。

**注意事项**：目录是旧项目（yzt）的 `public/static/geojson`。旧仓库可能停在其他分支上，最好先用 `git show master-demo:public/static/geojson/<文件名>` 导出到一个临时目录再转换；原始文件的结构不符合时报错退出。详见 [modules/shared-map.md](modules/shared-map.md)"行政区边界的数据"。

### `pnpm --filter yzt basemap:generate`

**作用**：由市界、县界生成内网静态底图的地名点和缩略图（ADR 0133）。

**什么时候用**：边界数据、`static-palette.ts` 的配色变化时。平时不用运行，生成结果已经提交；缩略图和当前配色对不上时 `static-basemap.test.ts` 会失败。

**执行了什么**：Node 直接运行 `tools/static-basemap/cli.ts`，读取 `src/shared/map/boundary/data/` 的市界、县界，写入 `src/shared/map/basemap/data/jiangsu-labels.json` 和 `src/shared/map/basemap/images/static-thumbnail.svg`，打印各自的大小。

**注意事项**：不访问网络，约 1 秒完成。

### `pnpm --filter yzt measure:map-load`

**作用**：实测"点击登录 → 地图第一次加载完成"在不同网络下的耗时，输出各步骤、各资源的中位数（5E.1）；加 `--scenario switch-3d` 测进了地图以后第一次切到三维（3D.5a）。

**什么时候用**：评估地图资源的加载策略（预加载、按需加载）前后各测一次；三维阶段、阶段七改了加载方式后复测。

**执行了什么**：先 `vite build`，再由 Node 运行 `tools/measure-map-load/cli.ts`：用 `vite preview` 提供产物，Playwright 驱动本机的 Edge，每次用新的浏览器上下文打开登录页、停留几秒、登录、等到画面稳定；网络和 CPU 用 CDP 限速。原始数据写进 `local/measure/map-load/`（不入库）。

**注意事项**：要先在自己的终端设置环境变量 `YZT_MEASURE_LOGIN_NAME`、`YZT_MEASURE_PASSWORD`（加 `--mock-backend` 时不连后端、不用账号，配内网构建比较几种做法）；默认三档网络各 5 次，Slow 4G 每次约 20 秒，全部跑完约 5 分钟，期间会弹出浏览器窗口。对比几份构建时不用这个脚本（它会先构建 `dist`），直接运行 `cli.ts` 并给出 `--builds`。参数（次数、网络、停留时长、CPU 降速、多份构建等）和实测的前提见 [modules/perf.md](modules/perf.md)。

### `pnpm --filter yzt measure:3d`

**作用**：用生产代码测 MapLibre 引擎的倾斜摄影 z17、z19：到稳定、两遍飞行的帧时间、长任务和归因、显存、清晰度（飞一圈回来和飞行前比），并检查稳定时没有被拒绝的瓦片、静止时没有加载和卸载。以前按 ADR 0147 3C.4 和 Cesium 逐项比较，Cesium 引擎已移除（ADR 0153）。

**什么时候用**：改了 `packages/map-three` 的缓存、上传或渲染之后；比较缓存上限的几档（`--cache-gb`）、设备档位（`--tier`，ADR 0155、0166）；定高斯泼溅的默认预算、升级 `gaussian-splat-lite` 以后（`--only splat`，ADR 0149 L.3）；`--look` 不测量，开窗口肉眼比较、找画面糊的地方。

**执行了什么**：Node 运行 `tools/measure-3d/cli.ts`：启动前检查（模型、端口、渲染器，空页面校准帧间隔的下限）→ 用 `tools/measure-3d/vite.config.ts` 按生产模式构建测量页 → 每遍一个新的浏览器进程 → 写 `local/measure-3d/<时间>/`（`report.md`、`quality.html`、`manual.md`、`raw.json`、`shots/`、`profiles/`，不入库）。每跑完一遍就重新写一次报告，中断了也留得下。

**注意事项**：只在有真实显卡的机器上有意义，看到软件渲染直接退出（`--allow-software` 只用来确认脚本能跑）。默认参数实测 30 分钟（2026-11-08，RTX 3060，那时还要跑 Cesium 一个方案，现在应当更短，没有再测），每多一个对照方案多约 8 分钟，期间会弹出浏览器窗口，不要用这台机器。`--cull-window` 对照动着不请求的窗口：产品默认按实测的加载时间，`1` 是固定 1 秒，`off` 是动着也请求。`--cache-gb 4,6` 对照瓦片缓存的上限（到它不再加载、淘汰到一半；产品默认 2），每一档多跑一遍画质，截图和产品默认值比；`--tier low,high` 按设备档位对照（`low`、`standard`、`high`、`workstation`，ADR 0166）：缓存的两个上限、每帧上传、泼溅的总预算都按 app 的档位表（`src/shared/config/scene-tier-options.ts`），标准档现在和产品默认值相同，其余和 `--cache-gb` 一样；`--keep-images` 再给默认值和每一档各加一个"上传后保留贴图"的对照，比内存（产品默认释放，ADR 0155 第 5 节）。`--zoom-in` 给默认值和每一档各加一遍"定位后放大一级"：加载稳定后放大一级，再移开又移回同一处，看放大后有没有按估计放宽锁粗。经代理的请求 30 秒没有动静就放弃，每一遍记下模型的状态、WebGL 上下文丢失的次数。`--at <经,纬,级别,俯角,方位>` 把选中的一个场景换成这个相机；`--look` 不测量、不写结果，第一个场景每个方案开一个窗口、相机同步，左上角是读数和相机（可以直接填进 `--at`）；比较之前停下、在任意窗口按 R，所有窗口去按 R 的那个窗口的视角一起重新稳定，各档之间的数字以 `--at` 的测量为准；`--look` 配 `--at` 时要写 `--only` 选模型。`--only` 写出完整的场景 ID 时只选它。`--only splat` 只跑高斯泼溅的场景：按 `--splat-budget`（默认 `3m,6m,10m`）每个预算一个方案，模型从清单读（`local/3dt/manifest.json` 在时用它，和开发服务器一样），报告开头是"高斯泼溅的预算"一节；彭城广场的样例 2026-11-11 起在入库的清单里（`xz-pc-lcc2`）。步骤和口径见 [modules/map-three.md](modules/map-three.md)"性能验收"和"泼溅的预算"，参数见 `--help`。

**经开区的补测（ADR 0155 的待补测、首次加载误放宽的修复，2026-11-12 在显卡机器上跑过，结果见 [modules/map-three.md](modules/map-three.md)"经开区补测的结果"；以后复测照样用）**：在显卡机器上一次跑完，两条命令前后接着跑（PowerShell，仓库根目录，先 `git pull`、`pnpm install --frozen-lockfile`；`YZT_3DT_PROXY` 指向内网的模型服务器，地址见 [config/env.md](config/env.md)）：

```powershell
$env:YZT_3DT_PROXY = '<内网的模型服务器，见 config/env.md>'
pnpm --filter yzt measure:3d --only jkq- --repeat 1 --upload-mb none --cache-gb 4,6 --viewport 1920x1080 --zoom-in --load-timeout 300
pnpm --filter yzt measure:3d --only jkq-z16-tilt --repeat 1 --upload-mb none --cache-gb 6,8 --keep-images --viewport 2560x1440 --load-timeout 300 --skip-build
```

- 第一条约 1.5～2 小时（40 遍）：经开区四个场景在 1920×1080 下 2 / 4 / 6 GB，各加一遍"定位后放大一级"。复测时看：高档 6 GB 是不是整级清楚（"稳定时 / 恢复后：显示的瓦片"中间两项是 0）；放得下的档位"加载到稳定：放宽的帧"的"估计"是 0、"放大后按估计放宽锁粗了吗"是"否"；"加载中需求最高时"和实际要的（6 GB 档稳定时的缓存）比，2026-11-12 是 1.2～1.8 倍，到 2 倍就会误放宽（backlog 的"估计需求的余量"）。
- 第二条约 30～40 分钟（10 遍）：z16 倾斜在 2560×1440 要 6.7 GB，8 GB 档超过那台笔记本的 6 GB 显存。复测时看：超过显存是不是还是只变慢、不丢上下文、不崩（"WebGL 上下文 丢失 / 恢复"、"失败、超时和无效"）；`--keep-images` 的对照和默认值（释放）比渲染进程、GPU 进程的内存，产品的做法实际省多少，高档"16 GB 内存"的要求成不成立。可能把内存用完，跑之前保存其他工作。
- 结果目录拷回开发机的 `local/measure-3d/`，不进仓库（仓库是公开的）。

### `pnpm --filter yzt lcc2:register <索引> --datum <米>`

**作用**：算出 LCC2 模型写进清单的 `placement`（经纬度、高度、朝向），同时打印按索引的 `offset` 原样换算的位置作对照（ADR 0149 第 4 节）；加 `--roam` 时再从扫描轨迹给出步行的出生点、路线（`spawn`、`routes`，ADR 0156 第 4 节）和断口候选，`--walkway` 给出补的地板（`walkways`，ADR 0172）；加 `--plan` 时把轨迹、出生点、路线、补的地板画成一张平面图，挑路线段和核对用。

**什么时候用**：清单加 LCC2 模型、数据方重新导出以后；整个流程见 [config/3dt-manifest.md](config/3dt-manifest.md)"新增一个模型"。

**执行了什么**：Node 运行 `tools/lcc2-register/cli.ts`（打印、写平面图；读文件在 `source.ts`，计算在 `register.ts`，补的地板在 `walkway.ts`，画平面图在 `plan-svg.ts`）：读 `.lcc2` 索引、同级的 `info/poses.json`（扫描轨迹）和索引 `root.meshFiles` 列的碰撞网格（`data/mesh/*.ply`，按 0.2 米的方格采样出各层表面的高度）；拟合泼溅和网格相对轨迹的平移（水平先按"脚下 0.3～2.5 米有表面"粗搜，再和竖直一起按扫描仪离地 1～1.5 米细调）；加上人工修正和高程基准的差，用 proj4 换成经纬度，朝向包括子午线收敛角；最后做轨迹核对，打印离脚下的表面 1～1.5 米的比例和高度分布。

**注意事项**：
- 索引的相对路径按服务器上的层级写（如 `xuzhou/lcc2/楚王山1号/lcc2-sog-result/楚王山1号.lcc2`，[config/3dt-manifest.md](config/3dt-manifest.md)"目录层级"），默认从 `local/3dt/` 下找，worktree 里设 `YZT_LOCAL_DIR` 指回主目录；设了环境变量 `YZT_3DT_PROXY` 时（和开发服务器同一个变量，[config/local-files.md](config/local-files.md)）同一个相对路径从 `<它>/3dt/` 读，中文照写，工具按段编码。绝对路径只读本机，完整的 `http(s)://` 地址只读那个地址，这两种都不看 `YZT_3DT_PROXY`
- 从 HTTP 读时网格一个一个下载，解析完才取下一个，内存里只留一个文件；每个文件最多等 2 分钟。404、超时、连不上、返回网页（路径不存在时回退到页面）或后端的 JSON 错误，都只打印一行原因。本机模式在读网格之前先查缺了几个；HTTP 上不额外发请求，读到缺的那个才报错
- 只认 CGCS2000 3 度带、不带带号的 EPSG:4534～4554（江苏是 4548～4550）
- `--shift 东,北,上`、`--yaw 度`：人工修正，移动泼溅和网格，核对算上它；给了 `--yaw` 时拟合在转过 -yaw 的轨迹上求平移，再和偏航组成修正；`--datum 米`：高程基准的差，整体抬高，核对不算它；必填，没有默认值，漏写时命令以失败退出（按 0 算的话，徐州的数据会悄悄低 5.47 米）：徐州写 5.47，别处的数据没有量出差值时显式写 `--datum 0`（[config/3dt-manifest.md](config/3dt-manifest.md)）；`--no-fit`：轨迹不可信时不拟合
- 核对不通过（不到 80%）时以失败退出，写一行"核对不通过，不要写进清单"（带 `--plan` 时它后面还有一行平面图的路径），这一行只针对 `placement`：加了 `--roam` 时出生点、路线照样先打印出来，已作为例外进清单的模型怎么用见 [config/3dt-manifest.md](config/3dt-manifest.md)"高斯泼溅的步骤"；通过时输出的 `"placement": {...}` 原样写进清单。参数写错、文件找不到时只打印原因（找不到文件时提示相对路径从哪里找）
- `--roam`：打印轨迹的概要（每 20 米一行：局部坐标、地板、扫描仪离地、净空）和出生点（从轨迹开头往后第一个站着拿扫描仪、头顶净空 1.8 米以上的点，朝向是沿轨迹 8 米以后那一点的方向）；`--spawn-at 米` 从轨迹的这个米数往后找（扫描开头绕圈、出生点所在的区域到不了墓室时用）；`--route ID:名称:起-止[:容差]` 把轨迹上这一段做成路线（容差是这条路线拉直的水平容差，米，默认 1），可以写多次，同一模型的 ID 不能重复（重复时在读模型之前就报错）。路线的地板按扫描仪离地是否平稳选（`steadyFloors`）：概要、出生点和平面图上的轨迹（着色、垫的红色）用的是扫描仪下方 0.3～2.5 米里最高的一层，不受它影响；扫描仪从栏板、台面、展品上方掠过时那是它们的顶，人站在旁边的地上，扫描仪不跟着升高、离地突然变小。离地和前后 4 米离地的中位数相差不到 0.2 米的点地板不动（真台阶、楼梯上扫描仪跟着升降），别的点按前后 6 米内最近的平稳点沿米数插值出该在的地板（只有一侧有平稳点时直接取那一侧的地板，两侧 6 米内都没有时照旧取最高的一层），取脚下离它最近的一层，最近的一层也差 0.3 米以上、扫描仪上方 0.25 米内又没有顶（蹲着扫矮门时扫描仪贴着顶，实测离顶 0.06～0.18 米）的当成脚下没有表面、按前后插值。已知的上限：前后 4 米里一半以上的取样点在假表面上时（连续约 4 米以上的长展柜、栏板），中位数落在假表面那一侧，地板照旧被抬高；平稳的点也不和同一格里更低的层核对，扫描仪恰好抬高、离假表面的高度和平时差不多时会留下（龟山汉墓 `south` 在轨迹约 399～402 米，面板上"已走"的米数见 [config/3dt-manifest.md](config/3dt-manifest.md)"现有模型的说明"）。再取中位数去抖，眼高按这个地板算（单个点脚下可能是栏杆、展柜的顶）、取前后的最小值（门楣、梁只占一两个取样点，不能滤掉）；头顶是扫描仪上方的第一层表面，原始轨迹（几厘米一个点）的每个点都看、归到最近的取样点，取样点之间的细横杆也算进去，再拉直、抽稀，头顶不到 1.8 米的地方多写一个眼高（净空 - 0.2）；输出原样写进清单（数值不改，排版见 [config/3dt-manifest.md](config/3dt-manifest.md)"出生点和路线"）。拉直（ADR 0156）：先按水平 0.2 米、竖直 0.08 米抽稀（原来的路线），再贪心拉线：从起点起，每次在原来的路线上找最远的、能用一段直线走到的点，从那里接着找；一个点也到不了时走原来的路线的下一段。一段直线要换上去：原来的路线水平偏离它不超过容差（默认 1 米，扫描的人在通道里斜着走，左右摆约 0.5 米；`--route` 的第四段按路线改，`--straight 起-止:容差` 按轨迹米数改（可以写多次，几段重叠时取写在后面的），宽的坡道、走廊里扫描的人摆 1.5～3 米时调大，进小室又出来的地方留 1 米，否则在容差以内的往返被拉直跳过），相机沿它走时周围要空：每 0.1 米，中线和左右各 0.2 米处，离地板 0.3 米内有表面（中线可以跨过一两格的洞，两侧只沿前进方向跨；原来的点两侧本来就不空的地方，中线也不跨，否则直线会切进门框；原来的点两侧本来就不空的地方只查中线）；这一格自己没有地面的（地面的洞，或者实心的柱子、碑、台子，跨洞时相邻格都借得到地面），离地 0.5 米到原来的视点以上 0.2 米之间有表面就过不去；这一格自己有地面的，视点按这一处的头顶往低里重算（离地 0.5 米以上最低的表面减 0.2，中线和要查的两侧都算，取前后 0.5 米的最小值，不高于原来的路线在这里的眼高：网格里的顶板常有洞，门楣可能只扫到扫描仪经过的一条），重算的视点不能比原来的路线前后 1 米内最低的眼高再低 0.05 米以上（顶板起伏几厘米照样拉直，原来绕开的灯、梁、台子、栏杆不从下面或里面过）。直线上的地板按弧长比例取原来的点，最后在直线上按地板、眼高抽稀。每条路线打印的拐点计数、`--diagnose` 的明细见下一条。段怎么挑见 [config/3dt-manifest.md](config/3dt-manifest.md)高斯泼溅
- 拉直的诊断：给了 `--route` 时，每条路线打印一行拉直以后留下的拐点数，按留下的原因分开计（水平偏离超过容差；直线的中线或两侧脚下没有地面、头顶余量不够、身高范围有东西），离前后拐点连线不到所在处容差的（没拉直的摆动，`--straight` 段里按段的容差）另计，行首括号里是路线的容差和与它有交集的 `--straight` 段；加 `--diagnose`（带上它就是 `--roam`）逐个列出拐点：轨迹上的米数、局部坐标、离前后拐点连线多远和这一处的容差、原因、直线上第一个过不去的位置和挡住的表面离地多高
- 补的地板（ADR 0172）：扫描的人走过、碰撞网格里却没有人走的那层表面（玻璃栈道）时导航网格会断开。`--roam` 打印"断口候选"：轨迹上每个取样点看脚下最高的一层（同概要），三种算"断"：脚下没有表面；和前一个点差一级台阶（0.45 米，同导航网格）以上；陷在坑里，即比前面最后一处正常的地板低一级台阶以上、扫描仪离它又超过 1.5 米（人不是站在上面；真的下了一个高台阶时扫描仪离新的地面回到正常的高度，不算）。前后 2 米里至少 3 处"断"的连成一段，相隔不到 2 米的并在一起，至少 2 米长的列出来：起止、取样点数、各种"断"的个数和建议的 `--walkway` 范围（两头各往外留 2 米，取到 0.5 米）。玻璃栈道下面是梁和坑底交替，断得密；整片玻璃下面只有坑底时一路都陷在坑里；坡和楼梯是连续变化的，扫描仪举高放低也不影响（只看表面，不看离地）。工具没有导航网格，候选有误报（楼梯口、露天没有网格的地方、数据的边），在 `/dev/nav-grid` 上确认断开了两片再补。`--walkway 起-止[:宽]`（可以写多次，带上它就是 `--roam`，宽默认 1.2 米、大于 0 不超过 5）把轨迹上这一段做成一条补的地板：先按扫描仪离地推出脚下的地板（扫描仪高度减去前后 5 米里离地在 1～1.5 米的点的中位数，再按前后 1 米取中位数），只用它挑脚下离它 0.25 米以内最近的一层（两头的地板、栈道的梁），这些点的高度按前后 1 米取中位数，中间没有这样的表面的按米数插值、两头外面取最近的，再按路线的规则抽稀；整段一处这样的表面都没有时报错。不直接用推出的地板：进矮甬道时人弯腰，扫描仪降了一米，推出的地板一米内会跳 0.4～0.8 米。同一条命令里的 `--route` 经过这一段时，那几个取样点的地板取补的地板的高度、不按上面的规则选，相机不落到玻璃下面的坑底（`--walkway` 写在路线前后都一样）。输出 `"walkways"` 原样写进清单（排版见 [config/3dt-manifest.md](config/3dt-manifest.md)"补的地板"）
- `--plan 文件.svg`：再写一张轨迹的平面图，带上它就是 `--roam`。只认 `.svg`；相对路径放在 `local/` 下（worktree 里是 `YZT_LOCAL_DIR` 指的目录），按 `lcc2-plan/<模型ID>.svg` 命名，不入库；绝对路径原样。一个文件、不引用外部资源，用浏览器打开；核对不通过时也照样写。平面图在摆放打印出来以后才画、才写：目标是目录、只读、被占用时只报一行"写不了平面图 <路径>：<错误码>"、以失败退出，前面打印的摆放、出生点、路线都在。图上有：
  - 碰撞网格的地板：每格取最低的一层表面（顶板、屋顶下面的那一层），按高度分档，越深越高，刻度取轨迹脚下地板的最低到最高，超出的夹到两头；
  - 修正后的扫描轨迹，和概要同一个网格局部系：按脚下地板的高度着色（刻度和地板相同），脚下没有网格的画虚线，净空不到 1.8 米（眼高低于 1.6）的垫一道红色。脚下地板和概要一样取最高的一层，栏板、台面顶上的假地板在这里也会垫红，路线低不低以 `--route` 以后路线上的红圈为准；
  - 每 20 米的米数：和概要的行是同一批取样点，鼠标停在点上显示概要的那一行；
  - 出生点和朝向；
  - 断口候选：轨迹上那一段垫一道橙色虚线；给了 `--walkway` 时补的地板按宽度画成半透明的带子；
  - 给了 `--route` 时各段生成的路线（拉直以后、写进清单的那些点，终点带箭头）和它的 ID，路线上眼高低于 1.6 的点各一个红圈（和清单同一个判断：取整到厘米以后比，圈和清单里带眼高的点一一对应，提示里是清单写的值），图例里写每段的起止、长度和点数；
  - 比例尺、指北针和图例。正北朝上（按摆放的 `heading` 把局部系转过来），和 `/dev/nav-grid` 的平面图同一个方向；高度是局部系的 z，不是椭球高
- 楚王山1号（17 个网格文件）约 1 秒，彭城广场的样例（79 个、1565 万个三角形）约 25 秒；土山墓的平面图约 230 KB；proj4 只是这个工具的开发依赖，运行时代码不能导入（lint 检查）

### `pnpm --filter yzt site:check <站点>`

**作用**：核对一台服务器上按部署站点发布的三维模型清单（ADR 0164，[config/3dt-manifest.md](config/3dt-manifest.md)"按站点发布"），只读、不写文件：

1. 服务器上的 `/3dt/manifest.json` 是不是这个站点的组合；不是时说出它等于全集、别的站点，还是都不是（旧版本），并列出多出、少了、字段不同的模型；
2. 每个模型的入口（`tileset.json`，白膜的每种效果，`.lcc2` 索引）能取到：404、回退成网页的说服务器上没有，别的状态码、连不上的说没法判断；
3. 每个能取到的 LCC2 的第一个数据块按 [deployment.md](deployment.md) 的验收发两段 Range：206、有 `Content-Range`、不压缩、两次的 `ETag` 相同。

全部通过时退出码 0，否则 1（pnpm 还会打印 `ELIFECYCLE`）。

**什么时候用**：给一台服务器发布前端以后；新加服务器、服务器上的数据有变化时加 `--suggest`，探测全集里的每个模型，打印这台服务器缺的模型（入口 404 或回退成网页的，可以抄进站点的 `missing`，`reason` 要改成真实的原因），站点写了缺、服务器上却都能取到的也列出来；站点已经写了缺的模型标"－"，不算没通过；全集都取不到时不给建议，提示先查 nginx 的 `/3dt/`。

**执行了什么**：Node 运行 `tools/site/cli.ts`（核对在 `check.ts`，组合在 `compose.ts`，站点在 `sites.json`、由 `sites.ts` 校验）。入口一起请求、按清单的先后打印，GET 只读响应头就断开，不下载内容。

**注意事项**：
- 站点名见 `tools/site/sites.json`（现在是 `15-111`、`153-194`、`1-180`）；地址默认用站点的 `origin`，`--origin <地址>` 指定别的（前端部署在子路径下时连路径一起写）；`--timeout <秒>` 是每个请求的超时，默认 15
- 本机连不到 `192.168.153.194`，要在能访问它的机器上运行
- 站点名写错、连不上服务器时只打印一行原因

### `pnpm --filter yzt 3dt:ground [模型 ID ...] --origin <服务器>`

**作用**：给清单里的模型估计贴地的参照点 `ground`（ADR 0170，[config/3dt-manifest.md](config/3dt-manifest.md)"贴地的参照"），只读、不写文件。瓦片集从根往下按层找第一层有模型内容的瓦片（外部索引照着走进去），均匀挑最多 `--limit` 块（默认 16）读顶点，取低的一半里按 1 米分档最多的那一档当地面；打印高度的分布和建议的 `ground`。高斯泼溅不自己估：在某个读到的倾斜摄影的范围里时建议用它的点。室内、地下的模型跳过。最后打印一段 JSON（模型 ID → `ground`），人核对过再抄进清单。

**什么时候用**：新加倾斜摄影、白膜，或者清单里的模型还没有 `ground` 时。同一处的泼溅要和倾斜摄影一起列在参数里，才知道它在谁的范围里。

**执行了什么**：Node 运行 `tools/3dt-ground/cli.ts`（层的遍历在 `coarse.ts`，读 b3dm、glb 的顶点和估计在 `ground.ts`）。模型的列表来自入库的清单，数据从 `<服务器>/3dt/` 取，一块一块地读。

**注意事项**：
- `--origin` 是模型所在服务器的前端地址（如 `http://192.168.15.111:5173`），不写时用环境变量 `YZT_3DT_PROXY`；本机开发服务器映射了 `local/3dt` 时也可以写 `http://localhost:5173`
- 读不了 Draco、meshopt 压缩和量化过的网格（会说出来），glTF 1.0 的 b3dm 也不读
- 本机连不到 `192.168.15.111`、`192.168.153.194` 时，要在能访问的机器上运行，把输出带回来
- 有模型读失败时退出码 1，其余照常打印

### `pnpm --filter yzt terrain:tiles --input <DEM.gd>`

**作用**：由 ENVI 的 DEM（单波段 int16 小端、经纬度，同名 `.hdr` 是头文件）平滑后生成三维地形的 terrarium 瓦片（ADR 0183、0192）：`<输出>/{z}/{x}/{y}.png` 和 `tiles.json`。最后打印各级的块数、大小和 DEM 的负值分布。

**什么时候用**：换了 DEM、改了级别或噪声线（`--floor`）时。现在的数据是 `JS_ALOS_DEM\jiangsu_alos.gd`（ALOS AW3D30，同名的 `.tif` 是彩色渲染图，不能用），格式和核查见 [industry-space.md](modules/industry-space.md)"地形"。

**执行了什么**：Node 运行 `tools/terrain-tiles/cli.ts`，不用 GDAL、Python。按瓦片行一次读几百行 DEM（不把 1 GB 的文件读进内存）；最细一级（默认 12）按每个像素的经纬度双线性取值，像素 i 在瓦片的 i/256 处（和 MapLibre 读 raster-dem 的方式一致），低于 `--floor`（默认 -20 米）的值当噪声改成 0。取值之前先平滑（ADR 0192，`tools/terrain-tiles/smooth.ts`）：3 × 3 中值去尖刺；平地上用 7 × 7 的开运算削掉楼、树这类窄的鼓包，按约 900 米内的起伏在 15～40 米之间过渡到只去噪，山区不削山顶；再做 σ 1 像元的高斯平滑；每段多读上下 25 行。`--raw` 不平滑（对比用）；粗的级别由细一级按 1:2:1 的 3 × 3 加权平均合成（一直到 `--min-zoom`，默认 5），每级只留最近三行。高度取整到 1/16 米、编码成 terrarium 的 RGB PNG（小数在 B 里，每行挑压缩得最好的过滤）。全省 5～12 级本机约 10 分钟、361.5 MB（2026-12-14）。DEM 范围以外的像素是 0 米。`tiles.json` 写 `tiles`（`--url` 加 `/{z}/{x}/{y}.png`，默认 `/terrain/jiangsu-alos`）、级别、`bounds`、`encoding`、`tileSize` 和署名 `© JAXA`。

**注意事项**：
- 默认输出到 `local/terrain/jiangsu-alos`（`YZT_LOCAL_DIR` 生效；worktree 里没设时是它自己的 `local/`，生成后挪到主目录），`--output` 可以改；已有的同名文件直接覆盖，不删目录里别的文件
- MapLibre 不按 TileJSON 的地址解析相对的瓦片地址，所以 `tiles` 是站点上的绝对路径：部署路径不是 `/terrain/jiangsu-alos` 时用 `--url` 重新生成，或者只改 `tiles.json`
- 部署见 [deployment.md](deployment.md)"地形瓦片单独部署"

### `pnpm --filter yzt probe:resource-classes`

**作用**：只读探查现状底图的资源：每个瓦片集有哪些字段、取值和分布，各瓦片级别保留了哪些字段；给出候选的分类字段和要交给切片的字段清单。

**什么时候用**：评估哪些资源能按属性分类、新增或重新切片之后核对字段时。后端加了资源、换了后端时的完整步骤（建输出目录、找出新资源和新年份、分类和标注怎么选、覆盖检查）见 [config/resource-registry.md](config/resource-registry.md)。

**执行了什么**：Node 直接运行 `tools/probe-resource-classes/cli.ts`，请求资源树、`/api/query/attr/page`（每个表最多抽 4 页，超过 200 万行只读第一页）和 `/api/tiles`（南京、苏州、徐州、扬州，默认 7、9、11、14 级）。结果写进 `local/probe/resource-classes/`（不入库，`--out` 可以改）：`candidates.csv`（业务确认）、`slicing-requirements.csv`（交给切片）、`summary.md`、`report.json`，`raw/` 是按瓦片集的缓存，中断后重新运行会跳过已完成的。

**注意事项**：要能连上后端，并在自己的终端设置环境变量 `YZT_PROBE_TOKEN`（取法见 `--help`），token 不写进任何输出；用 `--base-url` 给出后端地址（不带 `/backend`）。后端共用，默认 2 个并发，全部 183 个瓦片集要跑一段时间，可以先用 `--codes` 试几个资源；`--exact` 按取值逐个 COUNT，只在选定的资源上用。要确认图例列全了时用 `--enumerate=资源:字段,...`：只枚举这些字段的全部取值，结果写到 `distinct-values.json`，请求数约等于抽样漏掉的取值数；加 `--refresh` 时不用探查缓存里抽样见过的取值（后端已经删掉的旧值不会留在结果里），从头枚举，请求数约等于全部取值数，取值很多的字段可能到 30 轮的上限，那时报告“没列全”；千万行的表一次查询可能要几分钟，用 `--timeout=<秒>` 调大上限（默认 120，超时不重试）。同一级别的瓦片颜色不一致时用 `--tile-check=资源,...`：只解码这些资源最新一年 6～12 级瓦片的几何（覆盖全省的网格，一个级别最多 `--tiles-per-zoom` 张，默认 25），判断是不是把要素合并成了一个，结果写到 `tile-check.md`（结论、逐级别的数字、能和页面对照的瓦片网格、同一地点跨级别的取值）和 `tile-check.json`；`资源:字段` 可以指定字段，`rules` 是全部有分类规则的资源，请求多，先查几个。换后端环境或重新切片后用 `--tile-cost` 实测瓦片的大小和耗时，给出最小显示级别的建议：默认最新一年的 12～5 级，一个级别最多 6 张（`--tiles-per-zoom`），标准是单张解压后 6 MB（`--max-tile-mb`，ADR 0132）、收完 2 秒（`--max-tile-seconds`）；从高级别往低查，一超标就停，更低的级别不再请求，默认只开 1 个并发，失败不重试，耗时才准；耗时超过上限时再测一次，两次都超才算；结果写到 `tile-cost.md`（要确认的资源、响应头、逐级别的数字）、`tile-cost.json`（同时是进度，中断后重新运行跳过已测完的瓦片集，`--refresh` 时重测）和 `resource-min-zooms.json`（建议的配置，人工确认后可以直接替换发布目录里的同名文件，见 [deployment.md](deployment.md)；第一次请求很慢的 3 个资源不按实测放开，ADR 0136、0137）。分布来自抽样，字段和取值是候选，业务含义要人确认。这个目录不依赖第三方库，可以单独拷到能连后端的机器上，用 Node 24 运行；单独拷走时默认输出到当前目录下的 `probe-resource-classes.local`，也可以用 `--out` 指定。

### `pnpm --filter yzt scope-files:generate`

**作用**：生成自定义监测范围的验收文件（正常的 GeoJSON、Shapefile、各种不能使用的文件），写到 `local/scope-test-files/`（不入库，约 64 MB）。每个文件的预期见 [`tools/scope-test-files/说明.md`](../apps/yzt/tools/scope-test-files/说明.md)。

**什么时候用**：手动验收指标 AI 计算的上传范围，或者读取规则变了要更新文件时。

**执行了什么**：Node 直接运行 `tools/scope-test-files/cli.ts`，只重建 A、B、C 三个目录。

### `pnpm --filter yzt symbols:import <导出文件>`

**作用**：把某个人在页面上调好的图例样式（资源图层的符号）合并进发布的默认符号 `src/features/resource-map/resource-symbol-defaults.json`（ADR 0154）。导出文件由控制台片段 `src/features/resource-map/symbol-defaults/export-snippet.js` 在部署的页面上生成，完整步骤见 [storage.md](modules/storage.md)"发布的默认符号"。

**什么时候用**：要把调好的样式作为所有人的默认样式时。别人存下的自定义不受影响，他们没改过的字段跟着新的默认变。

**执行了什么**：Node 运行 `tools/symbol-defaults/cli.ts`，它用 Vite 的 `runnerImport` 加载 `symbol-defaults/import.ts`，用页面的 schema 和登记表校验、合并，打印"资源 / 取值 / 字段：旧 → 新"的差异；默认只打印，`--write` 才写入。`--login <登录名>` 在文件里有几个账号时选一个，`--only code1,code2` 只导入部分资源。导出文件的相对路径按运行 pnpm 时所在的目录解析。

**注意事项**：导出文件含登录名，放在 `local/symbol-defaults/`，不要提交。只有统一样式的资源离线确认不了还在不在目录里，工具列出来，对照页面核对。专题和叠加项的样式不导入，列为跳过，现在的发布默认里有的原样写回。写入后看 `git diff`，按级别 1 检查后提交。

### `pnpm --filter yzt land-space:data <xlsx 路径>`

**作用**：把《指标汇总.xlsx》转成城市国土空间监测综合分析驾驶舱的数据 `src/features/land-space-dashboard/data/land-space-2025.json`。

**什么时候用**：Excel 的指标数值或指标字典更新时。平时不用运行，生成结果已经提交。

**执行了什么**：Node 直接运行 `tools/land-space-data/convert.ts`，用 `node:zlib` 解 xlsx（不引入 xlsx 库），读「指标字典」「指标数值」两张表，取 2025 年的现状值和全省汇总（剔除 M51），城市名称和顺序取 `src/shared/map/region/data/jiangsu-regions.json`；百分比格式的单元格存的是小数，转换时乘 100 存成百分数；打印一级、二级、三级、分项的数量和空值。第二个参数可以指定输出路径；相对路径按运行 pnpm 时所在的目录解析。

**注意事项**：Excel 只读不改，放在 `local/land-space/`（不入库）。单位和字典不一致、单位与百分比格式对不上、地区不认识、记录重复、单一指标找不到二级时报错退出。写入后看 `git diff`，跑 `land-space-data.test.ts`。

### `pnpm --filter yzt icons`

**作用**：规范化 `src/assets/icons/` 中的全部 SVG（改名、去固定颜色等），并更新注册表 `src/shared/icons/icons.json`。

**什么时候用**：放入新图标而开发服务器没有开着时；开着的话会自动处理。

**执行了什么**：运行 `@mx/icons` 提供的 `yzt-icons src/assets/icons src/shared/icons/icons.json`。加 `--check` 只检查不改动，有待处理的内容时退出码为 1。

**注意事项**：中文文件名会报错，需要手动改名；处理后提交图标文件和 `icons.json`。详见 [modules/icons.md](modules/icons.md)。

---

## 三、质量检查

平时按改动的范围和风险选择验证的级别，规则见 `AGENTS.md` 的"验证分级"（ADR 0139）。CI 每次 push 到 main 都跑全量。

需要全量时（级别 3），已安装浏览器后按顺序运行下面的检查；CI 还会先执行冻结安装：

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm build:intranet
pnpm --filter yzt test:smoke
```

### `pnpm typecheck`

**作用**：检查所有包的 TypeScript 类型。

**什么时候用**：提交代码前；改了类型、接口、tsconfig 之后。

**执行了什么**：根目录的 `pnpm -r typecheck` 在每个有这个脚本的包里执行 `tsc -b`（`@mx/theme` 没有 TS，跳过）：

1. 读取 `tsconfig.json` 的 `references`
2. 依次全量检查各份配置（应用的 `app`、`worker`、`node`，包的 `lib`、`test`、`node`，见 [config/tsconfig.md](config/tsconfig.md)）
3. 有错误时退出码非 0

**注意事项**：

- 只检查，不输出任何文件（`noEmit`）
- 每次都是全量检查，目前约 9 秒（并行）。增量检查因 TS 7.0.2 的问题已关闭（ADR 0009）
- 这里的 `tsc` 是 TS 7（Go 原生实现），速度很快；不要改用 vue-tsc（ADR 0003）

### `pnpm lint`

**作用**：检查代码质量、类型相关的问题和依赖方向。

**什么时候用**：提交代码前；新增文件或调整目录结构之后。

**执行了什么**：在根目录运行 `oxlint`：

1. 读取 `.oxlintrc.json`，按 `.gitignore` 跳过 `node_modules`、`dist` 等；只检查 JS / TS 类文件，Markdown 等不在范围内
2. Rust 实现的规则直接在 oxlint 里运行
3. 类型感知规则交给 `oxlint-tsgolint`，它读取 tsconfig 做类型分析
4. `eslint-plugin-boundaries` 通过 `jsPlugins` 在 Node 里运行，检查依赖方向

目前全仓库约 13 秒。

**注意事项**：

- 有违规时退出码非 0，所有规则都是 `error`
- 确实要在代码里关闭某条规则时，必须写原因：`// oxlint-disable-next-line <规则> -- 原因`；不再需要的关闭注释本身也会报错
- lint 不管格式，格式由 WebStorm 负责
- 规则说明见 [config/oxlintrc.md](config/oxlintrc.md)

### `pnpm lint:fix`

**作用**：自动修复可以安全修复的 lint 问题。

**什么时候用**：lint 报了很多可自动修复的问题时，例如 `prefer-const`、重复导入。

**执行了什么**：`oxlint --fix`，只应用标记为"安全"的修复。可能改变程序行为的建议（`--fix-suggestions`）和危险修复（`--fix-dangerously`）不会执行。

**注意事项**：修复后看一下 diff 再提交；依赖方向、`any` 这类问题需要手动改。

### `pnpm test`

**作用**：运行所有包的测试一次。

**什么时候用**：需要全量验证时（级别 3）；平时用 `test:changed`。

**执行了什么**：根目录的 `pnpm -r --workspace-concurrency=1 test` 逐个包执行 `vitest run`，依赖在前、web 最后，某个包失败就停（ADR 0143）。包用自己的 `vitest.config.ts`；`apps/yzt` 里：

1. 读取 `vite.config.ts`（与开发、构建共用插件、别名和 `.env`，模式为 `test`）
2. 运行两个项目（ADR 0040）：`unit` 跑 `src/**/*.test.{ts,tsx}` 和 `tools/**/*.test.ts`（不含 `*.browser.test.*`），默认环境是 jsdom，第一行写了 `// @vitest-environment node` 的文件用 Node 环境；`browser` 跑 `src/**/*.browser.test.{ts,tsx}`，在 Playwright 启动的 Chromium 无界面版里运行
3. 转换结果缓存在根目录的 `node_modules/.vitest-cache`（`fsModuleCache`），第一次运行写缓存，之后跳过转换
4. 有失败时退出码非 0

**注意事项**：

- 测试文件和源文件放在一起，显式从 `vitest` 导入 `describe`、`it`、`expect`（不开 `globals`）
- 只跑一个包：`pnpm --filter @mx/map-core test`；只跑某个目录或文件：`pnpm --filter yzt test -- src/app/router`
- 本地 `it.only` 会让其他用例被跳过，lint 会报错；CI 中 Vitest 会直接拒绝运行
- Vitest 只转译不做类型检查，测试文件的类型由 `pnpm typecheck` 检查
- 改了 Vite 插件的选项、或怀疑测试用的是旧的转换结果时，先清缓存：`pnpm --filter yzt exec vitest --clearCache`（缓存键不含插件选项，见 [config/vite-config.md](config/vite-config.md)"测试耗时"）
- CI 上约 5～6 分钟（2026-11-04）；本机内存紧张时写 `pnpm -r --workspace-concurrency=1 test --maxWorkers=2`，web 的单元测试约 10 分钟
- 本机没有安装浏览器时，`browser` 项目会报找不到浏览器，先运行 `test:browser:install`

### `pnpm --filter yzt test:unit`、`test:browser`

**作用**：只跑其中一个项目（`vitest run --project unit` / `--project browser`）。

**什么时候用**：只改了一边的代码时；排查浏览器测试的问题时。

**注意事项**：浏览器测试里 `console` 的输出在本会话这类简洁报告器下不显示，要看时加 `--reporter=default`，例如 `pnpm --filter yzt test:browser -- --reporter=default`

### `pnpm test:changed`

**作用**：逐个包只跑和改动相关的单元测试、浏览器测试（每个包执行 `vitest run --changed main --passWithNoTests`）。

**什么时候用**：验证级别 1、2，见 `AGENTS.md` 的"验证分级"。

**执行了什么**：用 `git diff main...HEAD` 加暂存、未暂存、未跟踪的文件找出改动，再沿 import 关系选出依赖它们的测试文件。在 main 上就是未提交的改动，在分支上还包括分支自己的提交，不包括 main 之后的新提交。

**注意事项**：

- `.module.scss` 和被 import 的 JSON 选得到；全局样式（`packages/theme`、`app/styles`）选不到任何测试，`.env`、运行时才请求的文件也查不到，没选中测试不等于通过
- 改了任何一个 `package.json`、`vite.config.*`、`vitest.config.*` 时，每个包都跑全部测试（默认的 `forceRerunTriggers`）
- 改包里的代码时，包自己的测试和依赖它的包、web 的测试都能选中（沿 workspace 链接找，ADR 0143）；每个包启动一次 Vitest，没有相关测试时也要多花 1～3 秒
- 内存紧张时加 `--maxWorkers=2`：`pnpm -r --workspace-concurrency=1 test:changed --maxWorkers=2`

### `pnpm --filter yzt test:browser:install`

**作用**：下载浏览器测试用的 Chromium 无界面版（`playwright install --only-shell chromium`）。

**什么时候用**：每台机器第一次运行浏览器测试之前；升级 playwright 之后（新版本对应新的浏览器版本）。

**注意事项**：

- 浏览器放在用户目录的 Playwright 缓存里（Windows 是 `%LOCALAPPDATA%\ms-playwright`），不在仓库里；无界面版解压后约 280 MB
- CI 用 `playwright install --with-deps --only-shell chromium`，同时安装 Linux 上需要的系统库（见 [config/ci-workflow.md](config/ci-workflow.md)）

### `pnpm --filter yzt test:smoke`

**作用**：用真实 Chromium 访问生产构建，检查登录到地图、页面缓存与尺寸恢复、三个分块的失败提示与刷新恢复（ADR 0065）；三维（`scene.spec.ts`，3D.5c、ADR 0147）检查二维稳定后预加载了 map-three、切到三维还是同一块画布、画面稳定，三维里画出静态底图、测距和坐标定位可用，加载一个生成的测试模型并定位、点"漫游"步行进站（导航网格的 Worker 分块，左侧换成漫游面板）、漫游时没有状态栏和视图控件（ADR 0095、0097），Esc 退出漫游回到地面；再加载一份生成的高斯泼溅并画出来（ADR 0149），最后回到二维复用画布。服务器底图（`server-basemap.spec.ts`，ADR 0165）用生成的紧凑缓存提供标准、影像两套，检查底图面板按顺序只出现探测到的、二维默认标准、三维换影像再切回标准，瓦片按 Range 读出来画在画布上。

**什么时候用**：先运行 `pnpm build:intranet`；修改加载、路由或页面缓存后运行，CI 在内网构建后自动执行。只跑某个文件时在命令后面加文件名，如 `pnpm --filter yzt test:smoke system-management`。

**执行了什么**：已有 Playwright Test 从 `tools/smoke/playwright.config.ts` 读取配置，自动启动并关闭 4173 端口上的产物预览；接口在浏览器中替换为固定响应，地图使用本地省界和真实引擎，未知接口与公网请求使测试失败。

**注意事项**：需要已安装 Chromium；4173 端口须空闲，不复用已有服务。三维的模型数据不入库，冒烟拦下清单和瓦片，换成自己生成的一间 12 米见方的屋子（`tools/smoke/scene-model.ts`）；软件渲染下这个用例约 30 秒，用例的时限放到 3 分钟。服务器底图的瓦片也不入库：公共夹具让 `/basemap/` 一律回 404（同没配的 nginx，不用预览服务器的回落，也不受 `YZT_BASEMAP_PROXY` 影响），要用的用例自己 `page.route` 生成的 bundle。地形瓦片（ADR 0183）同样不进产物：公共夹具对 `/terrain/` 下的 TileJSON 一律回一份 0 米的平地（瓦片在 `/terrain/smoke/`，画面和没有地形一样），`scene.spec.ts` 按内网配置检查三维读了配置的 TileJSON 和瓦片、二维不读。不会自动构建，不能在公网产物上运行；输出写入已忽略的 `local/smoke-results/`，不依赖账号、私有字体或真实后端，不设毫秒性能门槛。`pnpm test` 不包含这组 `*.spec.ts` 用例。

构建时决定的开关，冒烟和构建读同一份配置，只验证这次构建的取值（如 `resource-min-zooms.spec.ts`：`.env` 的 `VITE_RESOURCE_MIN_ZOOM_ENABLED` 现在是 `false`，打开时的用例被跳过；`application.spec.ts` 的底图偏好同样按 `VITE_PREFERENCES_ENABLED`、`VITE_PREFERENCE_BASEMAP` 选用例，见 ADR 0140）。要验证另一个取值，不改 `.env`，在同一个终端设环境变量后构建和冒烟（`loadEnv` 优先取环境变量），PowerShell 里写 `$env:VITE_RESOURCE_MIN_ZOOM_ENABLED = 'true'`，结束后 `Remove-Item Env:VITE_RESOURCE_MIN_ZOOM_ENABLED`，再按原来的配置构建一次。

### `pnpm --filter yzt test:watch`

**作用**：监听文件变化，自动重跑受影响的测试。

**什么时候用**：写代码、写测试时开着。按 `q` 退出，按 `h` 查看快捷键。

### `pnpm build`

**作用**：生产构建。

**什么时候用**：提交前确认能构建成功；需要部署产物时。

**执行了什么**：根目录的 `pnpm -r build` 在 `apps/yzt` 里执行 `vite build`：Rolldown 打包、压缩，输出到 `apps/yzt/dist`。文件名带内容哈希，CSS Modules 的类名也会哈希化。

构建内置产物检查：检查没有开发页面、原型和模型数据，MapLibre 没有进入入口的静态依赖；失败时构建也失败，具体规则见 [config/vite-config.md](config/vite-config.md) 的“构建产物检查”。构建还把带 NOTICE 的依赖的 LICENSE、NOTICE 放进 `dist/licenses/`；产物里有带 NOTICE 却没列出的包、或列出的文件不存在时构建失败，见同一文档的“第三方许可”。

**注意事项**：

- **构建不做类型检查**，类型错误的代码也能构建成功，所以 `pnpm typecheck` 要单独跑
- `dist/` 已被 `.gitignore` 忽略
- 这是公网部署的构建；内网部署用 `pnpm build:intranet`

### `pnpm build:intranet`

**作用**：内网部署（不能访问公网）的生产构建。

**什么时候用**：给内网环境出部署产物时。

**执行了什么**：根目录的 `pnpm -r build:intranet` 在 `apps/yzt` 里执行 `vite build --mode intranet`，在 `.env` 之上加载 `.env.intranet`，其余和 `pnpm build` 相同（ADR 0032）。没有这个脚本的包被跳过。

**注意事项**：

- 和 `pnpm build` 输出到同一个 `apps/yzt/dist`，后一次构建覆盖前一次；部署前确认执行的是对应环境的命令
- 仍是生产构建（`import.meta.env.PROD` 为真），开发页面同样被剔除
- `.env.intranet` 同时关闭天地图并清空 key；构建检查会拒绝有效 key 非空的关闭配置，以及文本产物中残留的公网 key
- 给某台服务器构建时先设部署站点（ADR 0164）：`$env:YZT_SITE = '15-111'; pnpm build:intranet; Remove-Item Env:YZT_SITE`，产物里的三维模型清单去掉这台服务器缺的模型，日志里 `[site]` 那一行写明站点和模型数；不设时发布全集。`$env:` 设的变量在整个窗口里一直有效，构建完清掉，否则后面的构建、开发服务器也按这个站点。站点见 [config/3dt-manifest.md](config/3dt-manifest.md)"按站点发布"，发布后用 `site:check` 核对

---

## 四、依赖维护

维护规则见 ADR 0005 和 `.claude/rules/deps-config.md`。当前的节奏是每月手动检查一次，以后接入 Renovate 后改为自动处理。

### `pnpm deps:check`

**作用**：列出所有可升级的依赖和 GitHub Actions。

**什么时候用**：每月一次；收到安全告警时。

**执行了什么**：`pnpm outdated -r --include-github-actions`，对比 workspace 所有包的依赖，以及 `.github/workflows` 里的 Actions。

**注意事项**：

- **有可升级项时退出码是 1**，这是 `pnpm outdated` 的正常行为，不代表出错
- `@types/node` 会一直显示可以升到 26，但它要跟随 Node 24，不要升
- 列表里只是"可以升"，要不要升按 ADR 0005 的规则判断

### 处理安全告警（`pnpm audit`）

`pnpm audit` 列出有公告的依赖、受影响的版本和修复版本；GitHub 的 Dependabot 告警是同一批公告。按下面的顺序处理，能用前面的办法就不用后面的：

1. 直接依赖：修复在当前大版本里时，在范围内升级（`pnpm update -r <包>`，会同时提高 `package.json` 的下限）；修复只在新的大版本里时，按 `deps:update:allow-major` 的规则先评估
2. 间接依赖：先用 `pnpm why -r <包>` 找到是谁引入的。上层的范围已经允许修复版本时，`pnpm update -r <包>` 只在 lockfile 里重新解析
3. 上层精确锁定了有问题的版本（例如 `eslint-plugin-boundaries` 锁定 `handlebars`）：升级上层到改了锁定的版本
4. 以上都不行时，才在 `pnpm-workspace.yaml` 里加 `overrides`，并写明原因和什么时候删除
5. 修复版本发布不满 3 天：用 `minimumReleaseAgeExclude` 临时豁免这个版本，冷却期过后删除（见 [config/pnpm-workspace.md](config/pnpm-workspace.md)）

升级后再跑一次 `pnpm audit`，并跑 CI 的全部检查。lockfile 里可能残留以前装过、现在已经不用的可选 peer 依赖（例如 ADR 0010 对比时装过的 happy-dom 一直作为 vitest 的可选 peer 留着），上层重新解析后会自动去掉。

### `pnpm deps:update:within-range`

**作用**：在 `package.json` 声明的范围内升级依赖，同时升级 Actions。

**什么时候用**：`deps:check` 之后，处理小版本和补丁。

**执行了什么**：`pnpm -r update --include-github-actions`。`^1.2.3` 这类依赖升到范围内的最新版本，并更新 lockfile；精确锁定的包不变；Actions 升到同一大版本内的最新版，并写成 SHA 加版本注释。

**注意事项**：升级后跑一遍 `pnpm typecheck`、`pnpm lint`、`pnpm build`，通过后单独提交。

### `pnpm deps:update:allow-major`

**作用**：交互式选择要升级大版本的依赖和 Actions。

**什么时候用**：读完目标版本的 Breaking Changes 和迁移指南，决定升级之后。

**执行了什么**：`pnpm update -r -i --latest --include-github-actions`。`--latest` 忽略现有范围、直接取最新版；`-i` 列出可升级项让你勾选。

**注意事项**：

- 需要在可交互的终端里运行
- 原有写法会被保留：精确锁定的 `6.0.0` 升级后仍是精确的 `7.0.0`，`^2.0.0` 会变成 `^3.x.x`（阶段一已验证）
- 一次只勾选一个包，升级后单独提交，提交说明写明迁移内容
- 不追 x.0.0，等出过几个补丁版本再升

### `pnpm pnpm:update:project:latest`

**作用**：把项目使用的 pnpm 升级到最新版。

**什么时候用**：pnpm 发布新版本、需要升级时。

**执行了什么**：

1. `pnpm self-update`：升级 pnpm，并把 `devEngines.packageManager.version` 改成具体的版本号
2. `pnpm install --lockfile-only`：更新 lockfile 里锁定的 pnpm 版本（`packageManagerDependencies`）
3. `node scripts/pnpm-major.mjs`：把版本号改回 `^<大版本>` 的范围写法
4. 再次 `pnpm install --lockfile-only`：让 lockfile 和改回后的范围一致

**注意事项**：如果升到了新的大版本，范围会变成新的大版本（例如 `^13`），要按大版本升级的规则评估，并确认 CI 的 `pnpm/action-setup` 支持它。

---

## 五、排查问题

下面这些命令平时用不到，遇到"为什么会这样"时很有帮助，也适合用来学习工具的工作方式。

| 命令 | 用途 |
|---|---|
| `pnpm --filter yzt exec tsc -b --verbose` | 看 `tsc -b` 为什么判定某个项目需要重查或可以跳过 |
| `pnpm --filter yzt exec tsc -p tsconfig.app.json --listFilesOnly` | 列出这份 tsconfig 实际包含的所有文件，包括依赖的 `.d.ts` |
| `pnpm exec oxlint --print-config` | 打印合并后的 lint 配置，确认规则是否生效 |
| `pnpm exec oxlint --debug=files` | 列出 lint 会检查哪些文件 |
| `ESLINT_PLUGIN_BOUNDARIES_DEBUG=1 pnpm lint` | 打印 boundaries 对每条依赖的判断依据（PowerShell 里先执行 `$env:ESLINT_PLUGIN_BOUNDARIES_DEBUG=1`） |
| `pnpm why <包名>` | 查看某个依赖是被谁引入的 |
| `pnpm peers check` | 检查 peer 依赖是否满足 |

`pnpm install --force` 会重新链接全部依赖。执行前必须停掉开发服务器、测试等所有正在运行的 Node 进程：它们占用的文件（例如 sass 的 `dart.exe`）会让重装中途失败，并留下缺少文件的依赖（见 [config/internal-packages.md](config/internal-packages.md) 的"踩过的坑"）。
