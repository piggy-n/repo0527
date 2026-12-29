import type { ExpressionSpecification, SymbolLayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import { SWIPE_METADATA_KEY } from '@mx/map-core';
import type { Resource, ResourceGeometry } from '../../resource-catalog/catalog';
import { labelFieldsOf } from '../../resource-catalog/label-fields';
import {
  DEFAULT_LABEL_MINZOOM,
  LABEL_FONTS,
  LABEL_ZOOM_RANGE,
  type LabelStyle,
  labelZoomLimits,
  normalizeColor,
  sdfOpacity
} from '../label-style';

// 资源标注的公共模型、默认值、覆盖整理与 MapLibre 图层构建（ADR 0160），供现状底图与数据查询共用

/** 查询详情里那个要素的加强标注分组 */
export const SELECTION_LABELS_GROUP = 'selection-labels';

/**
 * 放置方式和编辑器里的名称；存进偏好的是键，以后只能增加，不能改名或删除。
 * top 是点以前的"上方"，2026-11-16 起哪种几何都不用，存下的按 resolveLabel 用默认的
 */
export const LABEL_PLACEMENTS = {
  auto: '自动',
  right: '右侧',
  top: '上方',
  bottom: '下方',
  line: '沿线',
  horizontal: '水平',
  center: '中心'
} as const;

export type LabelPlacement = keyof typeof LABEL_PLACEMENTS;

export const LABEL_PLACEMENT_NAMES = Object.keys(LABEL_PLACEMENTS) as [LabelPlacement, ...LabelPlacement[]];

/** 各种几何能用的放置方式，按编辑器里的先后 */
export const PLACEMENTS_OF: Readonly<Record<ResourceGeometry, readonly LabelPlacement[]>> = {
  circle: ['auto', 'right', 'bottom'],
  line: ['line', 'horizontal'],
  fill: ['center']
};

/** 默认的放置方式：点默认"下方"（用户 2026-11-16） */
const DEFAULT_PLACEMENTS: Readonly<Record<ResourceGeometry, LabelPlacement>> = {
  circle: 'bottom',
  line: 'line',
  fill: 'center'
};

/** 一个资源的标注：外观加上字段和放置 */
export interface ResourceLabel extends LabelStyle {
  /** 标注的属性，取 label-fields.ts 登记的 */
  readonly field: string;
  readonly placement: LabelPlacement;
}

/** 标注的覆盖：只记和默认不同的字段 */
export type LabelOverride = Partial<ResourceLabel>;

export type LabelField = keyof ResourceLabel;

// 文字的默认颜色按几何：面上的地类名称最深，点、线的稍浅；水系是深蓝、中粗（旧项目的水域线层）
const DEFAULT_COLORS: Readonly<Record<ResourceGeometry, string>> = {
  fill: '#1F2937',
  line: '#4B5563',
  circle: '#374151'
};

const WATER_LABEL: Partial<Pick<ResourceLabel, 'color' | 'font'>> = { color: '#0B4A78', font: 'semibold' };

// 个别资源和通用默认不同的地方
type LabelTuning = Partial<Pick<ResourceLabel, 'color' | 'font'>>;

const LABEL_TUNING: ReadonlyMap<string, LabelTuning> = new Map<string, LabelTuning>([
  ['csxhjctb_hydl', WATER_LABEL],
  ['csxhjctb_hyda', WATER_LABEL],
  ['szy_hl_fs', WATER_LABEL],
  ['szy_hl_ks', WATER_LABEL],
  ['szy_hp_fs', WATER_LABEL],
  ['szy_hp_ks', WATER_LABEL],
  ['szy_sk_fs', WATER_LABEL],
  ['szy_sk_ks', WATER_LABEL]
]);

/** 代码给出的默认标注：登记的第一个字段，12 号、白色 1.5 像素描边，15 级起；没有登记字段的资源为 null */
export function codeDefaultLabel(resource: Pick<Resource, 'code' | 'geometry'>): ResourceLabel | null {
  const [first] = labelFieldsOf(resource.code);
  if (!first) {
    return null;
  }
  return {
    field: first.field,
    font: 'regular',
    size: 12,
    color: DEFAULT_COLORS[resource.geometry],
    haloColor: '#FFFFFF',
    haloWidth: 1.5,
    placement: DEFAULT_PLACEMENTS[resource.geometry],
    minzoom: DEFAULT_LABEL_MINZOOM,
    maxzoom: LABEL_ZOOM_RANGE.max,
    overlap: false,
    ...LABEL_TUNING.get(resource.code)
  };
}

/**
 * 默认标注叠加覆盖；覆盖来自偏好、会话或发布的默认，不认识的字段（登记改了）、这种几何用不了的放置方式用默认的，
 * 级别反了时最大级别跟着最小级别
 */
export function resolveLabel(
  resource: Pick<Resource, 'code' | 'geometry'>,
  defaults: ResourceLabel,
  override: LabelOverride | undefined
): ResourceLabel {
  const merged = { ...defaults, ...override };
  const field = labelFieldsOf(resource.code).some(option => option.field === merged.field)
    ? merged.field
    : defaults.field;
  const placement = PLACEMENTS_OF[resource.geometry].includes(merged.placement) ? merged.placement : defaults.placement;
  return { ...merged, field, placement, maxzoom: Math.max(merged.minzoom, merged.maxzoom) };
}

/** 标注字段的固定顺序：整理覆盖、写发布默认的文件都按它 */
export const LABEL_KEYS: readonly LabelField[] = [
  'field',
  'font',
  'size',
  'color',
  'haloColor',
  'haloWidth',
  'placement',
  'minzoom',
  'maxzoom',
  'overlap'
];

// 留下有值、keep 认可的字段
function pickLabel(label: LabelOverride, keep: (key: LabelField) => boolean): LabelOverride {
  const has = (key: LabelField) => label[key] !== undefined && keep(key);
  const { field, font, size, color, haloColor, haloWidth, placement, minzoom, maxzoom, overlap } = label;
  return {
    ...(has('field') ? { field } : {}),
    ...(has('font') ? { font } : {}),
    ...(has('size') ? { size } : {}),
    ...(has('color') ? { color } : {}),
    ...(has('haloColor') ? { haloColor } : {}),
    ...(has('haloWidth') ? { haloWidth } : {}),
    ...(has('placement') ? { placement } : {}),
    ...(has('minzoom') ? { minzoom } : {}),
    ...(has('maxzoom') ? { maxzoom } : {}),
    ...(has('overlap') ? { overlap } : {})
  };
}

/** 去掉值为 undefined 的字段 */
export function compactLabel(label: LabelOverride): LabelOverride {
  return pickLabel(label, () => true);
}

const sameLabelValue = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' ? (normalizeColor(a) ?? a) === (normalizeColor(b) ?? b) : a === b;

/** 覆盖改动后的样子：颜色规范化，和默认相同的字段不记；什么都不剩时是空对象 */
export function nextLabelOverride(
  defaults: ResourceLabel,
  current: LabelOverride | undefined,
  patch: LabelOverride
): LabelOverride {
  const merged: LabelOverride = { ...current, ...patch };
  const next = pickLabel(merged, key => !sameLabelValue(merged[key], defaults[key]));
  const { color, haloColor } = next;
  return {
    ...next,
    ...(color === undefined ? {} : { color: normalizeColor(color) ?? color }),
    ...(haloColor === undefined ? {} : { haloColor: normalizeColor(haloColor) ?? haloColor })
  };
}

/** 后端的占位值：水域线层的名称有三分之二是它（2026-11-01 探查），只过滤、不显示 */
export const LABEL_PLACEHOLDER = '-9999';

/** 标注的文字：字段的值，没有值、是占位值时为空（MapLibre 不画空文字） */
export function labelText(field: string): ExpressionSpecification {
  const value: ExpressionSpecification = ['to-string', ['coalesce', ['get', field], '']];
  return ['case', ['==', value, LABEL_PLACEHOLDER], '', value];
}

/** 固定大小点在各方向伸出锚点多远（像素，含描边） */
export interface PointExtent {
  readonly up: number;
  readonly down: number;
  readonly side: number;
}

/** 点在某一级伸出锚点多远（像素，含描边），文字让开它 */
export interface PointReachStop extends PointExtent {
  readonly zoom: number;
}

/** 点避让距离：随缩放插值的多级断点，或固定像素半径 */
export type PointReach = readonly PointReachStop[] | PointExtent;

/** 按几何筛选要素的通用表达式 */
export const LABEL_GEOMETRY_FILTERS: Readonly<Record<ResourceGeometry, ExpressionSpecification>> = {
  fill: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
  line: ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
  circle: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false]
};

