# 系统配色与字体规范

> 本文收录用户提供的规范原文（2026-09-29），作为页面设计与实现的参考，内容不做改动。和 Element Plus 交互风格冲突时，优先和 Element 保持一致。
> 落地方式（完整令牌清单、与 Element Plus 的映射、使用规则）见 [theme.md](theme.md)。
> 第 6.1 节间距与圆角是 2026-09-30 补充的，原文没有。
> 第 5 节字体的落地与原文不同（ADR 0012）：正文改用普惠体 3.0 的 400、600 两个字重，系统名称用优设标题黑生成的 SVG 轮廓，不加载标题字体，也没有 `--font-family-title`；详见 [fonts.md](fonts.md)。

> 以系统「城市国土空间监测指标」页为例，色值与字号均取自现有实现。

## 1. 主题色 Primary

| 令牌 | 色值 | 用途 |
| --- | --- | --- |
| `primary` | `#597EF7` | **主色**。面板标题栏、选中态、勾选框、单选点、进度条、链接 |
| `primary-hover` | `#4F74F0` | 悬停 / 按下的加深态、蓝色状态文字 |
| `primary-border` | `#C9D4FB` | 常规描边（未选中的分段按钮、输入框） |
| `primary-border-hover` | `#9FB3FF` | 描边悬停 |
| `primary-bg` | `#EEF3FF` | 二级标题栏、分组底色 |
| `primary-bg-light` | `#F3F6FF` | 卡片浅底、图例标题栏 |
| `primary-bg-lighter` | `#FBFCFF` | 大面积极浅底 |

**透明度梯度**（叠加在浅色背景上，用于悬停、选中、滚动条）：

```
rgba(89,126,247, 0.05) 行选中底    0.12 悬停底    0.28 描边
rgba(89,126,247, 0.10) 标签底      0.14 标签底    0.32 滚动条滑块
```

---

## 2. 中性色 Neutral

### 文本

| 令牌 | 色值 | 用途 |
| --- | --- | --- |
| `text-title` | `#1F2937` | 页面 / 区块标题 |
| `text-strong` | `#2F3A4F` | 面板标题、强调文本 |
| `text-primary` | `#333333` | 正文（表格、表单主文本） |
| `text-regular` | `#4B5563` | 次级正文 |
| `text-secondary` | `#8A94A6` | 辅助说明、单位、状态文案 |
| `text-placeholder` | `#9AA5B8` | 占位符、空态提示 |
| `text-disabled` | `#C7CED9` | 禁用文本与图标 |

### 边框与分隔

| 令牌 | 色值 | 用途 |
| --- | --- | --- |
| `border-base` | `#E6EBF3` | 卡片、列表项描边 |
| `border-light` | `#EDF1F7` | 表格行分隔线 |
| `border-dashed` | `#E0E6F0` | 虚线分隔（子项区域） |
| `divider` | `#E2E5EC` | 分组之间的浅灰虚线 |

### 背景

| 令牌 | 色值 | 用途 |
| --- | --- | --- |
| `bg-page` | `#F5F7FB` | 页面底 |
| `bg-container` | `#FFFFFF` | 卡片 / 面板 |
| `bg-neutral` | `#EEF1F5` | 中性标签底 |
| `bg-neutral-light` | `#F1F4F8` | 中性标签底（浅） |
| `bg-mask` | `rgba(255,255,255,0.96)` | 浮于地图之上的半透明面板 |
| `bg-page-top` | `#AACEFD` | 内容区顶部渐变的起始色：`linear-gradient(180deg, bg-page-top 0%, bg-page 25%)`（2026-09-30 补充，取自设计稿） |

### 深色背景上的文字与状态（2026-09-30 补充，取自旧项目的顶部导航）

| 令牌 | 色值 | 用途 |
| --- | --- | --- |
| `text-inverse` | `#FFFFFF` | 深色背景（顶部导航）上的文字与图标 |
| `inverse-hover` | `rgba(255,255,255,0.1)` | 深色背景上的悬停底色 |
| `inverse-active` | `rgba(255,255,255,0.3)` | 深色背景上选中项的高亮（渐变的最亮处）；顶栏头像、消息按钮的圆底 |
| `inverse-strong` | `rgba(255,255,255,0.4)` | 已有 `inverse-active` 圆底的按钮在悬停、打开时的底色（顶栏消息按钮，2026-10-28 补充） |

