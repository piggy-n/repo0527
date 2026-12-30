# ADR 总览

查决策从这里开始：按主题只列现在有效的结论和出处，理由在 ADR 里，用法在模块文档里。完整索引和状态见 [README](README.md)。

地图部分单独一份：[地图架构总览](../modules/map-overview.md)。

## 工程与工具链

| 主题 | 现在的结论 | ADR | 文档 |
|---|---|---|---|
| 组件写法 | Vue 3 + TSX，不用 `.vue` 单文件组件 | 0001 | [code-style](../code-style.md) |
| TypeScript 与 lint | 只用 TS 7，不引入依赖 TS JS API 的工具；oxlint + oxlint-tsgolint；规则只分 `error`、`off`；不开 `incremental` | 0003、0006、0009 | [oxlintrc](../config/oxlintrc.md)、[tsconfig](../config/tsconfig.md) |
| 模块边界 | `pages → features → shared → packages`，lint 检查；包单入口，不读 env、store、router | 0004、0006、0143 | [oxlintrc](../config/oxlintrc.md) |
| 内部包 | `packages/*` 的 `exports` 直接指向源码，不单独构建、不发布；前缀 `@mx/`，应用叫 `yzt`（旧文档里的 `@yzt/`、`apps/web` 是同一个东西）；每个包自己跑测试，`pnpm test` 逐个包串行；共用依赖的版本放 catalog，要和应用共用一份的写 peer；地图的通用交互拆成 `@mx/map-tools`，`shared/map` 留下的暂不拆 | 0014、0143、0144、0145 | [internal-packages](../config/internal-packages.md) |
| 依赖维护 | 一般用 `^`，不遵守语义化版本的精确锁定；发布满 3 天才能安装；大版本一次升一个 | 0005 | [package-json](../config/package-json.md)、[pnpm-workspace](../config/pnpm-workspace.md) |
| CI 与冒烟 | GitHub Actions 全量跑，push 到 main 触发；生产构建上用本地固定接口做冒烟 | 0005、0040、0065 | [ci-workflow](../config/ci-workflow.md) |
| 本地验证 | 按影响范围和风险分四级，只跑相关测试；改坏验证只用于修 bug 和关键逻辑 | 0139 | `AGENTS.md`"验证分级" |
| 测试 | Vitest + jsdom，依赖真实引擎或布局的用浏览器模式；接口用 MSW | 0010、0011、0040 | [vite-config](../config/vite-config.md) |
| 公网与内网 | 唯一生产构建 `pnpm build`（无 `.env.intranet`、`build:intranet`）；产物自带默认内网安全态 `runtime-config.json`（`{ "tianditu": null }`），内网零改动且零外发请求；公网由 nginx 覆盖 `/runtime-config.json` 启用天地图；开发用 `DEV_TIANDITU_KEY` 中间件注入，`dev:intranet` 预览内网态 | 0198 | [env](../config/env.md)、[deployment](../deployment.md) |
| 三维模型清单发布 | 所有服务器统一发布 `public/3dt/manifest.json` 完整全集（取消 `YZT_SITE` 与 `sites.json`）；服务器上缺失的模型单个报加载失败、不阻塞其他模型和页面就绪；发布后用 `3dt:check` 核对（允许部分缺失加 `--allow-missing`） | 0198 | [3dt-manifest](../config/3dt-manifest.md)、[deployment](../deployment.md) |
| 服务器底图 | 内网服务器随带的 ArcGIS 紧凑缓存不转换、不进产物：nginx 每套一个 `/basemap/<前缀>/`，浏览器用 Range 直接读；进入地图页前读 `/runtime-config.json` 确认为内网态后才探测这台有哪几套，没有的不显示；开发时 `local/basemap/` 或 `YZT_BASEMAP_PROXY` | 0165、0198 | [deployment](../deployment.md)、[shared-map](../modules/shared-map.md)、[local-files](../config/local-files.md) |
| 三维的设备档位 | 四档：低、标准、高、工作站（12 GB，给 16 GB 显存的工作站），各档带远景动态 SSE 衰减系数（2 GB 及以下 3.5，以上 2，0200）。部署方在发布目录的 `scene-tier.json` 选档，仓库发布 `auto`：软件渲染、集显给低，独显按型号查显存表（同名记最小的、笔记本分开、整个名字相等才算），16 GB 以上工作站、8 GB 以上高、其余和查不到的标准，有内存读数时按它压低（0166 修改了 ADR 0155 第 3 节的"只往下调"）；一台浏览器可以用地址栏的 `?scene-tier=` 自己设定档位（记住，可高可低，`default` 清掉），现状底图的地址总带着它；定档时控制台写一行档位和依据。地图部分的细节见地图架构总览 | 0155、0166、0200 | [scene-tier](../config/scene-tier.md)、[deployment](../deployment.md) |
| 未入库的文件 | 集中到仓库根目录的 `local/`，worktree 用 `YZT_LOCAL_DIR` 指回主目录 | 0141 | [local-files](../config/local-files.md) |
| 文档 | 规则分 `AGENTS.md` 和 `.claude/rules/`；过程记录归档；待办只有一份；难回退、跨模块的决定才写 ADR | 0142 | [docs/README](../README.md) |

