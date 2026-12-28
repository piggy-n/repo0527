# 图标（@mx/icons 与 SvgIcon）

相关决策：ADR 0014
对应目录：`packages/icons/`（通用部分）、`apps/yzt/src/assets/icons/`（项目的图标文件）、`apps/yzt/src/shared/icons/`（项目的图标组件与注册表）

## 怎么用

```tsx
import { SvgIcon } from '@/shared/icons/SvgIcon';

<SvgIcon name="nav-current-map" />                      // 大小 1em，颜色跟随父元素的 color
<SvgIcon name="nav-current-map" size={20} />            // 数字按 px；也可以写字符串，如 "2em"
<SvgIcon name="nav-files" color="var(--color-danger)" />
<SvgIcon name="nav-arrow-color" rotate={-90} />         // 方向类图标可以复用
<SvgIcon name="nav-files" title="文件管理" />            // 有 title 时 role="img"，读屏软件会读出；没有时 aria-hidden
```

- `name` 的类型是全部图标名的联合类型，写错名字时类型检查报错
- 颜色建议通过父元素的 CSS `color` 控制，和文字保持一致；只有单个图标要特殊颜色时才传 `color`，并使用令牌
- 需要遍历全部图标时用 `iconNames`，类型是 `IconName[]`
- Element Plus 组件的图标属性（如 `prefixIcon`）继续使用 `@element-plus/icons-vue`，业务图标用 `SvgIcon`

## 怎么添加图标

驾驶舱 `dashboard-*` 共 21 个 SVG，统一经 SvgIcon 使用，不引用 PNG 蒙版或字体字符图标。四分类和区块标记采用用户 2026-10-22 提供的五份 SVG；均值、折线、柱状图、雷达图采用项目自绘，24 × 24、描边 1.5；综合分析驾驶舱的六个一级指标照四分类的风格自绘：24 × 24 的实心剪影（`currentColor`），细节做成镂空，大小、粗细和四分类相当，选中时随按钮文字变白；指北针是项目自绘的多色素材（见下表）。下载、放大和分类箭头沿用项目 SVG；两个时间轴方向按钮沿用旧版已授权 SVG 并规范化，多色素材以 `-color.svg` 命名以保留渐变。通用勾选和关闭复用既有图标；素材名称对应见 [驾驶舱模块](city-dashboard.md)，图表操作按钮见 [dashboard](dashboard.md) 的 `ChartActions`。

| 图标 | 图形 | 用途 |
|---|---|---|
| `dashboard-average` | 淡色柱形配贯穿横线 | 均值线开关 |
| `dashboard-bar` | 三根实心柱和底线 | 切换为柱状图 |
| `dashboard-line` | 折线和实心折点、底线 | 切换为折线图 |
| `dashboard-radar` | 五边形外网（描边 1.5）、半透明辐条和一个实心数据面 | 切换为雷达图（2026-11-16 为综合分析驾驶舱加入，图表类型有三种时的按钮组） |
| `dashboard-livability` | 带烟囱的房子，中间镂空一颗心 | 一级指标「生活宜居便利性」（以下六个都是 2026-11-16 为综合分析驾驶舱加入，左栏一级指标的 `IconOptionList`） |
| `dashboard-public-resources` | 人形（头和肩）站在一本打开的书后面 | 一级指标「公共资源人均享有度」 |
| `dashboard-public-services` | 天平：立柱、横梁、底座，两端托盘等高 | 一级指标「公共服务均衡普惠性」 |
| `dashboard-urban-safety` | 盾牌，中间镂空对勾 | 一级指标「城市安全韧性」 |
| `dashboard-transport` | 三个环形节点由粗线两两相连 | 一级指标「交通网络通达性」 |
| `dashboard-building` | 高低两栋楼，窗户镂空，脚下一条地面线 | 一级指标「建筑与住宅规模结构合理性」 |
| `dashboard-compass-color` | 48 × 48：白色圆底、淡蓝描边 `#b2d5fd`、内圈 `#d3e7ff`，北针两种明度的蓝（左 `#1674e8`、右 `#4facfd`）显出立体感，南针淡蓝 `#b2d5fd`，北针上方是蓝色的 N（`#1674e8`，路径，不用 `<text>`），东、南、西三个淡蓝刻度；色值都取驾驶舱样式里已有的（dashboard.md 的"边界"）。针的中心就是圆心和 viewBox 中心，`SvgIcon` 的 `rotate` 绕圆心旋转 | 综合分析驾驶舱地图右上角的指北针，跟着地图转；多色，不随 `color` 变化 |

