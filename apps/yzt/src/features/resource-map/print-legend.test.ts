import type { PickResult, RenderedFeature, RenderedQueryOptions, ScreenBox, ScreenPoint } from '@mx/map-core';
import type { Geometry, Polygon } from 'geojson';
import { describe, expect, it, vi } from 'vitest';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { classItems, OTHER_ITEM } from './classification';
import type { FeatureFilter } from './feature-filter';
import { CLASS_FIELD } from './filter-fields';
import {
  type PrintEntry,
  printedResources,
  printEntries,
  type RenderedClasses,
  type RenderedClassesInput,
  renderedLegend,
  resourcePrintBlocks
} from './print-legend';
import {
  EMPTY_RESOURCE_LAYERS,
  mergeDisplayState,
  type ResourceDisplay,
  type ResourceLayersState
} from './resource-layers';
import type { ResourceSymbolOverride, SymbolOverrideOf } from './resource-symbols';
import { resourceStyle } from './style-registry';
import { GREYED, STARRED, testOverlaysOf, VACANT } from './test-overlays';
import { RANGED_CODE } from './test-ranges';
import type { ValueOverlay } from './value-overlays';

// 每次求交时区划有几个顶点、裁了几次区划：区划边界上万个坐标，每个要素都对着整个边界求交要几秒，
// 精确裁剪整个区划也要近 200 毫秒（ADR 0174 审查）
const calls = vi.hoisted(() => ({ intersections: [] as number[], clips: 0 }));
vi.mock('@/shared/map/region/region-scope', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/map/region/region-scope')>();
  return {
    ...actual,
    intersectsScope: (geometry: Geometry, scope: Parameters<typeof actual.intersectsScope>[1]) => {
      calls.intersections.push(JSON.stringify(scope.coordinates).split('],[').length);
      return actual.intersectsScope(geometry, scope);
    },
    clipToScope: (...args: Parameters<typeof actual.clipToScope>) => {
      calls.clips += 1;
      return actual.clipToScope(...args);
    }
  };
});

// 按数值分档配色用测试的登记（test-ranges.ts），别的资源照登记表；classKeyOf 不传样式时取登记表内部的，一起换掉
vi.mock('./style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('./style-registry')>();
  const ranges = await import('./test-ranges');
  const styleOf = (code: string) => ranges.testRangedStyle(code) ?? actual.resourceStyle(code);
  return {
    ...actual,
    resourceStyle: styleOf,
    classKeyOf: (...[resource, zoom, override, style]: Parameters<typeof actual.classKeyOf>) =>
      actual.classKeyOf(resource, zoom, override, style ?? styleOf(resource.code))
  };
});

// 记录从零开始
function resetCalls(): void {
  calls.intersections.length = 0;
  calls.clips = 0;
}

// 地类按编码配色，学校点按学段配色，农田、道路、红线是统一符号；农田 13 级起显示
const CATALOG = buildCatalog(
  [
    {
      code: null,
      name: '测试',
      children: [
        { code: 'bgdc_dltb', name: '地类图斑', geoType: 'Polygon', yearList: [2022] },
        { code: 'csxhjctb_xxp', name: '学校点层', geoType: 'Point', yearList: [2025] },
        { code: 'test_farmland', name: '永久基本农田', geoType: 'Polygon', yearList: [2023] },
        { code: 'test_roads', name: '道路中心线', geoType: 'Line', yearList: [2024] },
        { code: 'test_redline', name: '生态保护红线', geoType: 'Polygon', yearList: [2024] }
      ]
    }
  ],
  { test_farmland: 13 }
);

// 都加入并显示；红线没勾选，道路透明度为 0，地类 0.6
function displayed(): ResourceLayersState {
  const merged = mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG);
  const patch: Readonly<Record<string, Partial<ResourceDisplay>>> = {
    test_redline: { checked: false },
    test_roads: { opacity: 0 },
    bgdc_dltb: { opacity: 0.6 }
  };
  const displays = new Map(
    [...merged.displays].map(([code, display]) => [code, { ...display, added: true, checked: true, ...patch[code] }])
  );
  return { ...merged, displays };
}

const STATE = displayed();

// 给几个资源加上过滤条件
function withFilters(filters: Readonly<Record<string, FeatureFilter>>): ResourceLayersState {
  const displays = new Map(
    [...STATE.displays].map(([code, display]) => [code, { ...display, filter: filters[code] ?? display.filter }])
  );
  return { ...STATE, displays };
}

// 地类只显示水田（ADR 0173）
const FILTERED = withFilters({ bgdc_dltb: { [CLASS_FIELD]: ['0101'] } });

