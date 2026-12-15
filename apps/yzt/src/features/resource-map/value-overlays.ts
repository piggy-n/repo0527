import { type ExpressionSpecification, featureFilter } from '@maplibre/maplibre-gl-style-spec';
import { MAP_FONT_STACKS } from '@/shared/map/map-fonts';
import type { ResourceGeometry } from '@/shared/resource-catalog/catalog';
import { ENTERPRISE_ABNORMAL } from './class-dictionaries';
import type { PointReachStop } from './labels';
import { containsCondition, matchExpression } from './match-expression';
import {
  maxHaloWidth,
  type PointMark,
  type PointShape,
  SHAPE_BASE_RADIUS,
  shapeImageId,
  shapeImages,
  shapeOffset
} from './point-shapes';
import type { OverlayPart } from './resource-symbols';
import {
  LINE_DASHES,
  type LineDash,
  outlinePixels,
  type ResourceLayerPart,
  type ResourceStyleLayers,
  type ResourceSymbol,
  type SymbolField,
  type SymbolOverride,
  type SymbolSize
} from './symbols';

// 叠加项：按另一个字段的取值，在资源本来的符号上叠加：面上叠一条描边（如产业面的利用状态），可选地加一个徽标，填充照旧按当前的配色，
// 命中的要素另外画；点上改色（命中的点只换填充）和右上角的小标；线不画。按 code 登记，一个资源一行。
// 面的徽标、点的小标都要登记才画；点的小标画在资源的矢量数据源上，跟着点走。
// 这里不导入样式登记表、过滤字段，它们都能导入这里，不形成导入环；条件和过滤共用 match-expression.ts 的写法

/** 叠加的描边：画在图斑里面，下面衬一条白色实线，压在同色的填充上也看得见 */
export interface OverlayOutline {
  readonly color: string;
  readonly width: SymbolSize;
  readonly dash: LineDash;
}

/** 叠加的徽标：放在面里（每块瓦片里的不可达极点），大小不随级别变 */
export interface OverlayBadge {
  readonly shape: PointShape;
  readonly color: string;
  /** 徽标中间的一个字，白色普惠体中粗；没有时只有形状 */
  readonly text?: string;
}

/** 点的改色：命中的点只把填充换成这个颜色 */
export interface OverlayTint {
  readonly color: string;
}

/** 一个叠加项 */
export interface ValueOverlay {
  /** 覆盖里的键，也是图层 ID 的一段：小写字母开头，只有小写字母和数字；登记后不改名、不复用 */
  readonly id: string;
  /** 图例、样式设置里的名称 */
  readonly label: string;
  /** 瓦片里的属性 */
  readonly property: string;
  /** 命中的取值（探查确认过的），等于其中一个就叠加 */
  readonly values: readonly string[];
  /** 多值属性的分隔符：含其中一项就叠加，同过滤的多值字段 */
  readonly separator?: string;
  /** 描边；不写是默认的描边（OVERLAY_COLOR 的 XL 档虚线），null 不画 */
  readonly outline?: OverlayOutline | null;
  /** 描边下面衬白色实线；不写时衬，false 不衬（产业面的状态轮廓） */
  readonly casing?: boolean;
  /** 面：徽标；点：右上角的小标，不写字。不写、null 都不画（面上不画徽标，用户 2026-12-06） */
  readonly badge?: OverlayBadge | null;
  /** 改色（只对点）：命中的点的填充换成这个颜色；不写不改色（和描边、徽标不同，没有默认的改色） */
  readonly tint?: OverlayTint;
}

/** 按资源给出叠加项；推导函数用它作默认参数，测试注入自己的登记 */
export type ValueOverlaysOf = (code: string) => readonly ValueOverlay[];

/**
 * 叠加的默认颜色：偏冷的深红。选中高亮是 #F5222D，工业空间的填充是配色板第一色 #D9433F，都是红色；
 * 这个红比它们深、偏紫，CIELAB 里和两者相差约 28、20，压在红色的填充上、和选中的红线放在一起都分得开
 */
