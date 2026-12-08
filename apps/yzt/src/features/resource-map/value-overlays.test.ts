// @vitest-environment node
import {
  type ExpressionSpecification,
  featureFilter,
  type LayerSpecification,
  type SourceSpecification,
  validateStyleMin
} from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { MAP_FONT_STACKS } from '@/shared/map/map-fonts';
import { required } from '@/shared/testing/required';
import type { ResourceTreeLayer } from './api';
import { buildCatalog } from './catalog';
import { CLASS_FIELD, filterFieldsOf, registeredFieldOf } from './filter-fields';
import { pointReach } from './labels';
import { overlayFieldOf } from './legend';
import { maxHaloWidth, SHAPE_BASE_RADIUS, shapeImageId, shapeImages, shapeOffset } from './point-shapes';
import { validateCatalog } from './resource-layers';
import { OVERLAY_PARTS, type OverlayPart } from './resource-symbols';
import { BUILDING, EMERGING, GREYED, STARRED, VACANT } from './test-overlays';
import { paintValueOf } from './test-expression';
import type { ResourceLayerPart, ResourceStyleLayers, ResourceSymbol } from './symbols';
import {
  BADGE_RADIUS,
  DEFAULT_OVERLAY_OUTLINE,
  drawsTint,
  OVERLAY_COLOR,
  OVERLAY_FIELDS,
  overlayBadge,
  overlayBaseSymbol,
  overlayCodes,
  overlayCondition,
  overlayIdOfSuffix,
  overlayLayers,
  overlayMatcher,
  overlayOutline,
  overlayPartOverride,
  overlaySuffix,
  POINT_BADGE_RADIUS,
  pointBadge,
  type ValueOverlay,
  valueOverlaysOf
} from './value-overlays';

// 按 MapLibre 过滤的语义求值（地图和点选都这样求值，map.md）
function passes(condition: ExpressionSpecification, properties: Record<string, unknown>): boolean {
  return featureFilter(condition, 'filter').filter({ zoom: 0 }, { type: 3, properties });
}

function symbolOf(overlay: ValueOverlay, part: OverlayPart): ResourceSymbol | null {
  return overlayBaseSymbol('fill', overlay, part);
}

function partOf(parts: readonly ResourceLayerPart[], suffix: string): ResourceLayerPart {
  const part = parts.find(item => item.suffix === suffix);
  if (!part) {
    throw new Error(`没有后缀为 ${suffix} 的图层`);
  }
  return part;
}

describe('命中的条件', () => {
  it('属性等于登记的一个取值才命中；别的取值、没有这个属性、数字都不命中', () => {
    const condition = overlayCondition(VACANT);

    expect(passes(condition, { status: '空置' })).toBe(true);
    expect(passes(condition, { status: '在用' })).toBe(false);
    expect(passes(condition, { status: '在建' })).toBe(false);
    expect(passes(condition, {})).toBe(false);
    expect(passes(condition, { status: 0 })).toBe(false);
    expect(passes(overlayCondition({ ...VACANT, values: ['空置', '在建'] }), { status: '在建' })).toBe(true);
  });

  it('多值属性按"包含"：含其中一项就命中，分隔符两头包起来比，不会命中名称里带着它的取值', () => {
    const condition = overlayCondition({ ...VACANT, property: 'tags', values: ['优质'], separator: '/' });

    expect(passes(condition, { tags: '优质' })).toBe(true);
    expect(passes(condition, { tags: '高新/优质' })).toBe(true);
    expect(passes(condition, { tags: '非优质' })).toBe(false);
    expect(passes(condition, {})).toBe(false);
  });

  it('没有取值时恒不命中，仍是表达式', () => {
    const condition = overlayCondition({ ...VACANT, values: [] });

    expect(condition).toStrictEqual(['boolean', false]);
    expect(passes(condition, { status: '空置' })).toBe(false);
  });

  it('overlayMatcher 和图层同一个条件：单值、多值按"包含"，不命中名称里带着它的取值，没有属性、数字不命中', () => {
    const vacant = overlayMatcher(VACANT);
    const tagged = overlayMatcher({ ...VACANT, property: 'tags', values: ['优质'], separator: '/' });

    expect([{ status: '空置' }, { status: '在用' }, {}, { status: 0 }].map(vacant)).toStrictEqual([
      true,
      false,
      false,
      false
    ]);
    expect([{ tags: '优质' }, { tags: '高新/优质' }, { tags: '非优质' }, {}].map(tagged)).toStrictEqual([
      true,
      true,
      false,
      false
    ]);
  });
});