城市国土空间监测指标AI计算（原名指标智能推演）`simulation-*` 共 11 个（年份、监测范围、监测指标、参数、覆盖率类、人均类，以及计算步骤的条件解析、数据准备、数据核查、空间分析、指标计算；原来的 AI 闪光图标 S14 删除，AI 统一用 `shared/chat-avatar` 的机器人头像，ADR 0109），取自用户确认的第二版原型，项目自绘，24 × 24、描边 1.5；评价分级、结论生成复用 `dashboard-bar`、`menu-report`，拖动手柄、关闭、面板收起展开复用既有图标。

1. 把 SVG 放进 `apps/yzt/src/assets/icons/`，文件名随意（例如设计导出的 `UserAvatar.svg`、`map_layer.svg`）
2. 开发服务器开着时会自动处理；没开时在 `apps/yzt` 下运行 `pnpm icons`
3. 处理结果：
   - 文件名改为短横线命名：`UserAvatar.svg` → `user-avatar.svg`，组件里写 `name="user-avatar"`
   - 内容被规范化（见下文），原地写回
   - `src/shared/icons/icons.json`（注册表）自动更新
4. 提交图标文件和 `icons.json`

需要保留原有颜色的多色图标（例如标志），文件名以 `-color` 结尾，例如 `brand-logo-color.svg`；项目中的实例是顶部导航的下拉箭头 `nav-arrow-color`（渐变）。

中文文件名无法自动转换，会报错并提示手动改名。

### 转换后重名

不同的文件名可能转成同一个名字，例如 `MapLayer.svg`、`map_layer.svg` 和 `map-layer.svg` 都是 `map-layer`。处理方式：

- 其中有一个已是规范名（`map-layer.svg`）时，它照常处理；其余文件报错、不改名，由人决定改成别的名字还是删掉
- 都不是规范名时全部报错、跳过，工具不替人决定保留哪一个

查重在改动任何文件之前完成。阶段二的实现是边改名边查重：目录里已有 `map-layer.svg` 时放进 `MapLayer.svg`，`MapLayer.svg` 按排序先被处理并改名为 `map-layer.svg`，`renameSync` 遇到已存在的目标会直接覆盖（Windows 上也一样），原有素材就被替换了，报错反而指向被覆盖的文件。阶段三开始前复现并修复，回归测试见 `sync.test.ts` 的"不覆盖已有文件"。

## 规范化做了什么

由 `packages/icons/tools/normalize.ts` 用 SVGO 完成，重复运行结果不变：

| 处理 | 原因 |
|---|---|
| 去掉 `width`、`height`，只保留 `viewBox`（缺少时由 width、height 换算） | 大小由组件的 `size` 或字号控制 |
| 单色图标的所有颜色改为 `currentColor` | 颜色跟随外部的 `color` |
| `-color` 结尾的图标保留原色 | 多色图标 |
| 删除 `<title>`、注释、元数据、编辑器信息 | 无障碍文本由组件的 `title` 提供 |
| 删除 `<script>` 和 `onclick` 等事件属性 | 组件用 `innerHTML` 渲染，必须保证内容安全 |
| `<style>` 中的样式先内联到元素上，再删除 `<style>` | 内联 SVG 中的 `<style>` 会作用于整个页面 |
| 删除 `class`、`data-*` | 样式已内联，不再需要 |
| `id` 加上图标名前缀 | 多个图标内联在同一页面时，渐变、裁剪路径的 id 不能重复 |
| 根元素的 `fill`、`stroke`、`stroke-width` 等记入注册表的 `attrs` | 描边图标依赖根元素上的 `fill="none"`、`stroke`，渲染时要还原 |

