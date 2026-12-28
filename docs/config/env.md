# 环境变量配置说明

对应文件：`apps/yzt/.env`、`apps/yzt/src/shared/config/`
相关决策：ADR 0008（接口走同源代理）、ADR 0031（底图的拥有者）、ADR 0140（偏好的开关）、ADR 0198（单一产物与运行时配置，取代 ADR 0032、0164）

全部配置（环境变量、代码里的产品开关、运行时文件、开发用的变量）的分类和新增开关放哪，见[配置总览](overview.md)。

## 文件与优先级

Vite 按运行模式加载 `apps/yzt` 下的 `.env` 文件，后者覆盖前者：

```
.env  <  .env.local  <  .env.[mode]  <  .env.[mode].local
```

| 文件 | 是否提交 | 用途 |
|---|---|---|
| `.env` | 提交 | 所有模式共用的变量；公网与内网共用同一份构建产物（ADR 0198），不再有 `.env.intranet` |
| `.env.local`、`.env.[mode].local` | 不提交（`.gitignore` 中的 `*.local`） | 个人临时覆盖，例如连接另一台后端或临时清空 `DEV_TIANDITU_KEY` |
| `.env.development`、`.env.production` | 需要时再建 | 只在某个模式下不同的变量 |

`pnpm dev` 的模式是 `development`，`pnpm build` 和 `vite preview` 是 `production`，Vitest 是 `test`；`dev:intranet` 是 `intranet`（仅用于本地跳过天地图开发中间件以预览内网态，见 ADR 0198）。判断是不是生产构建用 `PROD` / `DEV`，不用 `MODE`。修改 `.env` 文件后，开发服务器会自动重启。

## 变量