describe('默认的描边和徽标', () => {
  it('描边不写时是默认的 XL 档虚线（样式设置里是档位，不是自定义），叠加的红；徽标不写时不画（面上不画徽标），登记了才画；null 是不画', () => {
    expect(overlayOutline(VACANT)).toStrictEqual({ color: OVERLAY_COLOR, width: 'XL', dash: 'dashed' });
    expect(DEFAULT_OVERLAY_OUTLINE.width).toBe('XL');
    expect(overlayBadge({ ...VACANT, badge: undefined })).toBeNull();
    expect(symbolOf({ ...VACANT, badge: undefined }, 'badge')).toBeNull();
    expect(overlayBadge(VACANT)).toStrictEqual({ shape: 'circle', color: OVERLAY_COLOR, text: '空' });
    expect(overlayOutline({ ...VACANT, outline: null })).toBeNull();
    expect(overlayBadge({ ...VACANT, badge: null })).toBeNull();
    expect(overlayBadge(EMERGING)).toStrictEqual({ shape: 'square', color: '#0000FF' });
  });

  it('描边、徽标表示成现有的符号：面上是无填充的面和白色 1 像素描边的点，点上的徽标是右上角的小标', () => {
    expect(symbolOf(VACANT, 'outline')).toStrictEqual({
      geometry: 'fill',
      fillColor: 'rgba(0, 0, 0, 0)',
      fillStyle: 'none',
      patternColor: 'rgba(0, 0, 0, 0)',
      outlineColor: OVERLAY_COLOR,
      outlineWidth: 'XL',
      outlineDash: 'dashed'
    });
    expect(symbolOf(VACANT, 'badge')).toStrictEqual({
      geometry: 'circle',
      shape: 'circle',
      size: BADGE_RADIUS,
      fillColor: OVERLAY_COLOR,
      strokeColor: '#FFFFFF',
      strokeWidth: 1
    });
    expect(symbolOf({ ...VACANT, outline: null }, 'outline')).toBeNull();
    // 点上是右上角的小标：登记的形状和颜色，不带字；不写、null 不画
    expect(overlayBaseSymbol('circle', VACANT, 'badge')).toStrictEqual({
      geometry: 'circle',
      shape: 'circle',
      size: POINT_BADGE_RADIUS,
      fillColor: OVERLAY_COLOR,
      strokeColor: '#FFFFFF',
      strokeWidth: 1
    });
    expect(overlayBaseSymbol('circle', STARRED, 'badge')).toMatchObject({ shape: 'star', fillColor: '#F2A900' });
    expect(overlayBaseSymbol('circle', GREYED, 'badge')).toBeNull();
    expect(overlayBaseSymbol('line', VACANT, 'badge')).toBeNull();
    expect(overlayBaseSymbol('line', VACANT, 'outline')).toBeNull();
  });

  it('点的小标：同面的徽标，登记了才画，不写、null 都不画', () => {
    expect(pointBadge({ ...VACANT, badge: undefined })).toBeNull();
    expect(pointBadge(VACANT)).toStrictEqual({ shape: 'circle', color: OVERLAY_COLOR, text: '空' });
    expect(pointBadge(STARRED)).toStrictEqual({ shape: 'star', color: '#F2A900' });
    expect(pointBadge(GREYED)).toBeNull();
    expect(overlayBadge(VACANT)).toStrictEqual({ shape: 'circle', color: OVERLAY_COLOR, text: '空' });
  });

  it('覆盖里只用这个部分能调的字段，存下的别的字段不使用', () => {
    const stored = { outlineColor: '#000', fillStyle: 'solid', fillColor: '#FFF', size: 'L' } as const;

    expect(overlayPartOverride('outline', stored)).toStrictEqual({ outlineColor: '#000' });
    expect(overlayPartOverride('badge', stored)).toStrictEqual({ fillColor: '#FFF' });
    expect(overlayPartOverride('tint', stored)).toStrictEqual({ fillColor: '#FFF' });
    expect(overlayPartOverride('badge', undefined)).toBeUndefined();
  });

  it('改色只对点：M 档的圆、白色 1 像素描边，只有填充色能调；面、线、没写改色的为 null，没有默认的改色', () => {
    expect(overlayBaseSymbol('circle', GREYED, 'tint')).toStrictEqual({
      geometry: 'circle',
      shape: 'circle',
      size: 'M',
      fillColor: '#9AA0A6',
      strokeColor: '#FFFFFF',
      strokeWidth: 1
    });
    expect(OVERLAY_FIELDS.tint).toStrictEqual(['fillColor']);
    expect(symbolOf(GREYED, 'tint')).toBeNull();
    expect(overlayBaseSymbol('line', GREYED, 'tint')).toBeNull();
    expect(overlayBaseSymbol('circle', VACANT, 'tint')).toBeNull();
    // 点上不画描边
    expect(overlayBaseSymbol('circle', GREYED, 'outline')).toBeNull();
    expect(overlayBaseSymbol('circle', VACANT, 'outline')).toBeNull();

    expect(drawsTint('circle', GREYED)).toBe(true);
    expect(drawsTint('fill', GREYED)).toBe(false);
    expect(drawsTint('line', GREYED)).toBe(false);
    expect(drawsTint('circle', VACANT)).toBe(false);
  });
});

