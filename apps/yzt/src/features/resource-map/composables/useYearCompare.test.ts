// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { nextTick, shallowRef } from 'vue';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import {
  EMPTY_RESOURCE_LAYERS,
  mergeDisplayState,
  type ResourceLayersState,
  withAdded,
  withRemoved,
  withYearAdded
} from '../resource-layers';
import { useYearCompare } from './useYearCompare';

const CATALOG = buildCatalog([
  { code: null, name: '测试', children: [{ code: 'hydl', name: '水域线层', geoType: 'Line', yearList: [2023, 2024, 2025] }] }
]);

// 三个资源：a 有 2021～2025，b 有 2022～2024，c 只有 2025
const THREE = buildCatalog([
  {
    code: null,
    name: '测试',
    children: [
      { code: 'a', name: '甲', geoType: 'Polygon', yearList: [2021, 2022, 2025] },
      { code: 'b', name: '乙', geoType: 'Polygon', yearList: [2022, 2024] },
      { code: 'c', name: '丙', geoType: 'Point', yearList: [2025] }
    ]
  }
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

  it('两侧的年份卡：叠加时没有，卷帘时按一侧列出资源和年份，改成两侧的年份不列', () => {
    const compare = useYearCompare({ state: twoYears });
    expect(compare.sideEntries.value).toStrictEqual({ left: [], right: [] });

    compare.setMode('swipe');
    expect(compare.sideEntries.value).toStrictEqual({
      left: [{ code: 'hydl', name: '水域线层', year: 2023 }],
      right: [{ code: 'hydl', name: '水域线层', year: 2025 }]
    });

    compare.setSide('hydl', 2023, 'both');
    expect(compare.sideEntries.value.left).toStrictEqual([]);
  });

  it('年份卡按年份从早到晚，同一年按图层的顺序；只画一年的资源不列', () => {
    const state = withAdded(mergeDisplayState(EMPTY_RESOURCE_LAYERS, THREE), ['a', 'b', 'c']);
    const add = (code: string, years: readonly number[]) => {
      const resource = required(THREE.resources.get(code), code);
      let display = required(state.displays.get(code), code);
      for (const year of years) {
        display = withYearAdded(display, resource, year);
      }
      return [code, display] as const;
    };
    // a 画着 2025、2022、2021，b 画着 2024、2022，c 只有 2025
    const displays = new Map([add('a', [2022, 2021]), add('b', [2022]), add('c', [])]);
    const compare = useYearCompare({ state: () => ({ ...state, displays }) });
    compare.setMode('swipe');

    const pairs = (side: 'left' | 'right') => compare.sideEntries.value[side].map(({ code, year }) => `${code}${year}`);
    expect(pairs('left')).toStrictEqual(['a2021', 'a2022', 'b2022']);
    expect(pairs('right')).toStrictEqual(['b2024', 'a2025']);
  });

  it('年份卡默认收起，两侧一起展开', () => {
    const compare = useYearCompare({ state: twoYears });
    expect(compare.tagsOpen.value).toBe(false);
    compare.setTagsOpen(true);
    expect(compare.tagsOpen.value).toBe(true);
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

  it('图层都移出后退出卷帘、回到叠加，再加图层时也是叠加；只是都隐藏时照旧卷帘', async () => {
    const state = shallowRef(twoYears());
    const compare = useYearCompare({ state: () => state.value });
    compare.setMode('swipe');
    const hydl = required(state.value.displays.get('hydl'), '水域线层的显示状态');
    state.value = { ...state.value, displays: new Map([['hydl', { ...hydl, checked: false }]]) };
    await nextTick();
    expect(compare.swiping.value).toBe(true);

    state.value = withRemoved(twoYears(), ['hydl']);
    expect(compare.swiping.value).toBe(false);
    expect(compare.clipPosition.value).toBeNull();
    await nextTick();
    expect(compare.mode.value).toBe('overlay');

    state.value = twoYears();
    await nextTick();
    expect(compare.swiping.value).toBe(false);
  });
});
