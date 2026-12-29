// @vitest-environment node
import {
  type LayerSpecification,
  validateStyleMin,
  type VectorSourceSpecification
} from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { PLACEMENTS_OF } from '@/shared/map/label/label-layers';
import { LABEL_FONT_NAMES } from '@/shared/map/label-style';
import type { Resource, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { QueryRequest } from './api';
import type { LayerRun } from './composables/useQueryResults';
import {
  QUERY_LABELS_GROUP,
  queryLabelAvailability,
  type QueryLabelEntry,
  queryLabelsGroup,
  queryLabelTargets,
  querySelectionLabelsGroup,
  SELECTION_LABELS_GROUP
} from './query-labels';
import { newEntry, type QueryLayerEntry } from './query-layers';
import { PREVIEW_GROUP, RESULT_COLORS, RESULT_GROUP } from './result-layers';

function resource(code: string, geometry: ResourceGeometry, minzoom?: number): Resource {
  return {
    code,
    name: code,
    geometry,
    years: [2022, 2025],
    categoryId: '测试',
    index: 0,
    ...(minzoom === undefined ? {} : { minzoom })
  };
}

const DLTB = resource('bgdc_dltb', 'fill', 10);
const HYDL = resource('csxhjctb_hydl', 'line', 8);
const XXP = resource('csxhjctb_xxp', 'circle', 8);
const UNLABELED = resource('bgdc_ccwjq', 'fill');

const RESOURCES = new Map<string, Resource>([
  [DLTB.code, DLTB],
  [HYDL.code, HYDL],
  [XXP.code, XXP],
  [UNLABELED.code, UNLABELED]
]);
const resourceOf = (code: string) => RESOURCES.get(code);

function runOf(entry: QueryLayerEntry, request: QueryRequest): LayerRun {
  return {
    key: entry.key,
    code: entry.code,
    year: entry.year,
    resourceName: entry.code,
    source: 'query',
    label: `${entry.code} ${entry.year}`,
    fileName: `${entry.code}-${entry.year}`,
    shape: resourceOf(entry.code)?.geometry === 'circle' ? 'point' : 'polygon',
    request,
    color: entry.color,
    summary: { scope: { option: 'region', text: '江苏省' }, match: 'AND', clauses: [] }
  };
}

const attrRequest = (layerCode: string): QueryRequest => ({
  kind: 'attribute',
  layerCode,
  xzqdm: '320100',
  conditions: ''
});

const geomRequest = (layerCode: string): QueryRequest => ({
  kind: 'geometry',
  layerCode,
  geometry: '{}',
  bounds: [118, 31, 119, 32],
  conditions: ''
});

describe('queryLabelAvailability', () => {
  it('区分无标注字段、未勾选、空间查询暂停和可标注四种状态', () => {
    const labeled: QueryLabelEntry = { labeled: true, override: {} };
    const unlabeled = newEntry('bgdc_ccwjq', 2025);
    const dltb = newEntry('bgdc_dltb', 2025);

    expect(queryLabelAvailability(unlabeled, UNLABELED, undefined, undefined)).toStrictEqual({
      kind: 'unavailable',
      tip: '没有可标注的字段'
    });
    expect(queryLabelAvailability({ ...dltb, checked: false }, DLTB, undefined, labeled)).toStrictEqual({
      kind: 'unavailable',
      tip: '勾选后可设置标注'
    });
    expect(queryLabelAvailability(dltb, DLTB, runOf(dltb, geomRequest(dltb.key)), labeled)).toStrictEqual({
      kind: 'paused',
      labeled: true,
      tip: '空间查询结果暂不支持标注'
    });
    expect(queryLabelAvailability(dltb, DLTB, undefined, undefined)).toStrictEqual({
      kind: 'available',
      labeled: false,
      tip: '标注'
    });
    expect(queryLabelAvailability(dltb, DLTB, runOf(dltb, attrRequest(dltb.key)), labeled)).toStrictEqual({
      kind: 'available',
      labeled: true,
      tip: '标注（已开启）'
    });
  });
});

describe('queryLabelTargets 与样式分组', () => {
  const dltb25 = { ...newEntry('bgdc_dltb', 2025), color: RESULT_COLORS[0] };
  const dltb22 = { ...newEntry('bgdc_dltb', 2022), color: RESULT_COLORS[1] };
  const hydl = { ...newEntry('csxhjctb_hydl', 2025), color: RESULT_COLORS[2] };
  const xxp = { ...newEntry('csxhjctb_xxp', 2022), color: RESULT_COLORS[3] };

  it('预览对象绑定 query-preview 数据源，属性结果绑定 query-result，空间结果与智能问数跳过', () => {
    const labels = new Map<string, QueryLabelEntry>([
      [dltb25.key, { labeled: true, override: {} }],
      [dltb22.key, { labeled: true, override: {} }],
      [xxp.key, { labeled: true, override: {} }]
    ]);
    const runs = [
      runOf(dltb25, attrRequest(dltb25.key)),
      runOf(dltb22, geomRequest(dltb22.key))
    ];
    const targets = queryLabelTargets({
      entries: [dltb25, dltb22, xxp],
      runs,
      currentKey: dltb25.key,
      resourceOf,
      labels
    });

    expect(targets.map(({ key, source, sourceLayer }) => [key, source, sourceLayer])).toStrictEqual([
      [xxp.key, `${PREVIEW_GROUP}-${xxp.key}`, xxp.key],
      [dltb25.key, `${RESULT_GROUP}-${dltb25.key}`, dltb25.key]
    ]);
    // 预览点按半径 4 + 描边 1 避让
    expect(targets[0]?.reach).toStrictEqual({ up: 5, down: 5, side: 5 });

    // 切到智能问数（active: false）不输出条件查询标注
    expect(
      queryLabelTargets({ entries: [dltb25, xxp], runs, currentKey: dltb25.key, resourceOf, labels, active: false })
    ).toStrictEqual([]);
  });

  it('碰撞顺序为面 → 线 → 点（点最优先），同几何按列表从下到上且当前对象排最上', () => {
    const labels = new Map<string, QueryLabelEntry>([
      [dltb25.key, { labeled: true, override: {} }],
      [dltb22.key, { labeled: true, override: {} }],
      [hydl.key, { labeled: true, override: {} }],
      [xxp.key, { labeled: true, override: {} }]
    ]);
    const targets = queryLabelTargets({
      entries: [dltb25, hydl, dltb22, xxp],
      runs: [runOf(xxp, attrRequest(xxp.key))],
      currentKey: dltb22.key,
      resourceOf,
      labels
    });
    const group = queryLabelsGroup(targets);

    expect(group.sources).toStrictEqual({});
    expect(group.layers.map(layer => layer.id)).toStrictEqual([
      `${QUERY_LABELS_GROUP}-${dltb25.key}`,
      `${QUERY_LABELS_GROUP}-${dltb22.key}`,
      `${QUERY_LABELS_GROUP}-${hydl.key}`,
      `${QUERY_LABELS_GROUP}-${xxp.key}`
    ]);
    // 结果点（非当前）按半径 5 + 描边 2 避让
    expect(targets.find(item => item.key === xxp.key)?.reach).toStrictEqual({ up: 7, down: 7, side: 7 });
  });

  it('定位加强标注：普通分组按 guid 过滤该要素，selection-labels 渲染红字中粗大 2 号加强层', () => {
    const guid = 'a'.repeat(32);
    const labels = new Map<string, QueryLabelEntry>([[dltb25.key, { labeled: true, override: { size: 14 } }]]);
    const targets = queryLabelTargets({
      entries: [dltb25],
      runs: [runOf(dltb25, attrRequest(dltb25.key))],
      currentKey: dltb25.key,
      resourceOf,
      labels
    });
    const emphasis = { key: dltb25.key, guid };

    const normal = queryLabelsGroup(targets, emphasis);
    const selected = querySelectionLabelsGroup(targets, emphasis);

    expect(normal.layers).toHaveLength(1);
    expect(normal.layers[0]).toMatchObject({
      filter: [
        'all',
        ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
        ['!=', ['to-string', ['get', 'guid']], guid]
      ]
    });
    expect(selected.layers).toHaveLength(1);
    expect(selected.layers[0]).toMatchObject({
      id: `${SELECTION_LABELS_GROUP}-${dltb25.key}`,
      type: 'symbol',
      source: `${RESULT_GROUP}-${dltb25.key}`,
      layout: { 'text-size': 16, 'text-allow-overlap': true, 'text-ignore-placement': true },
      paint: { 'text-color': '#f5222d', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 }
    });
  });

  it('点、线、面各放置方式、字体与加强标注均通过 MapLibre validateStyleMin 校验（不写 glyphs）', () => {
    const source: VectorSourceSpecification = {
      type: 'vector',
      tiles: ['http://localhost/backend/api/query/mvt?layerCode=x&z={z}&x={x}&y={y}'],
      minzoom: 3,
      maxzoom: 18
    };
    for (const [entry, subject] of [
      [dltb25, DLTB],
      [hydl, HYDL],
      [xxp, XXP]
    ] as const) {
      const layers: LayerSpecification[] = [];
      for (const placement of PLACEMENTS_OF[subject.geometry]) {
        for (const font of LABEL_FONT_NAMES) {
          const labels = new Map<string, QueryLabelEntry>([[entry.key, { labeled: true, override: { placement, font } }]]);
          const targets = queryLabelTargets({
            entries: [entry],
            runs: [runOf(entry, attrRequest(entry.key))],
            currentKey: entry.key,
            resourceOf,
            labels
          });
          layers.push(
            ...queryLabelsGroup(targets).layers,
            ...querySelectionLabelsGroup(targets, { key: entry.key, guid: 'b'.repeat(32) }).layers
          );
        }
      }
      layers.forEach((layer, index) => Object.assign(layer, { id: `${layer.id}-${index}` }));
      const errors = validateStyleMin({
        version: 8,
        sources: { [`${RESULT_GROUP}-${entry.key}`]: source },
        layers
      });
      expect(errors).toStrictEqual([]);
    }
  });
});
