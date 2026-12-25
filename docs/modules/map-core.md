# 地图内核（map-core）

> 状态：阶段四完成了地图会话（样式模型、相机）和 MapLibre 适配器（二维视图），并在真实的 MapLibre 上验证过。当前工具、选择状态、输入拾取投影、Cesium 镜像、瓦片数据服务等有了使用方再做（见"还没做的"）。设计依据是 ADR 0018～0026；附录保留阶段四开始前对旧项目（yzt `master-demo` 836f03b）的分析，迁移业务图层、点选、测量时对照。

## 总体思路

- 长期存在、持有资源的对象写成类：引擎、图层、交互工具、Worker 池。计算写成纯函数：几何计算、样式表达式生成、地类分类规则，便于单独测试
- 组合优先于继承：最多一层抽象基类（例如统一管理资源释放），不做 `BaseManager → LayerManager → MvtLayerManager` 这样的多层继承。目前一层也没有用到
- 依赖通过构造参数传入（包的拆包规则），所有对象在一个地方组装：页面调用 map-vue 的 `provideMap()` 创建会话、绑定样式（ADR 0028，见 [map-vue.md](map-vue.md)）。map-core 不依赖 Vue、Element，不读 store 和全局单例；提示、接口请求、鉴权头由使用方传入
- 核心能力是二三维之间接近无感的切换：用户在一个框架里的操作和状态，切到另一个框架时尽量保留；框架独有的功能保持独有（ADR 0020）
- map-core 持有地图会话状态（样式模型、相机、当前工具、选择状态），它是二三维共同的唯一真相源。Manager 修改会话状态，不直接写引擎；只有 MapLibre 视图写地图，二维和三维都是它（ADR 0020、0147、0153）。jsdom 里没有 WebGL，Manager 的测试断言会话状态即可

## 结构

| 文件 | 内容 |
|---|---|
| `style/diff-style.ts` | `diffStyle`：对比两份样式规范，得出命令列表；`diffSnapshot`：连同样式图片一起对比（ADR 0045） |
| `style/style-image.ts` | `StyleImage`：样式图片的类型，格式比较与校验（ADR 0045） |
| `style/style-model.ts` | `StyleModel`：按分组组合样式，提交时修订号加 1，合并通知 |
| `camera/camera-model.ts` | `CameraModel`：二三维共用的相机状态，事件带 `view` 和 `cause`；当前这次相机操作的信号（ADR 0038） |
| `session/map-session.ts` | `MapSession`：组合样式、相机、当前工具、选择状态与三维内容，统一释放 |
| `scene/scene-content-model.ts` | `SceneContentModel`：三维独有的内容（瓦片集、钻地、路线漫游或步行），整体替换、校验、合并通知；`SceneStatus`、按种类区分的 `RoamStatus` 等三维视图报告的类型（ADR 0081、0083、0086） |
| `scene/route-play.ts` | 路线漫游每帧怎么推进（`routeAdvance`：转弯时放慢；`routeTurn`：平滑、转头限速），播放（`RouteRoamer`）和估算共用；`RouteTimeline`：按这个规则模拟一遍，给出全程和剩余的秒数（ADR 0156 第 5 节） |
| `scene/route-path.ts` | `RoutePath`：路线漫游的几何，累计三维长度、按走过的距离取视点（点上写了眼高的按它插值，矮墓道用，ADR 0156）、脚下的地板和朝向；`smoothAngle`（ADR 0083） |
| `scene/prepare-tileset.ts` | `prepareTileset`：3D Tiles 索引的整理（外部索引的根节点换到引用它的位置、空占位、目录外的引用、循环、几何误差、绝对地址），下载函数注入，一个索引失败时中止其余的下载（ADR 0081、0148；导航网格也要用，从 map-cesium 移来，ADR 0085） |
| `scene/index-loader.ts` | `createIndexLoader`：整理索引的下载，经它的下载共用名额、暂时的失败退避重试；`fetchJson`：默认的下载，状态码不是 2xx 时以 `HttpStatusError` 结束（见下面"索引的下载"） |
| `scene/nav/` | 导航网格（ADR 0085）：`b3dm.ts` 解析、`ply.ts` LCC2 碰撞网格的解析（ADR 0156）、`heightfield.ts` 高度场、`regions.ts` 区域、`nav-grid.ts` 查询（`NavGrid`）、`spawn.ts` 出生点、`levels.ts` 楼层、`floor-map.ts` 按区域着色的平面图、`nav-frame.ts` 坐标系（瓦片集的和泼溅的）、`nav-leaves.ts` 叶节点、`nav-build.ts` 构建流程、`walkway.ts` 补的地板（ADR 0172）；`nav-grid.worker.ts` 是 Worker 入口，处理函数在 `nav-worker-handlers.ts`；`walker.ts` 步行者和点击、脱困、出生点的规则（ADR 0086）；`third-person.ts` 第三人称的弹簧臂、点穿人物和步态（ADR 0090）；`nav-testing.ts` 只供测试 |
| `selection/selection-model.ts` | `SelectionModel`：选中的要素，只存数据源和业务主键（ADR 0047 第 4 节） |
| `tool/tool-model.ts` | `ToolModel`：当前工具（ADR 0034），`MapTool`、`Gestures`、`PanModifier`、`ToolView` |
| `measure/geodesic.ts` | 椭球面上的距离、累计距离、折线总长、多边形面积（geographiclib-geodesic，ADR 0035） |
| `measure/measure-store.ts` | `MeasureStore`：测量的状态与测距、测面两个工具（ADR 0035） |
| `view/map-view.ts` | `MapView`：二三维共用的视图接口（生命周期、程序定位、拾取、投影、渲染要素查询）；三维的可选能力 `eyeHeight`、`heading`、`sceneStatus`、`roamStatus`；同时担任二三维的视图的 `kinds`、`setKind`、`retry`，失败原因 `module`（ADR 0147） |
| `view/rendered-features.ts` | 渲染要素查询的类型：`ScreenBox`、`RenderedQueryOptions`、`RenderedFeature`（ADR 0047 第 4 节） |
| `view/view-input.ts` | 输入、拾取、投影的类型（ADR 0024 第 2、7、8 条） |
| `maplibre/map-like.ts` | `MapLike`：适配器用到的 MapLibre 方法（窄接口）；连同方法签名用到的类型从入口导出，map-vue 的测试据此实现假地图 |
| `maplibre/apply-style-command.ts` | `applyStyleCommand`：一条命令对应一次地图方法调用 |
| `maplibre/maplibre-view.ts` | `MapLibreView`：二维视图，唯一写 MapLibre 地图的地方 |
| `maplibre/roam/` | MapLibre 引擎的漫游（ADR 0147 第 4 节）：`MapLibreRoam` 接管地图、抬高、进出和报告进度，`RouteRoamer`、`WalkRoamer` 是从 map-cesium 移植的路线和步行（只用真实坐标，经 `RoamHost` 设相机、拾取、投影），`roam-camera.ts` 是真实视点和 MapLibre 相机的换算；见 [map-three.md](map-three.md)"漫游" |
| `maplibre/compact-protocol.ts` | MapLibre 读 ArcGIS 紧凑缓存的自定义协议（ADR 0165 第 3 节）：`COMPACT_TILE_PROTOCOL`、`compactTileTemplate`（数据源的瓦片地址模板）、`createCompactTileProtocol`（把读取器包成 `addProtocol` 的处理函数）；不导入 maplibre-gl，结构上和 `AddProtocolAction` 兼容 |
| `tiles/arcgis-compact.ts` | 第一代紧凑缓存的读取器（ADR 0165 第 3 节）：`compactTileLocation`（瓦片号到 bundle 和槽号）、`parseCompactIndex`、`tileImageType`、`createCompactTileReader`；不依赖框架和 MapLibre，`fetch` 由参数传入 |
| `testing/compact-fixture.ts` | 只供测试（不进 `tsconfig.lib.json`）：在内存里拼 `.bundlx`、`.bundle`，像静态文件服务器一样回答整份 GET 和 Range；不从入口导出 |
| `view/blackout.ts` | `Blackout`：闪切用的黑幕（ADR 0086、0103），包里的漫游用，不从入口导出 |
| `view/modifier-pan.ts` | `ModifierPan`：按住修饰键临时拖动地图，截下这次按下、把指针的移动交给视图平移、给出临时的光标（ADR 0056、0080 第 4 节）；二维、三维的视图共用，只在包里用，不从入口导出 |
| `view/cesium-drag.ts` | `CesiumDrag`：Cesium 式的鼠标操作，截下右键、中键、Ctrl + 左键的按下，交给视图缩放、旋转和倾斜（ADR 0168）；操作方式的类型 `MouseScheme`、`MouseSchemes` 和 `MAPLIBRE_MOUSE` 从入口导出，类不导出 |
| `events.ts` | `Unsubscribe` 类型 |
| `model-events.ts` | `ModelEvents`：会话各模型共用的事件与释放（ADR 0034 第 7 条），模块内部使用，不从入口导出 |

只有 `maplibre/` 目录能导入 maplibre-gl（lint 限制，见 [config/oxlintrc.md](../config/oxlintrc.md)），其余文件只用 `@maplibre/maplibre-gl-style-spec` 的类型和函数。`maplibre/compact-protocol.ts` 放在这个目录是因为它遵守的是 MapLibre 的协议约定，本身不导入 maplibre-gl。

## 用法

```ts
type Groups = 'basemap' | 'business' | 'highlight';

// 装配方声明分组顺序（从下到上）；类型参数带 const，不写 as const 也能推断，setGroup('hightlight', …) 会报类型错误
const session = new MapSession({
  groups: ['basemap', 'business', 'highlight'],
  camera: { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 }
});

// 每个拥有者从自己的状态推导出整个分组，整体替换；GeoJSON 数据换新对象，不原地修改
session.style.setGroup('highlight', highlightGroup(selected));
// 跨分组的修改一次提交，批次不跨 await
session.style.setGroups({ business: businessGroup(layers), highlight: EMPTY_GROUP });

// 二维视图：构造即创建地图，把会话的样式和相机同步上去
const view = new MapLibreView({ session, container, onError: report });
view.on('statechange', state => (viewState.value = state));
await view.whenReady();
view.fitBounds(JIANGSU_BOUNDS, { padding: { top: 40, right: 360, bottom: 40, left: 40 } });

// 切到三维时暂停（不写回相机、不应用样式），切回时恢复并追上
view.pause();
view.resume();

// 释放顺序与创建相反：先视图，后会话
view[Symbol.dispose]();
session[Symbol.dispose]();
```

- 地图页的路由组件用 `app/router/routes.ts` 的 `withMapRuntime` 包装，先加载地图运行时（`setWorkerUrl`、CSS），再加载页面
- 会话和视图不放进 Vue 的响应式状态（Vue 的代理会包住 MapLibre 内部对象），只把要显示的值（视图状态、相机）放进 `ref`
- 在 Vue 组件里不直接创建会话和视图，用 map-vue 的 `provideMap()` 和 `<MapCanvas>`（[map-vue.md](map-vue.md)）：释放顺序、只读的上下文、样式的统一提交都由它负责
- 交给 MapLibre 的容器元素只用静态 class，可变的 class 放在外层元素上（原因见"MapLibre 6 的实测行为"）
- 订阅都返回取消函数（`Unsubscribe`），可以直接交给 `stack.defer()`

## 数据流（ADR 0022）

```
拥有者（底图、业务图层、边界、遮罩、高亮、测量、绘制……）
  自己的状态 ──纯函数推导──▶ 分组 { sources, layers, images? }（不可变，整体替换）
                                   │ setGroup / setGroups（一次提交，修订号加 1）
                                   ▼
              按装配方声明的顺序拼成完整样式；同一轮事件循环的提交合并通知
                                   │ diffSnapshot(上一份, 这一份)：GeoJSON 数据、样式图片按引用比较
                                   ▼
              StyleCommand[] ──▶ MapLibre 适配器（唯一写地图的地方，二三维共用，记下已应用的快照）

相机、当前工具、选择状态：各自独立，各自发事件，变化时不重算样式
```

- 消费方首次挂载、暂停后恢复、按需追上都是"已应用的快照 → 当前快照"的对比；应用某条命令出错时，用当前快照整体重建
- 视图的生命周期：还没创建时是 `idle`（没有视图对象），之后 `initializing → ready ⇄ paused`，另有 `failed`、`disposed`；保留状态、应用变化、统计查询分开控制
- 选择状态只存要素身份和高亮数据，候选列表和详情在 feature 的查询缓存里
- feature-state（如果使用）是会话里的独立通道；填充图案等样式图片随分组进入快照（ADR 0045，取代原来"现场生成、不进状态"的设想）

视图接口还要加的部分（拾取结果的表面与高度、投影、输入、测量方式、切换时的工具状态）见 ADR 0024；资源释放和事件的写法见 ADR 0023；Worker 的取消分层、故障语义和瓦片缓存的约束见 ADR 0025，通信层的用法见 [utils.md](utils.md)。

## 各部分的实现说明

### diffStyle

- 对比前把 GeoJSON 的 `data` 换成同一个占位值，交给 style-spec 的 `diff`；`addSource` 和退路 `setStyle` 换回真实数据
- 前后都存在且未重建的 GeoJSON 数据源按引用比较，不同就追加 `setGeoJSONSourceData`（放在末尾，这类数据源在整个过程中一直存在）
- 图层去掉已有的 `minzoom` / `maxzoom` 时，改写成"删除图层、按原位置添加"：`setLayerZoomRange` 把 `undefined` 当作"不修改"，撤销不了已有的范围。只加上或修改范围时仍是 `setLayerZoomRange`（参数里的 `undefined` 表示保持不设）

### StyleModel

- 构造时声明分组顺序，类型参数用 `const`，不写 `as const` 也能推断出分组 ID 的字面量联合
- 样式的根属性 `StyleRoot` 去掉了相机字段（`center`、`zoom` 等归 `CameraModel`，否则 diff 会生成 `setCenter` 和它抢相机）
- 提交前先组合并校验：分组 ID 未声明、数据源或图层 ID 重复、图层引用的数据源不存在都会抛错，整次提交不生效
- 所有分组引用都没变的提交被忽略；内容相同的新对象照样让修订号加 1，但对比后没有命令就不通知
- 例外是只改了图层的 `metadata`：style-spec 的 diff 不比较它、没有命令，但适配器按它做事（卷帘的一侧 `mx:swipe`、区划裁剪掩码 `mx:clip-mask`），所以照样通知，视图收到空的命令时换上新快照、重插裁剪图层。2026-12-16 以前这种提交不通知，卷帘里把一年从"左"切回"右"时视图还按"左"裁，右边整层不见
- 同一轮事件循环里的提交合并成一次通知（微任务）；通知前先记下快照，监听器里再次提交时，下一次通知从这里开始对比
- 释放后丢弃待发的通知、清空监听器，再提交或订阅会抛错；读取 `current`、`revision` 仍然可以
- 可选的 `sceneBelow`（ADR 0147 第 2 节、ADR 0161）：MapLibre 引擎的三维模型层的上限，这个分组及以上永远画在模型上面。不给时没有上限；不是声明过的分组时构造抛错
- 可选的 `clipFrom`（ADR 0199）：业务区划裁剪从这个分组开始，之前的分组作为底图保留不被 `mx:clip-mask` 掩码裁掉；组合快照时算出 `clipAfter`（`clipFrom` 之前最后一个图层的 ID），由 `MapLibreView` 的 `RegionMaskClip` 自动在底图之后和掩码前后插入 GPU 快照与硬件混合自定义层；不是声明过的分组时构造抛错
- 运行时的插槽 `setSceneSlot(layerId | undefined)`（ADR 0161）：模型层插在这个图层下面。图层不在样式里（还没提交、已经删掉）或者在上限及以上时不生效，按上限放；之后的提交让它出现时生效。读 `sceneSlot` 是设置的值，不管是否生效
- 组合快照时算出 `sceneBefore`：插槽生效时是插槽的图层，否则是上限分组及以上的第一个图层，都没有时为空（模型层在最上面）。它随快照（`StyleSnapshot`、`StyleChange`）一起走，视图按已应用的快照摆放模型层，对比样式时不看它；只有它变了也算一次提交（修订号加 1），通知里没有命令也发出，视图收到空的命令只挪模型层。插槽变了、位置没变时只记下，不加修订号、不通知

