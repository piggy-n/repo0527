import { provideMap } from '@mx/map-vue';
import { MxPanel, MxTitle } from '@mx/ui';
import { ElButton, ElRadioButton, ElRadioGroup } from 'element-plus';
import { computed, defineComponent, ref, shallowRef } from 'vue';
import { RouterLink } from 'vue-router';
import { FeatureDetailWindow } from '@/features/resource-map/components/FeatureDetailWindow';
import { ResourceLegend } from '@/features/resource-map/components/ResourceLegend';
import { ResourceLegendReset } from '@/features/resource-map/components/ResourceLegendReset';
import { useResourceLayers } from '@/features/resource-map/composables/useResourceLayers';
import { useResourcePanelLayout } from '@/features/resource-map/composables/useResourcePanelLayout';
import { useResourceSymbols } from '@/features/resource-map/composables/useResourceSymbols';
import { useSceneModels } from '@/features/scene-models/composables/useSceneModels';
import { BasemapPanel } from '@/shared/map/basemap/BasemapPanel';
import { basemapOption } from '@/shared/map/basemap/basemap-style';
import { BasemapThumbnail } from '@/shared/map/basemap/BasemapThumbnail';
import { useBasemap } from '@/shared/map/basemap/useBasemap';
import { BoundarySettingsPanel } from '@/shared/map/boundary/BoundarySettingsPanel';
import { useBoundaries } from '@/shared/map/boundary/useBoundaries';
import { MapCard } from '@/shared/map/card/MapCard';
import type { ListSplit } from '@/shared/map/layer-panel/panel-split';
import { MapPanelGroup, type PanelSlotProps } from '@/shared/map/panel-group/MapPanelGroup';
import { usePanelGroup } from '@/shared/map/panel-group/usePanelGroup';
import { type MapOptionsContext, MapOptionsPopover } from '@/shared/map/popover/MapOptionsPopover';
import { ALL_REQUEST_KINDS } from '@/shared/map/request-status/request-status';
import { RequestStatusChip } from '@/shared/map/request-status/RequestStatusChip';
import type { RequestStatus } from '@/shared/map/request-status/useRequestStatus';
import { MapToolbar } from '@/shared/map/toolbar/MapToolbar';
import { RouteName } from '@/shared/router/route-names';
import { modelKey } from '@/features/scene-models/layer-panel';
import { CurrentMapLayerPanel } from '../../current-map/layer-panel/CurrentMapLayerPanel';
import { useCurrentLayers } from '../../current-map/layer-panel/useCurrentLayers';
import styles from './DevMapUiPage.module.scss';
import { FeatureSearchSample } from './FeatureSearchSample';
import { IndustryStatsSample } from './IndustryStatsSample';
import { DEFAULT_DETAIL_SAMPLE, DETAIL_SAMPLES, sampleSpecOf } from './sample-details';
import { samplePick } from './sample-pick';
import { SAMPLE_CATALOG, SAMPLE_MODELS, SAMPLE_REQUESTS, SAMPLE_THUMBNAILS } from './samples';

// 数据加载的明细用固定的几项，时钟不走：只看明细的位置和外观
const SAMPLE_REQUEST_STATUS: RequestStatus = {
  items: computed(() => SAMPLE_REQUESTS),
  now: ref(10_000),
  display: ref({ settledAt: null }),
  loadingKeys: computed(() => new Set<string>()),
  failedKeys: computed(() => new Set<string>()),
  kinds: computed(() => ALL_REQUEST_KINDS)
};

