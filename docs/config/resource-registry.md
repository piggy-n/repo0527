# 资源的登记：分类、标注、过滤、详情、搜索、挂接汇总、专题、叠加项、三维拉伸、最小显示级别

现状底图的资源目录来自后端（ADR 0041），新资源不改前端也会出现在资源图层面板里，但只有默认样式：按在树里的顺序取一种颜色、不按属性分类，不限最小显示级别，不能开标注、不能过滤、不能搜索，详情按接口返回的顺序列字段，三维里也画成平面。要分类、开标注、过滤、限级别、定详情的字段、能搜索，或者另加专题、叠加项、三维里拉伸成立体，就要在前端按资源的 `code` 登记。登记不分年份，对这个资源的所有年份都生效。

后端加了资源、换了一台后端、或者重新切片以后，按下面"新增资源或重新采样"做：先用只读的探查脚本看清后端的字段和取值，人工确认后再改代码。

## 登记在哪里

| 内容 | 文件（`apps/yzt/` 下） | 规则 | ADR |
|---|---|---|---|
| 分类字典：取值、名称、颜色 | `src/features/resource-map/class-dictionaries.ts` | 一个字典最多 10 项（配色板 10 种颜色，`fromPalette`）；同一取值在点层、面层同色 | 0123 |
| 按属性配色 | `src/features/resource-map/style-registry.ts` 的 `RESOURCE_STYLES` | 一个资源一行：`valueRule(字段, 字典)`，点层比面层少的取值用 `pickEntries` 只列实际有的；地类用 `landuse-code` 加 `only` | 0123、0124 |
| 按数值分档配色 | 同上 | 数值字段按大小分档：`rangeRule(字段, 各档, 兜底色)`，见"按数值分档配色怎么登记" | — |
| 瓦片里的图层名例外 | `style-registry.ts` 的 `SOURCE_LAYER_EXCEPTIONS` | 默认等于 `<code>_<年份>`，不一样时登记，否则地图上什么也不画 | 0041 |
| 标注字段 | `src/features/resource-map/label-fields.ts` 的 `ROWS`、`FIELD_NAMES` | 一个资源一行，第一个是默认字段；只列瓦片里有的、业务上看得懂的 | 0160 |
| 过滤的字段 | 分类字段不用登记（有分类就能按它过滤）；别的字段在 `src/features/resource-map/filter-fields.ts` 的 `REGISTERED_FIELDS` | 一个资源一行：属性名、叫法、取值（瓦片里的值），取值来自探查，多值字段加分隔符 `separator`；可以另加取值的分组 `groups`、新出现时的默认勾选 `initial`、兜底一项的叫法 `otherLabel`；不会小于 0 的数值字段（人数、金额）可以登记成分档 `ranges`；只登记取值不多、业务上看得懂的分类字段（类型、等别、权属性质），代码要有人确认过的名称 | 0173 |
| 详情字段 | `src/features/resource-map/detail-fields.ts` 的 `ROWS`，取值的格式在 `field-format.ts` | 一个资源一行：标题、分类、字段的先后和叫法、必显、格式、附注、隐藏的字段、警示条、搜索的字段（`search`）；见"详情字段怎么选" | 0047 |
| 挂接汇总 | `detail-fields.ts` 那一行的 `related` | 别的资源的记录里写着本资源要素的 guid 时，详情里把挂在这个要素上的记录汇总成几行（条数、合计、比例）；见"挂接汇总怎么登记" | — |
| 专题 | `style-registry.ts` 的 `RESOURCE_STYLES` 里的 `themes` | 只给有 `color` 的资源登记：基本专题的名称，另外几套按属性配色；见"专题怎么登记" | — |
| 叠加项 | `src/features/resource-map/value-overlays.ts` 的 `VALUE_OVERLAYS` | 一个资源一行：按另一个属性的取值在面上叠描边和徽标，给点改色、在点的右上角加小标；见"叠加项怎么登记" | — |
| 三维拉伸 | `style-registry.ts` 的 `RESOURCE_STYLES` 里的 `extrusion` | 只对面：高度的字段、层数的字段、层高，三维里主图层换成同 ID 的 `fill-extrusion`；见"三维拉伸怎么登记" | — |
| 最小显示级别 | `src/features/resource-map/resource-min-zooms.json`，发布目录里的同名文件可以直接换 | 单张瓦片解压后 6 MB | 0132、0137 |
| 默认符号 | `src/features/resource-map/resource-symbol-defaults.json` | 只由 `symbols:import` 写入（[storage.md](../modules/storage.md)"发布的默认符号"） | 0154 |
| 规则清单 | `style-registry.test.ts` 的 `RULE_CODES`，`tools/probe-resource-classes/report.ts` 的 `CURRENT_RULE_FIELDS`，`tools/probe-resource-classes/tile-check.test.ts` 里 `rules` 的个数 | 加、删分类规则时三处一起改，测试保证和登记表一致 | 0123 |

## 新增资源或重新采样

### 先选范围

| 范围 | 什么时候选 | 要做的 |
|---|---|---|
| 只处理新资源 | 后端加了资源，时间紧 | 下面的步骤只看新的 `code` |
| 新资源和新年份 | 老资源多了年份，尤其是新的一年成了面板默认显示的年份（最新一年） | 步骤做完以后，再做"新年份的覆盖检查" |
| 全部重测 | 换了后端、重新切片，或者怀疑缓存里的结果过时 | 第 1 步不复制缓存；或者对要重测的资源加 `--refresh --codes=…` |

探查脚本只读后端，结果写进缓存（`raw/` 下一个瓦片集一个文件）。再次运行时跳过缓存里有的瓦片集，只请求新的，所以同一台后端以后再探查都用同一个输出目录。报错的瓦片集也会写进缓存，下次不会重试，要看后端修好了没有时对它们加 `--refresh --codes=…`。

### 步骤

"谁"一列：用户是能连上后端、能登录系统的人，探查要用登录的 token，由用户在自己的终端运行（token 不写进任何输出）；开发者是做登记的人或 AI。命令都是在 `C:\work\repo0527` 下的 PowerShell。