// 默认的"空置"的图层
const vacant = () => overlayLayers('fill', VACANT, symbolOf(VACANT, 'outline'), symbolOf(VACANT, 'badge'));

// M 档、白色 1 像素描边的圆点各级伸出多远（点资源的默认符号）
const REACH = pointReach([{ shape: 'circle', size: 'M', strokeWidth: 1 }]);

// 点上"重点"的图层：只有右上角的小标
const starred = () => overlayLayers('circle', STARRED, null, overlayBaseSymbol('circle', STARRED, 'badge'), REACH);

// 点的小标的图层（点的叠加项只有这一个图层）
function badgePart(layers: ResourceStyleLayers) {
  const part = required(layers.parts[0], '小标的图层');
  if (part.type !== 'symbol') {
    throw new Error('小标不是 symbol 图层');
  }
  return part;
}

describe('叠加项的图层', () => {
  it('从下到上是白色衬底、描边、徽标，过滤都是命中的条件；图片是徽标的形状，和点资源用同一个对象', () => {
    const { parts, images } = vacant();

    expect(parts.map(part => [part.suffix, part.type])).toStrictEqual([
      ['overlay-vacant-casing', 'line'],
      ['overlay-vacant', 'line'],
      ['overlay-vacant-badge', 'symbol']
    ]);
    expect(parts.every(part => JSON.stringify(part.filter) === JSON.stringify(overlayCondition(VACANT)))).toBe(true);
    expect(images).toStrictEqual(shapeImages(['circle']));
    expect(images[shapeImageId('circle')]).toBe(shapeImages(['circle'])[shapeImageId('circle')]);
  });

  it('衬底比描边宽 2 像素，两层同一条中线、都往图斑里收；虚线是常量，实线不设线型（ADR 0046）', () => {
    const { parts } = vacant();

    expect(partOf(parts, 'overlay-vacant-casing').paint).toStrictEqual({
      'line-color': '#FFFFFF',
      'line-width': 4.4,
      'line-offset': 2.2
    });
    expect(partOf(parts, 'overlay-vacant').paint).toStrictEqual({
      'line-color': OVERLAY_COLOR,
      'line-width': 2.4,
      'line-offset': 2.2,
      'line-dasharray': [3, 2]
    });

    const solid = overlayLayers('fill', EMERGING, symbolOf(EMERGING, 'outline'), null);
    expect(solid.parts.map(part => part.suffix)).toStrictEqual(['overlay-emerging-casing', 'overlay-emerging']);
    expect(partOf(solid.parts, 'overlay-emerging').paint).toStrictEqual({
      'line-color': '#FF0000',
      'line-width': 1,
      'line-offset': 1.5
    });
    expect(solid.images).toStrictEqual({});
  });

  it('登记了不衬白线时只有描边一层，贴着图斑边往里收半个线宽；没登记徽标时没有徽标层', () => {
    const { parts, images } = overlayLayers('fill', BUILDING, symbolOf(BUILDING, 'outline'), symbolOf(BUILDING, 'badge'));

    expect(parts.map(part => part.suffix)).toStrictEqual(['overlay-building']);
    // S 档 0.6 像素，点划线
    expect(partOf(parts, 'overlay-building').paint).toStrictEqual({
      'line-color': '#0000FF',
      'line-width': 0.6,
      'line-offset': 0.3,
      'line-dasharray': [4, 2, 1, 2]
    });
    expect(images).toStrictEqual({});
  });

  it('无描边（宽度 0）时没有衬底和描边，只有徽标', () => {
    const zero = { ...VACANT, outline: { ...DEFAULT_OVERLAY_OUTLINE, width: 0 } };
    const outline = overlayBaseSymbol('fill', zero, 'outline');
    const { parts } = overlayLayers('fill', VACANT, outline, symbolOf(VACANT, 'badge'));

    expect(parts.map(part => part.suffix)).toStrictEqual(['overlay-vacant-badge']);
  });

  it('徽标不随级别缩放、不参与碰撞（不挤掉标注），写了 icon-offset；字用普惠体中粗，不写字形地址', () => {
    const badge = partOf(vacant().parts, 'overlay-vacant-badge');
    if (badge.type !== 'symbol') {
      throw new Error('徽标不是 symbol 图层');
    }

    expect(badge.layout).toStrictEqual({
      'icon-image': shapeImageId('circle'),
      'icon-size': 2,
      'icon-offset': ['literal', [0, 0]],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'text-field': '空',
      'text-font': [...MAP_FONT_STACKS.semibold],
      'text-size': 10,
      'text-allow-overlap': true,
      'text-ignore-placement': true
    });
    expect(badge.paint).toStrictEqual({
      'icon-color': OVERLAY_COLOR,
      'icon-halo-color': '#FFFFFF',
      'icon-halo-width': 1,
      'text-color': '#FFFFFF'
    });
    // 描边留在距离场的范围里，不露出图片的方框（ADR 0159 第 2 节）
    expect(Number(badge.paint['icon-halo-width'])).toBeLessThanOrEqual(maxHaloWidth(2));
  });

  it('没有字的徽标没有文字的属性；线不叠加，点没有小标时为空', () => {
    const { parts } = overlayLayers('fill', EMERGING, null, symbolOf(EMERGING, 'badge'));
    const [badge] = parts;

    expect(badge?.type === 'symbol' && Object.keys(badge.layout).some(key => key.startsWith('text-'))).toBe(false);
    expect(badge?.type === 'symbol' && Object.keys(badge.paint).some(key => key.startsWith('text-'))).toBe(false);
    expect(overlayLayers('circle', GREYED, null, null, REACH)).toStrictEqual({ parts: [], images: {} });
    expect(overlayLayers('line', VACANT, null, null)).toStrictEqual({ parts: [], images: {} });
  });

  it('点的小标：矢量数据源上一个 symbol 图层，过滤是命中条件；五角星、白色 1 像素描边、不写字、不参与碰撞', () => {
    const layers = starred();
    const { parts, images } = layers;
    const part = badgePart(layers);

    expect(parts).toHaveLength(1);
    expect(part.suffix).toBe('overlay-starred-badge');
    expect(overlayIdOfSuffix(part.suffix ?? '')).toBe('starred');
    expect(part.filter).toStrictEqual(overlayCondition(STARRED));
    expect(part.layout).toMatchObject({
      'icon-image': shapeImageId('star'),
      'icon-size': POINT_BADGE_RADIUS / SHAPE_BASE_RADIUS,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    });
    expect(Object.keys(part.layout).some(key => key.startsWith('text-'))).toBe(false);
    expect(part.paint).toStrictEqual({ 'icon-color': '#F2A900', 'icon-halo-color': '#FFFFFF', 'icon-halo-width': 1 });
    expect(images).toStrictEqual(shapeImages(['star']));
    expect(images[shapeImageId('star')]).toBe(shapeImages(['star'])[shapeImageId('star')]);
    const layer: LayerSpecification = {
      id: 'badge',
      type: 'symbol',
      source: 'points',
      layout: part.layout,
      paint: part.paint,
      filter: required(part.filter, '小标的过滤')
    };
    const points: SourceSpecification = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
    expect(validateStyleMin({ version: 8, sources: { points }, layers: [layer] })).toStrictEqual([]);
  });

  it('小标在点的右上角：icon-offset 按级别插值，乘 icon-size 是点伸出的 [side, -up]；定位针加上针的偏移', () => {
    const offsetAt = (layers: ResourceStyleLayers, zoom: number) =>
      paintValueOf('symbol', 'icon-offset', badgePart(layers).layout['icon-offset'], {}, zoom);

    // M 档白色 1 像素描边的圆：6、12、16 级伸出 3、5、7 像素，icon-size 1.25
    expect([6, 12, 14, 16].map(zoom => offsetAt(starred(), zoom))).toStrictEqual([
      [2.4, -2.4],
      [4, -4],
      [4.8, -4.8],
      [5.6, -5.6]
    ]);
    const pin: ValueOverlay = { ...STARRED, badge: { shape: 'pin', color: '#F2A900' } };
    const [x, y] = shapeOffset('pin');
    const pinLayers = overlayLayers('circle', pin, null, overlayBaseSymbol('circle', pin, 'badge'), REACH);
    expect(offsetAt(pinLayers, 12)).toStrictEqual([x + 4, expect.closeTo(y - 4, 3)]);
    // 没有给出点伸出多远时在点的位置上（只有测试这样调）
    const flat = overlayLayers('circle', STARRED, null, overlayBaseSymbol('circle', STARRED, 'badge'));
    expect(badgePart(flat).layout['icon-offset']).toStrictEqual(['literal', [0, 0]]);
  });

  it('图层后缀能反查叠加项；资源自己的图层后缀不是叠加项', () => {
    for (const piece of ['outline', 'casing', 'badge'] as const) {
      expect(overlayIdOfSuffix(overlaySuffix('vacant', piece))).toBe('vacant');
    }
    for (const suffix of ['outline', 'pattern', 'dashed', 'outline-dash-dot', 'overlay-', 'overlay-vacant-x']) {
      expect(overlayIdOfSuffix(suffix)).toBeNull();
    }
  });
});