例如旧项目的 Toolbar 图标：

```
处理前：<svg ... width="24" height="24" fill="none" stroke="#303133" stroke-width="1.8" ...>
处理后：<svg ... viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ...>
```

## 自动化与检查

| 时机 | 做什么 |
|---|---|
| 开发服务器启动、图标目录有变化 | `iconsPlugin` 自动处理，出错只打印，不影响开发服务器 |
| `pnpm icons` | 手动处理（`yzt-icons` 命令，由 `@mx/icons` 提供） |
| `pnpm build` | 构建开始时处理一次；有无法处理的文件（如中文名）时构建失败 |
| `pnpm test`（CI 也会运行） | `apps/yzt/tools/icons/icons.test.ts` 以检查模式运行，有未处理的文件或注册表过期时失败，并提示运行 `pnpm icons` |

测试模式下不启用插件：测试只检查已提交的结果，不在运行测试时改动源文件（与系统名称的轮廓相同）。所有输入都在仓库中，所以 CI 能完整检查。

工具写出的文件都是 LF 换行。Windows 上 git 的 `core.autocrlf=true` 会在检出时把它们改成 CRLF，所以比较已有文件时先把 CRLF 统一成 LF；否则全新 clone 后检查会把所有图标误报为"未处理"（阶段二用 CRLF 副本复现并修复，有回归测试）。

### 同时开着多个开发服务器

每个开发服务器都会监听图标目录。阶段二实测：同时开着两个时，一个先把文件改了名，另一个再改名就会遇到"文件不存在"；最初这个异常让开发服务器直接退出。现在的处理：

- `syncIcons` 处理某个文件时发现它已经不存在（ENOENT），直接跳过：改名后的文件会触发下一次同步
- 插件在监听回调中捕获所有异常，只打印，不向外抛出
- 连续触发的事件合并成一次处理（100 毫秒防抖，`lodash-es` 的 `debounce`）

这个场景的回归测试见 `packages/icons/tools/sync-race.test.ts`：它通过 `syncIcons` 的 `fileSystem` 参数把改名替换成"文件已不存在"。这里没有用 `vi.mock('node:fs')`：实测它只替换了测试文件自己导入的 `fs`，被测模块仍然使用真实的 `fs`。

## 包的结构

```
packages/icons/
├─ src/                          浏览器端，入口 @mx/icons
│  ├─ index.ts
│  ├─ create-icon-component.tsx  图标组件工厂
│  └─ icon.module.css            基础样式（1em、inline-block、基线对齐）
└─ tools/                        Node 端，入口 @mx/icons/tools，不会进入浏览器产物
   ├─ index.ts
   ├─ naming.ts                  文件名 → 短横线命名
   ├─ normalize.ts               SVGO 规范化
   ├─ sync.ts                    处理整个目录、生成注册表、检查模式
   ├─ vite-plugin.ts             自动处理
   └─ cli.ts                     yzt-icons 命令
```

应用侧：

| 文件 | 作用 |
|---|---|
| `apps/yzt/src/assets/icons/*.svg` | 规范化后的图标文件 |
| `apps/yzt/src/shared/icons/icons.json` | 生成的注册表：`{ 名字: { viewBox, attrs?, body } }` |
| `apps/yzt/src/shared/icons/SvgIcon.ts` | `createIconComponent(icons)` 得到的项目图标组件、`IconName`、`iconNames` |
| `apps/yzt/src/shared/icons/icon-image.ts` | 画进画布用：`iconMarkup(name, size, color?)` 拼出和 SvgIcon 属性相同的 SVG 文本，`loadIconImage` 把它解码成图片（驾驶舱导出图片里的指北针）；页面上仍用 SvgIcon |
| `apps/yzt/tools/icons/paths.ts` | 图标目录与注册表的位置，插件和检查测试共用 |
| `apps/yzt/tools/icons/icons.test.ts` | CI 中的检查 |

