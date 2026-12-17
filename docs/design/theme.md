# 主题落地：设计令牌与 Element Plus 映射

对应文件：`packages/theme/src/`（`@mx/theme`，令牌、Element 主题、全局基础样式，ADR 0143）；`apps/yzt/src/app/styles/`（字体声明和样式入口）
规范原文：[color-and-typography.md](color-and-typography.md)

规范是**参考**而不是硬性要求（2026-09-29 确认）：色值、字号、阴影优先取自规范；规范和 Element 的交互风格冲突时（例如悬停方向），优先和 Element 保持一致。

## 分层

```
规范令牌   --color-*、--font-*、--line-height-*、--shadow-*、
           --space-*、--radius-*                                tokens.scss
   ↓ 映射
Element    --el-color-*、--el-text-color-* ……                  element-theme.scss
   ↓
页面与组件  只写 var(--color-*) 等令牌
```

| 文件 | 内容 |
|---|---|
| `tokens.scss` | 规范中的全部令牌，输出到 `:root` |
| `element-theme.scss` | 把令牌映射到 Element 的 CSS 变量 |
| `base.scss` | `body`、滚动条等全局基础样式 |
| `_index.scss` | 包的 Sass 入口（`@use '@mx/theme'`），按上面的顺序加载 |
| `apps/yzt/src/app/styles/fonts.scss` | 字体声明。留在应用：字体文件不入库，地址依赖应用的 `public`（ADR 0012、0013）；`--font-family-base` 只写字体名，没有字体文件时回退到后面的字体 |
| `apps/yzt/src/app/styles/index.scss` | 应用的样式入口：先 `fonts`，再 `@mx/theme` |

`main.ts` 中必须先 import `element-plus/dist/index.css`，再 import `./styles/index.scss`。两边都在 `:root` 上定义变量，优先级相同，后加载的生效。

`@mx/theme` 的入口输出 CSS，整个应用只能由 `app/styles/index.scss` 引用一次，别的样式文件 `@use` 它会重复输出一份。它不导入 element-plus，`element-theme.scss` 只写 `--el-*` 变量和 `.el-*` 选择器；`peerDependencies` 里的 `element-plus` 声明这份样式针对哪个版本写的。

搬进包时（2026-11-05）比较过：内网构建的入口 CSS 和搬之前逐字节相同。

### 为什么用 CSS 变量作为约定

- 页面、`@mx/ui` 等组件只写 `var(--color-primary)`，不需要 import `@mx/theme` 的 SCSS，不破坏依赖方向
- 主题值只在 `tokens.scss` 定义一次，Element 的变量也引用它，改一处全局生效

色板用 Sass map 维护，是因为 Element 的部分色阶需要在编译时用 `color.mix` 计算，而 CSS 变量在编译时拿不到值。Sass map 在输出 `--color-*` 的同时供 `element-theme.scss` 读取，所以色值仍然只写一次。

## 令牌清单

规范第 7 节列出的 CSS 变量全部保留，名字不变。第 1～6 节表格里有、第 7 节漏掉的，按第 7 节的命名方式补上：

| 规范中的令牌 | CSS 变量 | 来源 |
|---|---|---|
| `primary-bg-lighter` | `--color-primary-bg-lighter` | 第 1 节 |
| 透明度梯度 0.05～0.32 | `--color-primary-alpha-5/10/12/14/28/32` | 第 1 节，数字是百分比 |
| `border-dashed` | `--color-border-dashed` | 第 2 节 |
| `bg-neutral` | 即 `--color-neutral-bg`（第 7 节已有，同一个值） | 第 2 节 |
| `bg-neutral-light` | `--color-neutral-bg-light` | 第 2、3 节 |
| `bg-mask` | `--color-bg-mask` | 第 2 节 |
| Info 不透明浅底 | `--color-info-bg-solid` | 第 3 节 |
| Success 深色文本 / 实心 / 不透明浅底 / 悬停底 | `--color-success-text`、`-solid`、`-bg-solid`、`-bg-hover` | 第 3 节 |
| Danger 深色文本 / 不透明浅底 | `--color-danger-text`、`--color-danger-bg-solid` | 第 3 节 |
| Warning 深色文本 | `--color-warning-text`（`#B46B00`） | 2026-10-28 补充：`--color-warning` 在 `--color-warning-bg` 上对比度不够，浅底上的警示文字用它（指标智能推演的确认点、待更新） |
| 极小文字 10px | `--font-size-xxs` | 第 5.2 节 |
| 行高 22 / 18 / 16px | `--line-height-base`、`-compact`、`-tag` | 第 5.2 节 |
| 登录卡片的蓝色投影 | `--shadow-primary-lg` | 第 6 节，2026-09-30 补充 |
| 内容区顶部渐变的起始色 | `--color-bg-page-top` | 第 2 节，2026-09-30 补充；色相 214° 取自顶部栏背景（212°），不属于主题色系（222～227°），对比后保留，见 [modules/layout.md](../modules/layout.md) |
| 深色背景上的文字与状态 | `--color-text-inverse`、`--color-inverse-hover`、`--color-inverse-active`、`--color-inverse-strong` | 第 2 节，2026-09-30 补充；`inverse-strong` 2026-10-28 补充（消息按钮有圆底后的悬停、打开） |
| 竖排入口 18px | `--font-size-xl` | 第 5.2 节，2026-10-28 补充（基本统计左栏的竖排名称） |
| 间距 4 / 8 / 12 / 16 / 24 | `--space-xs`、`-sm`、`-md`、`-lg`、`-xl` | 第 6.1 节，2026-09-30 补充，见 [page-layout.md](page-layout.md) |
| 圆角 2 / 4 / 8 / 12 / 16 | `--radius-xs`、`-sm`、`-md`、`-lg`、`-xl` | 第 6.1 节，2026-09-30 补充，xs 2026-12-02 补充；xs 用于小色块，lg、xl 用于登录卡片 |
| 指标AI计算的外发光与自定义口径的颜色 | `--color-ai-glow`、`--color-scenario`、`-scenario-light`、`-scenario-bg` | 第 6.3 节，2026-10-28 补充（ADR 0105），`-scenario-bg` 2026-10-29 补充，`-ai-violet`、`-ai-cyan` 随渐变圆球删除（ADR 0109），只用于城市国土空间监测指标AI计算 |

