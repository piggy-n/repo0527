---
paths:
  - "packages/map-three/**"
  - "packages/map-core/src/scene/**"
  - "packages/map-core/src/maplibre/roam/**"
  - "apps/yzt/src/features/scene-models/**"
  - "apps/yzt/src/shared/map/scene-tier/**"
  - "apps/yzt/src/pages/current-map/**"
  - "apps/yzt/src/pages/dev/{map-3d,nav-grid,splat-watch}/**"
  - "apps/yzt/public/{3dt,roam}/**"
  - "apps/yzt/tools/3dt-check/**"
  - "apps/yzt/tools/3dt-ground/**"
  - "packages/map-core/src/maplibre/terrain*"
  - "packages/map-core/src/tiles/terrarium-tiles*"
  - "apps/yzt/tools/terrain-tiles/**"
---

# 三维（ADR 0078、0147、0153，设计见 `docs/modules/map-three.md`）

- 三维只用 MapLibre + Three.js（`@mx/map-three`，ADR 0147）。Cesium 引擎由 ADR 0153 移除，代码在标签 `cesium-engine-2026-11`，不要再引入 Cesium 或第二种三维引擎；要改这一点先写 ADR
- `MapCanvas` 的一个视图同时担任二三维：第一次切到三维时由 map-vue 动态导入 map-three（只有 map-vue 能导入它，只有 map-three 和驾驶舱能导入 `three`、`3d-tiles-renderer`）；三维模块加载失败只让三维失败，二维照常可用，`retry` 只重新加载这个模块。二维第一次画面稳定后由画布交给 `MAP_RUNTIME_PRELOAD` 预加载 map-three（ADR 0091）
- 页面和拥有者不判断引擎，按上下文的 `sceneCapabilities`（三维里显示样式图层、三维里识别、高斯泼溅）和 `dimension` 决定资源图层、图例、点/框选怎样显示；三维里照常显示资源图层、点/框选（ADR 0157）：app 注入的能力（`app/map-runtime-provider.ts`）原样，三项都是 true，没有开关。模型永远不是点/框选的结果：点到模型上时，画在模型下面的资源查模型脚下（命中点正下方的地面投影回屏幕，渲染要素和容差框围着它），画在模型上面的按鼠标下的地面（ADR 0161），框和容差框的四角用只打地面的拾取（`PickOptions.ground`）
- 契约：三维实现会话的三维内容（`SceneContent`、`sceneStatus`、`sceneActivity`、`roamStatus`）、`MapView` 和 `ToolView`；契约测试是 map-vue 的 `scene-contract.browser.test.tsx`（真实的 MapLibre + Three），改契约时同步改它
- 模型层的位置（ADR 0161）：`provideMap` 的 `sceneBelow` 是上限，这个分组及以上永远画在模型上面；页面用 `map.bindSceneSlot` 绑定运行时的插槽，模型层插在推导出的图层下面（不在样式里、在上限及以上时按上限放）。现状底图的上限是 `selection`，插槽是"图层"列表里排在最上面那个模型上面的资源里最下面的一层；改这套规则时同步契约测试
- 贴地（ADR 0170，始终打开，ADR 0193）：清单写了 `ground`（模型里一处地面）的倾斜摄影、白膜、高斯泼溅由视图整体竖直平移，地面点落到引擎表面（地形关着是 0 米，开着取那里的地形高度；开关一变这些模型按新的表面重新加载）；平移和抬高一样只在渲染适配器里，拾取、漫游、导航网格、出生点和路线对外仍是真实高度。地面点用 `3dt:ground` 估、人看过再写，不按包围盒的底面；同一处配准过的模型写同一个点；室内、地下的不写（schema 检查）。三维地形的数据（`.env` 的 `VITE_SCENE_TERRAIN_URL`）只经 app 注入的 `MAP_TERRAIN` 进视图，开不开是底图浮层里的开关（`useBasemap` 的 `terrainVisible`，默认开，经 `MapCanvas` 的 `terrain` 属性交给视图，ADR 0193），只在开着、三维、不在漫游接管时打开；数据是服务器上的静态 terrarium 瓦片（ALOS，`terrain:tiles` 平滑 DEM 后生成，ADR 0183、0192），不用天地图的地形；服务器上先放好瓦片再发布前端（map-three.md"贴地和地形"）
- 地下的模型要抬高（MapLibre 把相机限制在 0 米以上，ADR 0147 第 4 节）：抬高只存在于渲染适配器内部，拾取、相机、漫游状态对外都是真实椭球高。漫游在 map-core 的 `maplibre/roam/`：路线、步行只用真实坐标，经 `RoamHost` 设相机、拾取，抬高只在 `MapLibreRoam` 的相机换算和渲染器里（[map-three.md](../../docs/modules/map-three.md)"漫游"）
- 渐进单块即显与缓存预算（ADR 0147、0200）：3D Tiles 渲染路径用 `prepareRootTileset` 只整理根索引，外部子索引按需流式加载并由 `TileLoadPlugin` 实时校验目录越界、丢弃空占位/`empty.glb`、执行 ADR 0148 误差约束（导航网格仍用 `prepareTileset`）；关闭 `loadAncestors`/`loadSiblings` 并移除同级串行屏障，就绪精块进主通道、未覆盖粗模进兜底通道（存在兜底时双区间 `depthRange` `[0,0.5]`/`[0.5,1]`，稳态退回 `[0,1]`，不启用 `TilesFadePlugin`）；跨模型共用下载（`maxJobsPerOrigin=6`）与解析队列（`12`，CPU 解析经 `AsyncSemaphore(5)` 与 GPU 上传解耦），每帧按屏幕中心注视点与物理距离公平提交至共享 LRU。300 米死区外按距离乘性衰减屏幕误差（基础系数按档位：2 GB 及以下 3.5，以上 2），缓存吃紧（仍在加载且 >82% 或拒绝）时先由 `DistanceBudget` 加码远景衰减并按姿态单调锁定；远景衰减饱和且固定字节达 88% 同时需求仍超上限时，再提前交由 `ErrorScale` 放宽全局屏幕误差（一放宽就锁在这个姿态，离开前不收回，不能写成低于收回线就收紧），高缓存压力下不硬锁将被替代的旧子块且需求不重复计入旧子块，避免 `loadAncestors=false` 死锁；新瓦片按每帧字节数上传；相机移动快过瓦片直径时暂缓请求（`RequestCull` 按实测窗口，外部子索引不拦），停下那帧全部放行，暂缓瓦片计入需求并触发下一帧（map-three.md"渲染""缓存""上传""动着的时候不请求"）
- 三维的预算按设备分档（ADR 0155，工作站档、按显存的 auto、本浏览器的设定见 ADR 0166）：数值和档位的顺序只在 `shared/config/scene-tier-options.ts`，降档按 `SCENE_TIERS` 的顺序一次一档，代码里不写死哪一档最高；auto 按 `shared/map/scene-tier/gpu-memory.ts` 的显存表定档，表里按整个名字比较、同名几种显存记最小的，认不出的给标准档；地址栏的 `?scene-tier=` 只在启动时读一次（`app/scene-tier-setting.ts`），现状底图的地址由路由守卫补上；map-three 不读配置、不判断显卡，只按 app 交给它的预算来源（map-core 的 `SceneBudgetSource`）做；档位、降档、崩溃标记在 `shared/map/scene-tier`，由 app 注入的三维引擎（`app/map-runtime-provider.ts`）交给渲染器（`docs/config/scene-tier.md`）
- 性能实测要测生产包，不测 PoC：`pnpm --filter yzt measure:3d`，在显卡机器上跑（map-three.md"性能验收"）
- LCC2 高斯泼溅（ADR 0149）：会话的 `splats`，能力声明 `splats` 为 false 时面板不列出；清单存配准后的 `placement`，运行时不用 proj4、不用数据带的 `offset`；`gaussian-splat-lite` 只由 map-three 动态导入、精确锁版本，它在渲染回调外调 GL，靠每帧两头的 `resetState`，升级时重跑 GL 监听；同一处的倾斜模型（`clippedBySplats`）在泼溅的包围盒里用裁剪平面裁掉、拾取也跳过；每帧都调的拾取（状态栏读数、跟着鼠标的预览）传 `{ hover: true }`，不打泼溅（map-three.md"高斯泼溅"）
- 二三维切换用上下文的 `map.setDimension(kind)`，上下文的 `view` 等只反映当前种类；切换时要做的业务（如 `basemap.selectForDimension`：有影像时三维选影像，二维回到二维的默认，公网矢量、内网有标准时标准、没有时静态，ADR 0165）由页面在同一处调用。地图的运行时由 app 的 `withMapRuntime` 随地图页加载，不在 `main.ts` 里安装（会把 maplibre-gl 带进入口，ADR 0061、0079 第 2 节）
- 覆盖物是二维样式的图层，三维里照常显示，拥有者不为三维另写分组（登记了拉伸的面资源三维里画成同 ID 的 `fill-extrusion`，见 resource-map.md）；三维独有的读数（视点高度、朝向）用就绪视图的 `eyeHeight()`、`heading()`
- 三维独有的内容（3D Tiles 瓦片集、高斯泼溅、地下、漫游）由会话的 `scene` 持有，页面用 `map.bindScene(() => SceneContent)` 绑定拥有者的推导函数（一个上下文只绑定一个）；瓦片集的状态从上下文的 `sceneStatus` 读，就绪时带建议的相机和包围球心（`center`，模型的名称标在这里，ADR 0194），定位用相机做相机操作；漫游的进度从 `roamStatus` 读，漫游开始时开始一次相机操作，被别的定位作废就退出。模型清单 `public/3dt/manifest.json` 入库、模型数据不入库（ADR 0081、0083），也不进构建产物；本机放在 `local/3dt/`（ADR 0141），服务器上放在发布目录之外、由 nginx 提供（`docs/deployment.md`）。所有服务器统一发布完整清单全集（不再按服务器拆包过滤，ADR 0198，取代 ADR 0164）；服务器上未部署的模型仅在被勾选加载时单个报加载失败，不阻塞其余模型或页面就绪；发布后用 `pnpm --filter yzt 3dt:check --origin <服务器地址>` 核对清单与模型入口（允许部分缺失的服务器加 `--allow-missing`）
- 新增或修改清单里的模型时，按 `docs/config/3dt-manifest.md` 的"新增一个模型"做：先判断能不能不改代码接入，再按瓦片集或高斯泼溅的步骤，最后过检查清单
- 改种类相关的分支（`deriveSceneContent`、`buildModelCatalog`、`roamPlaceOf`、`startRoute` 和 `startWalk`、`loadNavigation` 和 `loadSplatNavigation` 的选择、`chooseSpawn`、`NAV_DEFAULTS` 和 `SCAN_NAV_OPTIONS`、`navigationFrame` 和 `splatNavigationFrame` 的地面）时，同步那一节的"各种类的行为"表
- 漫游时页面只留漫游面板和小地图，隐藏业务工具栏、功能面板、底图、区划条、视图控件和状态栏，撤掉区划遮罩（遮罩画在模型上面，ADR 0161）：只隐藏，不改各拥有者的状态，退出后原样显示；进入时切回移动，漫游只在换成移动以外的工具时退出（ADR 0084、0095、0097）。漫游时左侧的漫游面板替换二三维共用的资源图层面板（ADR 0157），退出后面板原样回来；步行和路线在面板里切换，速度共用米/秒。没有单独的钻地：漫游地下的模型时由拥有者推导出地下空间（不显示地面上的模型），视图把这个模型抬高，抬高期间把地图上的二维图层都设成不可见、用 `#1e2226` 清屏（map-three.md"漫游"的"抬高"），退出漫游就回到地面；地下空间的 `surfaceOpacity` 现在没有视图读。漫游高斯泼溅时拥有者给出 `isolatedSplat`、别的模型都设成不显示，视图按抬高的做法接管（抬高量 0）：只画这份、隐藏二维、底色清屏，别的泼溅先放掉数据（最多等 5 秒），这份再拿全部泼溅预算（ADR 0156 R.5，map-three.md"高斯泼溅"的预算）
- 导航网格在 `map-core/scene/nav`，不依赖渲染引擎和 DOM：`buildNavigation` 在主线程下载叶节点瓦片、在 Worker 里构建；行走碰撞、寻路、平面图用同一份区域（`labels`）；平面图正北朝上（按根节点局部系的方位角旋转）、按区域着色（`planRegions`、`renderFloorMap`，ADR 0085）；LCC2 的漫游（ADR 0156）用碰撞网格建导航网格（`buildScanNavigation`，参数 `SCAN_NAV_OPTIONS`：0.1 米的格子、半径 0.15、身高 1.2、不要求遮盖），区域、楼层的大小按面积比，不按格数；扫描采不到的步行表面（玻璃栈道）不改参数、不在运行时补洞，由配准工具沿扫描轨迹算成清单的 `walkways`，建网格时一起加进去（ADR 0172）
- 步行是会话三维内容的 `roam`（`kind: 'walk'`）：拥有者建好导航网格（按模型缓存）后交给会话，视图选出生点、接管键鼠逐帧行走；行走、点击、脱困、出生点的规则在 map-core 的 `Walker` 和纯函数里，`maplibre/roam/walk-roamer.ts` 只做输入、拾取和相机；回到出生点、脱困这类一次性命令写成计数（ADR 0086）；漫游期间由 `MapLibreRoam` 接管地图的相机和手势，退出后视图按当前工具恢复；已经在模型里时挪相机不用 flyTo，近处直接设、远处用 `Blackout` 闪切（ADR 0103）
- 漫游时的室内地图（小地图、完整地图）在 `features/scene-models`：楼层和着色用 `indoorMapOf` 按导航网格缓存，步行时人的位置来自步行状态的 `player`，路线漫游时按走过的米数从路线上取、路线画在地图上（`route-track.ts`，ADR 0097 第 6 节，路线漫游不能瞬移）；完整地图打开时用步行意图的 `paused` 暂停，双击瞬移用 `teleport` 计数；地图的取景、缩放是纯函数（ADR 0087）
- 第三人称（ADR 0090）：人称是步行意图的 `view`，相机的挂法（弹簧臂、防穿墙、转身、淡出）在 map-core 的 `WalkRig`，人物模型 `public/roam/Cesium_Man.glb`（CC BY 4.0，署名见同目录 `CREDITS.txt`）由拥有者给出地址；入口暂不开放，现状底图页不给 `RoamPanel` 传 `personSwitch`；只有已移除的 Cesium 引擎画过人物，MapLibre 引擎下要用 map-three 的 `AnimatedModel` 补上（`docs/backlog.md`）
