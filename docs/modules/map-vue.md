# 地图与 Vue 的衔接（map-vue）

> 状态：5A.2 完成了 `provideMap`、样式绑定、画布组件 `<MapCanvas>` 和只读上下文 `useMap()`；5A.3 加入定位可视区域（`useMapOverlay`）、失败原因与重试；5B.3 加入交互工具的登记与切换、视图入口的拾取和投影；5B 之后加入相机操作，5C.0d 改为相机操作对象、视图入口只在就绪时有值；3D.1 加入二三维切换（每种视图一个画布）、三维画布 `<CesiumCanvas>` 和运行时注入（ADR 0079 第 8 节）；ADR 0147 让 `<MapCanvas>` 的视图同时担任三维，ADR 0153 删掉了 `<CesiumCanvas>` 和运行时注入。设计依据是 ADR 0027（分层）、ADR 0028（上下文）、ADR 0029（定位可视区域）、ADR 0030（失败原因）、ADR 0034（交互工具）、ADR 0038 和 0039（相机操作）。

`packages/map-vue` 把 map-core 的地图会话和视图接到 Vue 的组件树与响应式系统上。它只做衔接：不依赖 element-plus、pinia、vue-router（lint 强制），不读项目配置，除画布容器外不渲染界面。项目级的地图能力（底图、行政区、工具栏界面、失败提示）在 `shared/map`。

## 结构

| 文件 | 内容 |
|---|---|
| `provide-map.ts` | `provideMap`：在当前组件里创建会话、提供上下文、管理提交与释放的时机 |
| `style-binder.ts` | `StyleBinder`：把各拥有者的推导结果一次提交给样式模型 |
| `scene-binder.ts` | `SceneBinder`：把拥有者推导的三维内容提交给会话（ADR 0081 第 2 节） |
| `context.ts` | `MapContextState`：会话、当前视图、视图状态、`whenReady`、`whenSettled`、`useCamera`、相机操作、悬浮元素的登记表与 `overlayPadding`，对外的只读上下文与视图的受限入口 |
| `overlay.ts` | `computeOverlayPadding`：按悬浮元素的实际占用算出定位用的 padding；`revealOffset`：被挡住的位置挪进可视区域的平移量（纯函数） |
| `MapCanvas.tsx` | `<MapCanvas>`：地图画布，挂载后创建视图、卸载时释放；同一个视图担任二维和三维 |
| `runtime.ts` | `MAP_RUNTIME_PRELOAD`：app 提供"预加载"的函数，画布交给它要加载什么、它决定什么时候加载（ADR 0091）；三维引擎的描述 `SceneEngine`、能力 `SceneCapabilities`、`MAPLIBRE_ENGINE` 和注入键 `MAP_SCENE_ENGINE`（ADR 0147）；`MAP_ERROR_REPORTER`：app 提供地图错误的默认报告器；`MAP_MOUSE_SCHEMES`：app 提供二维、三维各用哪种鼠标操作，画布交给视图，没有 provide 时都是 MapLibre 自带的（ADR 0168）；`MAP_TERRAIN`：app 提供三维的地形（`MapTerrain`），画布交给视图，为 null 或没有 provide 时没有地形（ADR 0170） |
| `use-map.ts` | `useMap()`：子孙组件取只读上下文；`useMapOverlay()`：悬浮元素登记自己贴着的边 |
| `use-page-active.ts` | `usePageActive()`：所在页面是否在显示（见"页面缓存"） |
| `use-shown-element-size.ts` | `useShownElementSize()`：页面停用期间量到的尺寸不采用（见"页面缓存"） |

## 用法

```ts
// 页面 setup
const map = provideMap({
  groups: ['basemap', 'resources', 'highlight'], // 从下到上的叠放顺序
  camera: JIANGSU_CAMERA,
  onError: reportError // 可选：样式提交失败、视图运行中的错误；默认用 app 提供的 MAP_ERROR_REPORTER，没有时打印到控制台
});

const basemap = useBasemap();
const resources = useResourceLayers();
const highlight = useResourceHighlight(resources); // 引用资源分组的数据源，从资源的状态推导

map.bindStyle({
  basemap: basemap.deriveGroup,
  resources: resources.deriveGroup,
  highlight: highlight.deriveGroup
});
```

- `provideMap` 只能在组件的 setup 里同步调用；返回的页面句柄只交给页面自己
- `bindStyle` 只能在同一个组件的 setup 里调用，可以分几次调用；组名受声明的分组约束，写错报类型错误；一个分组只能绑定一次
- 拥有者给出推导函数 `() => StyleGroup`，不提交样式，也不接受 `ref`、`computed`（原因见下文"推导的缓存与失败"）
- "不显示"用推导结果返回空分组（`{ sources: {}, layers: [] }`）表达，不靠组件卸载
- 推导只依赖拥有者自己的状态，不依赖相机：相机每帧都变，依赖它就会每帧重新推导、提交
- 三维独有的内容（瓦片集、钻地）用 `map.bindScene(() => SceneContent)` 绑定，同样只在这个组件的 setup 里、只能绑定一次；推导出错或内容不合法时报告并跳过这一轮，同一个失败只报告一次（ADR 0081）
- 三维模型层的插槽用 `map.bindSceneSlot(() => layerId | undefined)` 绑定（ADR 0161），只在这个组件的 setup 里、只能绑定一次：模型层插在推导出的图层下面，不在样式里、在 `sceneBelow` 及以上时按 `sceneBelow` 放。它进提交器同一个侦听，分组提交成功以后紧跟着 `setSceneSlot`，同一轮只通知一次；推导出错时整批不提交，同一个失败只报告一次

```tsx
// 页面的渲染：画布和悬浮面板都放在 provideMap 所在的组件下面
return () => (
  <div class={styles.page}>
    <MapCanvas class={styles.map} mapOptions={{ minZoom: 5 }} />
    <MapToolbar />
  </div>
);

// 子孙组件：只读的地图上下文
const { view, runCameraOperation, useCamera } = useMap();
const camera = useCamera(); // 每帧更新，只在用到相机的组件里订阅
runCameraOperation(control => control.fitBounds(JIANGSU_BOUNDS, { padding: 40 })); // 没就绪时等到就绪
const point = view.value?.project([118.8, 32.05]); // view 只在就绪时有值
```