间距、圆角按大小命名（`sm`、`md`、`lg`），与 `--font-size-*`、`--shadow-*` 一致。没有用数值命名（`--space-16`），名字等于值时改值就得改名；也没有按用途命名（`--panel-padding`），用途已经封装在 `packages/ui` 的布局组件里，页面不直接接触这些间距。

未收录：第 4 节备注中的 `#4F73FF`，它和 `primary-hover`（`#4F74F0`）只差一位，看起来是旧实现里的笔误，需要时再确认。

## Element Plus 映射

### 颜色色阶

Element 的每种类型（primary、success、warning、danger、error、info）有 7 个变量：基础色、`light-3/5/7/8/9`、`dark-2`。Element 的算法是 `light-N` 混入 N×10% 的白色，`dark-2` 混入 20% 的黑色（见 `element-plus/theme-chalk/src/common/var.scss`）。

规则：**静态的浅底色、描边有规范值就用规范值；悬停、按下等交互态沿用 Element 的公式。**

| 类型 | 基础色 | 用规范值的档位 | 说明 |
|---|---|---|---|
| primary | `primary` | `light-7` → `primary-border-hover`；`light-9` → `primary-bg` | 见下文"按用途对应" |
| success | `success` | `light-9` → `success-bg-solid` | |
| warning | `warning` | `light-9` → `warning-bg` | |
| danger、error | `danger` | `light-9` → `danger-bg-solid` | Element 把表单校验、`ElMessage.error` 归到 error，与 danger 同色 |
| info | `neutral` | `light-9` → `neutral-bg-light` | 见下文"info 的语义" |

另外输出 `--el-color-<type>-rgb`（例如 `89, 126, 247`），Element 部分组件用它拼 `rgba()`。

`light-9` 的规范值和公式值很接近（primary 的公式值是 `#EEF2FE`，规范是 `#EEF3FF`），直接替换不会破坏色阶。

### 按用途对应：light-3、light-7、dark-2

在 Element 2.14.6 的 `dist/index.css` 中逐条统计了这几个变量的用法（2026-09-29，已验证）：

| 变量 | 用处 | 映射 |
|---|---|---|
| `light-3` | 主按钮悬停的背景与边框、文字按钮和链接的悬停文字、深色标签悬停、分割面板拖动中的高亮 | 公式值 `#8BA5F9` |
| `dark-2` | 主按钮、文字按钮、虚线按钮的按下态 | 公式值 `#4765C6` |
| `light-7` | 默认按钮悬停边框、选中的可选标签悬停底色、选中的复选按钮左边线 | `primary-border-hover`（`#9FB3FF`） |

这几个变量实际上是 Element 的"悬停色""按下色"和"悬停描边"，只是名字按色阶来起。

**悬停和按下沿用 Element**：规范写的是悬停、按下都加深为 `primary-hover`。第一版按规范把 `light-3`、`dark-2` 都映射成了 `primary-hover`，预览后决定（2026-09-29）改回 Element 的"悬停变浅、按下加深"，和 Element 其他类型、其他组件的交互风格统一。`--color-primary-hover` 令牌仍然保留，用于规范中的"蓝色状态文字"等场景。旧项目资源管理页当时局部覆盖的 `light-3` 是 `#7D99F9`，也是变浅的。

**`light-7` 改用规范值**：它是默认按钮的悬停描边。本项目的常态描边 `--el-border-color` 已经是浅蓝色的 `primary-border`（`#C9D4FB`），而 `light-7` 的公式值 `#CDD8FD` 和它几乎一样，悬停时边框就看不出变化。改用 `primary-border-hover` 后，和输入框的悬停描边一致。这里最初是按色值接近映射到 `primary-border` 的，统计用法后才发现问题：映射要看变量在哪里被使用，不能只看色值是否接近。

代价：`light-7` 比 `light-5`（`#ACBFFB`）还深，色阶不再单调。升级 Element 时要重新统计这几个变量的用法。

### info 的语义

