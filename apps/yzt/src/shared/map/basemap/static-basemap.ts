import type {
  BackgroundLayerSpecification,
  FillLayerSpecification,
  FilterSpecification,
  GeoJSONSourceSpecification,
  LineLayerSpecification,
  SymbolLayerSpecification
} from '@maplibre/maplibre-gl-style-spec';
import type { StyleGroup } from '@mx/map-core';
import { MAP_FONT_STACKS } from '../map-fonts';
import cityUrl from './data/jiangsu-static-city.json?url';
import labelsUrl from './data/jiangsu-labels.json?url';
import { STATIC_CITY_LINE_COLOR, STATIC_LAND_COLOR, STATIC_OUTSIDE_COLOR } from './static-palette';

const BACKGROUND: BackgroundLayerSpecification = {
  id: 'basemap-background',
  type: 'background',
  paint: { 'background-color': STATIC_OUTSIDE_COLOR }
};

// 静态底图专用市界（与 /api/query/region/tree/geometry 同步生成），面和线与在线边界严格重合（ADR 0133）
const CITY_SOURCE_ID = 'basemap-static';
const CITY_SOURCE: GeoJSONSourceSpecification = { type: 'geojson', data: cityUrl };

// MapLibre 画的时候面都是 Polygon；按 GeoJSON 原来的类型求值（featureFilter）时南京是 MultiPolygon，不写会被滤掉
const POLYGONS: FilterSpecification = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];

function landLayer(opacity: number): FillLayerSpecification {
  return {
    id: 'basemap-static-land',
    type: 'fill',
    source: CITY_SOURCE_ID,
    filter: POLYGONS,
    paint: { 'fill-color': STATIC_LAND_COLOR, 'fill-opacity': opacity }
  };
}

function cityLineLayer(opacity: number): LineLayerSpecification {
  return {
    id: 'basemap-static-line',
    type: 'line',
    source: CITY_SOURCE_ID,
    layout: { 'line-join': 'round' },
    paint: {
      'line-color': STATIC_CITY_LINE_COLOR,
      'line-opacity': 0.9 * opacity,
      'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.5, 9, 1, 13, 1.5]
    }
  };
}

/** 静态底图的 basemap 分组：省外的底色、全省一种颜色的陆地和市之间的细线（ADR 0133、0134） */
export function staticBasemapGroup(opacity: number): StyleGroup {
  return {
    sources: { [CITY_SOURCE_ID]: CITY_SOURCE },
    layers: [BACKGROUND, landLayer(opacity), cityLineLayer(opacity)]
  };
}

const LABELS_SOURCE_ID = 'basemap-labels-static';
const LABELS_SOURCE: GeoJSONSourceSpecification = { type: 'geojson', data: labelsUrl };

// 区县的地名在 8.5 级才出现，低级别时只看到市名
const COUNTY_LABEL_MIN_ZOOM = 8.5;

function labelLayer(
  level: 'city' | 'county',
  { size, color, minzoom }: { readonly size: number; readonly color: string; readonly minzoom?: number },
  opacity: number
): SymbolLayerSpecification {
  return {
    id: `${LABELS_SOURCE_ID}-${level}`,
    type: 'symbol',
    source: LABELS_SOURCE_ID,
    ...(minzoom === undefined ? {} : { minzoom }),
    filter: ['==', ['get', 'level'], level],
    layout: { 'text-field': ['get', 'name'], 'text-font': [...MAP_FONT_STACKS.regular], 'text-size': size },
    paint: {
      'text-color': color,
      'text-opacity': opacity,
      'text-halo-color': '#FFFFFF',
      'text-halo-width': 1.5,
      'text-halo-blur': 0.5
    }
  };
}

/** 静态底图的 basemap-labels 分组：市、区县的地名，二三维都画（ADR 0146），用页面的普惠体在本地画（ADR 0160）；市名在上，避让时优先 */
export function staticLabelsGroup(opacity: number): StyleGroup {
  return {
    sources: { [LABELS_SOURCE_ID]: LABELS_SOURCE },
    layers: [
      labelLayer('county', { size: 12, color: '#6B7280', minzoom: COUNTY_LABEL_MIN_ZOOM }, opacity),
      labelLayer('city', { size: 14, color: '#374151' }, opacity)
    ]
  };
}