const UNIFORM: ResourceSymbolOverride = { mode: 'uniform', uniform: { fillColor: '#ff0000' } };
const NONE: ReadonlyMap<string, unknown> = new Map();
const noOverride: SymbolOverrideOf = () => undefined;
// 打开了年份轮廓（默认关，ADR 0197）
const OUTLINED: SymbolOverrideOf = () => ({ yearOutline: { visible: true } });
const codes = (items: readonly { readonly resource: { readonly code: string } }[]) =>
  items.map(({ resource }) => resource.code);

// 整屏查询的假视图：按数据源给出要素，记下每次查询
function fakeView(features: Readonly<Record<string, readonly RenderedFeature[]>>, sky = false) {
  const queries: { readonly area: ScreenPoint | ScreenBox; readonly options: RenderedQueryOptions }[] = [];
  const view = {
    queryRendered: (area: ScreenPoint | ScreenBox, options: RenderedQueryOptions) => {
      queries.push({ area, options });
      return options.sources.flatMap(source => features[source] ?? []);
    },
    // 画面 1440 × 800 对着东经 117～122、北纬 30～35；sky 时上面两角是天空（三维）
    pick: ({ x, y }: ScreenPoint): PickResult =>
      sky && y === 0
        ? { kind: 'miss' }
        : { kind: 'hit', surface: 'map', lngLat: [117 + (x * 5) / 1440, 35 - (y * 5) / 800] }
  };
  return { view, queries };
}

const feature = (sourceId: string, properties: Record<string, unknown>, geometry?: RenderedFeature['geometry']) => ({
  sourceId,
  layerId: sourceId,
  properties,
  ...(geometry ? { geometry } : {})
});

const point = (lng: number, lat: number) => ({ type: 'Point' as const, coordinates: [lng, lat] });

// 西南角在 (lng, lat)、边长 size 度的方块
const square = (lng: number, lat: number, size: number): Polygon => ({
  type: 'Polygon',
  coordinates: [
    [
      [lng, lat],
      [lng + size, lat],
      [lng + size, lat + size],
      [lng, lat + size],
      [lng, lat]
    ]
  ]
});

// 东经 118～119、北纬 31～32 的区划，整个在画面里
const SQUARE = square(118, 31, 1);

// 地类图斑里 0.01 度见方的一块
const parcel = (dlbm: string, lng: number, lat: number) =>
  feature('resources-bgdc_dltb@2022', { dlbm }, square(lng, lat, 0.01));

const SIZE = { width: 1440, height: 800 };

// 学校点的一个取值在字典里的名称
function schoolLabel(key: string): string | undefined {
  const rule = resourceStyle('csxhjctb_xxp').color;
  return (rule ? classItems(rule) : []).find(item => item.key === key)?.label;
}

describe('printedResources', () => {
  it('画在地图上、当前级别显示、没被校验拦下、看得见的资源，从上到下', () => {
    expect(codes(printedResources(STATE, NONE, 12))).toStrictEqual(['bgdc_dltb', 'csxhjctb_xxp']);
    expect(codes(printedResources(STATE, NONE, 13))).toStrictEqual(['bgdc_dltb', 'csxhjctb_xxp', 'test_farmland']);
    expect(codes(printedResources(STATE, new Map([['csxhjctb_xxp', ['字段不对']]]), 13))).toStrictEqual([
      'bgdc_dltb',
      'test_farmland'
    ]);
  });
});

// 画出来的取值；叠加项见后面的用例
const renderedClasses = (input: RenderedClassesInput) => renderedLegend(input).classes;