### CameraModel

- 写入时复制并冻结；数值出现 `NaN`、无穷或纬度超出 ±90 时抛 `RangeError`，状态不变
- 不做范围收敛：俯角上限等由各视图应用时处理，再按 `sync` 写回
- 数值都没变时不通知；同步通知，不合并到微任务：相机本来每帧变一次，事件的 `cause` 要对得上触发它的那次调用
- 不记录变化的次数：三维能否还原离开时的精确视角（ADR 0020 第 5 条），由三维视图在隐藏期间订阅相机事件、看 `cause` 判断（ADR 0039 第 5 条，原来的 `intentRevision` 已删除）
- 相机操作（ADR 0038）：`beginOperation()` 开始一次新的操作，中止上一次的信号并返回这一次的；`operation` 读当前的信号；释放时中止。内部用 `@mx/utils` 的 `LatestController`（ADR 0039 第 2 条）；释放时只中止当前的信号、不释放它，释放后 `beginOperation()` 已经由模型自己的检查抛错。用户开始拖动或缩放、用户发起的定位各是一次操作，由适配器和发起定位的拥有者调用；相机的变化本身不开始、也不中止操作。等待中的定位（如区划定位等边界）拿着开始时的信号，中止了就不再定位。5B 之后曾用相机的变化次数判断，相机没变的操作（目标就是当前视角）和动画的每一帧都会判断错

### SceneContentModel（ADR 0081 第 2 节）

- 会话的 `scene`：`{ tilesets, splats?, underground, isolatedSplat?, roam? }`（`isolatedSplat` 是漫游时隔离的那份泼溅，必须加载着、不能和 `underground` 同时有，ADR 0156 R.5），和样式模型一样整体替换、每次替换修订号加 1、同一轮事件循环只通知一次；同一个对象不算变化。`splats` 是 LCC2 高斯泼溅（ADR 0149：`.lcc2` 索引的地址、配准后的 `placement`、显示、重试次数），没有时不写；只有能力声明 `splats` 的引擎画它
- `set` 时校验：瓦片集 ID 不重复、地址是绝对地址（瓦片地址按它解析）、`attempt` 是非负整数、`maximumScreenSpaceError`（可选，这个瓦片集的屏幕误差上限）是正数、钻地指向已有的瓦片集、地表不透明度在 0～1；泼溅的地址是绝对地址、`attempt` 是非负整数、摆放的四个值是有限的数且纬度在 ±90 以内，泼溅和瓦片集的 ID 合在一起不重复（状态在同一份 `SceneStatus` 里），钻地只能指向瓦片集；不合法时抛错，内容和修订号不变
- 二维视图不读它；三维视图镜像它，按 ID 的状态通过可选的 `sceneStatus` / `onSceneStatusChange` 报告
- 三维的瓦片集同步（ADR 0147 第 3 节）：`SceneTilesetSync` 按会话的瓦片集增删改引擎里的瓦片集（地址、重试次数变了就重新加载，其余的只改显示和光照；同组的换显示时新的首批瓦片到了才撤下旧的），汇总状态；引擎实现 `TilesetHost`（`addTileset`、`updateTileset`、`removeTileset`），瓦片失败、首批瓦片到位由视图转给它的 `failed`、`initial`；所有瓦片集整理索引的下载共用一个 `createIndexLoader`（下面"索引的下载"）。让包围球进入画布的相机是 `tilesetCamera`（俯角 55°，算上球心的椭球高：视线穿过球心，不是球心脚下的地面；有悬浮面板留白时球心会偏离可视区中心，模型越高偏得越多），缩放级和距离的换算是 `camera/camera-distance.ts`。高斯泼溅（会话的 `splats`，ADR 0149）同样由 `SceneSplatSync` 同步：地址、摆放、重试次数变了就重新加载，其余的只改显示；引擎实现 `SplatHost`，状态和瓦片集的合成一份（`mergeSceneStatus`），ID 由会话校验不重复，地下空间只能是瓦片集。瓦片集的 `clippedBySplats`（倾斜摄影在泼溅的范围里不画）和显示、光照一样只更新、不重新加载
- `roam`（ADR 0083）：路线漫游的意图 `{ kind: 'route', id, path, playing, speed, run }`，`path` 是脚下地板的 `[经度, 纬度, 椭球高]`；校验至少两个点、坐标是数、速度（米/秒，ADR 0097）是正数、遍数是非负整数。没有漫游时不写。三维视图通过可选的 `roamStatus` / `onRoamStatusChange` 报告进度

### MapSession

- 用类而不是 `createMapSession` 工厂函数，和各部分的写法一致：构造不是异步的，也不需要隐藏类型，工厂函数没有额外的好处
- 构造时用 `using stack = new DisposableStack()` 登记各部分，成功后 `stack.move()` 把所有权转给实例：中途抛错（例如相机参数不合法）时，已创建的部分自动释放。释放会话就是释放这个栈，按创建的相反顺序释放各部分
- 各模型共用的"事件加释放"（已释放的标记、释放后订阅和写入抛错、释放时清空监听器）在 `ModelEvents` 里，每个模型持有一个实例：`StyleModel`、`CameraModel` 原来各有约 10 行相同的逻辑，5B.3 加入工具模型（第三个模型）时抽出。用组合而不是继承，以免占掉唯一的一层基类。释放后 `emit` 不报错，只是没有监听器收到：`StyleModel` 的微任务可能在释放之后才执行，由它自己先检查 `disposed`

### ToolModel

```ts
session.tool.register('measure', measureTool);  // 页面通过 map-vue 的 registerTools 登记
session.tool.activate('measure');                // 旧工具先 deactivate，新工具再 activate，然后发出 change
session.tool.release('measure');                 // 临时任务退回上一个常驻模式，常驻模式退回 browse
session.tool.dispatch(event, toolView);          // 视图把输入交给当前工具，之前先发出 input
session.tool.on('input', (event, view) => ...);  // 只读的输入，和当前工具无关（ADR 0053 第 5 节）
```

- 同一时间只有一个激活的工具；内置的 `browse`（移动）是默认的常驻模式，ID 保留，不能登记
- 常驻模式（移动、点选）和临时任务（测距、测面）：激活常驻模式时它成为回退的目标，临时任务退出后回到它（旧项目的 `navigationMode`）
- 输入只交给当前工具；Esc 先交给工具，工具没有返回 `true` 并且它是临时任务时退出
- 交给当前工具之前先发出 `input` 事件（输入和来自哪个视图的 `kind`，按键也发出），用于跟踪鼠标位置这类和当前工具无关的显示（5D.3 的状态栏）。监听者抛错时当前工具照样收到这次输入（`try/finally`），错误仍抛给调用方，由适配器的 `#guard` 报告
- 工具的光标、要关掉的手势是工具上的声明，由视图读 `activeTool` 后应用（ADR 0034 第 3 条）
- 关掉了拖动平移的工具可以声明 `panModifier`（`'ctrl'` 或 `'meta'`）：按住这个键时左键拖动平移地图，这次拖动不交给工具（ADR 0056）。map-core 不判断平台，由使用方给出（`@mx/map-tools` 的 `currentPanKey()`）
- 开着拖动平移的工具可以声明 `capturesPress(point, view)`：左键按在它认领的位置（如编辑的节点）时，这次拖动交给工具、不平移地图（ADR 0122）。`session.tool.capturesPress` 转问当前工具；MapLibre 适配器在 `mousedown` 时问，接管就调用地图事件的 `preventDefault()`，按下照样交给工具。只在二维生效
- 释放时让当前工具退出；之后登记、激活、转交输入都抛错

### SelectionModel（ADR 0047 第 4 节）

```ts
session.selection.set([{ sourceId: 'resources-bgdc_dltb', featureId: guid }]);  // 整体替换，发出 change
session.selection.clear();
```

- 只存 `{ sourceId, featureId }[]`：属性、几何、候选列表留在选择的拥有者（feature）的查询缓存里（ADR 0022 第 6 条）；高亮分组由拥有者从选择和详情查询推导，三维以后镜像会话
- `set` 复制后冻结，调用方之后改自己的数组、对象不影响会话；同一个要素出现两次时抛错，选择不变；内容和顺序都没变时不发事件
- 释放后写入、订阅都抛错（`ModelEvents`）

### MeasureStore（ADR 0035）

```ts
const store = new MeasureStore();
session.tool.register('measure-distance', store.createTool('distance'));
session.tool.register('measure-area', store.createTool('area'));
store.on('change', state => …);    // 测量结果和正在画的那一条
store.on('pointer', point => …);   // 鼠标在画布上的位置，只用来放提示
store.remove(id);
store.clear();
```

- 状态是 `{ measurements, draft }`，不可变、变化时整体替换。完成的测量记下各点、测量方式 `geodesic` 和数值（测距为米，测面为平方米），数值在完成时算一次（ADR 0024 第 4 条）；编号是"类型-序号"，递增
- 两个工具都是临时任务：十字光标，只关掉双击放大。单击（左键、`clickCount` 为 1）用 `pick` 加点，什么都没打到时不加；移动时更新预览点；离开画布时清掉鼠标位置和预览点；双击完成，点数不够（测距少于 2 个、测面少于 3 个）时取消这一条
- Esc：正在画时取消这一条并返回 `true`（留在工具里）；没在画时返回 `false`，由工具模型退回常驻模式
- 工具退出（`deactivate`）时丢掉没画完的那一条和鼠标位置，已完成的保留；换另一种工具时重新开始画
- 鼠标位置单独发出 `pointer`，不改变 `state`：没在画时移动鼠标不会触发样式推导
- 椭球面计算在 `geodesic.ts`：`Geodesic.WGS84` 的 `Inverse` 和 `Polygon`；它的参数是先纬度后经度，封装里转换；面积用 `Compute(false, true)` 再取绝对值（`sign` 为 `false` 时方向反了会得到"地球上其余部分"的面积）。`s12`、`area` 在类型里是可选的，按我们的调用方式一定会返回，缺失时直接报错

### 样式图片（ADR 0045）

- 分组的 `images` 是按 ID 的图片：宽、高、RGBA 数据、像素比（默认 1）、是否距离场（默认否）；ID 以分组名为前缀，跨分组不能重复；提交时校验宽高是正整数、数据长度等于宽 × 高 × 4、像素比是正数，不合法时整次提交不生效（同重复的数据源 ID）
- 图片是快照的一部分：`StyleModel` 的 `images` 和 `current` 是同一份快照，`StyleChange` 带上 `images`；只改图片也是一次提交
- `diffSnapshot` 按引用比较图片：新出现的 `addImage`，换了对象且格式（宽高、像素比、是否距离场）相同的 `updateImage`，格式不同的先 `removeImage` 再 `addImage`，都排在样式命令之前；没有了的 `removeImage` 排在样式命令之后（先改掉引用它的图层）；样式退回 `setStyle` 时不单独处理图片，整体重建会加上
- MapLibre 的 `updateImage` 只能换像素，宽高变了会报错，也没有改像素比、距离场的参数，所以格式变化要删除再添加

### MapLibreView

在 ADR 0022、0024 的范围内实现；失败的处理见 ADR 0026。它实现 `MapView`，依赖的是窄接口 `MapLike`（以及 `applyStyleCommand` 用的 `StyleTarget`），签名比 MapLibre 的泛型方法简单；`expectTypeOf<MapLibreMap>().toExtend<MapLike>()` 保证 MapLibre 的 `Map` 满足它，MapLibre 升级后签名不兼容会在类型检查时报错。

创建地图时默认 `attributionControl: false`，不用 MapLibre 的版权控件：摆法 A 的右下角是基础组，底图不写署名（5D.3 用户决定，以后换成内网底图），见 ADR 0053 第 5 节。调用方仍可通过 `mapOptions.attributionControl` 覆盖。2026-10-15 之前是 `{ compact: true, customAttribution: '' }`（去掉 MapLibre 链接、保留数据源署名）

选项 `scrollZoomRates: { wheel?, trackpad? }` 在创建地图后设到 `map.scrollZoom`（`setWheelZoomRate`、`setZoomRate`），不传的一项用 MapLibre 的默认值（滚轮 1/450、触控板 1/100）；`MapLike` 为此加了 `scrollZoom`（ADR 0053 第 3 节）。

选项 `loadSceneRenderer`（MapLibre 引擎的三维，ADR 0147 第 2 节）：给出时视图声明 `kinds = ['2d', '3d']`，`setKind` 切换当前种类，`ToolView.kind`、相机事件的 `view` 跟着变。细节见 [map-three.md](map-three.md)"一个视图两种种类"，要点：

- 换种类时投影、俯角和缩放上限跟着换（三维是地球、85°、选项 `sceneMaxZoom`，没给时同二维；二维是样式自己的投影和页面的上限），相机先跳到新的上限以内、按会话同步；激活、整体重建的样式加载完成时按当前种类再设。漫游接管着地图时上限归漫游，视图不动。只支持二维的视图不碰投影和上限
- 对外的 `state`、`failure` 按当前种类给出：地图就绪时，三维在三维模块加载中是 `initializing`，加载失败是 `failed`（原因是 `module`），二维照常 `ready`；`whenReady()` 在三维时还要等这一次模块加载，`retry()` 只重新加载模块；工具的输入、画面稳定（`settle`）、定位和拾取都按对外的状态。地图自己的生命周期和状态转换表不变
- 三维内容由 `MapLibreScene` 管：第一次切到三维时加载三维模块，显示三维、视图就绪、样式已加载、模块已加载时把 custom layer 的外壳 `SceneLayer` 插在已应用快照的 `sceneBefore` 下面（没有时在最上面），增量命令以后挪回原位，整体重建、GL 上下文恢复后重新挂上
- 三维时 `pick` 先打模型、再打地面，指向天空是 `miss`；`project` 对不在地面上的点按模型层最近一帧的相机算，地面上的点在地球背面时为 `null`；`eyeHeight()`、`heading()` 来自 MapLibre 的相机，二维时为 `null`
- `MapLike` 为此加了 `getLayer`、`moveLayer`、`getLayersOrder`、`triggerRepaint`、`getProjection`、`setProjection`、`getMaxPitch`、`setMaxPitch`、`_camera.transform`（`CameraTransformLike`：相机高度、点打不打得到地面、点在不在地球背面，后两项在 6.12 的类型里标了 `@internal`，只经 `cameraTransform()` 一处读取）和 `render`、`webglcontextlost`、`webglcontextrestored` 事件，`addLayer` 也接受 custom layer。渲染器的窄接口 `SceneRenderer` 见 [map-three.md](map-three.md)

**样式同步**：