## 应用基础

| 主题 | 现在的结论 | ADR | 文档 |
|---|---|---|---|
| 路由 | Vue Router 5，手写路由表，history 模式 | 0007 | [layout](../modules/layout.md) |
| 导航失败 | 由 app 根部统一提示，用户主动重试或刷新；调用方不重复提示 | 0064 | [layout](../modules/layout.md) |
| 接口请求 | 同源 `/backend` 代理；axios + zod，每个请求传 schema；失败抛 `ApiError`；成功时没有信封的传 `envelope: false` | 0008、0011、0047 | [http](../modules/http.md) |
| 接口数据 | TanStack Vue Query 管理，全局关闭失败重试和切回窗口时的刷新；不放进 Pinia | 0017 | [http](../modules/http.md)、[table](../modules/table.md) |
| 登录与会话 | 会话存 localStorage，SM2 用 sm-crypto-v2，权限声明在路由 meta 上；结束会话统一走 `endSession()` | 0015 | [auth](../modules/auth.md) |
| 异步 | 能收敛的不写成操作；可替换操作用 `LatestController`；服务端写操作不适用；revision、operation、version 的命名 | 0039 | [utils](../modules/utils.md) |
| 偏好 | IndexedDB + idb-keyval，经 `shared/storage`；一个总开关加每项一个分项开关 | 0042、0140、0167 | [storage](../modules/storage.md) |
| 发布的默认符号 | 某个人调好的图例样式经控制台片段导出、`symbols:import` 合并进 `resource-symbol-defaults.json`，叠加在算出的默认符号上，用户的覆盖再叠加在上面；不改偏好的版本和 schema，别人的自定义照样读出；点的形状、标注是后加的可选字段，版本不变，取值只能增加 | 0154、0159、0160 | [storage](../modules/storage.md)"发布的默认符号" |
| 页面缓存 | 路由 meta 加布局里常驻的 `KeepAlive`；`VITE_PAGE_STATE_RESET=true` 时不缓存，`.env` 提交的是 false | 0063、0114、0189 | [layout](../modules/layout.md)、[composables](../modules/composables.md) |
| 加载策略 | 登录页空闲时预加载地图页并预热 Worker 池；字体不推迟；地图画面第一次稳定后（别的页面在导航完成后）预加载各页面的分块 | 0061、0062、0184 | [perf](../modules/perf.md)、[fonts](../design/fonts.md) |

## 界面

