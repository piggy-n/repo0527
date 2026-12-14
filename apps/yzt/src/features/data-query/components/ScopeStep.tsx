import { ElButton, ElCascader } from 'element-plus';
import { defineComponent, onBeforeUnmount, type PropType, ref } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import { districtsOf, JIANGSU_CITIES } from '@/shared/map/region/region-catalog';
import { PROVINCE_NAME, type QueryScopeOwner, type ScopeOption } from '../composables/useQueryScope';
import { PROVINCE_CODE } from '../result-layers';
import styles from './DataQueryPanel.module.scss';

const OPTIONS: readonly { readonly id: ScopeOption; readonly label: string }[] = [
  { id: 'region', label: '行政区' },
  { id: 'rectangle', label: '框选' },
  { id: 'polygon', label: '多边形' },
  { id: 'shp', label: 'shp' }
];

/** 范围选项的图标，结果区的摘要也用 */
export const SCOPE_ICONS: Readonly<Record<ScopeOption, IconName>> = {
  region: 'map-region-locate',
  rectangle: 'draw-rectangle',
  polygon: 'geometry-polygon',
  shp: 'file-upload'
};

const DRAWING_HINTS: Readonly<Record<'rectangle' | 'polygon', string>> = {
  rectangle: '请在地图上绘制矩形',
  polygon: '请在地图上绘制多边形'
};

// 江苏省下面是市、区县，三级都能选；默认江苏省
const REGION_OPTIONS = [
  {
    value: PROVINCE_CODE,
    label: PROVINCE_NAME,
    children: JIANGSU_CITIES.map(city => ({
      value: city.code,
      label: city.name,
      children: districtsOf(city.code).map(district => ({ value: district.code, label: district.name }))
    }))
  }
];

const REGION_PROPS = { checkStrictly: true, expandTrigger: 'hover', emitPath: false } as const;

/** ② 查询范围：四选一，所有查询对象共用；行政区下面是级联选择，框选、多边形画的时候和画好后各一行 */
export const ScopeStep = defineComponent({
  name: 'ScopeStep',
  props: {
    scope: { type: Object as PropType<QueryScopeOwner>, required: true }
  },
  setup(props) {
    const fileInput = ref<HTMLInputElement>();
    // 看不到范围这一步时（清空了查询对象、换到智能问数、选资源、收起面板）不再接着画
    onBeforeUnmount(() => props.scope.stopDrawing());

    const choose = (option: ScopeOption) => {
      if (option === 'shp') {
        // 仅打开文件框，选中文件后再由 chooseFile 替换原范围；在系统弹窗点取消不丢失原范围
        fileInput.value?.click();
        return;
      }
      props.scope.choose(option);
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
            modelValue={props.scope.region.value ?? PROVINCE_CODE}
            options={REGION_OPTIONS}
            props={REGION_PROPS}
            filterable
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
            <span class={styles.scopeText}>{DRAWING_HINTS[active]}</span>
            <ElButton link type="primary" onClick={() => props.scope.choose('region')}>
              取消
            </ElButton>
          </div>
        );
      }
      if (props.scope.scope.value === null) {
        if (current === 'shp') {
          return (
            <button type="button" class={styles.dashed} onClick={() => fileInput.value?.click()}>
              + 选择 shp 文件
            </button>
          );
        }
        return null;
      }
      const scopeOption = summary.value.option;
      const onReplace = () => {
        if (scopeOption === 'shp') {
          fileInput.value?.click();
        } else {
          props.scope.choose(scopeOption);
        }
      };
      return (
        <div class={styles.scopeState}>
          <SvgIcon name={SCOPE_ICONS[scopeOption]} size={14} />
          <span class={styles.scopeText} title={summary.value.text}>
            {summary.value.text}
          </span>
          <button type="button" class={styles.scopeAction} onClick={onReplace}>
            {scopeOption === 'shp' ? '重选' : '重绘'}
          </button>
          <button
            type="button"
            class={styles.scopeClear}
            aria-label="清除范围"
            onClick={() => props.scope.choose('region')}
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