- 创建地图时直接传入当前快照作为 `style`
- 地图上的样式记为三种结果之一（ADR 0026）：加载中（某个快照正在整体加载）、已加载（即已应用的快照）、加载失败（某个修订号，同时记下它的快照）
- 收到通知时，`toRevision` 不大于已加载的修订号就忽略；`fromRevision` 等于已加载的修订号就直接应用命令；否则对比"已加载 → 当前"
- `applyStyleCommand` 支持数据源和图层的 9 种命令、图片的 3 种（`addImage` 带上像素比和是否距离场，MapLibre 会复制像素）；其余 18 种（样式根属性、相机类、没有公开方法的、`setStyle`）返回"不支持"，交给整体重建。`setGeoJSONSourceData` 的异步失败交给回调
- 遇到不支持的命令、应用时抛错、或应用期间同步收到不带 `sourceId` 的 `error` 事件（MapLibre 的很多方法校验失败时不抛错，只发事件），命令应用完后用当前快照 `setStyle(…, { diff: false })` 整体重建，等 `style.load` 后再继续。不支持的命令触发重建但不算错误；抛错和 `error` 事件交给 `onError`
- "已加载"只在一次通知的命令全部成功（期间没有 `error` 事件）、或整体加载完成时更新；发起整体重建时不更新
- 加载中收到不带 `sourceId` 的 `error` 就判定加载失败：整份样式通不过校验时，MapLibre 只发 `error`，不会再有 `style.load`。如果 `style.load` 之后仍然到达，以它为准：把失败时记下的快照记为已加载，再照常激活或追上最新的提交，之后继续增量同步
- 加载失败时，会话里已经有更新的提交（加载期间提交的，那时的通知因为还在加载而没有处理）：不进入 `failed`，直接用最新的快照再加载一次，`whenReady()` 继续等待。重新加载放到微任务里：MapLibre 对每条校验错误各发一次 `error`，要等它发完再调用 `setStyle`，否则后面几条会被当成新提交的失败，也避免在它分发事件的过程中重入
- 加载失败的修订不再重试；会话出现更新的提交时重新整体加载（暂停意图时也一样）。每个修订最多整体加载一次，所以不会无限重建；一个不合法的图层会让整个视图进入 `failed`，取舍见 ADR 0026 第 5 条
- 图片：`style.load` 时按这次加载的快照加上全部图片，再激活或追上（首次加载、整体重建都走这里，此时瓦片还没开始解析，图层用到时不缺图）；`setStyle(…, { diff: false })` 换上的新样式不保留旧图片（真实 MapLibre 实测，重新加上时不报"已存在"）；记下的已应用快照带着图片，暂停后恢复、重建期间的提交都按快照对比追上
- "可以应用样式"的信号用 `style.load`，不用 `load`：`load` 要等第一帧渲染（依赖 `requestAnimationFrame`，窗口在后台时等不到），样式方法只需要样式已加载；整体重建后同样触发 `style.load`，共用一个处理函数
- 其他时候收到的 `error` 事件只上报（`onError`，默认打印到控制台）

**数据源错误**（5C.1e，ADR 0041 第 5、6 节）：

- 带 `sourceId` 的 `error`（瓦片解析失败、GeoJSON 加载失败等）照样交给 `onError`，但永远不算样式失败：加载中收到不判定加载失败，应用命令期间收到不整体重建。之前一张瓦片出错就可能把整个视图错判为 `failed`
- 视图记下每个数据源的第一条错误：`view.sourceErrors`（`ReadonlyMap<数据源 ID, 错误>`），每次变化换一个新的 `Map` 并发出 `sourceerrorchange`；没有错误时是共用的 `NO_SOURCE_ERRORS`。它不影响 `state`
- 清除的时机由视图决定：应用 `removeSource` 命令时清掉那个数据源的（取消勾选；换年份时数据源 ID 不变、地址变了，diff 同样是先移除再添加，所以按命令清，不比较前后两份样式）；整体重建开始时全部清掉（数据源都重新创建，错误会重新出现）；释放时为空
- 不另外检查"数据源还在不在样式里"：MapLibre 的 `removeSource` 和整体 `setStyle` 都会断开旧数据源的事件转发（`setEventedParent(null)`），之后不会再收到它的错误；应用命令期间快照还是旧的，这道检查反而会漏掉新数据源同步报的错
- 含义：这个数据源至少有一处加载失败（如一张瓦片），不表示整个数据源不可用

**相机**：

- 创建时用会话相机；`ready` 时在 `move` 事件里写回会话：有 `originalEvent` 就是 `user`，否则取 `eventData.cause`，都没有按 `program`
- `ready` 时收到带 `originalEvent` 的 `movestart`（用户的手势开始），开始一次相机操作（ADR 0038）。只看 `movestart`，不看每一帧的 `move`：拖动的每一帧只有 `move`；MapLibre 的惯性在松手时发一次 `movestart`，之后也只有 `move`，所以惯性不会作废用户松手之后发起的定位。程序定位的 `movestart` 带 `cause`，不算
- 首次进入 ready 和恢复显示走同一段流程：追上样式（追不上就中止，见"生命周期"）→ `jumpTo(会话相机, { cause: 'sync' })` → 读地图的实际值按 `sync` 写回会话 → 最后才进入 ready。这样初始化期间会话相机的变化会跟过来；地图收敛过的值（创建时就收敛了，那时还没订阅 `move`；或俯角超过上限）也会写回，而且不算意图；收到 `ready` 的监听者读到的已经是地图的实际值。以 `active: false` 创建、加载完进入 `paused` 时不同步，留到恢复显示
- `flyTo`、`fitBounds` 带 `{ cause: 'program' }`
- `fitBounds` 的 `pitch` 选项（5B.2 加入）：MapLibre 6 的 `fitBounds` 总把旋转归零，俯角却保持不变，算缩放级别时也不考虑俯角；要平视地看一个范围（如默认视角）时明确传 `pitch: 0`。三维视图实现 `MapView` 时同样遵守
- 暂停期间不写回、不跟随；不订阅会话的相机变化（相机由当前显示的视图驱动）
- `flyTo`、`fitBounds` 只在 `ready` 时可用，否则抛错：定位应由当前显示的视图发起，调用方先等 `whenReady()`
- 从不保留 padding（`fitBounds` 不设 `absolutePadding`），所以 `getCenter()` 就是画布几何中心，会话相机里没有 padding
- `flyTo` 的 `padding`（5B.6 加入，ADR 0037）：MapLibre 的 `flyTo` 收到 `padding` 会把它留在地图上，所以换成只对这一次有效的 `offset`，取去掉四边留白后的区域中心相对画布中心的偏移（`[(左 - 右) / 2, (上 - 下) / 2]`）；没给中心时不加，否则地图会被平移走

**生命周期**：

- 构造即创建地图（`initializing`）；创建时抛错（如不支持 WebGL2 的 `GPUInitializationError`）不往外抛，进入 `failed`，由 `whenReady` 和 `statechange` 表达
- `failed` 有两种（ADR 0026 第 4 条）：引擎失败（创建地图或 `setStyle` 本身抛错）不能恢复，之后的样式变化、`error`、`style.load` 都不再改变状态，只能释放后重新创建视图；样式加载失败在出现新的提交时自动重新加载，`failed → initializing → ready`（暂停意图时为 `paused`）
- 画布尺寸变化时（MapLibre 的 `resize`，容器尺寸变化后由它自己的 `ResizeObserver` 触发）发出 `resize`：相机不变，屏幕上的投影变了，map-vue 据此更新 `projectionRevision`（5B 验收后加入）。漫游时例外：MapLibre 保持缩放会让第一人称的视点退后或前移，发出 `resize` 之前先让漫游按真实的视点重新放相机（[map-three.md](map-three.md)"漫游"的"画布尺寸变了"）
- MapLibre 发出 `idle`（没有动画，请求的瓦片都已加载并画出）且视图处于 `ready` 时发出 `settle`；加载中、暂停时的 `idle` 不算。用于加载耗时的标记（5E.1，见 [perf.md](perf.md)）
- 引擎是否失败不另存标志，由失败原因推出（`failure.kind === 'engine'`）：同一个事实只存一份（5C.0e 去掉了原来的 `#fatal`）
- 失败的原因是数据（ADR 0030）：`view.failure` 只在 `failed` 时有值，引擎失败为 `{ kind: 'engine', cause, error }`（`GPUInitializationError` 时 `cause` 是 `webgl-unavailable`，其余是 `unknown`），样式失败为 `{ kind: 'style', error }`；离开 `failed` 和释放时清空。状态或原因任一变化都发出 `statechange`，监听者收到 `failed` 时已经能读到原因
- `whenReady()` 表示当前这一轮整体加载的结果。创建地图、整体重建、从 `failed` 重新加载各开始一轮，上一轮已经有结果就换一个新的 Promise；本轮的结局都落在同一个 Promise 上：加载完成后进入 `ready`（运行中重建则是完成并追上之后；暂停期间完成加载时进入 `paused`，和以 `active: false` 创建时一样）就成功，失败就以原因结束，释放就以 `AbortError` 结束。激活中止、失败后改用新的提交重试都不结束本轮，同一个 Promise 继续等待。这样恢复显示时触发了重建，等 `whenReady()` 结束后再定位不会遇到 `paused`；重建随后失败，拿到的 Promise 也会失败。从 `failed` 重新加载时，先换 Promise 再发出 `statechange`，监听者拿到的就是这一轮的
- 初始化期间调用 `pause()`，加载完成后进入 `paused`；状态变化发出 `statechange`
- `pause()` 时还在进行的定位动画（`flyTo`、`fitBounds`）直接到终点：按同样的参数、时长 0 再定位一次，在进入 `paused` 之前按 `program` 写回会话（5E.4）。暂停期间地图的移动不写回会话，恢复时按会话的相机同步；不这样做的话，页面被缓存时正在进行的区划定位会停在动画的中途（真实页面上发现）。动画到达终点、被打断（MapLibre 的 `moveend`）后不再补
- 每次激活（首次加载、`resume()`、重建后）都先按容器的实际尺寸调整画布（`map.resize()`），再追赶样式、同步相机、进入 `ready`（5E.4，2026-11-03 扩展到首次加载）：MapLibre 在容器宽高为 0 时用默认的 400×300，尺寸监听要到下一帧才重新量，就绪时立即执行的定位会按错误的尺寸算。两种来源：暂停期间容器离开过文档；地图创建时容器还没显示（`ElDialog` 的内容在显示之前挂载）。后一种的表现是范围弹窗第一次打开时停在 5 级、江苏偏左上（400×300 的中心）：`fitBounds` 按小尺寸算出级别，`flyTo` 记下旧尺寸的中心点，动画途中画布变大，之后每帧仍把目标放到那个点上。创建时容器还没尺寸、就绪时也还没尺寸的情况这里管不到（调整后仍是 400×300），实际上显示只晚一帧，样式加载总比它慢
- 首次激活或恢复显示时，如果追赶样式触发了整体重建，立即中止激活：首次激活停在 `initializing`，恢复显示停在 `paused`，不同步相机，`whenReady()` 不结束。重建完成（`style.load`）后再激活；重建失败则进入 `failed`，不会先进入 `ready` 再失败
- MapLibre 的事件回调都包一层 `try/catch`，错误交给 `onError`，不让异常打断 MapLibre 自己的事件分发
- 状态转换按下面的表执行（5C.0e）

**状态转换**：

| 从 | 可以到 | 什么时候 |
|---|---|---|
| `initializing` | `ready`、`paused`、`failed` | 首次加载完成（以 `active: false` 创建、加载期间暂停时为 `paused`）；加载失败或引擎失败 |
| `ready` | `paused`、`failed` | 暂停；运行中整体重建失败，或重建时 `setStyle` 抛错（引擎失败） |
| `paused` | `ready`、`failed` | 恢复显示；暂停期间的重建失败 |
| `failed`（样式失败） | `initializing`、`ready`、`paused`、`failed` | 开始新的一轮整体加载；报错之后 `style.load` 仍然到达，以它为准；`failed` 是失败原因的更新（换成新的样式失败原因，或升级为引擎失败） |
| `failed`（引擎失败） | — | 只能释放 |

- 任何状态都可以释放（`disposed`），释放不经过这张表，也不再发出 `statechange`
- 状态不变、失败原因也不变时什么也不做；状态不变而失败原因变了也算一次转换：只有样式失败可以换成新的原因或升级为引擎失败，拒绝这种升级会把更严重的引擎失败藏起来
- 任何路径开始新的一轮整体加载（`#rebuild`）时，状态是 `failed` 就先回到 `initializing`（先换 `whenReady()` 的 Promise 再通知）：失败后用新的提交重新加载，以及报错之后加载仍然完成、激活时追赶触发的重建，都是新的一轮。所以正确的实现里 `failed → failed` 走不到，表里的这条许可是第二道防线
- 5C.0e 之后发现的回归（5C.0e 引入）：样式失败后，同一轮里收到新的提交（通知还在微任务里）和 `style.load`，激活时追赶触发重建，`setStyle` 抛错。重建时没有离开 `failed`，`failed(style) → failed(engine)` 被转换表拒绝，引擎失败随之丢失（原来的 `#fatal` 不受转换影响），之后的 `style.load` 又把视图带回 `ready`。修复是上面两条，先写了复现的用例
- 不在表里的转换不执行，报给 `onError`（`MapLibreView 不能从 … 转换到 …`），状态保持不变。调用方都在 MapLibre 的事件处理里，抛错也只会被 `#guard` 接住，所以选择报告。它是第二道防线：上游的判断（如"引擎失败后不再处理 `style.load`"）写错时，状态仍然合法，错误被报告出来
- 表在代码里只有一份（`TRANSITIONS`，3D.1 起放在 `view/view-lifecycle.ts`，和 `deferred` 一起由入口导出，三维视图共用，ADR 0079），测试另写一份作为判断标准，两份一致才说明实现照表执行
- 构造时用 `@mx/utils` 的 `safeReporter` 包装 `onError`：外部的报告器自己抛错时改为打印到控制台，不打断状态转换（之前报告器在 `error` 事件里抛错，加载失败就判定不了，视图一直停在 `initializing`，异常还会冒进 MapLibre 的事件分发）
- `whenReady()` 的 Promise 内部先挂一个空的 `catch`：没人等待时被拒绝不会报"未处理的拒绝"，等待的人照样收到错误
- 释放时取消订阅、`map.remove()`，等待中的 `whenReady` 以 `AbortError` 结束
- 传给 MapLibre 的选项先用 `withoutUndefined` 去掉值为 `undefined` 的键（原因见下文）

**输入、拾取、投影与工具（5B.3，ADR 0034）**：

- `pick(point, options?)` 用 `unproject` 得到经纬度，二维总是 `{ kind: 'hit', surface: 'map' }`，没有高度。`options.hover`（`PickOptions`，ADR 0149）标出每帧都会调的悬停拾取：状态栏指针下的读数、绘制和逐点编辑跟着鼠标的预览传它，点击的落点、测量、坐标定位、点选不传。三维里悬停时不打高斯泼溅（射线拾取每次可能几十毫秒），打到泼溅的地方按后面的模型或地面算；`ToolView`、`MapView`、渲染器的 `pick` 都带这个参数。`options.ground`（ADR 0157）只打地面，跳过模型和泼溅：资源的点/框选用它取框和容差框的四角，二维里没有区别。`project(lngLat)` 用 MapLibre 的 `project`，忽略高度，结果可能在画布之外。两者和定位一样只在 `ready` 时可用
- 订阅 MapLibre 的 `mousedown`、`mousemove`、`mouseup`、`click`、`dblclick`、`mouseout`，转成 `down`、`move`、`up`、`click`、`dblclick`、`leave`，带画布上的点、按键和四个修饰键；地图容器上的 `keydown` 转成 `{ type: 'key', key }`（地图获得焦点时才收到，不影响页面上的输入框）
- 当前工具是临时任务时，切换工具和进入 ready（首次就绪、重建、恢复显示）时把键盘焦点移到画布上（`focus({ preventScroll: true })`）：临时任务多由工具栏、面板上的按钮激活，焦点还在按钮上，Esc 到不了地图（5B 收尾时用户发现拾取开启后按 Esc 没反应）；加载期间开启的临时任务，就绪后补上焦点。常驻模式不移，进入页面时（"移动"）不会抢走焦点
- 只有 `ready` 的视图把输入交给 `session.tool.dispatch`：初始化中、暂停（切到三维）时不转交，二三维切换时只有当前显示的视图在转交。交给工具的是冻结的 `{ kind, pick, project }`
- 当前工具变化时（以及首次激活、恢复显示时）应用它的声明：光标写到画布的 `style.cursor`（没写时清空，交回 MapLibre 的抓手样式）；`gestures` 里写 `false` 的手势关掉。视图记着自己关掉了哪些，切换工具时只恢复这些，页面创建地图时就关掉的手势不会被打开
- 工具的钩子抛错时由 `#guard` 交给 `onError`，不冒进 MapLibre 的事件分发
- 释放时取消鼠标事件的订阅、移除按键监听（释放后的状态挡住了转交，所以测试直接确认 `removeEventListener` 被调用）

