# 0200. 3D Tiles 渐进式单块即显、跨模型公平调度与按需外部索引

- 状态：已接受（2026-12-30 用户确认）
- 日期：2026-12-30
- 修改：ADR 0148（渲染路径改用按需外部索引，不再预拉全部子 `.json`；导航网格仍保留 `prepareTileset` 全树整理）；补充 ADR 0147 第 5 节、ADR 0155 第 1 节

## 背景

在 15GB+ 级别的无锡倾斜摄影模型（`wx-jkq`、`wx-xwq01/02/03/06`，机械盘）与宿迁固态盘对照样本上，现网 `Three.js + 3d-tiles-renderer` 渲染管线存在三项核心体验痛点：

1. **模糊等待时间过长**：全量预拉四模型交界的 5,516 个外部 `.json`（约 200 MB）冷盘需 54.9 秒（暖盘 12.5 秒）；进入渲染后，`loadAncestors=true` + `loadSiblings=true` 将高达 50%～52% 的视锥外兄弟标为在用，且 `3d-tiles-renderer` 默认 `REPLACE` 遍历的 `kickActiveChildren` 屏障要求同一父节点下全部 32～44 个兄弟瓦片到齐后才整体替换显示。即便在宿迁固态盘上，用户仍需干等 14.9 秒才见到第一块清晰瓦片。
2. **多模型交界失衡与前景模糊**：默认 `errorPriorityCallback` 只按原始 `geometricError` 广度优先排序，忽视屏幕中心与物理距离；相邻无锡模型根误差相差近 4 倍（`wx-xwq06: 1138` vs `wx-xwq02: 296`），叠加 `LRUCache` 按注册顺序先到先得，交界处低误差模型严重饥饿。
3. **高层级远景过载**：倾斜远景未对远处瓦片按距离衰减屏幕误差（`errorFalloff=0`），四模型远景全览堆出 1,894 块可见瓦片、257 万三角面、2,145 MB 显存，完全加载耗时 93.8 秒且飞行帧率跌至 25.4 FPS；在近景与交界视角下，远景瓦片抢占缓存并迫使全局 `ErrorScale` 抬高（1.64～2.56），牺牲了前景清晰度。

## 候选方案

在 RTX 3060（6 GB 显存）真机直连 `192.168.15.111` 的 6 场景 34 组实测中，对比了以下路线：

| 候选 | 调研 / 实测结论 | 选择 |
|---|---|---|
| 升级 `3d-tiles-renderer`（0.5.4 → 0.5.5）或替换 `@loaders.gl/tiles`、`deck.gl`、`Giro3D`、`iTowns` | 0.5.5 无遍历/渐进改造；`Giro3D` 内部同样封装 `3d-tiles-renderer`；`deck.gl` 割裂 Three.js 管线并破坏高斯泼溅遮挡、裁剪盒、地下抬高与拾取；`@loaders.gl/tiles` 缺少注视点调度与无洞单块即显且重写成本极高 | **不替换库** |
| 仅调参（关闭 `loadAncestors`、`loadSiblings`，V1） | 消除了视外兄弟浪费，但冷启动与缩放期出现大面积黑色空洞（约 90% 画面为空），且无远景衰减导致 S4 远景 120 秒超时 | **不单独采用** |
| 渐进单块即显 + 官方 `TilesFadePlugin`（V5） | 插件反复切换 `material.defines.FEATURE_FADE` 触发 WebGL 着色器重编译，稳态更慢（S1 24.9s）且卡顿帧上升（17 帧 >50ms） | **不启用淡入** |
| **V6：DepthRange 渐进单块即显 + 跨模型中心优先公平调度 + 距离优先远景动态 SSE 保护 + 按需外部索引** | 单模型近景首块清晰 17.0s → 1.79s；四模型交界 6GB 首块 57.9s → 1.96s、稳态 60.2s → 28.9s、前景清晰度 1.31×；高层级远景 93.8s → 4.83s、帧率 25.4 → 89.3 FPS、显存省 68.5%；宿迁 SSD 首块 14.9s → 2.75s；零空洞零重影 | **采用** |

## 决定

1. **渐进单块即显与按需双通道 `DepthRange` 绘制（`@mx/map-three`）**：
   - 关闭 `loadAncestors` 与 `loadSiblings`，由自定义非阻塞遍历（`progressive-traversal.ts`）移除 `kickActiveChildren` 同级串行屏障：已就绪精块立即进入主容器（`group`）显示，尚未被精块完全覆盖的最近已加载祖先留在兜底容器（`fallbackGroup`）；冷启动尚无已加载祖先时顺带拉取最浅 1 层轻量化粗模（`coarseBaseDepth = 1`）作为底托，消除空白空洞。
   - 当且仅当存在兜底粗模时，渲染器启用两遍硬件深度区间覆写：主通道用 `gl.depthRange(0, 0.5)`，兜底通道用 `gl.depthRange(0.5, 1)`，靠硬件 Early-Z 零着色器开销消除重影与穿帮，绘制结束立即恢复 `[0, 1]`；全部精块就绪（无兜底粗模）时走标准单遍 `[0, 1]` 绘制，确保与高斯泼溅、骨骼动画及落点光环深度完全对齐。
   - 射线拾取优先命中主通道（`group`），未命中时回退至兜底通道（`fallbackGroup`）；不启用 `TilesFadePlugin`。