| 步骤 | 命令或做法 | 产物 | 验收 | 谁 |
|---|---|---|---|---|
| 1 建输出目录 | 每台后端一个目录，见表下的命令。新后端第一次探查时，从上一台后端的目录复制 `raw/` 当缓存（同名瓦片集默认数据一样，只请求新的）；每次探查前都记一次快照 | `local/probe/resource-classes-<站点>/`、`raw-before.txt` | 目录在，快照里的个数和 `raw/` 一样 | 开发者 |
| 2 取 token、确认后端在跑 | 浏览器登录那台服务器的系统，F12 控制台运行 `JSON.parse(localStorage.getItem('yzt.session')).token`；`curl.exe -s -o NUL -w "%{http_code}" http://<主机>:<端口>/backend/` | token（只放在终端里） | 返回 401、404 这类就是在跑；502 是后端没起来，先找服务器那边 | 用户 |
| 3 探查 | `$env:YZT_PROBE_TOKEN = '<token>'`，再运行 `pnpm --filter yzt probe:resource-classes --base-url=http://<主机>:<端口>/backend "--out=$out"`。走 nginx 的 `/backend`，后端端口从开发机不一定连得上 | `summary.md`、`candidates.csv`、`report.json`、`raw/` | 结束时打印概览，"网络失败 0 个" | 用户 |
| 4 找出新的 | 快照和 `raw/` 比出这次新请求的瓦片集（命令见表下）；按 `code` 分：没见过的是新资源，见过的是新年份；`report.json` 里没有、登记表里有的是从树里去掉的 | 新资源、新年份、去掉的资源三张清单 | 新请求的瓦片集都归了类 | 开发者 |
| 5 看每个新资源 | `candidates.csv` 里它的几行，加 `raw/<code>_<年份>.json`：总条数和抽样数、每个字段的填写率和取值、各级别瓦片的要素数和字段、`sourceLayers`、报错。先看是不是改名：新资源和去掉的资源年份、条数、字段都一样，就只是换了编码 | 每个新资源的情况 | 报错的、没数据的单独列出，交给后端 | 开发者 |
| 6 定样式和标注 | 按下面"分类字段怎么选""标注字段怎么选"列一张确认表：资源、数据情况、建议的样式、建议的标注字段；要过滤、详情、专题、叠加项时按对应的几节一起列 | 确认表 | 用户确认，或者说"按推荐定" | 开发者提议，用户定 |
| 7 确认取值列全（可选） | 要分类、抽样数又小于总条数时：`--enumerate=<code>:<字段> --years=latest "--out=$out"`（同第 3 步的 token 和地址） | `distinct-values.json` | 枚举完的取值都在字典里 | 用户跑，开发者核对 |
| 8 改代码 | 按"登记在哪里"改；改名的把旧 `code` 的登记改成新的；分类规则三处清单一起改 | 代码改动 | `pnpm typecheck`、`pnpm lint`、`pnpm test:changed` 通过；故意删掉一条新规则，测试因断言失败 | 开发者 |
| 9 最小显示级别（可选） | `--tile-cost --codes=<新资源的 code，逗号分隔> "--out=$out"` | 建议的 `resource-min-zooms.json` | 确认后按 [deployment.md](../deployment.md)"调整资源的最小显示级别"替换，值同步回仓库 | 用户跑，开发者核对 |
| 10 页面上看 | 部署后在现状底图勾上新资源，放大到有数据的地方 | 无 | 颜色、图例、标注都对 | 用户 |

第 1 步，新后端第一次（`<站点>`、`<上一台>` 换成实际的，如 `15-111`）：

```powershell
$out = 'C:\work\repo0527\local\probe\resource-classes-<站点>'
New-Item -ItemType Directory -Force "$out\raw" | Out-Null
Copy-Item 'C:\work\repo0527\local\probe\resource-classes-<上一台>\raw\*' "$out\raw\"
```

每次探查前记快照（同一台后端再探查时，只设 `$out`、记快照）：

```powershell
Get-ChildItem "$out\raw" -Name | Set-Content "$out\raw-before.txt" -Encoding ascii
```

第 4 步，列出这次新请求的瓦片集：

```powershell
Compare-Object (Get-Content "$out\raw-before.txt") (Get-ChildItem "$out\raw" -Name) | Where-Object SideIndicator -eq '=>' | ForEach-Object InputObject
```

- 探查只在南京、苏州、徐州、扬州四个点上采样 7、9、11、14 级，数据只在别的市（如宿迁、无锡）的资源常常只在 z7 看到要素，高级别的字段要在第 10 步看
- 第 7、9 步可以省，省了在 backlog 里记一行，上线前补

### 分类字段怎么选

ADR 0123 第 2 节的规则，加上几次探查的经验：

- 先看有没有同类的资源已经分了类：同一份数据的点层、面层共用一个字典（产业面、产业点共用 `INDUSTRY_SPACE_TYPES`）；已有字典里有同样的编码就复用，不另起颜色
- 字段的先后：编码（如 `cc`，和名称 `ccn` 一一对应）先于类型名称（`type` 这类），再其次是别的字段
- 取值 2～10 个：配色板只有 10 种颜色。多于 10 个时用统一样式，或者只挑主要的几类、其余归"其他"（要用户定）；用户定了全部列出的，字典里写明颜色、按大类分色相（林种 18 类；演示分支的企业点 33 个行业，`INDUSTRY_CATEGORIES`）
- 一个取值占 95% 以上、或者只有一个取值：统一样式（产业空间（宿迁）面 97% 是工业空间）
- 不用这些字段：
  - 城市监测图层里的 `dlbm`、`dlmc`：那是变更前的地类，不是这个图层的类别
  - 地址匹配的级别（如 `ppjb`：门址、门牌号、兴趣点）、数据来源、文件名这类过程字段
  - 只填了"是"的标记（专精特新、高新技术企业这类，填写率很低）
  - 每个市一个取值的行政区（13 个，超过 10 种颜色）
  - 复合取值多的（用 `/` 拼接，如"停车场/应急避难场所"）：要先定归并规则；只是要过滤时，登记成过滤的多值字段，见"过滤的字段怎么选"
- 探查脚本给的"建议"只是按字段名、取值个数打的分，要人判断（2026-11-18 它建议过 `ppjb`）

### 按数值分档配色怎么登记

不会小于 0 的数值字段（层数、高度、人数这类）可以按大小分几档配色：在 `RESOURCE_STYLES` 那一行写 `color: rangeRule(字段, 各档, 兜底色)`（`classification.ts` 的 `RangeColorRule`），专题的 `color` 也能这样写。

| 项 | 写法 |
|---|---|
| 字段 | 瓦片里的属性，小写 |
| 各档 | 从低到高，每档 `{ label, min?, color }`：第一档不写 `min`（从 0 起），其余的 `min` 大于 0、递增；到下一档的下限为止（不含），最后一档没有上限 |
| 兜底色 | 没有数值的要素的颜色，这一项叫"没有值"；要别的叫法时直接写规则，加 `otherLabel` |

- 取值的口径同过滤的分档字段：属性先换成数值（`match-expression.ts` 的 `amountOf`），数字和能转成数字的字符串（"3"、"12.0"）照数值算；空串、`null`、没有这个属性、转不成数字的（"3层"）和小于 0 的（`-9999`）用兜底色。表达式是 `rangeExpression`（`let` 加 `step`），不直接用 `to-number`
- 取值的键按上下限写（"0-2"、"7-"，`range-bands.ts` 的 `bandKeysOf`），是符号覆盖和过滤条件里的键：改了一档的边界，用户给这一档改的样式、存下的勾选都不再认；改叫法、颜色不影响
- 图例、打印的图例、样式设置和按取值配色的一样，列出各档和"没有值"；分类字段的过滤就是这些档、平铺（`filter-fields.ts` 的 `classField`），这个属性不再在 `filter-fields.ts` 登记分档字段，两套档会对不上
- 分档的专题没有对应的过滤字段，换到这个专题时图例不淡显（`legend.ts` 的 `themeFieldOf`）；叠加项的属性也对不上分档的分类字段（叠加项的取值是属性的原值）
- 登记检查（`style-registry.test.ts` 的"按数值分档配色"，查 `RULE_CODES` 里的资源，基本专题和别的专题都查）：档的下限同过滤的分档字段（至少两档、第一档不写下限、后面的大于 0 且递增）；名称（含兜底）不重复；颜色（含兜底）能解析、不重复；属性没有另外登记分档的过滤字段

### 标注字段怎么选

ADR 0160 的规则：

