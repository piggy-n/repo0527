# 数据查询（features/data-query）

对应目录：`apps/yzt/src/features/data-query/`、`apps/yzt/src/pages/data-query/`；决策见 [ADR 0176](../adr/0176-data-query-unified.md)（四合一，取代 [ADR 0104](../adr/0104-data-query-migration.md) 的页面和页签部分）和 [ADR 0186](../adr/0186-data-query-steps.md)（三步填表、全部点查询），迁移记录见 [docs/archive/migration.md](../archive/migration.md)"数据查询"。

2026-11-30 起四个专题合成一个页面 `/data-query`（ADR 0176），原来的四个地址跳过来；"查询统计 → 数据查询"下只有这一项。实测页 `/dev/data-query` 挂真实页面、请求真实接口、不登录。2026-12-08 面板按原型 `local/design/data-query-v3/` 改成三步（ADR 0186）。

## 结构

```
api.ts / queries.ts  结果的一页、命中的要素、导出、属性条件的字段（attribute-dict）；QueryRequest 描述一个对象的一次查询
resource-fields.ts   按资源代码登记的结果列；layerCodeOf 是"资源代码_年份"
conditions.ts        每个对象的条件（字段的值、全部 / 任一满足）、拼接口的 conditions、把条件写成中文的几段（纯函数）
query-layers.ts      查询对象列表的纯函数：加入、移出、排序、改条件，资源的年份选了多少
natural-language.ts  智能问数演示的示例和规则
result-layers.ts     预览（query-preview）和结果（query-result）的样式分组，每个对象一个数据源（纯函数）
composables/
  useDataQuery       编排：页签、资源目录、查询对象、范围、字段、结果、导出；提交、过时、重置、预览分组、智能问数
  useQueryLayers     查询对象的拥有者：年份标签、资源的全选、当前对象、排序、每个对象的条件
  useQueryScope      范围：行政区（默认江苏省，可选市、区县）、框选、多边形（@mx/map-tools 的绘制工具）、上传的 shp，四选一；范围这一步卸载或面板收起时结束正在画的范围
  useQueryResults    一次查询的全部对象：当前对象的结果表（usePagedList）、各对象的条数、命中的要素、定位、画完的提示
  useQueryExport     导出当前对象最后一次成功的查询
  useNaturalLanguage 智能问数：问题、换一组示例、假装识别 2 秒
components/
  DataQueryPanel     面板：两个页签、三步、底栏的查询和重置、浮出的资源目录、智能问数
  QueryObjectList    ① 查询对象：拖动排序、当前对象、条件数、条数、移出
  ResourceYearTree   资源目录：资源名下一行年份标签，三态复选框全选、全不选
  ScopeStep          ② 查询范围：四选一的分段、行政区的级联、画的状态、shp 文件
  ConditionForm      ③ 属性条件：字段、添加条件、全部 / 任一满足、条件表达式（默认收起，中文或 SQL）
  ConditionSentence  条件写成的中文：关键词浅灰、字段名加粗、取值正常；结果区一行，③ 里每个条件一行
  FieldControl       一个字段的控件：INPUT、SELECT、AREA、DATE
  QueryResultPanel   结果：当前对象的名称、条数、查询时的范围和条件（一句话）、表格和分页、导出、收起、最大化和关闭
```

资源目录来自 `shared/resource-catalog`（和现状底图共用一份缓存，见 [resource-catalog.md](resource-catalog.md)）。

## 规则

