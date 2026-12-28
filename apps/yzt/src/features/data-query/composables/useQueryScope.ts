import { bbox } from '@turf/bbox';
import type { ViewBounds } from '@mx/map-core';
import { computed, type ComputedRef, type ShallowRef, shallowReadonly, shallowRef } from 'vue';
import { type DrawnShape, queryGeometry, type ShapeDraw, type ShapeKind, useShapeDraw } from '@mx/map-tools';
import { useRegionCatalogQuery } from '@/shared/map/region/queries';
import { LOCAL_REGION_CATALOG } from '@/shared/map/region/region-catalog';
import { PROVINCE_CODE, PROVINCE_NAME } from '../result-layers';

/** 上传的 shp：id 每选一次加 1，查询缓存按它区分不同的文件 */
export interface ShpFile {
  readonly id: number;
  readonly file: File;
}

/** 查询的范围：画的框或多边形、上传的 shp、一个市或区县；后选的替换先选的，没选时是行政区的江苏省 */
export type QueryScope =
  | { readonly kind: 'shape'; readonly shape: DrawnShape }
  | { readonly kind: 'shp'; readonly file: ShpFile }
  | { readonly kind: 'region'; readonly code: string };

/** 查询范围的四个选项（用户 2026-12-09 去掉全省，行政区默认江苏省） */
export type ScopeOption = 'region' | ShapeKind | 'shp';

/** 范围落到接口上：全省、行政区查属性接口，画的范围、shp 查空间接口 */
export type ScopeTarget =
  | { readonly kind: 'attribute'; readonly xzqdm: string }
  | { readonly kind: 'geometry'; readonly geometry: string; readonly bounds: ViewBounds }
  | { readonly kind: 'shp'; readonly file: ShpFile };

export type ScopeCheck =
  | { readonly ok: true; readonly target: ScopeTarget }
  | { readonly ok: false; readonly reason: string };

/** 范围的说明：结果区的摘要、条件表达式用 */
export interface ScopeSummary {
  readonly option: ScopeOption;
  readonly text: string;
}

export interface QueryScopeOwner {
  /** 画范围的工具，页面登记它的工具 */
  readonly draw: ShapeDraw;
  readonly scope: ComputedRef<QueryScope | null>;
  /** 选中的选项：选了行政区、shp 还没选好时也算 */
  readonly option: ComputedRef<ScopeOption>;
  /** 选中的市或区县；null 是江苏省 */
  readonly region: Readonly<ShallowRef<string | null>>;
  /** 点选项：行政区回到江苏省；shp 等选文件；框选、多边形开始画 */
  readonly choose: (option: ScopeOption) => void;
  /** 选了 shp 文件：画的范围、行政区清掉 */
  readonly chooseFile: (file: File) => void;
  /** 选了江苏省、市或区县；江苏省的代码和 null 都是全省 */
  readonly setRegion: (code: string | null) => void;
  /** 恢复已保存的框选或多边形几何（清除原行政区与 shp） */
  readonly setShape: (shape: DrawnShape) => void;
  /** 结束正在画的范围（界面不显示了，如清空了查询对象、换到智能问数），画好的保留 */
  readonly stopDrawing: () => void;
  /** 清掉地图上画的范围、选的 shp 和正在画的（清空查询对象时），行政区保留 */
  readonly clearDrawn: () => void;
  /** 范围的身份：同一个范围相同，换了范围不同（判断结果是否过时） */
  readonly signature: ComputedRef<string>;
  readonly summary: ComputedRef<ScopeSummary>;
  readonly check: () => ScopeCheck;
}

const SHAPE_NAMES: Readonly<Record<ShapeKind, string>> = { rectangle: '框选区域', polygon: '多边形区域' };

/** 行政区默认的江苏省 */
export { PROVINCE_NAME };

// 模块级单调递增文件标识：避免 DataQueryPage 未 keepAlive 重挂载后归零与全局 QueryClient 缓存撞车
let nextFileId = 1;

export function useQueryScope(map: Parameters<typeof useShapeDraw>[0]): QueryScopeOwner {
  const regionCatalog = useRegionCatalogQuery();
  const file = shallowRef<ShpFile | null>(null);
  const region = shallowRef<string | null>(null);
  // 选了 shp 但还没选文件
  const pending = shallowRef<'shp' | null>(null);
  const draw = useShapeDraw(map, {
    onStart: () => {
      file.value = null;
      region.value = null;
      pending.value = null;
    }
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

  const option = computed((): ScopeOption => {
    const active = draw.active.value;
    if (active !== null) {
      return active;
    }
    const current = scope.value;
    if (current?.kind === 'shape') {
      return current.shape.kind;
    }
    if (current) {
      return current.kind;
    }
    return pending.value ?? 'region';
  });

  const clearAll = () => {
    draw.stop();
    draw.clear();
    file.value = null;
    region.value = null;
    pending.value = null;
  };

  const signature = computed(() => {
    const current = scope.value;
    if (current === null) {
      return 'province';
    }
    if (current.kind === 'shape') {
      return `shape:${JSON.stringify(current.shape.polygon.coordinates)}`;
    }
    return current.kind === 'shp' ? `shp:${current.file.id}` : `region:${current.code}`;
  });

  const summary = computed((): ScopeSummary => {
    const current = scope.value;
    if (current === null) {
      return { option: 'region', text: PROVINCE_NAME };
    }
    if (current.kind === 'shape') {
      return { option: current.shape.kind, text: SHAPE_NAMES[current.shape.kind] };
    }
    if (current.kind === 'shp') {
      return { option: 'shp', text: current.file.file.name };
    }
    const catalog = regionCatalog.catalog.value ?? LOCAL_REGION_CATALOG;
    const found = catalog.find(current.code);
    return { option: 'region', text: found ? catalog.pathOf(found) : current.code };
  });

  return {
    draw,
    scope,
    option,
    region: shallowReadonly(region),
    choose: next => {
      if (next === 'rectangle' || next === 'polygon') {
        draw.toggle(next);
        return;
      }
      if (next === option.value) {
        return;
      }
      clearAll();
      pending.value = next === 'shp' ? 'shp' : null;
    },
    chooseFile: selected => {
      clearAll();
      file.value = { id: nextFileId++, file: selected };
    },
    setRegion: code => {
      const next = code === PROVINCE_CODE ? null : code;
      if (next === region.value && scope.value?.kind !== 'shape' && scope.value?.kind !== 'shp') {
        return;
      }
      clearAll();
      region.value = next;
    },
    setShape: next => {
      clearAll();
      draw.restore(next);
    },
    stopDrawing: () => draw.stop(),
    clearDrawn: () => {
      draw.stop();
      draw.clear();
      file.value = null;
      pending.value = null;
    },
    signature,
    summary,
    check: () => {
      const active = draw.active.value;
      if (active !== null && draw.shape.value === null) {
        return { ok: false, reason: active === 'rectangle' ? '请先完成框选' : '请先完成多边形绘制' };
      }
      if (pending.value === 'shp') {
        return { ok: false, reason: '请选择 shp 文件' };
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
