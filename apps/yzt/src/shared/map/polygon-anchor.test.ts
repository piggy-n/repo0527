// @vitest-environment node
import { booleanPointInPolygon } from '@turf/boolean-point-in-polygon';
import type { BBox, Polygon, Position } from 'geojson';
import { describe, expect, it, vi } from 'vitest';
import type { LngLat } from '@mx/map-core';
import { required } from '../testing/required';
import {
  type AnchorFrame,
  type AnchorGeometry,
  DEFAULT_ANCHOR_GEOMETRY,
  mergePieces,
  pieceSignature,
  piecesSignature,
  placeAnchor,
  type PolygonShape,
  stillValid
} from './polygon-anchor';

const ZOOM = 15;
// 15 级一个像素的经度跨度；纬度方向在 34° 附近按 1/cos 放大
const DEGREES_PER_PIXEL = 360 / (512 * 2 ** ZOOM);
const LAT = 33.93;
const COS = Math.cos((LAT * Math.PI) / 180);

// 墨卡托下的正方形：经度跨 size 度，纬度跨 size·cos
function rectangle(west: number, south: number, east: number, north: number): Polygon {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south]
      ]
    ]
  };
}

// 一整块：经度 118.30～118.31，纬度跨同样的墨卡托长度
const WEST = 118.3;
const EAST = 118.31;
const SOUTH = LAT;
const NORTH = LAT + (EAST - WEST) * COS;
const WHOLE = rectangle(WEST, SOUTH, EAST, NORTH);
// 瓦片边在 1/4 处，两片在缓冲区里各伸过去 20 像素
const EDGE = WEST + (EAST - WEST) / 4;
const BUFFER = 20 * DEGREES_PER_PIXEL;
const LEFT = rectangle(WEST, SOUTH, EDGE + BUFFER, NORTH);
const RIGHT = rectangle(EDGE - BUFFER, SOUTH, EAST, NORTH);

// 画面：经纬度框里的点看得见，距离按墨卡托换成 15 级的像素；看得见的范围默认是这个框
function frameOf(
  [west, south, east, north]: readonly number[],
  area: PolygonShape | null | 'box'
): AnchorFrame & { readonly areas: number } {
  const state = { areas: 0 };
  return {
    zoom: ZOOM,
    visible: ([lng, lat]) => lng >= west && lng <= east && lat >= south && lat <= north,
    screenDistance: (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) / COS) / DEGREES_PER_PIXEL,
    visibleArea: () => {
      state.areas += 1;
      return area === 'box' ? rectangle(west, south, east, north) : area;
    },
    get areas() {
      return state.areas;
    }
  };
}

const ALL_VISIBLE = [117, 33, 119, 35];

// 两点的像素距离
const pixels = (a: LngLat, b: readonly number[]) =>
  Math.hypot(a[0] - (b[0] ?? 0), (a[1] - (b[1] ?? 0)) / COS) / DEGREES_PER_PIXEL;

const CENTER = [(WEST + EAST) / 2, (SOUTH + NORTH) / 2];
// 一整块的边长（像素）
const SIDE = (EAST - WEST) / DEGREES_PER_PIXEL;


describe('pieceSignature', () => {
  it('吸附到整数格：浮点误差不影响签名，片的先后不影响几片的签名', () => {
    const noisy: Polygon = {
      type: 'Polygon',
      coordinates: [LEFT.coordinates[0]?.map(([lng = 0, lat = 0]) => [lng + 1e-13, lat - 1e-13]) ?? []]
    };
    expect(pieceSignature(noisy)).toBe(pieceSignature(LEFT));
    expect(piecesSignature([LEFT, RIGHT])).toBe(piecesSignature([RIGHT, LEFT]));
    expect(piecesSignature([LEFT, RIGHT])).not.toBe(piecesSignature([LEFT]));
  });
});