// 示例只装配现有组件；不挂载地图引擎、不绑定瓦片、不传入偏好范围
const MapUiSamples = defineComponent({
  name: 'MapUiSamples',
  props: {
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    /** 二维、三维各一套已添加的资源（ADR 0169，现状底图按 .env 的开关）；换了要重建样例 */
    perDimension: { type: Boolean, default: false }
  },
  setup(props) {
    const map = provideMap({
      groups: ['resources'],
      camera: { center: [119.4, 32.9], zoom: 16, bearing: 0, pitch: 0 }
    });
    const catalog = shallowRef(SAMPLE_CATALOG);
    const symbols = useResourceSymbols({ catalog });
    const layers = useResourceLayers(map, { catalog, symbols, perDimension: props.perDimension });
    // 模型只进面板：没有画布，三维里也不加载；没有请求状态，行上不转圈
    const models = useSceneModels(map, SAMPLE_MODELS);
    const layerList = useCurrentLayers(layers, models);
    const layout = useResourcePanelLayout();
    const boundaries = useBoundaries();
    const basemap = { ...useBasemap(), thumbnails: SAMPLE_THUMBNAILS };
    const panels = usePanelGroup(['legend', 'boundaries'] as const);
    const collapsed = ref(false);
    const editing = ref(false);
    // 左右两边的图例编辑同一个资源时互斥，后打开的为准，接法同 CurrentMapPage（ADR 0157）
    const legendCode = ref<string | null>(null);
    const legendEditingCode = ref<string | null>(null);
    const basemapOpen = ref(false);
    // 数据加载的明细量这里的面板（列里的第一个元素）和区域，按面板发出的两段高度重新放，同现状底图页
    const requestArea = ref<HTMLElement>();
    const requestColumn = ref<HTMLElement>();
    const requestPanel = () => {
      const panel = requestColumn.value?.firstElementChild;
      return panel instanceof HTMLElement ? panel : null;
    };
    const requestSplit = shallowRef<ListSplit | null>(null);
    // 切换样例只改加入当前地图的资源，年份与样式继续由真实拥有者维护
    const codes = [...SAMPLE_CATALOG.resources.keys()];
    const modelKeys = SAMPLE_MODELS.map(model => modelKey(model.id));
    const selectCount = (count: number) => {
      layerList.remove(modelKeys);
      layers.remove(codes);
      layers.add(codes.slice(0, count));
    };
    // 平铺列表（ADR 0161）：模型在最上面，资源在它下面
    const withModels = () => {
      selectCount(codes.length);
      layerList.add(modelKeys);
    };
    const open = (id: 'legend' | 'boundaries') => {
      panels.toggle(id, !collapsed.value);
      collapsed.value = false;
    };
    // 展示真实状态，尤其用于比较批量年份和单个资源年份
    const displays = computed(() => layers.state.value.order.map(code => ({
      code,
      name: SAMPLE_CATALOG.resources.get(code)?.name ?? code,
      display: layers.state.value.displays.get(code)
    })));
    // 资源详情：固定的点选结果，切换几种详情；示例场所的登记只在本页
    const detailPick = samplePick(DEFAULT_DETAIL_SAMPLE);
    const detailSample = ref(DEFAULT_DETAIL_SAMPLE.id);
    const detailCollapsed = ref(false);
    const showDetail = (id: string) => {
      const sample = DETAIL_SAMPLES.find(item => item.id === id);
      if (sample) {
        detailSample.value = id;
        detailPick.show(sample);
      }
    };
    selectCount(codes.length);
    panels.show('legend');

    return () => (
      <div style={{ '--sample-width': `${props.width}px`, '--sample-height': `${props.height}px` }}>
        <div class={styles.controls}>
          <span>勾选场景</span>
          <ElButton size="small" onClick={() => selectCount(0)}>无资源</ElButton>
          <ElButton size="small" onClick={() => selectCount(1)}>单个资源</ElButton>
          <ElButton size="small" onClick={() => selectCount(codes.length)}>多个资源</ElButton>
          <ElButton size="small" onClick={withModels}>资源和模型</ElButton>
          <span>维度</span>
          <ElRadioGroup
            modelValue={map.dimension.value}
            onUpdate:modelValue={value => map.setDimension(value === '3d' ? '3d' : '2d')}
            size="small"
          >
            <ElRadioButton value="2d">二维</ElRadioButton>
            <ElRadioButton value="3d">三维</ElRadioButton>
          </ElRadioGroup>
        </div>
        <div class={styles.grid}>
          <section class={styles.sample}>
            <MxTitle level="panel">资源列表</MxTitle>
            <p class={styles.note}>添加、移除、搜索、年份、排序、透明度和图例均可操作（ADR 0157）。</p>
            <div class={styles.stage}>
              <div class={styles.resourceColumn}>
                <CurrentMapLayerPanel
                  resources={layers}
                  current={layerList}
                  symbols={symbols}
                  layout={layout}
                  models={models}
                  collapsed={layout.collapsed.value}
                  legendYield={legendEditingCode.value}
                  onUpdate:collapsed={layout.setCollapsed}
                  onLegendCode={(code: string | null) => (legendCode.value = code)}
                />
              </div>
            </div>
          </section>
          <section class={styles.sample}>
            <MxTitle level="panel">图例与功能面板</MxTitle>
            <p class={styles.note}>点击右侧图标，比较单功能标题与多功能标签；图例与左侧资源同步。</p>
            <div class={styles.stage}>
              <div class={styles.toolsRow}>
                <div class={styles.panelColumn}>
                  <MapPanelGroup
                    group={panels}
                    labels={{ legend: '图例', boundaries: '行政区边界' }}
                    collapsed={collapsed.value}
                    collapsible
                    onUpdate:collapsed={value => (collapsed.value = value)}
                  >
                    {{
                      legend: ({ active }: PanelSlotProps) => [
                        <ResourceLegend
                          layers={layers}
                          symbols={symbols}
                          active={active}
                          yieldCode={legendCode.value}
                          onEditingChange={value => (editing.value = value)}
                          onEditingCode={code => (legendEditingCode.value = code)}
                        />
                      ],
                      'legend-footer': () => !editing.value && symbols.overrides.value.size > 0
                        ? [<ResourceLegendReset symbols={symbols} />]
                        : [],
                      boundaries: ({ active }: PanelSlotProps) => [
                        <BoundarySettingsPanel boundaries={boundaries} active={active} />
                      ]
                    }}
                  </MapPanelGroup>
                </div>
                <MapToolbar
                  compact
                  groups={[['boundaries', 'legend']]}
                  actions={{ boundaries: () => open('boundaries'), legend: () => open('legend') }}
                  opened={panels.state.value.open}
                  pressed={!collapsed.value && panels.state.value.current ? [panels.state.value.current] : []}
                />
              </div>
            </div>
          </section>
          <section class={styles.sample}>
            <MxTitle level="panel">标题与底图浮层</MxTitle>
            <p class={styles.note}>标题直接使用公共组件；底图使用本地示意缩略图，交互与业务页相同。</p>
            <div class={[styles.stage, styles.examples]}>
              <div class={styles.panelColumn}>
                <MxPanel title="通用面板标题" headerTone="muted" class={styles.titlePanel}>
                  <MxTitle>区块标题</MxTitle>
                  <p class={styles.note}>主标题 16 / 600，区块标题 14 / 600，辅助信息 12。</p>
                  <span class={styles.note}>浅灰标题栏使用公共 headerTone="muted" 变体，内部区块保留容器底色。</span>
                </MxPanel>
              </div>
              <div class={styles.basemapArea}>
                <span class={styles.note}>点击缩略图打开；选底图、再次点击、点外部或 Esc 关闭</span>
                <div class={styles.basemapTrigger}>
                  <MapOptionsPopover
                    name="sample-basemap"
                    open={basemapOpen.value}
                    onUpdate:open={value => (basemapOpen.value = value)}
                  >
                    {{
                      reference: () => [
                        <MapCard
                          label={basemapOption(basemap.selected.value).shortLabel}
                          name={`底图：${basemapOption(basemap.selected.value).label}`}
                          pressed={basemapOpen.value}
                        >
                          {{
                            cover: () => [<BasemapThumbnail thumbnail={basemap.thumbnails[basemap.selected.value]} />]
                          }}
                        </MapCard>
                      ],
                      default: ({ active, close }: MapOptionsContext) => [
                <BasemapPanel basemap={basemap} active={active} onPicked={close} />
              ]
                    }}
                  </MapOptionsPopover>
                </div>
              </div>
              <p class={styles.note}>
                当前底图：{basemapOption(basemap.selected.value).shortLabel}
                {basemap.opacity.value !== null && ` · 透明度 ${Math.round(basemap.opacity.value * 100)}%`}
              </p>
            </div>
          </section>
          <FeatureSearchSample />
          <IndustryStatsSample />
          <section class={[styles.sample, styles.wide]}>
            <MxTitle level="panel">数据加载</MxTitle>
            <p class={styles.note}>
              点下方的状态按钮打开明细：面板下面放得下明细（最高 420）时在面板下方，否则在面板右边，宽度同面板。
              换"勾选场景""可用高度"或收起面板后再打开比较；面板与左上的资源列表是同一套状态。
            </p>
            <div ref={requestArea} class={[styles.stage, styles.requestStage]}>
              <div ref={requestColumn} class={styles.requestColumn}>
                <CurrentMapLayerPanel
                  resources={layers}
                  current={layerList}
                  symbols={symbols}
                  layout={layout}
                  models={models}
                  collapsed={layout.collapsed.value}
                  legendYield={legendEditingCode.value}
                  onUpdate:collapsed={layout.setCollapsed}
                  onLegendCode={(code: string | null) => (legendCode.value = code)}
                  onLayout={(split: ListSplit | null) => (requestSplit.value = split)}
                />
              </div>
              <div class={styles.requestBar}>
                <RequestStatusChip
                  status={SAMPLE_REQUEST_STATUS}
                  panel={requestPanel}
                  panelCollapsed={layout.collapsed.value}
                  panelLayout={() => requestSplit.value}
                  area={() => requestArea.value ?? null}
                />
              </div>
            </div>
          </section>
          <section class={styles.sample} data-sample-detail>
            <MxTitle level="panel">资源详情</MxTitle>
            <p class={styles.note}>固定的点选结果，不查接口；示例场所登记了警示条、附注和挂接的水泵。</p>
            <div class={styles.controls}>
              <ElRadioGroup
                modelValue={detailSample.value}
                onUpdate:modelValue={value => showDetail(String(value))}
                size="small"
              >
                {DETAIL_SAMPLES.map(({ id, label }) => (
                  <ElRadioButton key={id} value={id}>
                    {label}
                  </ElRadioButton>
                ))}
              </ElRadioGroup>
            </div>
            <div class={styles.stage}>
              <div class={styles.panelColumn}>
                <FeatureDetailWindow
                  pick={detailPick.pick}
                  related={detailPick.related}
                  specOf={sampleSpecOf}
                  collapsed={detailCollapsed.value}
                  onUpdate:collapsed={value => (detailCollapsed.value = value)}
                />
              </div>
            </div>
          </section>
        </div>
        <section class={styles.state}>
          <MxTitle level="panel">年份与图层状态</MxTitle>
          <p class={styles.note}>
            批量年份是一次操作，执行后选择框回到占位文字；没有目标年份的资源保持原值。
            可先批量选 2023，再单独改一层，最后重复批量选 2023，观察下表与图例。
          </p>
          <table class={styles.stateTable}>
            <thead><tr><th>资源</th><th>勾选</th><th>当前年份</th><th>透明度</th></tr></thead>
            <tbody>
              {displays.value.map(({ code, name, display }) => (
                <tr key={code} data-sample-state={code}>
                  <td>{name}</td>
                  <td>{display?.checked ? '已勾选' : '未勾选'}</td>
                  <td>{display?.year}</td>
                  <td>{display && `${Math.round(display.opacity * 100)}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    );
  }
});

/** 已验收地图界面的交互样例；仅开发路由可访问，供后续迁移复用 */
export const DevMapUiPage = defineComponent({
  name: 'DevMapUiPage',
  setup() {
    const width = ref(320);
    const height = ref(520);
    const perDimension = ref(false);
    // 重建样例清空临时状态，避免复制各拥有者的重置规则
    const revision = ref(0);
    return () => (
      <main class={styles.page}>
        <header class={styles.intro}>
          <div>
            <h1>现状底图 · 交互样例</h1>
            <p>复用真实组件与项目主题。固定数据，不保存偏好；地图渲染、定位与查询请在业务页面验收。</p>
          </div>
          <nav class={styles.links}>
            <RouterLink to={{ name: RouteName.devTheme }}>主题规范</RouterLink>
            <RouterLink to={{ name: RouteName.currentMap }}>现状底图</RouterLink>
          </nav>
        </header>
        <div class={styles.controls}>
          <span>面板宽度</span>
          <ElRadioGroup
            modelValue={width.value}
            onUpdate:modelValue={value => (width.value = Number(value))}
            size="small"
          >
            {[320, 294, 280, 264, 240].map(value => (
              <ElRadioButton key={value} value={value}>
                {value}px
              </ElRadioButton>
            ))}
          </ElRadioGroup>
          <span>可用高度</span>
          <ElRadioGroup
            modelValue={height.value}
            onUpdate:modelValue={value => (height.value = Number(value))}
            size="small"
          >
            {[800, 520, 360].map(value => (
              <ElRadioButton key={value} value={value}>
                {value}px
              </ElRadioButton>
            ))}
          </ElRadioGroup>
          <span>已添加的资源</span>
          <ElRadioGroup
            modelValue={perDimension.value}
            onUpdate:modelValue={value => (perDimension.value = value === true)}
            size="small"
          >
            <ElRadioButton value={false}>二三维共用</ElRadioButton>
            <ElRadioButton value={true}>二三维各一套</ElRadioButton>
          </ElRadioGroup>
          <ElButton size="small" onClick={() => revision.value++}>
            还原样例
          </ElButton>
        </div>
        <MapUiSamples
          key={`${revision.value}-${perDimension.value}`}
          width={width.value}
          height={height.value}
          perDimension={perDimension.value}
        />
      </main>
    );
  }
});
