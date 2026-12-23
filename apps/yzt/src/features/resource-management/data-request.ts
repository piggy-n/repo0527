import { LOCAL_REGION_CATALOG, type RegionCascaderOption } from '@/shared/map/region/region-catalog';

// 自助取数和下载申请的区划选项；图层、格式和时间格式在 shared/data-request，系统管理也用（ADR 0092）

export type RegionOption = RegionCascaderOption;

/** 全省、市、区县三级，本地兜底目录（ADR 0036），任一级都可以选 */
export const REGION_OPTIONS: RegionOption[] = LOCAL_REGION_CATALOG.cascaderOptions({ includeProvince: true });

/** 默认的区划：全省 */
export const PROVINCE_PATH = ['320000'];
