// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { useQueryLayers } from './useQueryLayers';

// 目录里的年份是升序
const PARCEL = { code: 'bgdc_dltb', years: [2023, 2024, 2025] };
const SCHOOL = { code: 'csxhjctb_xxa', years: [2025, 2026] };
const LAKE = { code: 'szy_hp', years: [2024, 2025] };

const keysOf = (layers: ReturnType<typeof useQueryLayers>) => layers.entries.value.map(entry => entry.key);

describe('useQueryLayers：年份标签', () => {
  it('点年份加入，放在最上面并选中；再点移出', () => {
    const layers = useQueryLayers();
    layers.toggleYear('bgdc_dltb', 2025);
    layers.toggleYear('csxhjctb_xxa', 2026);

    expect(keysOf(layers)).toStrictEqual(['csxhjctb_xxa_2026', 'bgdc_dltb_2025']);
    expect(layers.selected.value).toBe('csxhjctb_xxa_2026');

    layers.toggleYear('csxhjctb_xxa', 2026);
    expect(keysOf(layers)).toStrictEqual(['bgdc_dltb_2025']);
    expect(layers.selected.value).toBeNull();
  });

  it('加入时带上资源默认显示的条件；没登记字段的资源没有条件', () => {
    const layers = useQueryLayers();
    layers.toggleYear('bgdc_dltb', 2025);
    layers.toggleYear('szy_hp', 2025);
    const [lake, parcel] = layers.entries.value;

    expect(parcel?.conditions.map(condition => [condition.field.field, condition.value])).toStrictEqual([
      ['DLBM', ['0101', '0102', '0103']]
    ]);
    expect(lake?.conditions).toStrictEqual([]);
    expect(layers.fieldsOf('szy_hp_2025')).toStrictEqual([]);
  });

  it('同一资源的几个年份各是一个图层，条件互不影响', () => {
    const layers = useQueryLayers();
    layers.toggleYear('bgdc_dltb', 2024);
    layers.toggleYear('bgdc_dltb', 2025);
    const [newer, older] = layers.entries.value;
    layers.updateCondition('bgdc_dltb_2025', newer?.conditions[0]?.key ?? -1, { value: ['0101'] });

    expect(layers.entries.value[0]?.conditions[0]?.value).toStrictEqual(['0101']);
    expect(layers.entries.value[1]?.conditions[0]?.value).toStrictEqual(['0101', '0102', '0103']);
    expect(older?.key).toBe('bgdc_dltb_2024');
  });
});

describe('useQueryLayers：资源的全选', () => {
  it('三种状态：没选、选了一部分、全选', () => {
    const layers = useQueryLayers();
    expect(layers.selectionOf(PARCEL)).toBe('none');
    layers.toggleYear('bgdc_dltb', 2024);
    expect(layers.selectionOf(PARCEL)).toBe('some');
    layers.toggleYear('bgdc_dltb', 2023);
    layers.toggleYear('bgdc_dltb', 2025);
    expect(layers.selectionOf(PARCEL)).toBe('all');
  });

  it('没全选时补上缺的年份：整批放在最上面，新的年份在前，选中最上面的', () => {
    const layers = useQueryLayers();
    layers.toggleYear('bgdc_dltb', 2024);
    layers.toggleYear('csxhjctb_xxa', 2026);
    layers.toggleAll(PARCEL);

    expect(keysOf(layers)).toStrictEqual(['bgdc_dltb_2025', 'bgdc_dltb_2023', 'csxhjctb_xxa_2026', 'bgdc_dltb_2024']);
    expect(layers.selected.value).toBe('bgdc_dltb_2025');
  });

  it('全选时全部移出，别的资源不动', () => {
    const layers = useQueryLayers();
    layers.toggleAll(SCHOOL);
    layers.toggleAll(LAKE);
    layers.toggleAll(SCHOOL);

    expect(keysOf(layers)).toStrictEqual(['szy_hp_2025', 'szy_hp_2024']);
    expect(layers.selectionOf(SCHOOL)).toBe('none');
  });
});

function threeLayers() {
  const layers = useQueryLayers();
  layers.toggleYear('a', 2025);
  layers.toggleYear('b', 2025);
  layers.toggleYear('c', 2025);
  return layers;
}

describe('useQueryLayers：排序、显隐、移除', () => {
  it('上移、下移、置顶、置底；到头时不能移', () => {
    const layers = threeLayers();
    expect(layers.canMove('c_2025', 'up')).toBe(false);
    expect(layers.canMove('a_2025', 'bottom')).toBe(false);

    layers.move('a_2025', 'top');
    expect(keysOf(layers)).toStrictEqual(['a_2025', 'c_2025', 'b_2025']);
    layers.move('a_2025', 'down');
    expect(keysOf(layers)).toStrictEqual(['c_2025', 'a_2025', 'b_2025']);
    layers.move('c_2025', 'bottom');
    expect(keysOf(layers)).toStrictEqual(['a_2025', 'b_2025', 'c_2025']);
    layers.move('b_2025', 'up');
    expect(keysOf(layers)).toStrictEqual(['b_2025', 'a_2025', 'c_2025']);
  });

  it('拖到第几位', () => {
    const layers = threeLayers();
    layers.moveTo('c_2025', 2);
    expect(keysOf(layers)).toStrictEqual(['b_2025', 'a_2025', 'c_2025']);
  });

  it('显隐只改这一项；移出选中的项时取消选中；清空', () => {
    const layers = threeLayers();
    layers.setVisible('b_2025', false);
    expect(layers.entries.value.map(entry => entry.visible)).toStrictEqual([true, false, true]);

    layers.select('a_2025');
    layers.remove('a_2025');
    expect(layers.selected.value).toBeNull();

    layers.clear();
    expect(layers.entries.value).toStrictEqual([]);
  });

  it('选中不在列表里的项时不选中', () => {
    const layers = threeLayers();
    layers.select('x_2025');
    expect(layers.selected.value).toBeNull();
  });
});

describe('useQueryLayers：筛选条件', () => {
  it('加过的字段不再出现；加、改、删只改这个图层', () => {
    const layers = useQueryLayers();
    layers.toggleYear('bgdc_dltb', 2025);
    expect(layers.remainingFields('bgdc_dltb_2025').map(field => field.field)).toStrictEqual(['QSXZ', 'QSDWMC']);

    layers.addCondition('bgdc_dltb_2025', 'QSDWMC');
    const added = layers.entries.value[0]?.conditions[1];
    expect(added?.operator).toBe('LIKE');
    layers.updateCondition('bgdc_dltb_2025', added?.key ?? -1, { value: '某村', link: 'OR' });
    expect(layers.entries.value[0]?.conditions[1]).toMatchObject({ value: '某村', link: 'OR' });
    expect(layers.remainingFields('bgdc_dltb_2025').map(field => field.field)).toStrictEqual(['QSXZ']);

    layers.removeCondition('bgdc_dltb_2025', added?.key ?? -1);
    expect(layers.entries.value[0]?.conditions.map(condition => condition.field.field)).toStrictEqual(['DLBM']);
  });

  it('不在列表里的图层、没有的字段：抛错', () => {
    const layers = useQueryLayers();
    layers.toggleYear('bgdc_dltb', 2025);
    expect(() => layers.addCondition('bgdc_dltb_2024', 'QSXZ')).toThrow('图层列表里没有');
    expect(() => layers.addCondition('bgdc_dltb_2025', 'NAME')).toThrow('没有字段');
  });
});
