import { ElButton, ElCascader } from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import { districtsOf, JIANGSU_CITIES } from '@/shared/map/region/region-catalog';
import type { QueryScopeOwner, ScopeOption } from '../composables/useQueryScope';
import styles from './DataQueryPanel.module.scss';

const OPTIONS: readonly { readonly id: ScopeOption; readonly label: string }[] = [
  { id: 'province', label: '全省' },
  { id: 'region', label: '行政区' },
  { id: 'rectangle', label: '框选' },
  { id: 'polygon', label: '多边形' },
  { id: 'shp', label: 'shp' }
];

/** 范围选项的图标，结果区的摘要也用 */
export const SCOPE_ICONS: Readonly<Record<ScopeOption, IconName>> = {
  province: 'map-boundaries',
  region: 'map-region-locate',
  rectangle: 'draw-rectangle',
  polygon: 'geometry-polygon',
  shp: 'file-upload'
};

// 行政区停在市或区县；不选是全省
const REGION_OPTIONS = JIANGSU_CITIES.map(city => ({
  value: city.code,
  label: city.name,
  children: districtsOf(city.code).map(district => ({ value: district.code, label: district.name }))
}));

const REGION_PROPS = { checkStrictly: true, expandTrigger: 'hover', emitPath: false } as const;

/** ② 查询范围：五选一，所有查询对象共用；行政区下面是级联选择，框选、多边形画的时候和画好后各一行 */
export const ScopeStep = defineComponent({
  name: 'ScopeStep',
  props: {
    scope: { type: Object as PropType<QueryScopeOwner>, required: true }
  },
  setup(props) {
    const fileInput = ref<HTMLInputElement>();

    const choose = (option: ScopeOption) => {
      props.scope.choose(option);
      if (option === 'shp') {
        fileInput.value?.click();
      }
    };

    const onFileChange = (event: Event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      if (file) {
        props.scope.chooseFile(file);
      }
      // 同一个文件再选一次也触发 change
      input.value = '';
    };

    const renderState = () => {
      const { draw, summary, option } = props.scope;
      const current = option.value;
      const active = draw.active.value;
      if (current === 'region') {
        return (
          <ElCascader
            class={styles.region}
            modelValue={props.scope.region.value ?? undefined}
            options={REGION_OPTIONS}
            props={REGION_PROPS}
            filterable
            clearable
            placeholder="选择市或区县"
            aria-label="行政区"
            onUpdate:modelValue={value => props.scope.setRegion(typeof value === 'string' ? value : null)}
          />
        );
      }
      if (active !== null) {
        return (
          <div class={[styles.scopeState, styles.scopeDrawing]}>
            <SvgIcon name={SCOPE_ICONS[active]} size={14} />
            <span class={styles.scopeText}>{active === 'rectangle' ? '在地图上拖出矩形' : '在地图上画多边形'}</span>
            <ElButton link type="primary" onClick={() => props.scope.choose('province')}>
              取消
            </ElButton>
          </div>
        );
      }
      if (props.scope.scope.value === null) {
        return null;
      }
      return (
        <div class={styles.scopeState}>
          <SvgIcon name={SCOPE_ICONS[summary.value.option]} size={14} />
          <span class={styles.scopeText} title={summary.value.text}>
            {summary.value.text}
          </span>
          <button
            type="button"
            class={styles.scopeClear}
            aria-label="清除范围"
            onClick={() => props.scope.choose('province')}
          >
            <SvgIcon name="close" size={12} />
          </button>
        </div>
      );
    };

    return () => (
      <div class={styles.scope} data-query-scope>
        <div class={styles.segment} role="radiogroup" aria-label="查询范围">
          {OPTIONS.map(item => {
            const on = props.scope.option.value === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={on}
                class={[styles.segmentItem, on && styles.segmentOn]}
                onClick={() => choose(item.id)}
              >
                <SvgIcon name={SCOPE_ICONS[item.id]} size={14} />
                {item.label}
              </button>
            );
          })}
        </div>
        {renderState()}
        <input ref={fileInput} type="file" accept=".zip,.shp" hidden onChange={onFileChange} />
      </div>
    );
  }
});
