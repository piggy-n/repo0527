import { describe, expect, it } from 'vitest';
import { SWIPE_LAYER_PREFIX, SwipeClip, type SwipeClipMap, swipeRuns, swipeScissor, swipeSideOf } from './swipe-clip';

const SIDES: Record<string, 'left' | 'right'> = { a: 'left', b: 'left', c: 'right', e: 'right' };
const sideOf = (id: string) => SIDES[id] ?? null;

// 记下图层顺序的假地图：addLayer 插在 beforeId 下面，没有时在最上面
function fakeMap(order: string[]): SwipeClipMap & { order: string[]; repaints: number } {
  const map = {
    order,
    repaints: 0,
    addLayer(layer: { id: string }, beforeId?: string) {
      const index = beforeId === undefined ? map.order.length : map.order.indexOf(beforeId);
      map.order.splice(index, 0, layer.id);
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

describe('swipeSideOf', () => {
  it('只认 metadata 里的 left、right', () => {
    expect(swipeSideOf({ metadata: { 'mx:swipe': 'left' } })).toBe('left');
    expect(swipeSideOf({ metadata: { 'mx:swipe': 'both' } })).toBeNull();
    expect(swipeSideOf({ metadata: { other: 1 } })).toBeNull();
    expect(swipeSideOf({})).toBeNull();
  });
});

describe('swipeRuns', () => {
  it('连着的同一侧并成一段，中间夹着别的图层就断开，裁剪图层不算', () => {
    expect(swipeRuns(['base', 'a', 'b', 'c', 'd', 'e', `${SWIPE_LAYER_PREFIX}0-end`], sideOf)).toStrictEqual([
      { side: 'left', first: 'a', last: 'b' },
      { side: 'right', first: 'c', last: 'c' },
      { side: 'right', first: 'e', last: 'e' }
    ]);
  });
});

describe('swipeScissor', () => {
  it('左侧从 0 到分隔条，右侧从分隔条到边上；位置限在 0 到 1', () => {
    expect(swipeScissor('left', 0.25, 800, 600)).toStrictEqual([0, 0, 200, 600]);
    expect(swipeScissor('right', 0.25, 800, 600)).toStrictEqual([200, 0, 600, 600]);
    expect(swipeScissor('right', 2, 800, 600)).toStrictEqual([800, 0, 0, 600]);
  });
});

describe('SwipeClip', () => {
  it('每段前后各插一个裁剪图层；不卷帘、带地形时撤下', () => {
    const map = fakeMap(['base', 'a', 'b', 'd', 'c']);
    const clip = new SwipeClip(map);
    clip.sync(true, sideOf);
    expect(map.order).toStrictEqual(['base', 'a', 'b', 'd', 'c']);

    expect(clip.setPosition(0.5)).toBe(true);
    clip.sync(true, sideOf);
    expect(map.order).toStrictEqual([
      'base',
      'mx-swipe-0-begin',
      'a',
      'b',
      'mx-swipe-0-end',
      'd',
      'mx-swipe-1-begin',
      'c',
      'mx-swipe-1-end'
    ]);

    clip.sync(false, sideOf);
    expect(map.order).toStrictEqual(['base', 'a', 'b', 'd', 'c']);
  });

  it('挪分隔条只重画；图层没变时不重插', () => {
    const map = fakeMap(['a', 'c']);
    const clip = new SwipeClip(map);
    clip.setPosition(0.5);
    clip.sync(true, sideOf);
    const before = [...map.order];
    const repaints = map.repaints;
    expect(clip.setPosition(0.7)).toBe(false);
    clip.sync(true, sideOf);
    expect(map.order).toStrictEqual(before);
    expect(map.repaints).toBe(repaints + 1);
  });

  it('图层变了按新的顺序重插；整体重建以后忘掉已经没有的', () => {
    const map = fakeMap(['a', 'c']);
    const clip = new SwipeClip(map);
    clip.setPosition(0.5);
    clip.sync(true, sideOf);
    map.order.push('b');
    clip.sync(true, sideOf);
    expect(map.order.filter(id => !id.startsWith(SWIPE_LAYER_PREFIX))).toStrictEqual(['a', 'c', 'b']);
    expect(map.order).toHaveLength(9);

    map.order = ['a'];
    clip.forget();
    clip.sync(true, sideOf);
    expect(map.order).toStrictEqual(['mx-swipe-0-begin', 'a', 'mx-swipe-0-end']);
  });
});