规范的 Info 是蓝色，表示进行中；Element 的 `info` 是灰色，`ElTag type="info"`、`ElMessage.info`、`ElAlert type="info"` 都用它。决定（2026-09-29）：Element 的 info 对应规范的 **Neutral**（`#8A94A6`），保留 Element 原有的灰色语义。需要蓝色的"进行中"时直接用 primary，它和规范的 Info 同源。

### 文本、边框、背景

| Element 变量 | 令牌 | 理由 |
|---|---|---|
| `--el-text-color-primary` | `text-strong` | Element 用于对话框标题、标签页等标题类文字 |
| `--el-text-color-regular` | `text-primary` | Element 的表格、输入框、下拉项正文用 regular，对应规范的"正文" |
| `--el-text-color-secondary` | `text-secondary` | |
| `--el-text-color-placeholder` | `text-placeholder` | |
| `--el-text-color-disabled` | `text-disabled` | |
| `--el-border-color` | `primary-border` | 规范：输入框、未选中的分段按钮用 `primary-border` |
| `--el-border-color-hover` | `primary-border-hover` | 输入框悬停描边 |
| `--el-border-color-light` | `border` | 卡片、列表项描边 |
| `--el-border-color-lighter` | `border-light` | 表格行分隔线 |
| `--el-bg-color`、`--el-bg-color-overlay` | `bg-container` | |
| `--el-bg-color-page` | `bg-page` | |

注意命名错位：规范的 `text-primary` 是正文，对应的是 Element 的 `regular`，不是 Element 的 `primary`。映射按用途对应，不按名字对应。

### 字体、字号、阴影

| Element 变量 | 令牌 | 理由 |
|---|---|---|
| `--el-font-family` | `font-family-base` | |
| `--el-font-size-medium` / `-base` | `font-size-lg` / `font-size-base` | 值与默认相同，引用令牌是为了保持单一来源 |
| `--el-font-size-small` | `font-size-xs`（12px） | Element 默认 13px，字号只用双数 |
| `--el-font-size-extra-small` | `font-size-xs` | |
| `--el-box-shadow-light` | `shadow-md` | Element 用于下拉、弹出框等浮层 |
| `--el-box-shadow-lighter` | `shadow-sm` | |

`--el-font-size-large`（18px）、`--el-font-size-extra-large`（20px）是双数，保持默认；`--el-box-shadow`、`--el-box-shadow-dark`（对话框、抽屉）规范没有对应项，保持默认。

### 组件级变量

Element 把组件自己的变量定义在组件选择器上（例如 `.el-table { --el-table-header-text-color: ... }`），在 `:root` 上覆盖不会生效，要写在同一个选择器上。两边优先级相同，我们的样式后加载，所以生效。

| 组件 | Element 变量 | 令牌 | 理由 |
|---|---|---|---|
| `ElTable` | `--el-table-header-text-color` | `text-title`（`#1F2937`） | Element 默认用 secondary 灰色；旧项目资源管理列表的表头是 `#1F2937`（2026-09-29 确认） |
| `ElTable` | `--el-table-header-bg-color` | `neutral-bg`（`#EEF1F5`） | Element 默认白色；旧项目的三套表格样式都给表头加了底色，取与资源管理列表的 `#EEF1F8` 最接近的现有令牌（2026-10-08 确认） |
| `ElTable` | `--el-table-row-hover-bg-color` | `primary-bg-light`（`#F3F6FF`） | Element 默认 `#F5F7FA`；与旧项目资源管理列表的 `#F2F6FF` 最接近（2026-10-08 确认） |
| `ElCheckbox` | `--el-checkbox-checked-text-color` | 同未选中的 `--el-checkbox-text-color` | Element 默认选中后文字变主色；选中只由方框表示，文字保持常规色，指标成果、行政区、资源树等勾选列表一致（2026-10-28 用户确认全局统一，ADR 0102）。`ElCheckboxButton` 不受影响 |

### 表格的全局样式

阶段三做第一个列表页（文件管理）时确定（2026-10-08）。旧项目的表格有三套互不一致的样式：

| 来源 | 表头 | 行高 | 正文 | 悬停 |
|---|---|---|---|---|
| 通用表格组件 `components/common/mx-table-pagination`（文件管理、数据下载在用） | 底色 `#EBEEF5`，18px 半粗，居中，带竖向分隔线和外框 | 50 | `#333` | `#E5EFFF` |
| 资源管理列表 `views/resource-management-new/components/LayerTable.vue`（2026-08 重构） | 底色 `#EEF1F8`，16px 半粗，高 52 | 56 | `#4B5563`，首列 `#1F2937` | `#F2F6FF` |
| 数据下载 `ApplicationListSection.vue`（又覆盖了一层） | 底色 `#F3F6FB`，14px，高 48 | 52 | `#333` | `#F7FBFF` |

在预览页并排对比了三套方案（Element 默认；推荐方案；照搬资源管理列表）后，采用推荐方案：

