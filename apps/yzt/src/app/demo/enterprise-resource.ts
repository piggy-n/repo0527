// 演示的企业点资源（docs/demo/industry-space.md）：编码、名称、年份和瓦片集名。
// 经 demo-resources.ts、install.ts 跟着 app/http.ts 进入口包，所以只放常量

export const DEMO_ENTERPRISE_CODE = 'csxhjctb_qyjy';
export const DEMO_ENTERPRISE_NAME = '企业点';
export const DEMO_ENTERPRISE_YEAR = 2026;

/** 瓦片集名，同 style-registry.ts 的 tilesetOf；瓦片里的图层名也是它（测试保证和 sourceLayerOf 一致） */
export const DEMO_ENTERPRISE_TILESET = `${DEMO_ENTERPRISE_CODE}_${DEMO_ENTERPRISE_YEAR}`;
