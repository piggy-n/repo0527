// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  CLIP_MASK_METADATA_KEY,
  isClipMaskLayer,
  REGION_CLIP_LAYER_PREFIX,
  RegionMaskClip,
  type RegionClipMap,
  regionClipPlacement
} from './region-mask-clip';
import { SWIPE_METADATA_KEY, SwipeClip, type SwipeClipMap, swipeSideOf } from './swipe-clip';

function fakeMap(order: string[]): RegionClipMap & SwipeClipMap & { order: string[]; repaints: number } {
  const map = {
    order,
    repaints: 0,
    addLayer(layer: { id: string }, beforeId?: string) {
      const index = beforeId === undefined ? map.order.length : map.order.indexOf(beforeId);
      map.order.splice(index, 0, layer.id);
    },
    moveLayer(id: string, beforeId?: string) {
      const from = map.order.indexOf(id);
      if (from === -1) {
        return;
      }
      map.order.splice(from, 1);
      const to = beforeId === undefined ? map.order.length : map.order.indexOf(beforeId);
      map.order.splice(to === -1 ? map.order.length : to, 0, id);
    },
    removeLayer(id: string) {
      map.order = map.order.filter(item => item !== id);
    },
    getLayersOrder: () => [...map.order],
    triggerRepaint() {
      map.repaints += 1;
    }
  };
  return map;
}

describe('isClipMaskLayer', () => {
  it('只认 metadata 里值为 true 的 mx:clip-mask', () => {
    expect(isClipMaskLayer({ metadata: { [CLIP_MASK_METADATA_KEY]: true } })).toBe(true);
    expect(isClipMaskLayer({ metadata: { [CLIP_MASK_METADATA_KEY]: false } })).toBe(false);
    expect(isClipMaskLayer({ metadata: { other: 1 } })).toBe(false);
    expect(isClipMaskLayer({})).toBe(false);
  });
});

describe('regionClipPlacement', () => {
  it('按底图末尾和掩码图层计算三个合成层的插入点，忽略已有的合成层', () => {
    const order = [
      'basemap-bg',
      'basemap-vec',
      `${REGION_CLIP_LAYER_PREFIX}capture-base`,
      'resources-a',
      'mx-scene-3d',
      'region-clip-mask',
      `${REGION_CLIP_LAYER_PREFIX}composite`,
      'basemap-labels'
    ];
    expect(regionClipPlacement(order, 'region-clip-mask', 'basemap-vec')).toStrictEqual({
      captureBaseBefore: 'resources-a',
      captureSceneBefore: 'region-clip-mask',
      compositeBefore: 'basemap-labels'
    });
  });

  it('业务图层为空但有三维模型层时，capture-base 插在三维模型层之前包住它', () => {
    const order = ['basemap-bg', 'mx-scene-3d', 'region-clip-mask', 'basemap-labels'];
    expect(regionClipPlacement(order, 'region-clip-mask', 'basemap-bg')).toStrictEqual({
      captureBaseBefore: 'mx-scene-3d',
      captureSceneBefore: 'region-clip-mask',
      compositeBefore: 'basemap-labels'
    });
  });

  it('没有底图起点或起点不在掩码下面时，capture-base 退到最底层；掩码不在地图中返回 null', () => {
    expect(regionClipPlacement(['resources-a', 'region-clip-mask'], 'region-clip-mask', undefined)).toStrictEqual({
      captureBaseBefore: 'resources-a',
      captureSceneBefore: 'region-clip-mask',
      compositeBefore: undefined
    });
    expect(regionClipPlacement(['basemap-bg', 'resources-a'], 'region-clip-mask', 'basemap-bg')).toBeNull();
  });
});

