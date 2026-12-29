---
paths:
  - "apps/yzt/src/features/resource-map/**"
  - "apps/yzt/src/shared/resource-catalog/**"
  - "apps/yzt/src/pages/current-map/**"
  - "apps/yzt/src/pages/dev/{resources,map-ui}/**"
  - "apps/yzt/src/app/resource-layers*"
  - "apps/yzt/tools/probe-resource-classes/**"
  - "apps/yzt/tools/symbol-defaults/**"
---

# 现状底图的资源图层

- 资源的年份按 ADR 0195：一个资源可以选多个年份（显示状态的 `years`，每年各自显隐，最后一年不能移除），列表、顺序、透明度、标注、过滤仍按 `code`，年份是资源行下面的子行（只有一年时没有子行）；没有批量设置年份；每个画着的年份一个数据源，ID 带年份；年份的顺序由用户排（子行拖动，选中子行时的上移下移置顶置底只在这个资源的年份之间），上面的画在上面；同一资源几年同时显示时本体都按资源的样式，打开了年份轮廓的年份叠一层轮廓（ADR 0196、0197，默认关，只画一年也能开；图层后缀 `year-outline`，不是本体也不是叠加项；资源的设置是符号覆盖的可选字段 `yearOutline`，单独设过的年份记在资源覆盖的 `yearOutlines`、不放进按年份的覆盖，都不升版本）；卷帘对比的年份写在地图下角的年份卡（`SwipeYearTags`），不写在拖柄旁；按年份的样式是单独一项偏好（`resource-year-symbols`，键 `code@year`），没单独改过的年份跟着资源，第一次改时抄资源当前的样式作起点、之后不再跟着资源（ADR 0196 第 3 节），资源和年份两部分在拥有者里各一张表（一项读回时不能让另一项的快照变），不改 `storedSymbolsSchema`；卷帘的一侧、模式、分隔条是页面的视图状态，裁剪只由 MapLibre 适配器做（自定义图层：不带地形用裁剪，带地形时贴地的 fill、line 用深度），三维带地形时卷帘按钮先灰着；二维、三维各一套时（ADR 0169）年份按套；界面条目的身份、名称和符号按 `code`，年份作为单独的字段显示（ADR 0052）
- 资源按属性分类按 ADR 0123：取值、名称、颜色写在 `features/resource-map/class-dictionaries.ts`，`style-registry.ts` 按 `code` 登记字段和字典，一个资源一行；取值是符号覆盖的键，改名称不影响已保存的覆盖。图例和地图都只用资源实际有的类别，地类规则用 `only` 列出（ADR 0124），不只在图例里过滤。新的分类先用 `probe:resource-classes` 探查、人工确认，前端不统计瓦片（ADR 0043）；数值字段按大小配色登记成分档规则（`rangeRule`，ADR 0181），档的键和"没有值"的口径同过滤的分档字段，这个属性不再另登记分档的过滤字段（`docs/config/resource-registry.md`"按数值分档配色怎么登记"）
- 资源的最小显示级别按 ADR 0132、0137：层级写在 `shared/resource-catalog/resource-min-zooms.json`，是单张瓦片 6 MB 的实测结果（`probe:resource-classes --tile-cost`，换后端环境或重新切片后重测），脚本的 `ZOOM_FLOORS` 和它一致；这个文件构建时带上一份，同时复制到发布目录，部署时换它、刷新页面就生效，读不到或不合法时用带上的那份，确定的值要同步回仓库（`docs/deployment.md`）；村级调查区、界线、路面范围第一次请求很慢，定 8 级，不按实测放开（ADR 0136）；数据源和图层用同一个级别，只给图层设时瓦片失败会一路请求更低的级别。`VITE_RESOURCE_MIN_ZOOM_ENABLED=false` 时不限制、不读文件，只用于排查和应急；提示、瓦片请求和点选都从目录的 `resource.minzoom` 取值，不单独读开关
- 发布的默认符号按 ADR 0154：`features/resource-map/resource-symbol-defaults.json` 叠加在算出的默认符号上，用户的覆盖再叠加在它上面；只由 `symbols:import` 写入（控制台片段导出、导入、提交，步骤见 `docs/modules/storage.md`），不手改。不能改偏好的版本号和 `storedSymbolsSchema` 的格式，否则别人存下的样式会被当作没存过、下次改动时整条覆盖；样式方式的推导和整理用资源的默认方式（`defaultSymbolMode`），拥有者保存、恢复、预览时都要传。其他测试里这份数据换成空的（`src/test-setup.ts`），断言按代码算出的默认符号；导出文件含登录名，只放 `local/`
- 资源的标注按 ADR 0160：可选的字段在 `shared/resource-catalog/label-fields.ts` 按 `code` 登记（`features/resource-map/label-fields.ts` 重导出，现状底图与数据查询共用），一个资源一行，只列探查到的、瓦片里有的属性，没登记的资源不提供标注；默认都不开（用户 2026-11-16）。显隐是显示状态的 `labeled`，样式是符号覆盖的 `label`，两项偏好都不升版本、不改严；标注在 `resource-labels` 分组，和资源共用数据源，图层 ID 不能落进 `isResourceBodyLayer`（框选估数）；查询详情里那个要素的加强标注在 `selection-labels`，和资源的标注读同一份状态、同一轮提交
- 专题、多值过滤字段、详情字段按 ADR 0177：专题登记在 `style-registry.ts` 那一行的 `themes`，当前专题和取值记在符号覆盖的 `theme`、`themes`，默认是基本专题，切换算改过，id 登记后不改名、不复用；多值字段写 `separator`，按"包含"判断；详情字段在 `detail-fields.ts` 按 `code` 登记，没列出的按接口顺序接在后面；同一个属性在详情、标注、过滤、专题里叫法一致（`label-fields.test.ts`），写法见 `docs/config/resource-registry.md`
- 叠加项和不列"其他"按 ADR 0178：叠加项在 `value-overlays.ts` 按 `code` 登记，面上叠描边，点上改色（包在点图层的 `icon-color` 里，不加图层）、右上角加小标（ADR 0180，按级别插值的 `icon-offset`，不用 `icon-translate`），徽标和小标都要登记才画（面上不画）；有区划时点资源的渲染要素只看点本身在不在区划里（ADR 0180 修改 0051 第 3 节）；`casing: false` 不衬白线；样式记在符号覆盖的 `overlays`，id 登记后不改名、不复用；`hideOther` 只让图例、样式设置、过滤不列"其他""未列出的取值"，地图的表达式照旧保留兜底，不能把 `OTHER_ITEM` 从规则里去掉
- 资源的要素过滤按 ADR 0173：能过滤的字段是分类字段（有分类就有，取值同图例）加 `features/resource-map/filter-fields.ts` 按 `code` 登记的字段（取值来自探查，叫法和代码的名称由人确认，见 `docs/config/resource-registry.md`"过滤的字段怎么选"），数值字段登记成分档（`ranges`；空、null、转不成数字和小于 0 的算没有值，不直接用 `to-number`）；条件是显示状态的 `filter`（勾着的显示，全勾的字段不留），按套、按账号记住，目录到达时整理；只有新出现的资源用登记的默认勾选（`initial`，`defaultFilterOf`），存下的条件（包括清空后的不过滤）不换成默认的；表达式只由 `feature-filter.ts` 给出，和几何过滤一起进资源的每个图层和标注图层（`featureFilterOf`），新加画资源要素的图层也要带上；图例列出全部类别、过滤掉的淡显（`LegendValue.excluded`、地类的 `excluded`，ADR 0175），摘要和"盖住模型"只看画出来的，样式设置的类别列表用不过滤的全部；点选照旧（14 级以下和三维查后端），后端的结果在前端按同一个表达式筛（`serverCandidates`），一页都不符合时接着查
- 三维拉伸（ADR 0181）：面资源在 `style-registry.ts` 那一行登记 `extrusion`（高度字段、层数字段、层高），三维里主图层换成同 ID 的 `fill-extrusion`（拥有者按维度给 `resourcesGroup` 的 `extruded`），二维照旧；要二维统一、三维按类别时再登记 `classifiedInScene`，方式由 `useResourceSymbols` 按维度给出（`fixedModeOf`），不另外按维度判断；颜色取各类的填充色去掉透明度（MapLibre 的颜色预乘透明度），不画花纹、描边，不登记叠加项，不做后端范围识别（不在 `IDENTIFIABLE` 里）；主图层 ID 不变，本体图层、框选估数、插槽不改；三维里点选只取最前面一个（在区划判断之前取，拥有者的 `extrudedInScene`；查模型脚下时取足迹包含命中点的那栋），选中、框选在楼顶画顶盖（`extrusionCap`）、不画地面的填充和描边（`docs/config/resource-registry.md`"三维拉伸怎么登记"）
- 现状底图已确认的界面细节（资源图层面板、请求状态、透明度浮层、图例的浏览与编辑、功能容器与标签、底图 Popover、地图 Tooltip、区划定位、标题栏底色、资源详情）记在 `docs/design/current-map-reference.md` 的"已确认的界面细节"，改这些界面前先读，用户确认新的调整后同步更新那里
