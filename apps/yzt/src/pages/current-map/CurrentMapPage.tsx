import { useEventListener } from '@vueuse/core';
import { BROWSE_TOOL, type StyleGroup, type ViewKind } from '@mx/map-core';
import { MAP_TERRAIN, MapCanvas, type MapViewport, provideMap, usePageActive, useShownElementSize } from '@mx/map-vue';
import { BoxSelectOverlay, MeasureOverlay, useMeasure } from '@mx/map-tools';
import { computed, defineComponent, inject, KeepAlive, ref, shallowRef, watch } from 'vue';
import { FeatureDetailWindow } from '@/features/resource-map/components/FeatureDetailWindow';
import { type LegendModel, ResourceLegend } from '@/features/resource-map/components/ResourceLegend';
import { ResourceLegendReset } from '@/features/resource-map/components/ResourceLegendReset';
import { useFeaturePick } from '@/features/resource-map/composables/useFeaturePick';
import { useYearCompare } from '@/features/resource-map/composables/useYearCompare';
import { useRelatedSummary } from '@/features/resource-map/composables/useRelatedSummary';
import { useResourceLayers } from '@/features/resource-map/composables/useResourceLayers';
import { useResourcePanelLayout } from '@/features/resource-map/composables/useResourcePanelLayout';
import { useResourceSymbols } from '@/features/resource-map/composables/useResourceSymbols';
import { resourceRequests } from '@/features/resource-map/layer-panel';
import { printEntries, renderedLegend, resourcePrintBlocks } from '@/features/resource-map/print-legend';
import { MODEL_KIND_LABELS, roamPlaceOf } from '@/features/scene-models/catalog';
import { modelPrintBlock, printedModels } from '@/features/scene-models/print-legend';
import { IndoorMapDialog } from '@/features/scene-models/components/IndoorMapDialog';
import { IndoorMinimap } from '@/features/scene-models/components/IndoorMinimap';
import { RoamPanel } from '@/features/scene-models/components/RoamPanel';
import { useSceneModels } from '@/features/scene-models/composables/useSceneModels';
import { modelIdOfKey, modelRequests } from '@/features/scene-models/layer-panel';
import { useSceneModelsQuery } from '@/features/scene-models/queries';
import { appConfig } from '@/shared/config/app-config';
import { JIANGSU_MAP_OPTIONS } from '@/shared/map/backend-request';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { BasemapCard } from '@/shared/map/basemap/BasemapCard';
import { useBasemap } from '@/shared/map/basemap/useBasemap';
import { boundaryPrintBlock } from '@/shared/map/boundary/boundary-print';
import { BoundarySettingsPanel } from '@/shared/map/boundary/BoundarySettingsPanel';
import { useBoundaries } from '@/shared/map/boundary/useBoundaries';
import { JIANGSU_CAMERA, JIANGSU_SCENE_ZOOM_RANGE, JIANGSU_ZOOM_RANGE } from '@/shared/map/jiangsu';
import { CoordinateLocatePanel } from '@/shared/map/location/CoordinateLocatePanel';
import { LocationOverlay } from '@/shared/map/location/LocationOverlay';
import { useLocationPoint } from '@/shared/map/location/useLocationPoint';
import { MapStatusNotice } from '@/shared/map/MapStatusNotice';
import { MapPanelGroup, type PanelSlotProps } from '@/shared/map/panel-group/MapPanelGroup';
import { panelStackHeight } from '@/shared/map/panel-group/panel-stack';
import type { ListSplit } from '@/shared/map/layer-panel/panel-split';
import { usePanelGroup } from '@/shared/map/panel-group/usePanelGroup';
import { usePanelStack } from '@/shared/map/panel-group/usePanelStack';
import { useSideExclusion } from '@/shared/map/panel-group/useSideExclusion';
import { type MapOptionsContext, MapOptionsPopover } from '@/shared/map/popover/MapOptionsPopover';
import { MapPrintPanel } from '@/shared/map/print/MapPrintPanel';
import type { PrintLegendBlock } from '@/shared/map/print/print-legend';
import { DEFAULT_PRINT_SETTINGS, type PrintSettings, useMapPrint } from '@/shared/map/print/useMapPrint';
import { mergedActivity, type RequestSource } from '@/shared/map/request-status/request-status';
import { RequestStatusChip } from '@/shared/map/request-status/RequestStatusChip';
import { useRequestStatus } from '@/shared/map/request-status/useRequestStatus';
import { MapStatusBar } from '@/shared/map/status-bar/MapStatusBar';
import { useMapReadout } from '@/shared/map/status-bar/useMapReadout';
import { RegionLocatePanel } from '@/shared/map/region/RegionLocatePanel';
import { RegionScopeBar } from '@/shared/map/region/RegionScopeBar';
import { regionClipGroup } from '@/shared/map/region/region-clip';
import { readyBoundary, useRegionLocate } from '@/shared/map/region/useRegionLocate';
import { MapToolbar, type ToolbarButtonSlotProps } from '@/shared/map/toolbar/MapToolbar';
import { useDefaultView } from '@/shared/map/useDefaultView';
import { useMapLoadMarks } from '@/shared/map/useMapLoadMarks';
import { useSwitchTo3dMarks } from '@/shared/map/useSwitchTo3dMarks';
import { MapViewControls } from '@/shared/map/view-controls/MapViewControls';
import { SCROLL_ZOOM_RATES } from '@/shared/map/view-controls/zoom';
import { useResourceCatalogQuery } from '@/shared/resource-catalog/queries';
import { usePreferenceScope } from '@/shared/storage/preference-scope';
import styles from './CurrentMapPage.module.scss';
import { CurrentMapLayerPanel } from './layer-panel/CurrentMapLayerPanel';
import { SwipeDivider } from './SwipeDivider';
import type { SwipeTagBounds } from './swipe-year-tags';
import { SwipeYearTags } from './SwipeYearTags';
import { useCurrentLayers } from './layer-panel/useCurrentLayers';
import { requestKindsOf } from './layer-panel/layer-hints';
import { mapPageLayout } from './map-page-layout';
import { useBoundaryFirstGate } from './useBoundaryFirstGate';