| 变量 | 值 | 读取位置 | 说明 |
|---|---|---|---|
| `VITE_APP_TITLE` | `江苏省统一调查监测现状图` | `index.html`（`%VITE_APP_TITLE%`）、`appConfig.title` | 系统名称，只定义一次 |
| `VITE_API_BASE_URL` | `/backend` | `vite.config.ts`（代理前缀）、`appConfig.apiBaseUrl` | 接口基础地址 |
| `VITE_LOGIN_PUBLIC_KEY` | `04d2bf…fa83`（130 位） | `appConfig.loginPublicKey` | 登录密码加密用的 SM2 公钥，由后端提供（ADR 0015）。公钥本身是公开的，可以写进产物 |
| `DEV_TIANDITU_KEY` | `13745b…8974`（32 位） | 只在 `vite.config.ts`（`runtimeConfigDevPlugin`） | 本地开发服务器用天地图预览的 key（ADR 0198）。不带 `VITE_` 前缀、不进构建产物；仅在非 `intranet`、`test`、`preview` 模式的开发服务器中拦截 `/runtime-config.json` 返回它。生产是否启用天地图改由部署服务器上的 `/runtime-config.json` 决定（默认 `{ "tianditu": null }`，公网由 nginx 覆盖，见 [deployment.md](../deployment.md)） |
| `PROXY_TARGET` | `http://192.168.1.166:18010` | 只在 `vite.config.ts` | 开发服务器与 `vite preview` 的代理目标（原 `192.168.1.180` 已迁移至 `192.168.1.166`） |
| `VITE_AI_API_BASE_URL` | `/ai-backend` | `vite.config.ts`（代理前缀）、`appConfig.aiApiBaseUrl` | AI 对话后端的基础地址。AI 后端是另一个服务（Bearer 鉴权、没有信封），同样走同源代理，见 [modules/ai-chat.md](../modules/ai-chat.md) |
| `AI_PROXY_TARGET` | `http://localhost:8090` | 只在 `vite.config.ts` | AI 后端的代理目标，沿用旧项目的本机开发地址，尚未联调 |
| `YZT_3DT_PROXY` | 不设 | `vite.config.ts` 和工具脚本 | 设了（如 `http://192.168.15.111:5173`）时开发服务器把 `/3dt/` 整个代理到那台服务器，本地的 `local/3dt/` 不再映射；在显卡机器上测三维时用，`measure:3d`、`lcc2:register` 也从它取模型。只在进程的环境变量里设，不写进 `.env`：工具脚本读不到 `.env`，写在 `.env.local` 里只对开发服务器生效（[local-files.md](local-files.md)） |
| `YZT_BASEMAP_PROXY` | 不设 | 只在 `vite.config.ts` | 服务器底图（ADR 0165）：设了（如 `http://192.168.15.111:5173`）时开发服务器和 `vite preview` 把 `/basemap/` 整个代理到那台服务器，本地的 `local/basemap/` 不再映射。只在进程的环境变量里设，见下文"不放进 `.env` 的变量" |
| `VITE_PAGE_STATE_RESET` | `false` | `appConfig.pageStateReset`、`AppLayout` | 离开页面后是否重置（ADR 0114，提交的取值见 ADR 0189）。`false` 时现状底图、指标 AI 计算切走再回来保留上次的状态；`true` 时不缓存页面，每次进入都是初始状态。只管页面缓存，偏好是否恢复看下面的开关（ADR 0140） |
| `VITE_PREFERENCES_ENABLED` | `true` | `appConfig.preferences`、`usePreference` | 偏好（IndexedDB）的总开关（ADR 0140）。`false` 时下面各项都不读不写，存下的数据保留，重新打开后还能恢复 |
| `VITE_PREFERENCE_BASEMAP` | `false` | 同上 | 底图和透明度（`basemap`）。`false` 时每次进入都是默认底图 |
| `VITE_PREFERENCE_BASEMAP_LABELS` | `true` | 同上 | 底图标注的显隐（`basemap-labels`，ADR 0146）。和底图、透明度分开，上一项关着也记住 |
| `VITE_PREFERENCE_BASEMAP_TERRAIN` | `true` | 同上 | 三维地形的开关（`basemap-terrain`，ADR 0193） |
| `VITE_PREFERENCE_BOUNDARIES` | `true` | 同上 | 行政区边界的级别和透明度（`boundaries`） |
| `VITE_PREFERENCE_RESOURCE_LAYERS` | `false` | 同上 | 资源图层的加入、勾选（显隐）、透明度、顺序、年份、标注的显隐和要素过滤的条件（`resource-layers`；没有 `added` 的老偏好按勾选算、没有 `labeled` 的不显示标注、没有 `filter` 的不过滤，版本不变，ADR 0157、0160、0173）。和下面的三维模型、图层顺序一起关着：刷新、重新登录后恢复默认，切换页面靠页面缓存保留（ADR 0189） |
| `VITE_PREFERENCE_RESOURCE_SYMBOLS` | `true` | 同上 | 资源图层的符号样式和标注的样式（`resource-symbols`），连同按年份改的样式（`resource-year-symbols`）。关闭时用户看到的是发布的默认符号和标注（ADR 0154、0160），调的样式不保存 |
| `VITE_PREFERENCE_RESOURCE_PANEL` | `true` | 同上 | 资源图层面板的收起和高度比例（`resource-panel`） |
| `VITE_PREFERENCE_SCENE_MODELS` | `false` | 同上 | 图层里的三维模型：加入、显隐、白膜的效果、名称的开关和外观（`scene-models`，ADR 0167、0194） |
| `VITE_PREFERENCE_CURRENT_LAYERS` | `false` | 同上 | 图层列表的顺序：资源和模型怎样穿插（`current-layers`，ADR 0167） |
| `VITE_PREFERENCE_DATA_QUERY_PRESETS` | `true` | 同上 | 数据查询的常用方案与历史查询（`data-query-presets`），含查询对象、行政区或框选/多边形几何与属性条件快照 |
| `VITE_LAYER_HINTS_ENABLED` | `true` | `appConfig.layerHints` | 图层行内提示的总开关（ADR 0167）。`false` 时下面六类都不显示；只由部署方配置，界面上没有开关、不按账号记 |
| `VITE_LAYER_HINT_LOADING` | `true` | 同上 | 加载中：名称后转圈，数据加载的"加载中"一组和状态栏前按钮的转圈、百分比。关掉时还在加载、已有失败的项不算失败，还有在加载的项时也不说已加载完成 |
| `VITE_LAYER_HINT_FAILED` | `true` | 同上 | 加载失败：资源行的"有瓦片加载失败"、模型行的失败和重试，数据加载的"有失败"一组和按钮的警告、项数 |
| `VITE_LAYER_HINT_DONE` | `true` | 同上 | 加载完成：数据加载的"已完成"一组和按钮上绿色的勾。三类都关掉时状态栏前没有按钮 |
| `VITE_LAYER_HINT_CONFIG_ERROR` | `true` | 同上 | 配置错误：资源的配置不对、画不出来 |
| `VITE_LAYER_HINT_MINZOOM` | `true` | 同上 | 未到显示级别：放大到第几级才显示 |
| `VITE_LAYER_HINT_COVERING` | `true` | 同上 | 盖住模型：三维里排在模型上面、接近不透明的面（ADR 0161） |
| `VITE_MAP_MOUSE_2D` | `maplibre` | `appConfig.mapMouse`、`MAP_MOUSE_SCHEMES` | 二维的鼠标操作方式（ADR 0168）：`maplibre` 是 MapLibre 自带的（左键拖平移，右键拖、Ctrl + 左键拖旋转和倾斜）；`cesium` 是 Cesium 式（左键拖平移，右键拖缩放，中键拖、Ctrl + 左键拖旋转和倾斜）。两种都是滚轮朝鼠标缩放。只管经 `withMapRuntime` 的地图页，写错时启动就报错 |
| `VITE_MAP_MOUSE_3D` | `cesium` | 同上 | 三维的鼠标操作方式，取值同上；`cesium` 是旧系统三维的手感（用户 2026-11-17） |
| `VITE_LAYERS_PER_DIMENSION` | `true` | `appConfig.layersPerDimension`，现状底图交给 `useResourceLayers` 的 `perDimension` | 现状底图的二维、三维各自维护已添加的资源（ADR 0169，用户 2026-11-22）。`true` 时互相隔离：各有自己的加入、顺序、显隐、透明度、年份、标注开关和批量年份，二维的资源目录不列出三维模型、没有"全部、二维资源、三维模型"的标签；`false` 时二三维共用一套（ADR 0157、0161），二维里模型行变淡。符号和标注的样式两种都共用。从 `true` 改回 `false` 时共用的是二维那一套加上三维模型，三维那一套留在偏好里，再打开时还在。只由部署方配置，内网继承，写错时启动就报错 |
| `VITE_SCENE_TERRAIN_URL` | `/terrain/jiangsu-alos/tiles.json` | `appConfig.sceneTerrain`（`{ url }`），`app/map-terrain.ts` 建地形，经 map-vue 的 `MAP_TERRAIN` 交给画布 | 三维地形瓦片（ADR 0170、0183）的 TileJSON 地址，可以写站点上的路径（按页面解析）；级别、范围、瓦片地址都在 TileJSON 里。必填，内网继承。地形开不开是底图浮层里的开关，默认开（ADR 0193，2026-12-14 起去掉了 `VITE_SCENE_TERRAIN` 和贴地的开关 `VITE_SCENE_GROUND_CLAMP`，清单写了地面点的模型始终贴地）。瓦片由 `pnpm --filter yzt terrain:tiles` 生成，服务器上先放好瓦片再发布前端（[deployment.md](../deployment.md)"地形瓦片单独部署"）；本机开发放在 `local/terrain/` |
| `VITE_RESOURCE_MIN_ZOOM_ENABLED` | `false` | `appConfig.resourceMinZoomEnabled`、`fetchResourceMinZooms`、`builtInMinZooms` | 资源的最小显示级别（ADR 0132、0137）。`true` 时按发布目录的 `resource-min-zooms.json` 限制（读不到时用构建带上的那份），没到层级不请求瓦片、提示放大到几级；`false` 时不读文件、不限制，各级都请求瓦片，低级别的瓦片可能有十几 MB。**现在暂时关着：** 用户 2026-11-04 确定先不打开（`88c4a99` 改成 `false`），层级表和部署的文件都不生效；层级表和实测的瓦片大小也还对不上（水域面层不在表里，永久基本农田图斑的 8 级偏低）。打开前按 [backlog](../backlog.md)"最小显示级别"两条重测层级，再在真实后端上换一次文件确认 |
| `VITE_REGION_CLIP_MODE` | `business-only` | `appConfig.regionClipMode`、`CurrentMapPage`、`regionClipGroup` | 现状底图区划定位的裁剪模式（ADR 0051、0199）：`business-only`（默认）在底图注记之下用 GPU 底图快照和原生掩码合成，仅裁切业务资源、三维模型、高亮与业务标注，区划外的底图和底图标注完整保留；`opaque-mask` 在底图注记之上使用 `#F3F5F8` 反向不透明遮罩遮盖区划外的底图、注记与业务图层。必填，写错时启动就报错 |