| 项目 | 取值 | 理由 |
|---|---|---|
| 表头 | `neutral-bg` 底，`text-title`，14 / 600（Element 默认字号字重） | 保留"表头有底色"；16px 会和面板标题一样大，层级分不出来 |
| 行高 | 48（默认尺寸的单元格上下内边距从 8 改为 12，与 Element 的 `large` 尺寸相同；选择器见下文） | 旧项目 50～56，Element 默认 40；用现成的尺寸规则。不采用"保留 40、页面自己传 `size="large"`"：每个列表页都要记得加，容易不一致 |
| 正文 | `text-primary`（`#333`，即已有的 `--el-text-color-regular` 映射） | 规范：`text-primary` 用于"正文（表格、表单主文本）"；旧资源管理列表的 `#4B5563` 在规范中是"次级正文" |
| 悬停 | `primary-bg-light` | 见上表 |
| 分隔线 | `border-light`（已有的 `--el-border-color-lighter` 映射） | 规范：`border-light` 用于"表格行分隔线" |
| 不采用 | 首列加深、竖向分隔线、表头居中 | 首列不一定是名称（文件管理的首列是年份）；对齐方式按列用 `align` 设置 |

实测（预览页）：表头高 48，行高 49（含 1px 分隔线）。

**行高的选择器**：Element 只在指定了 `size` 时才给表格加尺寸类（如 `el-table--small`）；不传 `size` 时没有 `el-table--default` 类，单元格用的是基础规则 `.el-table .el-table__cell { padding: 8px 0 }`。所以写成 `.el-table:not(.el-table--small, .el-table--large) .el-table__cell`，覆盖"不传 size"和"显式传 `size="default"`"两种情况，small、large 不受影响。第一版写的是 `.el-table--default .el-table__cell`，预览页实测没有生效（行高仍是 40），查看类名后才发现这一点。

**空值**：值为 null、undefined 或空字符串的单元格显示 `-`（`text-placeholder` 色），由 `element-theme.scss` 中的一条全局样式负责，列上不写 `formatter`（3.3 验收时按反馈加入）：

- 原理：Element 对这些值只渲染一个注释节点（`<!---->`）和空文本，单元格匹配 `:empty`，用 `::before` 补上 `-`；自定义插槽什么都没渲染时同样适用。已在文件管理页（备注为 null）和预览页（null、空字符串各一行）实测
- 只作用于表体（`.el-table__body`）：表头没有文字的列（如勾选列）不受影响；没有数据时的"暂无数据"区域不在 `.el-table__body` 里，也不受影响
- `-` 是 CSS 生成的内容，复制单元格时不会带上，符合"占位"的含义
- 只有空格的字符串不显示 `-`：实测接口缺失的字段返回 null，不为假设的情况另加处理
- 不采用每列写 `formatter`：每个列表页的每一列都要记得加，容易漏

**骨架屏**：首次加载时表体显示 `TableSkeleton`（`shared/table`），它的样式也写在表格这几条规则旁边：撑开 Element 的空状态区域，骨架行高 48 与默认尺寸的纯文字数据行相同。改表格行高时同步改骨架行高。何时显示骨架、何时显示遮罩见 [modules/table.md](../modules/table.md)。

**悬停底色过渡**：Element 对 1～99 行的表格加 `el-table--enable-row-transition`，给表体单元格设置 `transition: background-color .25s 1ms`；行重排（排序或接口返回顺序变化导致 Vue 移动 `<tr>`）时，Chromium 绘制层会把浅蓝悬停底色残留到非悬停行上（移开鼠标后 `matches(':hover')` 与计算样式均已恢复，但实际绘制像素仍停留在 `primary-bg-light`）。在 `element-theme.scss` 中用同名选择器将 `transition` 设为 `none`，悬停即时变色与恢复，不再残留（2026-12-04）。

### 树的全局样式

3.3 验收时按反馈"树的层级感弱"重新设计（2026-10-08）。在预览页对比了现状、方案一（分组加粗、叶子常规）、方案二（方案一加层级引导线和一级分组间距），采用方案二：

| 项目 | 取值 |
|---|---|
| 节点高 | 36（设计稿） |
| 叶子 | `text-regular`，400 |
| 分组（有子节点） | `text-title`，600 |
| 当前节点 | `primary` 文字、600，底色沿用 Element 的浅蓝（`primary-bg`），与顶部下拉菜单一致 |
| 悬停 | `primary-bg-light`，圆角 `--radius-sm` |
| 层级引导线 | 子级左侧 1px 竖线，`border` 色，对齐父节点展开箭头的中心 |
| 一级分组之间 | 多留 4px |
| 展开图标 | 保留 Element 默认的实心三角，与其他 Element 组件一致 |

实现要点：

- **节点文字的颜色**：Element 2.14 把节点文字渲染成 `ElText`（`.el-tree-node__label.el-text`），它自带 `color: var(--el-text-color)`，不继承给整行设置的颜色。原来"当前节点用主色"的规则因此只改了底色和字重，文字仍是深灰。用 `.el-tree .el-tree-node__label { color: inherit }` 修正，叶子的颜色改为通过 `--el-tree-text-color` 设置
- **识别分组**：叶子的展开图标带 `is-leaf` 类，所以用 `.el-tree-node__content:has(> .el-tree-node__expand-icon:not(.is-leaf))` 选出分组，不需要每棵树写插槽
- **引导线的位置**：画在 `.el-tree-node__children::before` 上。Element 每层缩进 18（`indent` 属性的默认值），展开箭头区域宽 24，所以第 n 层的子级竖线在 `11 + (n - 1) × 18`。子级容器本身没有缩进，竖线的位置只能按层级写选择器，用 Sass 循环生成到第 6 层
- **限制**：不要给 `ElTree` 设置 `indent`，否则竖线对不齐；超过 6 层的子级没有竖线；虚拟树 `ElTreeV2` 的结构不同，不适用
- **点过的节点不留焦点底色**（2026-11-29）：Element 给获得焦点的节点铺悬停色，鼠标点过一个目录节点（只展开收起）后它一直带着浅底，看着像第二个选中。`.el-tree-node:not(.is-current):focus:not(:focus-visible)` 的行不铺底色，键盘焦点和悬停照常