describe('renderedLegend', () => {
  const INPUT = { state: STATE, invalid: NONE, overrideOf: noOverride, size: SIZE };
  const FEATURES = {
    'resources-bgdc_dltb@2022': [
      feature('resources-bgdc_dltb@2022', { dlbm: '0101' }),
      feature('resources-bgdc_dltb@2022', { dlbm: '0101' }),
      feature('resources-bgdc_dltb@2022', { dlbm: '1101' }),
      feature('resources-bgdc_dltb@2022', { dlbm: '9999', dlmc: '对不上' })
    ],
    'resources-csxhjctb_xxp@2025': [feature('resources-csxhjctb_xxp@2025', { cc: '08H213' })],
    'resources-test_farmland@2023': []
  };

  it('整屏查一次各资源画出来的要素，按图层同一个 match 求出取值；统一符号的是空集合，没画出要素的不在里面', () => {
    const { view, queries } = fakeView({
      ...FEATURES,
      'resources-test_farmland@2023': [feature('resources-test_farmland@2023', { guid: 'a' })]
    });

    const rendered = renderedClasses({
      view,
      state: STATE,
      invalid: NONE,
      overrideOf: noOverride,
      zoom: 13,
      size: SIZE,
      scope: null
    });

    expect(rendered).toStrictEqual(
      new Map([
        ['resources-bgdc_dltb@2022', new Set(['0101', '1101', OTHER_ITEM])],
        ['resources-csxhjctb_xxp@2025', new Set(['08H213'])],
        ['resources-test_farmland@2023', new Set()]
      ])
    );
    expect(queries).toStrictEqual(
      ['resources-bgdc_dltb@2022', 'resources-csxhjctb_xxp@2025', 'resources-test_farmland@2023'].map(source => ({
        area: { from: { x: 0, y: 0 }, to: { x: 1440, y: 800 } },
        options: { sources: [source], withGeometry: false }
      }))
    );

    const { view: empty } = fakeView(FEATURES);
    const without = renderedClasses({
      view: empty,
      state: STATE,
      invalid: NONE,
      overrideOf: noOverride,
      zoom: 13,
      size: SIZE,
      scope: null
    });
    expect(without.has('resources-test_farmland@2023')).toBe(false);
  });

  it('共用数据源的标注图层、框选的批量高亮上的要素不算画出来的取值（过滤掉的要素可能还在高亮里）', () => {
    const onOther = (layerId: string, properties: Record<string, unknown>) => ({
      ...feature('resources-bgdc_dltb@2022', properties),
      layerId
    });
    const { view } = fakeView({
      ...FEATURES,
      'resources-bgdc_dltb@2022': [
        onOther('resource-labels-bgdc_dltb', { dlbm: '0301' }),
        onOther('selection-batch-fill', { dlbm: '0701' }),
        feature('resources-bgdc_dltb@2022', { dlbm: '0101' })
      ],
      'resources-test_farmland@2023': [onOther('selection-batch-fill', { guid: 'a' })]
    });

    const rendered = renderedClasses({
      view,
      state: STATE,
      invalid: NONE,
      overrideOf: noOverride,
      zoom: 13,
      size: SIZE,
      scope: null
    });

    expect(rendered.get('resources-bgdc_dltb@2022')).toStrictEqual(new Set(['0101']));
    expect(rendered.has('resources-test_farmland@2023')).toBe(false);
  });

  it('统一样式的分类资源没有取值', () => {
    const { view } = fakeView(FEATURES);
    const uniform: ResourceSymbolOverride = { mode: 'uniform', uniform: { fillColor: '#ff0000' } };

    const rendered = renderedClasses({
      view,
      state: STATE,
      invalid: NONE,
      overrideOf: code => (code === 'bgdc_dltb' ? uniform : undefined),
      zoom: 12,
      size: SIZE,
      scope: null
    });

    expect(rendered.get('resources-bgdc_dltb@2022')).toStrictEqual(new Set());
  });

  it('有区划范围时带几何查询，只算范围里的要素（同点选、框选）', () => {
    const { view, queries } = fakeView({
      'resources-bgdc_dltb@2022': [
        feature('resources-bgdc_dltb@2022', { dlbm: '0101' }, point(118.5, 31.5)),
        feature('resources-bgdc_dltb@2022', { dlbm: '1101' }, point(120, 33))
      ],
      'resources-csxhjctb_xxp@2025': [feature('resources-csxhjctb_xxp@2025', { cc: '08H213' }, point(121, 31.5))]
    });

    const rendered = renderedClasses({
      view,
      state: STATE,
      invalid: NONE,
      overrideOf: noOverride,
      zoom: 12,
      size: SIZE,
      scope: SQUARE
    });

    expect(rendered).toStrictEqual(new Map([['resources-bgdc_dltb@2022', new Set(['0101'])]]));
    expect(queries.every(({ options }) => options.withGeometry)).toBe(true);
  });

  it('三维里拉伸的面（extruded 认可的）：足迹在画面下沿以外、楼身露出来的楼只看在不在区划里', () => {
    // 区划北纬 29～31，一半在画面（北纬 30～35）下面；地块的足迹在画面下面、区划里面
    const { view } = fakeView({ 'resources-bgdc_dltb@2022': [parcel('0101', 118.5, 29.5)] });
    const scope = square(118, 29, 2);

    expect(renderedClasses({ ...INPUT, view, zoom: 12, scope })).toStrictEqual(new Map());
    expect(renderedClasses({ ...INPUT, view, zoom: 12, scope, extruded: code => code === 'bgdc_dltb' })).toStrictEqual(
      new Map([['resources-bgdc_dltb@2022', new Set(['0101'])]])
    );
  });

  it('区划整个在画面里时不裁区划（精确裁剪整个区划要近 200 毫秒），要素直接和区划求交', () => {
    const { view } = fakeView({
      'resources-bgdc_dltb@2022': [
        feature('resources-bgdc_dltb@2022', { dlbm: '0101' }, point(118.5, 31.5)),
        feature('resources-bgdc_dltb@2022', { dlbm: '1101' }, point(120, 33))
      ]
    });
    resetCalls();

    const rendered = renderedClasses({ ...INPUT, view, zoom: 12, scope: SQUARE });

    expect(rendered).toStrictEqual(new Map([['resources-bgdc_dltb@2022', new Set(['0101'])]]));
    expect(calls.clips).toBe(0);
    expect(calls.intersections).toStrictEqual([5, 5]);
  });

  it('区划边界很长、画面里只有一段边界时，先把区划裁到画面里再求交，已有的取值不再求交', () => {
    // 1 万个顶点的大圆：圆心 (108, 32.5)、半径 10 度，只有东边一小段边界在画面里（同放大到区划边缘附近）；
    // 要素是 0.01 度的小方块，范围里的在东经 117.3，区划外的在东经 119.5 以东
    const ring = Array.from({ length: 10_000 }, (_, index) => {
      const angle = (index / 10_000) * Math.PI * 2;
      return [108 + 10 * Math.cos(angle), 32.5 + 10 * Math.sin(angle)];
    });
    const scope: Polygon = { type: 'Polygon', coordinates: [[...ring, ring[0] ?? [0, 0]]] };
    const inside = Array.from({ length: 50 }, (_, index) => parcel(index % 2 === 0 ? '0101' : '1101', 117.3, 32.5));
    const outside = Array.from({ length: 400 }, (_, index) => parcel('0301', 119.5 + (index % 20) * 0.05, 32.2));
    const { view } = fakeView({ 'resources-bgdc_dltb@2022': [...inside, ...outside] });
    resetCalls();

    const rendered = renderedClasses({ ...INPUT, view, zoom: 12, scope });

    expect(rendered).toStrictEqual(new Map([['resources-bgdc_dltb@2022', new Set(['0101', '1101'])]]));
    // 范围里的两种取值各求交一次，区划外的每个都要求交，但对着的是裁过的区划，不是 1 万个顶点
    expect(calls.clips).toBe(1);
    expect(calls.intersections).toHaveLength(2 + outside.length);
    expect(Math.max(...calls.intersections)).toBeLessThan(1000);
  });

  it('三维里画面有一角是天空时，按查到的要素的外包矩形裁区划；统一符号的资源找到一个范围里的就停', () => {
    const { view } = fakeView(
      {
        'resources-test_farmland@2023': [
          feature('resources-test_farmland@2023', { guid: 'a' }, point(118.5, 31.5)),
          feature('resources-test_farmland@2023', { guid: 'b' }, point(118.6, 31.6)),
          feature('resources-test_farmland@2023', { guid: 'c' }, point(120.5, 33))
        ]
      },
      true
    );
    resetCalls();

    const rendered = renderedClasses({ ...INPUT, view, zoom: 13, scope: SQUARE });

    expect(rendered).toStrictEqual(new Map([['resources-test_farmland@2023', new Set()]]));
    expect(calls.clips).toBe(1);
    expect(calls.intersections).toHaveLength(1);
  });

  it('区划整个在画面外时没有资源', () => {
    const { view } = fakeView({
      'resources-bgdc_dltb@2022': [feature('resources-bgdc_dltb@2022', { dlbm: '0101' }, point(118.5, 31.5))]
    });

    const rendered = renderedClasses({ ...INPUT, view, zoom: 12, scope: square(125, 40, 1) });

    expect(rendered.size).toBe(0);
  });
});