export const OVERLAY_COLOR = '#D6004A';

/** 默认的描边：XL 档（2.4 像素）虚线；用档位，样式设置里选中的是 XL，不显示成自定义 */
export const DEFAULT_OVERLAY_OUTLINE: OverlayOutline = { color: OVERLAY_COLOR, width: 'XL', dash: 'dashed' };

// 按 code 登记：同一个属性的取值不重叠，免得几条描边叠在同一处；多值属性上取值不同的几项也会命中同一个要素，只登记一项。
// 产业面的利用状态按《产业空间与单体建筑配色》画三种轮廓，不改填充、不衬白线、不画徽标（用户 2026-12-06）；
// 线宽 PDF 是 0.5、0.6、0.7pt，先按 S、S、M 档。180 实测利用状态在用 873、在建 25、空置 37；产业点不标
const INDUSTRY_STATUS: readonly ValueOverlay[] = [
  {
    id: 'inuse',
    label: '在用',
    property: 'status',
    values: ['在用'],
    outline: { color: '#D4859B', width: 'S', dash: 'solid' },
    casing: false
  },
  {
    id: 'construction',
    label: '在建',
    property: 'status',
    values: ['在建'],
    outline: { color: '#5A8AC2', width: 'S', dash: 'dashDot' },
    casing: false
  },
  {
    id: 'vacant',
    label: '空置',
    property: 'status',
    values: ['空置'],
    outline: { color: '#949BA4', width: 'M', dash: 'dashed' },
    casing: false
  }
];

// 企业点：登记状态异常的只把填充换成中灰，形状、大小、描边不变（Demo 时用户 2026-12-01 按推荐定）；优质企业的小标先不做
const ENTERPRISE_STATUS: readonly ValueOverlay[] = [
  {
    id: 'abnormal',
    label: '异常',
    property: 'djzt',
    values: ENTERPRISE_ABNORMAL,
    outline: null,
    badge: null,
    tint: { color: '#9AA0A6' }
  }
];

const VALUE_OVERLAYS = new Map<string, readonly ValueOverlay[]>([
  ['csxhjctb_cya', INDUSTRY_STATUS],
  ['spec_cya', INDUSTRY_STATUS],
  ['spec_sel_sq', ENTERPRISE_STATUS],
  ['spec_sel_wx', ENTERPRISE_STATUS]
]);

const NONE: readonly ValueOverlay[] = [];

/** 资源登记的叠加项，按图例上的先后；没登记的为空 */
export function valueOverlaysOf(code: string): readonly ValueOverlay[] {
  return VALUE_OVERLAYS.get(code) ?? NONE;
}

/** 登记了叠加项的资源（检查登记用） */
export function overlayCodes(): readonly string[] {
  return [...VALUE_OVERLAYS.keys()];
}

/** 叠加项的描边：不写时是默认的，null 是不画 */
export function overlayOutline(overlay: ValueOverlay): OverlayOutline | null {
  return overlay.outline === undefined ? DEFAULT_OVERLAY_OUTLINE : overlay.outline;
}

/** 叠加项的徽标：登记了才画 */
export function overlayBadge(overlay: ValueOverlay): OverlayBadge | null {
  return overlay.badge ?? null;
}

/** 描边下面衬不衬白线：不写时衬 */
export function overlayCasing(overlay: ValueOverlay): boolean {
  return overlay.casing ?? true;
}

/** 三个部分能调的字段：描边是面的描边方式、颜色、宽度，徽标（带字时形状固定，免得字放歪）、改色只有颜色 */
export const OVERLAY_FIELDS: Readonly<Record<OverlayPart, readonly SymbolField[]>> = {
  outline: ['outlineDash', 'outlineColor', 'outlineWidth'],
  badge: ['fillColor'],
  tint: ['fillColor']
};