**树的默认展开**（用户 2026-12-13，全系统统一，同文件管理的分类树）：

1. 有选中或已添加的节点时只展开它们所在的路径，有多个就都展开；选中的节点自己不展开
2. 没有时展开第一条路径，到第一个末级节点为止，跳过空分类
3. 搜索时展开命中的路径，清空后回到搜索前的展开
4. 之后由用户决定：刷新、增删改重建节点后照旧，换了选中时只补上它的上级

规则是 `shared/tree/default-expanded.ts` 的 `defaultExpandedKeys`；`ElTree` 用 `shared/tree/useTreeExpansion.ts` 记展开状态（Element 换数据、搜索后会自己展开节点，由它收回去），按名称搜索用 `shared/tree/match-name.ts`（上级命中时下面的都留下）。用在资源目录、调入资源、关联字典、字典分类、数据查询的资源树、监测指标树、现状底图的资源目录和三维模型；`ElTreeSelect`、级联选择框自己会展开到选中项。字典项的树形表格是数据，不是导航，照旧全部展开。

**树的行尾操作**（2026-11-29，资源目录树、字典分类树统一）：节点插槽用 `shared/tree-row` 的 `TreeRow`（图标、名称、行尾操作）和 `TreeAction`（操作按钮）。查询配置表格里字段名称后面的编辑按钮也用 `TreeAction`（2026-12-02），保存中传 `busy`：图标换成主色转圈（Element 的 `Loading`，14），点了不响应，仍能拿到焦点。

| 项目 | 取值 |
|---|---|
| 出现 | 悬停整行、键盘焦点在节点或行内按钮上时出现，鼠标点过按钮不保留；平时收成 0 宽、不占宽度，但按钮仍在（不用 `display: none`：从节点 Tab 到按钮时节点先失焦、操作随即隐藏，焦点会掉到 body）；触屏（`hover: none`）一直显示 |
| 做不了的操作 | 不显示，不是禁用后写原因（用户 2026-12-01）；正在写入等临时不能点的仍是禁用。资源目录树 2026-12-07 起行尾只有一个设置，操作在设置弹窗里置灰并写原因，见 [resource-management.md](../modules/resource-management.md)"目录设置与资源排序、改名" |
| 按钮 | 22×22，图标 16，圆角 `--radius-sm`，按钮间距 4；悬停提示写操作名，同现状底图图标的提示（`MAP_TOOLTIP_PROPS`：等 200 ms，不淡入，移出立即关闭，用户 2026-12-01） |
| 颜色 | 平时 `text-secondary`；悬停新增、编辑：底 `primary-alpha-12`、图标主色；悬停删除才是底 `danger-bg-solid`、图标 `danger`；禁用 `text-disabled` |
| 图标 | 新增 `tree-node-add`、编辑 `tree-node-edit`（线性的加号、铅笔）、删除 `trash`、调入资源 `tree-node-transfer`（箭头进文件夹）、设置 `tree-node-settings`（齿轮，资源目录树，2026-12-07） |
| 行首图标 | 跟 Element 的当前节点走（`is-current` 时主色），不另外按选中加类 |
| 行尾数量 | `TreeRow` 的 `count`：灰底胶囊（`neutral-bg`、`text-secondary`、12 号、高 18、最窄 22），同现状底图资源树分类行尾的项数；右对齐、至少一个按钮宽，和别的行最后一个按钮在同一条竖线上；当前节点上是 `primary-alpha-12` 底、主色；操作出现时换成操作，触屏不显示（字典项管理的字典行，用户 2026-11-30） |

树要复选框时（如资源管理的调入资源弹窗）用 ElTree 的 `showCheckbox`，外观用 Element 默认的复选框。复选框要锁住时不用节点的 `disabled`（整行会失去 `is-focusable`，键盘到不了），改用下面"组件变体"表里的 `tree-checkbox-locked`（覆盖未选、已选与半选态），点了、按了空格由使用方还原。2026-11-29 资源目录树的批量调整用过调淡的 `tree-checkbox-quiet`，2026-11-30 后端只支持调整资源的归属目录，目录树去掉复选框，这个变体随之删掉；2026-12-03 调入资源弹窗为含资源的父级目录补充复选框以支持全选，原用于隐藏目录复选框的 `is-check-hidden` 随之删掉。

不采用：

| 做法 | 理由 |
|---|---|
| 方案一（只区分字重） | 三层的分支里，"分组下的叶子"和"同级的分组"只靠缩进区分，不够明显 |
| 展开图标换成线性箭头 | 要给每棵树传 `icon`，做不成全局样式，也和其他 Element 组件不一致 |
| 分组前加文件夹图标 | 层级本来就靠缩进和竖线表达，再加图标显得杂乱 |

