import {
  Color,
  type GeoJSONSourceSpecification,
  type LayerSpecification,
  validateStyleMin
} from '@maplibre/maplibre-gl-style-spec';
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import {
  type CameraState,
  type LngLat,
  type MapLibreMapOptions,
  MapLibreView,
  MapSession,
  type StyleGroup,
  type ToolView
} from '@mx/map-core';
import type { Feature, FeatureCollection, Polygon } from 'geojson';
import { Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { buildCatalog } from '@/features/resource-map/catalog';
import { classItems } from '@/features/resource-map/classification';
import type { FeatureFilter } from '@/features/resource-map/feature-filter';
import { pickResources, planIdentify, pointsInBox } from '@/features/resource-map/feature-query';
import { CLASS_FIELD } from '@/features/resource-map/filter-fields';
import { pointReach } from '@/features/resource-map/labels';
import { type BadgeAnchors, NO_ANCHORS } from '@/features/resource-map/overlay-badges';
import { POINT_SHAPE_NAMES, shapeImageId } from '@/features/resource-map/point-shapes';
import { badgeFrame, renderedBadgeAnchors } from '@/features/resource-map/rendered-badges';
import {
  EMPTY_RESOURCE_LAYERS,
  mergeDisplayState,
  overlayBadgeTargets,
  resourceBadgeSourceId,
  type ResourceLayersState,
  resourcesGroup
} from '@/features/resource-map/resource-layers';
import type { ResourceSymbolOverride } from '@/features/resource-map/resource-symbols';
import { selectionGroup } from '@/features/resource-map/selection-style';
import { pointLooks, pointMarkOf, resourceHighlightStyle, resourceStyle } from '@/features/resource-map/style-registry';
import { GREYED, STARRED, testOverlaysOf, VACANT } from '@/features/resource-map/test-overlays';
import type { ValueOverlaysOf } from '@/features/resource-map/value-overlays';
import { regionClipGroup } from '@/shared/map/region/region-clip';
import type { RegionScope } from '@/shared/map/region/region-scope';
import { required } from '@/shared/testing/required';

// 资源图层放在真实 MapLibre 上（按线型拆层 ADR 0046、面的花纹 ADR 0045）：用推导出的分组，数据换成内联 GeoJSON。
// 放在 app 里：要用原生地图等渲染完成、查画出的要素、读画面，只有 app 和 MapLibre 适配器能导入 maplibre-gl

const WAIT_TIMEOUT = 10_000;
const HYDL = 'csxhjctb_hydl';
const DLTB = 'bgdc_dltb';
const XXP = 'csxhjctb_xxp';

// 要素多一些，Worker 重新解析要好几帧：旧瓦片画新样式的窗口足够长，才测得出线型切换的报错
const GRID = 60;

function grid<T>(make: (x: number, y: number, index: number) => T): T[] {
  return Array.from({ length: GRID * GRID }, (_, index) => {
    const x = 118.3 + (index % GRID) * 0.007;
    const y = 31.8 + Math.floor(index / GRID) * 0.004;
    return make(x, y, index);
  });
}

const LINES: FeatureCollection = {
  type: 'FeatureCollection',
  features: grid<Feature>((x, y, index) => ({
    type: 'Feature',
    properties: { ccn: ['河流', '水渠', '湖泊'][index % 3] },
    geometry: {
      type: 'LineString',
      coordinates: [
        [x, y],
        [x + 0.005, y + 0.002]
      ]
    }
  }))
};

// 每 4 块有一块空置（叠加项的用例用）；guid 不和点的重复
const AREAS: FeatureCollection = {
  type: 'FeatureCollection',
  features: grid<Feature>((x, y, index) => ({
    type: 'Feature',
    properties: {
      dlbm: ['0101', '0102', '0103'][index % 3],
      status: index % 4 === 0 ? '空置' : '在用',
      guid: (0x10000 + index).toString(16).padStart(32, '0')
    },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, y],
          [x + 0.006, y],
          [x + 0.006, y + 0.003],
          [x, y + 0.003],
          [x, y]
        ]
      ]
    }
  }))
};

// 学校点：5 × 5 个，12 级时相距约 58 像素，按 cc 分四类；每 6 个有一个停用（正中间的 12 号停用），单数号的标签带"重点"
// （13 号是"重点"，左右的 12、14 号不带），点的叠加项的用例用
const POINT_CENTER: [number, number] = [119.5, 33];
const POINT_SPACING = 0.02;
const SCHOOL_CLASSES = ['08H212', '08H213', '08H214', '08H215'];
const SCHOOL_TAGS = [undefined, '重点', '示范', '示范/重点'];

const pointGuid = (index: number) => index.toString(16).padStart(32, '0');

// 第 index 个学校点的标签属性：没有标签的不写这个属性
function schoolTags(index: number): { readonly tags?: string } {
  const tags = SCHOOL_TAGS[index % SCHOOL_TAGS.length];
  return tags === undefined ? {} : { tags };
}

const POINTS: FeatureCollection = {
  type: 'FeatureCollection',
  features: Array.from({ length: 25 }, (_, index): Feature => ({
    type: 'Feature',
    properties: {
      cc: SCHOOL_CLASSES[index % SCHOOL_CLASSES.length],
      guid: pointGuid(index),
      status: index % 6 === 0 ? '停用' : '在用',
      ...schoolTags(index)
    },
    geometry: {
      type: 'Point',
      coordinates: [
        POINT_CENTER[0] + ((index % 5) - 2) * POINT_SPACING,
        POINT_CENTER[1] + (Math.floor(index / 5) - 2) * POINT_SPACING
      ]
    }
  }))
};

// 正中间那个点
const CENTER_POINT = 12;

// 倾斜视角用的学校点：(121.5, 33) 以北几排，越远的排离得越开、每排左右错开，倾斜到 85° 时靠近地平线的点也不挤在一起；
// 和上面的点离得远，平视的用例看不到
const FAR_START: [number, number] = [121.5, 33];
const FAR_ROWS = [0.03, 0.08, 0.15, 0.3, 0.6];
const FAR_POINTS: readonly Feature[] = FAR_ROWS.flatMap((north, row) =>
  Array.from({ length: 7 }, (_, column): Feature => ({
    type: 'Feature',
    properties: { cc: '08H213', guid: pointGuid(1000 + row * 10 + column) },
    geometry: { type: 'Point', coordinates: [FAR_START[0] + (column - 3) * 0.1 + row * 0.03, FAR_START[1] + north] }
  }))
);

const DATA: ReadonlyMap<string, FeatureCollection> = new Map([
  [`resources-${HYDL}`, LINES],
  [`resources-${DLTB}`, AREAS],
  [`resources-${XXP}`, { type: 'FeatureCollection', features: [...POINTS.features, ...FAR_POINTS] }]
]);

function dataOf(sourceId: string): GeoJSONSourceSpecification {
  const data = DATA.get(sourceId);
  if (!data) {
    throw new Error(`没有数据源 ${sourceId} 的数据`);
  }
  return { type: 'geojson', data };
}

function checkedState(): ResourceLayersState {
  const catalog = buildCatalog([
    {
      code: null,
      name: '测试',
      children: [
        { code: HYDL, name: '水域线', geoType: 'Line', yearList: [2025] },
        { code: DLTB, name: '地类图斑', geoType: 'Polygon', yearList: [2022] },
        { code: XXP, name: '学校点层', geoType: 'Point', yearList: [2025] }
      ]
    }
  ]);
  const state = mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalog);
  const displays = new Map(
    [...state.displays].map(([code, display]) => [code, { ...display, added: true, checked: true }])
  );
  return { ...state, displays };
}

