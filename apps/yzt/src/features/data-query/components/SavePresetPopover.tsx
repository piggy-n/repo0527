import { MxTitle } from '@mx/ui';
import { ElButton, ElInput } from 'element-plus';
import { defineComponent, nextTick, onMounted, type PropType, ref, watch } from 'vue';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import {
  defaultPresetName,
  MAX_PRESET_NAME_LENGTH,
  presetConditionCount,
  presetScopeText,
  type QueryPresetPayload
} from '../query-presets';
import styles from './QueryPresetsPopover.module.scss';

/** 左侧条件查询面板顶栏外移的「保存为常用方案」轻浮层（320px，与查询方案列表互斥） */
export const SavePresetPopover = defineComponent({
  name: 'SavePresetPopover',
  props: {
    snapshot: { type: Object as PropType<QueryPresetPayload>, required: true },
    /** 当前范围是否为本地 SHP（SHP 文件不随方案持久化，仅此时显示短提示） */
    isShp: { type: Boolean, default: false }
  },
  emits: {
    save: (name: string) => typeof name === 'string',
    close: () => true
  },
  setup(props, { emit }) {
    const name = ref(defaultPresetName(props.snapshot.objects, props.snapshot.scope));
    const dirty = ref(false);
    const inputRef = ref<{ focus?: () => void; select?: () => void }>();

    // 用户未手动改名时，随左侧查询快照同步刷新默认方案名
    watch(
      () => defaultPresetName(props.snapshot.objects, props.snapshot.scope),
      next => {
        if (!dirty.value) {
          name.value = next;
        }
      }
    );

    onMounted(() => {
      void nextTick(() => {
        inputRef.value?.focus?.();
        inputRef.value?.select?.();
      });
    });

    const submit = () => {
      const trimmed = name.value.trim();
      if (trimmed === '') {
        return;
      }
      emit('save', trimmed);
    };

    const handleKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && !event.isComposing) {
        submit();
      } else if (event.key === 'Escape') {
        emit('close');
      }
    };

    return () => {
      const { objects, scope } = props.snapshot;
      const conditionCount = presetConditionCount(objects);
      const isShape = scope.kind === 'shape';
      return (
        <section
          class={[styles.popover, styles.savePopover]}
          role="dialog"
          aria-label="保存为常用方案"
          data-save-preset-popover
        >
          <header class={styles.head}>
            <MxTitle level="section">保存为常用方案</MxTitle>
            <ElButton class={styles.iconBtn} link aria-label="关闭" onClick={() => emit('close')}>
              {{ icon: () => <SvgIcon name="close" size={15} /> }}
            </ElButton>
          </header>
          <div class={styles.saveBody}>
            <ElInput
              ref={inputRef}
              size="small"
              maxlength={MAX_PRESET_NAME_LENGTH}
              modelValue={name.value}
              placeholder="方案名称"
              aria-label="方案名称"
              data-save-preset-input
              onUpdate:modelValue={(value: string) => {
                dirty.value = true;
                name.value = value;
              }}
              onKeydown={(event: KeyboardEvent | Event) => {
                if (event instanceof KeyboardEvent) {
                  handleKeydown(event);
                }
              }}
            />
            <div class={styles.savePreview}>
              <div class={styles.objectsLine}>
                {objects.map((item, index) => (
                  <span key={`${item.code}_${item.year}`}>
                    {index > 0 && <span class={styles.objectSep}>·</span>}
                    <span>{item.name}</span>
                    <span class={styles.objectYear}>{item.year}</span>
                  </span>
                ))}
              </div>
              <div class={styles.metaRow}>
                <span class={styles.scopeItem}>
                  <SvgIcon name={isShape ? 'draw-rectangle' : 'map-coordinate-locate'} size={13} />
                  <span class={styles.scopeText}>{presetScopeText(scope)}</span>
                </span>
                {conditionCount > 0 && (
                  <span class={styles.condTag}>
                    <SvgIcon name="layer-filter" size={11} />
                    <span>{conditionCount} 条</span>
                  </span>
                )}
              </div>
            </div>
            {props.isShp && (
              <div class={styles.shpNote} data-save-preset-shp-note>
                SHP 文件不随方案保存
              </div>
            )}
            <div class={styles.saveActions}>
              <ElButton size="small" onClick={() => emit('close')}>
                取消
              </ElButton>
              <ElButton
                size="small"
                type="primary"
                disabled={name.value.trim() === ''}
                data-save-preset-submit
                onClick={submit}
              >
                保存
              </ElButton>
            </div>
          </div>
        </section>
      );
    };
  }
});
