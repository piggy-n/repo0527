import { MxTitle } from '@mx/ui';
import { ElButton, ElCheckbox, ElRadioButton, ElRadioGroup } from 'element-plus';
import { defineComponent, ref, shallowRef } from 'vue';
import { FeatureSearchPanel } from '@/features/resource-map/components/FeatureSearchPanel';
import { featureLabel, type PickCandidate } from '@/features/resource-map/feature-query';
import { MapPanelGroup, type PanelSlotProps } from '@/shared/map/panel-group/MapPanelGroup';
import { usePanelGroup } from '@/shared/map/panel-group/usePanelGroup';
import styles from './DevMapUiPage.module.scss';
import { SEARCH_SCENES, type SampleSearchScene, sampleFeatureSearch } from './search-samples';

/** 要素搜索的样例：真实的功能组外壳和搜索面板，拥有者是固定状态的假对象；放在提供地图的样例里（外壳登记悬浮元素） */
export const FeatureSearchSample = defineComponent({
  name: 'FeatureSearchSample',
  setup() {
    const scene = ref<SampleSearchScene>('results');
    const twoTargets = ref(false);
    const search = sampleFeatureSearch(scene, twoTargets);
    const panels = usePanelGroup(['feature-search'] as const);
    const collapsed = ref(false);
    // 最后点开的一个，同页面交给资源详情的那一个
    const opened = shallowRef<PickCandidate | null>(null);
    const reopen = () => {
      panels.show('feature-search');
      collapsed.value = false;
    };
    panels.show('feature-search');

    const openedName = () => {
      const candidate = opened.value;
      return candidate ? (featureLabel(candidate.target.resource.code, candidate.properties).name ?? '未命名') : '-';
    };

    return () => (
      <section class={styles.sample} data-sample-search>
        <MxTitle level="panel">要素搜索</MxTitle>
        <p class={styles.note}>固定的搜索状态，不查接口。</p>
        <div class={styles.controls}>
          <ElRadioGroup
            modelValue={scene.value}
            onUpdate:modelValue={value => {
              scene.value = SEARCH_SCENES.find(item => item.id === value)?.id ?? 'results';
            }}
            size="small"
          >
            {SEARCH_SCENES.map(({ id, label }) => (
              <ElRadioButton key={id} value={id}>
                {label}
              </ElRadioButton>
            ))}
          </ElRadioGroup>
          <ElCheckbox
            modelValue={twoTargets.value}
            onUpdate:modelValue={value => (twoTargets.value = value === true)}
            size="small"
          >
            两个可搜索的图层
          </ElCheckbox>
          {!panels.isOpen('feature-search') && (
            <ElButton size="small" onClick={reopen}>
              打开搜索
            </ElButton>
          )}
        </div>
        <div class={styles.stage}>
          <div class={styles.panelColumn}>
            <MapPanelGroup
              group={panels}
              labels={{ 'feature-search': '搜索' }}
              collapsed={collapsed.value}
              collapsible
              onUpdate:collapsed={value => (collapsed.value = value)}
              onClose={() => search.clear()}
            >
              {{
                'feature-search': ({ active }: PanelSlotProps) => [
                  <FeatureSearchPanel
                    search={search}
                    active={active}
                    selectedKey={opened.value?.key ?? null}
                    onOpen={candidate => (opened.value = candidate)}
                  />
                ]
              }}
            </MapPanelGroup>
          </div>
          <p class={styles.note} data-sample-search-opened>
            已打开：{openedName()}
          </p>
        </div>
      </section>
    );
  }
});
