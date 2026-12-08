# 0183. 三维的地形换成 ALOS 的静态瓦片，公网、内网都默认开启

- 状态：已接受（用户 2026-12-06 定：公网、内网都用 ALOS 的静态瓦片，不再用天地图的地形，三维默认开启；DEM 里小于 -20 米的当噪声改成 0，生成后看分布再定。见 [industry-space.md](../modules/industry-space.md)"已定的事项"）
- 日期：2026-12-07
- 取代：ADR 0170 第 3 节（天地图地形）
- 修改：ADR 0170 第 4 节的开关取值（`VITE_SCENE_TERRAIN` 改成 `none` / `tiles`，加 `VITE_SCENE_TERRAIN_URL`，公网、内网都开）；ADR 0031 由 0170 补充的"三维的天地图地形"不再有

## 背景

- ADR 0170 的天地图地形一直关着，留给用户自己测；本机访问天地图被 WAF 拦，没有请求过真实瓦片。内网没有天地图，也就没有地形，贴地只能落到 0 米。
- 产业空间要在三维里看地块和楼（ADR 0181），用户提供了全省的 DEM（`JS_ALOS_DEM`）。核查（[industry-space.md](../modules/industry-space.md)"地形"）：真正的高程是 ENVI 原始栅格 `jiangsu_alos.gd`（25,200 × 21,600，int16，1 角秒，115～122°E、30～36°N）；同名的 `.tif` 是彩色渲染图，不能用。数据是 ALOS AW3D30，数字表面模型（城区、林地含地物高度），高程基准 EGM96，免费使用但要注明来源（© JAXA）。
- MapLibre 要的是墨卡托分块的 `raster-dem` 瓦片，要先转换。这台机器没有 GDAL、Python。

## 候选方案

| 问题 | 候选 | 选择与理由 |
|---|---|---|
| 地形的来源 | 天地图；ALOS 静态瓦片；两种都留 | ALOS（用户定）：内网也能有地形，不依赖公网和 key；只留一种，天地图的读取器、协议、测试删掉，代码在 git 里 |
| 转换 | 仓库里的 Node 工具；有 GDAL 的机器上 `gdalwarp` + `rio rgbify` | Node 工具 `terrain:tiles`：直接读 ENVI 的 int16，按行块读，不要 GDAL、Python，能复现 |
| 编码 | terrarium；Mapbox 的 RGB | terrarium：整到米以后 B 全是 0，压缩得好；和原来天地图协议的编码一致 |
| 级别 | 到 12 级；到 13、14 级 | 5～12 级：12 级在北纬 32° 约 32 米一个像素，和数据精度相当，更高的级别由 MapLibre 放大 |
| 粗的级别 | 每级直接从 DEM 取样；由细一级合成 | 由细一级按 1:2:1 的 3 × 3 加权平均合成：每级都从 DEM 按面积平均要反复读整个文件；合成时只留最近三行，内存小 |
| 范围 | 按省界裁；DEM 的外包框全生成 | 外包框全生成：不出空洞；数据源的 `bounds` 让框外不请求 |
| 前端怎么拿到级别和范围 | 写死在代码里；`.env` 里写几个变量；TileJSON | TileJSON：级别、范围、地址、署名跟着数据走，MapLibre 自己读；贴地取高度读同一份 |
| 前端怎么读 | 自定义协议；普通的 `raster-dem` | 普通的 `raster-dem`（`url` 指向 TileJSON）：静态文件不用转换，不用协议 |
| 噪声 | 保留负值；低于某个值改成 0 | 低于 -20 米的改成 0（用户定"生成后看分布再定"；分布见下面"生成结果"，-20 米以下只占 0.009%，负值大多在 0 到 -5 米之间，保留） |

## 决定

### 1. 生成瓦片

