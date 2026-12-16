// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { shallowRef } from 'vue';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import {
  EMPTY_RESOURCE_LAYERS,
  mergeDisplayState,
  type ResourceLayersState,
  withAdded,
  withYearAdded
} from '../resource-layers';
import { useYearCompare } from './useYearCompare';

const CATALOG = buildCatalog([
  { code: null, name: '测试', children: [{ code: 'hydl', name: '水域线层', geoType: 'Line', yearList: [2023, 2024, 2025] }] }
]);

// 水域线层加进来、勾上 2023 年：画着 2025、2023 两年
function twoYears(): ResourceLayersState {
  const state = withAdded(mergeDisplayState(EMPTY_RESOURCE_LAYERS, CATALOG), ['hydl']);
  const display = required(state.displays.get('hydl'), '水域线层的显示状态');
  const resource = required(CATALOG.resources.get('hydl'), '水域线层');
  return { ...state, displays: new Map([['hydl', withYearAdded(display, resource, 2023)]]) };
}

describe('useYearCompare', () => {
  it('叠加时没有一侧、没有分隔条；卷帘时最新的一年在右、其余在左', () => {
    const compare = useYearCompare({ state: twoYears });
    expect(compare.swipeSideOf()).toBeUndefined();
    expect(compare.clipPosition.value).toBeNull();

    compare.setMode('swipe');
    const sideOf = required(compare.swipeSideOf(), '卷帘的一侧');
    expect([sideOf('hydl', 2025), sideOf('hydl', 2023)]).toStrictEqual(['right', 'left']);
    expect(compare.clipPosition.value).toBe(0.5);
  });

  it('改一年的一侧，改回默认时不再记着', () => {
    const compare = useYearCompare({ state: twoYears });
    compare.setMode('swipe');
    compare.setSide('hydl', 2023, 'both');
    expect(compare.sideOf('hydl', 2023)).toBe('both');
    compare.setSide('hydl', 2023, 'left');
    expect(compare.sideOf('hydl', 2023)).toBe('left');
  });

  it('分隔条两侧的年份：叠加时没有，卷帘时按一侧列出，改成两侧的年份不列', () => {
    const compare = useYearCompare({ state: twoYears });
    expect(compare.sideYears.value).toStrictEqual({ left: [], right: [] });

    compare.setMode('swipe');
    expect(compare.sideYears.value).toStrictEqual({ left: [2023], right: [2025] });

    compare.setSide('hydl', 2023, 'both');
    expect(compare.sideYears.value).toStrictEqual({ left: [], right: [2025] });
  });

  it('分隔条限在 0 到 1', () => {
    const compare = useYearCompare({ state: twoYears });
    compare.setPosition(1.4);
    expect(compare.position.value).toBe(1);
    compare.setPosition(-1);
    expect(compare.position.value).toBe(0);
  });

  it('被挡住（三维开着地形）时按叠加画，不能选卷帘；不挡了回到选过的卷帘', () => {
    const blocked = shallowRef(false);
    const compare = useYearCompare({ state: twoYears, blocked: () => blocked.value });
    compare.setMode('swipe');
    blocked.value = true;
    expect(compare.swiping.value).toBe(false);
    expect(compare.swipeSideOf()).toBeUndefined();
    expect(compare.clipPosition.value).toBeNull();
    expect(() => compare.setMode('swipe')).toThrow('三维开着地形时不能卷帘');

    blocked.value = false;
    expect(compare.swiping.value).toBe(true);
  });
});