### 取色器预设色里的白色

图例符号编辑的取色器把白色放在预设色里（`features/resource-map/palette.ts` 的 `COLOR_PRESETS`），下拉也是白底，白色那一格看不出边（2026-10-16 用户发现）。`element-theme.scss` 给预设色里的白色加一圈 1 像素的 `--color-divider` 内描边，其他颜色不加：

- Element 把预设色写成行内的 `background-color`，浏览器把白色序列化为 `rgb(255, 255, 255)`，选择器按它选中（`div[style*='rgb(255, 255, 255)']`）；半透明的白序列化为 `rgba(…)`，不受影响
- 描边是内描边，选中时 Element 的主色光晕照常画在外面
- 在主题预览页的"地图页"一节打开取色器可以看到

### 组件变体

同一种组件需要另一种外观时，在 `element-theme.scss` 中定义变体 class，页面和组件只引用 class，不自己覆盖 `--el-*` 变量。变体选择器写成 `.el-xxx.变体名`，比 Element 自己的尺寸类（如 `.el-input--large`）优先级高，与加载顺序无关。

| 变体 | 用法 | 外观 | 使用位置 |
|---|---|---|---|
| `input-filled` | `<ElInput class="input-filled">` | `primary-border` 浅蓝底、无边框；悬停 `primary-border-hover`、聚焦 `primary` 描边；48px 高、16px 字、`--radius-md` 圆角；占位符和图标用 `primary` | 登录页 |
| `button-xl` | `<ElButton class="button-xl">` | 48px 高、16px 半粗、`--radius-md` 圆角；颜色沿用按钮的 `type` | 登录页 |
| `button-inline` | `<ElButton class="button-inline" link size="small">`；开关式的加 `aria-pressed` | 使用项目字体，与同一行状态文字按基线对齐；`aria-pressed="true"` 时半粗；其他外观由 `type` 和 `size` 决定 | 文件管理下载状态行，由文件管理分支维护；图例编辑里档位后面的"自定义"（按下表示在自定义，用户 2026-11-15） |
| `tag-mini` | `<ElTag class="tag-mini">` | 18px 高、左右 4、12px 字；颜色沿用 `type` | 消息卡片标题后的类型（2026-10-28 用户要求缩小，ADR 0102） |
| `badge-mini` | `<ElBadge class="badge-mini">` | 16px 高、左右 4、10px 字（改的是 Element 的 `--el-badge-*` 变量） | 顶栏消息按钮的未读数，少挡住铃铛（2026-10-28 用户要求，ADR 0102） |
| `checkbox-quiet` | `<ElCheckbox class="checkbox-quiet">`；外层悬停、聚焦时设 `--checkbox-quiet-border: var(--color-primary)` | 没勾时透明底、边框 `--color-border`（比默认的 `primary-border` 淡），外层设了 `--checkbox-quiet-border` 时用它；边框、勾没有过渡，和外层的底色同时变（用户 2026-11-24）；勾着的照常（主色底、白勾） | 资源图层面板上段"资源"的行尾，只显示加入了没有，不接指针、单击由行处理（用户 2026-11-24 选的"没加入的调淡"） |
| `tree-checkbox-locked` | `<ElTree class="tree-checkbox-locked" showCheckbox>` | 整棵树的复选框（含已选与半选态）外观同 Element 的禁用复选框，节点本身不禁用、照常能用键盘到达；点了由使用方还原勾选 | 资源管理调入资源弹窗：提交期间（2026-11-30；2026-12-03 补半选态并删 `is-check-hidden`） |
| `popover-arrow-pinned` | 浮层的 `popperClass`，同时用 `popperStyle` 设 `--popper-arrow-left`（小三角中心离面板左边多远），`popperOptions` 关掉 Popper 的 `arrow` 修饰器 | 小三角固定在那个位置，面板变宽变窄时不动；Popper 按宽度重算时，导航项中心的小数会让舍入翻转、偏 1 像素 | 顶部导航两级下拉（查询统计）：面板左对齐导航项，展开二级菜单时小三角不动（用户 2026-12-16） |
| `select-no-arrow` | `<ElSelect class="select-no-arrow">` | 不显示右侧的下拉箭头，点击照常弹出选项 | 地图页图层列表行尾的年份、白膜的效果（2026-10-16 用户要求） |
| `select-compact` | 和 `select-no-arrow` 一起用：`<ElSelect class="select-no-arrow select-compact" size="small">` | 左右内边距 4，选中的文字居中，适合 56 宽的小框 | 地图页图层列表行尾的年份、白膜的效果，和只有一年时的文字框、"漫游"按钮同宽同高（ADR 0157，2026-11-14 用户要求三个统一） |
| `select-dropdown-checkbox` | 下拉的 `popperClass`：`<ElSelect multiple popperClass="select-dropdown-checkbox">`，ElOption 里放 ElCheckbox，全选放 `header` 插槽 | 选项前是复选框、不画右边的勾，复选框只显示、点选交给选项 | 地图页图层列表行尾的年份（ADR 0195，2026-12-15 用户要求） |
| `radio-group-block` | `<ElRadioGroup class="radio-group-block">` | 占满宽度，各项等宽；左右内边距 6，只决定最长一项的最小宽度 | 地图页坐标定位的写法切换、数据查询的查询方式（ADR 0112） |
| `dialog-panel-header` | `<ElDialog class="dialog-panel-header">`，`header` 插槽用 `<MxTitle level="panel">` | 浅灰标题栏横向铺满，最小高 48、左侧 16、右侧预留 48 关闭区；内容内边距 16，底部 `0 16 16`；不加独立阴影或渐变 | 资源管理新增 / 重命名目录、文件上传 / 预览；真实样例在 `/dev/theme` 的「灰底标题弹窗」 |
| `dialog-flush-body` | 和 `dialog-panel-header` 一起用：`<ElDialog class="dialog-panel-header dialog-flush-body">` | 正文不留内边距，内容（地图、分栏）铺满；底栏内边距 `12 16`，上面一条 `--color-border-light` 分隔线 | 指标 AI 计算的自定义范围弹窗（ADR 0121） |
| `form-query` | 由 `shared/query-form` 的 `QueryForm` 加在 `ElForm` 上，页面不直接写 | 条件区（`form-query__fields`）从左到右排列、换行；控件宽 180，日期选择器去掉默认的 220 固定宽度；表单项不留底部外边距；按钮行（`form-query__actions`）默认在条件区下方，`form-query__extra` 靠右。条件换行时加 `form-query--aligned`：标签改为块级并两端对齐（`text-align-last: justify`），宽度由 `QueryForm` 设置；条件和按钮都放得下一行时加 `form-query--inline`：条件区和按钮行排成一行，按钮行占满剩下的宽度，extra 在最右端 | 列表页的筛选栏，规则见 [page-layout.md](page-layout.md) 的"筛选栏" |
| `pagination-wrap` | `<ElPagination class="pagination-wrap">` | 靠右，放不下时换行，不裁掉页码、条数或跳页入口；窄于 760 时排成三行：总数和每页条数、上一页 · 页码 · 下一页、跳页 | 资源管理、系统管理的列表分页（ADR 0092，原来写在资源管理页里）；样例在 `/dev/theme` 的「表格与分页」 |