- 页面句柄（`provideMap` 的返回值）同样带着 `view`、`viewState`、`whenReady`、`useCamera`、相机操作
- 路由组件仍要用 `withMapRuntime` 包装（ADR 0023），画布创建地图前 maplibre-gl 的全局设置要已经完成

## 提交的时机与语义

| 时机 | 做什么 |
|---|---|
| setup 中 `bindStyle` | 登记推导函数，每个包进提交器自己的 `computed` |
| `onBeforeMount` | 关闭登记；所有绑定的初始值用一次 `setGroups` 提交；开始侦听 |
| 之后每一轮变化 | 读取所有绑定的结果（`flush: 'pre'`），变化的分组用一次 `setGroups` 提交，插槽变了再 `setSceneSlot` |
| `onBeforeUnmount` | 停止侦听和提交，不逐组清空 |
| `onUnmounted` | 释放会话 |

- **初始值在视图创建之前提交**：父组件的 `onBeforeMount` 早于子组件的 setup，画布组件创建视图时，会话里已经是完整的样式，地图第一次加载不用再追一串增量命令
- **同一轮的变化一次提交**：由同一次状态变化引起的多个分组的修改一起校验、一起生效。例如换年份时资源分组换了数据源 ID、高亮分组改了引用，分两次提交时不管先提交哪个，中间状态都引用了不存在的数据源
- **失败时整批跳过**：同一轮里只要有一个推导函数抛错，或者组合后的样式通不过 `StyleModel` 的校验，这一轮都不提交，错误交给 `onError`，会话保持上一份完整的快照。提交器记着每个分组上次提交成功的结果，之后的变化会连同上次没提交成功的分组一起提交，最终收敛到最新的合法组合
- **同一个推导失败只报告一次**：失败结果在依赖变化前保持同一个对象，用 `WeakSet` 去重；校验失败每次重试都报告
- **一致优先于及时**：有推导失败时，测量这类高频更新也会停在上一份快照，直到失败的推导修好
- **引用方要依赖被引用方的状态**：两者才会在同一轮变化。引用方晚一轮才变时，前一轮的提交因为引用不存在被拒绝并报告，这个报告说明数据流写得不对；引用合法但业务上不配套（数据源 ID 不变、年份不配套）校验发现不了，只能靠"同一轮变化"保证

## 推导的缓存与失败

提交器把每个推导函数包进自己的 `computed`，在里面用 `try/catch` 调用，结果是"成功的分组"或"失败"两种值之一：

- 每个绑定只在自己用到的依赖变化时重新推导。测量时鼠标每动一下只重新推导测量分组
- 失败作为值缓存，直到这个推导函数用到的依赖变化

为什么不直接接受拥有者的 `computed`：2026-10-09 在 Vue 3.5.43 上验证，`computed` 自己抛错时：

1. 异常在调度器检查依赖是否变化时抛出，读取它的一方即使包了 `try/catch` 也接不住，侦听器这一轮不执行
2. 之后依赖没变时再读取，它不再抛错，而是返回上一次成功的旧值

第 2 条会让"资源换了新年份、高亮还是旧年份的结果"被当成成功提交。所以拥有者内部的 `computed` 也不能抛异常（AGENTS.md"TypeScript 与 Vue"）：可能失败的计算放在推导函数里直接做，或者把失败表示成数据。

## 画布组件 `<MapCanvas>`

- 渲染两层元素：外层接收页面的 `class`、`style`；内层交给 MapLibre，只用一个静态 class。页面的 class 变化时 Vue 只重设外层，MapLibre 加在内层的 `maplibregl-map` 等 class 不会被冲掉（map-core.md"MapLibre 6 的实测行为"）
- 内层容器的尺寸是 `width/height: 100%`，不用绝对定位：MapLibre 的 CSS 会给它加 `position: relative`
- `onMounted` 时用会话的当前快照创建 `MapLibreView` 并挂到上下文上；`onUnmounted` 时先卸下再释放，等待中的 `whenReady` 以 `AbortError` 结束
- 所在页面被 `KeepAlive` 缓存时（ADR 0063）：画布的 `onDeactivated`、`onActivated` 告诉上下文（`setPageActive`），由上下文暂停、恢复当前视图。暂停期间上下文的 `view` 为 null、`viewState` 是 `paused`，相机操作等恢复后再执行，工具收不到输入；停用期间新视图以暂停状态创建（`shouldRun`）
- `mapOptions` 只在创建地图时生效；要换选项、或者引擎失败后重新创建，给组件换一个 `key`
- `scrollZoomRates`：滚轮（`wheel`）和触控板（`trackpad`）的缩放速率，同样只在创建地图时生效，交给适配器（ADR 0053 第 3 节）
- `sceneMaxZoom`：三维的缩放上限，同样只在创建地图时生效；不传时同二维（`mapOptions.maxZoom`）。切换维度时由视图换上限，三维切二维时超过的级别在切换的那一次跳转里收回（[map-three.md](map-three.md)"一个视图两种种类"）
- 一个上下文的每种视图只能有一个画布：第二个二维画布挂不上时，先释放它刚创建的视图，再把错误交给 Vue
- 创建视图时交给它加载三维模块的函数（`loadSceneRenderer`，取自注入的三维引擎），这个视图同时担任二维和三维（ADR 0147 第 2 节，[map-three.md](map-three.md)）
- 引擎失败后，上下文的 `retry()` 让画布先卸下、释放旧视图，再在同一个容器里创建新视图（ADR 0030）；`createMap` 等 props 按重试时的值生效。三维模块加载失败（失败原因是 `module`）不走这里，地图不重建，见下面"三维引擎的注入"
- 预加载（ADR 0091 的做法）：挂载时显示的是二维，就等上下文的 `whenSettled`（二维第一次画面稳定），那时仍是二维就把描述里的 `loadRenderer` 交给注入的 `MAP_RUNTIME_PRELOAD`；等待期间切到三维（换了租约）、卸载时作废。切过三维的已经在加载，不用预加载；没有 provide 时不预加载。什么时候真的加载（浏览器空闲、省流量模式跳过）由 app 决定
- 运行中的错误（MapLibre 的 `error` 事件、应用命令失败）交给 `provideMap` 的 `onError`；视图失败时不弹提示，由 `shared/map` 读视图状态决定

