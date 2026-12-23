import { computed, type ComputedRef, type Ref, shallowReadonly, shallowRef } from 'vue';
import { useRegionCatalogQuery } from '@/shared/map/region/queries';
import { LOCAL_REGION_CATALOG, type Region, type RegionCascaderOption } from '@/shared/map/region/region-catalog';

/** 计算设置：年份和监测范围，两个页签共用 */
export interface IndicatorConditions {
  readonly year: Readonly<Ref<number | null>>;
  /** 监测范围：市或区县 */
  readonly region: ComputedRef<Region | null>;
  /** 级联选择器的区划选项（不含全省） */
  readonly regionOptions: ComputedRef<RegionCascaderOption[]>;
  readonly setYear: (year: number | null) => void;
  /** 不认识的代码抛错 */
  readonly setRegion: (code: string | null) => void;
  /** 回到默认条件（当年、南京市），不是清空：页面始终有可用的条件 */
  readonly reset: () => void;
}

export interface UseIndicatorConditionsOptions {
  /** 仅使用本地静态目录（开发样例不请求后端） */
  readonly localRegions?: boolean;
}

// 默认条件沿用旧页面
const DEFAULT_REGION = '320100';

const currentYear = () => new Date().getFullYear();

export function useIndicatorConditions(options: UseIndicatorConditionsOptions = {}): IndicatorConditions {
  const regionCatalog = useRegionCatalogQuery({ local: options.localRegions });
  const activeCatalog = computed(() => regionCatalog.catalog.value ?? LOCAL_REGION_CATALOG);
  const year = shallowRef<number | null>(currentYear());
  const regionCode = shallowRef<string | null>(DEFAULT_REGION);

  const setRegion = (code: string | null) => {
    if (code !== null && activeCatalog.value.find(code) === undefined) {
      throw new Error(`区划目录里没有 ${code}`);
    }
    regionCode.value = code;
  };

  return {
    year: shallowReadonly(year),
    region: computed(() => (regionCode.value === null ? null : (activeCatalog.value.find(regionCode.value) ?? null))),
    regionOptions: computed(() => activeCatalog.value.cascaderOptions({ includeProvince: false })),
    setYear: value => (year.value = value),
    setRegion,
    reset: () => {
      year.value = currentYear();
      regionCode.value = DEFAULT_REGION;
    }
  };
}
