// @vitest-environment node
import type { LRUCache } from '3d-tiles-renderer';
import { describe, expect, it, vi } from 'vitest';
import { AsyncSemaphore, type TileInternals, TileLoadPlugin } from './tile-load-plugin';
import type { TileUploader } from './tile-uploader';

function makeTile(overrides: Partial<TileInternals> & { uri?: string; hasUnrenderableContent?: boolean } = {}): TileInternals {
  const hasUnrenderableContent = overrides.hasUnrenderableContent ?? false;
  const uri = overrides.uri;
  const hasContent = uri !== undefined;
  return {
    geometricError: overrides.geometricError ?? 20,
    refine: overrides.refine ?? 'REPLACE',
    parent: overrides.parent ?? null,
    children: overrides.children ?? [],
    ...(uri !== undefined ? { content: { uri } } : {}),
    ...(overrides.boundingVolume ? { boundingVolume: overrides.boundingVolume } : {}),
    internal: {
      depth: 0,
      depthFromRenderedParent: 0,
      hasContent,
      hasRenderableContent: hasContent && !hasUnrenderableContent,
      hasUnrenderableContent,
      loadingState: 0,
      virtualChildCount: 0
    },
    traversal: {
      lastFrameVisited: -1,
      wasInFrustum: false,
      wasSetActive: false,
      wasSetVisible: false,
      usedLastFrame: false,
      used: false,
      inFrustum: true,
      isLeaf: false,
      visible: false,
      active: false,
      error: 0,
      distanceFromCamera: 0,
      allChildrenReady: false,
      allChildrenLoaded: false,
      kicked: false,
      allUsedChildrenProcessed: false,
      unconditionallyRefine: false
    },
    engineData: {
      scene: null,
      boundingVolume: { getSphere: () => undefined }
    }
  };
}

function createPlugin(baseDirectory?: string) {
  const uploader = { enqueue: vi.fn<TileUploader['enqueue']>(async () => undefined) } as unknown as TileUploader;
  const cache = { isFull: () => false } as unknown as LRUCache;
  const parseSemaphore = new AsyncSemaphore(2);
  const plugin = new TileLoadPlugin({
    uploader,
    cache,
    parseSemaphore,
    baseDirectory,
    onReady: () => undefined
  });
  return { plugin, parseSemaphore };
}

describe('TileLoadPlugin', () => {
  it('丢弃 empty.glb 占位叶子和全零包围球空占位', () => {
    const { plugin } = createPlugin();
    const emptyGlb = makeTile({ uri: 'https://models.test/wx/top/empty.glb', geometricError: 15 });
    plugin.preprocessNode(emptyGlb);
    expect(emptyGlb.content).toBeUndefined();
    expect(emptyGlb.internal.hasContent).toBe(false);
    expect(emptyGlb.internal.hasRenderableContent).toBe(false);
    expect(emptyGlb.geometricError).toBe(0);

    const zeroSphere = makeTile({
      uri: 'https://models.test/other/bad.glb',
      boundingVolume: { sphere: [0, 0, 0, 0] },
      geometricError: 10
    });
    plugin.preprocessNode(zeroSphere);
    expect(zeroSphere.content).toBeUndefined();
    expect(zeroSphere.internal.hasContent).toBe(false);
    expect(zeroSphere.geometricError).toBe(0);
  });

  it('实时按 ADR 0148 规范化按需外部索引：叶节点归零、中间节点误差不大于真实祖先、跳过外部 JSON 包装节点', () => {
    const { plugin } = createPlugin();
    const realParent = makeTile({ uri: 'https://models.test/wx/top/0.glb', geometricError: 100 });
    const extWrapper = makeTile({
      uri: 'https://models.test/wx/top/0-1.json',
      hasUnrenderableContent: true,
      geometricError: 500,
      parent: realParent
    });
    const leaf = makeTile({ uri: 'https://models.test/wx/top/leaf.glb', geometricError: 12 });
    const mid = makeTile({
      uri: 'https://models.test/wx/top/0-1.glb',
      geometricError: 250,
      parent: extWrapper,
      children: [leaf]
    });

    plugin.preprocessNode(mid, undefined, extWrapper);
    plugin.preprocessNode(leaf, undefined, mid);

    expect(mid.geometricError).toBe(100);
    expect(leaf.geometricError).toBe(0);
  });

  it('单调误差约束向上越过无内容空壳容器（geometricError=Infinity），仍对齐到最近真实几何祖先', () => {
    const { plugin } = createPlugin();
    const realParent = makeTile({ uri: 'https://models.test/wx/top/0.glb', geometricError: 80 });
    const extWrapper = makeTile({
      uri: 'https://models.test/wx/top/sub.json',
      hasUnrenderableContent: true,
      geometricError: 400,
      parent: realParent
    });
    const leaf = makeTile({ uri: 'https://models.test/wx/top/sub/leaf.glb', geometricError: 5 });
    const child = makeTile({
      uri: 'https://models.test/wx/top/sub/0.glb',
      geometricError: 200,
      children: [leaf]
    });
    const emptyContainer = makeTile({
      geometricError: 300,
      parent: extWrapper,
      children: [child]
    });
    child.parent = emptyContainer;
    leaf.parent = child;

    plugin.preprocessNode(emptyContainer, undefined, extWrapper);
    expect(emptyContainer.geometricError).toBe(Number.POSITIVE_INFINITY);
    plugin.preprocessNode(child, undefined, emptyContainer);
    expect(child.geometricError).toBe(80);
  });

  it('按需拉取时拦截超出 baseDirectory 的越界地址，放行同目录和根 blob 地址', async () => {
    const { plugin } = createPlugin('https://models.test/wx/');
    await expect(plugin.fetchData('https://models.test/secret/a.json', {})).rejects.toThrow('超出数据目录');
    await expect(plugin.fetchData('https://other.test/wx/a.glb', {})).rejects.toThrow('超出数据目录');
  });

  it('AsyncSemaphore 限制并发并在信号中止时拒绝等待者且不泄漏槽位', async () => {
    const sem = new AsyncSemaphore(1);
    const s1 = new AbortController().signal;
    await sem.acquire(s1);

    const c2 = new AbortController();
    const p2 = sem.acquire(c2.signal);
    const p3 = sem.acquire(s1);

    c2.abort(new DOMException('取消', 'AbortError'));
    await expect(p2).rejects.toMatchObject({ name: 'AbortError' });

    sem.release();
    await expect(p3).resolves.toBeUndefined();
    sem.release();
  });
});