describe('mergePieces', () => {
  it('跨瓦片的两片合成一块，极点在整块的中间，不在大的那一片的中间', () => {
    const merged = mergePieces([LEFT, RIGHT], { zoom: ZOOM, union: true });
    expect(merged.partial).toBeNull();
    const pole = required(merged.pole, '极点');
    // 精度是边长的 1/32，大的那一片的中间离整块的中间 1/8 边长
    expect(pixels(pole, CENTER)).toBeLessThan(SIDE / 20);
    expect(merged.signature).toBe(piecesSignature([RIGHT, LEFT]));
  });

  it('L 形跨瓦片：极点在面里、在主体那一臂', () => {
    // 竖臂宽 0.004、横臂高 0.002（墨卡托），瓦片边在横臂中间
    const height = (EAST - WEST) * COS;
    const L: Position[] = [
      [WEST, SOUTH],
      [EAST, SOUTH],
      [EAST, SOUTH + 0.2 * height],
      [WEST + 0.4 * (EAST - WEST), SOUTH + 0.2 * height],
      [WEST + 0.4 * (EAST - WEST), NORTH],
      [WEST, NORTH],
      [WEST, SOUTH]
    ];
    const cut = WEST + 0.7 * (EAST - WEST);
    const left: Polygon = {
      type: 'Polygon',
      coordinates: [L.map(([lng = 0, lat = 0]) => [Math.min(lng, cut + BUFFER), lat])]
    };
    const right = rectangle(cut - BUFFER, SOUTH, EAST, SOUTH + 0.2 * height);
    const pole = required(mergePieces([left, right], { zoom: ZOOM, union: true }).pole, '极点');
    expect(booleanPointInPolygon([...pole], { type: 'Polygon', coordinates: [L] })).toBe(true);
    // 竖臂比横臂宽，最宽敞的地方在竖臂里
    expect(pole[0]).toBeLessThan(WEST + 0.4 * (EAST - WEST));
    expect(pole[1]).toBeGreaterThan(SOUTH + 0.2 * height);
  });

  it('求并集出错时取面积最大的一片，标成 failed；不让求并集时标成 budget；只有一片时照常', () => {
    const failing = {
      ...DEFAULT_ANCHOR_GEOMETRY,
      union: () => {
        throw new Error('退化的输入');
      }
    };
    const failed = mergePieces([LEFT, RIGHT], { zoom: ZOOM, union: true }, failing);
    expect(failed.partial).toBe('failed');
    const rightCenter = [(EDGE - BUFFER + EAST) / 2, (SOUTH + NORTH) / 2];
    expect(pixels(required(failed.pole, '极点'), rightCenter)).toBeLessThan(SIDE / 20);

    const nothing = { ...DEFAULT_ANCHOR_GEOMETRY, union: () => null };
    const empty = mergePieces([LEFT, RIGHT], { zoom: ZOOM, union: true }, nothing);
    expect(empty.partial).toBe('failed');
    expect(mergePieces([LEFT, RIGHT], { zoom: ZOOM, union: false }).partial).toBe('budget');
    // 只有一片不用求并集
    expect(mergePieces([WHOLE], { zoom: ZOOM, union: false }, failing).partial).toBeNull();
  });

  it('屏幕上小的地块不求并集，标成 small；放大到不小了不再沿用', () => {
    // 10 像素见方，跨瓦片，各伸过去 2 像素
    const size = 10 * DEGREES_PER_PIXEL;
    const overlap = 2 * DEGREES_PER_PIXEL;
    const a = rectangle(WEST, SOUTH, WEST + size / 2 + overlap, SOUTH + size * COS);
    const b = rectangle(WEST + size / 2 - overlap, SOUTH, WEST + size, SOUTH + size * COS);
    const merged = mergePieces([a, b], { zoom: ZOOM, union: true });
    expect(merged.partial).toBe('small');
    const signature = piecesSignature([a, b]);
    expect(stillValid(merged, signature, ZOOM)).toBe(true);
    // 放大 3 级是 80 像素
    expect(stillValid(merged, signature, ZOOM + 3)).toBe(false);
    // 超出预算的下一轮要再算，片变了不沿用
    const pieces = [LEFT, RIGHT];
    expect(stillValid(mergePieces(pieces, { zoom: ZOOM, union: false }), piecesSignature(pieces), ZOOM)).toBe(false);
    expect(stillValid(mergePieces(pieces, { zoom: ZOOM, union: true }), piecesSignature(pieces), ZOOM)).toBe(true);
    expect(stillValid(mergePieces(pieces, { zoom: ZOOM, union: true }), piecesSignature([LEFT]), ZOOM)).toBe(false);
  });

  it('面积为 0 时没有极点；带洞的面，极点不在洞里', () => {
    const line: Polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [WEST, SOUTH],
          [EAST, SOUTH],
          [WEST, SOUTH]
        ]
      ]
    };
    expect(mergePieces([line], { zoom: ZOOM, union: true }).pole).toBeNull();

    const quarter = (EAST - WEST) / 4;
    const hole = rectangle(WEST + quarter, SOUTH + quarter * COS, EAST - quarter, NORTH - quarter * COS);
    const outer = required(WHOLE.coordinates[0], '外环');
    const inner = required(hole.coordinates[0], '洞').toReversed();
    const ring: Polygon = { type: 'Polygon', coordinates: [outer, inner] };
    const pole = required(mergePieces([ring], { zoom: ZOOM, union: true }).pole, '极点');
    expect(booleanPointInPolygon([...pole], hole)).toBe(false);
    expect(booleanPointInPolygon([...pole], ring)).toBe(true);
  });

  it('细长的地块（长宽比超过 32）也有极点', () => {
    const thin = rectangle(WEST, SOUTH, EAST, SOUTH + 4 * DEGREES_PER_PIXEL * COS);
    const pole = required(mergePieces([thin], { zoom: ZOOM, union: true }).pole, '极点');
    expect(booleanPointInPolygon([...pole], thin)).toBe(true);
  });
});