- 只列瓦片里有的：看 `raw/` 里各级别瓦片的字段，不能只看属性；属性里有、瓦片里没有的，打开标注是空的
- 第一个是默认字段：有名称时用名称（企业名称、研发中心名称……），没有时用最能区分要素的（如行业）
- 列业务上看得懂的：名称、类型、行业、类别名称、地类名称、编号
- 不列：个人姓名（如负责人 `fzr`）、统一社会信用代码、地址、电话、注册资本、人数、面积、日期、坐标、`guid`、`id` 这类标识
- 叫法：`FIELD_NAMES` 里有的直接写字段名；这个资源里叫法不同的写成 `[字段, 叫法]`（如 `['type', '行业']`）；新字段在 `FIELD_NAMES` 里加
- 瓦片里的数值常是字符串（"-9999.0"、"1.0"），标注只把 "-9999" 当作空，所以数值字段不做标注

### 过滤的字段怎么选

ADR 0173 的规则：

- 分类字段自动能过滤，取值和名称同图例，不用另外登记
- 别的字段：探查报告（`report.json`）里 `assessed` 推荐、取值不多（几十个以内）的分类字段，取值照 `exact` 的计数全部列出；点层比面层少的取值只列实际有的：写成 `pickValues(全表, ...实际有的取值)`，结果的先后同全表，全表里没有的取值抛错（学校点层的办学类型，产业面、产业点的产业类型，产业点的利用状态）
- 多值字段：一个属性里几项用分隔符连起来的（产业类型"汽车制造业/通用设备制造业"），写 `separator: '/'`，`values` 列拆开后的单个取值（产业面 47 项），取值里不能含分隔符、不能是空串，`feature-filter.test.ts` 现在只对产业面、产业点查这一条。过滤按"包含"（`match-expression.ts` 的 `containsCondition`）：属性和取值两头都包上分隔符再比，含一项勾着的取值就显示，勾"制造业"不会命中"汽车制造业"；一个列出的取值都不含的（新的写法、空值、没有这个属性）算"未列出的取值"。多值字段不参与图例的淡显，见"专题怎么登记"
- 数值分档 `ranges`：人数、金额这类不会小于 0 的数值字段按档过滤，写 `{ property, label, ranges, otherLabel? }`（`RangeField`）。`ranges` 从低到高，每档写叫法和下限 `min`（第一档不写，从 0 起），到下一档的下限为止（不含），最后一档没有上限，所以档连续、不重叠
  - 属性先换成数值（`match-expression.ts` 的 `amountOf`），再按档取结果（`rangeExpression`，`let` 加 `step`；过滤用取真假的 `rangeCondition`）：数字和能转成数字的字符串（"34"、"100.0"）照数值算；空串、`null`、没有这个属性、转不成数字的（"-"、"34人"、"1,000"）和小于 0 的（`-9999`）算兜底一项，不写叫法时叫"没有值"。不能直接用 MapLibre 的 `to-number`：它把 `null` 和空串当成 0。只有空格的字符串仍按 0 算（表达式没有去空白）
  - 存进条件的键按上下限写（"0-10"、"10-50"、"100-"，`range-bands.ts` 的 `bandKeysOf`，分档字段经 `filter-fields.ts` 的 `rangeBandsOf` 调它）：改了一档的边界，存下的这一档的勾选在目录到达时去掉；改叫法不影响。没有分组和默认勾选，不参与图例和叠加项的淡显（`registeredFieldOf` 只给取值字段，分档字段用 `rangeFieldOf`）
  - 带单位的文本（"34人"）不能分档，要后端另给数值字段；详情照原文显示带单位的那个字段
- 分组 `groups`：取值能按业务分成几类时（如登记状态分正常、异常）按组列出，组也能整组勾选；组要覆盖全部取值、每个取值只在一组，组名不重复。兜底一项不用写，自动单独一组接在最后；只有一项的组（包括兜底）在过滤浮层里平铺、不出组名
- 默认勾选 `initial`：资源第一次出现在目录里时（新登记的资源，或者用户存下的偏好里还没有它）只勾这些取值，没列出的和兜底一项不勾；不为空，都是 `values` 里的取值。只对新出现的资源生效：存下的条件照旧，包括清空以后的不过滤和登记默认勾选以前存下的；目录重新到达时不重设；"清空过滤"仍是全部显示，没有"恢复默认"（用户 2026-12-01）；二维、三维各一套时（ADR 0169）两套各自从默认勾选开始。偏好的格式和版本不变（`feature-filter.ts` 的 `defaultFilterOf`，`resource-layers.ts` 的 `mergeDisplayState`）
- 兜底的叫法 `otherLabel`：列表以外的取值、空值、没有这个属性的要素都算兜底一项（多值字段是一个列出的取值都不含的），不写时叫"未列出的取值"；可以写业务上的叫法（如标签的"无标签"），不能和取值、组名重名
- 登记检查（`filter-fields.test.ts` 的"过滤字段的登记检查"，查 `REGISTERED_FIELDS` 里的资源，连同它们的分类字段）：取值的键、名称不重复；有分组时覆盖全部取值、每个只在一组，组名不重复；默认勾选不为空、不重复、都是这个字段的取值，也不是全部；分档至少两档，第一档不写下限，其余的下限大于 0、从小到大；一个资源里字段的属性名不重复
- 叫法和代码的名称由人确认：瓦片里只有代码的（权属性质 `qsxz` 的 30、31……）要先有名称再登记
- 叫法要和分类字段的"分类"（地类是"地类"）分得开，用具体的业务叫法：学校的 `type` 叫"办学类型"，不叫"类型"（用户 2026-11-24："分类"和"类型"容易混淆）；登记了专题的资源，分类字段叫基本专题的名称（产业面叫"空间类型"）。同一个属性在标注、详情、过滤、专题里用同一个叫法，`label-fields.test.ts` 检查各处一致
- 取值按业务的先后排（学校的类型按学段），不按要素数
- 不登记：名称、编号、日期、面积这类取值很多或连续的字段（数值要按大小过滤的登记成分档）

### 详情字段怎么选

没登记的资源照 ADR 0047 第 3 节：详情按接口返回的顺序列全部字段，叫法查三调的字段名表（`LANDUSE_FIELD_LABELS`），查不到时显示字段编码；名称和分类按资源的前缀取（`feature-query.ts` 的 `defaultLabelFields`）。业务字段要排在前面、改叫法、换算面积时，在 `detail-fields.ts` 登记一行 `DetailSpec`：

| 项 | 写法 | 不写时 |
|---|---|---|
| `title` | 详情的标题、候选每行的名称：按顺序取第一个有值的字段 | 必填 |
| `category` | 候选每行的分类：同上，和名称相同时不显示 | 必填，可以是空数组 |
| `fields` | 排在前面的字段，按登记的先后；没列出的按接口返回的顺序接在后面，不是白名单 | 必填 |
| `fields[].field` | 属性名，小写；匹配时不分大小写 | 必填 |
| `fields[].label` | 叫法 | 查三调的字段名表，查不到显示字段编码 |
| `fields[].always` | 没有值时也留在有值的一组，显示"-"；属性里没有这个字段时也列出 | 没有值时放进收起的"没有值"一组 |
| `fields[].format` | 取值的格式：面积 `{ kind: 'area', zeroIsEmpty? }`、数值 `{ kind: 'number', unit, digits? }`、百分比 `{ kind: 'percent', digits? }` | 原样显示 |
| `fields[].note` | 值下面灰色的附注 `{ field, prefix?, suffix? }`：写另一个字段的值，前后加上 `prefix`、`suffix`（成立日期下面的"成立 7 年"）；附注字段放进 `hidden` | 没有附注 |
| `hidden` | 不列出的字段 | 只隐藏 `guid`、`geom`、`geometry` |
| `alert` | 警示条 `{ field, values }`：这个字段的取值是其中一个（整个取值相等）时，详情标题下面一条橙色的警告，写"叫法：原值" | 没有警示条 |
| `search` | 要素搜索 `{ name, code? }`：`name` 是名称字段，按包含查；`code` 是 18 位统一社会信用代码的字段，输入是这样的代码时（不分大小写）按它精确查 | 这个资源不能搜 |
| `related` | 按编号汇总挂接的资源 `{ code, key, after, rows }`，见"挂接汇总怎么登记" | 没有汇总的行 |