/** 覆盖里这个部分能调的字段：存下的别的字段原样留着，推导时不使用 */
export function overlayPartOverride(
  part: OverlayPart,
  override: SymbolOverride | undefined
): SymbolOverride | undefined {
  if (!override) {
    return undefined;
  }
  const fields: readonly string[] = OVERLAY_FIELDS[part];
  return Object.fromEntries(Object.entries(override).filter(([field]) => fields.includes(field)));
}

/** 徽标的半径（像素），直径 16，不随级别变 */
export const BADGE_RADIUS = 8;

/** 徽标上的字号（像素） */
export const BADGE_TEXT_SIZE = 10;

/** 点的小标的半径（像素），不随级别变 */
export const POINT_BADGE_RADIUS = 5;

// 描边下面的衬底比描边宽 2 像素，两边各露出 1 像素白边；虚线的空隙也露出白色
const CASING_EXTRA = 2;

/** 描边下面衬底的颜色 */
export const OVERLAY_CASING_COLOR = '#FFFFFF';

// 徽标上字的颜色
const OVERLAY_TEXT_COLOR = '#FFFFFF';
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/** 命中的条件：和过滤的登记字段一样按属性的取值匹配，多值属性按"包含" */
export function overlayCondition({ property, values, separator }: ValueOverlay): ExpressionSpecification {
  const input: ExpressionSpecification = ['get', property];
  const cases = values.map(value => [value, true] as const);
  const condition =
    separator === undefined
      ? matchExpression<boolean>(input, cases, false)
      : containsCondition(input, separator, cases, false);
  return typeof condition === 'boolean' ? ['boolean', condition] : condition;
}

/** 这个叠加项在这种几何上改不改色：只对点、登记了改色时（覆盖改不出"不改色"，只能换颜色） */
export function drawsTint(geometry: ResourceGeometry, overlay: ValueOverlay): boolean {
  return geometry === 'circle' && overlay.tint !== undefined;
}

/** 要素命不命中这个叠加项：和图层同一个条件，按 style-spec 求值（地图以外一律这样，map.md）；打印的图例认改色的点用 */
export function overlayMatcher(overlay: ValueOverlay): (properties: Readonly<Record<string, unknown>>) => boolean {
  const compiled = featureFilter(overlayCondition(overlay), 'filter');
  return properties => compiled.filter({ zoom: 0 }, { type: 1, properties: { ...properties } });
}

/**
 * 一个部分的代码默认符号，编辑、覆盖和预览都按现有的符号走：描边是无填充的面，只有描边的三个字段有用；
 * 徽标是点，只有填充色有用，白色 1 像素描边；改色是点（M 档的圆、白色 1 像素描边，同点的默认样子），只有填充色有用。
 * 面上是描边和徽标，点上是改色和右上角的小标（徽标这个部分，半径 POINT_BADGE_RADIUS）；别的几何、不画的部分为 null
 */
export function overlayBaseSymbol(
  geometry: ResourceGeometry,
  overlay: ValueOverlay,
  part: OverlayPart
): ResourceSymbol | null {
  if (part === 'tint') {
    const tint = drawsTint(geometry, overlay) ? overlay.tint : undefined;
    return tint
      ? {
          geometry: 'circle',
          shape: 'circle',
          size: 'M',
          fillColor: tint.color,
          strokeColor: '#FFFFFF',
          strokeWidth: 1
        }
      : null;
  }
  if (geometry === 'circle' && part === 'badge') {
    // 点的小标同面的徽标；登记的字不画（小标太小，登记检查不许写）
    const badge = overlayBadge(overlay);
    return (
      badge && {
        geometry: 'circle',
        shape: badge.shape,
        size: POINT_BADGE_RADIUS,
        fillColor: badge.color,
        strokeColor: '#FFFFFF',
        strokeWidth: 1
      }
    );
  }
  if (geometry !== 'fill') {
    return null;
  }
  if (part === 'outline') {
    const outline = overlayOutline(overlay);
    return (
      outline && {
        geometry: 'fill',
        fillColor: TRANSPARENT,
        fillStyle: 'none',
        patternColor: TRANSPARENT,
        outlineColor: outline.color,
        outlineWidth: outline.width,
        outlineDash: outline.dash
      }
    );
  }
  const badge = overlayBadge(overlay);
  return (
    badge && {
      geometry: 'circle',
      shape: badge.shape,
      size: BADGE_RADIUS,
      fillColor: badge.color,
      strokeColor: '#FFFFFF',
      strokeWidth: 1
    }
  );
}