---

## 3. 功能色 Functional

| 语义 | 主色 | 浅色底 | 说明 |
| --- | --- | --- | --- |
| **Info / 进行中** | `#4F74F0` | `rgba(89,126,247,0.14)` · `#EAF1FF` | 与主色同源，表示处理中 |
| **Success / 成功** | `#1F9D57` | `rgba(34,168,94,0.16)` · `#F0FDF4` | 深色文本可用 `#15803D`；进度条实心用 `#22C55E`，悬停底 `#DCFCE7` |
| **Warning / 警告** | `#F0A020` | `#FFF7E8` ※ | 错误提示图标、需注意但不阻断的操作 |
| **Danger / 失败** | `#E64B4B` | `rgba(245,108,108,0.16)` · `#FFECEC` | 深色文本可用 `#F04444` |
| **Neutral / 未开始** | `#8A94A6` | `#EEF1F5` · `#F1F4F8` | 未处理、待计算等空状态 |

---

## 4. 状态标签规范

统一「圆角胶囊 + 浅底 + 同色系深字」，高度 `20px`、圆角 `10px`、字号 `12px`、字重 `600`。

| 状态 | 文案 | 文字色 | 背景色 |
| --- | --- | --- | --- |
| `pending` | 未处理 / 待计算 | `#8A94A6` | `#EEF1F5` |
| `processing` | 正在处理 | `#4F74F0` | `rgba(89,126,247,0.14)` |
| `done` | 处理完成 | `#1F9D57` | `rgba(34,168,94,0.16)` |
| `failed` | 计算失败 | `#E64B4B` | `rgba(245,108,108,0.16)` |

> 进度面板中的同义标签使用不透明浅底版本：蓝 `#EAF1FF/#4F73FF`、绿 `#F0FDF4/#15803D`、红 `#FFECEC/#F04444`、灰 `#F1F4F8/#8A94A6`。

---

## 5. 字体 Typography

### 5.1 字体家族

| 场景 | 字体 | 字体文件 |
| --- | --- | --- |
| **标题字体**：系统头部标题、登录页标题 | `YouSheBiaoTiHei`（优设标题黑） | `/fonts/YouSheBiaoTiHei-2.ttf` |
| **正文字体**：其余全部界面文字 | `Alibaba PuHuiTi 2.0`（阿里巴巴普惠体） | `/fonts/ALiBaBaPuHuiTi2.0.ttf` |

```css
@font-face {
  font-family: 'YouSheBiaoTiHei';
  src: url('/fonts/YouSheBiaoTiHei-2.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
}

@font-face {
  font-family: 'Alibaba PuHuiTi';
  src: url('/fonts/ALiBaBaPuHuiTi2.0.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
}

/* 正文默认 */
body {
  font-family: 'Alibaba PuHuiTi', 'Microsoft YaHei', sans-serif;
}

/* 标题专用 */
.system-title,
.header-title {
  font-family: 'YouSheBiaoTiHei', sans-serif;
}
```

### 5.2 字号与字重

| 层级 | 字号     | 字重 | 字体 | 用途 |
| --- |--------| --- | --- | --- |
| 系统标题 | `28px` | `normal` | 优设标题黑 | 头部系统名、登录页标题 |
| 结果数值 | `30px` | `700` | 普惠体 | 指标计算结果等大数字，可加 `letter-spacing: 1px` |
| 竖排入口 | `18px` | `600` | 普惠体 | 基本统计左栏收起后的竖排名称（2026-10-28 补充） |
| 面板标题 | `16px` | `600` | 普惠体 | 进度面板标题、导航文字 |
| 区块标题 | `14px` | `600` | 普惠体 | 分组标题、区块小标题 |
| 正文 | `14px` | `400` | 普惠体 | 表格内容、表单文本 |
| 辅助文字 | `12px` | `400` / `600` | 普惠体 | 图例、状态标签、单位说明 |
| 极小文字 | `10px` | `400` | 普惠体 | 折叠箭头等装饰性符号 |

**字重取值**：仅使用 `400`（常规）、`500`（中等）、`600`（半粗，标题与标签主用）、`700`（加粗，仅用于结果数值）。

**行高**：正文 `22px`，紧凑列表 `18px`，标签 `16px`；未指定处沿用默认 `1.5`。

---

