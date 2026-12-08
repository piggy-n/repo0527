import { MxTitle } from '@mx/ui';
import { ElButton, ElRadioButton, ElRadioGroup } from 'element-plus';
import { computed, defineComponent, ref } from 'vue';
import { IndustryStatsView } from '@/features/resource-map/components/IndustryStatsView';
import { MapPanelGroup } from '@/shared/map/panel-group/MapPanelGroup';
import { usePanelGroup } from '@/shared/map/panel-group/usePanelGroup';
import styles from './DevMapUiPage.module.scss';
import { STATS_SCENES, type StatsScene, statsSample } from './stats-samples';

/**
 * 产业统计的样例：真实的功能组外壳和统计内容，状态是固定的，不查接口；放在提供地图的样例里（外壳登记悬浮元素）
 */
export const IndustryStatsSample = defineComponent({
  name: 'IndustryStatsSample',
  setup() {
    const scene = ref<StatsScene>('province');
    const state = computed(() => statsSample(scene.value));
    const panels = usePanelGroup(['industry-stats'] as const);
    const collapsed = ref(false);
    const retries = ref(0);
    panels.show('industry-stats');
    // 关掉标签以后从这里再打开
    const reopen = () => {
      panels.show('industry-stats');
      collapsed.value = false;
    };

    return () => (
      <section class={styles.sample} data-sample-stats>
        <MxTitle level="panel">产业统计</MxTitle>
        <p class={styles.note}>固定的统计结果，不查接口。</p>
        <div class={styles.controls}>
          <ElRadioGroup
            modelValue={scene.value}
            onUpdate:modelValue={value => {
              scene.value = STATS_SCENES.find(item => item.id === value)?.id ?? 'province';
            }}
            size="small"
          >
            {STATS_SCENES.map(({ id, label }) => (
              <ElRadioButton key={id} value={id}>
                {label}
              </ElRadioButton>
            ))}
          </ElRadioGroup>
          <ElButton size="small" disabled={panels.isOpen('industry-stats')} onClick={reopen}>
            打开
          </ElButton>
        </div>
        <div class={styles.stage}>
          <div class={styles.panelColumn}>
            <MapPanelGroup
              group={panels}
              labels={{ 'industry-stats': '统计' }}
              collapsed={collapsed.value}
              collapsible
              onUpdate:collapsed={value => (collapsed.value = value)}
            >
              {{
                'industry-stats': () => [
                  <IndustryStatsView key={scene.value} state={state.value} onRetry={() => retries.value++} />
                ]
              }}
            </MapPanelGroup>
          </div>
          <p class={styles.note} data-sample-stats-retries>
            重试：{retries.value} 次
          </p>
        </div>
      </section>
    );
  }
});