/** 叠加项图层的后缀：描边、它下面的衬底、徽标；接在资源的图层 ID 后面 */
export function overlaySuffix(id: string, piece: 'outline' | 'casing' | 'badge'): `overlay-${string}` {
  return piece === 'outline' ? `overlay-${id}` : `overlay-${id}-${piece}`;
}

const OVERLAY_SUFFIX = /^overlay-([a-z][a-z0-9]*)(?:-casing|-badge)?$/;

/** 图层后缀是哪个叠加项的；不是叠加项的图层为 null */
export function overlayIdOfSuffix(suffix: string): string | null {
  return OVERLAY_SUFFIX.exec(suffix)?.[1] ?? null;
}

const NO_LAYERS: ResourceStyleLayers = { parts: [], images: {} };

const POINT_BADGE_ICON_SIZE = POINT_BADGE_RADIUS / SHAPE_BASE_RADIUS;

// 小标白边的宽度：留在距离场的范围里
function pointBadgeHalo(strokeWidth: number): number {
  return Number(Math.min(strokeWidth, maxHaloWidth(POINT_BADGE_ICON_SIZE)).toFixed(2));
}

/**
 * 点的小标在这一级画出的样子，点选按它算距离：形状、icon-size 和白边同小标图层，锚点在点伸出的 [side, -up]；
 * 这个部分不画时为 null
 */
export function pointBadgeMark(
  badge: ResourceSymbol | null,
  { side, up }: Pick<PointReachStop, 'side' | 'up'>
): PointMark | null {
  if (badge?.geometry !== 'circle') {
    return null;
  }
  const strokeWidth = pointBadgeHalo(badge.strokeWidth);
  return { shape: badge.shape, iconSize: POINT_BADGE_ICON_SIZE, strokeWidth, offset: [side, -up] };
}

// 点的小标：矢量数据源上一个 symbol 图层，过滤是命中的条件，中心在画出的点伸出的 [side, -up]（pointReach，同标注让开点）。
// 用按级别插值的 icon-offset，不用 icon-translate（倾斜时压到点上），理由和实测见 resource-registry.md 的"点的小标"
function pointBadgeLayers(
  overlay: ValueOverlay,
  badge: ResourceSymbol | null,
  reach: readonly PointReachStop[]
): ResourceStyleLayers {
  if (badge?.geometry !== 'circle') {
    return NO_LAYERS;
  }
  const iconSize = POINT_BADGE_ICON_SIZE;
  const [x, y] = shapeOffset(badge.shape);
  // icon-offset 的单位是图片像素，乘 icon-size 才是屏幕像素
  const at = ({ side, up }: PointReachStop): ExpressionSpecification => [
    'literal',
    [Number((x + side / iconSize).toFixed(3)), Number((y - up / iconSize).toFixed(3))]
  ];
  const offset: ExpressionSpecification =
    reach.length === 0
      ? ['literal', [x, y]]
      : ['interpolate', ['linear'], ['zoom'], ...reach.flatMap(stop => [stop.zoom, at(stop)])];
  const part: ResourceLayerPart = {
    suffix: overlaySuffix(overlay.id, 'badge'),
    type: 'symbol',
    layout: {
      'icon-image': shapeImageId(badge.shape),
      'icon-size': iconSize,
      'icon-offset': offset,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    },
    paint: {
      'icon-color': badge.fillColor,
      'icon-halo-color': badge.strokeWidth === 0 ? TRANSPARENT : badge.strokeColor,
      'icon-halo-width': pointBadgeHalo(badge.strokeWidth)
    },
    filter: overlayCondition(overlay)
  };
  return { parts: [part], images: shapeImages([badge.shape]) };
}