// 登记了叠加项的资源在目录里的几何：登记时加在这里，按它校验图层、检查每一项画不画得出东西
const OVERLAY_GEO_TYPES: Readonly<Record<string, ResourceTreeLayer['geoType']>> = {
  csxhjctb_cya: 'Polygon',
  spec_cya_sqsy: 'Polygon',
  spec_cya_wxbh: 'Polygon',
  spec_cya_wxxw: 'Polygon'
};

const GEO_CATALOG = buildCatalog([
  {
    code: null,
    name: '登记了叠加项的资源',
    children: Object.entries(OVERLAY_GEO_TYPES).map(([code, geoType]) => ({
      code,
      name: code,
      geoType,
      yearList: [2026]
    }))
  }
]);

const geometryOf = (code: string) => required(GEO_CATALOG.resources.get(code), `${code} 的几何`).geometry;

describe('登记的叠加项', () => {
  const registered = overlayCodes().map(code => [code, valueOverlaysOf(code)] as const);

  it('登记了叠加项的资源都写了几何，表里没有多余的', () => {
    expect(Object.keys(OVERLAY_GEO_TYPES).toSorted()).toStrictEqual(overlayCodes().toSorted());
  });

  it('每一项在资源的几何上画得出东西，不写用不上的部分：改色只对点，点上不画描边，点的小标不写字、一个点资源最多一项', () => {
    const problems = registered.flatMap(([code, overlays]) => {
      const geometry = geometryOf(code);
      const badged = overlays.filter(
        overlay => geometry === 'circle' && overlayBaseSymbol(geometry, overlay, 'badge') !== null
      );
      return [
        ...overlays.flatMap(overlay => [
          ...(OVERLAY_PARTS.every(part => overlayBaseSymbol(geometry, overlay, part) === null)
            ? [`${code} ${overlay.id}：什么也不画`]
            : []),
          ...(overlay.tint !== undefined && geometry !== 'circle' ? [`${code} ${overlay.id}：改色只对点`] : []),
          ...(geometry === 'circle' && overlay.outline ? [`${code} ${overlay.id}：点上不画描边`] : []),
          ...(geometry === 'circle' && overlay.badge?.text !== undefined ? [`${code} ${overlay.id}：点的小标不写字`] : [])
        ]),
        ...(badged.length > 1 ? [`${code}：${badged.map(({ id }) => id).join('、')} 的小标都在右上角，会叠在一起`] : [])
      ];
    });

    expect(problems).toStrictEqual([]);
  });

  it('id 是小写字母开头的小写字母和数字（覆盖的键、图层 ID 的一段），同一资源里不重复；名称不重复', () => {
    const problems = registered.flatMap(([code, overlays]) => {
      const ids = overlays.map(overlay => overlay.id);
      const labels = overlays.map(overlay => overlay.label);
      return [
        ...ids.filter(id => !/^[a-z][a-z0-9]*$/.test(id)).map(id => `${code}：id ${id} 不合规`),
        ...(new Set(ids).size === ids.length ? [] : [`${code}：id 重复`]),
        ...(new Set(labels).size === labels.length ? [] : [`${code}：名称重复`])
      ];
    });

    expect(problems).toStrictEqual([]);
  });

  it('取值不为空、不重复；同一属性上的几项取值不重复（只比较整个取值）', () => {
    const problems = registered.flatMap(([code, overlays]) => {
      const seen = new Map<string, string>();
      return overlays.flatMap(({ id, property, values }) => {
        const own = values.length === 0 ? [`${code} ${id}：没有取值`] : [];
        const repeated = new Set(values).size === values.length ? [] : [`${code} ${id}：取值重复`];
        const overlapped = values.flatMap(value => {
          const key = `${property}=${value}`;
          const other = seen.get(key);
          seen.set(key, id);
          return other === undefined ? [] : [`${code} ${id}：${key} 和 ${other} 重叠`];
        });
        return [...own, ...repeated, ...overlapped];
      });
    });

    expect(problems).toStrictEqual([]);
  });

  it('叠加项的图层和资源的图层一起通过 MapLibre 的校验（按资源的几何），登记了专题的资源每个专题都是', () => {
    expect(validateCatalog(GEO_CATALOG, 'http://localhost/tiles/')).toStrictEqual(new Map());
  });

  it('属性登记了过滤字段时，取值都在过滤字段的取值里（图例按它淡显叠加项，叫法和取值一致）', () => {
    const problems = registered.flatMap(([code, overlays]) =>
      overlays.flatMap(({ id, property, values }) => {
        const fieldId = overlayFieldOf(code, property);
        const field = filterFieldsOf(code).find(item => item.id === fieldId);
        if (!field) {
          return [];
        }
        const keys = new Set(field.values.map(value => value.key));
        return values.filter(value => !keys.has(value)).map(value => `${code} ${id}：${value} 不在过滤字段里`);
      })
    );

    expect(problems).toStrictEqual([]);
  });

  it('产业面的利用状态按配色 PDF 画三种轮廓：在用实线、在建点划线、空置虚线，不衬白线、不画徽标', () => {
    const looks = valueOverlaysOf('csxhjctb_cya').map(overlay => ({
      label: overlay.label,
      values: overlay.values,
      outline: overlayOutline(overlay),
      casing: overlay.casing,
      badge: overlayBadge(overlay)
    }));

    expect(looks).toStrictEqual([
      {
        label: '在用',
        values: ['在用'],
        outline: { color: '#D4859B', width: 'S', dash: 'solid' },
        casing: false,
        badge: null
      },
      {
        label: '在建',
        values: ['在建'],
        outline: { color: '#5A8AC2', width: 'S', dash: 'dashDot' },
        casing: false,
        badge: null
      },
      {
        label: '空置',
        values: ['空置'],
        outline: { color: '#949BA4', width: 'M', dash: 'dashed' },
        casing: false,
        badge: null
      }
    ]);
    expect(valueOverlaysOf('csxhjctb_cyp')).toStrictEqual([]);
  });

  it('属性登记了过滤字段时，分隔符和过滤字段一样（同一个属性按同样的"包含"匹配；分类字段是整值）', () => {
    const problems = registered.flatMap(([code, overlays]) =>
      overlays.flatMap(({ id, property, separator }) => {
        const fieldId = overlayFieldOf(code, property);
        if (fieldId === null) {
          return [];
        }
        const expected = fieldId === CLASS_FIELD ? undefined : registeredFieldOf(code, fieldId)?.separator;
        return separator === expected ? [] : [`${code} ${id}：分隔符 ${separator} 和过滤字段的 ${expected} 不同`];
      })
    );

    expect(problems).toStrictEqual([]);
  });
});