## 设计理由

- **工厂函数**：图标数据通过参数传入，包不依赖任何具体图标，可以在其他项目复用；同时 `name` 的类型来自注册表的键
- **函数签名写法定义组件**：`defineComponent((props: IconProps<Name>) => ..., { props: [...] })`，props 的类型由参数决定，适合泛型组件，避免了 `PropType` 在泛型下的类型断言
- **内联 `<svg>` 而不是雪碧图**：不需要把所有图标注入页面 DOM，也不依赖已不维护的 `vite-plugin-svg-icons`。所有注册的图标都会打进包里（2026-09-30 的 10 个图标，注册表约 14 KB，gzip 后约 5 KB），几十个图标可以接受；图标数量增长到上百个时，再考虑按需加载
- **注册表是生成的 JSON**：TS 能从 JSON 推断出每个键，所以不需要生成 TS 代码，也避开了生成代码的格式和 lint 问题
- **两个入口**：`@mx/icons` 只含浏览器代码；SVGO 等 Node 代码在 `@mx/icons/tools`，已验证生产产物中不含 SVGO

## 当前的图标

| 图标 | 来源 | 使用位置 |
|---|---|---|
| `nav-*`（7 个导航图标）、`nav-arrow-color` | UI 提供（2026-09-30） | 顶部导航、下拉箭头，见 [layout.md](layout.md) |
| `auth-user`、`auth-lock` | fzjc 项目（最初作为样例引入） | 登录表单的输入框前缀、用户菜单的头像 |
| `map-*`（地图工具栏的 15 个：业务组 11 个、基础组 4 个） | Tabler Icons 3.49.0（MIT），见下文"第三方图标"；`map-boundaries`、`map-compass-color` 是自制的 | 地图页的业务组和基础组（ADR 0053 第 7 节） |
| `geometry-*`、`drag-handle`、`splitter-handle`、`panel-*`、`close`、`info` | 同上 | 资源图层面板（5D.2） |
| `arrow-left`、`focus`、`warning` | 同上 | 点选详情（5D.6） |
| `copy`、`location-pin` | 同上 | 位置信息的复制、坐标定位点的图钉（5D.7） |
| `layer-opacity`、`symbol-settings` | 项目自绘，24 × 24、描边 1.5 | 资源透明度入口、图例配置入口（ADR 0066） |
| `map-boundaries` | 项目自绘，24 × 24、描边 1.5 | 行政区标签入口，位于图例上方（ADR 0070）；用不规则区域轮廓与内部边界区分区划定位的折叠地图图标 |
| `map-basemap-none` | 项目自绘，24 × 24、描边 2 | 「无底图」缩略图的圆圈斜杠，显示尺寸 32、中性文字色，预留右下标签空间，选项和入口共用 |
| `resource-*`（19 个） | 旧项目 `6b4799b` 的资源目录素材外形转写为 SVG，含缺省图标 | 资源管理目录；已知文件名优先、名称回退，`SvgIcon` 统一呈现，见 [资源管理模块](resource-management.md) |
| `resource-urban-monitoring`、`resource-land-change`、`resource-three-zones` | 项目自绘，24 × 24，实心为主、线条描边 1.6，和上面的 `resource-*` 一致（2026-11-02） | 资源管理目录的城市国土空间监测、国土变更、三区三线；按名称指定，优先于旧图标文件名 |