| 主题 | 现在的结论 | ADR | 文档 |
|---|---|---|---|
| 字体与系统名称 | 普惠体 3.0 自托管、不入库，只放 `public/fonts/`；系统名称用 SVG 轮廓；地图文字不写 glyphs，`text-font` 写普惠体，在本地画 | 0012、0013、0062、0160 | [fonts](../design/fonts.md)、[system-title](../modules/system-title.md) |
| 布局组件 | `@mx/ui` 的 `Mx*`；浅灰底标题栏复用 `MxPanel headerTone="muted"`；分栏布局可以宽屏收起，把手由页面给出 | 0016、0076、0100、0101 | [ui](../modules/ui.md)、[page-layout](../design/page-layout.md) |
| 拖动排序 | `useSortableList` 包 SortableJS，顺序交给拥有者，只能按住手柄拖 | 0054 | [composables](../modules/composables.md) |
| 文件传输 | `shared/file-transfer` 负责上传进度、二进制下载、文件名和取消；预览按格式加载 | 0075 | [file-transfer](../modules/file-transfer.md)、[file-management](../modules/file-management.md) |
| 对话头像 | `shared/chat-avatar` 的 `ChatAvatar`，AI 对话和指标 AI 计算共用 | 0109 | [chat-avatar](../modules/chat-avatar.md) |

## 业务页面

| 主题 | 现在的结论 | ADR | 文档 |
|---|---|---|---|
| 资源管理"自助取数" | ECharts graph + d3-force；名称写在节点里、字号自适应，水资源图回到放射布局（0115 的泳道已退役） | 0089、0126 | [resource-management](../modules/resource-management.md) |
| 系统管理 | 页面内菜单 `SideNav`、两个路由、打开的申请是查询参数；统计任务按审核通过显示并标"统计任务" | 0092、0113 | [system-management](../modules/system-management.md) |
| 消息 | 顶栏按钮下方的弹框，页面可见时每 60 秒刷新未读数；普通用户的业务按钮按 0127 | 0093、0127 | [system-management](../modules/system-management.md) |
| 数据下载 | 普通用户的申请列表与统计报表，和系统管理共用 feature | 0127 | [system-management](../modules/system-management.md) |
| 监测指标 | 条件、指标树、计算、成果四类拥有者；计算的轮询；边界入口在控制栏 | 0098、0128 | [monitoring-indicators](../modules/monitoring-indicators.md) |
| 基本统计 | 报表、总览、计算三个拥有者；轮询用查询库的 `refetchInterval`；开放六种报表，变化类按本底年份查看 | 0100、0117 | [monitoring-statistics](../modules/monitoring-statistics.md) |
| 数据查询 | 四合一成一个页面：从资源目录选图层，年份标签加资源的三态全选，三步填表（查询对象、范围、属性条件），全部点查询、改了只标过时，字段来自查询配置，结果跟着当前对象；每个对象一种颜色、预览浅结果深，最多 8 个对象；地图控制和底图卡在右上角，结果横跨整页；通用绘制工具在 `@mx/map-tools` | 0104、0119、0145、0176、0186、0188 | [data-query](../modules/data-query.md) |
| 指标 AI 计算 | 确定性数据、规则解析不接大模型；流程图为核心、结果并入同一布局；按计算规则的参数，没有目标值；自定义范围与先对话后补充；步行时长可调 | 0105～0109、0120、0121、0125、0129、0131 | [indicator-simulation](../modules/indicator-simulation.md) |
| 城市指标 | 32 项来自 2026 年监测成果简报，其余模拟；统一从 `indicatorValue` 取 | 0130 | [city-indicators](../modules/city-indicators.md) |
| 驾驶舱 | 独立路由、自身的 Three.js 渲染；"查询统计 → 专项统计"进入，新标签页打开；两个驾驶舱共用的外壳、筛选、图表、地图、导出在 `shared/dashboard`，各自的数据、状态和组合留在 feature，three 的 lint 例外从 `features/city-dashboard` 换成 `shared/dashboard/map`，驾驶舱的 feature 都不能导入 three | 0077、0110、0163 | [city-dashboard](../modules/city-dashboard.md)、[land-space-dashboard](../modules/land-space-dashboard.md)、[dashboard](../modules/dashboard.md) |

## 维护

新写一份 ADR，或者一份 ADR 修正了另一份时，同步这里或地图总览对应的一行。
