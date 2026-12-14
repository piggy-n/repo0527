import type { ExpressionSpecification, LayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { Feature } from 'geojson';
import type { StyleGroup } from '@mx/map-core';

/** 分组名：选中要素的高亮 */
export const SELECTION_GROUP = 'selection';

// 沿用旧项目的高亮色和闪烁色；地图样式里的颜色是数据，不走 CSS 令牌
export const HIGHLIGHT_COLOR = '#f5222d';
export const FLASH_COLOR = '#ff7875';

const EMPTY_GROUP: StyleGroup = Object.freeze({ sources: Object.freeze({}), layers: Object.freeze([]) });

const POLYGONS: ExpressionSpecification = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
// 面的描边和线
const OUTLINES: ExpressionSpecification = ['match', ['geometry-type'], ['Point', 'MultiPoint'], false, true];
const POINTS: ExpressionSpecification = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];
const LINE_LAYOUT = { 'line-join': 'round', 'line-cap': 'round' } as const;

/** 二维单要素高亮样式分组：面填充 + 描边 / 线 + 点圆圈，支持定位后闪烁切换颜色 */
export function featureHighlightGroup(feature: Feature | null, flashing: boolean): StyleGroup {
  if (!feature) {
    return EMPTY_GROUP;
  }
  const color = flashing ? FLASH_COLOR : HIGHLIGHT_COLOR;
  const layers: LayerSpecification[] = [
    {
      id: `${SELECTION_GROUP}-fill`,
      type: 'fill',
      source: SELECTION_GROUP,
      filter: POLYGONS,
      paint: { 'fill-color': color, 'fill-opacity': 0.12 }
    },
    {
      id: `${SELECTION_GROUP}-line`,
      type: 'line',
      source: SELECTION_GROUP,
      filter: OUTLINES,
      layout: LINE_LAYOUT,
      paint: { 'line-color': color, 'line-width': 3 }
    },
    {
      id: `${SELECTION_GROUP}-circle`,
      type: 'circle',
      source: SELECTION_GROUP,
      filter: POINTS,
      paint: {
        'circle-color': color,
        'circle-radius': 8,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2
      }
    }
  ];
  return { sources: { [SELECTION_GROUP]: { type: 'geojson', data: feature } }, layers };
}
