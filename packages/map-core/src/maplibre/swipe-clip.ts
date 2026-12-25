import type { LayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { CustomLayerInterface } from 'maplibre-gl';
import { REGION_CLIP_LAYER_PREFIX } from './region-mask-clip';

// 卷帘（ADR 0195 第 2 节）：样式里标了一侧的图层只画在分隔条的那一边。MapLibre 不管 SCISSOR_TEST（只有调试画框用它），
// 连着的同一侧图层前后各插一个自定义图层，前一个打开裁剪、后一个关上；自定义图层只在半透明那一趟画，
// 所以只画一侧的面不能完全不透明（拥有者把不透明度限在 0.999）。带地形时 fill、line 先画进瓦片纹理，裁剪会让整层消失，
// 这时不裁（页面让卷帘按钮灰着）

/** 图层 metadata 里一侧的键：值是 left、right，其余的两侧都画 */
export const SWIPE_METADATA_KEY = 'mx:swipe';

/** 适配器自己加的裁剪图层 ID 的前缀：不在会话的样式里 */
export const SWIPE_LAYER_PREFIX = 'mx-swipe-';

export type SwipeSideName = 'left' | 'right';

/** 图层画在哪一侧；两侧都画时为 null */
export function swipeSideOf(layer: Pick<LayerSpecification, 'metadata'>): SwipeSideName | null {
  const { metadata } = layer;
  if (typeof metadata !== 'object' || metadata === null || !(SWIPE_METADATA_KEY in metadata)) {
    return null;
  }
  const side: unknown = (metadata as Record<string, unknown>)[SWIPE_METADATA_KEY];
  return side === 'left' || side === 'right' ? side : null;
}

/** 连着的同一侧的一段图层：从下到上第一个和最后一个 */
export interface SwipeRun {
  readonly side: SwipeSideName;
  readonly first: string;
  readonly last: string;
}

function isClipHelperLayer(id: string): boolean {
  return id.startsWith(SWIPE_LAYER_PREFIX) || id.startsWith(REGION_CLIP_LAYER_PREFIX);
}

/**
 * 地图上的图层（从下到上，含适配器自己加的）里连着的同一侧的几段；中间夹着别的图层（模型层、两侧都画的）就断开，
 * 适配器自己的裁剪图层不算
 */
export function swipeRuns(order: readonly string[], sideOf: (id: string) => SwipeSideName | null): SwipeRun[] {
  const runs: SwipeRun[] = [];
  // 上一个图层是不是接着最后一段
  let open = false;
  for (const id of order) {
    if (isClipHelperLayer(id)) {
      continue;
    }
    const side = sideOf(id);
    const last = runs.at(-1);
    if (side !== null && open && last?.side === side) {
      runs[runs.length - 1] = { ...last, last: id };
    } else if (side !== null) {
      runs.push({ side, first: id, last: id });
    }
    open = side !== null;
  }
  return runs;
}

/** 一侧在画布上的范围（绘图缓冲区的像素，左下角起），position 是分隔条在宽度上的比例 */
export function swipeScissor(
  side: SwipeSideName,
  position: number,
  width: number,
  height: number
): [x: number, y: number, width: number, height: number] {
  const divider = Math.round(Math.min(Math.max(position, 0), 1) * width);
  return side === 'left' ? [0, 0, divider, height] : [divider, 0, width - divider, height];
}

/** 打开、关上裁剪的自定义图层 */
class ScissorLayer implements CustomLayerInterface {
  readonly type = 'custom';
  readonly renderingMode = '2d';
  readonly id: string;
  readonly #side: SwipeSideName | null;
  readonly #position: () => number;

  /** side 为 null 时关上裁剪 */
  constructor(id: string, side: SwipeSideName | null, position: () => number) {
    this.id = id;
    this.#side = side;
    this.#position = position;
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    if (this.#side === null) {
      gl.disable(gl.SCISSOR_TEST);
      return;
    }
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(...swipeScissor(this.#side, this.#position(), gl.drawingBufferWidth, gl.drawingBufferHeight));
  }
}

/** 裁剪用到的地图方法 */
export interface SwipeClipMap {
  addLayer(layer: CustomLayerInterface, beforeId?: string): void;
  removeLayer(id: string): void;
  getLayersOrder(): string[];
  triggerRepaint(): void;
}

/**
 * 卷帘的裁剪：按地图上现在的图层顺序插上、撤下裁剪图层。图层变了、模型层挪了以后调用 sync；
 * 分隔条挪动只要重画（裁剪图层每帧读位置）
 */
export class SwipeClip {
  readonly #map: SwipeClipMap;
  #position: number | null = null;
  #added: string[] = [];
  #key = '';

  constructor(map: SwipeClipMap) {
    this.#map = map;
  }

  /** 分隔条的位置（宽度上的比例）；null 是不卷帘。改了位置只重画 */
  setPosition(position: number | null): boolean {
    const toggled = (position === null) !== (this.#position === null);
    this.#position = position;
    this.#map.triggerRepaint();
    return toggled;
  }

  /** 按地图上现在的图层插裁剪图层；enabled 为 false（不卷帘、带地形）时都撤下 */
  sync(enabled: boolean, sideOf: (id: string) => SwipeSideName | null): void {
    const order = this.#map.getLayersOrder();
    const base = order.filter(id => !isClipHelperLayer(id));
    const runs = enabled && this.#position !== null ? swipeRuns(base, sideOf) : [];
    const key = JSON.stringify([runs, base]);
    if (key === this.#key && this.#added.every(id => order.includes(id))) {
      return;
    }
    this.#key = key;
    this.clear();
    const position = () => this.#position ?? 0.5;
    runs.forEach(({ side, first, last }, index) => {
      const begin = `${SWIPE_LAYER_PREFIX}${index}-begin`;
      const end = `${SWIPE_LAYER_PREFIX}${index}-end`;
      this.#map.addLayer(new ScissorLayer(begin, side, position), first);
      const above = base[base.indexOf(last) + 1];
      this.#map.addLayer(new ScissorLayer(end, null, position), above);
      this.#added.push(begin, end);
    });
  }

  /** 撤下全部裁剪图层（整体重建样式时地图已经去掉了，不在的跳过） */
  clear(): void {
    const order = new Set(this.#map.getLayersOrder());
    for (const id of this.#added) {
      if (order.has(id)) {
        this.#map.removeLayer(id);
      }
    }
    this.#added = [];
  }

  /** 整体重建样式以后：地图上已经没有了，下次 sync 重新插 */
  forget(): void {
    this.#added = [];
    this.#key = '';
  }
}
