// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { EMPTY_CONDITIONS, withMatch } from '../conditions';
import { MAX_QUERY_OBJECTS, RESULT_COLORS } from '../result-layers';
import { useQueryLayers } from './useQueryLayers';

// 目录里的年份是升序
const PARCEL = { code: 'bgdc_dltb', years: [2023, 2024, 2025] };

const keysOf = (layers: ReturnType<typeof useQueryLayers>) => layers.entries.value.map(entry => entry.key);

describe('useQueryLayers', () => {
  it('点年份加入，放在最上面并成为当前对象；再点移出，当前换成第一个', () => {
    const layers = useQueryLayers();
    layers.toggleYear('bgdc_dltb', 2025);
    layers.toggleYear('csxhjctb_xxa', 2026);

    expect(keysOf(layers)).toStrictEqual(['csxhjctb_xxa_2026', 'bgdc_dltb_2025']);
    expect(layers.current.value).toBe('csxhjctb_xxa_2026');

    layers.toggleYear('csxhjctb_xxa', 2026);
    expect(keysOf(layers)).toStrictEqual(['bgdc_dltb_2025']);
    expect(layers.current.value).toBe('bgdc_dltb_2025');

    layers.clear();
    expect(layers.current.value).toBeNull();
  });

  it('最多 8 个查询对象：超过时不加、报 full；资源这一行整批超过时一个也不加', () => {
    const layers = useQueryLayers();
    expect(MAX_QUERY_OBJECTS).toBe(8);
    for (let year = 2015; year < 2022; year++) {
      expect(layers.toggleYear('bgdc_dltb', year)).toBe('done');
    }
    expect(layers.toggleAll(PARCEL)).toBe('full');
    expect(keysOf(layers)).toHaveLength(7);

    expect(layers.toggleYear('csxhjctb_xxa', 2026)).toBe('done');
    expect(layers.toggleYear('csxhjctb_xxp', 2022)).toBe('full');
    expect(keysOf(layers)).toHaveLength(8);
    // 移出不受上限影响
    expect(layers.toggleYear('csxhjctb_xxa', 2026)).toBe('done');
    expect(keysOf(layers)).toHaveLength(7);
  });

  it('每个对象加入时分一种没用过的颜色，调顺序不变，移出后空出来给下一个', () => {
    const layers = useQueryLayers();
    const colorsOf = () => layers.entries.value.map(entry => [entry.key, entry.color]);
    const [first, second, third] = RESULT_COLORS;
    layers.toggleYear('bgdc_dltb', 2025);
    layers.toggleYear('csxhjctb_xxa', 2026);
    layers.moveTo('bgdc_dltb_2025', 0);
    expect(colorsOf()).toStrictEqual([
      ['bgdc_dltb_2025', first],
      ['csxhjctb_xxa_2026', second]
    ]);

    layers.remove('bgdc_dltb_2025');
    layers.toggleYear('csxhjctb_xxp', 2022);
    layers.toggleYear('csxhjctb_hydl', 2025);
    expect(colorsOf()).toStrictEqual([
      ['csxhjctb_hydl_2025', third],
      ['csxhjctb_xxp_2022', first],
      ['csxhjctb_xxa_2026', second]
    ]);
  });

  it('资源这一行：没全选时把缺的年份放到最上面（新的在前），全选时全部移出', () => {
    const layers = useQueryLayers();
    layers.toggleYear('bgdc_dltb', 2024);
    expect(layers.selectionOf(PARCEL)).toBe('some');

    layers.toggleAll(PARCEL);
    expect(keysOf(layers)).toStrictEqual(['bgdc_dltb_2025', 'bgdc_dltb_2023', 'bgdc_dltb_2024']);
    expect(layers.selectionOf(PARCEL)).toBe('all');

    layers.toggleAll(PARCEL);
    expect(keysOf(layers)).toStrictEqual([]);
  });

  it('拖动排序、设当前对象；不在列表里的不能设为当前', () => {
    const layers = useQueryLayers();
    layers.toggleAll(PARCEL);
    layers.moveTo('bgdc_dltb_2023', 0);
    expect(keysOf(layers)).toStrictEqual(['bgdc_dltb_2023', 'bgdc_dltb_2025', 'bgdc_dltb_2024']);

    layers.setCurrent('bgdc_dltb_2024');
    layers.setCurrent('csxhjctb_xxa_2026');
    expect(layers.current.value).toBe('bgdc_dltb_2024');
  });

  it('条件各对象各自的；清掉条件时都回到空的', () => {
    const layers = useQueryLayers();
    layers.toggleAll(PARCEL);
    const or = withMatch(EMPTY_CONDITIONS, 'OR');
    layers.setConditions('bgdc_dltb_2023', or);
    expect(layers.entries.value.map(entry => entry.conditions)).toStrictEqual([
      EMPTY_CONDITIONS,
      EMPTY_CONDITIONS,
      or
    ]);
  });
});
