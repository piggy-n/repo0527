import type { ShapeKind } from '@mx/map-tools';
import { ElButton, ElCascader } from 'element-plus';
import { defineComponent, type PropType, ref } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import { districtsOf, findRegion, JIANGSU_CITIES, regionPath } from '@/shared/map/region/region-catalog';
import type { QueryScopeOwner } from '../composables/useQueryScope';
import styles from './QueryFooter.module.scss';

type Method = ShapeKind | 'shp' | 'region';

const METHODS: readonly { readonly id: Method; readonly label: string; readonly icon: IconName }[] = [
  { id: 'rectangle', label: '框选', icon: 'draw-rectangle' },
  { id: 'polygon', label: '多边形', icon: 'geometry-polygon' },
  // 四种排一行，"shp文件导入"放不下
  { id: 'shp', label: 'shp导入', icon: 'file-upload' },
  { id: 'region', label: '行政区', icon: 'map-region-locate' }
];

const SHAPE_NAMES: Readonly<Record<ShapeKind, string>> = { rectangle: '矩形', polygon: '多边形' };

// 行政区停在市或区县（ADR 0176 第 6 节）；不选是全省
const REGION_OPTIONS = JIANGSU_CITIES.map(city => ({
  value: city.code,
  label: city.name,
  children: districtsOf(city.code).map(district => ({ value: district.code, label: district.name }))
}));

const REGION_PROPS = { checkStrictly: true, expandTrigger: 'hover', emitPath: false } as const;

/**
 * 数据查询面板的底栏（ADR 0176 第 6 节）：空间选择方式（框选、多边形、导入 shp、行政区四选一，后选的替换先选的，
 * 选好且有勾着的图层时由页面直接查询），当前的范围和清除，查询、重置各占一半
 */
export const QueryFooter = defineComponent({
  name: 'QueryFooter',
  props: {
    scope: { type: Object as PropType<QueryScopeOwner>, required: true },
    busy: { type: Boolean, default: false }
  },
  emits: {
    submit: () => true,
    reset: () => true
  },
  setup(props, { emit }) {
    const fileInput = ref<HTMLInputElement>();
    // 选行政区的下拉：点"行政区"打开，选好或清除后收起
    const choosingRegion = ref(false);

    const choose = (method: Method) => {
      const { draw } = props.scope;
      if (method === 'region') {
        draw.stop();
        choosingRegion.value = !choosingRegion.value;
        return;
      }
      choosingRegion.value = false;
      if (method === 'shp') {
        draw.stop();
        fileInput.value?.click();
        return;
      }
      draw.toggle(method);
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

    const pressed = (method: Method) => {
      if (method === 'region') {
        return choosingRegion.value || props.scope.scope.value?.kind === 'region';
      }
      return props.scope.draw.active.value === method;
    };

    const renderScope = () => {
      const { draw, scope } = props.scope;
      const active = draw.active.value;
      const current = scope.value;
      if (active !== null) {
        const action = active === 'rectangle' ? '拖动框选' : '单击绘制多边形';
        return <p class={styles.scope}>在地图上{action}，再次点击按钮取消</p>;
      }
      if (current === null) {
        return <p class={[styles.scope, styles.idle]}>未选择范围时查询全省</p>;
      }
      let text = `已选择文件：${current.kind === 'shp' ? current.file.file.name : ''}`;
      if (current.kind === 'shape') {
        text = `已绘制${SHAPE_NAMES[current.shape.kind]}范围`;
      } else if (current.kind === 'region') {
        const region = findRegion(current.code);
        text = `行政区：${region ? regionPath(region) : current.code}`;
      }
      return (
        <div class={styles.scope}>
          <span class={styles.scopeText} title={text}>
            {text}
          </span>
          <ElButton
            link
            type="primary"
            onClick={() => {
              choosingRegion.value = false;
              props.scope.clear();
            }}
          >
            清除
          </ElButton>
        </div>
      );
    };

    return () => (
      <div class={styles.root} data-query-footer>
        <span class={styles.title}>空间选择方式</span>
        <div class={styles.methods}>
          {METHODS.map(method => (
            <button
              key={method.id}
              type="button"
              class={[styles.method, pressed(method.id) && styles.current]}
              aria-pressed={pressed(method.id)}
              onClick={() => choose(method.id)}
            >
              <SvgIcon name={method.icon} size={20} />
              <span>{method.label}</span>
            </button>
          ))}
        </div>
        {choosingRegion.value && (
          <ElCascader
            class={styles.region}
            modelValue={props.scope.region.value ?? undefined}
            options={REGION_OPTIONS}
            props={REGION_PROPS}
            filterable
            clearable
            placeholder="选择市或区县"
            aria-label="行政区"
            onUpdate:modelValue={value => {
              props.scope.setRegion(typeof value === 'string' ? value : null);
              choosingRegion.value = false;
            }}
          />
        )}
        {renderScope()}
        <input ref={fileInput} type="file" accept=".zip,.shp" hidden onChange={onFileChange} />
        <div class={styles.buttons}>
          <ElButton type="primary" loading={props.busy} onClick={() => emit('submit')}>
            查询
          </ElButton>
          <ElButton onClick={() => emit('reset')}>重置</ElButton>
        </div>
      </div>
    );
  }
});