// 资源某个图层上画出来的要素：数据源是图层 ID 去掉叠加项的后缀
const onLayer = (layerId: string, geometry?: RenderedFeature['geometry']) => ({
  ...feature(layerId.replace(/-overlay-.*$/, ''), { dlbm: '0101' }, geometry),
  layerId
});

// 学校点数据源上画出来的要素，默认在主图层上
const school = (
  properties: Record<string, unknown>,
  layerId = 'resources-csxhjctb_xxp@2025',
  geometry?: RenderedFeature['geometry']
) => ({ ...feature('resources-csxhjctb_xxp@2025', properties, geometry), layerId });

// 打印图例一组里各行的名称
const labelsOf = (entry: PrintEntry | undefined) =>
  entry?.kind === 'classes' ? entry.items.map(item => item.label) : [];

describe('renderedLegend 的叠加项', () => {
  const INPUT = { state: STATE, invalid: NONE, overrideOf: noOverride, size: SIZE };

  it('按要素所在的图层记下画出来的叠加项；资源自己的图层、别的资源不算；同一次整屏查询，不多查', () => {
    const { view, queries } = fakeView({
      'resources-bgdc_dltb@2022': [
        onLayer('resources-bgdc_dltb@2022'),
        onLayer('resources-bgdc_dltb@2022-outline'),
        onLayer('resources-bgdc_dltb@2022-overlay-vacant-badge'),
        onLayer('resources-bgdc_dltb@2022-overlay-idle-casing')
      ],
      'resources-test_farmland@2023': [onLayer('resources-test_farmland@2023-overlay-vacant')]
    });

    const { classes, overlays } = renderedLegend({ ...INPUT, view, zoom: 13, scope: null });

    expect(overlays).toStrictEqual(
      new Map([
        ['resources-bgdc_dltb@2022', new Set(['vacant', 'idle'])],
        ['resources-test_farmland@2023', new Set(['vacant'])]
      ])
    );
    expect(classes.get('resources-bgdc_dltb@2022')).toStrictEqual(new Set(['0101']));
    expect(queries).toHaveLength(3);
  });

  it('有区划范围时只算范围里的', () => {
    const { view } = fakeView({
      'resources-bgdc_dltb@2022': [
        onLayer('resources-bgdc_dltb@2022', point(118.5, 31.5)),
        onLayer('resources-bgdc_dltb@2022-overlay-vacant-badge', point(120, 33))
      ]
    });

    const { overlays } = renderedLegend({ ...INPUT, view, zoom: 12, scope: SQUARE });

    expect(overlays.size).toBe(0);
  });

  // 学校点登记"停用"（status）、"标记"（mark）两项改色
  const MARKED: ValueOverlay = { ...GREYED, id: 'marked', label: '标记', property: 'mark', values: ['是'] };
  const TINTED = { ...INPUT, overlaysOf: testOverlaysOf({ csxhjctb_xxp: [GREYED, MARKED] }) };
  const tintedIn = (features: readonly RenderedFeature[], scope: Polygon | null = null) =>
    renderedLegend({ ...TINTED, view: fakeView({ 'resources-csxhjctb_xxp@2025': features }).view, zoom: 12, scope });

  it('点的改色按命中条件认：本体图层上命中的点记下这一项，不算它的类别；只画出改色的点时资源不在取值里', () => {
    const mixed = tintedIn([school({ cc: '08H213', status: '停用' }), school({ cc: '08H214', status: '在用' })]);
    expect(mixed.classes.get('resources-csxhjctb_xxp@2025')).toStrictEqual(new Set(['08H214']));
    expect(mixed.overlays.get('resources-csxhjctb_xxp@2025')).toStrictEqual(new Set(['greyed']));

    const inUse = tintedIn([school({ cc: '08H214', status: '在用' })]);
    expect(inUse.overlays.has('resources-csxhjctb_xxp@2025')).toBe(false);

    const only = tintedIn([school({ cc: '08H213', status: '停用' })]);
    expect(only.classes.has('resources-csxhjctb_xxp@2025')).toBe(false);
    expect(only.overlays.get('resources-csxhjctb_xxp@2025')).toStrictEqual(new Set(['greyed']));
  });

  it('几项改色都命中同一个点时只记登记在前的一项（同地图的 case）', () => {
    const both = tintedIn([school({ cc: '08H213', status: '停用', mark: '是' })]);
    expect(both.overlays.get('resources-csxhjctb_xxp@2025')).toStrictEqual(new Set(['greyed']));

    const marked = tintedIn([school({ cc: '08H213', mark: '是' })]);
    expect(marked.overlays.get('resources-csxhjctb_xxp@2025')).toStrictEqual(new Set(['marked']));
  });

  it('标注图层上的要素命中改色时不记这一项，也不算类别；有区划范围时范围外的不算', () => {
    const labelled = tintedIn([school({ cc: '08H213', status: '停用' }, 'resource-labels-csxhjctb_xxp')]);
    expect(labelled.overlays.size).toBe(0);
    expect(labelled.classes.has('resources-csxhjctb_xxp@2025')).toBe(false);

    const scoped = tintedIn(
      [
        school({ cc: '08H213', status: '停用' }, undefined, point(120, 33)),
        school({ cc: '08H214' }, undefined, point(118.5, 31.5))
      ],
      SQUARE
    );
    expect(scoped.overlays.size).toBe(0);
    expect(scoped.classes.get('resources-csxhjctb_xxp@2025')).toStrictEqual(new Set(['08H214']));
  });

  it('点的小标按图层认：小标图层上的要素记下这一项，不算取值；主图层上同一个点照常算它的类别', () => {
    const starred = { ...INPUT, overlaysOf: testOverlaysOf({ csxhjctb_xxp: [STARRED] }) };
    const badge = 'resources-csxhjctb_xxp@2025-overlay-starred-badge';
    const both = renderedLegend({
      ...starred,
      view: fakeView({
        'resources-csxhjctb_xxp@2025': [school({ cc: '08H213', tags: '重点' }), school({ cc: '08H214', tags: '重点' }, badge)]
      }).view,
      zoom: 12,
      scope: null
    });

    expect(both.overlays.get('resources-csxhjctb_xxp@2025')).toStrictEqual(new Set(['starred']));
    expect(both.classes.get('resources-csxhjctb_xxp@2025')).toStrictEqual(new Set(['08H213']));
  });
});