## 6. 阴影

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `shadow-sm` | `0 4px 16px rgba(25,55,110,0.08)` | 侧边栏、常驻容器 |
| `shadow-md` | `0 6px 18px rgba(20,52,105,0.16)` | 图例、浮层面板 |
| `shadow-lg` | `0 8px 24px rgba(20,52,105,0.16)` | 地图上的悬浮卡片 |
| `shadow-primary-lg` | `0 16px 36px rgba(23,57,222,0.25)` | 登录卡片的蓝色投影（2026-09-30 补充，取自旧登录页） |

---

## 6.1 间距与圆角（2026-09-30 补充）

原文没有这两类令牌。取值参考旧页面（间隔 16、圆角 8、内边距 12～16），在阶段三的页面布局设计稿中确认；使用范围和布局规则见 [page-layout.md](page-layout.md)。

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `space-xs` | `4px` | 紧凑的元素间隔（如菜单项之间） |
| `space-sm` | `8px` | 标题与竖杠、头部元素之间 |
| `space-md` | `12px` | 区块标题与内容之间、筛选条件之间 |
| `space-lg` | `16px` | 页面边距、面板之间、面板内边距、悬浮面板离地图边缘 |
| `space-xl` | `24px` | 较大的分隔 |
| `radius-xs` | `2px` | 10 像素左右的小色块（如统计里空间类型的色块，2026-12-02 补充） |
| `radius-sm` | `4px` | 与 Element 的输入框、按钮一致；标签、树节点、菜单项 |
| `radius-md` | `8px` | 面板、卡片、悬浮面板；大号输入框与按钮 |
| `radius-lg` | `12px` | 大卡片（登录卡片） |
| `radius-xl` | `16px` | 大卡片在大屏上放大后（登录卡片 ≥ 1200 宽） |

圆形和两端全圆的胶囊形（头像、状态标签、标题竖杠）写 `50%` 或 `999px`，它们表示形状，不属于圆角令牌。

---

## 6.2 导航网格平面图（2026-10-27 补充，ADR 0085）

按数据画在画布上的颜色，不是 CSS 令牌；默认值在 `map-core` 的 `floor-map.ts`，界面可以换。区域按面积从大到小取下面的颜色（同一层不重复），每组从这个区域最低的地板（左）渐变到最高的地板（右）。

| 序号 | 低处 | 高处 |
|---|---|---|
| 1 | `rgb(250 225 120)` | `rgb(235 150 90)` |
| 2 | `rgb(150 170 235)` | `rgb(200 160 235)` |
| 3 | `rgb(150 215 170)` | `rgb(80 170 140)` |
| 4 | `rgb(245 180 195)` | `rgb(215 120 165)` |
| 5 | `rgb(140 210 230)` | `rgb(80 150 205)` |
| 6 | `rgb(205 225 140)` | `rgb(160 190 90)` |
| 7 | `rgb(235 200 160)` | `rgb(200 150 110)` |
| 8 | `rgb(200 180 240)` | `rgb(150 130 215)` |
| 9 | `rgb(150 225 215)` | `rgb(90 190 185)` |
| 10 | `rgb(245 190 160)` | `rgb(220 135 110)` |

- 分不到颜色的区域、100 平方米以下的小区域：`rgb(222 228 236)`
- 有地板但人站不下（贴墙半个身位、闸机、栏杆）：`rgb(150 150 150)`
- 没有地板：透明

步行时的小地图、完整地图（ADR 0087）画在这张图上面：人是主色（`--color-primary`）的箭头加同色渐隐的视野扇形，描边是容器底色（`--color-bg-container`），都从令牌读；点击移动的落点是 `#3cd2ff`，和三维里的落点光环同色；看别的楼层时人的平面位置是主色的淡色圈。完整地图没画到的地方是 `--color-bg-page`。

## 6.3 城市国土空间监测指标AI计算（2026-10-28 补充，ADR 0105；原名指标智能推演）

AI 计算的外发光和"自定义口径"（S14 前叫"模拟情景"）的颜色，只用于这一页：

| 令牌 | 值 | 用途 |
|---|---|---|
| `--color-ai-glow` | `rgba(89, 126, 247, 0.22)` | 主色的外发光：条件齐全时的 AI计算节点、插入位置、进行中的流程节点 |
| `--color-scenario` | `#7A5CFF` | 自定义口径（参数偏离标准口径）：标签和改过的参数值的文字 |
| `--color-scenario-light` | `#A593FF` | 自定义口径：编排图上连到改过的参数的虚线 |
| `--color-scenario-bg` | `rgba(122, 92, 255, 0.1)` | 自定义口径：标签的浅底（2026-10-29 补充） |

