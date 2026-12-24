import type { CameraState, ViewBounds } from '@mx/map-core';

/** 江苏省的范围（含江苏省岛屿，按同步后的边界范围向外取整，ADR 0033），进入地图页、回到默认视角时按它定位 */
export const JIANGSU_BOUNDS: ViewBounds = [116.35, 30.75, 122.08, 35.15];

/** 创建地图时的相机，沿用旧项目的默认视角；进入页面后再按江苏的范围定位 */
export const JIANGSU_CAMERA: CameraState = { center: [119.5, 33.0], zoom: 6.8, bearing: 0, pitch: 0 };

/** 地图的缩放范围，与旧项目一致：5 级能看到江苏和周边，天地图只到 18 级；画布的选项见 backend-request.ts 的 JIANGSU_MAP_OPTIONS */
export const JIANGSU_ZOOM_RANGE = { minZoom: 5, maxZoom: 18 } as const;

/**
 * 三维的缩放范围：近看模型时放到 20 级（用户 2026-11-11 定），底图超过 18 级时放大 18 级的瓦片；
 * 画布用 sceneMaxZoom 传上限，取值时查过的代价见 docs/modules/map-three.md"一个视图两种种类"的缩放上限
 */
export const JIANGSU_SCENE_ZOOM_RANGE = { minZoom: 5, maxZoom: 20 } as const;