describe('printEntries', () => {
  const INPUT = { state: STATE, invalid: NONE, overrideOf: noOverride, zoom: 13 };
  const RENDERED: RenderedClasses = new Map([
    ['resources-bgdc_dltb@2022', new Set(['1101', '0101', OTHER_ITEM])],
    ['resources-csxhjctb_xxp@2025', new Set(['08H213', '不在登记里'])],
    ['resources-test_farmland@2023', new Set()]
  ]);
  it('只列画面里画出来的资源和取值，次序同右侧图例；名称带年份，透明度随资源', () => {
    const entries = printEntries(INPUT, RENDERED);

    expect(entries.map(({ kind, code, title, opacity }) => ({ kind, code, title, opacity }))).toStrictEqual([
      { kind: 'classes', code: 'bgdc_dltb', title: '地类图斑（2022）', opacity: 0.6 },
      { kind: 'classes', code: 'csxhjctb_xxp', title: '学校点层（2025）', opacity: 1 },
      { kind: 'symbol', code: 'test_farmland', title: '永久基本农田（2023）', opacity: 1 }
    ]);
    const [landuse, schools] = entries;
    expect(landuse?.kind === 'classes' && landuse.items.map(item => item.label)).toStrictEqual([
      '0101 水田',
      '1101 河流水面',
      '未匹配的地类'
    ]);
    expect(landuse?.kind === 'classes' && landuse.continued).toBe('地类图斑（2022，续）');
    expect(schools?.kind === 'classes' && schools.items.map(item => item.label)).toStrictEqual([schoolLabel('08H213')]);
  });

  it('没画出来的资源不列；统一样式的分类资源是一行', () => {
    const entries = printEntries(
      { ...INPUT, overrideOf: code => (code === 'bgdc_dltb' ? UNIFORM : undefined) },
      new Map([['resources-bgdc_dltb@2022', new Set()]])
    );

    expect(entries).toMatchObject([
      { kind: 'symbol', code: 'bgdc_dltb', swatch: { geometry: 'fill', fill: '#ff0000' } }
    ]);
  });

  // 右侧图例列出全部类别、过滤掉的淡显（ADR 0175），打印只列地图上画出来的
  it('按分类过滤时地类只列勾着的、画面里出现的（ADR 0173、0175）', () => {
    const [landuse] = printEntries({ ...INPUT, state: FILTERED }, RENDERED);

    expect(landuse?.kind === 'classes' && landuse.items.map(item => item.key)).toStrictEqual(['0101']);
  });

  it('按取值配色的资源过滤时同样只列勾着的、画面里出现的', () => {
    const state = withFilters({ csxhjctb_xxp: { [CLASS_FIELD]: ['08H214'] } });
    const rendered: RenderedClasses = new Map([['resources-csxhjctb_xxp@2025', new Set(['08H213', '08H214'])]]);

    const [schools] = printEntries({ ...INPUT, state }, rendered);

    expect(schools?.kind === 'classes' && schools.items.map(item => item.key)).toStrictEqual(['08H214']);
  });

  it('画面里画出来的叠加项接在类别后面；统一符号的资源这时是一组，第一行是资源名；没画出来的不列', () => {
    const overlaysOf = testOverlaysOf({ bgdc_dltb: [VACANT], test_farmland: [VACANT] });
    const drawn = new Map([
      ['resources-bgdc_dltb@2022', new Set(['vacant'])],
      ['resources-test_farmland@2023', new Set(['vacant'])]
    ]);

    const [landuse, , farmland] = printEntries({ ...INPUT, overlaysOf }, RENDERED, drawn);

    expect(landuse?.kind === 'classes' && landuse.items.map(item => item.label)).toStrictEqual([
      '0101 水田',
      '1101 河流水面',
      '未匹配的地类',
      '空置'
    ]);
    expect(landuse?.kind === 'classes' && landuse.items.at(-1)?.swatch).toMatchObject({ casing: '#FFFFFF' });
    expect(farmland).toMatchObject({
      kind: 'classes',
      title: '永久基本农田（2023）',
      continued: '永久基本农田（2023，续）'
    });
    expect(farmland?.kind === 'classes' && farmland.items.map(item => item.label)).toStrictEqual(['永久基本农田', '空置']);

    // 没画出来：同原来
    const [, , plain] = printEntries({ ...INPUT, overlaysOf }, RENDERED);
    expect(plain).toMatchObject({ kind: 'symbol', code: 'test_farmland' });
  });

  // 学校点的两项改色："停用"按 status（没有过滤字段），"幼托"按分类字段
  const NURSERY: ValueOverlay = { ...GREYED, id: 'nursery', label: '幼托', property: 'cc', values: ['08H214'] };
  const tinted = { ...INPUT, overlaysOf: testOverlaysOf({ csxhjctb_xxp: [GREYED, NURSERY] }) };
  const greyedDrawn = new Map([['resources-csxhjctb_xxp@2025', new Set(['greyed'])]]);

  it('画出了改色的点时那一组末尾多一行，符号是改过颜色的点', () => {
    const [, schools] = printEntries(tinted, RENDERED, greyedDrawn);

    expect(labelsOf(schools)).toStrictEqual([schoolLabel('08H213'), '停用']);
    expect(schools?.kind === 'classes' && schools.items.at(-1)?.swatch).toMatchObject({
      geometry: 'circle',
      fill: '#9AA0A6'
    });
  });

  it('画面里只有改色的点：按类别配色的只列叠加项；统一配色时不列资源名那一行；叠加项被过滤掉时这个资源不列', () => {
    expect(printEntries(tinted, new Map(), greyedDrawn)).toMatchObject([
      { kind: 'classes', code: 'csxhjctb_xxp', items: [{ key: 'greyed', label: '停用' }] }
    ]);

    const uniform = { ...tinted, overrideOf: (code: string) => (code === 'csxhjctb_xxp' ? UNIFORM : undefined) };
    const [only] = printEntries(uniform, new Map(), greyedDrawn);
    expect(labelsOf(only)).toStrictEqual(['停用']);

    const nursery = new Map([['resources-csxhjctb_xxp@2025', new Set(['nursery'])]]);
    const state = withFilters({ csxhjctb_xxp: { [CLASS_FIELD]: ['08H213'] } });
    expect(printEntries({ ...tinted, state }, new Map(), nursery)).toStrictEqual([]);
  });
});