- 工具 `apps/yzt/tools/terrain-tiles/`（`pnpm --filter yzt terrain:tiles --input <DEM.gd>`，[commands.md](../commands.md)）：读 ENVI 头文件（只认单波段 int16 小端、bsq、经纬度），按瓦片行一次读几百行。
- 最细一级（12）按每个像素的经纬度在 DEM 上双线性取值；像素 i 在瓦片的 i/256 处，和 MapLibre 读 raster-dem 的方式一致。低于 `--floor`（-20 米）的值改成 0。DEM 范围以外是 0 米。
- 5～11 级由细一级合成。高度取整到米，编码成 terrarium 的 RGB PNG。
- 输出 `{z}/{x}/{y}.png` 和 `tiles.json`（`tiles`、`minzoom`、`maxzoom`、`bounds`、`encoding`、`tileSize`、`attribution: © JAXA`）。MapLibre 6.12 不按 TileJSON 的地址解析相对的瓦片地址，所以 `tiles` 写站点上的绝对路径（默认 `/terrain/jiangsu-alos/{z}/{x}/{y}.png`）。
- 生成结果见文末。

### 2. 前端

- map-core 的 `createTileTerrain({ url })` 给出注入视图的 `MapTerrain`：数据源是 `{ type: 'raster-dem', url, encoding: 'terrarium' }`；`heightAt` 由 `TerrariumTileReader` 读 TileJSON（一次）和最细一级的瓦片（缓存 64 块），双线性取高，`bounds` 以外是 0。视图怎样打开地形、贴地怎样用它照 ADR 0170 第 1、3 节的视图部分不变。
- app 的 `pageTerrain()` 把 `appConfig.sceneTerrain.url` 按页面解析成绝对地址，经 `MAP_TERRAIN` 注入；不再注册协议。
- 开发服务器把 `/terrain/*` 映射到 `local/terrain/`，缺的文件回 404（ADR 0141、0165 的做法）。

### 3. 开关

| 变量 | 取值 | `.env` | `.env.intranet` |
|---|---|---|---|
| `VITE_SCENE_TERRAIN` | `none` / `tiles` | `tiles` | 继承 |
| `VITE_SCENE_TERRAIN_URL` | TileJSON 的地址 | `/terrain/jiangsu-alos/tiles.json` | 继承 |

- 只在 `shared/config/app-config.ts` 读取和校验，`tiles` 时地址必填，写错时启动就报错。
- `vite.config.ts` 的 `test.env` 仍固定为 `none`：测试不读地形瓦片。

### 4. 部署

- 瓦片不入库、不进产物；本机放在 `local/terrain/`，服务器上由 nginx 的 `/terrain/` 提供（[deployment.md](../deployment.md)"地形瓦片单独部署"）。
- 先部署瓦片，再发布前端：读不到瓦片时三维里报数据源错误，贴地按 0 米并报错。

## 后果

- 内网也有地形；贴地的模型落到 ALOS 的地面上。DSM 在城区、林地比地面高几米到十几米，楼和模型贴地时会有这个偏差；EGM96 和模型的高程基准不同，贴地按差值平移，不用知道基准。
- 署名写在 TileJSON 里，现状底图关着 MapLibre 的署名控件，要不要在别处标注待定（`docs/backlog.md`）。
- 地形挡不住模型（ADR 0170 第 5 节）不变。
- 观感、帧率、贴地对不对得上要在显卡机器上看；本机只有软件渲染。

## 生成结果（2026-12-07，本机）

- 读完整个 DEM（5.44 亿个值）用时约 15 分钟。值域 -183～1,850 米；小于 0 米的 1.165%，小于 -5 米 0.034%，小于 -10 米 0.015%，小于 -20 米 0.009%，小于 -50 米 0.002%，小于 -100 米 336 个。-20 米以下的才改成 0，水面、海岸的小负值保留。
- 各级的块数和大小：

| 级 | 块数 | 大小 |
|---|---|---|
| 5～8 | 2、4、12、36 | 共 1.2 MB |
| 9 | 121 | 3.3 MB |
| 10 | 441 | 12.1 MB |
| 11 | 1,681 | 44.8 MB |
| 12 | 6,642 | 161.7 MB |
| 合计 | 8,939 | 223.1 MB |

- 抽查 12 级瓦片和同一经纬度的 DEM 原值：南京新街口 18／19 米，紫金山 332／335 米，太湖 2／2 米，山东境内 264／265 米（差的是 32 米一个像素的插值）。
