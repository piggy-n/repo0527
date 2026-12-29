# shared/resource-catalog：资源目录

现状底图和数据查询共用的资源目录（ADR 0041、0176）：接口、整理、最小显示级别和查询缓存。2026-11-30 从 `features/resource-map` 移来，行为不变。

```
shared/resource-catalog/
├─ api.ts                   资源树 /resource-map/base/tree、部署的最小显示级别 resource-min-zooms.json
├─ catalog.ts               buildCatalog：按 code 去重并合并年份，分类的 ID 是名称路径，异常数据记进 problems
├─ label-fields.ts          各资源瓦片可用的标注字段清单（ADR 0160，现状底图与数据查询共用）
├─ min-zooms.ts             构建带上的最小显示级别、部署文件的格式、资源瓦片的最大级别 SOURCE_MAXZOOM
├─ resource-min-zooms.json  资源到最小显示级别（ADR 0132、0137），同时复制到发布目录
├─ queries.ts               useResourceCatalogQuery：缓存接口树和最小显示级别，select 得出目录
└─ test-data.ts             测试用的资源树（实测结构的一部分）
```

## 用法

```ts
const catalog = useResourceCatalogQuery();
// catalog.data.value：ResourceCatalog | undefined，失败由使用方显示并重试（接口不弹全局提示）
```

- 一个资源的身份是 `code`，年份另外选；瓦片集和查询接口的表名都是"资源代码_年份"
- `categories` 保持接口的顺序，空分类也保留，是否显示由使用方决定；`resources` 按目录顺序
- 后台刷新的内容没变时拿到的还是同一个目录对象（结构共享），使用方可以按引用判断目录变没变
- 最小显示级别只影响地图上画不画、请求不请求瓦片；改层级的步骤见 [config/resource-registry.md](../config/resource-registry.md)、[deployment.md](../deployment.md)

## 为什么在 shared

数据查询四合一（ADR 0176）要从同一份目录里选图层；feature 之间不能互相导入，目录又不属于某一个业务页面，所以和它的接口、缓存一起放在 shared。显示状态、样式登记表、图例这些只有现状底图用的仍在 `features/resource-map`。