## 二三维切换（ADR 0079 第 8 节）

- 上下文按种类保存视图，同一种只能有一个。现在只有 `<MapCanvas>` 一块画布，它的视图在两种种类下都登记（ADR 0153）；按种类分开保存是 ADR 0079 每种视图一块画布时的设计，契约没有改。`dimension` 是当前显示的种类（默认二维），`setDimension(kind)` 切换
- 对外的 `view`、`viewState`、`failure`、`sourceErrors`、`pointer`、投影修订号都只反映当前种类的视图；另一种视图的状态、尺寸、数据源错误变化不反映到上下文
- 切换时旧的当前视图暂停、新的恢复，投影修订号加 1，鼠标位置清空；还没有这种视图时状态是 `idle`，等它的画布挂上
- 绑定在旧视图上的 `whenReady`、`whenSettled` 以 `AbortError` 结束；等待中的相机操作在新的当前视图就绪后执行（和视图被替换一样，ADR 0039 第 3 条）
- 页面用 `map.setDimension` 切换；切换时要做的业务（如换底图）由页面决定（现状底图见 [shared-map.md](shared-map.md)"底图"）
- 同一个视图担任两种种类（ADR 0147 第 2 节）：视图声明 `kinds`，挂上时在每种种类下都登记，维度正好是它支持的另一种时先 `setKind`；切换维度时不暂停、恢复，调用它的 `setKind`，受限入口的 `kind` 跟着变，投影修订号照样加 1、等待照样重新绑定。这时另一块画布不能再挂同一种视图
- 切换的顺序：先换租约（绑定在旧种类上的等待中止）、同一个视图先换好种类，最后才改 `dimension`。同步侦听 `dimension` 的人（如切到三维的耗时标记，`flush: 'sync'`）在侦听里调用 `whenReady`，等的是新种类这一轮的结果；以前先改维度，这次等待随即被换租约中止，切到三维记不下耗时（3C.2 修正）

## 三维引擎的注入（ADR 0147 第 1 节、ADR 0153）

- map-vue 不能依赖 app。app 的 `withMapRuntime` 给地图页包一层组件（`app/map-runtime-provider.ts`），在这一层 `provide(MAP_SCENE_ENGINE, …)`、`MAP_RUNTIME_PRELOAD`、`MAP_ERROR_REPORTER`、`MAP_MOUSE_SCHEMES`（`.env` 的鼠标操作方式，ADR 0168）、`MAP_TERRAIN`（`.env` 的三维地形，ADR 0170）；这一层随地图页的分块动态加载，map-vue 连带 maplibre-gl 不进入口包（ADR 0023、0061、0079 第 2 节）。页面和拥有者不读引擎，照常放 `<MapCanvas>`，照常 `setDimension`、`bindScene`
- 描述是对象 `{ capabilities, loadRenderer }`：`loadRenderer` 里写 `import('@mx/map-three')`（只有 map-vue 能动态导入它），由 `<MapCanvas>` 的视图在第一次切到三维（或预加载）时调用。map-vue 导出完整能力的 `MAPLIBRE_ENGINE`，没有 provide 时用它。测试可以注入假的 `loadRenderer`
- 能力声明 `capabilities`（ADR 0147 第 3 节、ADR 0020 第 4 节）：`styleLayers` 是三维里照常画二维样式的全部图层（矢量瓦片、花纹、注记），`identify` 是三维期间点/框选能识别，`splats` 是能显示 LCC2 高斯泼溅（ADR 0149）。`MAPLIBRE_ENGINE` 三项都是 true，app 原样注入（2026-11-14 起不再收窄，ADR 0157，[map-three.md](map-three.md)"能力声明和三维里的识别"）。`provideMap` 从上层取引擎（同一个组件里 provide 的取不到，和 app 一样放在页面外面一层），上下文原样给出 `sceneCapabilities`：静态，不随视图就绪变化，页面和拥有者用它和 `dimension` 决定显示什么（现状底图的图例、点/框选，见 [map-three.md](map-three.md)）
- app 注入的引擎（`createSceneEngine`）包一层 `loadRenderer`：打开三维时等设备档位准备好（读本浏览器的设定或 `scene-tier.json`、问留下崩溃标记的页面），再把预算来源交给 `createSceneRenderer`；预加载时 app 把它换成只下载模块、读配置的函数（ADR 0155，[config/scene-tier.md](../config/scene-tier.md)）
- 三维模块加载失败只让三维失败：视图的失败原因是 `module`，上下文的 `retry()` 调用视图的 `retry()` 只重新加载模块，不请画布重建（`retryRequests` 不变）

## 只读上下文 `useMap()`