- AI 的图标统一是 `shared/chat-avatar` 的机器人头像（主色圆底，ADR 0109）；原来的"主色 → ai-violet → ai-cyan"锥形渐变圆球和这两个令牌已删除
- 待更新这类警示用 `--color-warning-bg` 浅底配 `--color-warning-text`（`#B46B00`）文字，边框、圆点用 `--color-warning`
- 编排图的连线用 `--color-primary-border`，条件齐全后用 `--color-primary-border-hover` 并流动；画布底色 `--color-primary-bg-lighter`、网点 `--color-border-dashed`，都是已有令牌
- 结果展示的达标三态（2026-10-29 补充，ADR 0108；2026-10-30 随达标评价一起去掉，ADR 0120，以下是当时的记录）：达标 `--color-primary`、接近 `--color-warning`（文字 `--color-warning-text`）、未达标 `--color-danger`；地图上的区县填充浅一档，是 `map/colors.ts` 的常量（MapLibre 读不到 CSS 变量）。条件配置的预估栏、人工干预的预估仍用绿、红表示达标与否

## 7. CSS 变量落地

```css
:root {
  /* 主题色 */
  --color-primary: #597ef7;
  --color-primary-hover: #4f74f0;
  --color-primary-border: #c9d4fb;
  --color-primary-border-hover: #9fb3ff;
  --color-primary-bg: #eef3ff;
  --color-primary-bg-light: #f3f6ff;

  /* 文本 */
  --color-text-title: #1f2937;
  --color-text-strong: #2f3a4f;
  --color-text-primary: #333333;
  --color-text-regular: #4b5563;
  --color-text-secondary: #8a94a6;
  --color-text-placeholder: #9aa5b8;
  --color-text-disabled: #c7ced9;
  --color-bg-page-top: #aacefd;
  --color-text-inverse: #ffffff;
  --color-inverse-hover: rgba(255, 255, 255, 0.1);
  --color-inverse-active: rgba(255, 255, 255, 0.3);
  --color-inverse-strong: rgba(255, 255, 255, 0.4);

  /* 边框与背景 */
  --color-border: #e6ebf3;
  --color-border-light: #edf1f7;
  --color-divider: #e2e5ec;
  --color-bg-page: #f5f7fb;
  --color-bg-container: #ffffff;

  /* 功能色 */
  --color-info: #4f74f0;
  --color-info-bg: rgba(89, 126, 247, 0.14);
  --color-success: #1f9d57;
  --color-success-bg: rgba(34, 168, 94, 0.16);
  --color-warning: #f0a020;
  --color-warning-bg: #fff7e8;
  --color-danger: #e64b4b;
  --color-danger-bg: rgba(245, 108, 108, 0.16);
  --color-neutral: #8a94a6;
  --color-neutral-bg: #eef1f5;

  /* 字体 */
  --font-family-title: 'YouSheBiaoTiHei', sans-serif;
  --font-family-base: 'Alibaba PuHuiTi', 'Microsoft YaHei', sans-serif;
  --font-size-display: 30px;
  --font-size-title: 28px;
  --font-size-xxl: 20px;  
  --font-size-xl: 18px;
  --font-size-lg: 16px;
  --font-size-base: 14px;
  --font-size-xs: 12px;
  --font-weight-regular: 400;
  --font-weight-medium: 500;
  --font-weight-semibold: 600;
  --font-weight-bold: 700;

  /* 阴影 */
  --shadow-sm: 0 4px 16px rgba(25, 55, 110, 0.08);
  --shadow-md: 0 6px 18px rgba(20, 52, 105, 0.16);
  --shadow-lg: 0 8px 24px rgba(20, 52, 105, 0.16);
  --shadow-primary-lg: 0 16px 36px rgba(23, 57, 222, 0.25);

  /* 间距与圆角（2026-09-30 补充） */
  --space-xs: 4px;
  --space-sm: 8px;
  --space-md: 12px;
  --space-lg: 16px;
  --space-xl: 24px;
  --radius-xs: 2px;
  --radius-sm: 4px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-xl: 16px;
}
```
