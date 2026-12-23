import { computed, defineComponent, type PropType } from 'vue';
import { useRegionCatalogQuery } from '@/shared/map/region/queries';
import { industryStatsState, PROVINCE_XZQDM } from '../industry-stats';
import { useIndustryStatsQuery } from '../queries';
import { IndustryStatsView } from './IndustryStatsView';

/**
 * 产业统计的面板：按选中的区划取数，交给 IndustryStatsView 显示。只在挂载期间查（统计标签打开时），
 * 范围只跟区划，不跟图层的过滤、显隐
 */
export const IndustryStatsPanel = defineComponent({
  name: 'IndustryStatsPanel',
  props: {
    /** 选中的区划代码；没有选时为 null，统计全省 */
    region: { type: String as PropType<string | null>, default: null }
  },
  setup(props) {
    const xzqdm = computed(() => props.region ?? PROVINCE_XZQDM);
    const regionCatalog = useRegionCatalogQuery();
    const query = useIndustryStatsQuery(xzqdm);
    const state = computed(() => industryStatsState(xzqdm.value, query.data.value, query.error.value));
    const retry = () => {
      void query.refetch();
    };
    return () => <IndustryStatsView state={state.value} catalog={regionCatalog.catalog.value} onRetry={retry} />;
  }
});