**按住修饰键临时拖动（ADR 0056）**：由 `ModifierPan` 负责，和地图一起创建、一起释放。它不认识引擎：视图给出画布容器（在它的捕获阶段截下 `mousedown`）和平移的函数 `pan(from, to)`（客户区坐标）；MapLibre 适配器按 `from - to` 的位移 `panBy`，二三维相同。

- 为什么要自己平移：所装 MapLibre（6.12）的拖动平移只认没按 Ctrl 的左键，左键加 Ctrl 是旋转和俯仰，而且只在按下时判断；打开它的拖动平移也拖不动
- 开始：视图就绪、当前工具声明了 `panModifier`、左键按下时按着这个键，或者按下的是中键（不用按修饰键，ADR 0191；中键还阻止浏览器的自动滚动）。`ModifierPan` 在画布容器的捕获阶段截下这次按下（`stopPropagation`，不阻止默认行为，画布照常获得焦点）：MapLibre 在同一个元素的冒泡阶段监听按下，收不到它，所以不旋转、不俯仰，也不发出 `mousedown` 地图事件，工具不会开始框选
- 拖动：文档上（捕获阶段）的 `mousemove` 按前后两次的位移调用 `panBy(offset, { animate: false }, { cause: 'user' })`，同步到位，相机事件的来源是 `user`；拖动中阻止默认行为，不选中页面上的文字（MapLibre 的拖动也这样）。地图倾斜时 `panBy` 按画面中心换算，离中心远的地方不完全跟手；没有惯性
- 结束：开始拖动的那个键（左键或中键）松开；移动时 `buttons` 里没有这个键（在窗口外松开）；窗口失焦；切换工具、视图暂停（`cancel()`）；当前不再能临时拖动（工具没声明、视图不再就绪）。是否临时拖动只在按下时判断：拖动中松开修饰键继续拖，框选中按下修饰键仍是框选
- 交给工具的输入：最近一次按下是临时拖动时，`up`、`click`、`dblclick` 不交给工具，到下一次按下为止；`move`、`leave` 照常经过工具模型，上下文的 `pointer` 跟着更新
- 光标：拖动中 `grabbing`；按住修饰键、没有别的左键按下（如框选中）时 `grab`；否则是工具声明的光标。修饰键从文档的 `keydown` / `keyup` 和指针事件的 `ctrlKey` / `metaKey` 读出（点/框选不抢焦点，按键只能在文档上监听），窗口失焦时当作松开；光标变了才通知视图，视图就绪时写到画布上
- 监听用一个 `AbortController` 的 `signal` 登记，释放时一起移除；回调里的错误交给视图的 `#guard`

**鼠标的操作方式（ADR 0168）**：视图的选项 `mouseSchemes` 给出二维、三维各用哪种，不给时都是 `maplibre`（MapLibre 自带的）。`cesium` 由 `CesiumDrag` 负责，和地图一起创建、一起释放，和 `ModifierPan` 一样不认识引擎。

- 适配器按当前种类：用 `cesium` 的种类关掉 `dragRotate`（MapLibre 6.12 的右键拖、Ctrl + 左键拖旋转和倾斜，按键不能改），换回 `maplibre` 时只打开自己关掉的。在应用工具（进入 ready、切换工具、漫游结束）和切换种类时应用；漫游接管时不动，漫游只恢复自己关掉的手势
- 截下：视图就绪、当前种类用 `cesium`、漫游没有接管时，`CesiumDrag` 在画布容器的捕获阶段截下右键、中键、Ctrl + 左键的按下（`stopPropagation`，引擎和工具都收不到；中键还阻止浏览器的自动滚动）。当前工具把 Ctrl 用作临时拖动时 Ctrl + 左键让给 `ModifierPan`（`ctrlRotates`），声明了临时拖动（`panModifier`）时中键也让给它（`middleRotates`，ADR 0191：这时三维里没有旋转、倾斜的手势），它登记在 `ModifierPan` 之后
- 拖动：移动超过 3 像素才算（同 MapLibre 的 `clickTolerance`）。右键往下拖放大、往上拖缩小，每 100 像素一级，适配器用 `easeTo({ zoom, around, duration: 0 })`，`around` 是按下的位置换算的经纬度，缩放时它不动；中键、Ctrl + 左键横向每像素 0.8°、往上拖抬起视角每像素 0.5°（同 MapLibre 的右键拖），用 `easeTo({ bearing, pitch, duration: 0 })`，绕视野中心。相机事件的来源都是 `user`；没有惯性
- 结束：松开这个键；移动时 `buttons` 里没有它（在窗口外松开）；窗口失焦；不再按 Cesium 式（换了种类、漫游接管）；切换种类、切换工具、视图暂停（`cancel()`）
- 右键菜单：按 Cesium 式时地图上的 `contextmenu` 都阻止默认行为（MapLibre 的旋转手势开着时也这样），不按时不管

**渲染要素查询（5C.6a-1，ADR 0047 第 4 节）**：

- `queryRendered(area, { sources, withGeometry })`：按加载完成的样式快照找出这些数据源的图层，交给 `queryRenderedFeatures`；整体重建尚未加载完、或没有图层时直接返回空数组，不调用 MapLibre（它对不存在的图层会报错）。就绪后的整体重建期间，视图状态仍是 `ready`，不能只凭这个状态判断图层已经存在
- `area` 是点或矩形（两个对角点，顺序不限），结果从上到下；同一个要素可能出现多次（同一数据源的多个图层、跨瓦片），去重交给调用方
- 几何默认不取：MapLibre 要素的 `geometry` 是读取时才从瓦片坐标换算的，框选估数只要属性；`withGeometry` 时给出渲染用的几何，可能被瓦片切开，只用于排序和距离
- 只在 `ready` 时可用；交给工具的 `ToolView` 和上下文的 `view` 都带它

**这一步没做的**：三维期间的按需追上留到做三维时。

### 数据源的瓦片请求（ADR 0158）

- `SourceActivityTracker`（`view/source-activity.ts`）按数据源统计"这一轮"的瓦片：空闲以后请求第一张瓦片时开始，记请求、到了、失败的张数和开始、结束的时间（同 `performance.now`）。取消的不算请求，全部取消时这一轮不留下；不是这一轮在等的瓦片（重新加载）的结果不算；结束后保留到下一轮开始。读到的快照不可变，没有变化时是同一个对象
- `MapLibreView` 把 `dataloading`（带 `tile` 的是新瓦片，已有瓦片的重新加载不发）、`sourcedata`、`dataabort` 和带 `tile` 的 `error` 交给它，瓦片按 `tile.tileID.key` 区分。MapLibre 6.12 对返回 404 的栅格瓦片不发任何事件，只把瓦片的状态改成 `errored`（矢量瓦片的 404 当作空瓦片，照常发 `data`），没有变化的瓦片（304）也不发、只改成 `loaded`：开始请求时记下瓦片，数据源每有一个事件、地图 `idle` 时看一眼还在等的瓦片（`sweep`），`loaded`、`errored` 算到了，`unloaded` 算取消。不用事件里的 `isSourceLoaded`：一张瓦片失败以后，MapLibre 在下一次开始请求以前一直报 true（`TileManager` 自己先收到 `error`），按它结束会把还在路上的瓦片算成到了
- 数据源移除（包括换地址的先移除再添加）、样式整体重建时忘掉，和数据源错误一样
- `MapView` 的 `sourceActivity`、`onSourceActivityChange` 是可选的；每张瓦片都可能通知一次，map-vue 的上下文一帧最多读一次
- 瓦片键是引擎给的字符串，或瓦片对象本身（三维的瓦片库没有字符串键，ADR 0162）

### 三维模型这一轮的加载（ADR 0162）

- `scene/scene-activity.ts` 的 `SceneActivity`：瓦片集、高斯泼溅读完索引以后、随相机流式加载的这一轮。瓦片集是 `{ kind: 'blocks', ...SourceActivity }`（块数）；高斯泼溅是 `{ kind: 'detail', progress, startedAt, finishedAt }`，库只给当前视角的细节到了多少，没有块数。键同 `SceneStatus`
- 渲染器（`SceneRenderer`）给出 `activity` 和事件 `activitychange`，`MapLibreScene` 原样转出；`MapLibreView` 的 `sceneActivity`、`onSceneActivityChange` 只在显示三维时有内容，切换种类时通知一次。统计怎样做见 [map-three.md](map-three.md)"加载的统计"

### 截图（ADR 0174）

- `MapView` 的两项可选能力，只有 `MapLibreView` 实现，页面经 map-vue 的上下文使用（`whenComplete`、`view.snapshot`）：
  - `whenComplete(signal?)`：等到画面完整。三维先等会话里的模型都有了状态（刚交给会话时视图还没登记它们）、读完索引（`sceneStatus` 没有 `loading`）、这一轮加载完（`sceneActivity` 都有 `finishedAt`），再 `triggerRepaint` 等 MapLibre 的 `idle`，三维再确认一帧（读完索引以后下一帧选瓦片时才开始这一轮，那之前 MapLibre 可能已经空闲）；其间模型又开始了新的一轮就再来一遍。高斯泼溅的统计在第一次选细节之前就报完成，刚加上泼溅时可能早于它画出（`docs/backlog.md`）。MapLibre 的 `idle` 不管 custom layer 里的模型：高斯泼溅还在加载时照样发出，刚加载完的那一帧泼溅也还没画出来（实测）。不在 `ready`、等待中离开 `ready`（`statechange`）、释放（视图自己的 `AbortController`）时以 `AbortError` 结束，`signal` 中止时以它的原因结束；一直有东西在加载时一直等
  - `snapshot({ omitGroups, pixelRatio })`：同步 `redraw()` 一帧、立刻 `drawImage` 到一张新的二维画布，返回 `MapSnapshot`（`image` 和地图的 CSS 尺寸 `width`、`height`）。WebGL 不保留绘图缓冲：这一帧交给合成器以后再读是空的，所以必须在同一个任务里画完就拷；和开 `preserveDrawingBuffer` 截的逐像素相同（实测三种视野差 0 个像素）
- `omitGroups`：按样式模型的 `layerIdsOf` 找到这些分组的图层（不认识的分组抛错），这一帧把各自的不透明度属性（`OPACITY_PROPERTIES`，按图层类型）设成 0、过渡设成 0；截完还原不透明度、再 `redraw()` 一帧（还原的值立即生效，屏幕上不淡入），最后还原过渡。不改 `visibility`：它让数据源重新解析瓦片，选中高亮画在资源的瓦片上，还原以后要等解析完才画得出来（实测下一帧还是空的）。本来隐藏的图层、漫游抬高期间隐藏的二维图层不动
- `pixelRatio`：只在二维生效，临时 `setPixelRatio` 再画，截完还原成页面在 `mapOptions` 里指定的值（没指定时 `null`，跟随设备）、再 `redraw()` 一帧；`setPixelRatio` 会调整画布（清空它）并同步发出移动和 `resize` 事件。三维照屏幕：瓦片集按屏幕误差选精度，像素翻倍会去加载更细的一级。MapLibre 的画布上限（默认 4096）会把像素比收小，以返回的图片尺寸为准
- 还原的每一步出错都只报告（`onError`），不挡住后面的还原，也不盖掉截图本身的错误；最后 `triggerRepaint`。改了不透明度或像素比就在还原后同步再画一帧，下一次合成之前地图已经按原样画好：导出时截图常在 MapLibre 的 requestAnimationFrame 回调之后的微任务里执行，请求的重画赶不上这一次合成（审查发现，2 倍、没有要省略的图层时空一帧）
- 测试：`maplibre-view.test.ts`"截图"（调用的先后、还原、三维不调像素比、等待的结束方式）、`maplibre-view.browser.test.ts`"截图"（真实 MapLibre：不保留缓冲也截得到、省略的分组只在这一帧不画、下一帧照常画出、2 倍的尺寸和范围）、map-vue 的三维契约测试（截下的图里有瓦片集和高斯泼溅）

### 服务器底图的紧凑缓存（ADR 0165 第 3 节）

内网服务器随数据提供的 ArcGIS 切片缓存（第一代紧凑缓存）由浏览器直接读，MapLibre 经自定义协议拿到瓦片。

```ts
// app 的 setupMapRuntime() 里注册一次，协议对整个页面生效，不随地图销毁移除
const reader = createCompactTileReader();
addProtocol(COMPACT_TILE_PROTOCOL, createCompactTileProtocol(reader));

// 数据源：root 是缓存的 Layers/ 目录的绝对地址，以 / 结尾
const source = {
  type: 'raster',
  tiles: [compactTileTemplate(new URL('/basemap/imagery/', location.href).href)],
  tileSize: 256,
  minzoom: 7,
  maxzoom: 18,
  bounds
};

// 探测和缩略图直接用读取器：读到图片才算有，null 是没有这块
const tile = await reader.read('/basemap/imagery/', 10, 849, 415, signal);
```

