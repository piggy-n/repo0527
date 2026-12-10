import { computed, defineComponent, type PropType } from 'vue';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { legendEntry, swatchOf } from '../legend';
import type { SymbolMode } from '../resource-symbols';
import { resourceStyle, uniformSymbol } from '../style-registry';
import { LegendPreview } from './LegendPreview';
import { LegendSwatchIcon } from './LegendSwatchIcon';

/**
 * 资源默认样子的小号图例，给别的页面的行首用（数据查询的查询对象，ADR 0187）：发布的默认符号，不带各人的覆盖和过滤；
 * mode 换样式方式，同 defaultResourceLayers
 */
export const DefaultResourceSwatch = defineComponent({
  name: 'DefaultResourceSwatch',
  props: {
    resource: { type: Object as PropType<Resource>, required: true },
    year: { type: Number, required: true },
    mode: { type: String as PropType<SymbolMode>, default: undefined }
  },
  setup(props) {
    // 统一配色只需要单一符号的预览，不必遍历全部分类构造完整图例
    const uniformSwatch = computed(() =>
      props.mode === 'uniform'
        ? swatchOf(uniformSymbol(props.resource, { mode: 'uniform' }, resourceStyle(props.resource.code)))
        : null
    );
    const entry = computed(() =>
      props.mode === 'uniform'
        ? null
        : legendEntry(props.resource, props.year, props.mode === undefined ? undefined : { mode: props.mode })
    );
    return () => {
      if (uniformSwatch.value) {
        return <LegendSwatchIcon swatch={uniformSwatch.value} size="small" />;
      }
      return entry.value ? <LegendPreview entry={entry.value} small /> : null;
    };
  }
});