// 功能标签、独立详情和底图分开管理，功能与详情同列上下排列（ADR 0070）
const FUNCTION_PANELS = ['boundaries', 'legend', 'region-locate', 'coordinate-locate'] as const;
const PANEL_LABELS = {
  'region-locate': '区划定位',
  'coordinate-locate': '坐标定位',
  boundaries: '行政区边界',
  legend: '图例',
  basemap: '底图'
};

type FunctionPanel = (typeof FUNCTION_PANELS)[number];

// 地图操作、测量、定位、显示辅助、输出、清理分组；打印单独一组（ADR 0174）
const TOOLBAR_GROUPS = [
  ['browse', 'feature-pick'],
  ['measure-distance', 'measure-area'],
  ['region-locate', 'coordinate-locate'],
  ['boundaries', 'legend'],
  ['print'],
  ['clear']
] as const;

// 打印时不画的分组：测量、选中高亮这些临时的标记（用户 2026-11-24）；测量的读数、位置点本来就是页面元素，不在画布里。
// 选中要素的加强标注不在这里：它要换回普通标注，样式变了要重新排版，打印浮层开着时就撤掉
const PRINT_OMITTED_GROUPS = ['measure', 'selection'] as const;

const EMPTY_GROUP: StyleGroup = { sources: {}, layers: [] };

// 两种区划裁剪模式的分组顺序（由 VITE_REGION_CLIP_MODE 决定，ADR 0051、0199）：
// business-only 把 region-clip 放在 basemap-labels 之下，仅裁切业务图层并保留区划外底图和注记；
// opaque-mask 把 region-clip 放在 basemap-labels 之上，以不透明浅灰遮罩遮盖区划外的底图、注记和业务图层
const BUSINESS_ONLY_GROUPS = [
  'basemap',
  'resources',
  'selection',
  'resource-labels',
  'model-labels',
  'selection-labels',
  'region-clip',
  'basemap-labels',
  'boundaries',
  'region',
  'measure'
] as const;

const OPAQUE_MASK_GROUPS = [
  'basemap',
  'resources',
  'selection',
  'resource-labels',
  'model-labels',
  'selection-labels',
  'basemap-labels',
  'region-clip',
  'boundaries',
  'region',
  'measure'
] as const;

