// @vitest-environment node
import { Group, type Intersection, Mesh, MeshBasicMaterial, PerspectiveCamera, Sphere, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { ProgressiveTile } from './progressive-traversal';
import { ProgressiveTilesRenderer } from './progressive-tiles-renderer';
import { selectTilesetHit } from './tileset-entry';

function makeHit(
  distance: number,
  options: {
    readonly transparent?: boolean;
    readonly isFallback?: boolean;
    readonly parent?: Group;
    readonly point?: Vector3;
  } = {}
): Intersection {
  const mesh = new Mesh(undefined, new MeshBasicMaterial({ transparent: options.transparent ?? false }));
  if (options.isFallback !== undefined) {
    mesh.userData.tile = { traversal: { isFallback: options.isFallback } };
  }
  if (options.parent) {
    options.parent.add(mesh);
  }
  return {
    distance,
    point: options.point ?? new Vector3(0, 0, -distance),
    object: mesh
  };
}

describe('selectTilesetHit（单次包围体拾取分通道优选）', () => {
  it('即使兜底粗模距离更近，也优先命中主通道不透明精块；无主通道命中时才回退兜底粗模', () => {
    const fallbackGroup = new Group();
    const closerFallback = makeHit(10, { isFallback: true, parent: fallbackGroup });
    const transparentPrimary = makeHit(12, { transparent: true, isFallback: false });
    const clippedPrimary = makeHit(15, { isFallback: false, point: new Vector3(999, 0, 0) });
    const validPrimary = makeHit(25, { isFallback: false });

    const picked = selectTilesetHit(
      [closerFallback, transparentPrimary, clippedPrimary, validPrimary],
      fallbackGroup,
      point => point.x > 100
    );
    expect(picked).toBe(validPrimary);

    // 仅命中兜底粗模时正常回退
    const onlyFallback = selectTilesetHit([closerFallback], fallbackGroup, () => false);
    expect(onlyFallback).toBe(closerFallback);
  });
});

describe('ProgressiveTilesRenderer.calculateTileViewError（ndcDist 边界防护）', () => {
  it('相机位于包围球内部时 ndcDist 归零；投影产生非有限数时安全回退为 2 而非 NaN', () => {
    const tiles = new ProgressiveTilesRenderer('blob:test', () => 2);
    const camera = new PerspectiveCamera(60, 1, 1, 1000);
    camera.position.set(0, 0, 0);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    tiles.setCamera(camera);
    tiles.setResolution(camera, 800, 600);
    (tiles as unknown as { prepareForTraversal(): void }).prepareForTraversal();

    const insideTile = {
      geometricError: 10,
      parent: null,
      children: [],
      internal: {
        depth: 0,
        depthFromRenderedParent: 0,
        hasContent: true,
        hasRenderableContent: true,
        hasUnrenderableContent: false,
        loadingState: 0,
        virtualChildCount: 0
      },
      traversal: { ndcDist: 1 },
      engineData: {
        scene: null,
        boundingVolume: {
          distanceToPoint: () => 0,
          intersectsFrustum: () => true,
          getSphere: (target: Sphere) => target.set(new Vector3(0, 0, 0), 50)
        }
      }
    } as unknown as ProgressiveTile;

    const insideTarget = { inView: true, error: 20, distanceFromCamera: 0 };
    tiles.calculateTileViewError(insideTile, insideTarget);
    expect(insideTile.traversal.ndcDist).toBe(0);

    // 球心恰好落在相机平面（w = 0）产生 NaN/Infinity 投影时回退为有限值 2
    const singularTile = {
      ...insideTile,
      traversal: { ndcDist: 1 },
      engineData: {
        scene: null,
        boundingVolume: {
          distanceToPoint: () => 10,
          intersectsFrustum: () => true,
          getSphere: (target: Sphere) => target.set(new Vector3(0, 0, 0), 5)
        }
      }
    } as unknown as ProgressiveTile;
    const singularTarget = { inView: true, error: 20, distanceFromCamera: 10 };
    tiles.calculateTileViewError(singularTile, singularTarget);
    expect(Number.isFinite(singularTile.traversal.ndcDist)).toBe(true);
    expect(singularTile.traversal.ndcDist).toBe(2);

    tiles.dispose();
  });
});
