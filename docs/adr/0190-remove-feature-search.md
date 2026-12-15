# 0190. 去掉现状底图的要素搜索

- 状态：已接受（用户 2026-12-14 要求去掉右侧工具栏的"搜索"）
- 日期：2026-12-14
- 取代：ADR 0179

## 背景

ADR 0179 在现状底图加了要素搜索：业务组定位组的"搜索"按钮、右侧功能组的"搜索"标签，按 `detail-fields.ts` 登记的 `search` 字段查属性接口，点一条交给点选拥有者的 `open` 打开详情。真实登记里一直没有资源登记 `search`（企业点没登记），界面上只能看到"没有可搜索的图层"。用户 2026-12-14 要求去掉这个按钮。

## 决定

- 去掉工具栏的"搜索"按钮（`feature-search`）和图标 `map-feature-search`、功能组的"搜索"标签、`FeatureSearchPanel`、拥有者 `useFeatureSearch`、查询 `useFeatureSearchQuery`、接口 `searchFeatures` 和 `searchCondition`、详情登记的 `search` 字段、`searchTargets`、`searchLabels`，以及开发页的搜索样例。
- 点选拥有者的 `open`（从别处打开一个要素的详情）只有搜索在用，一起去掉；ADR 0047 回到只有点选、框选两个入口。
- 业务组少一个按钮，现状底图排成一列要的地图区高度从 765 回到 733（同 ADR 0174）。
- 属性分页接口 `GET /api/query/attr/page` 照旧用于点选的候选和挂接汇总。

## 后果

- 以后要再做搜索，从 ADR 0179 和去掉它的提交之前的代码找回做法，入口、范围要重新和用户定。
- `docs/backlog.md` 里 ADR 0179 的待办随之删掉。