/** 碰撞时上面的图层先放：从下到上是面、线、点（点 > 线 > 面） */
export const LABEL_GEOMETRY_ORDER: readonly ResourceGeometry[] = ['fill', 'line', 'circle'];

/** 推导单个标注图层所需的公共输入 */
export interface SymbolLabelTarget {
  readonly geometry: ResourceGeometry;
  readonly source: string;
  readonly sourceLayer: string;
  readonly filter: ExpressionSpecification;
  /** 资源的最小显示级别：更低的级别没有瓦片 */
  readonly minzoom: number | undefined;
  readonly label: ResourceLabel;
  /** 点资源画出的点伸出多远；不是点资源时为 null */
  readonly reach: PointReach | null;
  /** 图层的透明度，0～1 */
  readonly opacity: number;
  /** 卷帘时标注所属一侧；both 或不传时两侧都画 */
  readonly side?: 'left' | 'right' | 'both';
}

// 文字离开点的间隔（像素）
const POINT_GAP = 3;

type SymbolLayout = NonNullable<SymbolLayerSpecification['layout']>;

const literal = (value: unknown): ExpressionSpecification => ['literal', value];

// 文字放在点下面时，普惠体的字形顶上还空着约 0.125 em（2026-11-16 实测：12、16、20 号多空 1.5、2、2.5 像素），
// 往上收回，下方和上方看上去离点一样远
const GLYPH_TOP_SPACE = 0.125;

