# 0199. 区划定位仅裁切业务图层：GPU 显存底图快照与原生掩码硬件合成

- 状态：已接受（用户 2026-12-24 确认：采用方案一 + 粒度 A，三维模型与资源标注、高亮跟随裁剪，不重建数据源，粒度 B 记入待办）
- 日期：2026-12-24
- 修改：ADR 0051 第 2 节（区划外由不透明遮白改为仅裁切业务图层、保留底图与顶层注记）、ADR 0161 第 7 节（遮罩分组挪到 `basemap-labels` 之下）

## 背景

ADR 0051 使用“世界减去区划”的反向多边形不透明遮罩（`#F3F5F8`）盖住区划外，会把底图和天地图注记一并遮白。业务要求调整为：选中行政区划后**仅裁切业务资源图层**，区划外的底图和天地图注记完整保留，且必须避免在前端对海量图斑逐一做几何求交，确保缩放、拖拽和切换区划流畅。

源码核查 `maplibre-gl@6.12.0` 与实测表明：

- MapLibre 没有原生指定图层裁剪或 `clip`/`mask` 图层类型
- `within` 表达式只支持 `Point` 与 `LineString`，对 `Polygon` 直接返回 `false`；`distance` 表达式在瓦片解析时逐线段求交，单张高密地类图斑瓦片耗时数十秒
- 朴素 WebGL Stencil Mask（前置自定义图层写入模板缓冲）对 MapLibre 原生图层无效：`fill`、`line` 切换数据源时 `renderTileClippingMasks` 用 `0xFF` 覆盖全部 8-bit 模板缓冲，`symbol`、`circle`、`terrain` 和不透明 `fill-extrusion` 显式关闭 `STENCIL_TEST`
- Depth Buffer 掩码在存在 3D 图层（`fill-extrusion`、`scene-layer`）或地形时会因 `opaquePassCutoff` 关闭深度测试而漏画 `symbol`、`circle` 及 3D 层以上的业务层
- 瓦片协议拦截（`addProtocol` + Worker MVT 裁剪）在低中级别几乎全部可见瓦片均为边界瓦片，单张 6 MB 高密瓦片布尔裁剪成本过高，且因 MVT 预先按瓦片方框切割，纯前端无法精确判定跨瓦片要素是否 100% 位于区划内

## 候选方案

| 方案 | 结论与理由 |
|---|---|
| GPU 显存底图快照 + 原生区划掩码硬件合成（方案一） | 采用：像素级 `O(1)` 开销与图斑数无关；复用 MapLibre 原生 `fill` 绘制区划本体掩码，天然兼容 2D 墨卡托、3D Globe 球面细分、3D 地形 RTT 贴地、多部件与洞中岛、多时相卷帘和地图截图；不改后端、不引入新依赖 |
| Depth Buffer 深度掩码 | 否决：三维拉伸、三维模型与三维地形下会大面积漏画 |
| 瓦片协议拦截（`addProtocol` + Worker） | 否决：z8～z12 高密边界瓦片解码与布尔求交卡顿严重，切换区划全量失效重算 |
| `deck.gl MaskExtension` / `maplibre-gl-mask-plugin` | 否决：前者无法裁 MapLibre 原生图层，后者仍遮挡底图 |
| 服务端预打标 / 动态裁剪 | 留作后续“仅保留 100% 位于区划内要素（粒度 B）”的后端配合路径，记入 `docs/backlog.md` |

## 决定

### 1. 样式模型与掩码图层

