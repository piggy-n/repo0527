// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { sourceLayerOf, tilesetOf } from '@/features/resource-map/style-registry';
import { demoFeatureSources } from './demo-features';
import {
  DEMO_BUILDING_RESOURCE,
  DEMO_ENTERPRISE_RESOURCE,
  DEMO_RESOURCES,
  demoResourceOf,
  demoTileUrl,
  parseDemoTile
} from './demo-resources';
import {
  DEMO_ENTERPRISE_CODE,
  DEMO_ENTERPRISE_NAME,
  DEMO_ENTERPRISE_TILESET,
  DEMO_ENTERPRISE_YEAR
} from './enterprise-resource';

const BACKEND = 'http://localhost:5173/backend/api/tiles/';

describe('演示资源表', () => {
  it('企业点、单体建筑依次两行；企业点照第二批的常量', () => {
    expect(DEMO_RESOURCES).toStrictEqual([DEMO_ENTERPRISE_RESOURCE, DEMO_BUILDING_RESOURCE]);
    expect(DEMO_ENTERPRISE_RESOURCE).toMatchObject({
      code: DEMO_ENTERPRISE_CODE,
      name: DEMO_ENTERPRISE_NAME,
      year: DEMO_ENTERPRISE_YEAR,
      tileset: DEMO_ENTERPRISE_TILESET
    });
    expect(DEMO_BUILDING_RESOURCE).toMatchObject({
      code: 'csxhjctb_jdz',
      name: '单体建筑',
      geoType: 'Polygon',
      year: 2026,
      after: ['csxhjctb_qyjy', 'csxhjctb_cyp', 'csxhjctb_cya']
    });
  });

  it.each(DEMO_RESOURCES.map(resource => [resource.name, resource] as const))(
    '%s：瓦片集名和瓦片里的图层名同资源图层的规则，按瓦片集查得到',
    (_, resource) => {
      expect(resource.tileset).toBe(tilesetOf(resource.code, resource.year));
      expect(sourceLayerOf(resource.code, resource.year)).toBe(resource.tileset);
      expect(demoResourceOf(resource.tileset)).toBe(resource);
    }
  );

  it('每个演示资源都有要素的来源', () => {
    const sources = demoFeatureSources({
      enterprises: () => Promise.reject(new Error('不读')),
      buildings: () => Promise.reject(new Error('不读'))
    });

    expect([...sources.keys()]).toStrictEqual(DEMO_RESOURCES.map(({ tileset }) => tileset));
  });

  it('不是演示资源的瓦片集查不到', () => {
    expect(demoResourceOf('csxhjctb_cya_2026')).toBeUndefined();
    expect(demoResourceOf('csxhjctb_jdz_2025')).toBeUndefined();
  });
});

describe('演示资源的瓦片地址', () => {
  it.each([
    ['csxhjctb_qyjy_2026', 'csxhjctb_qyjy_2026/12/3420/1660.pbf'],
    ['csxhjctb_jdz_2026', 'csxhjctb_jdz_2026/12/3420/1660.pbf?t=1']
  ])('后端的瓦片换成协议的地址，拆得回瓦片集和 z/x/y：%s', (tileset, path) => {
    const url = demoTileUrl(`${BACKEND}${path}`);

    expect(url).toBe(`yzt-demo://tiles/${tileset}/12/3420/1660`);
    expect(parseDemoTile(url ?? '')).toStrictEqual({ tileset, z: 12, x: 3420, y: 1660 });
  });

  it.each([
    `${BACKEND}csxhjctb_cyp_2026/12/3420/1660.pbf`,
    `${BACKEND}csxhjctb_qyjy_2025/12/3420/1660.pbf`,
    `${BACKEND}csxhjctb_jdz_2025/12/3420/1660.pbf`,
    `${BACKEND}csxhjctb_qyjy_2026/{z}/{x}/{y}.pbf`,
    'http://localhost:5173/backend/api/query/mvt?layerCode=csxhjctb_qyjy_2026&z=1&x=1&y=1'
  ])('别的地址不改：%s', url => {
    expect(demoTileUrl(url)).toBeNull();
  });

  it('不是协议的地址拆不出瓦片', () => {
    expect(parseDemoTile('arcgis-compact://http://a/1/1/1')).toBeNull();
    expect(parseDemoTile('yzt-demo://tiles/csxhjctb_qyjy_2026/1/1')).toBeNull();
  });
});
