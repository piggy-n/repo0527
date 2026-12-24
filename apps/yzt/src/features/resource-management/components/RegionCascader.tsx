import { ElCascader } from 'element-plus';
import { computed, defineComponent, type PropType } from 'vue';
import { useRegionCatalogQuery } from '@/shared/map/region/queries';
import { REGION_OPTIONS } from '../data-request';
import styles from './RegionCascader.module.scss';

/** 全省、市、区县三级的区划选择，任一级都可以选；值是从全省开始的代码路径 */
export const RegionCascader = defineComponent({
  name: 'RegionCascader',
  props: {
    modelValue: { type: Array as PropType<string[]>, required: true },
    placeholder: String,
    /** 开发样例等纯本地场景传 true，直接沿用本地静态目录，不请求区划接口 */
    local: { type: Boolean, default: false }
  },
  emits: {
    'update:modelValue': (_value: string[]) => true
  },
  setup(props, { emit }) {
    const regionCatalog = useRegionCatalogQuery({ local: props.local });
    const options = computed(
      () => regionCatalog.catalog.value?.cascaderOptions({ includeProvince: true }) ?? REGION_OPTIONS
    );
    return () => (
      <ElCascader
        class={styles.cascader}
        modelValue={props.modelValue}
        onUpdate:modelValue={value => emit('update:modelValue', Array.isArray(value) ? value.map(String) : [])}
        options={options.value}
        props={{ checkStrictly: true }}
        popperClass={styles.popup}
        placeholder={props.placeholder}
        clearable
      />
    );
  }
});
