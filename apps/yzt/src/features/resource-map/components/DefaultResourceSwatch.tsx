import { defineComponent, type PropType } from 'vue';
import type { Resource } from '@/shared/resource-catalog/catalog';
import { legendEntry } from '../legend';
import type { SymbolMode } from '../resource-symbols';
import { LegendPreview } from './LegendPreview';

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
    return () => (
      <LegendPreview
        entry={legendEntry(props.resource, props.year, props.mode === undefined ? undefined : { mode: props.mode })}
        small
      />
    );
  }
});