describe('resourcePrintBlocks', () => {
  it('统一符号是没有标题的一行，按属性配色的是一组，跨列时用续的标题', () => {
    const entries = printEntries({ state: STATE, invalid: NONE, overrideOf: noOverride, zoom: 13 }, new Map([
      ['resources-bgdc_dltb@2022', new Set(['0101'])],
      ['resources-test_farmland@2023', new Set()]
    ]));

    const blocks = resourcePrintBlocks(entries);

    const shown = blocks.map(({ title, continued, rows }) => ({
      title,
      continued,
      labels: rows.map(row => row.label)
    }));
    expect(shown).toStrictEqual([
      { title: '地类图斑（2022）', continued: '地类图斑（2022，续）', labels: ['0101 水田'] },
      { title: null, continued: undefined, labels: ['永久基本农田（2023）'] }
    ]);
  });

  it('没有资源时没有组', () => {
    expect(resourcePrintBlocks([] as PrintEntry[])).toStrictEqual([]);
  });

  it('打开年份轮廓时（ADR 0196、0197）：统一符号的一行叠年份轮廓，按类别的组前多一行只画轮廓的"年份轮廓"', () => {
    const twoYears = (code: string, years: readonly number[]) => {
      const display = STATE.displays.get(code);
      return display ? { ...display, years: years.map(year => ({ year, checked: true })) } : undefined;
    };
    const displays = new Map(STATE.displays);
    for (const [code, years] of [['test_farmland', [2023, 2021]], ['bgdc_dltb', [2022, 2020]]] as const) {
      const display = twoYears(code, years);
      if (display) {
        displays.set(code, display);
      }
    }
    const entries = printEntries({ state: { ...STATE, displays }, invalid: NONE, overrideOf: OUTLINED, zoom: 13 }, new Map([
      ['resources-bgdc_dltb@2022', new Set(['0101'])],
      ['resources-test_farmland@2023', new Set()]
    ]));

    const [landuse, farmland] = entries;
    const outlineRow = landuse?.kind === 'classes' ? landuse.items[0] : undefined;
    expect(outlineRow).toMatchObject({ label: '年份轮廓', swatch: null, yearOutline: { dash: 'dashed', pixels: 1 } });
    expect(farmland?.kind === 'symbol' && farmland.yearOutline).toMatchObject({ dash: 'dashed', pixels: 1 });
    const blocks = resourcePrintBlocks(entries);
    expect(blocks.map(block => block.rows.map(row => row.label))).toStrictEqual([
      ['年份轮廓', '0101 水田'],
      ['永久基本农田（2023）']
    ]);

    // 只画轮廓的一行：canvas 上只描一次，不填符号
    const strokes: string[] = [];
    const context = new Proxy({} as CanvasRenderingContext2D, {
      get: (_, key) =>
        typeof key === 'string' && ['stroke', 'fill'].includes(key)
          ? () => strokes.push(key)
          : () => undefined,
      set: () => true
    });
    blocks[0]?.rows[0]?.drawSwatch(context, { x: 0, y: 0, width: 20, height: 14 });
    expect(strokes).toStrictEqual(['stroke']);
  });
});