/** 现状底图：区域按 ADR 0053 划分，各块的界面在 5D.1～5D.8 逐块设计（docs/archive/roadmap.md"5D 地图页界面的专门设计"） */
export const CurrentMapPage = defineComponent({
  name: 'CurrentMapPage',
  setup() {
    // 注记压在资源图层上面，地名不被不透明的地类图斑盖住（2026-10-11 定，ADR 0033 第 4 条留到 5C 的问题）；
    // 选中要素的高亮在资源之上、注记之下（ADR 0047 第 5 节）；区划裁剪按 appConfig.regionClipMode 切换：
    // business-only（默认，ADR 0199）在加强标注之上、底图注记之下，仅裁切 resources～selection-labels（含中间的三维模型层），
    // 区划外的底图、注记、行政区边界与区划轮廓完整保留；opaque-mask（ADR 0051）在底图注记之上、边界之下，盖住区划外的底图和注记。
    // MapLibre 引擎的三维模型层在资源里：图层列表里排在最上面那个模型上面的资源画在模型上面，其余被模型挡住；高亮、资源的标注、
    // 区划掩码及以上永远画在模型上面（ADR 0161，取代 ADR 0147 第 2 节的静态位置）。资源的标注在选中高亮之上、区划掩码之下，
    // 查询详情里那个要素的加强标注紧挨着压在上面（ADR 0160）。三维模型的名称在资源的标注上面、加强标注下面（ADR 0194）
    const clipMode = appConfig.regionClipMode;
    const businessOnlyClip = clipMode === 'business-only';
    const map = provideMap({
      groups: businessOnlyClip ? BUSINESS_ONLY_GROUPS : OPAQUE_MASK_GROUPS,
      sceneBelow: 'selection',
      ...(businessOnlyClip ? { clipFrom: 'resources' as const } : {}),
      camera: JIANGSU_CAMERA
    });
    useSwitchTo3dMarks(map);
    // 第一次就绪时按江苏的范围定位；基础组的"默认视角"、区划定位回到全省时回到这里
    const { goToDefaultView } = useDefaultView(map);
    // 业务组始终只显示图标，矮屏时分成两列；还量不到尺寸时按常规（ADR 0066）
    const root = ref<HTMLElement>();
    const { width, height } = useShownElementSize(root);
    const layout = computed(() => mapPageLayout(width.value, height.value, TOOLBAR_GROUPS));
    // 记住上次的底图、边界和资源图层（ADR 0042）；没有登录时为 null，不读不写；每一项是否生效看开关（ADR 0140）
    const preferences = usePreferenceScope();
    const basemap = useBasemap({ preferences });
    // 部署有地形数据（app 注入，ADR 0170）时底图浮层在三维里给出地形开关（ADR 0193）
    const hasTerrain = inject(MAP_TERRAIN, null) !== null;
    // 目录由查询加载和缓存，拥有者只管显示状态；还没有目录时重试，查询会回到 pending，不再是失败
    const catalogQuery = useResourceCatalogQuery();
    const symbols = useResourceSymbols({ catalog: catalogQuery.data, preferences, dimension: map.dimension });
    // 编辑时隐藏图例的全局恢复入口，保留当前图例和图层级操作
    const legendEditing = ref(false);
    // 图层面板的图例浮层正在样式设置的资源：右侧图例在设置同一个资源时回到图例（ADR 0157、0175）
    const legendCode = ref<string | null>(null);
    // 右侧图例正在样式设置的资源：图例浮层在设置同一个资源时回到看图例，不关浮层（ADR 0157、0175）
    const legendEditingCode = ref<string | null>(null);
    // 二维、三维各自一套已添加的资源（ADR 0169），部署时在 .env 里配
    // 多时相对比（ADR 0195）：三维开着地形时卷帘灰着
    const compare = useYearCompare({
      state: () => resources.state.value,
      blocked: () => hasTerrain && basemap.terrainVisible.value && map.dimension.value === '3d'
    });
    const resources = useResourceLayers(map, {
      catalog: catalogQuery.data,
      preferences,
      symbols,
      perDimension: appConfig.layersPerDimension,
      swipeSideOf: compare.swipeSideOf,
      clipped: () => businessOnlyClip && !roaming.value && readyBoundary(region.state.value) !== null
    });
    const boundaries = useBoundaries({ preferences });
    const region = useRegionLocate(map, { goToDefaultView });
    const measure = useMeasure();
    const location = useLocationPoint(map);
    // 状态栏的比例尺、经纬度和角度（ADR 0053 第 5 节）
    const readout = useMapReadout(map);
    // 三维模型（ADR 0081）：资源目录里列出模型，二维里也能加入（ADR 0157），所以进页面就读清单
    const sceneModelsQuery = useSceneModelsQuery(true);
    // 模型贴地按部署（ADR 0170）
    const models = useSceneModels(map, sceneModelsQuery.data, { preferences, groundClamp: true });
    // 图层里平铺的资源和模型（ADR 0161）：顺序就是叠放，面板显示和操作，地图按它放模型层
    const layerList = useCurrentLayers(resources, models, { preferences });
    // 图层行内提示显示哪几类（用户 2026-11-17，ADR 0167）：部署时在 .env 里配，同时管数据加载的条目和明细
    const hints = appConfig.layerHints;
    // 地图数据的请求状态（ADR 0158）：资源图层、三维里的模型、底图（几个数据源合成一项）；状态栏右边的条目和当前图层的
    // 行内转圈、失败用同一份，关掉的一类都不显示（ADR 0167）。接口请求不算，它们各自有加载状态
    const requests = useRequestStatus(
      () => {
        const activities = map.sourceActivity.value;
        const basemapActivity = mergedActivity(
          [...activities].flatMap(([sourceId, activity]) => (sourceId.startsWith('basemap') ? [activity] : []))
        );
        const sources: RequestSource[] = [
          ...resourceRequests(resources.state.value, activities),
          ...(map.dimension.value === '3d' ? modelRequests(models) : [])
        ];
        return basemapActivity
          ? [
              ...sources,
              { kind: 'tiles', key: 'basemap', name: '底图', icon: 'nav-current-map', activity: basemapActivity }
            ]
          : sources;
      },
      undefined,
      () => requestKindsOf(hints)
    );
    // 请求状态的明细里点了一行：在当前图层里选中它
    const revealed = shallowRef<{ readonly key: string } | null>(null);
    // 明细放在资源图层面板下方或右边、四周留白以内（用户 2026-11-16、2026-11-23）：量的是左列里的面板本身（按内容定高，
    // 收起后是竖条），不是撑满高度的一列；面板变高变矮按面板发出的两段高度重新放，不监听面板的尺寸（会报 ResizeObserver
    // loop）。交给条目的是同一组函数，重渲染时不换
    const overlay = ref<HTMLElement>();
    const left = ref<HTMLElement>();
    const leftPanel = () => {
      const panel = left.value?.firstElementChild;
      return panel instanceof HTMLElement ? panel : null;
    };
    const leftSplit = shallowRef<ListSplit | null>(null);
    const leftLayout = () => leftSplit.value;
    const mapArea = () => overlay.value ?? null;
    // 漫游中（地下空间只在漫游地下的模型时出现，ADR 0097）：只留漫游面板和小地图，工具栏、功能面板、底图、区划条、
    // 视图控件和状态栏都隐藏，不能加入模型、不能切回二维（ADR 0084、0095）；只隐藏不改状态，退出后原样显示
    const roaming = computed(() => models.roam.value !== null);
    // 小地图、完整地图的叫法按漫游的模型：站点叫站内地图，高斯泼溅叫平面图（ADR 0156）
    const roamPlace = computed(() => {
      const modelId = models.roam.value?.modelId;
      const model = models.models.value.find(item => item.id === modelId);
      return model ? roamPlaceOf(model) : null;
    });

    // 业务状态仍由各自的拥有者持有，这里只组合窗口与排布
    const functions = usePanelGroup(FUNCTION_PANELS);
    const basemapOpen = ref(false);
    // 地图打印的浮层（ADR 0174），和底图的浮层一样算右边打开着的
    const printOpen = ref(false);
    const detailOpen = ref(false);
    const lane = ref<HTMLElement>();
    const { height: laneHeight } = useShownElementSize(lane);
    const laneTop = ref(0);
    const basemapTop = ref<number | null>(null);
    const stackHeight = computed(() => panelStackHeight(laneHeight.value, laneTop.value, basemapTop.value));
    const stack = usePanelStack({
      height: () => stackHeight.value,
      functionsOpen: () => functions.state.value.open.length > 0,
      detailOpen: () => detailOpen.value
    });
    // 浮层报告定位结果，页面只量共同的列边界，留白由纯函数计算
    const changeBasemapTop = (top: number | null) => {
      laneTop.value = lane.value?.getBoundingClientRect().top ?? 0;
      basemapTop.value = top;
    };
    // 资源面板的收起、分割线的位置按账号记住，顺序随资源图层记住；窄屏时左右只显示一边，只推导显示，不改收起状态（ADR 0053 第 6、8 节）
    const panelLayout = useResourcePanelLayout({ preferences });
    // 二三维共用资源图层面板（ADR 0157）；漫游时左侧是漫游面板，它的收起不持久化，每次漫游从展开开始
    const roamCollapsed = ref(false);
    const leftCollapsed = computed(() => (roaming.value ? roamCollapsed.value : panelLayout.collapsed.value));
    const sides = useSideExclusion({
      leftExpanded: () => !leftCollapsed.value,
      rightOpen: () => functions.state.value.open.length > 0 || basemapOpen.value || printOpen.value || detailOpen.value
    });

    // 卷帘年份卡能放的横向范围（ADR 0196 第 2 节）：卡片和状态栏、底图卡片底边齐平（用户 2026-12-17），左边到资源面板
    // 和状态栏内容里靠右的那个，右边到右侧的功能面板、详情（开着时）或底图卡片的左边，各留一个间距；按网格里的位置量，
    // 跟着画布宽度、面板宽度和状态栏的排法重新量
    const { width: leftWidth } = useShownElementSize(left);
    const cards = ref<HTMLElement>();
    const statusBottom = ref<HTMLElement>();
    const statusWidth = ref(0);
    const swipeTagBounds = computed((): SwipeTagBounds => {
      const origin = overlay.value?.offsetLeft ?? 0;
      const gap = 12;
      const panelEdge = left.value ? origin + left.value.offsetLeft + leftWidth.value + gap : 0;
      const statusEdge = statusBottom.value ? origin + statusBottom.value.offsetLeft + statusWidth.value + gap : 0;
      const leftEdge = Math.max(panelEdge, statusEdge);
      const rightPanels = sides.right.value && (functions.state.value.open.length > 0 || detailOpen.value);
      const edges = [
        width.value,
        ...(cards.value ? [origin + cards.value.offsetLeft - gap] : []),
        ...(rightPanels && lane.value ? [origin + lane.value.offsetLeft - gap] : [])
      ];
      return { left: leftEdge, right: Math.min(...edges) };
    });

    // 打开并展开独立的资源详情：用户的单击、框选开始识别时，点了一条搜索结果时；不切走正在查看的功能标签
    const openDetail = () => {
      sides.activate('right');
      detailOpen.value = true;
      stack.activate('detail', true);
    };
    const pick = useFeaturePick(map, resources, {
      scope: () => readyBoundary(region.state.value)?.geometry ?? null,
      // 画在模型上面的资源点到模型时按鼠标下的地面识别（ADR 0161）
      overModels: code => layerList.overModels.value.includes(code),
      // 三维的地形（ADR 0170）开着时面、线贴在地形上、被楼挡住，点在楼上先取楼；开关在底图浮层里（ADR 0193）
      terrain: () => hasTerrain && basemap.terrainVisible.value,
      // 卷帘时单击只认点击那一侧的年份，框选按分隔条裁剪两侧范围（ADR 0195）
      swipeSideAt: point =>
        compare.swiping.value && width.value > 0
          ? { side: point.x < compare.position.value * width.value ? 'left' : 'right', sideOf: compare.sideOf }
          : null,
      swipeBox: () =>
        compare.swiping.value && width.value > 0
          ? { dividerX: compare.position.value * width.value, sideOf: compare.sideOf }
          : null,
      swipeSideOf: compare.swipeSideOf,
      onIdentifyStart: openDetail
    });
    // 详情里按编号汇总挂接的资源：跟着详情里正在看的要素，挂接的资源按目录取年份
    const related = useRelatedSummary(pick, () => resources.state.value.catalog);
    // 取消勾选资源、切出点选工具等仍沿用拥有者的清理规则
    watch(
      () => pick.state.value.kind === 'idle',
      idle => {
        if (idle) {
          detailOpen.value = false;
        }
      }
    );

    // 首屏优先渲染行政区边界，避免低级默认业务瓦片抢占连接与 MapLibre Worker 造成白屏阻塞；
    // 目录树仍并行加载，边界渲染就绪、失败、超弱网保护上限或用户操作后永久放行
    const boundaryGate = useBoundaryFirstGate({
      boundaries,
      sourceActivity: map.sourceActivity,
      viewReady: () => map.viewState.value === 'ready',
      dimension: map.dimension,
      resourcesState: resources.state,
      interacted: () => printOpen.value || map.activeTool.value !== BROWSE_TOOL || region.state.value.selected !== null
    });
    // 登录后第一次进入时记下加载的耗时，等边界闸门放行并挂载默认业务图层后再记 settled（docs/modules/perf.md）
    useMapLoadMarks(map, undefined, { holdSettled: () => boundaryGate.holding.value });

    map.registerTools(measure.tools);
    map.registerTools(location.tools);
    map.registerTools(pick.tools);
    map.bindStyle({
      basemap: basemap.deriveGroup,
      'basemap-labels': basemap.deriveLabelsGroup,
      resources: () => (boundaryGate.holding.value ? EMPTY_GROUP : resources.deriveGroup()),
      selection: pick.deriveGroup,
      // 加强标注的要素原来的标注滤掉，两组读同一份状态、同一轮提交（ADR 0160）；打印浮层开着时撤掉加强，
      // 这个要素显示普通标注，同没有选中时的地图（ADR 0174）
      'resource-labels': () =>
        boundaryGate.holding.value
          ? EMPTY_GROUP
          : resources.deriveLabelsGroup(printOpen.value ? null : pick.labelEmphasis.value),
      'model-labels': models.deriveLabelsGroup,
      'selection-labels': () => (printOpen.value ? EMPTY_GROUP : pick.deriveLabelsGroup()),
      // 选中市或区县、边界加载好后裁剪（ADR 0051 第 1 节、ADR 0199）。遮罩一直画在模型上面，漫游时区划不适用、撤掉遮罩，
      // 不盖住漫游的画面；区划的选择不变，退出后原样回来（ADR 0161 第 7 节）
      'region-clip': () => regionClipGroup(roaming.value ? null : readyBoundary(region.state.value), clipMode),
      boundaries: boundaries.deriveGroup,
      region: region.deriveGroup,
      measure: measure.deriveGroup
    });
    map.bindScene(models.deriveContent);
    // 模型层插在画在模型上面的资源下面；没有时按 sceneBelow，在资源的最后（ADR 0161）
    map.bindSceneSlot(() => (boundaryGate.holding.value ? undefined : resources.sceneSlot(layerList.overModels.value)));

    // 功能入口按显示状态开关；关闭定位面板不清掉区划和位置点
    // 按点击时右边是否显示决定：窄屏时让给了左边就是重新显示，不是关闭
    const toggleFunction = (id: FunctionPanel) => {
      const shown = sides.right.value && !stack.layout.value.collapsed.functions;
      sides.activate('right');
      functions.toggle(id, shown);
      stack.activate('functions', true);
    };
    // 底图的开关：入口、选了底图、点外部、Esc 都经过这里（ADR 0146）
    const changeBasemapOpen = (open: boolean) => {
      basemapOpen.value = open;
      if (open) {
        sides.activate('right');
      }
    };
    // 展开左侧面板算操作左边：窄屏时右边让出来
    const changeLeftCollapsed = (collapsed: boolean) => {
      if (roaming.value) {
        roamCollapsed.value = collapsed;
      } else {
        panelLayout.setCollapsed(collapsed);
      }
      if (!collapsed) {
        sides.activate('left');
      }
    };
    // 切换二三维：底图跟着换成这种视图默认的（ADR 0078 第 2 节）；切到二维结束漫游，漫游时页面上没有切换的入口（ADR 0097）
    const switchDimension = (kind: ViewKind) => {
      if (kind === '2d') {
        models.exitRoam();
      }
      map.setDimension(kind);
      basemap.selectForDimension(kind);
    };
    // 开始漫游时切回移动：测量、点选在漫游里不适用，退出后不恢复（ADR 0084、0097）；漫游面板展开。
    // 已经是移动时（从搜索结果打开的详情）切换工具不关详情，这里关掉
    watch(roaming, entered => {
      if (entered) {
        roamCollapsed.value = false;
        map.activateTool(BROWSE_TOOL);
        pick.close();
      }
    });
    // 漫游接管鼠标，相当于一个工具：选了移动以外的工具就退出（ADR 0078 第 6 节）；开始漫游时切回移动不算
    watch(map.activeTool, tool => {
      if (tool !== BROWSE_TOOL) {
        models.exitRoam();
      }
    });
    // Esc 先关站内地图，再退出漫游（路线和步行）；空格开始、暂停或继续路线，焦点在输入框、按钮上时不拦截；页面停用期间不响应
    const pageActive = usePageActive();
    useEventListener(window, 'keydown', (event: KeyboardEvent) => {
      if (!pageActive.value || models.roam.value === null) {
        return;
      }
      if (event.key === 'Escape') {
        if (models.mapOpen.value) {
          models.closeMap();
        } else {
          models.exitRoam();
        }
        return;
      }
      const phase = models.routePhase.value;
      const target = event.target instanceof HTMLElement ? event.target : null;
      // 完整地图打开着时路线暂停，空格不让它走（ADR 0097 第 6 节）
      if (
        phase !== null &&
        event.key === ' ' &&
        !models.mapOpen.value &&
        !target?.closest('input, textarea, button, [role="radio"]')
      ) {
        event.preventDefault();
        if (phase === 'playing') {
          models.pauseRoute();
        } else {
          models.playRoute();
        }
      }
    });
    // "清除"清掉地图上画的东西：测量结果和位置点；区划选择不算
    const clear = () => {
      measure.clear();
      location.remove();
    };

    // 地图打印（ADR 0174）：当前视角原样截图加图例导出 PNG，入口上的浮层同底图；图例只列画面里画出来的资源和取值，
    // 三维加上显示着的模型，最后是打开的行政区边界（用户 2026-11-24）
    const camera = map.useCamera();
    // 图例和导出图片里的三维模型（ADR 0174、0194）：只在三维里列，二维里不画模型
    const shownModels = computed(() =>
      map.dimension.value === '3d'
        ? printedModels(models.models.value, models.added.value, models.hidden.value, models.stateOf)
        : []
    );
    const legendModels = computed((): LegendModel[] =>
      shownModels.value.map(({ id, name, kind }) => ({ id, name, kind: MODEL_KIND_LABELS[kind] }))
    );
    const printLegend = (view: MapViewport, size: { readonly width: number; readonly height: number }) => {
      const input = {
        state: resources.state.value,
        invalid: resources.configErrors.value,
        overrideOf: symbols.overrideOf,
        zoom: camera.value.zoom,
        yearOptions: resources.yearLegendOptions()
      };
      // 三维里不显示资源图层时（能力 styleLayers 为 false，ADR 0080 第 5 节）没有资源
      const rendered = resources.hiddenInScene.value
        ? { classes: new Map(), overlays: new Map() }
        : renderedLegend({
            ...input,
            view,
            size,
            scope: readyBoundary(region.state.value)?.geometry ?? null,
            extruded: resources.extrudedInScene,
            swipe: compare.swiping.value ? { position: compare.position.value, sideOf: compare.sideOf } : null
          });
      const boundaryState = { visible: boundaries.visible.value, opacity: boundaries.opacity.value };
      return [
        ...resourcePrintBlocks(printEntries(input, rendered.classes, rendered.overlays)),
        modelPrintBlock(shownModels.value),
        boundaryPrintBlock(boundaryState)
      ].filter((block): block is PrintLegendBlock => block !== null);
    };
    const print = useMapPrint(map, {
      name: '现状底图',
      omitGroups: PRINT_OMITTED_GROUPS,
      legend: printLegend,
      divider: () => (compare.swiping.value ? compare.position.value : null)
    });
    // 设置在这次打开页面期间记住，不进偏好；标题默认是系统名（用户 2026-11-25）
    const printSettings = shallowRef<PrintSettings>({ ...DEFAULT_PRINT_SETTINGS, title: appConfig.title });
    const changePrintOpen = (open: boolean) => {
      printOpen.value = open;
      if (open) {
        sides.activate('right');
      }
    };
    // 漫游时工具栏隐藏，不提供打印（ADR 0174）：开着的浮层关掉，退出后不自己弹出来
    watch(roaming, entered => {
      if (entered) {
        printOpen.value = false;
      }
    });

    // 回调保持同一对象；按下状态只随面板的显示状态变化。打印的浮层由入口外面的 Popover 开关，这里只让右边显示出来
    const toolbarActions = {
      clear,
      'region-locate': () => toggleFunction('region-locate'),
      'coordinate-locate': () => toggleFunction('coordinate-locate'),
      boundaries: () => toggleFunction('boundaries'),
      legend: () => toggleFunction('legend'),
      print: () => sides.activate('right')
    };
    // 当前显示用浅底，后台标签只标主色；左右让出或收起后不显示为当前面板；打印的浮层开着时打印按下
    const pressed = computed(() => {
      const { current } = functions.state.value;
      const shown = sides.right.value && !stack.layout.value.collapsed.functions;
      const panels = shown && current !== null ? [current] : [];
      return printOpen.value && sides.right.value ? [...panels, 'print' as const] : panels;
    });

    // 当前底图的缩略图入口固定在地图控制栏下方
    const renderBasemapCard = () => (
      <div ref={cards} class={styles.cards} data-map-cards>
        <BasemapCard
          basemap={basemap}
          open={basemapOpen.value}
          visible={sides.right.value}
          terrain={hasTerrain && map.dimension.value === '3d'}
          onTopChange={changeBasemapTop}
          onUpdate:open={changeBasemapOpen}
        />
      </div>
    );

    // 左侧一个面板：三维漫游时是漫游面板，其余时候是二三维共用的资源图层面板（ADR 0157）。资源图层面板漫游时缓存起来，
    // 回来时搜索、展开、选中这些界面状态还在（停用期间按 ADR 0063 处理）；漫游面板不缓存，每次漫游重新开始
    const renderLeft = (scene: boolean) => {
      if (scene && roaming.value) {
        return (
          <RoamPanel models={models} collapsed={!sides.left.value} onUpdate:collapsed={changeLeftCollapsed} />
        );
      }
      const status = resources.state.value.catalog ? 'ready' : catalogQuery.isError.value ? 'failed' : 'loading';
      const modelsStatus = models.hasCatalog.value ? 'ready' : sceneModelsQuery.isError.value ? 'failed' : 'loading';
      return (
        <CurrentMapLayerPanel
          resources={resources}
          compare={compare}
          current={layerList}
          symbols={symbols}
          layout={panelLayout}
          models={models}
          requests={requests}
          hints={hints}
          reveal={revealed.value}
          legendYield={legendEditingCode.value}
          status={status}
          modelsStatus={modelsStatus}
          collapsed={!sides.left.value}
          sheet={layout.value.phone}
          onRetry={() => void catalogQuery.refetch()}
          onRetryModels={() => void sceneModelsQuery.refetch()}
          onUpdate:collapsed={changeLeftCollapsed}
          onLegendCode={(code: string | null) => (legendCode.value = code)}
          onLayout={(split: ListSplit | null) => (leftSplit.value = split)}
        />
      );
    };

    return () => {
      const { phone, toolbarColumns } = layout.value;
      const underground = roaming.value;
      // 手机宽度时资源面板展开，中间一列没有宽度，区划条不显示；漫游时区划不适用
      const scopeShown = (!phone || !sides.left.value) && !underground;
      const scene = map.dimension.value === '3d';
      // 引擎的能力 styleLayers 为 false 时三维里不显示资源图层，图例只有说明（ADR 0080 第 5 节）；app 注入的是 true（ADR 0157），只有测试走得到
      const resourcesHidden = resources.hiddenInScene.value;
      const indoorMap = models.indoorMap.value;
      const player = models.roamPlayer.value;
      const route = models.routeTrack.value;
      // 手机宽度时资源面板展开，小地图会压在面板上，同区划条一样先不显示（ADR 0087）
      const minimapShown = !phone || !sides.left.value;
      return (
        <div
          ref={root}
          class={[styles.root, phone && styles.phone]}
          style={{ '--map-tools-width': toolbarColumns ? '72px' : '40px' }}
          data-map-page={phone ? 'phone' : 'wide'}
        >
          <MapCanvas
            mapOptions={JIANGSU_MAP_OPTIONS}
            sceneMaxZoom={JIANGSU_SCENE_ZOOM_RANGE.maxZoom}
            scrollZoomRates={SCROLL_ZOOM_RATES}
            terrain={basemap.terrainVisible.value}
            swipe={compare.clipPosition.value}
            deferPreload={boundaryGate.holding.value}
          />
          {compare.swiping.value && (
            <SwipeDivider position={compare.position.value} onUpdate:position={compare.setPosition} />
          )}
          {compare.swiping.value && !underground && (
            <SwipeYearTags
              entries={compare.sideEntries.value}
              position={compare.position.value}
              width={width.value}
              bounds={swipeTagBounds.value}
              open={compare.tagsOpen.value}
              onUpdate:open={compare.setTagsOpen}
            />
          )}
          <MeasureOverlay measure={measure}>{{ removeIcon: () => <SvgIcon name="close" size={12} /> }}</MeasureOverlay>
          <LocationOverlay location={location} />
          <BoxSelectOverlay pick={pick} />
          {/* 浮层里的区域都带 key：好几个按条件出现，同时变化时（开始漫游、进入地下空间、窄屏时换边）Vue 会把没有 key 的
              div 按类型配对，左侧面板的 KeepAlive 配到别的 div 上就被重建，搜索、展开这些状态丢失（2026-10-28 发现） */}
          <div ref={overlay} class={styles.overlay}>
            {/* 当前区划放在第一个：和面板重叠时（窄屏）面板在上面 */}
            {scopeShown && (
              <div key="scope" class={styles.scope}>
                <RegionScopeBar region={region} />
              </div>
            )}
            <div key="left" ref={left} class={[styles.left, underground && styles.noStatus]}>
              <KeepAlive exclude={RoamPanel.name}>{renderLeft(scene)}</KeepAlive>
            </div>
            <div key="lane" ref={lane} class={styles.lane}>
              <div
                class={styles.panelStack}
                style={{ height: laneHeight.value > 0 ? `${stackHeight.value}px` : '100%' }}
              >
                <MapPanelGroup
                  class={styles.functions}
                  style={{
                    maxHeight: stack.layout.value.functionsMaxHeight === undefined
                      ? undefined
                      : `${stack.layout.value.functionsMaxHeight}px`
                  }}
                  group={functions}
                  labels={PANEL_LABELS}
                  visible={sides.right.value && !underground}
                  collapsible
                  collapsed={stack.layout.value.collapsed.functions}
                  onActivate={() => stack.activate('functions')}
                  onUpdate:collapsed={value => stack.setCollapsed('functions', value)}
                >
                  {{
                    boundaries: ({ active }: PanelSlotProps) => [
                      <BoundarySettingsPanel boundaries={boundaries} active={active} />
                    ],
                    legend: ({ active }: PanelSlotProps) => [
                      <ResourceLegend
                        layers={resources}
                        symbols={symbols}
                        active={active}
                        scene={resourcesHidden}
                        yieldCode={legendCode.value}
                        models={legendModels.value}
                        onEditingChange={value => (legendEditing.value = value)}
                        onEditingCode={code => (legendEditingCode.value = code)}
                      />
                    ],
                    // 三维里不显示资源图层时图例只有说明，不显示全部恢复默认（ADR 0080 第 5 节）
                    'legend-footer': () =>
                      !legendEditing.value && !resourcesHidden && symbols.overrides.value.size > 0
                        ? [<ResourceLegendReset symbols={symbols} />]
                        : [],
                    'region-locate': () => [<RegionLocatePanel region={region} />],
                    'coordinate-locate': ({ active }: PanelSlotProps) => [
                      <CoordinateLocatePanel location={location} active={active} />
                    ]
                  }}
                </MapPanelGroup>
                {detailOpen.value && (
                  <FeatureDetailWindow
                    pick={pick}
                    related={related}
                    visible={sides.right.value && !underground}
                    collapsed={stack.layout.value.collapsed.detail}
                    onActivate={() => stack.activate('detail')}
                    onUpdate:collapsed={value => stack.setCollapsed('detail', value)}
                    onClose={pick.close}
                  />
                )}
              </div>
            </div>
            {/* 漫游时的小地图在右上角：那里的工具栏、功能面板都隐藏了（ADR 0087、0097） */}
            {scene && indoorMap && player && minimapShown && (
              <div key="minimap" class={styles.minimap}>
                <IndoorMinimap
                  map={indoorMap}
                  player={player}
                  route={route}
                  title={roamPlace.value?.minimap}
                  onOpen={models.openMap}
                />
              </div>
            )}
            {/* 状态栏在左下角、左侧面板下面（ADR 0095）；请求状态是前面定宽的按钮，状态变了读数不动（ADR 0171） */}
            {!underground && (
              <div key="bottom" ref={statusBottom} class={styles.bottom}>
                <MapStatusBar
                  class={styles.status}
                  readout={readout}
                  format={location.state.value.format}
                  onContentWidth={(contentWidth: number) => {
                    statusWidth.value = contentWidth;
                  }}
                >
                  {{
                    before: () => [
                      <RequestStatusChip
                        status={requests}
                        selectable={key => key !== 'basemap'}
                        panel={leftPanel}
                        panelCollapsed={!sides.left.value}
                        panelLayout={leftLayout}
                        area={mapArea}
                        onSelect={(key: string) => {
                          // 面板收起、窄屏时被右侧挤掉都看不到反应：先展开左侧，面板在下一轮渲染后滚到这一行、闪两下
                          changeLeftCollapsed(false);
                          revealed.value = { key };
                        }}
                        onRetry={(key: string) => {
                          const id = modelIdOfKey(key);
                          if (id !== null) {
                            models.retry(id);
                          }
                        }}
                      />
                    ]
                  }}
                </MapStatusBar>
              </div>
            )}
            <div key="tools" class={styles.tools}>
              {!underground && (
                <div key="business" class={styles.business}>
                  <MapToolbar
                    groups={TOOLBAR_GROUPS}
                    actions={toolbarActions}
                    pressed={pressed.value}
                    opened={functions.state.value.open}
                    compact
                    columns={toolbarColumns}
                  >
                    {{
                      print: ({ button }: ToolbarButtonSlotProps) => [
                        <MapOptionsPopover
                          name="print"
                          flush
                          open={printOpen.value}
                          visible={sides.right.value}
                          onUpdate:open={changePrintOpen}
                        >
                          {{
                            reference: () => [button],
                            default: ({ active, close, hold }: MapOptionsContext) => [
                              <MapPrintPanel
                                print={print}
                                settings={printSettings.value}
                                active={active}
                                dimension={map.dimension.value}
                                onUpdate:settings={(settings: PrintSettings) => (printSettings.value = settings)}
                                onDone={close}
                                onViewer={hold}
                              />
                            ]
                          }}
                        </MapOptionsPopover>
                      ]
                    }}
                  </MapToolbar>
                </div>
              )}
              {!underground && (
                <div key="stack" class={styles.stack}>
                  <div class={styles.controls}>
                    <MapViewControls
                      goToDefaultView={goToDefaultView}
                      zoomRange={scene ? JIANGSU_SCENE_ZOOM_RANGE : JIANGSU_ZOOM_RANGE}
                      dimension={map.dimension.value}
                      onUpdate:dimension={switchDimension}
                    />
                  </div>
                  {renderBasemapCard()}
                </div>
              )}
            </div>
          </div>
          {scene && indoorMap && player && models.mapOpen.value && (
            <IndoorMapDialog
              map={indoorMap}
              player={player}
              route={route}
              teleport={models.roam.value?.kind === 'walk'}
              title={roamPlace.value?.map}
              onTeleport={models.teleportWalk}
              onClose={models.closeMap}
            />
          )}
          <MapStatusNotice />
        </div>
      );
    };
  }
});
