# 数据查询（features/data-query）

对应目录：`apps/yzt/src/features/data-query/`、`apps/yzt/src/pages/data-query/`；决策见 [ADR 0176](../adr/0176-data-query-unified.md)（四合一，取代 [ADR 0104](../adr/0104-data-query-migration.md) 的页面和页签部分），迁移记录见 [docs/archive/migration.md](../archive/migration.md)"数据查询"。

2026-11-30 起四个专题合成一个页面 `/data-query`（ADR 0176），原来的四个地址跳过来；"查询统计 → 数据查询"下只有这一项。实测页 `/dev/data-query` 挂真实页面、请求真实接口、不登录。资源树里年份的选法由原型 `local/design/resource-year/` 定（丙"年份标签"加 ①"三态复选框"）；同日用户把复选框放到名称后面、去掉加入了的浅蓝底，和现状底图的资源树一样。

## 结构

```
resource-fields.ts   按资源代码登记的条件字段和结果列（地类图斑、城镇村等用地、学校面和点、医疗机构面和点）；layerCodeOf 是"资源代码_年份"
layer-fields.ts      条件字段：地类编码表只写一份，学校、医疗机构的点层和面层共用一套字段
conditions.ts        条件拼接口的 conditions、浮层里显示的 SQL（纯函数）
query-layers.ts      图层列表的纯函数：加入、移出、排序、改显隐和条件，资源的年份选了多少
api.ts / queries.ts  结果的一页、命中的要素、导出；QueryRequest 描述一个图层的一次查询
result-layers.ts     预览（query-preview）和结果（query-result）的样式分组，每个图层一个数据源（纯函数）
composables/
  useDataQuery       编排：资源目录、图层、范围、结果、导出；提交、重置、预览分组
  useQueryLayers     图层列表的拥有者：年份标签、资源的全选、选中、排序、显隐、每个图层的条件
  useQueryScope      范围：框选、多边形（@mx/map-tools 的绘制工具）、上传的 shp、行政区，四选一
  useQueryResults    一次查询的全部图层：页签、当前页签的结果表（usePagedList）、命中的要素、定位、画完的提示
  useQueryExport     导出当前页签的图层最后一次成功的查询
components/
  QueryLayerPanel    资源图层面板：外壳、图层列表、工具栏、浮层复用 shared/map/layer-panel（同现状底图）
  ResourceYearTree   资源目录：资源名下一行年份标签，三态复选框全选、全不选
  ConditionEditor    筛选条件的卡片、AND/OR、添加查询条件、显示 SQL
  QueryFooter        面板的底栏：空间选择方式、当前范围、查询和重置
  QueryResultPanel   结果：按图层分页签、表格和分页、导出、收起和最大化
```

资源目录来自 `shared/resource-catalog`（和现状底图共用一份缓存，见 [resource-catalog.md](resource-catalog.md)）。

## 规则

- 资源一行同现状底图的资源树：几何图标、名称、行尾 30 宽的三态复选框（没选、横杠、勾），复选框只是图形、不接指针，点这一行就是全选或全不选；加入了没有只看复选框和年份标签，没有底色，读屏写"已加入部分年份""已加入全部年份"。年份标签在下一行，和名称左对齐
- 图层列表的一项是资源的一个年份，身份是表名（`bgdc_dltb_2025`）。点年份标签加入或移出；点资源这一行没全选时把缺的年份整批放到最上面（新的年份在前），全选时全部移出；新加入的选中最上面那个。加入时带上这个资源默认显示的条件（字段的 `shown`）
- 图层行的勾是显示，也决定查不查：只查勾着的图层；最上面的画在最上面、结果页签排在最前。工具栏只有上移、下移、置顶、置底（对着选中的行），透明度、图例、过滤、标注不做（ADR 0176 第 8 节）
- 筛选条件每个图层一份，在面板右边的 `LayerPopover` 里改，箭头对着这一行；移出图层时关上。没登记字段的资源"筛选条件"不能点，结果表的列按返回的字段显示（去掉几何字段）
- 范围四选一，后选的替换先选的，没选时是全省；开始画、选了文件或行政区时上一次的结果作废；选好范围（画完、选了文件或行政区）时，有勾着的图层就直接查询，没有时提示先选图层
- 一次查询每个勾着的图层一个 `QueryRequest`，都带这个图层的条件：全省、行政区查属性接口（`xzqdm`），画的范围查空间接口（整理过的几何），shp 查上传接口（带每次选文件加 1 的 `fileId`，File 序列化后是空对象）
- 结果表只请求当前页签的那一页；换页签回到那个页签上次看的页。提交时回到第一个页签、第 1 页，同一个查询再提交时重新请求（`usePagedList` 的规则）
- 地图：勾着的图层画灰色预览（全省、不带条件），结果画红色（属性类是带条件的 MVT，空间类是命中的要素）；资源目录写了最小显示级别的，数据源从那一级起
- 定位在下一次渲染之后（结果面板已挂上，`useMapOverlay` 量得到）：全省、行政区定位到区划，画的范围按外包框放大一倍，shp 等命中的要素到了按它们的范围；最大 14 级
- 提示由页面给出：`submit()` 返回结果对象（不能查询的原因、选好了范围还没有图层），空间类全部图层的要素都到了报画了几个（`drawn`）；结果表的加载失败由表格的 `TableLoadError` 显示
- 排布：面板和结果在同一列，结果横跨整页，面板占结果以外的高度、资源和图层两段按列的高度分（同现状底图，分割线可以拖、不记偏好），结果最大化时面板不显示；地图控制和底图卡在右上角（ADR 0119），控制栏里有行政区边界的入口（ADR 0128）
- 导出当前页签的图层，文件名是"资源名-年份"

## 测试

- 纯函数：`conditions.test.ts`、`result-layers.test.ts`
- 接口：`api.test.ts`（MSW；空间类带条件；带 File 的 FormData 检查交给公共层的内容，不在 jsdom 里解析 multipart）
- 拥有者：`composables/useQueryLayers.test.ts`（年份标签、全选、排序、条件）、`composables/useDataQuery.test.ts`（全省和行政区、画的范围直接查询、带条件的请求、页签、预览、重置）
- 组件：`ResourceYearTree.test.tsx`、`QueryLayerPanel.test.tsx`、`ConditionEditor.test.tsx`；页面：`pages/data-query/DataQueryPage.test.tsx`
- 真实引擎：`app/data-query-layers.browser.test.ts`（结果的点、面和画的范围在 MapLibre 上画得出来）
- 生产冒烟：`tools/smoke/data-query.spec.ts`，本地固定的资源目录和接口：瓦片带 token、401 回登录页、旧地址跳转、全省查询（预览瓦片、页签、条数、带条件的结果瓦片、导出）、资源的全选和页签切换、框选直接查询（带条件、闭合矩形）

## 待实测

- 空间接口（`scope/geojson`、`scope/geojson/page`）和 shp 接口带 `conditions` 时后端是否按条件过滤；不过滤时带条件的图层在画的范围里查不出正确结果（ADR 0176 后果）
- 资源目录里没登记字段的资源，属性接口按"资源代码_年份"查是否都有表