| 内容 | 说明 |
|---|---|
| `dimension` | 当前显示的种类（`2d`、`3d`，默认二维）；下面各项都只反映这一种视图（ADR 0079 第 8 节） |
| `view.value.eyeHeight()` | 就绪视图的视点高度（米），只有三维视图有，二维为 `null`；在相机变化时读取（ADR 0080 第 6 节） |
| `view.value.heading()` | 就绪视图的视点朝向（度，正北为 0、顺时针），只有三维视图有，二维为 `null`；步行时状态栏用（ADR 0086 第 3 节） |
| `setDimension(kind)` | 切换二维、三维：旧的当前视图暂停、新的恢复；切换时的业务（如换底图）由页面决定 |
| `view` | 就绪视图的受限入口 `MapViewport`：冻结的普通对象，只有 `kind`、`pick`（第二个参数 `{ hover }` 标出悬停的拾取，跳过高斯泼溅，ADR 0149）、`project`、`queryRendered`（ADR 0047）、三维的读数 `eyeHeight`、`heading`、截图 `snapshot`（ADR 0174，视图没有这项能力时抛错，见 [map-core.md](map-core.md)"截图"）和画布的 CSS 尺寸 `size()`（取挂上视图时给的容器此刻的 `clientWidth`、`clientHeight`，整屏查询渲染要素、判断一点在不在画面里时用）；只在视图为 `ready` 时有值，同一个视图的入口始终是同一个对象（ADR 0039 第 4 条）。移动相机不在这里，通过相机操作 |
| `viewState` | `idle`（没有视图）、`initializing`、`ready`、`paused`、`failed` |
| `failure` | 视图失败的原因（`MapViewFailure`），只在 `failed` 时有值，卸下视图时清空（ADR 0030） |
| `sourceErrors` | 当前视图的数据源错误（`ReadonlyMap<数据源 ID, 错误>`，ADR 0041 第 5 节）：挂上视图时取它的记录、随 `sourceerrorchange` 更新；没有视图时是空表，替换视图（包括引擎失败后重试）后从新视图的记录开始，旧视图上的错误不留下。现在没有拥有者读它：资源行的"加载失败"按请求状态这一轮的失败（ADR 0167） |
| `sourceActivity` | 当前视图每个数据源这一轮的瓦片请求（ADR 0158）：视图通知变化后在下一帧读一次（`FrameScheduler`，和 `pointer` 一样），一帧里多次变化只读一次；挂上、切换视图时立即取新视图的统计，没有视图或视图不统计时是空表 |
| `sceneActivity` | 当前视图里瓦片集、高斯泼溅读完索引以后这一轮的加载（ADR 0162）：瓦片集按块数，高斯泼溅只有当前视角细节的比例；和 `sourceActivity` 在同一帧一起读；二维、没有视图时是空表 |
| `sceneStatus` | 当前视图报告的三维内容状态（按瓦片集 ID 的 `loading`、`ready` 带建议的相机、`failed` 带错误，ADR 0081）：只在当前视图是三维时有内容，二维、没有视图时是空表；切换、替换视图后取新视图的报告 |
| `roamStatus` | 当前视图报告的漫游状态，按 `kind` 区分：路线的进度（ADR 0083）、步行的阶段、人称、提示和人的位置（ADR 0086、0087、0090）；没有在漫游、二维、没有视图时为 null |
| `sceneCapabilities` | 三维引擎的能力（`styleLayers`、`identify`、`splats`，ADR 0147、0149）：静态，和 `dimension` 一起决定三维里显示什么 |
| `retry()` | 引擎失败后重新创建视图；当前种类的模块加载失败（`module`）时只让视图重新加载模块，不重建；样式失败（出现新版本时自动恢复）和没有失败时什么也不做 |
| `whenReady(signal?)` | 等到有视图且这一轮加载完成。视图失败时以失败的原因结束；等待的视图被卸下或替换、`provideMap` 所在的组件卸载时以 `AbortError` 结束；`signal` 中止时以它的原因结束（不是错误对象时改用 `AbortError`，用 `@mx/utils` 的 `abortReason`）。等待结束、返回之前 `signal` 中止或视图被卸下，同样以中止结束。等待绑定具体的视图实例，旧视图就绪不算新视图就绪。定位不用它，用相机操作 |
| `whenSettled(signal?)` | 等到视图下一次画面稳定（视图的 `settle` 事件：没有动画，视野里的瓦片都已画出），用于加载耗时的标记（5E.1，见 [perf.md](perf.md)），也用于跟着画面算的状态（如资源叠加项的徽标：每次稳定后查一次画出来的要素）。没有视图时等视图挂上；和 `whenReady` 一样绑定具体的视图实例，它被卸下或替换、切换二三维（同一个视图换种类也算）、`provideMap` 所在的组件卸载时以 `AbortError` 结束；暂停不结束它，`signal` 中止时以它的原因结束；结束时取消订阅。在 Promise 外面订阅，订阅本身出错（视图已释放）时以这个错误结束 |
| `whenComplete(signal?)` | 截图前等画面完整（ADR 0174）：先等当前视图就绪，再等视图的 `whenComplete`（视野里的瓦片都画出，三维还要模型这一轮加载完）。和 `whenSettled` 不同，已经稳定时也重画一帧确认，一直有东西在加载时一直等。等待绑定具体的视图实例：卸下、替换、切换二三维、`provideMap` 所在的组件卸载时以 `AbortError` 结束，`signal` 中止时以它的原因结束，同时结束视图那边的等待。视图没有这项能力时等到就绪为止 |
| `useCamera()` | 在调用方的作用域里订阅相机，作用域销毁时取消；不在组件 setup 或 `effectScope` 里调用时抛错 |
| `runCameraOperation(action)` | 用户发起的定位（默认视角、坐标定位等）都从这里执行，等于 `beginCameraOperation().run(action)` |
| `beginCameraOperation()` | 开始一次相机操作，之前没完成的定位作废，返回操作对象 `CameraOperation`（ADR 0038、0039）。要先异步准备数据的定位（如区划定位等边界）在开始时调用，准备好后 `run` |
| `currentCameraOperation()` | 当前这次相机操作的对象，不开始新的操作，同一次操作返回同一个对象。页面的初始适配在 setup 时在它下面 `run`，被用户的操作作废就让步 |
| `projectionRevision` | 屏幕投影的修订号：会话相机变化、当前视图的画布尺寸变化（视图的 `resize` 事件）时加 1。按屏幕位置摆放的浮层（测量标签、图钉）在 `computed` 里读它再 `project`；只依赖相机时，窗口尺寸变化后浮层不动（中心和缩放没变，相机不发出变化） |
| `pointer` | 鼠标在当前视图画布上的位置（`ScreenPoint`，只读），来自工具模型的 `input` 事件，和当前工具无关（ADR 0053 第 5 节）。一帧最多更新一次：同一帧里的多次移动只记最后一次，在下一帧写入；离开画布（`leave`）为 `null`；视图不在就绪、卸下视图、上下文释放时清空并取消还没写入的那一帧；按键和不是当前视图发来的输入不改变它 |
| `activeTool` | 当前工具的 ID（只读），跟随会话的工具模型 |
| `activateTool(id)` | 激活工具，旧工具先退出；未登记时抛错 |
| `releaseTool(id)` | 让正在激活的工具退出：临时任务回到上一个常驻模式，常驻模式回到移动；没有激活时什么也不做 |
| `selection` | 会话里选中的要素（只读，`{ sourceId, featureId }[]`），跟随会话的选择状态（ADR 0047 第 4 节） |
| `select(features)` | 替换选中的要素；同一个要素出现两次时抛错 |
| `clearSelection()` | 清除选择 |