- 没有值：`null`、空串、`-9999`、`-999`（数字或字符串）；"-"可能有意义，算有值
- 面积（`field-format.ts` 的 `formatArea`）：第一行平方米取整，第二行灰色的公顷和亩，最多两位小数，1 亩 = 10000/15 平方米，如"12,085 平方米"、"1.21 公顷 · 18.13 亩"；`null`、空串、小于 0（含 `-9999`）是没有值，不是数字的原样显示。`zeroIsEmpty: true` 时 0 也是没有值，只给不会是 0 的量用（占地面积），扣除地类面积这类 0 有意义的不开
- 数值、百分比（`formatFieldValue`）：没有值的口径同面积，0 有值；没有第二行。数值千分位、最多 `digits` 位小数（四舍五入，末尾的 0 去掉，不写时取整），空一格接单位，如"3 层"、"12.5 米"；百分比给 0～1 的比值，写成"48.2%"，大于 1 照写（"125%"），小数位同数值。`digits` 是 0 到 20 的整数，`unit` 不为空、前后没有空白
- 附注（`feature-query.ts` 的 `featureRows`）：本字段没有值时整行显示"-"、不写附注；附注字段没有值（口径同上面的"没有值"，0 有值，写"成立 0 年"）时只写本字段；照附注字段的值写，前端不推算（不从日期算年数）；和 `format` 不同时用（第二行只有一行）
- 选字段：业务字段在前（产业面是空间类型、利用状态、产业阶段、产业类型、占地面积，都必显），后面接沿用三调叫法的字段；和别的字段重复的（`cc` 和 `ccn`）、全是同一个占位值的（`changetype` 全是"-"）放进 `hidden`；含义不明的不登记，按接口的顺序显示编码
- 标题字段要是瓦片里有的：14 级以上的候选用瓦片的属性
- 叫法：同一个属性在详情、标注、过滤、专题里叫法一致，`label-fields.test.ts` 检查（只看写了 `label` 的字段）
- 警示条（`feature-query.ts` 的 `featureAlert`）：字段要在 `fields` 里，叫法用登记的；只认整个取值相等的字符串（同不写分隔符的叠加项），所以不登记在多值字段（写了 `separator`，过滤、叠加按"包含"）和数值分档（过滤的分档字段、按数值分档配色的属性）上；原值照写、不改写；详情到了以前按候选的属性（14 级以上是瓦片的），到了按完整的属性；只是显示，不影响过滤和点选。和叠加项分开登记：同一组取值又要在地图上标出来、在过滤里成组时，取值写成一个常量，几处共用
- 搜索（`useFeatureSearch`，用户 2026-12-01 定的范围和规则）：
  - 只给业务上会按名称找的资源登记；资源要能按 guid 查详情（`feature-query.ts` 的 `DETAIL_PREFIXES`，`feature-query.test.ts` 检查），结果在详情里打开
  - 两个字段都是小写的属性名，在 `fields` 里、写了叫法（搜索框的提示用），两者不同
  - 搜索框的提示是两个叫法用顿号连起来，前面不写"搜索"（读屏名称写全）；294 宽的面板里放得下 14 个字（14 号字），连起来不要超过
  - 走 `attr/page`，`xzqdm` 是 `320000`：全省搜，不按区划
  - 名称去掉 `%`、`_`、`\`（按字面包含查），单引号写两次；18 位代码按 GB 32100 的字符集认（数字和除 I、O、S、V、Z 以外的大写字母），不验校验位
  - 只差会被去掉的字符、代码的大小写的两次输入拼出同一个条件，共用一个查询、不重查（第一批失败了时回车重查），结果里写的是这次的输入
  - 能搜的是画在地图上、没被校验拦下、登记了搜索的资源，不看当前级别；一次 20 条，可以加载更多
  - 结果按资源当前的过滤在前端筛（`serverCandidates`，同点选的后端结果），过滤变了只重筛、不重查；过滤着时一批一个都不符合、后面还有，就接着查，最多 5 页
  - `attr/page` 返回的字段名大小写要和瓦片的一样，否则过滤求值不对
- 登记检查（`detail-fields.test.ts`）：字段名是小写、不重复；隐藏的字段是小写、不在 `fields` 里；`title`、`category` 的字段都在 `fields` 里；`PROBED` 里列了的资源，登记和隐藏的字段都要是探查到的属性，新登记的资源把探查到的属性也加进去；警示条的字段在 `fields` 里、取值不为空不重复，字段按取值过滤（分类字段、登记的取值字段）时取值都在过滤字段的取值里，登记了过滤的字段不是多值字段、数值分档，警示条的字段也不是按数值分档配色的属性；附注字段是小写、在 `hidden` 里，有附注的字段不写 `format`；数值和百分比格式的小数位、单位按上面的写法；搜索的字段是小写的属性名、在 `fields` 里、写了叫法，名称和代码不是同一个

### 挂接汇总怎么登记

别的资源的记录里有一个字段写着本资源要素的 guid（挂接）时，本资源的详情里可以把挂在这个要素上的记录汇总成几行：有几条、某个字段的合计、合计占本要素某个字段的比例。在 `detail-fields.ts` 本资源那一行加 `related`（类型 `RelatedSpec` 在同一个文件）：

| 项 | 写法 | 不写时 |
|---|---|---|
| `code` | 挂接的资源 | 必填 |
| `key` | 挂接资源上写着本要素 guid 的字段，小写的属性名 | 必填 |
| `after` | 这几行插在本资源哪个字段后面，要在 `fields` 里 | 必填 |
| `rows` | 汇总的行，按登记的先后：条数 `{ kind: 'count', label, unit }`；合计 `{ kind: 'sum', label, field, format }`，格式同详情的字段；比例 `{ kind: 'ratio', label, field, of, digits? }`，挂接记录 `field` 的合计除以本要素的 `of`，写成百分比 | 必填，至少一行 |

- 查询（`api.ts` 的 `queryRelatedRecords`）：`attr/page`，`xzqdm` 是 `320000`（全省），条件是挂接字段等于要素的 guid，一页取 1000 条（`RELATED_PAGE_SIZE`）；总数比取到的多时报错、不汇总，不算半份。挂接的资源要能按条件查属性（`feature-query.ts` 的 `DETAIL_PREFIXES`）。真实后端一页能不能取 1000 条、挂接字段有没有索引没实测
- 年份（`related.ts` 的 `relatedYear`）：挂接资源里不晚于本要素年份的最近一年；挂接的资源不在资源目录里、没有这样的年份时，这几行不出现
- 缓存（`queries.ts` 的 `useRelatedRecordsQuery`）：按挂接资源的图层编码、挂接字段和 guid，两个资源按不同字段挂同一个资源时不串；结果标上 key，拥有者（`composables/useRelatedSummary.ts`）比对详情里正在看的要素，换了要素那一轮不把上一个的数当成这个的
- 取值（`related.ts` 的 `relatedValue`）：条数照写，没有记录时"0 栋"；合计只加有值的（数字和数字字符串、不小于 0，`field-format.ts` 的 `amountValue`），有的记录没有值时只合计有值的，都没有值时"-"；没有记录时合计是 0，交给格式（面积开了 `zeroIsEmpty` 时 0 显示"-"，不开时"0 平方米"）；比例在本要素的 `of` 没有值或是 0 时"-"，没有记录时 0%，大于 1 照写；字段名不分大小写
- 显示（`FeatureDetailPanel`）：几行在有值的一组，紧跟在 `after` 字段后面（那个字段没有值、进了收起的一组时照样在这个位置）；加载中值的位置空着，超过 300 毫秒转圈（`useDelayedFlag`），不写"-"；失败时值写灰色的"-"，字段下面一条出错的提示"挂接资源的名称加载失败：原因"，可以重试；详情还在加载时同别的字段一起等
- 接线：现状底图把 `useRelatedSummary(点选, 目录)` 交给 `FeatureDetailWindow` 的 `related`；`/dev/map-ui` 的样例传固定的状态，不查接口
- 登记检查（`detail-fields.test.ts` 的 `relatedProblems`，和别的详情检查一起）：挂接字段是小写的属性名，挂接的资源在 `PROBED` 里时还要是它探查到的属性（这一条在 `unprobedRelatedKeys`，用测试的登记自检）；`after` 在本资源的 `fields` 里；至少一行；挂接的资源登记了详情字段，合计、比例的字段在它的 `fields` 里；比例的分母在本资源的 `fields` 里；每行有叫法，不和别的行、本资源字段的叫法重复；条数的单位、合计的格式、比例的小数位同数值和百分比格式的写法。另外挂接的资源要能按条件查属性（`feature-query.test.ts` 的"挂接的资源能按条件查属性"）

### 专题怎么登记

按属性配色的资源可以另登记几套按属性配色（专题），用户在图例的子图例上方一行专题标签里切换，标签只写专题名（产业面、产业点：空间类型、产业阶段）。在 `RESOURCE_STYLES` 那一行加 `themes`：

| 项 | 写法 |
|---|---|
| `themes.label` | 基本专题（这一行的 `color`）的名称，也是分类字段在过滤里的叫法 |
| `themes.others[].id` | 存进符号覆盖的键（`theme`、`themes`）：小写字母开头，只有小写字母、数字和 `-`；登记后不改名、不复用 |
| `themes.others[].label` | 专题标签上的名称，就是这个属性的叫法 |
| `themes.others[].color` | 这个专题的配色规则，写法同 `color`（`valueRule(字段, 字典)` 或 `rangeRule(字段, 各档, 兜底色)`），字典放 `class-dictionaries.ts` |
| `themes.others[].summary` | 图例摘要的代表取值（ADR 0159），可选，同 `summary` |

- 只给基本专题起名：分类字段要业务上的叫法、又没有别的专题时，`others` 写空数组（`{ label: '…', others: [] }`）；图例不出专题标签（`themeChoices` 为空），名称只用作分类字段在过滤里的叫法，叫法检查照常
- 默认专题是基本专题：发布的默认符号里的 `theme` 不当默认
- 当前专题、各专题的取值记在符号覆盖里（`theme`、`themes`，[storage.md](../modules/storage.md)），二三维共用、按账号记住；切换专题算改过，"恢复默认"回到基本专题。样式方式（按类别、统一）是整层的，不分专题
- 过滤：专题不另生成过滤字段。专题的属性另在过滤里登记成单值字段时，取值和先后要和专题的字典一样，图例按它淡显过滤掉的类别（`legend.ts` 的 `themeFieldOf`）；登记成多值字段、没登记过滤字段的、按数值分档的，换到这个专题时图例不淡显
- 颜色：和基本专题的颜色分开，来回切换时不会把同色看成同一类（产业阶段用配色板的第 6、9、8 色，空间类型用前三色）
- 叫法：基本专题的名称和基本专题的属性在标注、详情里的叫法一致，别的专题的名称和这个属性在标注、详情、过滤里的叫法一致，`label-fields.test.ts` 检查（只查登记了标注或详情字段的资源）
- 登记检查（`style-registry.test.ts` 的"登记的专题都合要求"，查 `RULE_CODES` 里的资源）：有 `color`；id 合要求、不重复；名称（含基本专题）不重复；规则能被 MapLibre 解析，取值、名称、颜色各自不重复（分档的专题按"按数值分档配色怎么登记"的检查）；摘要的取值在规则里；有同属性的单值过滤字段时，取值和先后一样
- 目录到达时的校验（`resource-layers.ts` 的 `validateCatalog`）逐个专题按类别配色校验，一个专题不合法整个资源不画，原因前面写专题名
- `symbols:import` 不导入选的专题和专题的取值（报告里写跳过），现在的发布默认里有的原样写回

### 叠加项怎么登记

按另一个属性的取值，在资源本来的符号上叠加：面上再叠一条描边和一个徽标（产业面的"空置"：按利用状态），填充照旧按当前的配色和专题；点上改色（命中的点只换填充）、在右上角加小标。图例里在类别后面多一行，样式设置里多一块。在 `value-overlays.ts` 的 `VALUE_OVERLAYS` 登记，一个资源一行，几项按图例上的先后：

| 项 | 写法 | 不写时 |
|---|---|---|
| `id` | 覆盖里的键，也是图层 ID 的一段：小写字母开头，只有小写字母和数字；登记后不改名、不复用 | 必填 |
| `label` | 图例、样式设置里的名称 | 必填 |
| `property` | 瓦片里的属性 | 必填 |
| `values` | 命中的取值（探查确认过的），等于其中一个就叠加 | 必填 |
| `separator` | 多值属性的分隔符，含其中一项就叠加，同过滤的多值字段 | 整个取值相等才命中 |
| `outline` | 描边 `{ color, width, dash }`，宽度写档位或像素；`null` 不画 | `OVERLAY_COLOR`（`#D6004A`）的 XL 档（2.4 像素）虚线 |
| `badge` | 面：每块地一个徽标 `{ shape, color, text? }`；点：右上角的小标 `{ shape, color }`，不写字；`null` 不画 | 面：`OVERLAY_COLOR` 的圆，中间是名称的第一个字；点：`OVERLAY_COLOR` 的五角星 |
| `tint` | 改色 `{ color }`，只对点：命中的点只把填充换成这个颜色，形状、大小、描边不变 | 不改色（没有默认） |