const STATE = checkedState();

// 一个资源加上要素过滤（ADR 0173）
function withFilter(code: string, filter: FeatureFilter): ResourceLayersState {
  const display = STATE.displays.get(code);
  if (!display) {
    throw new Error(`没有 ${code} 的显示状态`);
  }
  return { ...STATE, displays: new Map([...STATE.displays, [code, { ...display, filter }]]) };
}

// 推导出的分组，矢量数据源换成内联 GeoJSON（不请求瓦片，数据默认是 DATA 的），图层去掉瓦片图层名；叠加项默认用登记表的。
// 徽标数据源本来就是 GeoJSON，原样
function groupOf(
  overrides: Readonly<Record<string, ResourceSymbolOverride>>,
  state = STATE,
  overlaysOf?: ValueOverlaysOf,
  { badges, data = dataOf }: { readonly badges?: BadgeAnchors; readonly data?: typeof dataOf } = {}
): StyleGroup {
  const derived = resourcesGroup({
    state,
    invalid: new Map(),
    tileBase: 'http://localhost/',
    overrideOf: code => overrides[code],
    ...(overlaysOf ? { overlaysOf } : {}),
    ...(badges ? { badges } : {})
  });
  const sources = Object.fromEntries(
    Object.entries(derived.sources).map(([id, source]) => [id, source.type === 'geojson' ? source : data(id)])
  );
  // GeoJSON 数据源的图层不能有瓦片图层名
  const layers = derived.layers.map(
    layer => Object.fromEntries(Object.entries(layer).filter(([key]) => key !== 'source-layer')) as LayerSpecification
  );
  return { ...derived, sources, layers };
}

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${WAIT_TIMEOUT} ms 内没有等到${label}`)), WAIT_TIMEOUT);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// 下一次渲染完成，或者渲染中途抛出了错误（线型切换的缺陷会让每一帧都停在报错上，等不到 idle）；在触发变化之前调用
function nextRender(map: MapLibreMap, label: string): Promise<void> {
  let settle: (() => void) | undefined;
  const settled = new Promise<void>(resolve => {
    settle = () => resolve();
    map.once('idle', settle);
    window.addEventListener('error', settle, { once: true });
  });
  return withTimeout(settled, label).finally(() => {
    if (settle) {
      map.off('idle', settle);
      window.removeEventListener('error', settle);
    }
  });
}

function setup(
  camera: CameraState = { center: [118.8, 32.08], zoom: 9, bearing: 0, pitch: 0 },
  mapOptions?: Omit<MapLibreMapOptions, 'container' | 'style' | 'center' | 'zoom' | 'bearing' | 'pitch'>,
  groups: readonly string[] = ['resources', 'selection']
) {
  const container = document.body.appendChild(document.createElement('div'));
  container.style.width = '800px';
  container.style.height = '600px';
  const session = new MapSession({ groups, camera });
  session.style.setGroup('resources', groupOf({}));
  // 渲染中途抛出的错误没有经过视图，只能在窗口上收集
  const uncaught: string[] = [];
  const onUncaught = (event: ErrorEvent) => {
    uncaught.push(event.message);
    event.preventDefault();
  };
  window.addEventListener('error', onUncaught);
  const errors: unknown[] = [];
  let created: MapLibreMap | undefined;
  const view = new MapLibreView({
    session,
    container,
    ...(mapOptions ? { mapOptions } : {}),
    createMap: options => (created = new MapLibreMap(options)),
    onError: error => errors.push(error)
  });
  if (!created) {
    throw new Error('地图没有创建');
  }
  const map = created;
  return {
    session,
    view,
    map,
    errors,
    uncaught,
    [Symbol.dispose]() {
      window.removeEventListener('error', onUncaught);
      view[Symbol.dispose]();
      session[Symbol.dispose]();
      container.remove();
    }
  };
}

// 每个线型图层画出的要素按属性的取值
function renderedValues(map: MapLibreMap, property: string, prefix: string): Record<string, string[]> {
  const ids = map
    .getStyle()
    .layers.map(({ id }) => id)
    .filter(id => id === prefix || id.startsWith(`${prefix}-`));
  return Object.fromEntries(
    ids.map(id => {
      const features = map.queryRenderedFeatures({ layers: [id] });
      return [id, [...new Set(features.map(feature => String(feature.properties[property])))].toSorted()];
    })
  );
}

describe('资源图层按线型拆层（ADR 0046）', () => {
  it('线型来回切换（全实线 → 部分取值虚线 → 多种线型 → 全实线 → 统一样式虚线）没有未捕获的错误，要素画在对应的线型图层上', async () => {
    using ctx = setup();
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');
    expect(ctx.uncaught).toStrictEqual([]);

    const steps: readonly (readonly [string, Readonly<Record<string, ResourceSymbolOverride>>])[] = [
      // 地类的 0101 先变成 XL 实线：建出描边图层，全是实线
      [
        '部分取值虚线',
        { [HYDL]: { items: { 水渠: { dash: 'dashed' } } }, [DLTB]: { items: { '0101': { outlineWidth: 'XL' } } } }
      ],
      [
        '多种线型',
        {
          [HYDL]: { items: { 河流: { dash: 'dotted' }, 水渠: { dash: 'dashed' } } },
          [DLTB]: { items: { '0101': { outlineWidth: 'XL' }, '0102': { outlineDash: 'dashDot' } } }
        }
      ],
      ['全实线', {}],
      ['统一样式虚线', { [HYDL]: { mode: 'uniform', uniform: { dash: 'dashed' } } }]
    ];
    const layers: Record<string, Record<string, string[]>> = {};
    for (const [label, overrides] of steps) {
      const rendered = nextRender(map, `${label}渲染完成`);
      session.style.setGroup('resources', groupOf(overrides));
      // oxlint-disable-next-line no-await-in-loop -- 每一步要等上一步画完，才是"旧瓦片画新样式"的切换
      await rendered;
      expect(ctx.uncaught, `切换到${label}时`).toStrictEqual([]);
      layers[label] = {
        ...renderedValues(map, 'ccn', `resources-${HYDL}`),
        ...renderedValues(map, 'dlbm', `resources-${DLTB}-outline`)
      };
    }

    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.view.state).toBe('ready');
    expect(layers).toStrictEqual({
      部分取值虚线: {
        [`resources-${HYDL}`]: ['河流', '湖泊'],
        [`resources-${HYDL}-dashed`]: ['水渠'],
        [`resources-${DLTB}-outline`]: ['0101', '0102', '0103']
      },
      多种线型: {
        [`resources-${HYDL}`]: ['湖泊'],
        [`resources-${HYDL}-dashed`]: ['水渠'],
        [`resources-${HYDL}-dotted`]: ['河流'],
        [`resources-${DLTB}-outline`]: ['0101', '0103'],
        [`resources-${DLTB}-outline-dash-dot`]: ['0102']
      },
      全实线: { [`resources-${HYDL}`]: ['水渠', '河流', '湖泊'] },
      统一样式虚线: { [`resources-${HYDL}`]: ['水渠', '河流', '湖泊'] }
    });
  });
});

// 画布中心一块的像素，在 render 事件里读（还没交给页面合成，不需要 preserveDrawingBuffer）
const BLOCK = 32;

function centerBlock(map: MapLibreMap): string {
  const gl = map.getCanvas().getContext('webgl2');
  if (!gl) {
    throw new Error('地图没有 WebGL2 上下文');
  }
  const x = Math.floor((gl.drawingBufferWidth - BLOCK) / 2);
  const y = Math.floor((gl.drawingBufferHeight - BLOCK) / 2);
  const pixels = new Uint8Array(BLOCK * BLOCK * 4);
  gl.readPixels(x, y, BLOCK, BLOCK, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels.join(',');
}

// 地类图斑用统一样式的花纹
function uniform(fillStyle: 'diagonal' | 'backDiagonal'): Readonly<Record<string, ResourceSymbolOverride>> {
  return { [DLTB]: { mode: 'uniform', uniform: { fillStyle, fillColor: '#FFFF00', patternColor: '#0000FF' } } };
}

describe('叠加项', () => {
  // 测试的登记：地类图斑登记"空置"（默认的 XL 档虚线和写着"空"的徽标）
  const overlaysOf = testOverlaysOf({ [DLTB]: [VACANT] });
  const main = `resources-${DLTB}`;
  const prefix = `${main}-overlay-vacant`;
  const hit = `${prefix}-hit`;
  const badgeLayer = `${prefix}-badge`;
  const badgeSource = resourceBadgeSourceId(DLTB);
  const SIZE = { width: 800, height: 600 } as const;
  const overlaid = (overlays?: ResourceSymbolOverride['overlays']): Readonly<Record<string, ResourceSymbolOverride>> =>
    overlays ? { [DLTB]: { overlays } } : {};

  // 叠加项的各图层画出来的要素的利用状态
  function renderedStatuses(map: MapLibreMap): Record<string, string[]> {
    const ids = map
      .getStyle()
      .layers.map(({ id }) => id)
      .filter(id => id.startsWith(prefix));
    return Object.fromEntries(
      ids.map(id => {
        const features = map.queryRenderedFeatures({ layers: [id] });
        return [id, [...new Set(features.map(feature => String(feature.properties.status)))]];
      })
    );
  }

  type Context = ReturnType<typeof setup>;

  // 整屏求一次锚点（同 useOverlayBadges 在画面稳定后做的），交给分组、等画完
  async function placeBadges(
    ctx: Context,
    state: ResourceLayersState,
    {
      data = dataOf,
      scope = null,
      previous = NO_ANCHORS
    }: { readonly data?: typeof dataOf; readonly scope?: RegionScope | null; readonly previous?: BadgeAnchors } = {}
  ): Promise<BadgeAnchors> {
    const frame = badgeFrame(ctx.view, { size: SIZE, zoom: ctx.map.getZoom(), scope });
    const badges = renderedBadgeAnchors(ctx.view, {
      previous,
      placedIn: null,
      targets: overlayBadgeTargets(state, new Map(), overlaysOf),
      size: SIZE,
      frame
    });
    const drawn = nextRender(ctx.map, '徽标渲染完成');
    ctx.session.style.setGroup('resources', groupOf({}, state, overlaysOf, { badges, data }));
    ctx.map.triggerRepaint();
    await drawn;
    return badges;
  }

  // 徽标图层画出的点：guid 和屏幕位置
  function drawnBadges(ctx: Context): { readonly guid: unknown; readonly at: LngLat }[] {
    return ctx.map.queryRenderedFeatures({ layers: [badgeLayer] }).flatMap(feature => {
      const { geometry } = feature;
      const [lng, lat] = geometry.type === 'Point' ? geometry.coordinates : [];
      const guid: unknown = feature.properties.guid;
      return lng === undefined || lat === undefined ? [] : [{ guid, at: [lng, lat] as const }];
    });
  }

  // 横跨 15 级瓦片边（经度 118.30078125、纬度约 31.8025）的一大块空置，约 420 × 270 像素
  const BIG_GUID = 'b'.repeat(32);
  const [WEST, SOUTH, EAST, NORTH] = [118.297, 31.8, 118.306, 31.805];
  const BIG: Polygon = {
    type: 'Polygon',
    coordinates: [
      [
        [WEST, SOUTH],
        [EAST, SOUTH],
        [EAST, NORTH],
        [WEST, NORTH],
        [WEST, SOUTH]
      ]
    ]
  };
  const BIG_CENTER: LngLat = [(WEST + EAST) / 2, (SOUTH + NORTH) / 2];
  // 地类图斑只有这一块；maxzoom 是 GeoJSON 切瓦片的最高级别，低时一块瓦片包住整块地，不被切开
  const bigDataOf =
    (maxzoom?: number) =>
    (sourceId: string): GeoJSONSourceSpecification =>
      sourceId === main
        ? {
            type: 'geojson',
            data: {
              type: 'FeatureCollection',
              features: [
                { type: 'Feature', properties: { guid: BIG_GUID, dlbm: '0101', status: '空置' }, geometry: BIG }
              ]
            },
            ...(maxzoom === undefined ? {} : { maxzoom })
          }
        : dataOf(sourceId);
  const bigData = bigDataOf();

  // 停在大块地上：先只画矢量数据源上的图层（徽标数据源是空的）
  async function onBigParcel(
    camera: Partial<CameraState> = {},
    { data = bigData, groups }: { readonly data?: typeof dataOf; readonly groups?: readonly string[] } = {}
  ) {
    const ctx = setup({ center: BIG_CENTER, zoom: 15, bearing: 0, pitch: 0, ...camera }, undefined, groups);
    const drawn = nextRender(ctx.map, '大块地渲染完成');
    ctx.session.style.setGroup('resources', groupOf({}, STATE, overlaysOf, { data }));
    await drawn;
    return ctx;
  }

  const pixelsBetween = (ctx: Context, a: LngLat, b: LngLat) => {
    const [from, to] = [ctx.map.project([...a]), ctx.map.project([...b])];
    return Math.hypot(to.x - from.x, to.y - from.y);
  };

  it('画出命中的面的衬底、描边，承载层查得到、不画；样式合法、不请求字形；描边线型来回切换没有未捕获的错误', async () => {
    const glyphRequests: string[] = [];
    using ctx = setup(undefined, {
      transformRequest: (url, resourceType) => {
        if (String(resourceType) === 'Glyphs') {
          glyphRequests.push(url);
        }
        return { url };
      }
    });
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');
    expect(ctx.uncaught).toStrictEqual([]);

    const steps: readonly (readonly [string, ResourceSymbolOverride['overlays']])[] = [
      ['默认的虚线', undefined],
      ['实线', { vacant: { outline: { outlineDash: 'solid' } } }],
      ['点线', { vacant: { outline: { outlineDash: 'dotted' } } }],
      ['无描边', { vacant: { outline: { outlineWidth: 0 } } }],
      ['点划线', { vacant: { outline: { outlineDash: 'dashDot', outlineWidth: 3 } } }],
      ['回到默认', undefined]
    ];
    const layers: Record<string, Record<string, string[]>> = {};
    for (const [label, overlays] of steps) {
      const derived = resourcesGroup({
        state: STATE,
        invalid: new Map(),
        tileBase: 'http://localhost/',
        overrideOf: code => overlaid(overlays)[code],
        overlaysOf
      });
      const problems = validateStyleMin({ version: 8, sources: derived.sources, layers: [...derived.layers] });
      expect(problems, `${label}的样式`).toStrictEqual([]);
      const rendered = nextRender(map, `${label}渲染完成`);
      session.style.setGroup('resources', groupOf(overlaid(overlays), STATE, overlaysOf));
      // oxlint-disable-next-line no-await-in-loop -- 每一步要等上一步画完，才是"旧瓦片画新样式"的切换
      await rendered;
      expect(ctx.uncaught, `切换到${label}时`).toStrictEqual([]);
      layers[label] = renderedStatuses(map);
    }

    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.view.state).toBe('ready');
    expect(glyphRequests).toStrictEqual([]);
    // 还没给锚点：徽标数据源是空的
    const all = { [hit]: ['空置'], [`${prefix}-casing`]: ['空置'], [prefix]: ['空置'], [badgeLayer]: [] };
    expect(layers).toStrictEqual({
      默认的虚线: all,
      实线: all,
      点线: all,
      无描边: { [hit]: ['空置'], [badgeLayer]: [] },
      点划线: all,
      回到默认: all
    });
    // 承载层的不透明度是常量 0：MapLibre 不画它
    expect(map.getPaintProperty(hit, 'fill-opacity')).toBe(0);
  });

  it('徽标画在图斑中间，点在徽标上查得到这个图斑；描边内收，不压到旁边的图斑', async () => {
    // 15 级时一块约 280 × 170 像素；西南角那块是空置的
    using ctx = setup({ center: [118.303, 31.8015], zoom: 15, bearing: 0, pitch: 0 });
    const { map, session } = ctx;
    const drawn = nextRender(map, '叠加项渲染完成');
    session.style.setGroup('resources', groupOf({}, STATE, overlaysOf));
    await drawn;
    await placeBadges(ctx, STATE);

    const center = map.project([118.303, 31.8015]);
    const badge = drawnBadges(ctx).find(({ at }) => pixelsBetween(ctx, at, [118.303, 31.8015]) < 40);
    expect(badge).toBeDefined();
    const at = map.project([...(badge?.at ?? [0, 0])]);
    expect(Math.hypot(at.x - center.x, at.y - center.y)).toBeLessThan(10);
    const hits = ctx.view.queryRendered({ x: at.x, y: at.y }, { sources: [main, badgeSource] });
    expect(hits.map(({ layerId }) => layerId)).toEqual(expect.arrayContaining([badgeLayer, hit, main]));
    expect(new Set(hits.map(({ properties }) => properties.status))).toStrictEqual(new Set(['空置']));

    // 西边的邻块（在用）里贴着共用的边：查不到叠加项的线
    const edge = map.project([118.303 - 0.003, 31.8015]);
    const outside = ctx.view.queryRendered({ x: edge.x - 2, y: edge.y }, { sources: [main] });
    expect(outside.filter(({ layerId }) => layerId.startsWith(prefix))).toStrictEqual([]);
    const inside = ctx.view.queryRendered({ x: edge.x + 2, y: edge.y }, { sources: [main] });
    expect(inside.map(({ layerId }) => layerId)).toEqual(expect.arrayContaining([`${prefix}-casing`]));
    expect(ctx.errors).toStrictEqual([]);
  });

  it('跨瓦片的地块只有一个徽标，在整块的中间；点在徽标上选中这个图斑', async () => {
    using ctx = await onBigParcel();
    // 复现的前提：承载层上这块地被瓦片切成了几片
    const pieces = ctx.view
      .queryRendered(
        { from: { x: 0, y: 0 }, to: { x: SIZE.width, y: SIZE.height } },
        { sources: [main], layers: [hit] }
      )
      .filter(({ properties }) => properties.guid === BIG_GUID);
    expect(pieces.length).toBeGreaterThanOrEqual(2);

    await placeBadges(ctx, STATE, { data: bigData });
    const badges = drawnBadges(ctx).filter(({ guid }) => guid === BIG_GUID);
    expect(badges).toHaveLength(1);
    const [badge] = badges;
    const at = badge?.at ?? [0, 0];
    expect(booleanPointInPolygon([...at], BIG)).toBe(true);
    // 精度是长边的 1/32（约 13 像素）
    expect(pixelsBetween(ctx, at, BIG_CENTER)).toBeLessThan(20);

    // 点在徽标上：徽标数据源上的点带着图斑的属性，点选按资源从上到下选中这个图斑
    const point = ctx.map.project([...at]);
    const onBadge = ctx.view.queryRendered({ x: point.x, y: point.y }, { sources: [badgeSource] });
    expect(onBadge.map(({ properties }) => properties.guid)).toStrictEqual([BIG_GUID]);
    const [task] = planIdentify(pickResources(STATE, new Map(), 15), { x: point.x, y: point.y }, 15, ctx.view);
    expect(task?.kind === 'rendered' && task.candidates.map(({ guid }) => guid)).toStrictEqual([BIG_GUID]);
    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.uncaught).toStrictEqual([]);
  });

  it('中间在画面外的地块，徽标放在画面里看得见的部分；平移后还看得见就不动', async () => {
    // 17 级时这块地约 1680 像素宽，画面只露出西边的一部分，中间在画面外；GeoJSON 只切到 10 级，整块地在一块瓦片里，
    // 合并出的就是整块，极点在画面外
    const data = bigDataOf(10);
    using ctx = await onBigParcel({ center: [118.2985, 31.8025], zoom: 17 }, { data });
    expect(ctx.map.project([...BIG_CENTER]).x).toBeGreaterThan(SIZE.width);

    const first = await placeBadges(ctx, STATE, { data });
    const badge = drawnBadges(ctx).find(({ guid }) => guid === BIG_GUID);
    const at = badge?.at ?? [0, 0];
    const point = ctx.map.project([...at]);
    expect(point.x).toBeGreaterThan(9);
    expect(point.x).toBeLessThan(SIZE.width - 9);
    expect(point.y).toBeGreaterThan(9);
    expect(point.y).toBeLessThan(SIZE.height - 9);
    expect(booleanPointInPolygon([...at], BIG)).toBe(true);

    // 往东平移 60 像素：徽标还看得见，留在原地（不重新居中）
    const moved = nextRender(ctx.map, '平移后渲染完成');
    ctx.map.panBy([60, 0], { animate: false });
    await moved;
    const second = await placeBadges(ctx, STATE, { data, previous: first });
    expect(second).toBe(first);
    const after = drawnBadges(ctx).find(({ guid }) => guid === BIG_GUID);
    expect(pixelsBetween(ctx, after?.at ?? [0, 0], at)).toBeLessThan(1);
  });

  it('过滤收窄后不留下错的徽标：点上带着图斑的属性，徽标图层按同样的条件过滤', async () => {
    using ctx = await onBigParcel();
    const badges = await placeBadges(ctx, STATE, { data: bigData });
    expect(drawnBadges(ctx).filter(({ guid }) => guid === BIG_GUID)).toHaveLength(1);

    // 只看 0102：这块地（0101）连同它的徽标都不画，锚点还是原来的
    const drawn = nextRender(ctx.map, '过滤后渲染完成');
    const filtered = withFilter(DLTB, { [CLASS_FIELD]: ['0102'] });
    ctx.session.style.setGroup('resources', groupOf({}, filtered, overlaysOf, { badges, data: bigData }));
    ctx.map.triggerRepaint();
    await drawn;
    expect(drawnBadges(ctx)).toStrictEqual([]);
    expect(ctx.map.queryRenderedFeatures({ layers: [hit] })).toStrictEqual([]);
  });

  it('透明度跟着资源：徽标的图标和字乘上透明度，承载层一直是 0；资源透明度为 0 时承载层照样查得到', async () => {
    using ctx = await onBigParcel();
    const display = STATE.displays.get(DLTB);
    if (!display) {
      throw new Error('没有地类图斑的显示状态');
    }
    const faded = (opacity: number): ResourceLayersState => ({
      ...STATE,
      displays: new Map([...STATE.displays, [DLTB, { ...display, opacity }]])
    });

    await placeBadges(ctx, faded(0.3), { data: bigData });
    expect(ctx.map.getPaintProperty(badgeLayer, 'icon-opacity')).toBe(0.3);
    expect(ctx.map.getPaintProperty(badgeLayer, 'text-opacity')).toBe(0.3);
    expect(ctx.map.getPaintProperty(hit, 'fill-opacity')).toBe(0);

    const hidden = await placeBadges(ctx, faded(0), { data: bigData });
    expect(ctx.map.getPaintProperty(badgeLayer, 'icon-opacity')).toBe(0);
    expect(hidden.get(DLTB)?.anchors.has(BIG_GUID)).toBe(true);
  });

  it('区划裁剪：徽标只放在区划里看得见的部分，叠放在区划遮罩下面', async () => {
    using ctx = await onBigParcel({}, { groups: ['resources', 'region-clip', 'selection'] });
    // 区划只盖住这块地东边的一条，整块的中间在区划外
    const scope: Polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [118.303, 31.79],
          [118.31, 31.79],
          [118.31, 31.81],
          [118.303, 31.81],
          [118.303, 31.79]
        ]
      ]
    };
    const clipped = nextRender(ctx.map, '遮罩渲染完成');
    const boundary = { code: '320000', geometry: scope, bounds: [118.303, 31.79, 118.31, 31.81] } as const;
    ctx.session.style.setGroup('region-clip', regionClipGroup(boundary));
    await clipped;

    await placeBadges(ctx, STATE, { data: bigData, scope });
    const badge = drawnBadges(ctx).find(({ guid }) => guid === BIG_GUID);
    const at = badge?.at ?? [0, 0];
    expect(booleanPointInPolygon([...at], scope)).toBe(true);
    expect(booleanPointInPolygon([...at], BIG)).toBe(true);

    // 徽标在资源分组里，遮罩的图层在它上面
    const order = ctx.map.getStyle().layers.map(({ id }) => id);
    const masks = order.filter(id => id.startsWith('region-clip'));
    expect(masks.length).toBeGreaterThan(0);
    expect(order.indexOf(badgeLayer)).toBeLessThan(Math.min(...masks.map(id => order.indexOf(id))));
    expect(ctx.errors).toStrictEqual([]);
  });
});

describe('面的花纹（ADR 0045）', () => {
  // 统一样式的花纹只随级别变化，MapLibre 会给它做过渡；过渡期间按旧图片取图集位置，而重新加载的瓦片里只有新图片，
  // 约 300 毫秒里画出别的花纹（docs/archive/migration.md"切换填充方式的闪烁"）
  it('切换填充方式：每一帧要么是原来的花纹，要么是新的花纹，中间不画出别的花纹', async () => {
    // 中心落在一个图斑里，15.5 级是最密的一档
    using ctx = setup({ center: [118.513, 31.9215], zoom: 15.5, bearing: 0, pitch: 0 });
    const { map, session } = ctx;
    const first = nextRender(map, '首次渲染完成');
    session.style.setGroup('resources', groupOf(uniform('diagonal')));
    await first;
    const before = centerBlock(map);

    const frames: string[] = [];
    const capture = () => frames.push(centerBlock(map));
    map.on('render', capture);
    try {
      const switched = nextRender(map, '切换后渲染完成');
      session.style.setGroup('resources', groupOf(uniform('backDiagonal')));
      await switched;
    } finally {
      map.off('render', capture);
    }

    const after = frames.at(-1);
    expect(after).not.toBe(before);
    const others = frames.filter(frame => frame !== before && frame !== after);
    expect(others, `${frames.length} 帧里有 ${others.length} 帧既不是原来的花纹也不是新的花纹`).toHaveLength(0);
    expect(ctx.errors).toStrictEqual([]);
  });
});

// 学校点的视角：12 级，M 档的点半径 4 像素、icon-size 是 1
const POINT_CAMERA: CameraState = { center: POINT_CENTER, zoom: 12, bearing: 0, pitch: 0 };

const renderedGuids = (features: readonly { readonly properties: Readonly<Record<string, unknown>> }[]) =>
  [...new Set(features.map(({ properties }) => String(properties.guid)))].toSorted();

// 以 (x, y) 为中心、半边长 half 的框
const boxAround = (x: number, y: number, half: number) => ({
  from: { x: x - half, y: y - half },
  to: { x: x + half, y: y + half }
});

// 屏幕上一块的像素（CSS 像素坐标），在下一次 render 事件里读
function pixelsAt(map: MapLibreMap, x: number, y: number, half: number): Promise<Uint8Array> {
  const gl = map.getCanvas().getContext('webgl2');
  if (!gl) {
    throw new Error('地图没有 WebGL2 上下文');
  }
  const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
  const size = Math.round(half * 2 * ratio);
  const read = new Promise<Uint8Array>(resolve => {
    map.once('render', () => {
      const pixels = new Uint8Array(size * size * 4);
      const left = Math.round((x - half) * ratio);
      const bottom = Math.round(gl.drawingBufferHeight - (y + half) * ratio);
      gl.readPixels(left, bottom, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      resolve(pixels);
    });
  });
  map.triggerRepaint();
  return withTimeout(read, '读出像素');
}

// 两个像素各通道相差最多多少
const difference = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((value, index) => Math.abs(value - (b[index] ?? 0))));

// 接近高亮色（#f5222d）的像素数
function reddish(pixels: Uint8Array): number {
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const [r = 0, g = 0, b = 0] = pixels.subarray(index, index + 3);
    count += r > 200 && g < 90 && b < 90 ? 1 : 0;
  }
  return count;
}

describe('点的形状（ADR 0159）', () => {
  it('8 种形状和按类别不同的形状都画得出、都查得到：不参与碰撞，没有报错，用到的图片加进了地图', async () => {
    // 9 级时点相距约 7 像素、图标互相压着：参与碰撞的话大多数点会被藏起来，也查不到
    using ctx = setup({ ...POINT_CAMERA, zoom: 9 });
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');
    const steps: readonly (readonly [string, ResourceSymbolOverride])[] = [
      ...POINT_SHAPE_NAMES.map(shape => [shape, { mode: 'uniform', uniform: { shape } }] as const),
      [
        '按类别',
        { items: { '08H212': { shape: 'pin' }, '08H213': { shape: 'star', size: 'XL', strokeWidth: 3 } } }
      ]
    ];
    const drawn: Record<string, number> = {};
    for (const [label, override] of steps) {
      const rendered = nextRender(map, `${label}渲染完成`);
      session.style.setGroup('resources', groupOf({ [XXP]: override }));
      // oxlint-disable-next-line no-await-in-loop -- 每一步要等上一步画完再查
      await rendered;
      drawn[label] = map.queryRenderedFeatures({ layers: [`resources-${XXP}`] }).length;
    }

    expect(ctx.uncaught).toStrictEqual([]);
    expect(ctx.errors).toStrictEqual([]);
    expect(ctx.view.state).toBe('ready');
    expect(Object.values(drawn)).toStrictEqual(Array(steps.length).fill(25));
    const images = (['pin', 'star', 'circle'] as const).map(shape => map.hasImage(shapeImageId(shape)));
    expect(images).toStrictEqual([true, true, true]);
  });

  it('点选的容差框查得到 symbol 图层的点；查到的是图标图片碰到框的点，框选只留位置在框里的', async () => {
    using ctx = setup(POINT_CAMERA);
    const { map, view } = ctx;
    await nextRender(map, '首次渲染完成');
    const center = map.project(POINT_CENTER);
    const sources = [`resources-${XXP}`];
    const query = (area: { from: { x: number; y: number }; to: { x: number; y: number } }) =>
      view.queryRendered(area, { sources, withGeometry: true });

    // 点击位置的 10 像素容差框（同 PICK_TOLERANCES）
    expect(renderedGuids(query(boxAround(center.x, center.y, 10)))).toStrictEqual([pointGuid(CENTER_POINT)]);
    // 框在点右边 10～30 像素：点不在框里，但图标图片（四周留着描边用的距离场）碰到了框
    const beside = boxAround(center.x + 20, center.y, 10);
    const near = query(beside);
    expect(renderedGuids(near)).toStrictEqual([pointGuid(CENTER_POINT)]);
    expect(pointsInBox(near, beside, ([lng, lat]) => map.project([lng, lat]))).toStrictEqual([]);
    // 离得更远时查不到
    expect(query(boxAround(center.x + 40, center.y, 5))).toStrictEqual([]);
  });

  it('选中高亮跟着形状：selection 分组的 symbol 图层用资源分组的图片，按要素的属性取形状，描边是红色', async () => {
    using ctx = setup(POINT_CAMERA);
    const { map, session } = ctx;
    const resource = STATE.catalog?.resources.get(XXP);
    if (!resource) {
      throw new Error('目录里没有学校点层');
    }
    // 08H212 类是定位针，08H213 类照旧是圆
    const override: ResourceSymbolOverride = { items: { '08H212': { shape: 'pin' } } };
    const select = async (index: number) => {
      const feature = POINTS.features[index];
      if (!feature) {
        throw new Error(`没有第 ${index} 个点`);
      }
      const rendered = nextRender(map, `选中第 ${index} 个点`);
      session.style.setGroups({
        resources: groupOf({ [XXP]: override }),
        selection: selectionGroup({ feature, point: color => resourceHighlightStyle(resource, color, override) }, false)
      });
      await rendered;
      const [lng = 0, lat = 0] = feature.geometry.type === 'Point' ? feature.geometry.coordinates : [];
      const at = map.project([lng, lat]);
      // 要素位置上方 4～14 像素、下方 4～14 像素里的红色：定位针的针头在上面，针尖就在要素的位置
      return {
        above: reddish(await pixelsAt(map, at.x, at.y - 9, 5)),
        below: reddish(await pixelsAt(map, at.x, at.y + 9, 5))
      };
    };

    // 正中间的点是 08H212 类，画成定位针：红色描边只在上面
    const pin = await select(CENTER_POINT);
    expect(ctx.errors).toStrictEqual([]);
    expect(map.queryRenderedFeatures({ layers: ['selection-point'] })).toHaveLength(1);
    expect(pin.above).toBeGreaterThan(10);
    expect(pin.below).toBe(0);
    // 别的点没有高亮
    const other = map.project([POINT_CENTER[0] + POINT_SPACING, POINT_CENTER[1]]);
    expect(reddish(await pixelsAt(map, other.x, other.y, 10))).toBe(0);
    // 右边一个是 08H213 类，画成圆：上下都有红色描边
    const circle = await select(CENTER_POINT + 1);
    expect(circle.above).toBeGreaterThan(0);
    expect(circle.below).toBeGreaterThan(0);
  });

  it.each([60, 85])(
    '倾斜 %i° 时画面上方远处的点只画出形状和描边，图片的方框不露出来（写了 icon-offset 不按透视缩小，描边按瓦片的级别求值）',
    async pitch => {
      using ctx = setup({ center: FAR_START, zoom: 12, bearing: 0, pitch: 0 }, { maxPitch: 85 });
      const { map, session } = ctx;
      await nextRender(map, '首次渲染完成');
      // S 档、描边 3、红色：12 级的 icon-size 是 0.6，描边按平视的上限是 2.51，倾斜时最容易露出方框
      const rendered = nextRender(map, `倾斜 ${pitch}° 渲染完成`);
      session.style.setGroup(
        'resources',
        groupOf({ [XXP]: { mode: 'uniform', uniform: { size: 'S', strokeWidth: 3, strokeColor: '#FF0000' } } })
      );
      map.jumpTo({ pitch });
      await rendered;
      expect(map.getPitch()).toBe(pitch);

      // 画面上半部能看到、离别的点至少 24 像素的点里最远的一个
      const projected = FAR_POINTS.flatMap(({ geometry }) =>
        geometry.type === 'Point' ? [map.project([geometry.coordinates[0] ?? 0, geometry.coordinates[1] ?? 0])] : []
      );
      const apart = projected.filter(
        point =>
          point.x > 30 &&
          point.x < 770 &&
          point.y > 30 &&
          point.y < 300 &&
          projected.every(other => other === point || Math.hypot(other.x - point.x, other.y - point.y) >= 24)
      );
      const far = apart.toSorted((a, b) => a.y - b.y)[0];
      if (!far) {
        throw new Error('画面上方没有隔开的点');
      }
      // 图片的半边（icon-size 0.6，不按透视缩小）是 7.1 像素；斜着 4.3 像素处在形状和描边（4.9）外面、图片里面。
      // 靠近地平线时底色有雾的颜色：和同一行、点的左右 14 像素（图片外面）的底色比，差别不超过抗锯齿的余量（3 / 255）；
      // 露出方框时差几十
      const pixel = async (x: number, y: number) => [...(await pixelsAt(map, x, y, 0.5))];
      const corners = [-4.3, 4.3].flatMap(dy => [-4.3, 4.3].map(dx => [dx, dy] as const));
      const differences = await Promise.all(
        corners.map(async ([dx, dy]) =>
          difference(await pixel(far.x + dx, far.y + dy), await pixel(far.x + Math.sign(dx) * 14, far.y + dy))
        )
      );

      expect(difference(await pixel(far.x, far.y), await pixel(far.x + 14, far.y))).toBeGreaterThan(20);
      expect(Math.max(...differences)).toBeLessThanOrEqual(3);
      expect(ctx.errors).toStrictEqual([]);
    }
  );
});

// 颜色换成读出的像素（不透明的颜色，0～255）
function rgbaOf(value: string): number[] {
  const parsed = Color.parse(value);
  if (!parsed) {
    throw new Error(`颜色 ${value} 解析不了`);
  }
  return [parsed.r, parsed.g, parsed.b, parsed.a].map(channel => Math.round(channel * 255));
}

// 学校点一类的默认颜色
function schoolColor(key: string): string {
  const rule = resourceStyle(XXP).color;
  return required(rule && classItems(rule).find(item => item.key === key), `学校点的 ${key} 类`).color;
}

// 第 index 个学校点在屏幕上的位置
function projectedPoint(map: MapLibreMap, index: number) {
  const geometry = required(POINTS.features[index], `第 ${index} 个点`).geometry;
  const [lng = 0, lat = 0] = geometry.type === 'Point' ? geometry.coordinates : [];
  return map.project([lng, lat]);
}

// 点中心的一个像素
async function centerPixel(map: MapLibreMap, index: number): Promise<number[]> {
  const at = projectedPoint(map, index);
  return [...(await pixelsAt(map, at.x, at.y, 0.5))];
}

describe('点的叠加项', () => {
  // 学校点登记"停用"：按 status 把点的填充换成灰色
  const overlaysOf = testOverlaysOf({ [XXP]: [GREYED] });
  const GREY = rgbaOf('#9AA0A6');

  it('改色：命中的点画成灰色，别的点照旧按类别上色；只有主图层，查到的点不变，没有报错', async () => {
    using ctx = setup(POINT_CAMERA);
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');
    const rendered = nextRender(map, '改色后渲染完成');
    session.style.setGroup('resources', groupOf({}, STATE, overlaysOf));
    // 样式没变时也要画一帧：等的是 idle，否则改坏的代码会超时而不是断言失败
    map.triggerRepaint();
    await rendered;

    // 正中间的 12 号停用（08H212 类），右边的 13 号在用（08H213 类）
    expect(difference(await centerPixel(map, CENTER_POINT), GREY)).toBeLessThanOrEqual(12);
    const beside = await centerPixel(map, CENTER_POINT + 1);
    expect(difference(beside, rgbaOf(schoolColor('08H213')))).toBeLessThanOrEqual(12);
    expect(difference(beside, GREY)).toBeGreaterThan(40);
    const ids = map.getStyle().layers.map(({ id }) => id);
    expect(ids.filter(id => id.startsWith(`resources-${XXP}`))).toStrictEqual([`resources-${XXP}`]);
    expect(renderedGuids(map.queryRenderedFeatures({ layers: [`resources-${XXP}`] }))).toHaveLength(25);
    expect(ctx.uncaught).toStrictEqual([]);
    expect(ctx.errors).toStrictEqual([]);
  });

  it('选中高亮：停用的点选中时仍是灰色，描边是红色', async () => {
    using ctx = setup(POINT_CAMERA);
    const { map, session } = ctx;
    const resource = required(STATE.catalog?.resources.get(XXP), '目录里的学校点层');
    const feature = required(POINTS.features[CENTER_POINT], '正中间的点');
    await nextRender(map, '首次渲染完成');
    const rendered = nextRender(map, '选中停用的点');
    session.style.setGroups({
      resources: groupOf({}, STATE, overlaysOf),
      selection: selectionGroup(
        { feature, point: color => resourceHighlightStyle(resource, color, undefined, undefined, overlaysOf) },
        false
      )
    });
    await rendered;

    expect(map.queryRenderedFeatures({ layers: ['selection-point'] })).toHaveLength(1);
    expect(difference(await centerPixel(map, CENTER_POINT), GREY)).toBeLessThanOrEqual(12);
    const at = projectedPoint(map, CENTER_POINT);
    expect(reddish(await pixelsAt(map, at.x, at.y - 9, 5))).toBeGreaterThan(0);
    expect(reddish(await pixelsAt(map, at.x, at.y + 9, 5))).toBeGreaterThan(0);
    expect(ctx.errors).toStrictEqual([]);
  });

  // 学校点登记"重点"：多值属性 tags 含"重点"的点右上角画小标，颜色改成品红（学校的四类没有这种颜色），按颜色找出小标
  const starredOf = testOverlaysOf({ [XXP]: [STARRED] });
  const MAGENTA: ResourceSymbolOverride = { overlays: { starred: { badge: { fillColor: '#FF00FF' } } } };
  const BADGE_LAYER = `resources-${XXP}-overlay-starred-badge`;
  const STARRED_POINT = 13;

  // 画上小标：样式没变时也要画一帧（等的是 idle）
  async function drawStars(ctx: ReturnType<typeof setup>, state = STATE, override = MAGENTA): Promise<void> {
    await nextRender(ctx.map, '首次渲染完成');
    const rendered = nextRender(ctx.map, '画上小标');
    ctx.session.style.setGroup('resources', groupOf({ [XXP]: override }, state, starredOf));
    ctx.map.triggerRepaint();
    await rendered;
  }

  it('小标画在点的右上角：中心在点伸出的 [side, -up]，12 级、15 级都是；只画带"重点"的点', async () => {
    using ctx = setup(POINT_CAMERA);
    const { map } = ctx;
    await drawStars(ctx);

    const at = projectedPoint(map, STARRED_POINT);
    expect(offsetCheck(await magentaCentroid(map, at.x, at.y, 14), reachAt(12))).toBe('ok');
    // 左右的 12、14 号不带"重点"
    const others = await Promise.all(
      [STARRED_POINT - 1, STARRED_POINT + 1].map(index => {
        const other = projectedPoint(map, index);
        return magentaCentroid(map, other.x, other.y, 14);
      })
    );
    expect(others.map(({ count }) => count)).toStrictEqual([0, 0]);
    const drawn = renderedGuids(map.queryRenderedFeatures({ layers: [BADGE_LAYER] }));
    const tagged = POINTS.features.flatMap(({ properties }) =>
      String(properties?.tags ?? '').split('/').includes('重点') ? [String(properties?.guid)] : []
    );
    expect(drawn).toStrictEqual(tagged.toSorted());

    // 15 级时 13 号点在画面外，移到中间
    const zoomed = nextRender(map, '放大到 15 级');
    map.jumpTo({ center: map.unproject([at.x, at.y]), zoom: 15 });
    await zoomed;
    const near = projectedPoint(map, STARRED_POINT);
    expect(offsetCheck(await magentaCentroid(map, near.x, near.y, 16), reachAt(15))).toBe('ok');
    expect(ctx.errors).toStrictEqual([]);
  });

  it('倾斜 60°、旋转 90° 时小标仍在屏幕上点的右上角，不被压扁、不按透视缩小', async () => {
    using ctx = setup({ ...POINT_CAMERA, pitch: 60 }, { maxPitch: 85 });
    const { map } = ctx;
    await drawStars(ctx);
    expect(map.getPitch()).toBe(60);

    const tilted = projectedPoint(map, STARRED_POINT);
    expect(offsetCheck(await magentaCentroid(map, tilted.x, tilted.y, 14), reachAt(12))).toBe('ok');

    const rotated = nextRender(map, '平视、旋转 90°');
    map.jumpTo({ pitch: 0, bearing: 90 });
    await rotated;
    const turned = projectedPoint(map, STARRED_POINT);
    expect(offsetCheck(await magentaCentroid(map, turned.x, turned.y, 14), reachAt(12))).toBe('ok');
    expect(ctx.errors).toStrictEqual([]);
  });

  it('过滤掉点时小标一起不画；点在小标上选中这个点', async () => {
    using ctx = setup(POINT_CAMERA);
    const { map, view } = ctx;
    await drawStars(ctx);
    const toolView: ToolView = {
      kind: '2d',
      pick: (point, options) => view.pick(point, options),
      project: lngLat => view.project(lngLat),
      queryRendered: (area, options) => view.queryRendered(area, options)
    };
    const school = required(STATE.catalog?.resources.get(XXP), '目录里的学校点层');
    const targets = pickResources(STATE, new Map(), 12).filter(target => target.resource.code === XXP);
    const at = projectedPoint(map, STARRED_POINT);
    const star = await magentaCentroid(map, at.x, at.y, 14);
    const click = { x: at.x + star.x, y: at.y + star.y };

    const markOf = () => pointMarkOf(school, 12, MAGENTA, undefined, starredOf);
    const [task] = planIdentify(targets, click, 12, toolView, null, markOf) ?? [];
    const candidates = task?.kind === 'rendered' ? task.candidates.map(({ guid }) => guid) : [];
    expect(candidates[0]).toBe(pointGuid(STARRED_POINT));

    // 去掉 13 号的一类（08H213）：它的小标也不画、查不到
    const kept = withFilter(XXP, { [CLASS_FIELD]: SCHOOL_CLASSES.filter(key => key !== '08H213') });
    const filtered = nextRender(map, '过滤后渲染完成');
    ctx.session.style.setGroup('resources', groupOf({ [XXP]: MAGENTA }, kept, starredOf));
    await filtered;
    const drawn = renderedGuids(map.queryRenderedFeatures({ layers: [BADGE_LAYER] }));
    expect(drawn).not.toContain(pointGuid(STARRED_POINT));
    expect(drawn.length).toBeGreaterThan(0);
    expect((await magentaCentroid(map, at.x, at.y, 14)).count).toBe(0);
    expect(ctx.uncaught).toStrictEqual([]);
    expect(ctx.errors).toStrictEqual([]);
  });

  it('只把一类改大时小标都按它让开：别的类的点的小标离点远了，点在小标上照样选中这个点', async () => {
    using ctx = setup(POINT_CAMERA);
    const { map, view } = ctx;
    // 08H212 一类改成 20 像素：13 号（08H213，M 档，半径 4）的小标中心在 [21, -21]，到点本身约 25 像素
    const enlarged: ResourceSymbolOverride = { ...MAGENTA, items: { '08H212': { size: 20 } } };
    await drawStars(ctx, STATE, enlarged);
    const toolView: ToolView = {
      kind: '2d',
      pick: (point, options) => view.pick(point, options),
      project: lngLat => view.project(lngLat),
      queryRendered: (area, options) => view.queryRendered(area, options)
    };
    const school = required(STATE.catalog?.resources.get(XXP), '目录里的学校点层');
    const targets = pickResources(STATE, new Map(), 12).filter(target => target.resource.code === XXP);
    const at = projectedPoint(map, STARRED_POINT);
    const star = await magentaCentroid(map, at.x, at.y, 30);
    expect(offsetCheck(star, { x: 21, y: -21 })).toBe('ok');

    const markOf = () => pointMarkOf(school, 12, enlarged, undefined, starredOf);
    const [task] = planIdentify(targets, { x: at.x + star.x, y: at.y + star.y }, 12, toolView, null, markOf) ?? [];
    const candidates = task?.kind === 'rendered' ? task.candidates.map(({ guid }) => guid) : [];
    expect(candidates[0]).toBe(pointGuid(STARRED_POINT));
    expect(ctx.uncaught).toStrictEqual([]);
    expect(ctx.errors).toStrictEqual([]);
  });
});

// 以 (x, y) 为中心、半边长 half 的一块里品红（小标）像素的质心，相对 (x, y) 的 CSS 像素。块的位置同 pixelsAt 的取整，
// 读出的行从下往上
async function magentaCentroid(
  map: MapLibreMap,
  x: number,
  y: number,
  half: number
): Promise<{ readonly x: number; readonly y: number; readonly count: number }> {
  const gl = required(map.getCanvas().getContext('webgl2'), '地图的 WebGL2 上下文');
  const ratio = gl.drawingBufferWidth / map.getCanvas().clientWidth;
  const size = Math.round(half * 2 * ratio);
  const left = Math.round((x - half) * ratio);
  const bottom = Math.round(gl.drawingBufferHeight - (y + half) * ratio);
  const pixels = await pixelsAt(map, x, y, half);
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const [r = 0, g = 0, b = 0] = pixels.subarray(index, index + 3);
    if (r > 200 && g < 80 && b > 200) {
      const pixel = index / 4;
      sumX += (left + (pixel % size) + 0.5) / ratio;
      sumY += (gl.drawingBufferHeight - bottom - Math.floor(pixel / size) - 0.5) / ratio;
      count += 1;
    }
  }
  return count === 0 ? { x: 0, y: 0, count } : { x: sumX / count - x, y: sumY / count - y, count };
}

// 学校点（默认符号）在某一整数级伸出多远：小标的中心应在 [side, -up]
function reachAt(zoom: number): { readonly x: number; readonly y: number } {
  const school = required(STATE.catalog?.resources.get(XXP), '目录里的学校点层');
  const stops = pointReach(pointLooks(school));
  const upper = stops.findIndex(stop => stop.zoom >= zoom);
  const high = required(stops[upper], `${zoom} 级以上的断点`);
  const low = stops[upper - 1] ?? high;
  const t = high.zoom === low.zoom ? 0 : (zoom - low.zoom) / (high.zoom - low.zoom);
  return { x: low.side + (high.side - low.side) * t, y: -(low.up + (high.up - low.up) * t) };
}

// 小标的质心离期望的位置不超过 1.5 像素（SDF 的边缘、读像素取整）时是 'ok'，否则是实测的偏移，失败的信息里看得到数字
function offsetCheck(
  actual: { readonly x: number; readonly y: number; readonly count: number },
  expected: { readonly x: number; readonly y: number }
): string {
  const near = actual.count > 0 && Math.abs(actual.x - expected.x) <= 1.5 && Math.abs(actual.y - expected.y) <= 1.5;
  if (near) {
    return 'ok';
  }
  const at = `(${actual.x.toFixed(2)}, ${actual.y.toFixed(2)})`;
  return `小标在 ${at}，${actual.count} 个像素；应在 (${expected.x}, ${expected.y}) ± 1.5`;
}

describe('要素过滤（ADR 0173）', () => {
  it('点按分类过滤：只画勾着的类别，查到的也只有它们，没有报错', async () => {
    using ctx = setup({ ...POINT_CAMERA, zoom: 9 });
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');
    const kept = ['08H213', '08H215'];
    const rendered = nextRender(map, '过滤后渲染完成');
    session.style.setGroup('resources', groupOf({}, withFilter(XXP, { [CLASS_FIELD]: kept })));
    // 样式没变时也要画一帧：等的是 idle，否则改坏的代码会超时而不是断言失败
    map.triggerRepaint();
    await rendered;

    const classes = map.queryRenderedFeatures({ layers: [`resources-${XXP}`] }).map(({ properties }) => String(properties.cc));
    const expected = POINTS.features.filter(({ properties }) => kept.includes(String(properties?.cc))).length;
    expect(new Set(classes)).toStrictEqual(new Set(kept));
    expect(classes).toHaveLength(expected);
    expect(ctx.uncaught).toStrictEqual([]);
    expect(ctx.errors).toStrictEqual([]);
  });

  it('面按地类过滤：主图层和拆出的描边图层都只画勾着的地类', async () => {
    using ctx = setup();
    const { map, session } = ctx;
    await nextRender(map, '首次渲染完成');
    const rendered = nextRender(map, '过滤后渲染完成');
    session.style.setGroup('resources', groupOf({}, withFilter(DLTB, { [CLASS_FIELD]: ['0101'] })));
    map.triggerRepaint();
    await rendered;

    const values = Object.values(renderedValues(map, 'dlbm', `resources-${DLTB}`)).filter(list => list.length > 0);
    expect(values.length).toBeGreaterThan(0);
    expect(values.every(list => list.length === 1 && list[0] === '0101')).toBe(true);
    expect(ctx.uncaught).toStrictEqual([]);
    expect(ctx.errors).toStrictEqual([]);
  });
});