三维引擎不再用变量选择：Cesium 引擎已移除，`VITE_MAP_3D_ENGINE` 跟着删掉，三维只有 MapLibre + Three.js（ADR 0153）。三维里显示资源图层、点/框选识别，由 app 注入的能力决定，没有开关（ADR 0157）。

## 两类变量

**`VITE_` 开头的变量会暴露给前端代码。** 构建时，`import.meta.env.VITE_X` 被替换成字符串常量，直接写进产物。所以：

- 不能在 `VITE_` 变量里放密钥、口令，任何人都能在浏览器里看到
- 改值后要重新构建，部署后不能再改

**不带前缀的变量只在 `vite.config.ts` 里可用。** 通过 `loadEnv(mode, process.cwd(), '')` 读取（第三个参数为空字符串表示读取全部变量）。`PROXY_TARGET`、`AI_PROXY_TARGET` 属于这一类，已验证产物中不包含 `PROXY_TARGET` 的值。

## 类型与校验

`shared/config/import-meta-env.ts` 声明变量的类型：

- 用 `declare global { interface ImportMetaEnv {...} }`：tsconfig 的 `moduleDetection: force` 让这个 `.ts` 文件按模块处理，直接写 `interface ImportMetaEnv` 只在文件内部生效
- 开启 `ViteTypeOptions.strictImportMetaEnv`：Vite 8 的 `ImportMetaEnv` 默认继承 `Record<string, any>`，拼错的变量名（如 `VITE_APP_TITEL`）不报错，类型还是 `any`。开启后，没有声明的变量名会报错（已用探针和对照组验证）
- 变量声明为可选（`?: string`），因为 `.env` 文件里确实可能漏写

