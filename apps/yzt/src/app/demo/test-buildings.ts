import type { Polygon } from 'geojson';
import type { DemoBuilding, DemoBuildings, DemoParcel } from './building-data';

// 测试用的两块地、三栋楼：属性的写法同 decodeBuildings 的结果

const guidOf = (prefix: string, index: number) => `${prefix}${index.toString(16)}`.padStart(32, '0');

// 西南角在 [lng, lat]、边长 size 度的正方形
function square([lng, lat]: readonly [number, number], size: number): Polygon {
  return {
    type: 'Polygon',
    coordinates: [
      [
        [lng, lat],
        [lng + size, lat],
        [lng + size, lat + size],
        [lng, lat + size],
        [lng, lat]
      ]
    ]
  };
}

function parcel(index: number, county: string): DemoParcel {
  return { guid: guidOf('a', index), cc: '060101', type: '通用设备制造业', farea: 20_000, county };
}

const WUXI_PARCEL = parcel(1, '320214');
const SUQIAN_PARCEL = parcel(2, '321311');

function building(index: number, at: DemoParcel, corner: readonly [number, number], dscs: number): DemoBuilding {
  const guid = guidOf('b', index);
  return {
    guid,
    parcel: at.guid,
    geometry: square(corner, 0.0005),
    properties: { guid, dscs, height: dscs * 3.5, gbarea: dscs * 2000, farea: 2000, cya_guid: at.guid }
  };
}

export const TEST_BUILDINGS: DemoBuildings = {
  parcels: [WUXI_PARCEL, SUQIAN_PARCEL],
  buildings: [
    building(1, WUXI_PARCEL, [120.36, 31.51], 3),
    building(2, WUXI_PARCEL, [120.361, 31.511], 8),
    building(3, SUQIAN_PARCEL, [118.31, 33.91], 1)
  ]
};
