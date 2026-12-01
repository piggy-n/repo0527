// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { sourceLayerOf, tilesetOf } from '@/features/resource-map/style-registry';
import {
  DEMO_ENTERPRISE_CODE,
  DEMO_ENTERPRISE_TILESET,
  DEMO_ENTERPRISE_YEAR,
  demoTileUrl,
  parseDemoTile
} from './enterprise-resource';

const BACKEND = 'http://localhost:5173/backend/api/tiles/';

describe('企业点的瓦片地址', () => {
  it('瓦片集名和瓦片里的图层名同资源图层的规则', () => {
    expect(DEMO_ENTERPRISE_TILESET).toBe(tilesetOf(DEMO_ENTERPRISE_CODE, DEMO_ENTERPRISE_YEAR));
    expect(sourceLayerOf(DEMO_ENTERPRISE_CODE, DEMO_ENTERPRISE_YEAR)).toBe(DEMO_ENTERPRISE_TILESET);
  });

  it('后端的企业点瓦片换成协议的地址，拆得回瓦片集和 z/x/y', () => {
    const url = demoTileUrl(`${BACKEND}csxhjctb_qyjy_2026/12/3420/1660.pbf`);

    expect(url).toBe('yzt-demo://tiles/csxhjctb_qyjy_2026/12/3420/1660');
    expect(parseDemoTile(url ?? '')).toStrictEqual({ tileset: 'csxhjctb_qyjy_2026', z: 12, x: 3420, y: 1660 });
  });

  it.each([
    `${BACKEND}csxhjctb_cyp_2026/12/3420/1660.pbf`,
    `${BACKEND}csxhjctb_qyjy_2025/12/3420/1660.pbf`,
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
