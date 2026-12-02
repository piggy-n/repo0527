// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mapPageLayout, PHONE_WIDTH } from './map-page-layout';

// 现状底图的业务组：6 组 12 个按钮
const CURRENT_MAP = [
  ['browse', 'feature-pick'],
  ['measure-distance', 'measure-area'],
  ['region-locate', 'coordinate-locate', 'feature-search'],
  ['boundaries', 'legend', 'industry-stats'],
  ['print'],
  ['clear']
];
// 三维原型：5 组 9 个按钮，没有搜索、统计和打印
const PROTOTYPE = [
  ['browse', 'feature-pick'],
  ['measure-distance', 'measure-area'],
  ['region-locate', 'coordinate-locate'],
  ['boundaries', 'legend'],
  ['clear']
];

describe('mapPageLayout', () => {
  it('地图区域窄于 768 时是手机宽度；还量不到宽度（0）时不是', () => {
    expect(mapPageLayout(PHONE_WIDTH - 1, 900, CURRENT_MAP).phone).toBe(true);
    expect(mapPageLayout(PHONE_WIDTH, 900, CURRENT_MAP).phone).toBe(false);
    expect(mapPageLayout(0, 900, CURRENT_MAP).phone).toBe(false);
  });

  it('地图区域低于业务组排成一列的高度时分成两列：现状底图是 797，少一组、三个按钮的三维原型是 692', () => {
    expect(mapPageLayout(1440, 797, CURRENT_MAP).toolbarColumns).toBe(false);
    expect(mapPageLayout(1440, 796, CURRENT_MAP).toolbarColumns).toBe(true);
    expect(mapPageLayout(1440, 692, PROTOTYPE).toolbarColumns).toBe(false);
    expect(mapPageLayout(1440, 691, PROTOTYPE).toolbarColumns).toBe(true);
  });

  it('窄屏和宽屏的底图入口都在基础组下方，使用同一个高度规则', () => {
    expect(mapPageLayout(375, 797, CURRENT_MAP).toolbarColumns).toBe(false);
    expect(mapPageLayout(375, 796, CURRENT_MAP).toolbarColumns).toBe(true);
    expect(mapPageLayout(375, 801, CURRENT_MAP)).toStrictEqual({ phone: true, toolbarColumns: false });
  });

  it('还量不到高度（0）时按单列显示', () => {
    expect(mapPageLayout(375, 0, CURRENT_MAP).toolbarColumns).toBe(false);
  });
});