- **只读**：`view`、`viewState`、`failure`、`sourceErrors`、相机引用对外都用 `shallowReadonly` 包了一层。对 `.value` 赋值被忽略，开发环境给出警告；里面的对象不被代理。不对视图、会话这类引擎对象用深层的 `readonly()`：深层代理会让内核类的私有字段访问报错
- **受限入口**：暂停、恢复、释放、订阅都不在 `MapViewport` 上，JS 里也调不到。暂停和恢复以后由框架切换负责，释放由画布负责，状态从 `viewState` 读
- **等待绑定视图实例**（5A 之后的修复）：每个挂上的视图带一个自己的 `AbortController`，卸下时中止，等它的 `whenReady` 立即以 `AbortError` 结束，不等视图自己释放时的拒绝；返回前再确认等的仍是当前视图，`signal` 也没有中止（5B 之后补上）。等待结束时监听已经移除，到继续执行之前，就绪的同一轮里排在后面的回调可能卸下视图或中止 `signal`。起初以为这个窗口取决于微任务的个数、测不到；其实同一个 Promise 的回调按登记顺序排队，`whenReady` 的继续执行排在它们后面，测试在调用 `whenReady` 之后再给视图的就绪登记一个回调，就能稳定命中
- **等待者的清理**：`whenReady` 同时监听上下文的生命周期和调用方的 `signal`；任一个中止、或者等待结束时，两边的监听都会移除，不会因为一直等不到视图而留在另一个 `signal` 上

## 相机操作（ADR 0038、0039）

```ts
// 要先准备数据的定位：选择时开始操作，数据到位后在这次操作下定位
const operation = map.beginCameraOperation();
const boundary = await loader.load(region);
if (signal.aborted) {
  return; // 自己的选择过期了（区划通道的检查）
}
operation.run(camera => camera.fitBounds(boundary.bounds, FIT_OPTIONS));

// 页面初始化：不开始新的操作，被用户的操作作废就让步
map.currentCameraOperation().run(camera => camera.fitBounds(JIANGSU_BOUNDS, { duration: 0 }));
```

`CameraOperation` 只有 `signal` 和 `run(action)`：

- 每个操作只能 `run` 一次，第二次抛错；回调最多执行一次，执行之后视图再失败、恢复都不重放
- 已经作废时什么也不做；当前视图是 `ready` 时同步执行
- 否则等到有视图进入 `ready`：期间引擎失败、重试、视图被替换、样式失败后恢复都继续等，暂停不算就绪；被新的操作作废、上下文释放时放弃。加载期间选中南京、引擎失败、重试成功后，地图定位到南京（ADR 0038 时会放弃）
- 回调抛错交给 `onError`，同步执行和等到就绪后执行都一样，不抛给调用方

回调拿到的 `CameraControl` 只有 `flyTo`、`fitBounds`、`reveal`，只在这次回调期间有效：

- 每次调用都确认回调还没返回、操作没被作废、视图仍是开始执行时那个就绪的视图；回调里又开始了新的操作、视图不再就绪时什么也不做
- 回调返回之后再调用抛错：把它存起来延迟调用是编程错误，类型和 lint 拦不住，运行时暴露，不会悄悄覆盖新的定位
- 没传 `padding` 时避开登记过的悬浮元素（见下文"定位可视区域"）

实现上的几点：

- **同一时间最多一个等待中的操作**：操作一个接一个作废（开始新的就作废旧的），每个只能 `run` 一次，所以等待的槽位只有一个。作废、上下文释放时，中止监听同步把它移出槽位并移除两边的监听；执行时同样移出
- **订阅状态变化，不循环调用 `whenReady`**：失败视图的 `whenReady` 立即以原因结束，循环会空转。视图的 `statechange` 进入 `ready`、挂上一个已经就绪的视图时，同步执行等待中的操作
- **同步执行，没有空档**：ADR 0038 时用 `whenReady` 等待，返回到执行之间隔着微任务，地图刚就绪时出现过"新定位 → 旧定位"的竞争（`f5ce757`）。现在在 `statechange` 里同步执行，等待中的旧操作先执行，就绪后才开始的新操作接着执行，最后停在新的定位

## 交互工具（ADR 0034）

```ts
// 页面 setup：和 bindStyle 一样只能在这里登记
map.registerTools({ measure: measureTool, pick: pickTool });

// 工具栏等子组件：读当前工具、切换工具
const { activeTool, activateTool, releaseTool } = useMap();
activeTool.value === 'measure' ? releaseTool('measure') : activateTool('measure');
```

- 工具模型在会话里（map-core 的 `session.tool`），map-vue 只负责登记和把当前工具桥接成 Vue 的状态。工具的语义（常驻模式与临时任务、Esc、光标与手势）见 [map-core.md](map-core.md)"ToolModel"
- `registerTools` 在 `provideMap` 所在组件的 `onBeforeMount` 关闭；先全部检查再登记：ID 是内置的 `browse` 或已经登记过时抛错，这一次的工具都不登记
- 输入不经过 map-vue：视图把输入直接交给会话的工具模型，只有就绪且没有暂停的视图转交；map-vue 只订阅工具模型的 `input` 事件，得出上下文的 `pointer`
- "下一帧"由 `MapContextState` 的构造参数传入（`FrameScheduler`，返回取消函数），默认用 `requestAnimationFrame`；上下文的测试在 Node 环境里跑，没有 `requestAnimationFrame`，传入手动推进的版本
- 上下文释放时取消对工具模型的订阅