- 资源一行同现状底图的资源树：几何图标、名称、行尾 30 宽的三态复选框，复选框只是图形、不接指针，点这一行就是全选或全不选；年份标签在下一行。资源目录贴着面板右边浮出，"完成"关上，没有查询对象时自动打开
- 查询对象的一项是资源的一个年份，身份是表名（`bgdc_dltb_2025`）。点资源这一行没全选时把缺的年份整批放到最上面（新的年份在前）；新加入的成为当前对象；移出当前对象时第一项成为当前对象。列表的顺序是地图上的叠放（最上面的画在最上面），只能按住手柄拖或用方向键。每行是勾选框、图例（页面传入 `renderSwatch`，现状底图的默认符号、统一配色）和名称：勾选的才画预览、参与查询，勾选不改底色；点行换当前对象（蓝底），③ 标题上的下拉也能换，两边跟着（用户 2026-12-09）
- 属性条件每个对象一份，字段由 attribute-dict（`property` 资源代码、`year`）给出：只用启用的，默认一个也不列，经"添加条件"加上；重要的在前、名称前一颗星并加粗（卡片和添加列表一样），每个条件都能移出（用户 2026-12-09）；控件按 `control`，不看字段类型；名称是"-"或空时用字段代码；关联了字典的 SELECT 用字典项树（`dictItems`，按 `xh` 排序，代码取 `dm`，没有时取 `mc`），没关联字典的 SELECT 按 INPUT 处理；选了一组按组里的末级项查；字典的下拉上面有搜索和全选（全选选全部末级项），行高 28。字段按对象身份取（换了顺序结果要到下一轮才跟上）
- 条件 SQL：INPUT 几项按"或 / 且"加括号，包含、不包含是 `LIKE '%值%'`，等于是 `=`；SELECT 是 `IN`；AREA 是 `>=`、`<=`；DATE 是 `>=` 开始日、`<` 结束日的第二天。字段之间"任一满足"时整体加括号
- 不自动查询：改了对象、范围、条件都只让结果过时（查询按钮上的圆点），点查询才查；签名是各对象的"表名:条件 SQL"排好序加范围的签名，只调顺序不算。行政区选了还没选市县时不算改动
- 一次查询每个勾选的对象一个 `QueryRequest`：全省、行政区查属性接口（`xzqdm`），画的范围查空间接口（整理过的几何），shp 查上传接口（带每次选文件加 1 的 `fileId`）。查询以后结果区对着当前对象，换当前对象就换结果，回到那个对象上次看的页；各对象的条数和结果表第一页同一个缓存键
- 重置：范围回到行政区的江苏省、清掉全部条件，查询对象保留
- 地图：查询对象的预览用现状底图的默认符号（统一配色，全省、不带条件，ADR 0187；页面传入 `previewStyle`，给不出时画灰色），结果画红色（属性类是带条件的 MVT，空间类是命中的要素）；资源目录写了最小显示级别的，数据源从那一级起
- 定位在下一次渲染之后：全省、行政区定位到区划，画的范围按外包框放大一倍，shp 等命中的要素到了按它们的范围；最大 14 级
- 提示由页面给出：`submit()` 返回结果对象（没有查询对象、行政区没选、shp 没选文件），空间类全部对象的要素都到了报画了几个；结果表的加载失败由表格的 `TableLoadError` 显示
- 结果在查询面板右边、地图控制下面贴底，不压住面板；最大化占满这一块，面板照常显示；关闭清掉结果区和地图上的结果，也不再标过时（用户 2026-12-09）
- 结果区的摘要是查询时的范围和条件写成的一句（"江苏省 范围内，且满足：……"，之后改表单也不变），放不下省略、悬停看全句；点字段名展开面板、回到 ③ 的这个字段并闪一下
- 条件表达式：区块标题，默认收起，"展开 / 收起"；展开是整句中文（"查询 江苏省 范围内 2022年 地类图斑 数据，且满足："后面每个条件一行，条件之间写且 / 或，任一满足时写"满足任一"），能切到 SQL（`SELECT * FROM 表名 WHERE 条件`，范围另外传、不在 SQL 里）；几个条件时全部 / 任一满足在标题下面一直看得到
- 导出当前对象最后一次查询的结果，文件名是"资源名-年份"
- 智能问数是演示：关键字匹配 `natural-language.ts` 的规则，转成一次属性查询，不改条件查询的表单
- 界面不标注配置来源，不加说明性的灰色小字（用户 2026-12-08）

## 测试

- 纯函数：`conditions.test.ts`、`result-layers.test.ts`
- 接口：`api.test.ts`（MSW；空间类带条件；带 File 的 FormData 检查交给公共层的内容）
- 拥有者：`composables/useQueryLayers.test.ts`（年份标签、全选、当前对象、排序、条件）、`composables/useDataQuery.test.ts`（字段、不自动查询、全省查询、摘要、过时、重置、预览）
- 组件：`ResourceYearTree.test.tsx`、`ConditionForm.test.tsx`；页面：`pages/data-query/DataQueryPage.test.tsx`
- 真实引擎：`app/data-query-layers.browser.test.ts`（结果的点、面和画的范围在 MapLibre 上画得出来）
- 生产冒烟：`tools/smoke/data-query.spec.ts`，本地固定的资源目录、字段和接口：瓦片带 token、401 回登录页、旧地址跳转、全省查询（预览瓦片、改条件不查、带条件的结果、过时、导出）、资源的全选和切换当前对象、框选后点查询（带条件、闭合矩形）

## 待实测

- 空间接口（`scope/geojson`、`scope/geojson/page`）和 shp 接口带 `conditions` 时后端是否按条件过滤
- 条件里的括号和 OR 后端是否支持（ADR 0186 后果）
- 测试环境 attribute-dict 的字段都停用，启用以后在真实后端上走一遍 ③