// 点的放置：偏移按字号换算成 em；随级别缩放的点用插值表达式，固定半径圆点直接给静态值
function pointLayout(placement: LabelPlacement, size: number, reach: PointReach | null): SymbolLayout {
  const em = (pixels: number) => Number(((pixels + POINT_GAP) / size).toFixed(3));
  const below = (pixels: number) => Number(((pixels + POINT_GAP) / size - GLYPH_TOP_SPACE).toFixed(3));
  if (reach !== null && !Array.isArray(reach)) {
    const extent = reach as PointExtent;
    if (placement === 'right') {
      return { 'text-anchor': 'left', 'text-offset': [em(extent.side), 0] };
    }
    if (placement === 'auto') {
      return {
        'text-variable-anchor-offset': [
          'left',
          [em(extent.side), 0],
          'right',
          [-em(extent.side), 0],
          'top',
          [0, below(extent.down)],
          'bottom',
          [0, -em(extent.up)]
        ],
        'text-justify': 'auto'
      };
    }
    return { 'text-anchor': 'top', 'text-offset': [0, below(extent.down)] };
  }
  const stops: readonly PointReachStop[] = reach ?? [];
  const byZoom = (value: (stop: PointReachStop) => unknown): ExpressionSpecification => [
    'interpolate',
    ['linear'],
    ['zoom'],
    ...stops.flatMap(stop => [stop.zoom, literal(value(stop))])
  ];
  if (placement === 'right') {
    return { 'text-anchor': 'left', 'text-offset': byZoom(stop => [em(stop.side), 0]) };
  }
  if (placement === 'auto') {
    // 先放右边，再左边、下面、上面：下方在上方之前，同点的默认放置（用户 2026-11-16）
    return {
      'text-variable-anchor-offset': byZoom(stop => [
        'left',
        [em(stop.side), 0],
        'right',
        [-em(stop.side), 0],
        'top',
        [0, below(stop.down)],
        'bottom',
        [0, -em(stop.up)]
      ]),
      'text-justify': 'auto'
    };
  }
  // 下方：resolveLabel 保证点只有自动、右侧、下方
  return { 'text-anchor': 'top', 'text-offset': byZoom(stop => [0, below(stop.down)]) };
}