`shared/config/app-config.ts` 集中读取并校验：缺失或为空时，在启动时抛出"缺少环境变量 XXX"，不带着空值继续运行（已验证）。其他代码只使用 `appConfig`。

有固定格式的变量还会校验格式。`VITE_LOGIN_PUBLIC_KEY` 必须是 `04` 开头、共 130 位的十六进制（未压缩格式的 SM2 公钥），复制时少了字符会在启动时报错，而不是等到登录时才失败（已验证）。

开关类变量（如 `VITE_PAGE_STATE_RESET`、`VITE_PREFERENCES_ENABLED`）只接受小写的 `true`、`false`，其他值（`TRUE`、`1`、`yes`）在启动时报错，不按"非空即真"处理：`.env` 里的值都是字符串，`'false'` 也是非空的。

**天地图改为运行时配置（ADR 0198）**：天地图不再放进 `VITE_*` 环境变量，也不再按构建模式分公网/内网构建。生产产物自带 `dist/runtime-config.json`（固定 `{ "tianditu": null }`），进入地图页前由 `shared/config/runtime-config.ts` 读取并用 zod 校验（开启时 `key` 必须是 32 位十六进制），经 `TIANDITU_CONFIG` 注入 `useBasemap`；公网服务器由 nginx 覆盖 `/runtime-config.json` 启用天地图。构建产物检查插件会确保 `dist/runtime-config.json` 为 `{ "tianditu": null }`，且文本产物中不残留 `DEV_TIANDITU_KEY` 或个人覆盖里的 `VITE_TIANDITU_KEY`。通用底图代码仍保留未调用的地址模板，不会因此发出请求。

**几个变量合成一个值**：偏好的总开关和分项开关合成一个值：`appConfig.preferences` 按偏好的名称给出生效值，两个开关都为 `true` 才是 `true`。总开关关闭时分项开关照样校验，拼错的值不等到打开时才报错（ADR 0140）。

例外：Vite 内置的 `DEV`、`PROD`、`MODE`、`BASE_URL` 直接读取 `import.meta.env`。例如路由表在定义整个开发路由数组时判断 `import.meta.env.DEV`，让生产构建同时删除开发路由和动态导入，产物检查保证不残留开发页。

## 不放进 `.env` 的变量

`YZT_LOCAL_DIR`（未入库的本地文件放在哪里）只从进程的环境变量读：工具脚本由 Node 直接运行，读不到 `.env`，写在 `.env.local` 里会只对开发服务器生效。见 [local-files.md](local-files.md)。

`YZT_BASEMAP_PROXY`（服务器底图从哪台服务器取，ADR 0165）和 `YZT_3DT_PROXY` 一样只在进程的环境变量里设，不写进 `.env`：它指向某台内网服务器，只是本机看底图用；两个代理常常一起指向同一台服务器，设在同一处不容易漏掉。`vite.config.ts` 经 `loadEnv` 读，写在 `.env.local` 里也会生效，但工具脚本以后要用时读不到。见 [local-files.md](local-files.md)"服务器底图"。

## 修改时的检查清单

- 新增变量：先想清楚它会不会写进产物（`VITE_` 前缀）；在 `import-meta-env.ts` 中声明类型，在 `app-config.ts` 中读取和校验；更新本文的变量表
- 新增后端（如文件管理使用的其他后端）：按 ADR 0008 增加新的前缀变量和 `vite.config.ts` 中的代理规则，并更新 `docs/deployment.md` 的 nginx 示例；AI 对话已按这个做法加了 `VITE_AI_API_BASE_URL` 和 `AI_PROXY_TARGET`