const swipeSideOf = (code: string, year: number) =>
  code === 'bgdc_dltb' ? (year === 2022 ? ('right' as const) : ('left' as const)) : ('both' as const);

describe('按数值分档配色的打印图例', () => {
  const catalog = buildCatalog([
    { code: null, name: '测试', children: [{ code: RANGED_CODE, name: '分档', geoType: 'Polygon', yearList: [2025] }] }
  ]);
  const merged = mergeDisplayState(EMPTY_RESOURCE_LAYERS, catalog);
  const state: ResourceLayersState = {
    ...merged,
    displays: new Map([...merged.displays].map(([code, display]) => [code, { ...display, added: true, checked: true }]))
  };
  const source = `resources-${RANGED_CODE}@2025`;

  it('画面里的要素按档求出取值（数值串照数值，没有数值的是兜底），只列出现的档，次序同登记', () => {
    const { view } = fakeView({
      [source]: [
        feature(source, { score: '60.0' }),
        feature(source, { score: 7 }),
        feature(source, { score: null }),
        feature(source, { score: '8' })
      ]
    });
    const input = { view, state, invalid: NONE, overrideOf: noOverride, zoom: 13, size: SIZE, scope: null };

    const rendered = renderedClasses(input);
    const [entry] = printEntries(input, rendered);

    expect(rendered).toStrictEqual(new Map([[source, new Set(['60-', '5-20', OTHER_ITEM])]]));
    expect(entry?.kind === 'classes' && entry.items.map(item => item.label)).toStrictEqual([
      '5～19',
      '60 以上',
      '没有值'
    ]);
  });

  it('卷帘模式下按各年份所属半屏裁剪查询范围，宽为 0 的隐藏侧跳过不查', () => {
    const multiDisplays = new Map(STATE.displays);
    const dltb = STATE.displays.get('bgdc_dltb');
    if (dltb) {
      multiDisplays.set('bgdc_dltb', {
        ...dltb,
        years: [{ year: 2022, checked: true }, { year: 2020, checked: true }]
      });
    }
    const multiState: ResourceLayersState = { ...STATE, displays: multiDisplays };

    const { view, queries } = fakeView({
      'resources-bgdc_dltb@2022': [feature('resources-bgdc_dltb@2022', { dlbm: '0101' })],
      'resources-bgdc_dltb@2020': [feature('resources-bgdc_dltb@2020', { dlbm: '1101' })]
    });

    const half = renderedClasses({
      view,
      state: multiState,
      invalid: NONE,
      overrideOf: noOverride,
      zoom: 12,
      size: SIZE,
      scope: null,
      swipe: { position: 0.5, sideOf: swipeSideOf }
    });
    expect(half.get('resources-bgdc_dltb@2022')).toStrictEqual(new Set(['0101']));
    expect(half.get('resources-bgdc_dltb@2020')).toStrictEqual(new Set(['1101']));
    expect(queries.slice(0, 2)).toStrictEqual([
      {
        area: { from: { x: 720, y: 0 }, to: { x: 1440, y: 800 } },
        options: { sources: ['resources-bgdc_dltb@2022'], withGeometry: false }
      },
      {
        area: { from: { x: 0, y: 0 }, to: { x: 720, y: 800 } },
        options: { sources: ['resources-bgdc_dltb@2020'], withGeometry: false }
      }
    ]);

    // 分隔条拉到最左（position: 0）时，左侧 2020 年完全隐藏，不查也不入图例
    const { view: hiddenLeftView, queries: hiddenQueries } = fakeView({
      'resources-bgdc_dltb@2022': [feature('resources-bgdc_dltb@2022', { dlbm: '0101' })],
      'resources-bgdc_dltb@2020': [feature('resources-bgdc_dltb@2020', { dlbm: '1101' })]
    });
    const atZero = renderedClasses({
      view: hiddenLeftView,
      state: multiState,
      invalid: NONE,
      overrideOf: noOverride,
      zoom: 12,
      size: SIZE,
      scope: null,
      swipe: { position: 0, sideOf: swipeSideOf }
    });
    expect(atZero.has('resources-bgdc_dltb@2020')).toBe(false);
    expect(hiddenQueries.some(item => item.options.sources?.includes('resources-bgdc_dltb@2020'))).toBe(false);
  });
});