// 放置方式对应的 layout；面用默认的 point 放置（每块瓦片里取不可达极点，跨瓦片的大面会重复标）
function placementLayout(target: Pick<SymbolLabelTarget, 'label' | 'geometry' | 'reach'>, size: number): SymbolLayout {
  if (target.geometry === 'circle') {
    return pointLayout(target.label.placement, size, target.reach);
  }
  if (target.geometry === 'line') {
    return target.label.placement === 'horizontal'
      ? { 'symbol-placement': 'line-center', 'text-rotation-alignment': 'viewport' }
      : { 'symbol-placement': 'line', 'symbol-spacing': 260, 'text-max-angle': 35 };
  }
  return {};
}

const guidOf: ExpressionSpecification = ['to-string', ['get', 'guid']];

/** 构建常规矢量标注图层；hidden 不为空时按 guid 滤掉正在加强标注的要素 */
export function buildSymbolLabelLayer(
  id: string,
  target: SymbolLabelTarget,
  hidden: string | null = null
): SymbolLayerSpecification {
  const { label } = target;
  const filter: ExpressionSpecification =
    hidden === null ? target.filter : ['all', target.filter, ['!=', guidOf, hidden]];
  const swipe = target.side && target.side !== 'both' ? { metadata: { [SWIPE_METADATA_KEY]: target.side } } : {};
  return {
    id,
    type: 'symbol',
    source: target.source,
    'source-layer': target.sourceLayer,
    ...labelZoomLimits(label, target.minzoom),
    ...swipe,
    filter,
    layout: {
      'text-field': labelText(label.field),
      'text-font': [...LABEL_FONTS[label.font].stack],
      'text-size': label.size,
      'text-max-width': 10,
      'text-padding': 2,
      'text-allow-overlap': label.overlap,
      ...placementLayout(target, label.size)
    },
    paint: {
      'text-color': label.color,
      'text-halo-color': label.haloColor,
      'text-halo-width': label.haloWidth,
      'text-halo-blur': label.haloWidth > 0 ? 0.5 : 0,
      'text-opacity': sdfOpacity(target.opacity)
    }
  };
}

// 加强标注：中粗、大 2 号、选中高亮的红色加白色描边，不参与避让（用户 2026-11-16）
const EMPHASIS_COLOR = '#f5222d';
const EMPHASIS_HALO = 2;
const EMPHASIS_SIZE_STEP = 2;

/** 构建查询详情正在查看要素的加强标注图层（ADR 0160） */
export function buildEmphasisLabelLayer(
  id: string,
  target: SymbolLabelTarget,
  guid: string
): SymbolLayerSpecification {
  const { label } = target;
  const size = label.size + EMPHASIS_SIZE_STEP;
  const swipe = target.side && target.side !== 'both' ? { metadata: { [SWIPE_METADATA_KEY]: target.side } } : {};
  return {
    id,
    type: 'symbol',
    source: target.source,
    'source-layer': target.sourceLayer,
    ...labelZoomLimits(label, target.minzoom),
    ...swipe,
    filter: ['all', target.filter, ['==', guidOf, guid]],
    layout: {
      'text-field': labelText(label.field),
      'text-font': [...LABEL_FONTS.semibold.stack],
      'text-size': size,
      'text-max-width': 10,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
      ...placementLayout(target, size)
    },
    paint: {
      'text-color': EMPHASIS_COLOR,
      'text-halo-color': '#FFFFFF',
      'text-halo-width': EMPHASIS_HALO,
      'text-halo-blur': 0.5
    }
  };
}
