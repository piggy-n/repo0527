// @vitest-environment node
import { type ExpressionSpecification, featureFilter } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { MAP_FONT_STACKS } from '@/shared/map/map-fonts';
import { buildCatalog } from './catalog';
import { filterFieldsOf } from './filter-fields';
import { overlayFieldOf } from './legend';
import { maxHaloWidth, shapeImageId, shapeImages } from './point-shapes';
import { validateCatalog } from './resource-layers';
import { BUILDING, EMERGING, VACANT } from './test-overlays';
import type { ResourceLayerPart, ResourceSymbol } from './symbols';
import {
  BADGE_RADIUS,
  DEFAULT_OVERLAY_OUTLINE,
  OVERLAY_COLOR,
  overlayBadge,
  overlayBaseSymbol,
  overlayCodes,
  overlayCondition,
  overlayIdOfSuffix,
  overlayLayers,
  overlayOutline,
  overlayPartOverride,
  overlaySuffix,
  type ValueOverlay,
  valueOverlaysOf
} from './value-overlays';

// 按 MapLibre 过滤的语义求值（地图和点选都这样求值，map.md）
function passes(condition: ExpressionSpecification, properties: Record<string, unknown>): boolean {
  return featureFilter(condition, 'filter').filter({ zoom: 0 }, { type: 3, properties });
}

function symbolOf(overlay: ValueOverlay, part: 'outline' | 'badge'): ResourceSymbol | null {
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

  it('两个部分表示成现有的符号：描边是无填充的面，徽标是白色 1 像素描边的点；只叠在面上', () => {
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
    expect(overlayBaseSymbol('circle', VACANT, 'badge')).toBeNull();
    expect(overlayBaseSymbol('line', VACANT, 'outline')).toBeNull();
  });

  it('覆盖里只用这个部分能调的字段，存下的别的字段不使用', () => {
    const stored = { outlineColor: '#000', fillStyle: 'solid', fillColor: '#FFF' } as const;

    expect(overlayPartOverride('outline', stored)).toStrictEqual({ outlineColor: '#000' });
    expect(overlayPartOverride('badge', stored)).toStrictEqual({ fillColor: '#FFF' });
    expect(overlayPartOverride('badge', undefined)).toBeUndefined();
  });
});

// 默认的"空置"的图层
const vacant = () => overlayLayers('fill', VACANT, symbolOf(VACANT, 'outline'), symbolOf(VACANT, 'badge'));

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

  it('没有字的徽标没有文字的属性；点、线不叠加', () => {
    const { parts } = overlayLayers('fill', EMERGING, null, symbolOf(EMERGING, 'badge'));
    const [badge] = parts;

    expect(badge?.type === 'symbol' && Object.keys(badge.layout).some(key => key.startsWith('text-'))).toBe(false);
    expect(badge?.type === 'symbol' && Object.keys(badge.paint).some(key => key.startsWith('text-'))).toBe(false);
    expect(overlayLayers('circle', VACANT, null, null)).toStrictEqual({ parts: [], images: {} });
    expect(overlayLayers('line', VACANT, null, null)).toStrictEqual({ parts: [], images: {} });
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

describe('登记的叠加项', () => {
  const registered = overlayCodes().map(code => [code, valueOverlaysOf(code)] as const);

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

  it('叠加项的图层和资源的图层一起通过 MapLibre 的校验，登记了专题的资源每个专题都是', () => {
    const catalog = buildCatalog([
      {
        code: null,
        name: '登记了叠加项的资源',
        children: overlayCodes().map(code => ({ code, name: code, geoType: 'Polygon', yearList: [2026] }))
      }
    ]);

    expect(validateCatalog(catalog, 'http://localhost/tiles/')).toStrictEqual(new Map());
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
});
