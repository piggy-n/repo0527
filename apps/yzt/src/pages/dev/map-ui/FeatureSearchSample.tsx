import { MxTitle } from '@mx/ui';
import { ElCheckbox, ElRadioButton, ElRadioGroup } from 'element-plus';
import { defineComponent, ref, shallowRef, watch } from 'vue';
import { FeatureSearchPanel } from '@/features/resource-map/components/FeatureSearchPanel';
import { featureLabel, type PickCandidate } from '@/features/resource-map/feature-query';
import { MapPanelGroup, type PanelSlotProps } from '@/shared/map/panel-group/MapPanelGroup';
import { usePanelGroup } from '@/shared/map/panel-group/usePanelGroup';
import { MapToolbar } from '@/shared/map/toolbar/MapToolbar';
import styles from './DevMapUiPage.module.scss';
import { SEARCH_SCENES, type SampleSearchScene, sampleFeatureSearch } from './search-samples';

/**
 * 要素搜索的样例：真实的功能组外壳、搜索面板和工具栏按钮，拥有者是固定状态的假对象；放在提供地图的样例里
 * （外壳和工具栏登记悬浮元素）
 */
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
    // 工具栏的入口：同页面，正在显示时关闭，否则打开并展开
    const toggle = () => {
      panels.toggle('feature-search', !collapsed.value);
      collapsed.value = false;
    };
    // 关掉标签（标签上的叉、再点入口）时清空关键字，同页面
    watch(
      () => panels.isOpen('feature-search'),
      open => {
        if (!open) {
          search.clear();
        }
      }
    );
    panels.show('feature-search');

    const openedName = () => {
      const candidate = opened.value;
      return candidate ? (featureLabel(candidate.target.resource.code, candidate.properties).name ?? '未命名') : '-';
    };

    return () => {
      const { current } = panels.state.value;
      return (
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
          </div>
          <div class={styles.stage}>
            <div class={styles.toolsRow}>
              <div class={styles.panelColumn}>
                <MapPanelGroup
                  group={panels}
                  labels={{ 'feature-search': '搜索' }}
                  collapsed={collapsed.value}
                  collapsible
                  onUpdate:collapsed={value => (collapsed.value = value)}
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
              <MapToolbar
                compact
                groups={[['feature-search']]}
                actions={{ 'feature-search': toggle }}
                opened={panels.state.value.open}
                pressed={!collapsed.value && current ? [current] : []}
              />
            </div>
            <p class={styles.note} data-sample-search-opened>
              已打开：{openedName()}
            </p>
          </div>
        </section>
      );
    };
  }
});