`form-query__fields`、`form-query__actions`、`form-query__buttons`、`form-query__extra`、`form-query--aligned`、`form-query--inline` 不是 Element 组件的类，所以不写成 `.el-xxx.变体名`。Element 的标签默认是 `inline-flex`，文字是匿名的弹性项目，`text-align` 对它不起作用，所以变体里把标签改成了块级。

`input-filled` 只修改 Element 已提供的 `--el-input-*` 变量，校验失败的红色描边、禁用状态等仍由 Element 处理。Element 的 `large` 尺寸把输入框字号写死为 14px，所以变体里还设置了 `font-size`。两个变体的各种状态可以在主题预览页（`/dev/theme`）查看。

`dialog-panel-header` 于资源管理 R4 经用户确认新增，文件管理上传与预览在合入后复用，不自动改变其他弹窗。标题背景为 `--color-neutral-bg-light`，标题文字、蓝色竖条与间距由 `MxTitle` 负责；仍传 `title` 提供弹窗的无障碍名称。普通面板使用 `MxPanel headerTone="muted"`，不引用 Element 的变体类；两者共用 [page-layout.md](page-layout.md) 的「浅灰底面板标题栏」规范，底图等无标题浮层不套用。

`button-xl` 的加载状态：Element 在文字前插入 1em 的加载图标，文字再加 6px 左外边距，整组居中后文字会右移约 11px。变体给图标设置 `margin-left: calc(-1em - 6px)` 抵消这段宽度，文字位置不变，图标显示在文字左侧（已在预览页比对：加载前后文字的位置相同）。前提是按钮两侧留有一个图标的空间，宽按钮满足这个条件。另外，加载状态本身最好延迟显示，见 [modules/composables.md](../modules/composables.md) 的 `useDelayedFlag`。

### 浏览器自动填充

Chrome 用保存的账号密码自动填充时，浏览器自带样式表中有这样的规则：

```css
input:-internal-autofill-selected {
  background-color: light-dark(#e8f0fe, ...) !important;
  color: FieldText !important;
}
```

浏览器样式表里的 `!important` 优先级高于页面样式表里的 `!important`，所以页面没法把背景色改回来。Element 的输入框底色画在外层的 `.el-input__wrapper` 上，里面的 `<input>` 是透明的，自动填充后 `<input>` 自己的区域变成浅蓝，看起来是输入框中间多了一块色块。

`element-theme.scss` 中的处理：

```scss
.el-input__inner:autofill {
  box-shadow: 0 0 0 1000px var(--el-input-bg-color, var(--el-fill-color-blank)) inset;
  -webkit-text-fill-color: var(--el-input-text-color, var(--el-text-color-regular));
  caret-color: var(--el-input-text-color, var(--el-text-color-regular));
}
```