## 定位可视区域（ADR 0029）

悬浮的面板、工具栏会盖住地图的一部分。程序定位要把目标放进没被盖住的区域，而且计算不能依赖具体的布局（画布型页面的界面在 5D 才定稿）。

```ts
// 悬浮组件的 setup：登记这个元素贴着画布的哪一边
const panel = ref<HTMLElement>();
useMapOverlay(panel, 'left');

// 任何地方：不传 padding 时自动避开登记过的元素
useMap().runCameraOperation(camera => camera.fitBounds(bounds));
// 需要自己组合时
const padding = useMap().overlayPadding();
```

- 只登记贴边、会挡住定位的元素（侧面板、横向工具栏）；角落的小控件、弹出层、抽屉不登记。边要显式写明
- 定位的那一刻才用 `getBoundingClientRect` 量画布和各元素，不持续测量：面板展开、收起、改尺寸都不用另外监听。量的是元素的实际尺寸，例如 `width: 320px` 加上左右内边距 16 的面板，按 352 算
- 每一边的 padding 取 `max(边距, 占用 + 间隔)`；同一边取最大的占用；元素为空、尺寸为 0、不在文档里、和画布不相交时不算
- 可视区域的宽、高至少保留画布的 1/3，超出时两侧按比例缩小。极窄的画布上目标可能有一部分落在面板下面，这是为了不缩到几乎看不见
- 默认值：边距 16、间隔 16、至少保留 1/3，用 `provideMap({ overlay: { edgePadding, gap, minVisibleRatio } })` 修改，取值不合法时抛错
- 相机控制的 `fitBounds`、`flyTo` 没传 `padding` 时使用 `overlayPadding()`；明确传入（包括 `0`）时以传入的为准。这是 `CameraControl` 比 `MapView` 多出的一层默认行为。`flyTo` 只在给了中心时把它放在避开悬浮元素后的区域中央（5B.6，ADR 0037）
- 相机控制的 `reveal(lngLat)`（5D.6）：这个位置被登记的元素挡住时，平移地图把它挪进可视区域，停在可视区域的边上（离元素一个间隔），不缩放、不旋转；没被挡住、投影或拾取不到时不动。判断和平移量是纯函数 `revealOffset`
  - "挡住"是落在元素的方框里（含间隔），只看方框，不看占用的整条边：点在矮面板的下面不算挡住，点在画布边上也不动。Leaflet 的 `panInside` 是点进了留白就平移，这里只在真的被挡住时平移
  - 新的中心取平移后画布中心处拾取到的位置，用视图的 `flyTo` 移过去，不加 padding；这么短的距离，`flyTo` 中途几乎不拉远
  - 用于点中的要素在面板下面、相机又不需要定位的时候（点选）；要定位的直接用 `fitBounds`，它本来就避开元素
- `useMapOverlay` 要放在 `provideMap` 所在组件的子孙组件里：提供上下文的组件 `inject` 不到自己 provide 的值（Vue 的 `inject` 从父组件开始找）；不在作用域里调用时抛错，作用域销毁时注销

## 错误上报

- `provideMap` 在入口把 `onError`（没传时用注入的 `MAP_ERROR_REPORTER`，也没有时打印到控制台）用 `@mx/utils` 的 `safeReporter` 包一层，map-vue 内部（提交器、卸载时的释放、画布、交给视图的报告器）都经由它上报
- 外部的报告器自己抛错时，改为打印到控制台（连同原始错误），不打断提交、视图的状态转换和卸载。之前的问题：报告器在卸载路径上抛错会让后续的卸载钩子都不执行；在挂载时的提交里抛错会让挂载失败
- 视图（`MapLibreView`）自己也包了一层：map-core 可以脱离 map-vue 单独使用

## 卸载与释放

Vue 3.5.43 卸载组件的顺序（读源码确认）：本组件的 `onBeforeUnmount` → 本组件的 `scope.stop()`（`onScopeDispose` 在这里执行）→ 卸载子组件 → 本组件的 `onUnmounted`（晚于子组件的 `onUnmounted`）。

- 会话在 `onUnmounted` 释放，不用 `onScopeDispose`：后者早于子组件卸载，会话会先于画布里的视图被释放
- `scope.stop()` 依次执行清理回调，不逐个捕获异常；回调抛错会让子组件卸载和后续的卸载钩子都不执行。所以卸载路径上 map-vue 的释放都包在 `try/catch` 里，错误交给 `onError`
- 页面卸载时不逐组清空分组：会话马上就要释放，清空只会多一次提交；跨分组引用时逐组清空还可能通不过校验

## 开发页验证（5A.2c）

`/dev/map` 改用 `provideMap`、`bindStyle`、`<MapCanvas>` 和页面句柄，不再直接操作会话。2026-10-09 在真实的 MapLibre 6 上验证：