/**
 * 叠加项的图层（从下到上），接在资源自己的图层后面，过滤是命中的条件：
 * 描边宽度大于 0 时是白色实线的衬底（登记了 casing: false 时没有）和描边，都内收（MVT 的外环顺时针，正偏移朝内），
 * 不压到相邻的图斑，线型是常量、实线不设（ADR 0046）；登记了徽标时是一个 symbol 图层，SDF 形状（ADR 0159）和字都
 * 不参与碰撞，不挤掉标注，和资源的标注同在不可达极点时会叠在一起（标注打开时上移还没做）。点只有右上角的小标
 * （pointBadgeLayers，按 reach 让开画出的点），改色在点图层的 icon-color 里（symbols.ts 的 tintedColor），不加图层；线为空
 */
export function overlayLayers(
  geometry: ResourceGeometry,
  overlay: ValueOverlay,
  outline: ResourceSymbol | null,
  badge: ResourceSymbol | null,
  reach: readonly PointReachStop[] = []
): ResourceStyleLayers {
  if (geometry === 'circle') {
    return pointBadgeLayers(overlay, badge, reach);
  }
  if (geometry !== 'fill') {
    return NO_LAYERS;
  }
  const filter = overlayCondition(overlay);
  const parts: ResourceLayerPart[] = [];
  const width = outline?.geometry === 'fill' ? outlinePixels(outline) : 0;
  if (outline?.geometry === 'fill' && width > 0) {
    const cased = overlayCasing(overlay);
    const casing = width + CASING_EXTRA;
    // 描边和衬底同一条中线：衬底从图斑边上往里画满 casing，描边居中，两边各露出 1 像素；不衬时描边贴着图斑边往里画
    const offset = (cased ? casing : width) / 2;
    const { dasharray } = LINE_DASHES[outline.outlineDash];
    if (cased) {
      parts.push({
        suffix: overlaySuffix(overlay.id, 'casing'),
        type: 'line',
        layout: {},
        paint: { 'line-color': OVERLAY_CASING_COLOR, 'line-width': casing, 'line-offset': offset },
        filter
      });
    }
    parts.push({
      suffix: overlaySuffix(overlay.id, 'outline'),
      type: 'line',
      layout: {},
      paint: {
        'line-color': outline.outlineColor,
        'line-width': width,
        'line-offset': offset,
        ...(dasharray ? { 'line-dasharray': [...dasharray] } : {})
      },
      filter
    });
  }
  if (badge?.geometry !== 'circle') {
    return { parts, images: {} };
  }
  const text = overlayBadge(overlay)?.text;
  const iconSize = BADGE_RADIUS / SHAPE_BASE_RADIUS;
  parts.push({
    suffix: overlaySuffix(overlay.id, 'badge'),
    type: 'symbol',
    layout: {
      'icon-image': shapeImageId(badge.shape),
      'icon-size': iconSize,
      // 写上 icon-offset：倾斜时同点的图标不按透视缩小（ADR 0159 第 2 节）
      'icon-offset': ['literal', [...shapeOffset(badge.shape)]],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      ...(text === undefined
        ? {}
        : {
            'text-field': text,
            'text-font': [...MAP_FONT_STACKS.semibold],
            'text-size': BADGE_TEXT_SIZE,
            'text-allow-overlap': true,
            'text-ignore-placement': true
          })
    },
    paint: {
      'icon-color': badge.fillColor,
      'icon-halo-color': badge.strokeWidth === 0 ? TRANSPARENT : badge.strokeColor,
      'icon-halo-width': Number(Math.min(badge.strokeWidth, maxHaloWidth(iconSize)).toFixed(2)),
      ...(text === undefined ? {} : { 'text-color': OVERLAY_TEXT_COLOR })
    },
    filter
  });
  return { parts, images: shapeImages([badge.shape]) };
}