- 内阴影画在背景之上，用足够大的内阴影把背景盖住；颜色取 `--el-input-bg-color`，它由外层 `.el-input` 定义并继承下来，所以白底输入框和 `input-filled` 都适用，不需要为每种外观各写一条
- `-webkit-text-fill-color` 决定文字实际显示的颜色，不受 `color` 上 `!important` 的影响，用来把文字改回输入框的颜色
- 只写 `:autofill`，不和 `:-webkit-autofill` 写在同一个选择器列表里：列表中有一个选择器不被支持时，整条规则都会失效。Chrome、Edge、Firefox、Safari 当前版本都支持 `:autofill`
- 没有用另一种常见写法（给 `background-color` 加很长的 `transition`，让它"一直没变过去"）：它依赖计时，利用的是浏览器实现上的细节

验证：自动化工具不能触发浏览器的自动填充。已确认规则加载进了页面；在主题预览页给输入框加上带 `!important` 的 `#e8f0fe` 背景模拟自动填充，未加处理的出现与实际相同的色块，加了处理的与正常状态一致。2026-09-30 在 Chrome 中用保存的账号密码实测，不再出现色块。

#### 自动填充时的字体：浏览器限制，不处理

页面加载时 Chrome 自动填上的账号密码，在用户和页面交互（点击、按键）之前只是"建议值"：显示在浏览器内部的 `::-internal-input-suggested` 伪元素里，页面的 JS 读不到，`input.value` 仍是空字符串。Chromium 的浏览器样式表（`third_party/blink/renderer/core/html/resources/html.css`）为它固定了字体：

```css
/* font: -webkit-small-control resolves to Arial on every platform. Ideally we'd keep Arial,
   but a concrete family is matched against author @font-face, so a single-character
   unicode-range could disclose the preview text; a generic family avoids that lookup. */
input::-internal-input-suggested,
textarea::-internal-input-suggested {
  font: -webkit-small-control !important;
  font-family: sans-serif !important;
}
```

原因写在注释里：如果建议值使用页面的字体，页面可以为每个字符准备一个单独的字体文件（`unicode-range`），从浏览器下载了哪些字体文件反推出建议值的内容，比如密码。所以这里的字号、字体与正常输入不同，是浏览器有意为之，页面无法覆盖，也不应该覆盖。用户与页面交互后，建议值成为真正的值，字体恢复正常。

## 使用规则

- 颜色、字号、字重、行高、阴影、圆角一律使用令牌，不在页面和组件里写死色值或字号；圆形和胶囊形写 `50%` 或 `999px`，不算圆角值
- 间距在布局一级使用令牌：页面边距、面板之间、面板内边距、区块之间。组件内部的细小间距（如顶部导航项的 18px 内边距、2px 间隔）可以写数值，不为它们增加令牌，也不为了套令牌改变已确认的外观
- 字号只用双数
- Element 的外观只在 `element-theme.scss` 中统一调整，页面不单独覆盖 `--el-*` 变量；某个组件需要全局微调时，也写在 `element-theme.scss` 里；需要另一种外观时定义变体 class（见上文"组件变体"）
- 规范里没有的颜色，先和设计确认、补进规范和 `tokens.scss`，再使用

CSS 目前没有 lint 检查，以上规则靠评审保证。需要强制检查时可以引入 stylelint（不依赖 TS 的 JS API，与现有工具链不冲突）。

## 暂未处理

| 事项 | 说明 |
|---|---|
| 字体 | 已接入，见 [fonts.md](fonts.md)。规范第 7 节的 `--font-family-title` 已删除，系统名称改用 SVG 轮廓 |
| `--el-border-color` 的非表单用途 | 它除了输入框、选择器、按钮、复选框、单选框，还用于分隔线（`ElDivider`）、菜单边框、开关关闭态、卡片式标签页、上传组件，这些现在都会显示为 `primary-border`。规范的分隔线是 `divider` 色虚线，这些组件第一次使用时在 `element-theme.scss` 中单独处理 |
| Element 写死的 13px | `ElCollapse` 的标题与内容、`ElInputNumber` 的加减按钮，第一次使用时处理 |
| 其他组件级微调 | 对应组件第一次在页面中使用时处理 |
| 暗色模式 | 规范未定义，不处理 |

## 修改时的检查清单

- 规范有变化：先更新 [color-and-typography.md](color-and-typography.md)，再改 `tokens.scss` 和本文
- 新增令牌：沿用第 7 节的命名方式，并在本文"令牌清单"中登记
- 升级 Element Plus：重新统计 `light-3`、`light-7`、`dark-2` 的用法，确认 CSS 变量名没有变化，并检查新增的写死奇数字号；确认表格不传 `size` 时仍然没有尺寸类、`el-table--small` 和 `el-table--large` 的类名没有变化（行高 48 的选择器依赖它们）；确认表格空状态的类名 `el-table__empty-text` 没有变化（骨架屏依赖它）；确认树的节点文字仍是 `.el-tree-node__label`、叶子的展开图标仍带 `is-leaf`、默认缩进仍是 18（树的颜色、分组字重和引导线依赖它们）
- 修改后打开主题预览页（开发服务器的 `/dev/theme`，只在开发环境注册），逐项检查色板、间距与圆角、按钮、表单、查询表单、标签、树、表格，以及最后四节的 `@mx/ui` 标题、区块、面板和分栏布局（分栏布局要把窗口拖到 1200 以下，检查抽屉）