- 地址模板是 `arcgis-compact://` 加缓存根目录的绝对地址加 `{z}/{x}/{y}`，处理函数去掉协议名、取最后三段作瓦片号，其余是根目录，所以一个处理函数（一个读取器）服务所有缓存
- 文件名：级别目录 `L%02d`，bundle 名 `R%04xC%04x`（小写十六进制，行列取 128 的倍数，至少 4 位，z17 起会有 5 位），都在根目录的 `_alllayers/` 下；槽号按列存，`128 × (x mod 128) + (y mod 128)`。行号自上而下，同 XYZ 的 y，不翻转
- `.bundlx` 整份 GET（照常用浏览器缓存）：要求 200、81952 字节、16 字节头 `03000000 10000000 00400000 05000000`；404 是整块没有，记下来以后不再请求；返回网页、别的长度、别的状态码是读取失败。偏移是 5 字节小端，按乘法拼（超过 32 位，不用位运算）
- 偏移是 0 或小于 65596（bundle 头 60 字节加 16384 × 4 字节的占位区）是空槽，返回 null，不请求 `.bundle`
- 一块瓦片一个 Range：从偏移读到下一个更大的有效偏移之前，最多 256 KiB，`cache: 'no-store'`（Windows 上的 Chromium 对同一文件的 Range 有过磁盘缓存返回全零的故障）；要求 206、`Content-Range` 的起点对。返回 200（Range 被忽略）时立刻取消响应体再报错，否则会下载整个 bundle。记录比读到的长时补读一次缺的部分
- 有效偏移处长度是 0、长度超出文件、`.bundle` 是 404 或 416、数据开头不是 JPEG（`FF D8 FF`）或 PNG（`89 50 4E 47 0D 0A 1A 0A`）：认为文件被替换了，丢掉这个 bundle 的索引，用 `cache: 'no-cache'` 重读索引再试一次，还不对就报读取失败。长度 0 不当空瓦片，否则缓存故障会静默变成缺块
- 索引按地址缓存，同一个地址的瓦片共用一个请求；这个请求不跟任何一块瓦片的 `signal` 走（一块取消不连累别的），有自己的超时（`indexTimeout`，默认 10 秒，索引请求挂住时等它的瓦片仍会结束）；失败的不留。`.bundle` 的 Range 只跟瓦片的 `signal` 走、没有超时，服务器接了连接却不回 Range 时地图到不了 idle，同普通 HTTP 瓦片。缓存有上限（`maxIndexes`，默认 32 个，"整块没有"也算一个），按最近用过的保留，每个索引最多约 256 KB
- 每块瓦片跟着自己的 `signal`：中止时以它的原因（`AbortError`）结束，MapLibre 会吞掉
- 处理函数：读取器给 null 时抛 `status` 为 404 的 `Error` 实例，MapLibre 6.12 对它不发 `error`，改用上一级的瓦片放大，适配器的请求状态把它算作到了（同 HTTP 404）；不能是普通对象，MapLibre 会重新包一层，`status` 就丢了。读取失败抛别的错误，显示为数据源错误。只返回 `{ data }`，不带 `cacheControl`、`expires`，免得 MapLibre 定时重新加载
- 返回的是编码后的 JPEG 或 PNG 字节（`ArrayBuffer`），MapLibre 包成 `image/png` 的 Blob 解码，浏览器按内容认格式，两种都能显示（浏览器测试核对过）
- 从哪里导入：app 从 `@mx/map-core` 的入口导入，只在动态加载的分块里用（`app/map-runtime.ts`、探测）。map-core 没有写 `sideEffects: false`，入口还导出了导入 maplibre-gl 的 `MapLibreView`，入口包里不要直接用这些值，构建产物检查会拦下进了入口包的 maplibre-gl；不另设子路径
- 读取器只认第一代紧凑缓存、每个 bundle 128 × 128；缓存的切法（Web 墨卡托、256 像素、级别号就是 z）是使用方的前提，读取器不检查

### 静态地形瓦片（ADR 0183）

三维的地形：服务器上放好的静态 terrarium 瓦片（墨卡托分块的 PNG，由 `apps/yzt` 的 `pnpm terrain:tiles` 从 DEM 生成），MapLibre 和贴地取高度读同一份。读取器在 `tiles/terrarium-tiles.ts`，注入视图的 `MapTerrain` 在 `maplibre/terrain.ts`（都不导入 maplibre-gl）。2026-12-07 取代了天地图的地形（ADR 0170 第 3 节，代码在这之前的提交里）。

```ts
// app 的 pageTerrain()：按部署配置建一个，注入视图
const terrain = createTileTerrain({ url: new URL('/terrain/jiangsu-alos/tiles.json', location.href).href });
provide(MAP_TERRAIN, terrain); // MapCanvas 交给 MapLibreView 的 terrain；开不开是 terrainEnabled、setTerrainEnabled（ADR 0193）
```

- **数据源**：`{ type: 'raster-dem', url, encoding: 'terrarium' }`，`url` 是 TileJSON 的绝对地址。级别、范围、瓦片地址都写在 TileJSON 里（`tiles`、`minzoom`、`maxzoom`、`bounds`、`tileSize`、`attribution`），MapLibre 自己读；最细一级以上 MapLibre 放大，`bounds` 以外不请求。MapLibre 6.12 不按 TileJSON 的地址解析相对的瓦片地址，所以生成工具把 `tiles` 写成站点上的绝对路径（默认 `/terrain/jiangsu-alos/{z}/{x}/{y}.png`），部署路径变了只要改 TileJSON
- **取一个点的高度**（`heightAt`，贴地用）：第一次用时读 TileJSON（只读一次，失败的下次重读），按 `maxzoom` 那一级的瓦片双线性插值，`bounds` 以外是 0。瓦片地址按 TileJSON 的地址解析（绝对路径、完整地址都行）。像素 i 在瓦片的 i/size 处（左上角对齐，和 MapLibre 读 raster-dem 的方式一致），最右一列、最下一行往外那一格用边上的值。读瓦片用 `fetch` + `createImageBitmap`（不预乘、不转色彩空间：编码在颜色里的高度要原样读回）+ `OffscreenCanvas` 取像素，`decodeTerrarium` 解成米；HTTP 失败抛错。解码后的瓦片缓存 64 块（每块 256 KB），同一块同时有几处要时只读一次；共用的读取不跟着某一个调用方中止，调用方自己的 `signal` 只结束它自己的等待；失败的不缓存
- 测试：单元测试用注入的读取函数核对插值、范围、缓存、失败重读和中止；浏览器测试（`terrain.browser.test.ts`）换掉 `fetch`、在浏览器里生成 PNG，核对 MapLibre 读回的地形高度（`queryTerrainElevation`）和 `heightAt` 都等于数据的高度、最细只请求到 `maxzoom`
- 视图怎样打开地形、贴地怎样用它，见 [map-three.md](map-three.md)"贴地和地形"；瓦片怎样生成、部署见 [industry-space.md](industry-space.md)"地形"和 [deployment.md](../deployment.md)

### 索引的下载

- 加入瓦片集之前，`prepareTileset` 要把外部索引全部读完（ADR 0148），同一层的一起下载。倾斜摄影的外部索引很多：新吴区01、02、03、06 各 1240、1326、1529、1421 个，一共 5516 个、约 200 MB；单独整理一个时同时未完成的请求最多约 1000 个
- Chromium 每个渲染进程最多 2700 个未完成的请求，超出的立即以 `net::ERR_INSUFFICIENT_RESOURCES` 失败（`fetch` 抛 `TypeError`）。以前下载不限并发，几个模型一起加就超了，一个索引失败整个模型记为失败。2026-11-17 对 15.111 复现：用浏览器自带的网络模拟给每个请求加 20 ms 延迟，同时整理这四个，Chromium 156 三个失败，Edge 157 四个都失败（同时未完成最多 2699 个）；不加延迟时这台机器到服务器约 4 ms，请求回得快，堆不到上限。Playwright 的请求拦截（`page.route`）会让请求在浏览器里多挂一会儿，不加延迟也超，不能拿它当证据
- `SceneTilesetSync` 的所有瓦片集共用一个 `createIndexLoader`：同时最多 `MAX_INDEX_DOWNLOADS`（16）个，先到先下。HTTP/1.1 下浏览器对一台服务器只开 6 条连接，名额再多也只是在浏览器里排队。同一份实测（20 ms 延迟、四个一起）：6 个 31.1 秒、16 个 29.1 秒、64 个 28.7 秒，吞吐和单独整理一个时一样（约 190 个/秒）；不加延迟 10.3 秒，不限并发时是 11.1 秒。名额只管整理索引，模型的 glb 由瓦片库自己的队列下载
- 暂时的失败（网络错误、5xx、408、429）等 0.5 秒、2 秒各重试一次（`INDEX_RETRY_DELAYS`），等的时候不占名额；404 和内容错误不重试。状态码只认 `fetchJson` 的 `HttpStatusError`，别的下载函数抛的错误只有 `TypeError` 会重试
- 一个索引最终失败，`prepareTileset` 中止同一次整理里其余的下载（排队的离开队伍、让出名额），整个瓦片集记为失败，行里的"重试"重新整理。撤下、释放时同样中止
- 导航网格（`features/scene-models` 的 `loadNavigation`）直接调用 `prepareTileset`，不经这个下载器：能漫游的模型索引少
- 复现的做法：在服务器上的任意一个索引页面里（同源，不用登录）把 `prepareTileset`、`createIndexLoader` 打包注入，用 CDP 的 `Network.emulateNetworkConditions` 加延迟，对几个模型同时整理，数同时未完成的请求和失败的原因

### app 的地图运行时与开发页

- `app/map-runtime.ts` 的 `setupMapRuntime()` 负责 `setWorkerUrl`、Worker 数量、maplibre-gl 的 CSS 和紧凑缓存的协议（`addProtocol`，ADR 0165），可以重复调用，只在第一次生效。Worker 数量是 `min(4, max(1, ⌊核数 / 2⌋))`（`workerCountFor`，ADR 0041 第 7 节）：Chrome 下 MapLibre 默认只有 1 个，5C.1b 实测 4 个时全选快约 40%，再多主线程更卡；要在第一张地图创建 Worker 池之前设置；路由用 `withMapRuntime(loadPage)` 包装地图页，同时加载运行时、页面和服务器底图的探测结果（ADR 0061、0165）
- 生产产物不含开发页，入口的静态依赖不含 maplibre-gl，由构建产物检查保证；MapLibre 运行时通过动态导入加载，登录页空闲时会预加载（ADR 0061）
- 开发页 `/dev/map`（`pages/dev/map`，只在开发环境）用本地 GeoJSON 验证过：颜色切换、加上和去掉 `minzoom`（去掉时走"删除再添加"，图层仍在描边下面）、高亮的增删和移动（`setGeoJSONSourceData`）、拖动（`user`）、`flyTo` 与 `fitBounds`（`program`）、暂停后模拟三维改相机再恢复（俯角 70° 收到 60° 按 `sync` 写回）。5A.2c 起开发页改用 map-vue（见 [map-vue.md](map-vue.md)"开发页验证"），页面拿不到视图的暂停、恢复和直接写相机，暂停与模拟三维的场景暂时去掉，由 `MapLibreView` 的单元测试覆盖，三维阶段加入框架切换后再回到开发页
- `fitBounds` 带 padding 后，会话相机记的是画布几何中心：右侧留 360px 时偏东 1.35°，与按像素换算的 1.34° 吻合

## MapLibre 6 的实测行为

2026-10-09 核实，前六条来自源码和文档，后两条是在浏览器里验证时发现的，单元测试的假地图都发现不了：

- 容器尺寸用 `ResizeObserver` 监听（防抖 50ms），隐藏后再显示会自动调整，文档里"窗口尺寸变化"的说法过时
- `fitBounds` 的 padding 只用于计算，要保留得设 `absolutePadding`
- 很多样式方法遇到问题时不抛错，而是同步触发 `error` 事件（对不存在的图层操作、添加校验不通过的图层、图层重名），所以适配器把应用命令期间收到的 `error` 也当作失败（ADR 0026）
- 数据源上的事件（包括错误）由 `Style.addSource` 用 `setEventedParent(…, () => ({ sourceId }))` 转发到地图，所以带 `sourceId`；瓦片返回 HTTP 404 时不发 `error`（MapLibre 6.12 源码，5C.1e 核实），后端用 HTTP 200 加 JSON 表示没有瓦片时，才会以解析失败报出来
- 整份样式（创建地图、`setStyle(…, { diff: false })`）通不过校验时，只触发 `error`，不触发 `style.load`；校验通过之后的加载过程中抛出的异常会被 MapLibre 吞掉，既没有 `error` 也没有 `style.load`（ADR 0026"后果"）
- `setLayerZoomRange` 把 `undefined` 当作"不修改"：图层去掉已有的 `minzoom` / `maxzoom` 时，这个方法撤销不了
- `setTransition`、`setLayerProperty` 没有公开方法
- **传给 MapLibre 的选项不能带值为 `undefined` 的键**：MapLibre 用类似 `Object.assign` 的方式合并默认选项，`fitBounds` 收到 `maxZoom: undefined` 时默认值被覆盖，算出 `Invalid LngLat (NaN, NaN)`。适配器用 `withoutUndefined` 过滤后再传；测试改用 `toStrictEqual`（`toEqual` 把"值为 undefined 的键"和"没有这个键"视为相同，所以原来没测出来）
- **MapLibre 的拖动平移在 `document` 上监听 `mousemove`、`mouseup`**（5B.3 验证时发现）：浏览器自动化的拖动操作、直接派发在 `window` 上的鼠标事件都不会让地图移动；在画布上派发、让事件冒泡上去才行。拖动后松手不触发 `click`（拖动距离超过 `clickTolerance`），工具不会把拖地图当成单击
- **交给 MapLibre 的容器元素只能用静态 class**：MapLibre 会给容器加 `maplibregl-map` 等 class，它自己的 CSS 依赖它们；容器上的 class 绑定一变化，Vue 就会重设 `class` 属性把它们冲掉。阶段五写 map-vue 时同样遵守

**地球投影下中心不变的 `flyTo` 会把地图弄坏（6.12.0）：** 路径长度是 `Math.acos(dot(a, b))`（`globeDistanceOfLocationsPixels`），没有截断。中心几乎不变时点积会舍入到 1 以上，`acos` 得到 NaN，路径长度、曲线、时长、缩放依次变成 NaN，`_invViewProjMatrix` 是 null，下一行抛 `Cannot read properties of null (reading '0')`。之后每一帧都抛错，地图不能再用。

- **实测：** 只改缩放来回飞 400 次（一半从 z10 出发，一半从 z13.5）崩 13 次，`acos` 收到大于 1 的值也正好 13 次。按代码，只有当前还在地球投影时（z12 以下）才走这段，记下的前 6 次也都是从 z10 出发，所以从 z12 以下出发约 6.5%，这个比例是推算的。点积舍入和中心的具体数值有关：江苏范围内，同一个中心和自己算点积约 12% 超过 1；中心差 0.1 米时 0.25%，差 0.2 米以上 10 万次里没有。
- **为什么像偶发：** 时长为 0 的 `flyTo` 不走这段计算结果（最后一帧直接用目标缩放），要有动画才坏；是否超过 1 又取决于到达当前中心的浮点路径，所以固定的中心换个状态就不一定崩。`three-scene-renderer.browser.test.ts` 的"缩放穿过 z12"偶尔失败就是这个。
- **规避（`maplibre/globe-fly.ts`）：** 地球投影下目标中心和当前中心差 0.9 米以内，`flyTo` 换成 `easeTo`，`fitBounds` 加 `linear: true`。这时两者的路径相同，都是缩放随时间线性变化；`easeTo` 的默认时长是固定的，没给时长时按 `flyTo` 的公式算。二维不走这段，不换。
- **怎样测：** 路径长度在调用 `flyTo` 时就算好了，下一次调用停掉上一段，所以不用等动画：`vi.spyOn(Math, 'acos')` 扫 1500 个中心，只看 `acos` 收到了什么。没有规避时收到 76 次大于 1 的值。
- 升级 MapLibre 时看上游有没有截断，截断了就去掉 `globe-fly.ts`。

## 导航网格（ADR 0085）

步行漫游用的 2.5D 高度场，迁自旧项目的 `navGrid.js`、`navGridWorker.js` 和 `indoorMap/levels.js`，规则和参数不变；在苏州站的数据上和旧代码逐格比对一致（地板、净空、区域编号和大小）。