- `StyleModelOptions` / `MapSessionOptions` 新增可选 `clipFrom?: G`：声明裁剪区间从哪个分组开始，之前的分组（如 `basemap`）作为底图保留；快照与变更通知附带 `clipAfter`（`clipFrom` 之前最后一个图层的 ID）
- `region-clip` 分组挪回 `selection-labels` 之上、`basemap-labels` 之下：业务资源、三维模型（`scene-layer`）、选中高亮（`selection`）、资源标注（`resource-labels`）、模型标注（`model-labels`）和加强标注（`selection-labels`）均在裁剪区间内；底图（`basemap`）和顶层的底图注记（`basemap-labels`，含天地图注记与静态地名）、行政区边界（`boundaries`）、区划红线（`region`）、测量（`measure`）不受裁切
- `region-clip-mask` 图层改为输出区划本体标准化几何 `regionMaskGeometry`（奇偶嵌套深度，外环逆时针、洞顺时针，兼容任意层级的洞与洞中岛），带 `metadata: { 'mx:clip-mask': true }`、`fill-color: '#FFFFFF'`、`fill-opacity: 0.999`、`fill-antialias: false`；原有 `clipMask` 保留供指标推演等纯色遮罩使用
- 启用区划裁剪时，业务资源面图层（`fill`）的 `fill-opacity` 封顶 `0.999`（与卷帘 ADR 0195 一致），确保不提前进入 `opaque` pass；`line`、`circle`、`symbol`、`fill-extrusion` 不改不透明度
- 不修改数据源 `bounds`：切换区划不重建业务数据源，复用已加载瓦片缓存

### 2. MapLibre 适配器合成管线（`RegionMaskClip`）

存在带 `mx:clip-mask` 的掩码图层且二维图层未隐藏（非地下/泼溅漫游）时，由 `MapLibreView` 自动同步插入三个自定义图层（位于所有 `mx-swipe-*` 卷帘层之外）：

1. `mx-region-clip-capture-base`（插在 `clipAfter` 之后）：通过 `gl.copyTexSubImage2D` 将当前纯净底图拷贝到显存纹理 `baseTexture`
2. `mx-region-clip-capture-scene`（插在掩码图层之前）：将“底图 + 业务图层/模型”拷贝到 `sceneTexture`，清空主画布颜色缓冲为透明；开启 3D 地形时同步清空深度缓冲，保证随后的贴地掩码不被区划内 3D 建筑深度挡住并重填地形深度
3. `mx-region-clip-composite`（插在掩码图层之后）：复用主画布刚画好的 Alpha 通道（区划掩码 `m`），用两遍 3 顶点全屏大三角形硬件混合（`DST_ALPHA, ZERO` 写 `m * scene`，`ONE_MINUS_DST_ALPHA, ONE` 叠 `(1 - m) * base`）精确还原 `mix(base, scene, m)`

撤下区划、进入漫游、整体重建或销毁视图时主动释放纹理、Program 和 VAO；`webglcontextlost` 时重置句柄并在恢复后按需重建；地图截图 `snapshot()` 若显式省略包含掩码图层的分组，临时暂停三个合成层。

### 3. 裁切粒度

- 本次落地粒度 A（仅保留区划内部分，像素/几何裁剪），与 ADR 0051 点选/框选口径保持一致
- 粒度 B（仅保留 100% 位于区划内的完整要素）因 MVT 瓦片预先按瓦片方框切割、纯前端无从获知跨瓦片要素完整归属，暂不开发，记入 `docs/backlog.md`，待后续后端预打标 `within_region_codes` 后前端仅以属性过滤表达式承接

## 后果

- 选中区划时区划外底图和天地图注记完整保留，仅裁切业务资源、三维模型、高亮和业务标注，且缩放、拖拽、切换区划帧率开销为常数级（`O(1)` 像素拷贝与全屏混合）
- 2D 墨卡托、3D Globe、3D 地形、3D 拉伸、多时相卷帘与地图打印导出全链路兼容
- 依赖 MapLibre 6.12 的 `translucent` pass 顺序、`opaque` pass 阈值（`fill-opacity < 1`）与地形 RTT 栈分界行为，由 `@mx/map-core` 的真实浏览器契约测试（`region-mask-clip.browser.test.ts`）守护升级
- 像素级裁剪下，压在区划边界线上的点图标和业务文字会沿边界线截断，与原遮罩行为一致