- 地图上：描边下面衬一条比它宽 2 像素的白色实线，两层同一条中线、往图斑里收，不压到相邻的图斑；徽标直径 16，不随级别变，字是白色普惠体中粗 10 号，不参与碰撞。徽标每块地一个：画面稳定后（上下文的 `whenSettled`）拥有者 `useOverlayBadges` 整屏查一次承载层画出的命中图斑，按 `guid` 合并被瓦片切开的各片（没有 `guid` 的片各算一块），放在看得见部分的不可达极点（`overlay-badges.ts`、[shared-map.md](../modules/shared-map.md)"面的锚点"）：整块的中间看得见时放那里，看不见时放在画面里、区划里看得见的部分（徽标中心离画布边、区划边至少 9 像素，即徽标半径加 1，离区划边太近的往区划里挪开，放不下时不放），之后只要还看得见就不动，整块的中间露出来时再移过去；新进画面的地块停稳后才有徽标，过滤收窄时立即消失、放宽和换年份后停稳才出现；画面（投影、画布尺寸、区划）、目标（显示状态换了它就换）、承载层数据源的瓦片请求都没变时再稳定不查（三维里模型加载时 MapLibre 每帧都空闲一次），承载层这一轮还在请求瓦片时算了也不记成算完（上下文的瓦片请求晚一帧才更新）；只有瓦片变了时沿用这一帧的画面和放好的锚点，只算片变了的地块；每次稳定都当场按那时的画面算第一轮、随即订阅下一次稳定，一轮求并集超过 12 毫秒时剩下的先取最大的一片，让出主线程后用同一次查到的要素接着算，画面变了就停下；又稳定时输入没变就让它接着算，输入变了（或者开始时承载层的瓦片还没到齐）就作废这一次、按新的画面重新查，目标中途换了照样算完；出错时保留上一次的锚点，同样的输入不重试；打印截图前先刷新一次，不限时间、一次算完
- 图层：资源的矢量数据源上是承载层 `resources-<code>-overlay-<id>-hit`（透明的面，不透明度是常量 0、不画，只供查询求锚点和打印图例认出叠加项；只在画徽标时有）、衬底 `resources-<code>-overlay-<id>-casing`、描边 `resources-<code>-overlay-<id>`，接在资源自己的图层后面；徽标 `resources-<code>-overlay-<id>-badge` 画在资源的徽标数据源 `resources-<code>-badges`（GeoJSON，一块地一个点，点上带着图斑的属性）上，在这个资源的最上面，过滤是命中的条件加要素过滤的条件（在点上照样求值）。过滤、级别、透明度都跟着资源；都不是资源本身的图层（`isResourceBodyLayer` 为 false），点在描边、徽标上也选中这个图斑（面资源点选时连徽标数据源一起查），框选只查矢量数据源、估数不算叠加项的图层
- 几何：面是描边、徽标；点是改色、小标（`badge` 这个部分）；线都不画。点上描边不画，写 `null` 或不写
- 点上：改色包在资源主图层和选中高亮的 `icon-color` 里（`['case', 命中, 颜色, …, 原来的]`，几项都命中时取登记在前的一项），不另加图层，本体图层、框选估数、标注、点选、三维插槽都不变；透明度、过滤照旧。图例一行是改过颜色的 M 档圆点（不跟各类的形状）
- 点的小标：图层 `resources-<code>-overlay-<id>-badge` 在资源的矢量数据源上、接在资源自己的图层后面，过滤是命中的条件加要素过滤，点被过滤掉时小标一起消失；多值属性里命中几项都只画一个。中心在画出的点伸出的 `[side, -up]`（`labels.ts` 的 `pointReach`，各类里取最大，跟着专题和覆盖，同标注让开点），用按级别插值的 `icon-offset`：在屏幕平面上，倾斜、旋转时都在右上角，不按透视缩小；按瓦片的整数级求值（同标注的 `text-offset`），同一级里小标不动、点随级别连续变大，到下一级之前小标慢慢陷进点的边，跨到下一级时再一下挪开，陷进去和挪开的量都是这一级 reach 的增量（x、y 各这么多）：12～16 级的圆点每级 M 档 0.5 像素、L 0.8、XL 1.2，自定义大小最多 2.5，6～12 级是这些的三分之二；伸出得多的形状更大，定位针往上是半径的 2.4 倍（M 档每级 1.2 像素）。不用 `icon-translate`：它是地面上的平移，倾斜 60° 时小标压到点上（实测小标往上的偏移从 4.4 像素降到 2.1 像素，画面上方远处的点只剩 0.7 像素）。半径 5、白色 1 像素描边、不参与碰撞，透明度跟着资源；没有承载层、不建徽标数据源、不经 `useOverlayBadges`。不是本体图层：点在小标上也选中这个点，框选、估数不算。点选时小标图层上查到的要素按到画出的小标的距离算（`pointMarkOf` 按叠加项给出小标：形状、半径、白边同图层，锚点是这一级取整后的 `[side, -up]`），点改大、某一类改大以后小标离点远了也选得中，有区划时也是（点的渲染要素只看点本身在不在区划里，不和容差框求交，ADR 0051 第 3 节的例外）；和点同一个 `guid`，去重后留近的。后端识别仍按点击位置的容差框查，查后端的点资源（现在没有登记）小标离点超过 10 像素时选不中。图例一行是小标本身；同一项既改色又有小标时图例画改过颜色的点
- 同一属性上几项的取值不重叠，一个要素最多命中一项，免得几个徽标叠在同一处；写了 `separator` 的多值属性上，取值不同的几项也会命中同一个要素，同一个多值属性只登记一项；一个点资源最多一项小标（都在右上角，会叠在一起）
- 能改的（`OVERLAY_FIELDS`）：描边是线型、颜色、宽度，徽标（点上是小标，样式设置里叫"小标色"）、改色只有颜色；改动记在符号覆盖的 `overlays`（部分是 `outline`、`badge`、`tint`），和样式方式、专题无关
- 过滤：属性能过滤时（登记的字段按属性名，分类字段按基本专题规则的属性），过滤把命中的取值都滤掉了，图例里这一行淡显，打印的图例不列
- 打印：点的小标按自己的图层认，同面的描边、承载层；打印的图例对资源本体图层上的点按命中条件认出改色（`overlayMatcher`，同图层的条件），改色的点不算它的类别；画面里只有改色的点时只列叠加项那几行
- 叫法：名称用命中的取值（"空置"）；不在 `label-fields.test.ts` 的叫法检查里
- 登记检查（`value-overlays.test.ts` 的"登记的叠加项"）：登记了叠加项的资源把几何写进 `OVERLAY_GEO_TYPES`，按它校验；id 合要求、不重复，名称不重复；取值不为空、不重复，同一属性上的几项取值不重复，只比较整个取值，查不出多值属性上命中同一个要素的几项；每一项在资源的几何上画得出东西，改色只在点上，点上不写描边，点的小标不写字，一个点资源最多一项小标；叠加项的图层和资源的图层一起通过 MapLibre 的校验，登记了专题的每个专题都是；属性能过滤时，取值都在过滤字段的取值里，多值属性的分隔符和过滤字段一样（分类字段不写）
- 目录到达时的校验（`validateCatalog`）连同叠加项的图层一起校验
- `symbols:import` 不导入叠加项的样式（报告里写跳过），现在的发布默认里有的原样写回

