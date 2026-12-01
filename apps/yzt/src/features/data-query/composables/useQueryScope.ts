import { bbox } from '@turf/bbox';
import type { ViewBounds } from '@mx/map-core';
import { computed, type ComputedRef, type ShallowRef, shallowReadonly, shallowRef } from 'vue';
import { type DrawnShape, queryGeometry, type ShapeDraw, useShapeDraw } from '@mx/map-tools';
import { PROVINCE_CODE } from '../result-layers';

/** 上传的 shp：id 每选一次加 1，查询缓存按它区分不同的文件 */
export interface ShpFile {
  readonly id: number;
  readonly file: File;
}

/** 查询的范围（ADR 0176 第 6 节）：画的框或多边形、上传的 shp、一个市或区县；后选的替换先选的，没选时是全省 */
export type QueryScope =
  | { readonly kind: 'shape'; readonly shape: DrawnShape }
  | { readonly kind: 'shp'; readonly file: ShpFile }
  | { readonly kind: 'region'; readonly code: string };

/** 范围落到接口上：全省、行政区查属性接口，画的范围、shp 查空间接口 */
export type ScopeTarget =
  | { readonly kind: 'attribute'; readonly xzqdm: string }
  | { readonly kind: 'geometry'; readonly geometry: string; readonly bounds: ViewBounds }
  | { readonly kind: 'shp'; readonly file: ShpFile };

export type ScopeCheck =
  | { readonly ok: true; readonly target: ScopeTarget }
  | { readonly ok: false; readonly reason: string };

export interface QueryScopeOptions {
  /** 开始选新的范围（开始画、选了文件或行政区）：上一次的结果作废 */
  readonly onStart?: () => void;
  /** 范围选好了（画完、选了文件或行政区）：页面据此直接查询（同旧页面画完就查） */
  readonly onReady?: () => void;
}

export interface QueryScopeOwner {
  /** 画范围的工具，页面登记它的工具 */
  readonly draw: ShapeDraw;
  readonly scope: ComputedRef<QueryScope | null>;
  readonly region: Readonly<ShallowRef<string | null>>;
  /** 选了 shp 文件：画的范围、行政区清掉 */
  readonly chooseFile: (file: File) => void;
  /** 选了市或区县：画的范围、文件清掉；null 是不按行政区 */
  readonly setRegion: (code: string | null) => void;
  /** 清掉范围，回到全省；正在画的方式保留 */
  readonly clear: () => void;
  /** 重置：结束绘制、清掉范围 */
  readonly reset: () => void;
  readonly check: () => ScopeCheck;
}

export function useQueryScope(
  map: Parameters<typeof useShapeDraw>[0],
  options: QueryScopeOptions = {}
): QueryScopeOwner {
  const file = shallowRef<ShpFile | null>(null);
  const region = shallowRef<string | null>(null);
  let nextFileId = 1;
  const draw = useShapeDraw(map, {
    onStart: () => {
      file.value = null;
      region.value = null;
      options.onStart?.();
    },
    onComplete: () => options.onReady?.()
  });

  const scope = computed((): QueryScope | null => {
    const shape = draw.shape.value;
    if (shape) {
      return { kind: 'shape', shape };
    }
    if (file.value) {
      return { kind: 'shp', file: file.value };
    }
    return region.value === null ? null : { kind: 'region', code: region.value };
  });

  // 正在画、还没画完时按正在用的方式提示（同旧页面）
  const unfinished = () => {
    const active = draw.active.value;
    if (active === null || draw.shape.value !== null) {
      return null;
    }
    return active === 'rectangle' ? '请先完成框选' : '请先完成多边形绘制';
  };

  return {
    draw,
    scope,
    region: shallowReadonly(region),
    chooseFile: selected => {
      draw.stop();
      draw.clear();
      region.value = null;
      file.value = { id: nextFileId++, file: selected };
      options.onStart?.();
      options.onReady?.();
    },
    setRegion: code => {
      if (code === region.value) {
        return;
      }
      draw.stop();
      draw.clear();
      file.value = null;
      region.value = code;
      options.onStart?.();
      if (code !== null) {
        options.onReady?.();
      }
    },
    clear: () => {
      draw.clear();
      file.value = null;
      region.value = null;
    },
    reset: () => {
      draw.stop();
      draw.clear();
      file.value = null;
      region.value = null;
    },
    check: () => {
      const reason = unfinished();
      if (reason !== null) {
        return { ok: false, reason };
      }
      const current = scope.value;
      if (current === null) {
        return { ok: true, target: { kind: 'attribute', xzqdm: PROVINCE_CODE } };
      }
      if (current.kind === 'region') {
        return { ok: true, target: { kind: 'attribute', xzqdm: current.code } };
      }
      if (current.kind === 'shp') {
        return { ok: true, target: { kind: 'shp', file: current.file } };
      }
      // 发给后端的几何都要整理（ADR 0051 第 4 节）：自相交的多边形整理不出来
      const geometry = queryGeometry(current.shape.polygon, current.shape.pixelSize);
      if (geometry === null) {
        return { ok: false, reason: '画的范围太复杂或自相交，请重新绘制' };
      }
      const [west, south, east, north] = bbox(geometry);
      return {
        ok: true,
        target: { kind: 'geometry', geometry: JSON.stringify(geometry), bounds: [west, south, east, north] }
      };
    }
  };
}