2026-09-30 清理了只在主题预览页演示中用到的样例：`bell-solid`（fzjc）、`toolbar-map`、`toolbar-move`（旧项目的 Toolbar）、`sample-pin-color`（自制的多色样例），主题预览页改用上面的正式图标演示。消息铃铛迁移时使用 UI 提供的图标；地图工具栏在 5D.1 改用下面的开源线性图标（用户决定先用开源图标，有更合适的再替换个别图标）。

### 第三方图标

地图页的图标来自 [Tabler Icons](https://tabler.io/icons) 3.49.0（`@tabler/icons`，2026-10-05 发布，MIT 许可，版权 Paweł Kuna）。许可原文在 `apps/yzt/src/assets/icons/LICENSE-tabler-icons.txt`，和图标放在一起；图标工具只处理 `.svg`，这个文件不受影响。

- 只取用到的单个 SVG，不安装整个包：从 jsDelivr 下载 `icons/outline/<名字>.svg`
- 文件按用途命名，不用 Tabler 的名字，以后换图不用改代码
- 根元素的描边宽度由 2 改为 1.5（ADR 0053 第 7 节，和面板里 Element 图标的粗细接近）；其余由规范化处理（颜色本来就是 `currentColor`，去掉 `class`）。Tabler 每个图标开头有一条 `stroke="none"` 的占位路径，画不出东西，原样保留

| 文件 | Tabler 图标 | 用途 |
|---|---|---|
| `map-move` | `hand-move` | 移动 |
| `map-pick` | `click` | 点选 |
| `map-measure-distance` | `ruler-2` | 测距 |
| `map-measure-area` | `shape` | 测面 |
| `map-clear` | `eraser` | 清除 |
| `map-region-locate` | `map-search` | 区划定位 |
| `map-coordinate-locate` | `map-pin` | 坐标定位 |
| `map-zoom-in` | `plus` | 放大 |
| `map-zoom-out` | `minus` | 缩小 |
| `map-default-view` | `home` | 默认视角 |
| `map-compass-color` | 自制（ADR 0058） | 基础组的指北针：北半 `#E64B4B`、南半 `#9AA5B8`（`--color-danger`、`--color-text-placeholder` 的色值），多色图标不随令牌变化 |
| `geometry-polygon` / `geometry-line` / `geometry-point` | `polygon` / `line` / `circle-dot` | 资源的几何类型：面、线、点 |
| `drag-handle` | `grip-vertical` | 拖动排序的手柄 |
| `move-up` / `move-down` | 自制（2026-10-28 由 `arrow-up` / `arrow-down` 换成实心三角，ADR 0102） | 资源图层面板的上移、下移（ADR 0096）：24 × 24 里宽 14、高 8 的三角，描边 1.5 圆角 |
| `splitter-handle` | `menu-2` | 可拖动的分割线中间的手柄 |
| `panel-collapse` / `panel-expand` | 自制（2026-11-23 由 `layout-sidebar-left-collapse` / `-expand` 换成双箭头，用户要笔画少、好认） | 收起、展开左侧的面板（资源图层、漫游、数据查询、监测指标）：双左箭头 «、双右箭头 »，两道折线高 12、相隔 7，描边 1.5 |
| `close` | `x` | 取消勾选、关闭 |
| `info` | `info-circle` | 带提示的信息图标 |
| `status-error` | 自制（ADR 0059） | 图层列表里的错误状态（资源、模型加载失败）：实心圆，感叹号镂空，颜色由 `--color-danger` 给 |
| `status-warning` | 自制（ADR 0059） | 图层列表里的警告状态、状态栏前请求状态按钮的失败（ADR 0171）：实心三角，感叹号镂空，颜色由 `--color-warning` 给 |
| `status-zoom` | `zoom-in` | 图层列表里的说明状态（当前级别不显示） |
| `status-info` | 自制（2026-11-23，照 `status-error` 上下翻过来） | 资源详情里接口查不到、用地图上的属性时，说明行后面的提示图标：实心圆，i 镂空，颜色跟随文字 |
| `map-legend` | `list-details` | 右上工具栏末尾的图例入口（ADR 0066） |
| `map-print` | `printer` | 业务组的地图打印入口（ADR 0174） |
| `check` | `check` | 选中的标记（底图缩略图右上角的勾） |
| `arrow-left` | `arrow-left` | 返回（点选详情的"返回列表"） |
| `focus` | `focus-2` | 定位到要素 |
| `warning` | `alert-triangle` | 警告、出错的提示条 |
| `copy` | `copy` | 复制 |
| `location-pin` | `map-pin`（实心，`icons/filled/`） | 坐标定位点的图钉；实心图标的根元素是 `fill="currentColor"`，没有描边 |
| `header-bell` | `bell` | 顶栏右侧的消息按钮（2026-10-27 加入，消息弹框原型在用） |
| `menu-audit` / `menu-report` | `clipboard-check` / `report-analytics` | 系统管理页面内导航的资源审核、统计报表（数据下载的统计报表也用 `menu-report`） |
| `menu-list` | `list-details` | 数据下载页面内导航的数据列表（2026-11-02 加入，ADR 0127） |
| `menu-dictionary` | `book-2` | 系统管理页面内导航的字典项管理；字典分类树和关联字典弹窗里分类节点前的图标（2026-11-29 加入） |
| `draw-rectangle` / `file-upload` | `marquee-2` / `file-upload` | 数据查询空间选择方式的框选、shp 导入（2026-10-28 加入；多边形沿用 `geometry-polygon`，行政区沿用 `map-region-locate`） |
| `vertex-edit` / `undo` / `trash` | `edit` / `arrow-back-up` / `trash` | 自定义范围弹窗的编辑节点、撤销、删除节点（2026-10-31 加入，ADR 0121）；`trash` 统一用于全站各处的删除与清空（树行尾删除、图层/服务删除、数据查询左右面板清空与删除、AI 历史对话删除，2026-12-28 统一） |
| `tree-node-add` / `tree-node-edit` | `plus` / `pencil`（描边 1.5，和 `trash` 一致；`layer-add` 也是加号，但描边 2、按图层面板的用途起名，不复用） | 资源目录树、字典分类树的行尾新增、编辑（2026-11-29，需求要求编辑换成笔画更简洁的图标），见 [theme.md](../design/theme.md)"树的行尾操作"；`tree-node-edit` 也是资源模块"编辑"按钮的图标（2026-12-01） |
| `tree-node-transfer` | `folder-symlink`（描边 1.5） | 资源目录的调入资源（2026-12-01 在行尾，2026-12-07 起在目录设置弹窗里），箭头进文件夹；`folder-down` 的箭头在外面朝下，像下载，没用 |
| `tree-node-settings` | `settings`（描边 1.5） | 资源目录树的行尾设置（2026-12-07），打开目录设置弹窗 |
| `layer-add` / `layer-remove` | `plus` / `x`（2026-11-22 用户确认添加换成加号：原来是勾，和已加入的绿勾 `layer-added` 同一个图形，分不清动作和状态，`layer-added` 2026-11-24 换成复选框后删掉；2026-11-15 定的勾和叉先后取代过改绘的地图加减、简约的加减号）；`layer-remove` 的图形和 `close` 相同，按用途另起名字，以后换图形只改这两个文件；描边 2（2026-11-16 用户要求加粗，比别的面板图标粗） | 资源图层面板的添加到当前地图、从当前地图移除（ADR 0157）：资源的标题和分类的行尾、图层的行尾、右键菜单（图层工具栏最右的移除 2026-11-24 换成过滤，ADR 0173） |
| `tree-expand-all` / `tree-collapse-all` | 自绘，仿 `selector`：箭头向外、向内 | 资源的全部展开、全部收起（ADR 0157），和上移、下移的三角区分开 |
| `move-top` / `move-bottom` | 自制：和 `move-up` / `move-down` 同样的实心三角，加一条到头的横线 | 图层的置顶、置底（ADR 0157） |
| `eye` / `eye-off` | `eye` / `eye-off` | 图层右键菜单的显示、隐藏 |
| `layers-shown` / `layers-hidden` | 自绘，两个错开的勾选框；隐藏的没有勾 | 图层列表顶部的全部显示、全部隐藏（用户 2026-12-13 在图层叠放、眼睛、勾选清单、双层勾选框里选的） |
| `model-3d` / `roam-walk` | `box` / `walk` | 图层列表里三维模型的图标、行内的漫游按钮（ADR 0157） |
| `model-covered` | 自绘：`model-3d` 加一道斜线，照 Tabler 的 `*-off` 图标在斜线一侧断开 | 图层里会把模型盖住的资源，名称后面的橙色图标（ADR 0161，2026-11-16 取代文字"盖住模型"） |
| `layer-filter` | `filter` | 图层的要素过滤：工具栏图例后面、右键菜单的"过滤"、过滤着的行名称后面的主色漏斗（ADR 0173；图例里不再放漏斗，ADR 0175） |
| `readout-pointer` / `readout-center` | 自绘，仿 `pointer`（鼠标指针）/ `focus-2`（和 `focus` 同一个图形，按用途另起名字） | 状态栏经纬度前面的图标：鼠标所在位置、画布中心（ADR 0171，取代文字"中心"） |
| `readout-eye-height` / `readout-eye-below` | 自绘：地面线加向上、向下的箭头 | 三维状态栏的视点高度、视点在地表以下（ADR 0171） |
| `readout-bearing` / `readout-pitch` | 自绘：顺时针的圆弧加箭头 / 地面线和斜线夹一个角 | 状态栏的旋转、俯仰（ADR 0171） |
| `preset-save` / `preset-list` / `pin` / `star` / `clock` | 自绘（24 × 24、描边 1.5、圆角端点，2026-12-28 加入）：带加号书签 / 极简方案册 / 图钉 / 轻盈五角星 / 时钟 | 数据查询面板顶栏的保存当前方案、查询方案入口，以及方案浮层卡片的置顶、收藏星标、历史时间 |

以后再加 Tabler 的图标照同样的做法，并补进这张表。

删除图标后，开发服务器开着时注册表会自动更新；没开时运行 `pnpm icons`。代码中引用了已删除的图标名时，类型检查会报错。

## 常见问题

| 现象 | 原因与处理 |
|---|---|
| 测试报"图标尚未处理" | 放了新图标但没有处理，或注册表过期。运行 `pnpm icons` 后提交 |
| 构建失败，提示文件名无法转换 | 文件名含中文或特殊字符，手动改成英文 |
| 图标显示为纯色块 | 本该保留原色的多色图标没有加 `-color` 后缀，颜色被改成了 `currentColor` |
| 描边图标变成了实心 | 原文件的描边属性写在子元素上且依赖根元素的 `fill="none"`，检查注册表里的 `attrs` |
| 单色图标中的某一部分看不见 | 原稿里这部分单独着色（例如白色图标上的一道浅蓝横条），规范化后和其他部分同色。设计意图通常是"透出背景"，在原稿上把它改成所在形状的镂空（加进同一条路径，`fill-rule="evenodd"`），再交给工具处理。实例：`nav-files` |
| 图标看起来不居中 | 内容没有画在 `viewBox` 中央。在浏览器中对各个 `path` 调用 `getBBox()` 求出内容外框，把 `viewBox` 的起点平移到"外框中心减去半个宽高"。实例：`nav-resource` |
| 新加的 `bin` 命令不存在 | 在已安装的依赖上新增 `bin` 后，`pnpm install` 不会重新链接，见 `docs/config/internal-packages.md` |