describe('RegionMaskClip', () => {
  it('有掩码时插三个合成层；顺序未变时不重插；关闭或无掩码时撤下', () => {
    const map = fakeMap(['basemap-bg', 'basemap-vec', 'resources-a', 'region-clip-mask', 'basemap-labels']);
    const addSpy = vi.spyOn(map, 'addLayer');
    using clip = new RegionMaskClip(map, () => false, vi.fn<(error: unknown) => void>());

    clip.sync(true, 'region-clip-mask', 'basemap-vec');
    expect(map.order).toStrictEqual([
      'basemap-bg',
      'basemap-vec',
      `${REGION_CLIP_LAYER_PREFIX}capture-base`,
      'resources-a',
      `${REGION_CLIP_LAYER_PREFIX}capture-scene`,
      'region-clip-mask',
      `${REGION_CLIP_LAYER_PREFIX}composite`,
      'basemap-labels'
    ]);
    expect(addSpy).toHaveBeenCalledTimes(3);

    // 再次同步且顺序不变时不重插
    clip.sync(true, 'region-clip-mask', 'basemap-vec');
    expect(addSpy).toHaveBeenCalledTimes(3);

    // 撤下掩码或禁用时清除三个合成层
    clip.sync(false, 'region-clip-mask', 'basemap-vec');
    expect(map.order).toStrictEqual(['basemap-bg', 'basemap-vec', 'resources-a', 'region-clip-mask', 'basemap-labels']);
  });

  it('整体重建 forget 后重新插入三个合成层', () => {
    const map = fakeMap(['basemap-bg', 'resources-a', 'region-clip-mask']);
    using clip = new RegionMaskClip(map, () => false, vi.fn<(error: unknown) => void>());

    clip.sync(true, 'region-clip-mask', 'basemap-bg');
    map.order = ['basemap-bg', 'resources-a', 'region-clip-mask'];
    clip.forget();
    clip.sync(true, 'region-clip-mask', 'basemap-bg');

    expect(map.order).toStrictEqual([
      'basemap-bg',
      `${REGION_CLIP_LAYER_PREFIX}capture-base`,
      'resources-a',
      `${REGION_CLIP_LAYER_PREFIX}capture-scene`,
      'region-clip-mask',
      `${REGION_CLIP_LAYER_PREFIX}composite`
    ]);
  });

  it('与 SwipeClip 协同：capture-base 始终在卷帘层之前，capture-scene 在卷帘层之后', () => {
    const map = fakeMap(['basemap-bg', 'biz-left', 'biz-right', 'region-clip-mask', 'basemap-labels']);
    const swipe = new SwipeClip(map);
    using regionClip = new RegionMaskClip(map, () => false, vi.fn<(error: unknown) => void>());
    const sides = new Map<string, 'left' | 'right' | null>([
      ['biz-left', swipeSideOf({ metadata: { [SWIPE_METADATA_KEY]: 'left' } })],
      ['biz-right', swipeSideOf({ metadata: { [SWIPE_METADATA_KEY]: 'right' } })]
    ]);

    swipe.setPosition(0.5);
    swipe.sync(true, id => sides.get(id) ?? null);
    regionClip.sync(true, 'region-clip-mask', 'basemap-bg');

    expect(map.order).toStrictEqual([
      'basemap-bg',
      `${REGION_CLIP_LAYER_PREFIX}capture-base`,
      'mx-swipe-0-begin',
      'biz-left',
      'mx-swipe-0-end',
      'mx-swipe-1-begin',
      'biz-right',
      'mx-swipe-1-end',
      `${REGION_CLIP_LAYER_PREFIX}capture-scene`,
      'region-clip-mask',
      `${REGION_CLIP_LAYER_PREFIX}composite`,
      'basemap-labels'
    ]);

    // 切换卷帘左右侧后再次同步：两个适配器顺序依然正确嵌套
    sides.set('biz-left', 'right');
    sides.set('biz-right', 'left');
    swipe.sync(true, id => sides.get(id) ?? null);
    regionClip.sync(true, 'region-clip-mask', 'basemap-bg');

    expect(map.order.indexOf(`${REGION_CLIP_LAYER_PREFIX}capture-base`)).toBeLessThan(
      map.order.indexOf('mx-swipe-0-begin')
    );
    expect(map.order.indexOf('mx-swipe-1-end')).toBeLessThan(
      map.order.indexOf(`${REGION_CLIP_LAYER_PREFIX}capture-scene`)
    );
  });

  it('三个合成层已在地图上时，业务图层增删或卷帘重排只用 moveLayer 调序，不销毁重建图层', () => {
    const map = fakeMap(['basemap-bg', 'resources-a', 'region-clip-mask', 'basemap-labels']);
    const addSpy = vi.spyOn(map, 'addLayer');
    const removeSpy = vi.spyOn(map, 'removeLayer');
    const moveSpy = vi.spyOn(map, 'moveLayer');
    using clip = new RegionMaskClip(map, () => false, vi.fn<(error: unknown) => void>());

    clip.sync(true, 'region-clip-mask', 'basemap-bg');
    expect(addSpy).toHaveBeenCalledTimes(3);
    expect(removeSpy).toHaveBeenCalledTimes(0);

    // 模拟在底图末尾与 capture-base 之间插入新业务层、以及在 capture-scene 与掩码之间插入图层（同增量 diff / 卷帘）：
    // sync 通过 moveLayer 归位，不触发 remove/add
    map.order.splice(map.order.indexOf('basemap-bg') + 1, 0, 'resources-b');
    map.order.splice(map.order.indexOf('region-clip-mask'), 0, 'resources-c');
    addSpy.mockClear();
    clip.sync(true, 'region-clip-mask', 'basemap-bg');

    expect(addSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(moveSpy).toHaveBeenCalledTimes(3);
    expect(map.order).toStrictEqual([
      'basemap-bg',
      `${REGION_CLIP_LAYER_PREFIX}capture-base`,
      'resources-b',
      'resources-a',
      'resources-c',
      `${REGION_CLIP_LAYER_PREFIX}capture-scene`,
      'region-clip-mask',
      `${REGION_CLIP_LAYER_PREFIX}composite`,
      'basemap-labels'
    ]);

    // 模拟业务图层全部移出（captureBaseBefore === captureSceneBefore === region-clip-mask）同样精确归位
    map.removeLayer('resources-a');
    map.removeLayer('resources-b');
    map.removeLayer('resources-c');
    removeSpy.mockClear();
    clip.sync(true, 'region-clip-mask', 'basemap-bg');
    expect(addSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(map.order).toStrictEqual([
      'basemap-bg',
      `${REGION_CLIP_LAYER_PREFIX}capture-base`,
      `${REGION_CLIP_LAYER_PREFIX}capture-scene`,
      'region-clip-mask',
      `${REGION_CLIP_LAYER_PREFIX}composite`,
      'basemap-labels'
    ]);
  });
});