- 存储：每格最多 4 层地板，Int16 存高度（2 厘米）和"头顶有遮盖"，Uint8 存净空；按 32 × 32 格分块，空块不占内存。苏州站 3175 × 1075 格，地板格约 116 万
- 区域（`labelRegions`）：身体半径 0.3 米的圆盘覆盖到的格子都有台阶（0.45 米）内的室内地板才能站人，相邻格落差在台阶内就连通；`NavGrid` 的行走碰撞、寻路、出生点都查同一份区域。区域、楼层大小的阈值都按面积（`componentArea`，平方米）比，和格子大小无关
- 扫描模型（LCC2 的碰撞网格，ADR 0156）用 `SCAN_NAV_OPTIONS`：0.1 米的格子、半径 0.15 米、身高 1.2 米、不要求头顶有遮盖（`requireCover: false`，露天的地板也能站，出生点也找露天的）。这样屋顶、展柜顶也成了能站的大块地面，所以建好以后只留一个区域（`keepMainRegion`）：出生点附近 5 米、上下 1 米以内最大的那个；没有出生点、附近只有不到 100 平方米的小块时（扫描的开头常有几块小的，土山墓的出生点就落在一块上）留全图最大的；其余的站不住、不上平面图。墓道的地板只有 0.6～0.8 米宽、墙根是圆角，站点的参数下墓道断成一格一格的；两个调试模型的实测和比较见 ADR 0156 的背景
- 补的地板（`ScanWalkway`，ADR 0172）：扫描采不到的步行表面（玻璃栈道这类）由配准工具沿扫描轨迹算好、写进清单的 `walkways`，拥有者换到局部系交给 `buildScanNavigation`；`walkwayTriangles` 把每段铺成水平宽 `width`、从起点的高度斜到终点高度的矩形，两头各伸出半个宽度，随碰撞网格一起送进 Worker（协议 `buildScan` 的 `extra`），参数和只留一片的规则不变。盖在坑上以后坑底的净空不够，不再是地板；两边的地板在一级台阶以内就连上。龟山汉墓补了两段，留下的区域从 399 ㎡ 到 1876 ㎡
- 坐标系（`navigationFrame`）：瓦片集根节点的局部系，只支持旋转加平移；给出经纬度与局部坐标的互换、局部 y 轴的方位角（平面图按它旋转、保证正北朝上）和地面在局部系里的高度（楼层名用）。泼溅用 `splatNavigationFrame(placement, ground)`：LCC2 的局部系按清单的 `placement` 放（东北天转 `heading`，同渲染器），地面取出生点的地板
- 构建（`buildNavigation`）：主线程按整理后的索引找叶节点（根节点自己的 transform 不算），最多同时下载 4 个、报告进度，ArrayBuffer 转移给 Worker；Worker 解析、构建、算区域，类型化数组转移回来。每次构建一个 `WorkerHost`，结束后释放。中止时下载和 Worker 都停下；一个瓦片下载失败就停下其余的
- 扫描模型的构建（`buildScanNavigation`）：拥有者给出碰撞网格的地址、三角形数、包围盒（读 `.lcc2` 索引）、局部系和补的地板；总数不超过 `SCAN_MAX_TRIANGLES`（200 万）全读，超过的按包围盒离出生点由近到远读到上限（`partial`，网格只覆盖这一片）。下载、中止、Worker 同上，Worker 里读 PLY（`buildScan`）；两个调试模型（约 80 万个三角形、ply 约 20 MB）Node 单线程解析约 0.5 秒、构建加区域约 0.8 秒，开发页的 Worker 里从读索引到着色 1.2～2.3 秒。把两个模型并排摆几份估算更大的：每百万个三角形构建约 0.85 秒、峰值内存约 75 MB（665 万个 6.3 秒、509 MB），上限 200 万约 2 秒、150 MB
- 楼层（`detectLevels`）：高度直方图里成片的地面、高差 2 米以内的并成一组；组里有上下叠着的地面（同一格里两层都能站）时再切开：每个空档算切开以后有多少格在下面一半、正上方是上面一半的地面，取分开得多的（不少于最多的一半）里高差最大的空档，分开的有 20 平方米以上、占切开的两半里小的那一半 20% 以上才切，两半各自再看。每层的范围到与上下层的中点；地下从上往下 -1F、-2F
  - 为什么要切：夹在中间的地面会把上下两层连成一组。龟山汉墓的下层展厅（-2.8）、广场（-0.8）、上层展厅（1.2）原来并成一层，两层展厅在平面图上叠在一起；现在 2F 是广场和上层展厅（1167 ㎡），1F 是下层展厅、玻璃栈道和墓（710 ㎡），切在广场和墓之间（-1.75）。星海广场站（三层）、土山墓、驮篮山1号、东洞山、彭城广场的楼层和原来逐项相同（2026-11-23 用 180 的数据比过）
  - 耗时：同一格的两层地板至少隔一个身高，跨度不到 1 米的组不找；要找时只看有两层以上的格子，横竖各隔一格取一格、计数乘 4（门槛是几十平方米）。星海广场站几乎每格都有两三层，Node 里从约 64 毫秒到约 93 毫秒，泼溅模型 10～60 毫秒
- 平面图（`planRegions`、`renderFloorMap`）：区域按面积从大到小分配调色板里的颜色，跳过同一层其他区域已用的颜色，100 平方米以下和分不到的用中性色；同一区域按自己的高度范围渐变；人站不下的地板灰色。画图时按方位角旋转，第 0 行在最北边。调色板见 [color-and-typography.md](../design/color-and-typography.md) 的"导航网格平面图"
- 耗时（苏州站，23 个叶节点）：Node 单线程解析约 0.1 秒、高度场约 1.8 秒、区域约 3 秒；浏览器里从整理索引到着色完成约 2.5 秒
- 实测页 `/dev/nav-grid`：选清单里的模型（瓦片集和高斯泼溅）构建，按楼层看平面图和图例，叠加预置路线核对坐标系，鼠标处显示经纬度、地板和区域；"步行地图预览"用真实网格模拟走动，预览小地图和完整地图（ADR 0087）

## 第一人称步行（ADR 0086）

迁自旧项目 `FirstPersonRoam.js` 的第一人称部分，规则和参数不变；引擎那一半（键鼠、拾取、相机）在 `maplibre/roam/walk-roamer.ts`（从 map-cesium 的 `scene-walk.ts` 移植，见 [map-three.md](map-three.md)"漫游"）。

- 会话的意图 `WalkRoam`：导航网格、清单的出生点、速度，回到出生点和脱困写成计数（加 1 就做一次）；完整地图打开时 `paused`，在完整地图上双击的瞬移 `teleport: { count, spot }`（ADR 0087）。视图报告 `{ kind: 'walk', phase, notice, notices, player }`，`player`（`WalkPlayer`）是人的局部坐标、地板、偏航、水平视场角和点击移动的落点，进到站内以后每帧变了才报告
- `Walker`：局部系里的位置、楼层、视点高度和朝向。`walk` 每半格（站点 0.1 米）做一次 `moveFloor` 碰撞，被挡时偏转 0、±0.5、±1 弧度顺墙滑；`follow` 沿点击的路径走，穿闸机的直线不做碰撞、地板按比例过渡；`settleEye` 让视点平滑跟随地板，偏差夹在 -0.4～+0.15 米；视点在地板以上 min(1.6, 净空 - 0.2) 米，矮墓道里跟着降低（ADR 0156；0.2 是导出的 `HEAD_CLEARANCE`，配准工具生成路线的眼高时用同一个值，`apps/yzt/tools/lcc2-register/roam-constants.test.ts` 保证两边相等），站点的净空都在 1.8 米以上，视点不变；俯仰限制在 ±80°
- `resolveClick`：深度拾取到的点附近有高度差不多的地板算直接点中，否则在下 0.6 米到上 0.3 米之间找；优先和脚下同一区域；高差超过 0.5 米的小区域不去，点墙根反推出来的、在别的区域的要看得见才去。遮挡由调用方注入的 `VisibilityTest` 判断
- `planMove`：同一区域寻路（最多 150 万节点）后拉直；走不到的同一层、10 米内、中间站不住的不超过 3 米、视点高度看得见就直线穿过，否则闪切
- `unstuckSpot`、`chooseSpawn`：脱困找 30 米内开阔（0.6 米内都能站、区域 100 平方米以上）的地面；出生点依次看相机是否已在站内地下、是否贴近地面对着模型、清单的出生点、模型中心，"最上面一层"按地面高度往下 2 米以内算；不要求遮盖的网格（扫描模型）画布中心、模型中心都落到附近最近的地板上，不往下找
- `headingToYaw`、`yawToHeading`：清单的朝向（正北为 0）和局部系偏航的换算，局部 y 轴的方位角来自 `navigationFrame`

## 第三人称（ADR 0090）

迁自旧项目 `FirstPersonRoam.js` 的第三人称部分和 `RoamAvatar.js` 的步态，参数不变；入口暂不开放（页面上只有第一人称）。人物模型只有 Cesium 画过，随 Cesium 移除（ADR 0153），MapLibre 引擎下换到第三人称时看不到人，以后用 `AnimatedModel` 做（[map-three.md](map-three.md)、`docs/backlog.md`）。

- 会话的 `WalkRoam` 有 `view`（`first` | `third`）和人物模型的绝对地址 `avatar`；步行状态的 `view` 是视图正在用的人称
- `WalkRig`：相机的挂法。第一人称臂长为 0，相机在眼睛上；第三人称绕的点比眼睛高 0.25 米，默认离人 4 米（`zoom` 在 1.5～8 米之间调），沿视线反方向每 0.1 米查一次 `NavGrid.isFree`（四周留 0.25 米），被挡时立即缩短、挡的过去了慢慢放回；切换时沿臂滑出、收回。俯仰第三人称 -75°～25°（`Walker.limitPitch`），切过去时至少俯看 18°（`startPitch`）；人走动时每秒最多转 540° 朝向走的方向；相机离人 0.6～1.4 米之间人淡入淡出（`avatarAlpha`）
- `planMove` 的第五个参数是人称：第三人称走不到的地方一律闪切，不直线滑过去
- `seeThroughAvatar`：拾取点在人身上（离脚下 0.5 米以内、地板以上 0.05～1.9 米）时，从相机顺着视线每 0.05 米找第一个不是空处的地方
- `WalkCycle`：步态的相位按走过的距离推进（1.5 米一个周期），停下后以每秒 1.5 个周期把这一步走完，到两腿交错的时刻（0.25、0.75……）停

## 测试

| 层 | 内容 | 测试方式 |
|---|---|---|
| 会话 | `diffStyle`、`StyleModel`、`CameraModel`、`MapSession` | 纯 TS，jsdom |
| 第三人称 | `WalkRig` 的臂长伸缩与防穿墙、人称切换、转身、调远近，`seeThroughAvatar`，`WalkCycle` | 纯 TS，Node |
| 测量 | `geodesic`（与 WGS84 的已知弧长、矩形面积对比）、`MeasureStore`（单击、双击、`clickCount`、预览点、Esc、退出、删除与清除、两个工具共用） | 纯 TS，Node |
| 索引的下载 | `createIndexLoader`（名额、先到先下、排队时中止、哪些失败重试、等重试时中止）、`fetchJson`；`SceneTilesetSync` 同时加四个各带 300 个外部索引的瓦片集，假的下载超过 500 个同时进行就失败（按比例模拟浏览器的上限）；`prepareTileset` 一个失败时中止其余的下载 | 纯 TS，Node（重试用假定时器） |
| `applyStyleCommand` | 一条命令对应一次地图方法调用 | 假对象，jsdom |
| `MapLibreView` | 生命周期、样式修订的跟踪、暂停恢复、出错重建、相机读写；状态转换的穷举短序列 | 注入 `createMap` 换成假地图，jsdom |
| `MapLibreView`（`maplibre-view.browser.test.ts`） | 真实的 MapLibre（ADR 0040）：首次加载与俯角收敛后按 `sync` 写回、增量提交后画出要素且不整体重建、规范以外的图层属性触发整体重建、不合法的图层进入 `failed(style)` 后自动恢复、拾取与投影、画布尺寸变化；样式图片在首次加载、只改图片（换像素、换格式、去掉）、整体重建后都在，没有缺图；声明了 Ctrl 的工具按住 Ctrl 拖动是平移、不旋转，右键拖动照常旋转（对照："移动"里按住 Ctrl 拖动是 MapLibre 的旋转） | Chromium 无界面版，软件渲染 |
| `ModifierPan` | 截下按下、交出指针移动、结束的各种情况、吞掉的输入、光标的切换与通知、失焦、释放后不再监听 | 真实的 DOM 事件，jsdom |
| 紧凑缓存的读取器（`arcgis-compact.test.ts`） | 文件名与按列存的槽号（含 5 位十六进制）、5 字节偏移、空槽不请求 `.bundle`、`.bundlx` 404 记下、返回网页和 500 报错、200 代替 206 时取消响应体、`Content-Range` 起点、补读（同样 `no-store`）、长度 0 和不是图片时重读索引再报错、文件被替换后读到新的、同一块的几块瓦片共用一次重读、共用的索引请求与一块瓦片的取消、索引超时（fetch 挂住、响应体挂住）、LRU、取消 | 测试里临时拼 bundle，注入 fetch 返回 `Response`，Node |
| 协议（`compact-protocol.test.ts`） | 地址模板往返、404 是带 `status` 的 `Error`、只返回 `ArrayBuffer`、读取失败和地址不对不当作 404、和 `AddProtocolAction` 的类型兼容 | 假读取器，Node |
| 协议（`compact-protocol.browser.test.ts`） | 真实的 MapLibre：JPEG、PNG 瓦片都画出来，缺的瓦片改用上一级的瓦片放大、不发 `error`，上一级也缺时只有背景 | Chromium 无界面版，读画布像素 |
| 真实 MapLibre | 渲染、Worker、事件、尺寸监听、中心点 | 开发页 `/dev/map`，浏览器 |