| 场景 | 结果 |
|---|---|
| 首次加载 | 视图进入 `ready`；交给 MapLibre 的容器是静态 class 加 `maplibregl-map`，页面的 class 落在外层 |
| 切换颜色、加上和去掉 `minzoom`、高亮的显示移动清除 | 与阶段四相同：去掉 `minzoom` 后填充仍在描边下面，高亮走 `setGeoJSONSourceData` |
| 切换数据版本（区域换数据源 ID，选区引用它） | 同一轮一次提交，没有错误，选区描边跟着换了数据源 |
| 切换数据版本，选区晚 800ms 才跟上 | 第一轮被拒绝，报告"图层 selection-line 引用的数据源 regions-v1 不存在"；地图停在原来的快照，视图仍是 `ready`（不合法的组合没有到达 MapLibre）；选区跟上后两者一起提交，只有这一条报错 |
| 让选区的推导出错，再切换颜色 | 只报告一次推导失败；颜色没有变化（整批跳过）；修好后颜色和选区一起生效 |
| `flyTo`、`fitBounds` | 经受限入口转发到视图，会话相机随之更新（5C.0d 起改为经相机操作） |
| 提交不合法的图层；打开"模拟引擎失败"后重新创建视图，取消模拟后点提示里的"重试"（5A.3） | 样式失败时上方出现警告条，去掉图层后消失；引擎失败时地图画不出来，中间出现"地图无法显示"和"重试"；重试后在原来的容器里创建了真实地图，回到 `ready` |
| 打开"模拟引擎失败"后重新创建视图，失败期间点"flyTo 南京"，取消模拟后点"重试"（5C.0d，ADR 0039；定位按钮不再在没就绪时禁用） | 失败期间相机不动；重试后回到 `ready`，相机飞到南京（119.05, 32.05, z9.00，中心偏东是避开了右侧面板）；失败期间先点 flyTo 再点 fitBounds，重试后停在适配江苏；之后的坐标拾取标签回投偏差 0.000 px，控制台没有错误 |
| 右侧悬浮面板登记为贴右边，`fitBounds` 不传 `padding`（5A.3） | 1280 宽：面板实际宽 352（含内边距），padding 为右 384、其余 16，中心 120.80°；隐藏面板后 padding 四边 16，中心回到江苏范围的几何中心 119.10°。420 宽：原本左右合计 400，按下限缩成左 11、右 268，可视区域 141px，结果 z4.15（没有下限时是 z1.33） |
| 提交不合法的图层、在不合法的快照下重新创建视图（换 `key`） | 进入 `failed`，去掉后自动恢复；重建时旧画布被移除，新视图按会话里的相机创建，相机保持在重建前的位置 |
| 坐标拾取（5B.3，开发页的临时任务工具）：点按钮激活 | 当前工具是 `probe`，画布光标是 `crosshair`，只有双击放大被关掉，拖动平移和 Shift 框选放大照常 |
| 单击地图上的 (300, 200) | 拾取到 118.999922°, 33.572507°，和 MapLibre 自己 `unproject` 的结果相同；立刻投影回屏幕的偏差 0.000 像素；标签由 `project` 放在 (300, 200) |
| 拖动地图（在画布上派发鼠标事件，见 map-core.md"MapLibre 6 的实测行为"） | 地图平移，标签跟着移到 `project` 算出的新位置；拖完松手没有被当成一次拾取 |
| 双击、按 Esc、再双击 | 拾取模式下双击不放大（z6.5 不变）；地图获得焦点后按 Esc 退回移动，光标清空、双击放大恢复；之后双击放大到 z7.5，不再记录拾取 |
| 离开页面再回来 | 离开后页面上没有地图容器，没有错误和未处理的拒绝；回来后重新进入 `ready` |

另外发现：浏览器面板只有 420px 宽时，`fitBounds` 的左右 padding（40 + 360）几乎占满画布，只剩 20px 可用，结果缩到 z1.33、中心偏到 163.9°；1280 宽时正常（中心 120.65°，比江苏的几何中心偏东，是右侧留白的预期效果）。"被占用的区域"换算成 padding 时要考虑画布尺寸，在 5A.3 处理。

## 页面缓存（ADR 0063、0145）

这两个组合式函数本身和地图无关，放在这里是因为 `@mx/map-tools` 的浮层要用，它们又不能依赖 Element，而现在的使用方都在地图页（`MapCanvas` 也按同样的 `KeepAlive` 钩子暂停视图）。非地图页要用时先比较产物，确认没有带上地图引擎。

### usePageActive

所在页面是否在显示（ADR 0063）：页面被布局里的 `KeepAlive` 缓存、切到别的页面期间为 `false`，激活后回到 `true`；不在 `KeepAlive` 里时一直为 `true`。只能在组件的 setup 里调用（用的是 `onDeactivated`、`onActivated`）。

```ts
import { usePageActive } from '@mx/map-vue';

const pageActive = usePageActive();
watch(pageActive, active => {
  if (!active) {
    gesture.cancel();   // 停用时结束临时的交互，例如拖动中的图钉
  }
});
```

用到它的地方：两组 Tab 面板把它算进内容的 `active`（页面停用也算隐藏），位置点的图钉在停用时取消拖动，资源面板手写的尺寸监听在停用期间不采用测量结果。

### useShownElementSize

和 `@vueuse/core` 的 `useElementSize` 用法相同（`target`、`initialSize`、`options`），但所在页面停用期间量到的尺寸不采用，保留上一次的值（ADR 0063）。

```ts
import { useShownElementSize } from '@mx/map-vue';

const { width, height } = useShownElementSize(root);
const layout = computed(() => mapPageLayout(width.value, height.value, TOOLBAR_GROUPS));
```

`TOOLBAR_GROUPS` 是页面业务组的按钮分组，分两列的高度阈值按它算（ADR 0174，见 [shared-map.md](shared-map.md)）。

为什么需要它：页面被缓存时 DOM 移出文档，`ResizeObserver` 量到 0；恢复时它要到下一帧才重新量，这一帧按 0 排的界面会闪一下（手机宽度的排法退回常规、状态栏去掉经纬度、测量标签翻到另一边、资源面板两区重新分）。浏览器测试 `use-shown-element-size.browser.test.tsx` 在真实的 `ResizeObserver` 上对比：再次激活的那一刻，`useElementSize` 读到 0，它读到原来的尺寸。

被缓存的页面（现在是现状底图）里量尺寸一律用它，不直接用 `useElementSize`；不在 `KeepAlive` 里时两者完全一样。

## 测试