2. **跨模型注视点公平调度与解析/上传解耦**：
   - 所有瓦片集共享下载队列（`maxJobsPerOrigin = 6`，贴合 HTTP/1.1 单源连接上限，避免请求积压在浏览器套接字队列中无法取消或重排）与解析队列（`maxJobs = 12`），并通过 `AsyncSemaphore(5)` 将 CPU glTF 解析并发与 GPU 分帧上传队列解耦。
   - 每帧拆为“遍历选块 → 跨模型统一按注视点与物理距离排序提交至共享 `LRUCache` → 调度淘汰与首发判定”三段，解决多模型按注册顺序抢占缓存的不公平问题。排序优先级：视内 > 外部 `.json` 子索引 > 冷启动粗底托 > 屏幕中心注视点近距离精块。
   - `TileLoadPlugin` 丢弃导出工具留下的全零包围球空占位和 CesiumLab `empty.glb` 占位叶子。
3. **乘性远景动态 SSE 与距离优先自适应显存保护（`distance-budget.ts`）**：
   - 对相机 300 米死区以外的瓦片施加乘性距离衰减 `error / (1 + factor * (1 - exp(-(dd)^2)))`（`density = 4e-4`），保护近景 100% 原始清晰度。
   - 档位基础衰减系数（`SceneBudget.dynamicSseFactor`）按设备分档配置：`low`（1 GB）与 `standard`（2 GB）为 **`3.5`**（消除紧显存压四模型交界时的加载期回退），`high`（6 GB）与 `workstation`（12 GB）为 **`2`**。
   - 仍在加载且缓存越过 82%（或出现拒绝）时，先由 `DistanceBudget` 平缓加码远景衰减（上限 `+4`）并按姿态单调锁定；仅当远景衰减饱和且固定字节达 88% 同时总需求仍超上限时，再提前让全局 `ErrorScale` 温和介入，预留 12% 空位供 `loadAncestors=false` 的更粗父级替换块入场；缓存 >=90% 时遍历层不再硬锁将被替代的旧子块，且需求统计不重复计入旧子块，彻底杜绝满缓存死锁与“先清后糊”振荡。
4. **渲染路径改用按需外部索引（修改 ADR 0148）**：
   - `@mx/map-core` 新增 `prepareRootTileset`，供 `SceneTilesetSync` 调用：仅下载并校验根 `tileset.json`（根节点自身直接引用外部 `.json` 时仅展开单链以获取真实包围体），子节点的外部 `.json` 保留绝对地址与几何误差，交给 `3d-tiles-renderer` 在视锥遍历时按需流式加载。
   - `prepareRootTileset` 记录 `baseDirectory`，由 `TileLoadPlugin.fetchData` 在每次按需请求前拦截超出数据目录的越界地址；`TileLoadPlugin.preprocessNode` 在子外部索引抵达时实时执行 ADR 0148 的空容器无条件细化、叶节点归零与跨包装节点的单调几何误差约束。
   - 完整树展开的 `prepareTileset` 保留给室内导航网格构建（`buildNavigation`），不影响室内步行与路线漫游。

## 后果

- **好处**：启动索引白屏从 12.5s～54.9s 压至 0.1s 内，并省下约 1 GB 渲染进程 JS 堆内存；单块就绪即刻清晰，局部变清提速 5×～116×，远景完全加载提速近 20×、显存降低近 70%、帧率提升 3.5×；多模型交界处四象限均衡变清，前景清晰度反超现网约 30%，静止与加载期均避免“先清后糊”。
- **代价与边界**：
  - 极端低仰角贴地斜视且前景高楼粗模尚未出精块、背景恰好已有精块的短暂窗口（通常 <1s）内，双区间 `DepthRange` 理论上可能出现远景精块短时盖过前景粗楼，已通过中心近距离优先队列将发生概率压至极低。
  - 外部 `.json` 改为按需加载后，子索引里的 404 或越界错误推迟到相机看到该区域时才通过 `tilesetfailed` 上报，离线全量完整性仍由 `pnpm --filter yzt 3dt:check` 保障。
  - 代码依赖 `3d-tiles-renderer@0.5.4` 的若干运行时内部字段与遍历状态，继续受版本锁与真实浏览器测试（`tile-budget.browser.test.ts`、`scene-contract.browser.test.tsx`）约束。
- **已同步**：[ADR 索引](README.md)、[ADR 总览](overview.md)、[地图架构总览](../modules/map-overview.md)、[map-three.md](../modules/map-three.md)、[map-core.md](../modules/map-core.md)、[scene-tier.md](../config/scene-tier.md)、[待办清单](../backlog.md)、`.claude/rules/map-3d.md`。