describe('placeAnchor', () => {
  const merged = mergePieces([LEFT, RIGHT], { zoom: ZOOM, union: true });
  const pole = required(merged.pole, '极点');

  it('极点看得见时放在极点；离上一次的位置在 4 像素以内时不动', () => {
    const frame = frameOf(ALL_VISIBLE, 'box');
    expect(placeAnchor(merged, frame, null)).toBe(pole);
    const near: LngLat = [pole[0] + 3 * DEGREES_PER_PIXEL, pole[1]];
    expect(placeAnchor(merged, frame, near)).toBe(near);
    const far: LngLat = [pole[0] + 5 * DEGREES_PER_PIXEL, pole[1]];
    expect(placeAnchor(merged, frame, far)).toBe(pole);
    // 上一次的位置不在面里时不沿用
    const outside: LngLat = [WEST - DEGREES_PER_PIXEL, pole[1]];
    expect(placeAnchor(merged, frame, outside)).toBe(pole);
    expect(frame.areas).toBe(0);
  });

  it('极点看不见、上一次的位置还看得见并在面里时不动（平移时不重新居中）', () => {
    // 画面只露出左边的 1/5
    const view = [117, 33, WEST + (EAST - WEST) / 5, 35];
    const previous: LngLat = [WEST + (EAST - WEST) / 10, pole[1]];
    const frame = frameOf(view, 'box');
    expect(placeAnchor(merged, frame, previous)).toBe(previous);
    expect(frame.areas).toBe(0);
  });

  it('都看不见时放在面和看得见的范围的交集里；看得见的范围为空、算不出，求交出错时不放，不放回看不见的极点', () => {
    const view = [117, 33, WEST + (EAST - WEST) / 5, 35];
    const placed = required(placeAnchor(merged, frameOf(view, 'box'), null), '锚点');
    const visible = rectangle(WEST, SOUTH, WEST + (EAST - WEST) / 5, NORTH);
    expect(booleanPointInPolygon([...placed], visible)).toBe(true);
    // 交集是 1/5 宽的竖条，极点在竖条的中线附近
    expect(pixels(placed, [WEST + (EAST - WEST) / 10, placed[1]])).toBeLessThan(SIDE / 50);
    expect(placeAnchor(merged, frameOf(view, null), null)).toBeNull();
    // 交集为空：看得见的范围在面外
    expect(placeAnchor(merged, frameOf(view, rectangle(117, 33, 117.1, 33.1)), null)).toBeNull();
    const failing = {
      ...DEFAULT_ANCHOR_GEOMETRY,
      intersect: () => {
        throw new Error('退化的输入');
      }
    };
    expect(placeAnchor(merged, frameOf(view, 'box'), null, failing)).toBeNull();
  });

  it('外包框和看得见的范围不相交时不求交；同一个范围的对象只换算一次', () => {
    const intersect = vi.fn<AnchorGeometry['intersect']>(DEFAULT_ANCHOR_GEOMETRY.intersect);
    const counting = { ...DEFAULT_ANCHOR_GEOMETRY, intersect };
    const view = [117, 33, WEST + (EAST - WEST) / 5, 35];
    expect(placeAnchor(merged, frameOf(view, rectangle(117, 33, 117.1, 33.1)), null, counting)).toBeNull();
    expect(intersect).not.toHaveBeenCalled();

    const frame = frameOf(view, rectangle(117, 33, WEST + (EAST - WEST) / 5, 35));
    placeAnchor(merged, frame, null, counting);
    placeAnchor(merged, frame, null, counting);
    const [first, second] = intersect.mock.calls;
    expect(first?.[1]).toBe(second?.[1]);
  });

  it('交集里的极点看不见时不放', () => {
    // 看得见的范围比真正看得见的大（如区划边上留的余量不在里面）：交集是整块，极点看不见
    const view = [117, 33, WEST + (EAST - WEST) / 5, 35];
    expect(placeAnchor(merged, frameOf(view, rectangle(117, 33, 119, 35)), null)).toBeNull();
  });

  it('放在交集里的点下一次还看得见，原样沿用，收敛', () => {
    const view = [117, 33, WEST + (EAST - WEST) / 5, 35];
    const frame = frameOf(view, 'box');
    const placed = placeAnchor(merged, frame, null);
    expect(placeAnchor(merged, frame, placed)).toBe(placed);
  });

  it('算看得见的范围出错（和区划求交抛错）时不放，不抛', () => {
    const frame: AnchorFrame = {
      ...frameOf([117, 33, WEST + (EAST - WEST) / 5, 35], 'box'),
      visibleArea: () => {
        throw new Error('退化的区划');
      }
    };
    expect(placeAnchor(merged, frame, null)).toBeNull();
  });

  it('看得见的范围只要这块地附近：给的外包框盖住这块地，不比它大很多', () => {
    const nears: BBox[] = [];
    const frame: AnchorFrame = {
      ...frameOf([117, 33, WEST + (EAST - WEST) / 5, 35], 'box'),
      visibleArea: near => {
        nears.push(near);
        return rectangle(117, 33, WEST + (EAST - WEST) / 5, 35);
      }
    };
    placeAnchor(merged, frame, null);
    const [near] = nears;
    const [west = 0, south = 0, east = 0, north = 0] = required(near, '外包框');
    expect(west).toBeLessThanOrEqual(WEST);
    expect(east).toBeGreaterThanOrEqual(EAST);
    expect(south).toBeLessThanOrEqual(SOUTH);
    expect(north).toBeGreaterThanOrEqual(NORTH);
    expect(east - west).toBeLessThan((EAST - WEST) * 1.01);
  });

  it('交集里的极点只因为离区划的边太近看不见：挪开后看得见、还在交集里就放在挪开的位置，否则不放', () => {
    // 看得见的范围是左边 1/5 竖条，但离竖条右边 1/8 块宽以内算看不见（像区划的边）：竖条中线上的极点看不见
    const stripEast = WEST + (EAST - WEST) / 5;
    const margin = (EAST - WEST) / 8;
    const base = frameOf([117, 33, stripEast, 35], 'box');
    const visible = ([lng, lat]: LngLat) => base.visible([lng, lat]) && lng <= stripEast - margin;
    const moved: LngLat = [stripEast - margin * 1.5, (SOUTH + NORTH) / 2];
    const frame: AnchorFrame = { ...base, visible, clear: () => moved };
    expect(placeAnchor(merged, frame, null)).toBe(moved);

    // 挪出了这块地（交集），即使那里看得见
    const outside: LngLat = [WEST - margin, (SOUTH + NORTH) / 2];
    const outsideFrame: AnchorFrame = { ...frame, visible: lngLat => lngLat === outside, clear: () => outside };
    expect(placeAnchor(merged, outsideFrame, null)).toBeNull();
    // 挪不开
    expect(placeAnchor(merged, { ...frame, clear: () => null }, null)).toBeNull();
  });
});
