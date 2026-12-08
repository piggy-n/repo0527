# 产业统计

按区划汇总产业用地、企业、建筑：后端汇总接口的契约，前端的查询和面板（ADR 0182）。
对应目录：`apps/yzt/src/features/resource-map/`；预览 `/dev/map-ui` 的"产业统计"（固定状态，不查接口）

```
features/resource-map/
├─ industry-stats.ts               接口的 zod schema 和类型、面板的状态、排行、构成、密度、格式（纯函数）
├─ api.ts                          fetchIndustryStats
├─ queries.ts                      useIndustryStatsQuery、resourceMapKeys.industryStats
└─ components/
   ├─ IndustryStatsView.tsx        只显示，状态从 props 来，重试发出 retry
   └─ IndustryStatsPanel.tsx       按区划取数的外壳：区划代码 → 查询 → 状态 → IndustryStatsView
```

放在 `resource-map`，不另起 feature：要用这里的 `PanelNotice`、`PanelState` 和空间类型的字典 `INDUSTRY_SPACE_TYPES`（同地图的配色），另起 feature 要先把它们挪到 shared。

## 接口契约

`GET /api/statistics/industry-space?xzqdm=<6 位区划代码>`，全省是 `320000`；带信封 `{ code: 200, data }`。契约是前端定的，后端照此实现；面积都是平方米。

| 字段 | 内容 |
|---|---|
| `year` | 数据年份，后端取最新一年 |
| `xzqdm` | 查的区划代码，原样回显；和查的不一样时前端按失败处理 |
| `parcels` | `{ count, area }`：产业用地的块数；占地面积合计，只算大于 0 的 |
| `enterprises` | 正常经营的企业数；没有企业数据时为 `null` |
| `buildings` | `{ count, floorArea }`：建筑栋数、建筑面积合计；没有建筑数据时为 `null` |
| `industries[]` | `{ name, parcels, area, enterprises }`：每个行业的地块数、占地面积、正常经营的企业数 |
| `spaces[]` | `{ code, parcels, area, buildings, floorArea, footprint }`：按空间类型（产业用地的 `cc`）；`footprint` 是有占地面积的地块上的建筑基底面积合计 |

口径：

- 区划按区划边界的几何判断，用和前端同一份县界（`shared/map/boundary/data/jiangsu-county.json`），不按要素属性里的区划代码（同 `.claude/rules/map.md` 的区划裁剪）：地块看不可达极点落在哪个区县，企业看点，建筑跟着所在的地块；市按区县代码的前四位
- 企业只数正常经营的
- 行业：地块的产业类型按"/"拆开、去掉空白，同一块地里重复的只算一次，每个行业都全额计入（各行业的面积加起来会大于总面积）；企业按所属行业；名称不整理，原样
- 建筑密度大于 1 时照实给出，不截断

## 前端只算比例和排行

- 建筑面积构成：各空间类型的 `floorArea` ÷ 合计，为 0 的类不列，合计是 0 时没有这一块
- 建筑密度：Σ`footprint` ÷ Σ`area`（各类加起来再除，不是平均）；`area` 是 0 时写"-"，大于 1 照写、条画满
- 行业排行：按占地面积从大到小，一样时按地块数、企业数、名称；只有企业、没有用地的行业面积是 0，自然排在后面；先列前 10 个（`TOP_INDUSTRIES`），"全部 N 个"展开、"收起"收回，换了区划的数据回到前 10 个
- 空间类型的先后、名称和颜色取 `INDUSTRY_SPACE_TYPES`，换区划时不变；字典里没有的代码原样、灰色、排在后面

## 查询和状态

- key 是 `resourceMapKeys.industryStats(xzqdm)`；换区划时上一个区划的结果留作占位，这个区划失败过、又没有数据时不占位（重试期间转圈，不把失败提示换成上一个区划的数；同 resource-management 的分页）
- 数据属于哪个区划看它回显的 `xzqdm`（`fetchIndustryStats` 核对过），不看是否在查（`industryStatsState`）：
  - 回显的就是要查的：照常显示，后台刷新、刷新失败都不出遮罩
  - 回显的是别的区划（换区划后的占位）：显示它，范围行写的也是它，标为忙（`aria-busy`），300 毫秒后出遮罩
  - 失败时手上只有别的区划的数据：只显示失败，不把旧数放在新区划下
- 失败由面板显示（`silent: true`，不弹全局提示）："统计失败：原因"加"重试"，重试是 `refetch`
- 面板挂载期间才查：放在功能组的标签里，标签关着（卸载）不查；范围只跟区划（页面交给 `IndustryStatsPanel` 的 `region`，没有选时统计全省），不跟图层的过滤、显隐和是否加入

## 面板

标签宽 320（内容 288），窄屏 294、264（内容 262、232），从上到下：

1. 范围行：12 号次要色，"江苏省 · 2025""南京市 / 玄武区 · 2025"（`regionPath`）
2. 概况，两列：产业用地（块数，第二行公顷）、企业（家）、建筑（栋，第二行万平方米）、建筑密度；`enterprises`、`buildings` 为 `null` 时那几格不出现
3. 行业：名称（放不下时省略，悬停的提示写全名和几个数）、右边公顷；下面一根主色细条，按本列最大值；再下面灰字"168 块 · 企业 702 家"
4. 建筑面积构成：一根 100% 的分段条（段之间 2 像素的空隙），颜色取空间类型的字典；下面每类一行：色块、名称、占比，第二行万平方米
5. 建筑密度：合计一行，下面每个有地块的空间类型一行，条的底是 100%

`buildings` 为 `null` 时没有构成和密度两块；`parcels.count` 为 0 时范围行下面只写"没有产业用地"。第一次加载 300 毫秒后转圈写"正在统计…"。

单位：用地公顷、建筑面积万平方米、比例百分比，都是一位小数；数量千分位；数字等宽。条用主色令牌，构成和密度用空间类型的数据色，文字一律用文字的令牌。

不用 ECharts：四块都是条和比例，几十个长名称在窄面板里一行一个更好读；`shared/dashboard` 的图表是驾驶舱固定的深色配色，`ai-chat` 的图表在别的 feature 里不能导入；HTML 的条能在 jsdom 里测，也不多一个分块。

## 测试

- `industry-stats.test.ts`：schema、状态、排行、前 10、构成、密度（面积为 0 时"-"）、格式
- `api.test.ts`、`queries.test.tsx`：MSW 下的请求、回显核对、不弹全局提示、换区划时的占位
- `IndustryStatsView.test.tsx`、`IndustryStatsPanel.test.tsx`：第一次加载、换区划、失败和重试期间、没有产业用地、没有企业和建筑
- `IndustryStatsView.browser.test.tsx`：320、294、264 宽没有横向溢出，长名称省略、数不换行，构成的段按比例