| 文件 | 内容 | 环境 |
|---|---|---|
| `style-binder.test.ts` | 初始提交、同一轮的跨分组修改、晚一轮时的拒绝与收敛、推导失败时整批跳过、缓存、重复绑定、释放 | Node |
| `provide-map.test.tsx` | 必须在 setup 中调用、初始值早于子组件 setup、挂载后绑定抛错、卸载顺序、卸载路径上的错误、组名的类型检查、默认的错误输出；工具的登记、挂载后登记抛错、重复或 `browse` 时这一次都不登记 | jsdom |
| `MapCanvas.test.tsx` | 用完整快照创建视图、页面的 class 不冲掉 MapLibre 的 class、视图状态的变化（视图入口只在 `ready` 时有值）、受限入口（只有 `kind`、`pick`、`project`、`queryRendered`，移动相机经相机操作）、只读引用、`whenReady` 的各种结局、`useCamera` 的订阅与取消、先释放视图后释放会话、运行中的错误、画布的数量限制、失败原因、引擎失败后的重试；受限入口的 `pick`、`project`；工具通过上下文激活和退出、`activeTool` 只读、地图上的点击经视图交给工具 | jsdom |
| `context.test.ts` | 卸下视图后旧视图的事件不再改变状态、卸下的不是当前视图时不做任何事；悬浮元素的登记、注销与现量现算，相机控制 `fitBounds` 的默认 padding、`reveal` 的新中心以及不动的几种情况，`useMapOverlay` 不在作用域里时抛错；`activeTool` 跟随工具模型、上下文释放后不再跟随；`selection` 从会话已有的选择开始、跟随会话，`select`、`clearSelection` 写进会话，释放后不再跟随；`view` 的渲染要素查询原样转发；视图入口只在 `ready` 时有值；相机操作：开始时作废上一次、读当前的不开始新的且是同一个对象，就绪时同步执行、没就绪时等到就绪（暂停不算）、期间有新的操作时放弃、引擎失败后重试和样式失败后恢复都照样执行、挂上已就绪的视图时执行、只能 `run` 一次且不重放、已作废和上下文释放后不执行、地图刚就绪时旧操作先执行新操作后执行、回调里开始的新操作立即执行、相机控制过期后抛错和作废后不生效、回调出错交给 `onError`、等待的监听在执行和作废和释放时移除；`whenReady` 返回前 `signal` 中止、视图被卸下；鼠标位置：一帧只更新一次、取最后的位置，按下也算移动、按键不算，离开画布为 null，视图不在就绪时不跟踪，失败、卸下、上下文释放时清空并取消那一帧，不是当前视图的输入不算（用手动推进的下一帧） | Node |
| `overlay.test.ts` | 占用与间隔、同一边取最大、不算的元素、画布的位置、横向和纵向的下限、选项；`revealOffset` 的挡住判断（含间隔、只看方框）、平移量和画布的位置 | Node |
| `overlay.browser.test.tsx` | 真实的布局和 MapLibre（ADR 0040）：登记的面板按实际尺寸算进留白（左 352），不传 `padding` 的 `fitBounds` 把范围放在面板右边的区域里、并贴满可视区域的一边。jsdom 里元素的尺寸都是 0，5A.3 起这一点只在开发页手动验证过 | Chromium 无界面版 |
| `use-page-active.test.tsx` | `KeepAlive` 停用时为 false、激活时回到 true；不在 `KeepAlive` 里时一直为 true | jsdom |
| `use-shown-element-size.browser.test.tsx` | 真实的 `ResizeObserver`：再次激活的那一刻 `useElementSize` 读到 0，它读到原来的尺寸 | Chromium 无界面版 |

- 推导失败的用例用 `await expect(nextTick()).resolves.toBeUndefined()` 等待：异常冒出侦听器时，失败落在断言上，而不是测试本身报错
- `MapCanvas.test.tsx` 注入实现 `MapLike` 的假地图（`MapLike` 等类型从 `@mx/map-core` 导出），走真实的 `MapLibreView`；`context.test.ts` 用一个实现 `MapView` 的假视图，测 `MapLibreView` 本身覆盖不到的情况
- 画布与上下文逐一改坏 20 处，19 处由断言发现。"卸载时先卸下再释放"改成先释放后卸下测不出来：两步都是同步的，等待者的回调在微任务里才执行，侦听器也在之后才运行，看到的都是最终结果，这个顺序不影响行为。"卸下时不取消订阅"起初也没有被发现：`MapLibreView` 释放时会清空自己的监听，碰巧不出问题；`MapView` 接口并不保证这一点，补了 `context.test.ts` 后由断言发现
- 5A 之后的三处修复（`whenReady` 绑定视图实例、初始定位改为第一次就绪时、错误上报的包装）逐一改坏 9 处，起初 2 处没被发现："返回前不确认仍是当前视图"当时以为测不到（5B 之后找到了稳定的测法，见上）；"初始定位不停止侦听"是页面测试的场景不对（就绪后收到 `error` 只上报、状态不变，侦听器根本没被触发），改成画布重建后再次就绪才测出来
- 失败原因与重试（连同 map-core 的 `failure` 和 `shared/map` 的提示）逐一改坏 14 处，全部发现；"重试时不释放旧视图"起初是挂上新视图时抛错、不是断言失败，等待重试的那一步改成 `resolves` 断言后由断言发现
- 定位可视区域逐一改坏 16 处，起初有 2 处没被发现："不检查是否相交"（画布外的元素算出的占用本来是负数，被限制到 0；补了"登记为左、但整个在画布下方"的用例）和"不随作用域注销"（组件卸载时模板引用变为空，元素本来就不算；补了登记外部元素的用例）。补上后全部由断言发现
- 相机操作对象（5C.0d，ADR 0039）逐一改坏 21 处，20 处由断言发现；"执行前不再确认操作没被作废"是等价改动：作废时中止监听已经同步把它移出槽位，执行时不可能拿到作废的操作，这行检查按 ADR 规则 5 保留。检查等待的监听有没有移除时，用 `vi.spyOn` 记下 `AbortSignal` 的 `addEventListener`、`removeEventListener`（照常调用原方法），比较两边的调用
- 鼠标位置（5D.3）逐一改坏 6 处（一帧里安排多次、离开画布不清空、视图不在就绪或卸下时不清空、不看输入来自哪个视图、释放时不退订），全部由断言发现
- 提交器与 `provideMap` 逐一改坏 15 处实现（逐组提交、只跳过失败的分组、不把异常变成值、重复报告、校验失败也更新记录、初始值不立即提交、挂载后仍可绑定、重复检查不先整体检查、释放后不停止侦听、同步侦听、共用一次推导、在 `onScopeDispose` 里释放会话、卸载时不捕获异常、在 `onMounted` 才提交、不检查是否在组件中），全部由断言发现