### 三维拉伸怎么登记

面资源可以在三维里拉伸成立体（MapLibre 的 `fill-extrusion`）：二维照旧画平面，三维里主图层换成同 ID 的 `fill-extrusion`，同一个矢量数据源，过滤、专题、用户改的颜色、透明度、年份都跟着资源。在 `RESOURCE_STYLES` 那一行加 `extrusion`（类型在 `extrusion.ts`）：

| 项 | 写法 | 不写时 |
|---|---|---|
| `height` | 高度（米）的属性，小写 | 必填 |
| `floors` | 层数的属性，小写；高度没有值时用层数乘层高 | 只看高度 |
| `storey` | 一层的高度（米），大于 0；只在按层数算时用 | 必填 |

- 高度（`extrusion.ts` 的 `extrusionHeight`）：高度大于 0 时用高度，否则层数大于 0 时层数乘层高，都没有时 0（贴地画顶面，不编造高度）；数值的口径同数值分档（`amountOf`：数字串照数值，空串、null、转不成数字的算没有），-9999 这类不大于 0 的也算没有。楼底在 0 米
- 颜色：各类的填充色去掉透明度。MapLibre 的颜色预乘透明度，拉伸的着色器不除回来，照原样传进去半透明的画成暗色、透明的画成黑色（统一样式的面默认是 0.35 的填充）；无填充的类同样用它的填充色。颜色跟着样式方式、专题和用户改的颜色，换专题时颜色变、高度不变
- 花纹、描边不画，样式设置里改花纹、描边对三维的楼不起作用；资源的透明度写在 `fill-extrusion-opacity`（只能是常量）
- 图层：主图层 ID 不变（`resources-<code>`），本体图层、框选估数、三维插槽、标注、打印的图例都不改；数据源、过滤、级别同平面。换维度时 map-core 按样式的 diff 先删后加这一层，数据源不变。推导由拥有者按维度给 `resourcesGroup` 的 `extruded`，`resourceStyleLayers` 只对登记了拉伸的面换；线、点登记了也照旧
- 叠放：面板的先后就是画的先后。MapLibre 里第一个三维图层（拉伸或三维模型层）之后的二维图层不做深度测试：面板里排在楼上面的平面资源、别的资源的选中高亮、标注、区划遮罩整块盖在楼上，排在下面的被楼挡住；拉伸和模型层之间也按先后整块盖住
- 有地形时（`VITE_SCENE_TERRAIN`）上一条不成立：MapLibre 6.12 把面、线这类二维图层先画进纹理再贴到地形上，贴的时候做深度测试，排在楼上面的平面资源被楼挡住（选中高亮、区划遮罩同理，按源码推断）；点、标注不贴，照旧盖在楼上（按源码，没实测）。点选跟着画面：排在最后一个拉伸的面上面的面、线让到它后面，点在屋顶上先取楼，点在没有楼的地方照旧取排在上面的面；点、标注照旧按面板的先后（页面把 app 注入的 `MAP_TERRAIN` 有没有交给 `useFeaturePick` 的 `terrain`）。框选照旧按面板的先后
- 不登记叠加项：地面上的描边、徽标没有深度测试，会整块盖在楼上
- 查询：渲染要素查询按立体形状、按深度从近到远；MapLibre 6.12 在地球段（12 级以下）查不到拉伸的面（实测整个画面都是空的），这一段点选、框选、打印的图例都看不到它
- 点选：三维里只取渲染要素里最前面的一个（看得见的那栋，拥有者的 `extrudedInScene` 交给 `planIdentify`），不出"后面还有一栋"的候选列表；在区划判断之前取，区划外的楼挡在前面时这个资源没有结果、接着看下面的资源，不换成被它挡住的楼。点到模型、楼画在模型下面时查的是模型脚下（ADR 0161），去脚下的视线贴着地面，最前面的常是挡在脚下前面的别的楼：这时取足迹包含命中点的那栋，没有时这个资源没有结果。框选照旧取框里的全部，楼身进了框、足迹在框的地面以外的也算：有区划时只看足迹和整个区划相不相交，不和"框的地面 ∩ 区划"求交（`extrudedInScene` 也交给 `planBox`）；打印的图例同样只看区划（`renderedLegend` 的 `extruded`）
- 选中、框选：三维里在楼顶画一层 1.5 米厚的红色顶盖（`selection-cap`、`selection-batch-cap`，`fill-extrusion`，从楼高到楼高加 1.5 米，楼高同拉伸，拥有者的 `extrusionCap`），不画地面的填充和描边（它们在三维图层之后不做深度测试，会盖在楼上、在墙上画出轮廓）；楼高按瓦片里的属性求。顶盖在 `selection` 分组、模型层之后，模型层画完清了深度：拉伸排在模型层下面时（没有模型在资源之上时都是）前面的楼挡不住顶盖，排在某个模型上面时照常被挡
- 二维、三维各一套已添加的资源时（ADR 0169），要在三维那一套里加入这个资源才拉伸
- 登记检查（`style-registry.test.ts` 的"登记的拉伸都合要求"，查登记表里的全部资源，`registeredStyleCodes`）：字段是小写的属性名，高度和层数不是同一个字段；层高是大于 0 的有限数；没有登记叠加项。是不是面由目录决定，登记表里查不到。另外不能在后端范围识别的数据集里（`feature-query.ts` 的 `IDENTIFIABLE`，`feature-query.test.ts` 的"登记了三维拉伸的资源都不做后端范围识别"）：三维里能后端识别的一律查后端，用的是楼后面的地面点，会查到别的楼
- 目录到达时的校验（`validateCatalog`）：登记了拉伸的面每个专题再按拉伸的样子校验一次，原因前面写"三维："

