// @vitest-environment node
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODEL_LABEL,
  modelLabelLayerId,
  modelLabelsGroup,
  type ModelLabelTarget,
  nextModelLabelOverride,
  resolveModelLabel
} from './model-labels';

const target = (id: string, name: string, label = DEFAULT_MODEL_LABEL): ModelLabelTarget => ({
  model: { id, name },
  center: [117.18, 34.26],
  label
});

describe('三维模型的名称（ADR 0194）', () => {
  it('默认中粗 14 号、15 级起、不限最大级别；覆盖只记和默认不同的项，颜色按格式规范化，级别反了时最大跟着最小', () => {
    expect(resolveModelLabel(undefined)).toStrictEqual(DEFAULT_MODEL_LABEL);
    expect(DEFAULT_MODEL_LABEL).toMatchObject({ font: 'semibold', size: 14, minzoom: 15, maxzoom: 20 });
    expect(nextModelLabelOverride({ size: 18 }, { font: 'semibold', color: '#0B4A78' })).toStrictEqual({
      size: 18,
      color: 'rgba(11, 74, 120, 1)'
    });
    expect(nextModelLabelOverride({ size: 18 }, { size: 14 })).toStrictEqual({});
    // 大小写或 rgb 写法和默认颜色相同时不记覆盖
    expect(
      nextModelLabelOverride({ color: 'rgba(11, 74, 120, 1)' }, { color: 'rgb(31, 41, 55)', haloColor: '#ffffff' })
    ).toStrictEqual({});
    expect(resolveModelLabel({ minzoom: 17, maxzoom: 12 })).toMatchObject({ minzoom: 17, maxzoom: 17 });
  });

  it('一个模型一层，按 id 取数据源里自己的点；列表上面的模型画在上面（先占位），样式合法', () => {
    const group = modelLabelsGroup([
      target('xz-gc', '彭城广场'),
      target('wx-jkq', '经开区', { ...DEFAULT_MODEL_LABEL, size: 18, maxzoom: 17, overlap: true })
    ]);

    expect(group.layers.map(layer => layer.id)).toStrictEqual([
      modelLabelLayerId('wx-jkq'),
      modelLabelLayerId('xz-gc')
    ]);
    expect(group.layers[0]).toMatchObject({
      minzoom: 15,
      maxzoom: 18,
      filter: ['==', ['get', 'id'], 'wx-jkq'],
      layout: { 'text-size': 18, 'text-allow-overlap': true, 'text-field': ['get', 'name'] }
    });
    expect(group.layers[1]).not.toHaveProperty('maxzoom');
    const errors = validateStyleMin({ version: 8, sources: group.sources, layers: [...group.layers] });
    expect(errors).toStrictEqual([]);
  });

  it('没有要标的模型时是空分组，没有数据源', () => {
    expect(modelLabelsGroup([])).toStrictEqual({ sources: {}, layers: [] });
  });
});
