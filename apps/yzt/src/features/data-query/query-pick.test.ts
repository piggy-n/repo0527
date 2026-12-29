// @vitest-environment node
import type { LngLat, RenderedFeature, ScreenBox, ScreenPoint, ToolView } from '@mx/map-core';
import { describe, expect, it } from 'vitest';
import type { Resource, ResourceGeometry } from '@/shared/resource-catalog/catalog';
import type { LayerRun } from './composables/useQueryResults';
import { QUERY_LABELS_GROUP, SELECTION_LABELS_GROUP } from './query-labels';
import { isQueryLabelLayer, pickQueryResults, queryPickTargets } from './query-pick';
import { RESULT_COLORS, RESULT_GROUP } from './result-layers';

const GUID_A = 'a'.repeat(32);
const GUID_B = 'b'.repeat(32);
const GUID_C = 'c'.repeat(32);

function makeResource(code: string, name: string, geometry: ResourceGeometry): Resource {
  return { code, name, geometry, years: [2025], categoryId: '测试', index: 0 };
}

function makeRun(
  key: string,
  code: string,
  name: string,
  kind: 'attribute' | 'geometry',
  shape: 'point' | 'polygon',
  color: string
): LayerRun {
  return {
    key,
    code,
    year: 2025,
    resourceName: name,
    source: 'query',
    label: `${name} 2025`,
    fileName: `${name}-2025`,
    shape,
    color,
    request:
      kind === 'attribute'
        ? { kind: 'attribute', layerCode: key, xzqdm: '320000', conditions: '' }
        : { kind: 'geometry', layerCode: key, geometry: '{}', bounds: [118, 31, 119, 32], conditions: '' },
    summary: { scope: { option: 'region', text: '江苏省' }, match: 'AND', clauses: [] }
  };
}

const RESOURCES = new Map<string, Resource>([
  ['bgdc_dltb', makeResource('bgdc_dltb', '地类图斑', 'fill')],
  ['csxhjctb_hydl', makeResource('csxhjctb_hydl', '货运道路', 'line')],
  ['csxhjctb_xxp', makeResource('csxhjctb_xxp', '学校点层', 'circle')]
]);

const resourceOf = (code: string) => RESOURCES.get(code);
const identityProject = ([x, y]: LngLat): ScreenPoint => ({ x, y });

function fakeView(
  responder: (area: ScreenPoint | ScreenBox, sources: readonly string[]) => readonly RenderedFeature[]
): Pick<ToolView, 'queryRendered' | 'project'> {
  return {
    queryRendered: (area, options) => responder(area, options.sources),
    project: identityProject
  };
}