## 新年份的覆盖检查

分类规则和标注字段按 `code` 对所有年份生效。老资源多了年份时，新的年份可能：分类字段不在了；出现字典里没有的取值（地图和图例里画成"其他"）；标注字段在某几级瓦片里没有。用下面这个一次性的测试，按真实的登记表对探查结果求值：

1. 把代码存成 `apps/yzt/src/features/resource-map/zz-probe-coverage.tmp.test.ts`
2. 运行（`PROBE_ONLY_NEW` 为 `1` 时只看快照以后新请求的瓦片集，不设时看全部）：

```powershell
$env:PROBE_OUT = $out; $env:PROBE_ONLY_NEW = '1'
pnpm --filter yzt exec vitest run --project unit src/features/resource-map/zz-probe-coverage.tmp.test.ts --maxWorkers=1
Remove-Item apps\yzt\src\features\resource-map\zz-probe-coverage.tmp.test.ts
```

3. 结果在 `$out\coverage.md`：第一行是个数，然后是没有取到数据（报错或为空）的瓦片集，最后是有问题的表

```ts
// @vitest-environment node
// 一次性：探查结果对现有分类规则、标注字段的覆盖（docs/config/resource-registry.md"新年份的覆盖检查"），跑完删掉
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createExpression,
  type ExpressionSpecification,
  type StylePropertySpecification
} from '@maplibre/maplibre-gl-style-spec';
import { it } from 'vitest';
import { classExpression, OTHER_ITEM } from './classification';
import { labelFieldsOf } from './label-fields';
import { resourceStyle } from './style-registry';

interface FieldStats {
  readonly values?: Record<string, number>;
  readonly types?: Record<string, number>;
}
interface Stats {
  readonly fields?: Record<string, FieldStats>;
}
interface Tileset {
  readonly code: string;
  readonly year: number;
  readonly attributes?: { readonly stats?: Stats };
  readonly tiles?: readonly { readonly zoom: number; readonly features: number; readonly stats?: Stats }[];
}

// 同 style-registry.ts 的 CLASS_KEY_SPEC：规则求出取值的键，没覆盖的是 $other
const CLASS_KEY_SPEC = {
  type: 'string',
  'property-type': 'data-driven',
  expression: { interpolated: false, parameters: ['zoom', 'feature'] },
  transition: false
} as const satisfies StylePropertySpecification;

// 探查记下的类型只有数字时按数字求值：MapLibre 的 match 不跨类型
const typed = (value: string, stats: FieldStats | undefined): string | number =>
  stats?.types && Object.keys(stats.types).join() === 'number' ? Number(value) : value;

it('覆盖检查', () => {
  const out = process.env.PROBE_OUT ?? '';
  const beforeFile = process.env.PROBE_BEFORE ?? join(out, 'raw-before.txt');
  const onlyNew = process.env.PROBE_ONLY_NEW === '1' && existsSync(beforeFile);
  const before = new Set(onlyNew ? readFileSync(beforeFile, 'utf8').split(/\r?\n/) : []);
  const rows: string[] = [];
  const empty: string[] = [];
  const names = readdirSync(join(out, 'raw')).filter(name => name.endsWith('.json') && !before.has(name));
  for (const name of names.sort()) {
    const tileset = JSON.parse(readFileSync(join(out, 'raw', name), 'utf8')) as Tileset;
    const attributes = tileset.attributes?.stats?.fields ?? {};
    const tiles = (tileset.tiles ?? []).filter(tile => tile.features > 0);
    const problems: string[] = [];
    const rule = resourceStyle(tileset.code).color;
    if (Object.keys(attributes).length === 0 && tiles.length === 0) {
      // 报错（如"系统异常"）或者是空的：分不出字段在不在，单独列
      empty.push(`${tileset.code}_${tileset.year}`);
      continue;
    }
    if (rule) {
      const field = 'property' in rule ? rule.property : rule.kind === 'landuse-code' ? 'dlbm' : 'dlmc';
      const sources = [attributes[field], ...tiles.map(tile => tile.stats?.fields?.[field])];
      if (sources.every(stats => stats === undefined)) {
        problems.push(`分类字段 ${field} 不在属性和瓦片里`);
      }
      const expression = classExpression(rule, item => item.key) as ExpressionSpecification;
      const parsed = createExpression(expression, 'class-key', CLASS_KEY_SPEC);
      if (parsed.result !== 'success') {
        throw new Error(`${tileset.code} 的规则解析不了`);
      }
      const uncovered = new Map<string, number>();
      for (const stats of sources) {
        for (const [value, count] of Object.entries(stats?.values ?? {})) {
          const key: unknown = parsed.value.evaluate(
            { zoom: 10 },
            { type: 'Point', properties: { [field]: typed(value, stats) } }
          );
          if (key === OTHER_ITEM) {
            uncovered.set(value, (uncovered.get(value) ?? 0) + count);
          }
        }
      }
      if (uncovered.size > 0) {
        const list = [...uncovered].map(([value, count]) => `${value}（${count}）`).join('、');
        problems.push(`${field} 画成"其他"的取值：${list}`);
      }
    }
    for (const { field } of tiles.length > 0 ? labelFieldsOf(tileset.code) : []) {
      const missing = tiles.filter(tile => !tile.stats?.fields?.[field]).map(tile => `z${tile.zoom}`);
      if (missing.length > 0) {
        problems.push(`标注字段 ${field} 不在 ${missing.join('、')} 的瓦片里`);
      }
    }
    if (problems.length > 0) {
      rows.push(`| ${tileset.code} | ${tileset.year} | ${problems.join('；')} |`);
    }
  }
  const table = ['| 资源 | 年份 | 问题 |', '|---|---|---|', ...rows].join('\n');
  const head = `${names.length} 个瓦片集，${rows.length} 个有问题，${empty.length} 个没有取到数据（报错或为空）`;
  writeFileSync(join(out, 'coverage.md'), `${head}\n\n没有取到数据：${empty.join('、') || '无'}\n\n${table}\n`);
});
```

