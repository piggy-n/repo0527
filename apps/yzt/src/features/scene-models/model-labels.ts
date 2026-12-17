import type { ExpressionSpecification, SymbolLayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { StyleGroup } from '@mx/map-core';
import {
  DEFAULT_LABEL_MINZOOM,
  LABEL_FONTS,
  LABEL_ZOOM_RANGE,
  type LabelColorField,
  type LabelStyle,
  labelZoomLimits,
  normalizeColor
} from '@/shared/map/label-style';
import type { SceneModel } from './catalog';

// 三维模型的名称（ADR 0194）：标在包围球心正下方的地面上，用 MapLibre 的标注图层，和资源的标注同一套避让

/** 模型名称的分组：在资源的标注上面、加强标注下面，先于资源的标注占位，区划外被遮罩盖住 */
export const MODEL_LABELS_GROUP = 'model-labels';

/** 模型名称的外观的覆盖：只记和默认不同的项 */
export type ModelLabelOverride = Partial<LabelStyle>;

/** 默认的外观：中粗 14 号、深灰字白描边，15 级起（同资源的标注，用户 2026-12-15） */
export const DEFAULT_MODEL_LABEL: LabelStyle = {
  font: 'semibold',
  size: 14,
  color: '#1F2937',
  haloColor: '#FFFFFF',
  haloWidth: 1.5,
  minzoom: DEFAULT_LABEL_MINZOOM,
  maxzoom: LABEL_ZOOM_RANGE.max,
  overlap: false
};

/** 默认叠加覆盖；级别反了时最大级别跟着最小级别 */
export function resolveModelLabel(override: ModelLabelOverride | undefined): LabelStyle {
  const merged = { ...DEFAULT_MODEL_LABEL, ...override };
  return { ...merged, maxzoom: Math.max(merged.minzoom, merged.maxzoom) };
}

const LABEL_KEYS: readonly (keyof LabelStyle)[] = [
  'font',
  'size',
  'color',
  'haloColor',
  'haloWidth',
  'minzoom',
  'maxzoom',
  'overlap'
];

const sameLabelValue = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' ? (normalizeColor(a) ?? a) === (normalizeColor(b) ?? b) : a === b;

/** 覆盖改动后的样子：颜色规范化，和默认相同的项不记，值为 undefined 的去掉；什么都不剩时是空对象 */
export function nextModelLabelOverride(
  current: ModelLabelOverride | undefined,
  patch: ModelLabelOverride
): ModelLabelOverride {
  const merged: ModelLabelOverride = { ...current, ...patch };
  const next: ModelLabelOverride = Object.fromEntries(
    LABEL_KEYS.flatMap(key => {
      const value = merged[key];
      return value === undefined || sameLabelValue(value, DEFAULT_MODEL_LABEL[key]) ? [] : [[key, value]];
    })
  );
  const { color, haloColor } = next;
  return {
    ...next,
    ...(color === undefined ? {} : { color: normalizeColor(color) ?? color }),
    ...(haloColor === undefined ? {} : { haloColor: normalizeColor(haloColor) ?? haloColor })
  };
}

/** 取色器拖动时的预览：哪个模型的哪个颜色 */
export interface ModelLabelPreview {
  readonly id: string;
  readonly field: LabelColorField;
  readonly color: string;
}

/** 要标名称的一个模型：在哪里、外观 */
export interface ModelLabelTarget {
  readonly model: Pick<SceneModel, 'id' | 'name'>;
  /** 包围球心的经纬度，模型就绪后才有（sceneStatus 的 center） */
  readonly center: readonly [number, number];
  readonly label: LabelStyle;
}

/** 一个模型的名称图层的 ID */
export function modelLabelLayerId(id: string): string {
  return `${MODEL_LABELS_GROUP}-${id}`;
}

const idOf: ExpressionSpecification = ['get', 'id'];

/** 一个模型的名称图层：数据源里每个模型一个点，按 id 取自己的那个；显示级别每个模型不同，所以一个模型一层 */
export function modelLabelLayer({ model, label }: ModelLabelTarget): SymbolLayerSpecification {
  return {
    id: modelLabelLayerId(model.id),
    type: 'symbol',
    source: MODEL_LABELS_GROUP,
    ...labelZoomLimits(label),
    filter: ['==', idOf, model.id],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': [...LABEL_FONTS[label.font].stack],
      'text-size': label.size,
      'text-max-width': 10,
      'text-padding': 2,
      'text-allow-overlap': label.overlap
    },
    paint: {
      'text-color': label.color,
      'text-halo-color': label.haloColor,
      'text-halo-width': label.haloWidth,
      'text-halo-blur': label.haloWidth > 0 ? 0.5 : 0
    }
  };
}

/**
 * model-labels 分组：targets 按图层列表从上到下，上面的模型画在上面、先占位置。没有要标的模型时是空分组
 */
export function modelLabelsGroup(targets: readonly ModelLabelTarget[]): StyleGroup {
  if (targets.length === 0) {
    return { sources: {}, layers: [] };
  }
  return {
    sources: {
      [MODEL_LABELS_GROUP]: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: targets.map(({ model, center }) => ({
            type: 'Feature',
            properties: { id: model.id, name: model.name },
            geometry: { type: 'Point', coordinates: [...center] }
          }))
        }
      }
    },
    layers: targets.toReversed().map(modelLabelLayer)
  };
}