describe('query-pick', () => {
  it('queryPickTargets 只包含结果层数据源，当前结果页签排最前，空间结果记为 mixed', () => {
    const dltb = makeRun('bgdc_dltb_2025', 'bgdc_dltb', '地类图斑', 'attribute', 'polygon', RESULT_COLORS[0]);
    const xxp = makeRun('csxhjctb_xxp_2025', 'csxhjctb_xxp', '学校点层', 'attribute', 'point', RESULT_COLORS[1]);
    const spatial = makeRun('bgdc_czcdyd_2025', 'bgdc_czcdyd', '城镇村等用地', 'geometry', 'polygon', RESULT_COLORS[2]);

    const targets = queryPickTargets([dltb, xxp, spatial], xxp.key, resourceOf);
    expect(targets.map(t => ({ sourceId: t.sourceId, geometry: t.geometry }))).toStrictEqual([
      { sourceId: `${RESULT_GROUP}-csxhjctb_xxp_2025`, geometry: 'circle' },
      { sourceId: `${RESULT_GROUP}-bgdc_dltb_2025`, geometry: 'fill' },
      { sourceId: `${RESULT_GROUP}-bgdc_czcdyd_2025`, geometry: 'mixed' }
    ]);
    expect(isQueryLabelLayer(`${QUERY_LABELS_GROUP}-bgdc_dltb_2025`)).toBe(true);
    expect(isQueryLabelLayer(`${SELECTION_LABELS_GROUP}-bgdc_dltb_2025`)).toBe(true);
    expect(isQueryLabelLayer(`${RESULT_GROUP}-bgdc_dltb_2025-fill`)).toBe(false);
  });

  it('点在标注文字上时直接返回对应要素；否则按图层优先级汇总全部重叠命中并按距离去重排序', () => {
    const dltb = makeRun('bgdc_dltb_2025', 'bgdc_dltb', '地类图斑', 'attribute', 'polygon', RESULT_COLORS[0]);
    const xxp = makeRun('csxhjctb_xxp_2025', 'csxhjctb_xxp', '学校点层', 'attribute', 'point', RESULT_COLORS[1]);
    const targets = queryPickTargets([dltb, xxp], xxp.key, resourceOf);

    // 1. 直接点在结果标注文字上
    const labelView = fakeView((_area, sources) => {
      if (sources.length === 2) {
        return [
          {
            sourceId: `${RESULT_GROUP}-bgdc_dltb_2025`,
            layerId: `${QUERY_LABELS_GROUP}-bgdc_dltb_2025`,
            properties: { guid: GUID_C, dlmc: '水田' }
          }
        ];
      }
      return [];
    });
    const labelHits = pickQueryResults({ x: 100, y: 100 }, labelView, targets);
    expect(labelHits.map(item => ({ layerCode: item.layerCode, guid: item.guid, distance: item.distance }))).toStrictEqual([
      { layerCode: 'bgdc_dltb_2025', guid: GUID_C, distance: 0 }
    ]);

    // 2. 跨图层重叠：点层有两个命中（按距离排，超 10px 与无 guid 剔除），面层有一个命中
    const bodyView = fakeView((_area, sources) => {
      if (sources.length === 2) {
        return [];
      }
      if (sources[0] === `${RESULT_GROUP}-csxhjctb_xxp_2025`) {
        return [
          {
            sourceId: `${RESULT_GROUP}-csxhjctb_xxp_2025`,
            layerId: `${RESULT_GROUP}-csxhjctb_xxp_2025-point`,
            properties: { guid: GUID_B, name: '较远学校' },
            geometry: { type: 'Point', coordinates: [108, 100] }
          },
          {
            sourceId: `${RESULT_GROUP}-csxhjctb_xxp_2025`,
            layerId: `${RESULT_GROUP}-csxhjctb_xxp_2025-point`,
            properties: { guid: GUID_A, name: '较近学校' },
            geometry: { type: 'Point', coordinates: [103, 100] }
          },
          {
            sourceId: `${RESULT_GROUP}-csxhjctb_xxp_2025`,
            layerId: `${RESULT_GROUP}-csxhjctb_xxp_2025-point`,
            properties: { guid: '0'.repeat(32), name: '超容差学校' },
            geometry: { type: 'Point', coordinates: [115, 100] }
          },
          {
            sourceId: `${RESULT_GROUP}-csxhjctb_xxp_2025`,
            layerId: `${RESULT_GROUP}-csxhjctb_xxp_2025-point`,
            properties: { guid: 'invalid-guid', name: '无有效主键' },
            geometry: { type: 'Point', coordinates: [100, 100] }
          }
        ];
      }
      return [
        {
          sourceId: `${RESULT_GROUP}-bgdc_dltb_2025`,
          layerId: `${RESULT_GROUP}-bgdc_dltb_2025-fill`,
          properties: { guid: GUID_C, dlmc: '旱地' }
        }
      ];
    });
    const hits = pickQueryResults({ x: 100, y: 100 }, bodyView, targets);
    expect(hits.map(item => ({ layerCode: item.layerCode, guid: item.guid, distance: item.distance }))).toStrictEqual([
      { layerCode: 'csxhjctb_xxp_2025', guid: GUID_A, distance: 3 },
      { layerCode: 'csxhjctb_xxp_2025', guid: GUID_B, distance: 8 },
      { layerCode: 'bgdc_dltb_2025', guid: GUID_C, distance: 0 }
    ]);
  });

  it('空间结果 mixed 图层：面仅在点击点严格命中，点按 10px、线按 8px 容差过滤，并合并当页表格属性', () => {
    const spatial = makeRun('bgdc_dltb_2025', 'bgdc_dltb', '地类图斑', 'geometry', 'polygon', RESULT_COLORS[0]);
    const targets = queryPickTargets([spatial], spatial.key, resourceOf);
    const sourceId = `${RESULT_GROUP}-bgdc_dltb_2025`;

    const view = fakeView(area => {
      // 点击点查询（标签 + 严格面）
      if ('x' in area) {
        return [
          {
            sourceId,
            layerId: `${sourceId}-fill`,
            properties: { guid: GUID_A }
          }
        ];
      }
      // 容差框查询（点与线）
      return [
        {
          sourceId,
          layerId: `${sourceId}-line`,
          properties: { guid: GUID_B },
          geometry: { type: 'LineString', coordinates: [[90, 109], [110, 109]] }
        },
        {
          sourceId,
          layerId: `${sourceId}-line`,
          properties: { guid: GUID_C },
          geometry: { type: 'LineString', coordinates: [[90, 106], [110, 106]] }
        }
      ];
    });

    const hits = pickQueryResults({ x: 100, y: 100 }, view, targets, (layerCode, guid) =>
      layerCode === spatial.key && guid === GUID_A ? { guid, dlmc: '水田' } : undefined
    );
    // 距离 9 的线超过 8px 被过滤；面与距离 6 的线留下，且面按距离 0 排前面并带出表格属性 dlmc
    expect(hits.map(item => ({ guid: item.guid, distance: item.distance, dlmc: item.record.dlmc }))).toStrictEqual([
      { guid: GUID_A, distance: 0, dlmc: '水田' },
      { guid: GUID_C, distance: 6, dlmc: undefined }
    ]);
  });

  it('空间结果 mixed 图层跳过 -line 返回的面轮廓，避免面外 10px 内误命中相邻或外部面图斑', () => {
    const spatial = makeRun('bgdc_dltb_2025', 'bgdc_dltb', '地类图斑', 'geometry', 'polygon', RESULT_COLORS[0]);
    const targets = queryPickTargets([spatial], spatial.key, resourceOf);
    const sourceId = `${RESULT_GROUP}-bgdc_dltb_2025`;

    const view = fakeView(area => {
      // 点击在 GUID_A 内部（不在 GUID_B、GUID_C 内部），-fill 仅返回 GUID_A
      if ('x' in area) {
        return [{ sourceId, layerId: `${sourceId}-fill`, properties: { guid: GUID_A } }];
      }
      // 10px 容差框内 -line 抓到了相邻面 GUID_B（Polygon）和 GUID_C（MultiPolygon）的轮廓线
      return [
        {
          sourceId,
          layerId: `${sourceId}-line`,
          properties: { guid: GUID_B },
          geometry: {
            type: 'Polygon',
            coordinates: [[[104, 90], [120, 90], [120, 110], [104, 110], [104, 90]]]
          }
        },
        {
          sourceId,
          layerId: `${sourceId}-line`,
          properties: { guid: GUID_C },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [[[[80, 90], [95, 90], [95, 110], [80, 110], [80, 90]]]]
          }
        }
      ];
    });

    // 仅命中真实包含点击点的 GUID_A，相邻面轮廓不误入候选列表
    const hits = pickQueryResults({ x: 100, y: 100 }, view, targets);
    expect(hits.map(item => item.guid)).toStrictEqual([GUID_A]);
  });
});