结果怎么处理：

| 结果 | 处理 | 例子（2026-11-17，15.111） |
|---|---|---|
| 新的取值画成"其他" | 问清名称后补进字典；已知的"其他"、复合取值不用管 | 福利机构 2026 年的 `08H223A`；文艺场馆的"其他""博物馆/展览馆" |
| 分类字段整年不在 | 记 backlog，交给后端或切片 | 殡葬设施 2022 年没有 `type` |
| 标注字段在某几级瓦片里没有 | 记 backlog：切片补上，或者提高标注的最小级别 | 城市道路、公路 2026 年 z9～z11 没有名称 |
| 取值全部画成"其他" | 多半是类型不对：探查记成数字、字典写的是字符串，改字典或规则 | 耕地等别的 `lyd` |
| 没有取到数据 | 列给后端（"系统异常"、年份列着却是空的） | 城市监测图层的 2021 年 |

- 地类规则这里只按 `dlbm` 求值。地图上 `dlbm` 没对上时还会按 `dlmc` 的历史地类名称再匹配一次，所以表里地类的取值（如 `1208`）不一定真的画成"其他"，要对一下 `dlmc`
- 按数值分档的规则，画成兜底的是没有数值的取值（`-9999`、空串、带单位的文本），表里照样列在"画成'其他'的取值"里
- 只能查探查采样到的地方和级别；高级别和别的市的数据，在页面上看
- 只查基本专题的分类规则和标注字段；专题、过滤字段、详情字段、叠加项的取值对照 `raw/` 里的统计另看

## 检查清单

- 分类规则的三处清单（`RULE_CODES`、`CURRENT_RULE_FIELDS`、`tile-check.test.ts` 里 `rules` 的个数）和登记表一起改
- 改了过滤字段的取值：用户存下的条件里不认识的取值在目录到达时去掉，一个都不认识时这个字段不再过滤（ADR 0173），不用升偏好的版本
- 改了分档的边界：存下的这一档的勾选不再认（键按上下限写），不用升偏好的版本；分档配色的边界同样，用户给这一档改的样式也不再认
- 登记了分档配色的：`style-registry.test.ts` 的"按数值分档配色"的登记检查通过，这个属性没有另外登记分档的过滤字段
- 改了编码的资源：旧 `code` 的登记（规则、标注、过滤、详情、专题、叠加项、例外、最小级别）改成新的，不留两份
- 专题、叠加项的 `id` 是存下的覆盖的键：登记后不改名、不复用；去掉的专题、叠加项，存下的覆盖保留、不生效，不用升偏好的版本
- 登记了叠加项的资源：几何写进 `value-overlays.test.ts` 的 `OVERLAY_GEO_TYPES`
- 登记了三维拉伸的：资源是面，`style-registry.test.ts` 的"登记的拉伸都合要求"通过，没有登记叠加项，不在 `IDENTIFIABLE` 里
- 登记了过滤字段、详情字段（含搜索）、专题、叠加项的，对应的登记检查（`filter-fields.test.ts`、`detail-fields.test.ts`、`style-registry.test.ts`、`value-overlays.test.ts`）和叫法检查（`label-fields.test.ts`）通过；登记了搜索的，`feature-query.test.ts` 的"能按 guid 查详情"通过
- 登记了挂接汇总的：`detail-fields.test.ts` 的挂接汇总检查、`feature-query.test.ts` 的"挂接的资源能按条件查属性"通过；挂接的资源也登记了详情字段
- 第 1 级检查通过（`pnpm typecheck`、`pnpm lint`、`pnpm test:changed`），故意删掉一条新规则时测试因断言失败
- backlog 记下：后端的问题（报错、列着却是空的年份、名称的笔误），没做的枚举和最小显示级别，没在页面上看过的
- 输出目录在 `local/` 下，不入库；同一台后端以后再探查继续用这个目录

## 探查记录

| 日期 | 后端 | 输出目录（`local/probe/` 下） | 结果 |
|---|---|---|---|
| 2026-11-01 | 192.168.153.194 | `resource-classes/` | 80 个资源，第一批分类规则（ADR 0123），后来到 51 个 |
| 2026-11-17 | 192.168.15.111 | `resource-classes-15-111/`（复制上一行的缓存） | 88 个资源，9 个新的：产业面、产业点加分类（共 53 个规则），7 个加标注，城镇开发边界全部报错 |
| 2026-11-18 | 192.168.15.111 | 同上 | 99 个资源：产业空间（宿迁）从 `sydc_*` 改成 `cydc_*`，新增企业查看（无锡），12 个只有 2019 年的资源没有数据 |
