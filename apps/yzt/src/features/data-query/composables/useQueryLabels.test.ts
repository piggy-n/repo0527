// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { effectScope, nextTick, ref, shallowRef } from 'vue';
import type { Resource } from '@/shared/resource-catalog/catalog';
import type { QueryRequest } from '../api';
import { QUERY_LABELS_GROUP, SELECTION_LABELS_GROUP } from '../query-labels';
import { PREVIEW_GROUP, RESULT_COLORS, RESULT_GROUP } from '../result-layers';
import type { QueryMode } from './useDataQuery';
import { useQueryLabels } from './useQueryLabels';
import { useQueryLayers } from './useQueryLayers';
import type { LayerRun } from './useQueryResults';
import type { LocatedFeature } from './useResultFeatureDetail';

const DLTB: Resource = {
  code: 'bgdc_dltb',
  name: '地类图斑',
  geometry: 'fill',
  years: [2022, 2025],
  categoryId: '土地资源',
  index: 0
};
const UNLABELED: Resource = {
  code: 'bgdc_ccwjq',
  name: '城乡结合区',
  geometry: 'fill',
  years: [2025],
  categoryId: '土地资源',
  index: 1
};
const RESOURCES = new Map<string, Resource>([
  [DLTB.code, DLTB],
  [UNLABELED.code, UNLABELED]
]);

function setup() {
  const scope = effectScope();
  const mode = ref<QueryMode>('query');
  const runs = shallowRef<readonly LayerRun[]>([]);
  const selected = shallowRef<LocatedFeature | null>(null);
  const layers = useQueryLayers();
  const labels = scope.run(() =>
    useQueryLabels({
      mode,
      layers,
      results: { runs },
      detail: { selected },
      resourceOf: code => RESOURCES.get(code)
    })
  );
  if (!labels) {
    throw new Error('useQueryLabels 创建失败');
  }
  return { scope, mode, layers, runs, selected, labels };
}

function makeRun(key: string, code: string, year: number, request: QueryRequest): LayerRun {
  return {
    key,
    code,
    year,
    resourceName: code,
    source: 'query',
    label: `${code} ${year}`,
    fileName: `${code}-${year}`,
    shape: 'polygon',
    request,
    color: RESULT_COLORS[0],
    summary: { scope: { option: 'region', text: '江苏省' }, match: 'AND', clauses: [] }
  };
}

describe('useQueryLabels', () => {
  it('按查询对象（资源_年份）独立开关与样式配置，预览色不影响已确认值，移出对象后自动清理', async () => {
    const { scope, layers, labels } = setup();
    layers.toggleYear('bgdc_dltb', 2022);
    layers.toggleYear('bgdc_dltb', 2025);

    labels.setLabeled('bgdc_dltb_2025', true);
    labels.setLabel('bgdc_dltb_2025', { field: 'dlbm', size: 16 });

    expect(labels.targetOf('bgdc_dltb_2025').labeled).toBe(true);
    expect(labels.targetOf('bgdc_dltb_2025').label).toMatchObject({ field: 'dlbm', size: 16 });
    expect(labels.targetOf('bgdc_dltb_2025').customized).toBe(true);
    // 同资源 2022 年份保持独立关闭与默认配置
    expect(labels.targetOf('bgdc_dltb_2022').labeled).toBe(false);
    expect(labels.targetOf('bgdc_dltb_2022').label).toMatchObject({ field: 'dlmc', size: 12 });
    expect(labels.deriveLabelsGroup().layers.map(layer => layer.id)).toStrictEqual([`${QUERY_LABELS_GROUP}-bgdc_dltb_2025`]);

    // 拖动取色器预览实时作用于推导图层，不写入 targetOf().label
    labels.previewColor('bgdc_dltb_2025', 'color', '#FF0000');
    expect(labels.targetOf('bgdc_dltb_2025').label?.color).toBe('#1F2937');
    expect(labels.deriveLabelsGroup().layers[0]?.paint).toMatchObject({ 'text-color': 'rgba(255, 0, 0, 1)' });

    // 取消预览回到原色；恢复默认清掉样式覆盖但保留开启状态
    labels.clearPreview('bgdc_dltb_2025');
    expect(labels.deriveLabelsGroup().layers[0]?.paint).toMatchObject({ 'text-color': '#1F2937' });
    labels.resetLabel('bgdc_dltb_2025');
    expect(labels.targetOf('bgdc_dltb_2025').labeled).toBe(true);
    expect(labels.targetOf('bgdc_dltb_2025').customized).toBe(false);
    expect(labels.targetOf('bgdc_dltb_2025').label).toMatchObject({ field: 'dlmc', size: 12 });

    // 移出对象后自动释放该对象的会话内标注状态
    layers.remove('bgdc_dltb_2025');
    await nextTick();
    expect(labels.state.value.has('bgdc_dltb_2025')).toBe(false);
    expect(labels.deriveLabelsGroup().layers).toStrictEqual([]);
    scope.stop();
  });

  it('预览 → 空间结果暂停并保留配置 → 清空结果或属性查询自动恢复，并支持定位加强标注', () => {
    const { scope, layers, runs, selected, labels } = setup();
    layers.toggleYear('bgdc_dltb', 2025);
    const entry = layers.entries.value[0];
    if (!entry) {
      throw new Error('缺少查询对象');
    }

    labels.setLabeled('bgdc_dltb_2025', true);
    expect(labels.deriveLabelsGroup().layers[0]).toMatchObject({ source: `${PREVIEW_GROUP}-bgdc_dltb_2025` });

    // 提交空间查询：暂停渲染但保留 labeled 状态，可用态切为 paused
    runs.value = [
      makeRun('bgdc_dltb_2025', 'bgdc_dltb', 2025, {
        kind: 'geometry',
        layerCode: 'bgdc_dltb_2025',
        geometry: '{}',
        bounds: [118, 31, 119, 32],
        conditions: ''
      })
    ];
    expect(labels.deriveLabelsGroup().layers).toStrictEqual([]);
    expect(labels.availabilityOf(entry)).toStrictEqual({
      kind: 'paused',
      labeled: true,
      tip: '空间查询结果暂不支持标注'
    });

    // 切换为属性查询：自动恢复并绑定 query-result 数据源
    runs.value = [
      makeRun('bgdc_dltb_2025', 'bgdc_dltb', 2025, {
        kind: 'attribute',
        layerCode: 'bgdc_dltb_2025',
        xzqdm: '320100',
        conditions: ''
      })
    ];
    expect(labels.deriveLabelsGroup().layers[0]).toMatchObject({ source: `${RESULT_GROUP}-bgdc_dltb_2025` });

    // 结果定位查看要素时输出加强标注
    const guid = 'c'.repeat(32);
    selected.value = {
      layerCode: 'bgdc_dltb_2025',
      resourceCode: 'bgdc_dltb',
      resourceName: '地类图斑',
      year: 2025,
      guid,
      record: {}
    };
    expect(labels.deriveSelectionLabelsGroup().layers.map(layer => layer.id)).toStrictEqual([
      `${SELECTION_LABELS_GROUP}-bgdc_dltb_2025`
    ]);

    scope.stop();
  });

  it('无标注字段的资源设置标注时抛错', () => {
    const { scope, layers, labels } = setup();
    layers.toggleYear('bgdc_ccwjq', 2025);

    expect(() => labels.setLabeled('bgdc_ccwjq_2025', true)).toThrow('没有可标注的字段');
    scope.stop();
  });
});