- 工具模型的输入事件（5D.3）：先发出 `input` 再交给当前工具、按键也发出；监听者抛错时工具照样收到输入，错误抛给调用方。改坏 2 处（不发出、去掉 `try/finally`），连同默认关掉版权控件 1 处，全部由断言发现
- 临时拖动（ADR 0056）：假地图像 MapLibre 一样在画布容器的冒泡阶段收到 DOM 的按下再发出地图事件（`press`），并实现 `panBy`；改坏 10 处（不截下、位移方向、不记别的左键、不吞输入、光标没变也通知、不看 `buttons`、失焦不清按键、切换工具不结束、没就绪也拖动，以及浏览器里不截下时真实的 MapLibre 会旋转），全部由断言发现
- 不用 `vi.mock('maplibre-gl')`：适配器依赖的是 `MapLike`，测试注入实现它的假地图 `FakeMap`。假地图的相机方法立即到位并同步触发 `move`、合并 `eventData`，俯角上限 60 和缩放上限（创建时取选项的 `maxZoom`，没有时 22）用来模拟 MapLibre 的收敛（创建时同样收敛，调低上限时发出不带 `eventData` 的移动）
- 假地图的 `on` 要和 `MapLike` 一样写出三个重载（回调参数在 `strictFunctionTypes` 下按逆变检查），实现签名的回调参数用 `never`
- "释放时取消会话订阅"在行为上测不出来（释放后的状态检查挡住了晚到的通知），用 `vi.spyOn(StyleModel.prototype, 'on')` 换掉返回的取消函数来确认
- 等待 Promise 结束的断言和一个立即完成的 Promise 赛跑，避免实现出错时测试以超时失败
- 索引的下载（2026-11-17）：同时加四个瓦片集、一个失败时中止其余下载这两条先在旧代码上失败（1 个就绪 3 个失败；其余下载没中止），和对 15.111 的实测一致。改坏 9 处（名额不交给排队的、不限名额、都不重试、5xx 不重试、404 也重试、等重试时和排队时不理中止、失败时不中止其余的、瓦片集不共用下载器），全部由断言发现。起初"404 也重试"以超时失败，"等重试时不理中止"没被发现（延迟过后拿名额时才发现中止，只是晚了 0.5 秒）：改成和必然更晚结束的等待赛跑，等重试时中止要不推进时间就结束
- 状态转换用穷举短序列测试（5C.0e）：8 种事件（`style.load`、加载错误、提交、提交被拒绝而整体重建、暂停、恢复、引擎坏掉即之后的 `setStyle` 抛错、释放），两种创建方式（显示、暂停）下长度为 4 的全部 8192 个序列，每一步之后检查：状态与失败原因一致、引擎失败后不离开 `failed`、`failed` 时 `whenReady()` 已以失败结束、每次 `statechange` 都在测试自己的转换表里、释放后状态是 `disposed` 且不再操作地图、没有报告非法转换。只检查长度 4 就够：较短的序列都是某个长度 4 序列的前缀，每一步之后都检查过。还断言走到过的转换正好是表里的 10 条加上加载中、就绪时的引擎失败，证明事件足够强（暂停期间的引擎失败要 6 步，不在其中）。约 1.6 秒
- 序列逐个执行，每一步之后走完 6 轮微任务（会话通知、加载失败后排进微任务的重新加载）；Promise 是否已结束用"已结束的 Promise 的回调先于后登记的微任务执行"来判断，不用定时器
- 同一轮里交错的事件（5C.0e 之后补上）：上面的测试每一步之后都走完微任务，提交和 `style.load` 永远落不到同一轮里，所以漏掉了上面的回归。另一组把"走完微任务"也当作一个事件：先用 8 段前缀把视图带到不同的起点（加载中、就绪、暂停、运行中重建、首次加载失败、重建失败、引擎失败、失败后重新加载），两种创建方式下从每个起点穷举长度 3 的后缀，共 11664 个序列，约 2.6 秒。同步的不变量每一步都查，`whenReady()` 只在走完微任务之后查。它在修复前的代码上找到了更短的路径：首次加载失败 → 被拒绝的提交（通知还在排队）→ 加载完成，状态停在 `failed`，`whenReady()` 却已经是新一轮、还没有结果
- 这一组的两条穷举用例设了 20 秒的超时（2026-10-16）：等待都只经过微任务、不会挂起，耗时只由序列数决定，而默认的 5 秒是用来发现挂起的。`pnpm test` 全量并行时 CPU 被其他 Worker 和浏览器测试占满，实测 3.4～5.4 秒，偶尔超过 5 秒（加了临时拖动后每个视图多 6 个 DOM 监听，更慢了一些）。考虑过减少每个序列的开销：新建会话、假地图、视图再释放约占四分之三，其中 jsdom 的元素、监听和 `DOMException` 约占四成，但每个序列都必须从新的视图开始，把这部分全省掉整条用例也只快约三成，不够留出余量。改坏验证：超时临时改成 1 秒，两条都以超时失败；改坏 2 处（样式失败时不让 `whenReady()` 失败、重新加载时不离开 `failed`），仍由断言在 2 秒左右发现
- 写交错测试时踩的坑：每一步之后起初写的是 `await check(...)`，`check` 里一个 `await` 都没走到，`await` 它本身也会让出微任务，排着的会话通知在这里执行，同一轮根本交错不起来，测试在修复前的代码上照样通过。改坏验证才暴露出来：检查改成同步，只有需要判断 Promise 的检查在走完微任务之后 `await`
- 失败原因的更新与重建时离开 `failed`（5C.0e 之后的修复）：两处都改回、只改回"重建时离开 `failed`"，都由复现用例和交错测试发现；只改回"转换表允许失败原因更新"没被发现，因为正确的实现里走不到（第二道防线）
- 状态转换（5C.0e）改坏 17 处，12 处由断言发现，大多是穷举测试抓到的（报错直接给出出问题的序列，如 `load → reject → error → commit`）。没发现的 5 处都是正确的代码走不到的：拿掉转换表的检查、转换表不看引擎失败、表里多一条走不到的转换（转换表是第二道防线，正确的实现从不尝试非法转换）；样式变化、重新加载时不看引擎失败（引擎失败后地图样式一直停在"加载中"，这两处的前提不可能成立）
- `MapLibreView` 逐一改坏 18 处均被发现；ADR 0026 的修复又改坏 17 处、相机同步改坏 7 处，全部由断言发现。其中"引擎失败后仍处理 `error`"起初没被发现：样式变化入口的检查已经挡住了重新加载，唯一可见的影响是 `whenReady()` 的原因被后来的错误替换，补上了这个断言。之后修复样式恢复的 3 个边界（失败时已有新版本、报错后仍加载完成、激活中追赶失败）又改坏 10 处，"已加载后收到 `error` 也当作加载失败"起初没被发现（原用例只检查了没有重建），补上了"仍是 `ready`、之后照常增量同步"的断言。`whenReady()` 改为按一轮整体加载结束之后又改坏 9 处，全部发现
- 测量（5B.4）：椭球面计算改坏 6 处、`MeasureStore` 改坏 26 处、`clickCount` 1 处，起初有 3 处没被发现，都是测试数据区分不了：面积的经纬度顺序（赤道上的正方形对调后面积不变，改用江苏纬度上长宽不等的矩形）、换工具时继续原来的那条（补断言第二条只有测面工具的点）、加点时不清预览点（补"移动后单击"的场景）。补上后全部由断言发现
- 删除 `intentRevision`（5C.0b，ADR 0039）后，相机按 `sync`、`program` 写回的断言改为检查变化事件的 `cause`：激活时按 `program` 写回、程序定位的原因被当成 `sync`，改坏这 2 处均被发现
- 真实 MapLibre 上的结论（5C.1a 浏览器测试）：增量添加不合法的图层时 MapLibre 只发 `error`、不抛错，整体重建时整份样式校验失败、不再有 `style.load`，ADR 0026 的这两个假设从此有自动化的验证；style-spec 的 diff 直接跳过 `metadata`，`setLayerProperty` 只在图层带样式规范以外的属性时产生，所以合法的分组不会产生不支持的命令，整体重建只在命令被拒绝时发生；MapLibre 整体加载时不校验未知的图层属性（带 `custom-flag` 的图层照常加载）
- 浏览器用例改坏 7 处（加载失败不进入 `failed`、增量添加后仍整体重建、激活时按 `program` 写回、不转发 `resize`、拾取时经纬度写反、整体重建时让 MapLibre 自己 diff、`fitBounds` 不避开悬浮元素），全部发现；其中两处是等待和超时赛跑失败的，报错写明没等到什么
- 数据源错误（5C.1e）改坏 10 处（不分出带 `sourceId` 的错误、每次都覆盖、移除数据源时不清、重建时不清、释放时不清、不发变化事件；map-vue 不订阅、挂上时不取初值、卸下时不清空、卸下时不取消订阅），全部由断言发现。浏览器用例用 `data:` 地址放一段不是 JSON 的内容，不发网络请求就能让真实的 MapLibre 报出带 `sourceId` 的错误；适配器读错字段时它和超时赛跑失败，报错写明没等到数据源错误
- 假地图的 `rejectOn` 模拟"只发 `error` 不抛错"，`failOn` 模拟抛错，`sourceErrorOn` 模拟生效但同步报出数据源错误；整体加载的结果由测试手动触发 `style.load` 或 `error`
- 紧凑缓存（ADR 0165）：测试用的 bundle 由 `testing/compact-fixture.ts` 另写一遍槽号和文件名，不用被测的 `compactTileLocation`，按行存时单元测试和浏览器测试都失败。读取器改坏 23 处（按行存、十六进制大写、偏移用位运算、空槽仍请求、404 不记下、200 不取消响应体、不检查 206、不检查 `Content-Range` 起点、长度 0 当空、不补读、不重试、不检查魔数、`.bundle` 照常缓存、重读不确认、没有超时、失败的索引留着、没有上限、命中不更新顺序、不跟瓦片的 `signal`、共用的索引请求跟着第一块瓦片的 `signal`、补读照常缓存、索引的计时器在读响应体以前清掉、重读时不看是不是别的瓦片刚换的索引），协议改坏 4 处（普通对象的 404、空数据代替 404、返回缓存头、不传 `signal`），全部由断言发现；"不检查 206"起初没被发现（后面的 `Content-Range` 检查也会拦下），把断言收紧到报错原因；最后三处是复核时补的用例
- 开发页 `/dev/map` 的"提交不合法的图层"和"重新创建视图"在真实的 MapLibre 上验证了两条路径：运行中 `addLayer` 被拒绝 → 整体重建 → 整份样式校验失败 → `failed` → 去掉后自动恢复；用不合法的快照重新创建视图 → 首次加载失败 → 去掉后自动恢复；提交不合法的图层后、重建的那一帧到来之前提交修正 → 旧快照校验失败时直接改用最新快照加载，页面上始终没有出现 `failed`

评估过但没做：开发环境下提交样式时用 `validateStyleMin` 校验。152 个图层校验一次约 14.8 ms，高频更新（测量的橡皮筋每秒 60 次）下即使只在开发环境也会明显拖慢；它的报错位置（如 `layers[150].paint.line-width`）与 MapLibre 6 的 `error` 事件一致，后者已经通过 `onError` 上报。

## 地图资源的加载策略（2026-10-09 讨论确定原则，阶段五实测后写 ADR）

现状：没有预加载。进入地图路由时 `withMapRuntime` 动态导入 maplibre-gl（约 1 MB，gzip 约 278 KB）和 CSS，创建地图时再下载 Worker 脚本（510 KB）；Cesium（旧项目打包后约 4 MB，另有静态资源）还没迁移，按依赖规则只能由 map-vue 动态导入。登录成功后 `await router.replace(角色首页)` 要等页面分块下载并执行完才跳转，所以点完登录会卡一下（参考项目 zhiHuiJiangSu_web 的提交 75402ca 遇到同样的问题，在登录页空闲时 `import()` 主界面来预热）。

原则：

1. **不绑定默认模式**：客户可能要求默认进入三维，或者按配置动态决定。app 里用一个解析函数回答"进入地图时先用哪个框架"，依据可以是部署配置、后端或用户级配置、上次使用的框架；加载和预加载都以它为准。默认框架要登录后才知道时，登录页按"上次使用的框架"或部署默认值预测，猜错只多一次下载
2. **运行时按框架组织**：二维的 `setupMapRuntime`、以后三维的 Cesium 运行时（含 `CESIUM_BASE_URL`）各是一个加载函数，由 app 注入给 map-vue（包不能导入 app）。进入地图时只阻塞加载默认框架，另一个按访问路径在后台加载。路由上写死 MapLibre 的 `withMapRuntime` 到阶段五可能被这种注入方式取代
3. **默认三维时二维仍要加载但不阻塞**：ADR 0020 第 7 条，三维期间二维暂时仍充当查询后端，二维视图以 `active: false` 创建；三维点选改用瓦片数据服务后，二维可以推迟到第一次需要时再创建
4. **预加载**：登录页空闲时预加载预测出的默认框架的运行时和地图页代码。`requestIdleCallback` 加超时，Safari 不支持它（MDN 数据：只在预览版里，需要开启开关），用 `setTimeout` 兜底；`navigator.connection` 的 `saveData` 为真或网络为 2G 时跳过（只有 Chromium 内核支持，其他浏览器按正常网络处理）。另一个框架按访问路径加载：鼠标悬停到切换按钮时开始加载，或地图页空闲后、用户用过这个框架时再加载
5. **二维的 Worker 池**：MapLibre 6 的 `prewarm()` 可以提前启动 Worker 池（随之下载 Worker 脚本），但会一直保留到 `clearPrewarmedResources()`，实测收益后再决定
6. **默认三维时的静态资源**：Cesium 的 Worker、Assets 等在运行时从 `CESIUM_BASE_URL` 加载，预加载 JS 模块不会顺带下载它们，做三维时再看是否单独预取
7. **缓存比预加载更重要**：产物文件名带 hash，部署时给 `/assets/*` 设置长期缓存（`immutable`），`index.html` 不缓存，并开启压缩；预加载真正起作用的是第一次访问和每次部署后的第一次访问（阶段七）
8. **用数据决定**：阶段五给"点击登录 → 地图第一次加载完成"打性能标记，在禁用缓存、限速的条件下对比有无预加载，再写 ADR

决定见 [ADR 0061](../adr/0061-map-resource-loading.md)（2026-10-16，实测后）：进入地图时同时加载运行时和地图页分块，都到了再预热 Worker 池；登录页空闲时用同一个加载函数预加载，只在省流量模式时跳过（修正第 4 条）；默认框架当时由 `app/map-framework.ts` 的 `defaultMapFramework()` 回答、固定是二维，map-vue 的运行时注入留到三维阶段（第 2 条）；求交库不按需加载。三维改由同一个 MapLibre 视图担任以后（ADR 0147、0153），`app/map-framework.ts` 只有一个运行时（`loadMapRuntime()`），第 2、3、6 条里另一个框架的运行时和 Cesium 的静态资源不再有对象；三维模块在二维稳定后预加载（ADR 0091 的做法，[perf.md](perf.md)"切到三维"）。字体的加载时机另见 [ADR 0062](../adr/0062-font-loading-not-deferred.md)（不推迟）。

实测（5E.1、5E.2）：标记、实测脚本和数据见 [perf.md](perf.md)。第 8 条的"禁用缓存"实测时改为每次用新的浏览器上下文（缓存为空、照常工作）：禁用缓存时 MapLibre 的每个 Worker 都会重新下载一次 Worker 脚本，真实的第一次访问不会这样。

5E 开始时的产物（2026-10-16，`pnpm build`）：

| 文件 | 大小 | gzip | 什么时候下载 |
|---|---|---|---|
| maplibre-gl | 1,024 KB | 277 KB | 进入地图路由时 |
| 地图页分块（其中求交库约 66 KB） | 497 KB | 159 KB | 进入地图路由时，在 maplibre-gl 之后 |
| maplibre-gl 的 Worker | 511 KB | 构建不统计 | 创建地图时 |
| 省界（默认显示） | 475 KB | 147 KB | 加入样式时，在 Worker 里 |
| 市界、县界 | 1,476 KB、204 KB | 455 KB、63 KB | 打开这一级边界或选中区划时 |
| 地图的 CSS | 83 KB、39 KB | 11 KB、7 KB | 进入地图路由时 |
| 普惠体（`public/fonts`，不入库） | 两个字重各约 5.2 MB | 已压缩 | Regular 在登录页，SemiBold 在登录后 |

## 还没做的

有了使用方再做，还要做的登记在 [backlog](../backlog.md)，下表是当时的记录：

| 内容 | 时机 |
|---|---|
| map-vue 的运行时注入（按框架组织的运行时由 app 注入；`provideMap`、`<MapCanvas>`、`useMap()` 已在 5A.2 完成，见 [map-vue.md](map-vue.md)） | 三维阶段，有了第二个框架时（5E 开始时决定） |
| 业务图层、底图、边界等拥有者（Manager），从自己的状态推导分组 | 阶段五、六，迁移现状底图和业务图层时 |
| 框选的批量高亮：按 `guid` 过滤的图层还是 feature-state（选中的单个要素用完整几何的 GeoJSON 分组，ADR 0047） | 5C.6b |
| Cesium 镜像与相机同步、三维样式的支持清单 | 做三维时（`packages/map-cesium`） |
| 瓦片数据服务（基于 `@mx/utils` 的 Worker 通信层；第一个真实使用方是导航网格，ADR 0085） | 接入 MVT 时 |

## 待定问题

- 图例统计的主线程耗时：已定（5C.4 实测后决定，ADR 0043），不做统计：旧项目统计只为发现表外编码，已由 ADR 0041 的静态规则代替；实测全省 18.9 万个要素 327～563 ms、z13 只要几毫秒，以后要"只看当前视野的地类"时按这组数字选做法
- 高亮用 feature-state 还是按要素 ID 过滤的图层：做高亮时实测（ADR 0022）
- 三维样式的支持清单（ADR 0024）：不再需要，三维和二维是同一个 MapLibre 视图，照常画全部样式（ADR 0147、0153）
- 瓦片是否因用户或权限而不同：2026-10-09 实测瓦片不校验 token，带不带 token 内容相同（[docs/archive/migration.md](../archive/migration.md)"现状底图：接口实测"）；以后会不会按权限过滤仍要向后端确认，再决定缓存键是否包含权限范围（ADR 0025）

已确定：map-core 放在 `packages/map-core`（ADR 0018）；MapLibre 用 6.x（ADR 0019）；地图会话状态是唯一真相源（ADR 0020）；Worker 策略（ADR 0021）；样式模型与会话提交（ADR 0022）；资源释放、事件与运行时装配（ADR 0023）；视图接口（ADR 0024）；Worker 通信契约与瓦片数据服务（ADR 0025）；迁移基线 `836f03b` 已记入 [docs/archive/migration.md](../archive/migration.md)。

---

# 附录：旧代码分析

阶段四开始前整理，内容来自阅读旧项目代码（yzt `master-demo` 836f03b）和讨论，文中的数字都引自旧代码的注释，本项目还没有实测。范围：二维在 `src/components/CommonMap`，三维在 `src/views/current-map-new/cesium`。

## 值得保留的设计

| 旧代码 | 模式 | 迁移时的处理 |
|---|---|---|
| `IMapEngine` + `MapboxEngine` | 接口 + 适配器 | 旧的"接口"是普通类，每个方法在运行时抛 `notImplemented`；改成 TS 的 `interface` + `implements`，少实现一个方法编译时就报错。不再提供取原生地图实例的通用出口，适配器按需提供只读方法（ADR 0024；问题见下文"引擎抽象被绕过"） |
| `createMapEngine` 的注册表 | 工厂 | 不再需要：Cesium 是会话状态的读者，不实现二维的引擎接口（ADR 0020）。map-vue 仍然只用动态 `import()` 加载 map-cesium |
| `MapService` 聚合十几个 Manager | 外观 | 保留 |
| `selection/` 拆成 QueryService、Manager、Highlight、Presenter、InteractionController | 职责分离 | 旧代码里拆得最好的部分，作为其他模块的样板 |
| `MvtTileWorkerPool` + `mvtTileWorker` + `tileRenderer` | 对象池 + 调度 | 算法移到引擎无关的瓦片数据服务（map-core），通信改用 `@mx/utils` 的有类型通信层，池归实例所有（ADR 0021），见下文"Worker 与缓存" |
| Worker 的鉴权头由主线程每次请求时算好传入 | — | Worker 里没有 localStorage；每次现算也避免了 token 刷新后 Worker 拿着旧 token。新代码里由使用方传入取鉴权头的函数 |

## 要改进的地方

1. **Manager 之间互相找**：`MapService` 构造各 Manager 时传入 `getFeatureStateTargets: () => this.business?.getDltbHighlightTargets?.() || []`，注释写着"业务图层 Manager 稍后创建，这里惰性取用"。`?.` 掩盖的是创建顺序的依赖。改为：Manager 之间不直接调用，一方发出有类型的事件；或者把共同依赖的数据抽成单独的对象，构造时显式传入
2. **交互互相询问**：多处传入 `isInteractionBlocked: () => this.measure.shouldBlockInteractions()`。测距、测面、绘制、点选、框选抢同一套鼠标事件，靠互相询问来避让。改为状态模式：交互管理器保证同一时间只有一个激活的工具，切换时旧工具 `deactivate()`、新工具 `activate()`
3. **逐个记着解绑**：`this.boundMapClick = e => ...` 等一串"稳定引用便于解绑"，每加一个监听都要记得在 `destroy` 里解绑。改为注册时就登记释放动作（`DisposableStack` 或 `AbortController`），销毁时一次释放
4. **全局事件总线**：`src/libs/bus.js` 的 `mitt()` 实例，事件名是字符串，没有类型。改为每个对象自己的有类型事件，回调参数的类型由事件表推断
5. **职责和分层**：`PopupManager` 1875 行，要拆；`MapService` 直接导入 `ElMessage`、接口和鉴权服务，违反包的规则，改由使用方传入
6. **引擎抽象被绕过**：`IMapEngine` 照着 Mapbox 的 API 一比一转发（`addLayer(spec)`、`setFilter(expr)`）；`MapboxEngine` 比接口多出 16 个方法（`setPaintProperty`、`setFeatureState`、`addImage`、`project` 等），业务照样调用；引擎之外有 12 处 `getNativeMap()`，测距测面、绘制、区划边界、点选交互都直接拿原生地图；`window.map` 是全局变量
7. **通信渠道太多**：构造时传入的回调、mitt 全局总线、`landuseStyleManager` / `layerSymbolStyleManager` 两个全局单例自带的 `on/off`、`window` 自定义事件 `LAYER_ORDER_CHANGE_EVENT`、`getProps()` 按需读取 Vue 的 props。另有 4 个开关（`enableManagedLayers`、`enableUnifiedFeatureSelection`、`enableAiResults`、`showToolbar`）分出新旧两套点选路径。页面调用地图能力要经过 `CommonMap → MapContainer → MapService` 三层 `defineExpose` 转发 20 多个方法
8. **资源释放靠人记**：
   - `MapService.destroy()` 手写十几个对象的销毁顺序；`init()` 由 `onMounted` 调用但不等待，每个 `await` 之后都要检查 `destroyed`
   - 归属不清导致过崩溃：`GeometryDrawManager` 的注释记录，路由切换时子组件先 `map.remove()`，父页面后销毁绘制管理器，此时 `map.style` 已是 undefined，当时补了一个判断绕过。按后进先出释放（`DisposableStack`）能从结构上避免
   - `MapboxEngine.destroy` 用 `splice(0)` 丢掉 `whenReady` 的 resolver，等待中的 Promise 永远不结束，调用方分不清"还在加载"和"已销毁"。新代码在销毁时让等待者以 `AbortError` 结束，与项目里取消请求的做法一致
   - Worker 池的状态是模块变量，不属于任何实例；消息靠 `type` 字符串区分，没有类型

## 二维与三维的关系

旧注释写着"接入 Cesium 只需新增一个实现 `IMapEngine` 的引擎"，但实际的 `CesiumEngine` 没有实现它，而是另一套接口（`mount`、`setActive`、`getCameraState` / `setCameraState`、拾取）。二三维的协作方式（`useEngineSwitch.js` 的说明是"二维是唯一真相源，三维是它的一面镜子"）：

- 二维地图一直存活；切到三维时只淡出它的画布
- `CesiumStyleMirror` 监听 `styledata`，把二维样式整体照搬到 Cesium：栅格图层变成影像层，矢量图层在前端栅格化，GeoJSON 变成实体。图层勾选、透明度、排序、图例调色、区划裁剪因此不用在三维里再写一遍
- 相机用统一换算后的 `CameraState` 双向同步，带回声抑制
- 三维里点选、框选得到的经纬度交回二维的选择流程，详情面板、候选列表等共用一套
- 三维期间还替换了 `map.setLayoutProperty`，拦截标注图层的显隐（猴子补丁）

所以旧系统真正的抽象边界是 **MapLibre 的样式文档**，不是"引擎"。

新结构（ADR 0020）保留"功能只写一次"，但真相源从活着的二维地图换成 map-core 持有的地图会话状态，两个框架都是它的读者。旧做法在新结构里的位置：

| 旧做法 | 新结构 |
|---|---|
| 三维监听 `styledata`，取整份样式对比 | 会话状态发出细粒度的事件，三维直接订阅 |
| 替换 `map.setLayoutProperty` 压住二维标注 | 二维适配器的视图覆盖，会话状态不变 |
| 测量时把透明的二维画布叠在三维上 | 工具接收统一的指针事件，由当前框架提供 |
| 三维点选先对齐二维相机再查询 | 查询接口，两个框架各有实现；三维先沿用旧做法，以后改用瓦片数据服务（ADR 0021） |
| 手写的表达式求值器 | `@maplibre/maplibre-gl-style-spec` |

## 设计模式的落点

| 模式 | 用在哪 | 现状 |
|---|---|---|
| 适配器 | MapLibre 适配器：唯一写二维地图的地方 | 已实现（`MapLibreView`） |
| 外观 | 对外提供的地图服务 | `MapSession` 组合样式与相机；对页面的外观在 map-vue |
| 观察者 | 地图会话状态的有类型事件：二维适配器、Cesium 镜像、map-vue 都是订阅者 | 已实现（nanoevents） |
| 命令 | 样式变化表示成命令列表，由适配器逐条应用；绘制需要撤销、重做时 | 样式命令已实现（`StyleCommand`） |
| 工厂 / 注册表 | 按图层类型（MVT、GeoJSON、WMTS 等）创建图层实现；不需要引擎工厂 | 迁移业务图层时 |
| 策略 | 地类分类配色、符号化、测距与测面 | 迁移业务图层、测量时 |
| 状态 | 交互工具（浏览、测距、测面、绘制、点选、框选）；视图的生命周期 | 视图的生命周期已实现，交互工具以后 |
| 对象池 | Worker 池，归实例所有、可释放（ADR 0021） | 通信层已实现，池以后 |

## 候选库

同一类问题只保留一个库（AGENTS.md"依赖"），引入前再确认版本和许可。

| 用途 | 候选 | 说明 |
|---|---|---|
| 几何计算 | turf v7 | 按需安装单个包（如 `@turf/bbox`），不用 `@turf/turf` 全家桶，旧代码两种写法混用。GeoJSON 类型来自 `@types/geojson`。测量距离和面积不用 turf 的球面算法（ADR 0024）。已用：`@turf/boolean-point-in-polygon`（所在区划，ADR 0037）、`@turf/bbox`（选中要素的外包范围，ADR 0047） |
| 椭球面测量 | geographiclib-geodesic | 已定（ADR 0035）：测量方式 `geodesic` 的距离和面积按椭球面计算 |
| 样式对比与表达式求值 | `@maplibre/maplibre-gl-style-spec` | 已定（ADR 0019、0022）：版本与 maplibre-gl 依赖的保持一致（6.12.0 对应 26.4.4） |
| 事件 | nanoevents | 已定（ADR 0023）：`on` 返回取消订阅的函数，登记进释放栈 |
| 资源释放的运行时 | core-js（`es/symbol/dispose`、`es/disposable-stack`） | 已定（ADR 0023）：在 `app/main.ts` 全局引入，gzip 约 7.6 KB |
| 坐标转换 | proj4 | CGCS2000 经纬度（EPSG:4490）在 Web 地图上可以近似当作 WGS84 使用；后端给 3 度带高斯投影坐标时用它转换 |
| 样式类型 | maplibre-gl 自带 | `LayerSpecification`、`SourceSpecification` 等由 maplibre-gl 导出，不自己定义 |
| 绘制编辑 | terra-draw | 旧项目自己写了 925 行的 `GeometryDrawManager`；terra-draw 通过适配器支持多种地图引擎，先评估能否替代 |
| Worker 通信 | 手写，放在 `@mx/utils` | 已实现（ADR 0021、0025，[utils.md](utils.md)）：路线图的学习点是"有类型的 Worker 消息"，不引入 comlink |
| 空间索引 | rbush 或 flatbush | 前端要对大量要素做框选、命中检测时再用；MapLibre 的 `queryRenderedFeatures` 够用就不引入 |
| 分级设色 | simple-statistics + d3-scale-chromatic（或 chroma-js） | 自然断点等统计分级；d3 只安装用到的子包 |
| WKT 转换 | `@terraformer/wkt` | 后端返回 WKT 时再引入 |
| 矢量瓦片解码 | `@mapbox/vector-tile` + `pbf` | 三维自己解码 MVT 时使用（旧项目在用 1.x、3.x）；它们是 BSD 许可，ADR 0002 禁止的只是 `mapbox-gl`。版本对齐 maplibre-gl 6.12.0 依赖的 3.0.0、5.1.2，避免打包两份（ADR 0019） |

面积的口径：turf 的面积是球面近似，三调的图斑面积是椭球面积，两者不同。测面工具用来估算可以；展示图斑面积时直接用后端字段（如 `TBMJ`），不在前端重新计算。

## Worker 与缓存

二维由 MapLibre 自己在 Worker 里解析瓦片，并在内存里缓存（`maxTileCacheSize`），不自建渲染 Worker（ADR 0021）。下面说的是三维：旧项目在 Worker 里把 MVT 解码、绘制成图片，作为影像交给 Cesium。Worker 通信层已经在 `@mx/utils` 实现（[utils.md](utils.md)），瓦片数据服务将基于它。这些缓存算法将移到引擎无关的瓦片数据服务，供三维栅格化和标注、二维图例统计（实测后决定）、以后的三维点选共同使用（ADR 0021）。缓存键、字段并集、共用下载的计数和数据所有权见 ADR 0025；下面的算法是起点，等第一个真实使用方出现后用真实瓦片验证再定。

### 旧代码已有的缓存

| 层次 | 做法 | 省掉什么 |
|---|---|---|
| 解码结果 | 每个图层按"z/x/y"缓存解码后的几何（TypedArray），按字节估算占用，超出预算从最早放入的开始淘汰 | 超采样时一张原生父瓦片会被画进最多 256 张子瓦片，有缓存只解码一次 |
| 属性裁剪 | 解码时只保留样式和标注用到的字段；新样式要用的字段超出范围时丢掉缓存重新解码 | 内存：旧注释实测同一张瓦片保留全部 6 个字段要 10MB，只留 2 个字段 1.7MB |
| 并发去重 | 同一张瓦片正在下载时，后来的请求共用同一个 Promise | 重复下载 |
| 样式计算 | 按属性、缩放级、几何类型缓存样式结果；填充图案按图片缓存 | 每个要素重复计算样式 |
| Worker 归属 | 同一张父瓦片固定交给同一个 Worker（第一次出现时交给最闲的） | 各 Worker 重复解码、重复缓存 |
| 延迟终止 | 最后一个图层注销 30 秒后才终止 Worker | 二三维来回切换时缓存丢失 |

预算：总共 256MB，按 Worker 数平分，Worker 内再按图层分摊（旧注释：按张数限制等于没有上限，多缩放几次就会内存溢出）。失败的瓦片不进缓存，否则一次网络抖动会让那块地方一直空着。

### 还能加什么

| 做法 | 省掉什么 | 收益 | 前提与代价 | 建议 |
|---|---|---|---|---|
| 命中时刷新顺序（真正的 LRU） | 来回缩放时被挤掉的瓦片的重新下载和解码 | 取决于访问模式，用旧代码已有的 `stats` 消息看命中率 | 很小：旧代码命中时不调整顺序，实际是先进先出，注释里的"近似 LRU"不准确 | 迁移时顺手改 |
| 持久化原始瓦片（Cache Storage，Worker 里可用） | 刷新页面、下次打开时的下载 | 只省下载，不省解码和绘制（旧注释里大头是解码和绘制，一次 z12 跳转绘制 5.5 秒）；按带宽估算，9MB 的瓦片在百兆内网约 0.7 秒，千兆约 0.07 秒 | 浏览器 HTTP 缓存可能已经在做（旧代码 `fetch` 用默认缓存模式，取决于后端的响应头）；要处理数据更新后的失效（需要后端提供数据版本）、瓦片按权限过滤时按用户区分、会话结束时清理 | 先查后端瓦片的响应头和数据更新频率，测出网络是瓶颈再做 |
| 持久化解码结果（IndexedDB） | 下载和解码 | 不确定：解码后的数据比 pbf 大得多，读出来也要时间 | 同上，加上存储空间 | 先实测，再决定 |
| 缓存绘制结果（ImageBitmap） | 绘制 | 低：Cesium 自己有影像缓存 | 多占内存和显存 | 不做 |

持久化缓存和 AGENTS.md 里待定的持久化方案（IndexedDB + idb-keyval）一起决定：瓦片这种请求与响应成对的数据更适合 Cache Storage，其他业务数据再考虑 IndexedDB。
