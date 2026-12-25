// @vitest-environment node
import type { GeoJSONSourceSpecification, LayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it, vi } from 'vitest';
import type { StyleImage } from './style-image';
import { type StyleChange, type StyleGroup, StyleModel } from './style-model';

// 通知在微任务里发出，排在它后面的微任务执行时已经发完
const nextMicrotask = () => Promise.resolve();

const EMPTY: StyleGroup = { sources: {}, layers: [] };

function geojson(): GeoJSONSourceSpecification {
  return { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
}

function line(id: string, source: string, color = '#336699'): LayerSpecification {
  return { id, type: 'line', source, paint: { 'line-color': color } };
}

function lineGroup(id: string, color?: string): StyleGroup {
  return { sources: { [id]: geojson() }, layers: [line(`${id}-line`, id, color)] };
}

function createModel() {
  return new StyleModel({
    groups: ['basemap', 'business', 'highlight'],
    root: { glyphs: '/fonts/{fontstack}/{range}.pbf' }
  });
}

function listen(model: StyleModel<string>) {
  const changes: StyleChange[] = [];
  model.on('change', change => changes.push(change));
  return changes;
}

// 2 × 2 的图片；fill 是每个字节的值
const image = (fill = 0, overrides: Partial<StyleImage> = {}): StyleImage => ({
  width: 2,
  height: 2,
  data: new Uint8Array(16).fill(fill),
  ...overrides
});

// 每条命令的名称和第一个参数（ID 或图层）
const commandsOf = (change: StyleChange | undefined) =>
  change?.commands.map(({ command, args }) => [command, args[0]] as const);

// 三维模型层叠在 business 下面
function slotted() {
  return new StyleModel({ groups: ['basemap', 'business', 'highlight'], sceneBelow: 'business' });
}

// basemap 两层、business 两层、highlight 一层；模型层的上限是 highlight
function stacked() {
  const model = new StyleModel({ groups: ['basemap', 'business', 'highlight'], sceneBelow: 'highlight' });
  model.setGroups({
    basemap: lineGroup('roads'),
    business: {
      sources: { parcels: geojson(), rivers: geojson() },
      layers: [line('parcels-line', 'parcels'), line('rivers-line', 'rivers')]
    },
    highlight: lineGroup('picked')
  });
  return model;
}

describe('StyleModel', () => {
  it('composes groups in the declared order with the root properties', () => {
    using model = createModel();
    const basemap = lineGroup('tdt');
    const highlight = lineGroup('selected');

    model.setGroup('highlight', highlight);
    model.setGroup('basemap', basemap);

    expect(model.current).toEqual({
      glyphs: '/fonts/{fontstack}/{range}.pbf',
      version: 8,
      sources: { ...basemap.sources, ...highlight.sources },
      layers: [...basemap.layers, ...highlight.layers]
    });
  });

  it('counts one revision per commit, including setGroups with several groups', () => {
    using model = createModel();

    model.setGroups({ basemap: lineGroup('tdt'), business: lineGroup('dltb') });
    expect(model.revision).toBe(1);

    model.setGroup('highlight', lineGroup('selected'));
    expect(model.revision).toBe(2);
  });

  it('ignores a commit that keeps every group reference', async () => {
    using model = createModel();
    const changes = listen(model);
    const basemap = lineGroup('tdt');
    model.setGroup('basemap', basemap);
    await nextMicrotask();

    model.setGroup('basemap', basemap);
    model.setGroups({});
    await nextMicrotask();

    expect(model.revision).toBe(1);
    expect(changes).toHaveLength(1);
  });

  it('merges the commits of one tick into one notification', async () => {
    using model = createModel();
    const changes = listen(model);

    model.setGroup('basemap', lineGroup('tdt'));
    model.setGroup('business', lineGroup('dltb'));
    expect(changes).toHaveLength(0);
    await nextMicrotask();

    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ fromRevision: 0, toRevision: 2 });
    expect(changes[0]?.style).toBe(model.current);
    expect(changes[0]?.commands.map(command => command.command)).toEqual([
      'addSource',
      'addSource',
      'addLayer',
      'addLayer'
    ]);
  });

  it('diffs from the last notified snapshot', async () => {
    using model = createModel();
    const changes = listen(model);
    const business = lineGroup('dltb');
    model.setGroup('business', business);
    await nextMicrotask();

    model.setGroup('business', { ...business, layers: [line('dltb-line', 'dltb', '#993366')] });
    await nextMicrotask();

    expect(changes[1]).toMatchObject({
      fromRevision: 1,
      toRevision: 2,
      commands: [{ command: 'setPaintProperty', args: ['dltb-line', 'line-color', '#993366'] }]
    });
  });

  it('does not notify when a new group object has the same content', async () => {
    using model = createModel();
    const changes = listen(model);
    const basemap = lineGroup('tdt');
    model.setGroup('basemap', basemap);
    await nextMicrotask();

    model.setGroup('basemap', { ...basemap });
    await nextMicrotask();

    expect(model.revision).toBe(2);
    expect(changes).toHaveLength(1);
  });

  it('notifies a commit that only changes layer metadata: the view reads it from the snapshot', async () => {
    using model = createModel();
    const changes = listen(model);
    const sources = { dltb: geojson() };
    const tagged = (side: string): StyleGroup => ({
      sources,
      layers: [{ ...line('dltb-line', 'dltb'), metadata: { 'mx:swipe': side } }]
    });
    model.setGroup('business', tagged('left'));
    await nextMicrotask();

    // 只改了 metadata：style-spec 的 diff 没有命令，视图仍要拿到新的快照
    model.setGroup('business', tagged('right'));
    await nextMicrotask();
    // 内容相同的新对象不通知
    model.setGroup('business', tagged('right'));
    await nextMicrotask();

    expect(changes.map(change => [commandsOf(change), change.style.layers[0].metadata])).toStrictEqual([
      [
        [
          ['addSource', 'dltb'],
          ['addLayer', tagged('left').layers[0]]
        ],
        { 'mx:swipe': 'left' }
      ],
      [[], { 'mx:swipe': 'right' }]
    ]);
  });

  it('lets a listener commit during a notification', async () => {
    using model = createModel();
    const changes = listen(model);
    model.on('change', ({ toRevision }) => {
      if (toRevision === 1) {
        model.setGroup('highlight', lineGroup('selected'));
      }
    });

    model.setGroup('basemap', lineGroup('tdt'));
    await nextMicrotask();
    await nextMicrotask();

    expect(changes.map(({ fromRevision, toRevision }) => [fromRevision, toRevision])).toEqual([
      [0, 1],
      [1, 2]
    ]);
  });

  it('stops notifying a listener after it unsubscribes', async () => {
    using model = createModel();
    const listener = vi.fn<(change: StyleChange) => void>();
    const unsubscribe = model.on('change', listener);

    unsubscribe();
    model.setGroup('basemap', lineGroup('tdt'));
    await nextMicrotask();

    expect(listener).not.toHaveBeenCalled();
  });

  describe('images', () => {
    // 同一份数据源：GeoJSON 数据按引用比较，换对象会多出更新数据的命令
    const lines = lineGroup('dltb');
    const patternGroup = (images: Record<string, StyleImage>): StyleGroup => ({ ...lines, images });

    it('composes the images of all groups and notifies them with the snapshot', async () => {
      using model = createModel();
      const changes = listen(model);
      const stripe = image(1);

      model.setGroup('business', patternGroup({ 'business-stripe': stripe }));
      await nextMicrotask();

      expect(model.images).toStrictEqual({ 'business-stripe': stripe });
      expect(changes[0]?.images).toBe(model.images);
      // 图片先于引用它的图层添加
      expect(commandsOf(changes[0])).toStrictEqual([
        ['addImage', 'business-stripe'],
        ['addSource', 'dltb'],
        ['addLayer', { ...line('dltb-line', 'dltb') }]
      ]);
    });

    it('counts a commit that only changes images and compares images by reference', async () => {
      using model = createModel();
      const changes = listen(model);
      const stripe = image(1);
      model.setGroup('business', patternGroup({ 'business-stripe': stripe }));
      await nextMicrotask();

      model.setGroup('business', patternGroup({ 'business-stripe': stripe }));
      await nextMicrotask();
      expect(model.revision).toBe(2);
      expect(changes).toHaveLength(1);

      const repainted = image(2);
      model.setGroup('business', patternGroup({ 'business-stripe': repainted }));
      await nextMicrotask();
      expect(changes[1]?.commands).toStrictEqual([{ command: 'updateImage', args: ['business-stripe', repainted] }]);
    });

    it('replaces an image whose size, pixel ratio or SDF flag changes, and removes images after the style commands', async () => {
      using model = createModel();
      const changes = listen(model);
      model.setGroup('business', patternGroup({ a: image(), b: image(), c: image(), d: image(), e: image() }));
      await nextMicrotask();

      model.setGroups({
        business: {
          sources: {},
          layers: [],
          images: {
            // 只变宽、只变高
            a: image(0, { width: 4, data: new Uint8Array(32) }),
            e: image(0, { height: 1, data: new Uint8Array(8) }),
            b: image(0, { pixelRatio: 2 }),
            c: image(0, { sdf: true })
          }
        }
      });
      await nextMicrotask();

      expect(commandsOf(changes[1])).toStrictEqual([
        ['removeImage', 'a'],
        ['addImage', 'a'],
        ['removeImage', 'e'],
        ['addImage', 'e'],
        ['removeImage', 'b'],
        ['addImage', 'b'],
        ['removeImage', 'c'],
        ['addImage', 'c'],
        ['removeLayer', 'dltb-line'],
        ['removeSource', 'dltb'],
        ['removeImage', 'd']
      ]);
    });

    it('treats the default pixel ratio and SDF flag as equal to the explicit defaults', async () => {
      using model = createModel();
      const changes = listen(model);
      model.setGroup('business', patternGroup({ a: image() }));
      await nextMicrotask();

      model.setGroup('business', patternGroup({ a: image(3, { pixelRatio: 1, sdf: false }) }));
      await nextMicrotask();

      expect(commandsOf(changes[1])).toStrictEqual([['updateImage', 'a']]);
    });

    it('rejects an image ID used by two groups and invalid images, keeping the previous state', () => {
      using model = createModel();
      model.setGroup('basemap', { sources: {}, layers: [], images: { shared: image() } });
      const before = model.images;

      expect(() => model.setGroup('business', patternGroup({ shared: image() }))).toThrow(
        '图片 ID "shared" 在分组 basemap 和 business 中重复'
      );
      expect(() => model.setGroup('business', patternGroup({ a: image(0, { width: 3 }) }))).toThrow('数据长度 16');
      expect(() => model.setGroup('business', patternGroup({ a: image(0, { width: 0, data: new Uint8Array() }) }))).toThrow(
        '宽高不是正整数'
      );
      expect(() => model.setGroup('business', patternGroup({ a: image(0, { pixelRatio: 0 }) }))).toThrow('像素比不是正数');
      expect(model.images).toBe(before);
      expect(model.revision).toBe(1);
    });
  });

  describe('validation', () => {
    it('rejects a source ID used by two groups and keeps the previous state', () => {
      using model = createModel();
      model.setGroup('basemap', lineGroup('tdt'));
      const before = model.current;

      expect(() => model.setGroup('business', lineGroup('tdt'))).toThrow('数据源 ID "tdt" 在分组 basemap 和 business 中重复');
      expect(model.revision).toBe(1);
      expect(model.current).toBe(before);
      // 被拒绝的分组不能留在内部状态里，否则下一次提交才会暴露
      expect(() => model.setGroup('highlight', lineGroup('selected'))).not.toThrow();
      expect(Object.keys(model.current.sources)).toEqual(['tdt', 'selected']);
    });

    it('rejects duplicate layer IDs', () => {
      using model = createModel();
      const group: StyleGroup = { sources: { tdt: geojson() }, layers: [line('tdt-line', 'tdt'), line('tdt-line', 'tdt')] };

      expect(() => model.setGroup('basemap', group)).toThrow('图层 ID "tdt-line" 在分组 basemap 和 basemap 中重复');
    });

    it('rejects a layer whose source does not exist', () => {
      using model = createModel();

      expect(() => model.setGroup('highlight', { sources: {}, layers: [line('selected-line', 'dltb')] })).toThrow(
        '图层 "selected-line" 引用的数据源 "dltb" 不存在'
      );
    });

    it('requires removing a source together with the layers of other groups that use it', () => {
      using model = createModel();
      model.setGroups({
        business: lineGroup('dltb'),
        highlight: { sources: {}, layers: [line('dltb-selected', 'dltb', '#ff0000')] }
      });

      expect(() => model.setGroup('business', EMPTY)).toThrow('图层 "dltb-selected" 引用的数据源 "dltb" 不存在');

      model.setGroups({ business: EMPTY, highlight: EMPTY });
      expect(model.current.layers).toEqual([]);
    });

    it('rejects groups that were not declared', () => {
      using model = createModel();

      // @ts-expect-error 分组 ID 来自构造时声明的元组，未声明的 ID 类型检查应该报错
      expect(() => model.setGroup('measure', EMPTY)).toThrow('未声明的分组：measure');
    });

    it('keeps camera properties out of the style root', () => {
      // @ts-expect-error 相机归 CameraModel，写在样式根属性里会和它抢着控制相机
      using model = new StyleModel({ groups: ['basemap'], root: { center: [118.8, 32.05] } });

      expect(model.revision).toBe(0);
    });

    it('rejects duplicate group IDs in the declaration', () => {
      expect(() => new StyleModel({ groups: ['basemap', 'basemap'] })).toThrow('分组 ID 重复');
    });
  });

  describe('disposal', () => {
    it('drops a pending notification and rejects further use', async () => {
      const model = createModel();
      const listener = vi.fn<(change: StyleChange) => void>();
      model.on('change', listener);
      model.setGroup('basemap', lineGroup('tdt'));

      model[Symbol.dispose]();
      await nextMicrotask();

      expect(listener).not.toHaveBeenCalled();
      expect(() => model.setGroup('basemap', EMPTY)).toThrow('StyleModel 已释放');
      expect(() => model.on('change', listener)).toThrow('StyleModel 已释放');
      expect(() => model[Symbol.dispose]()).not.toThrow();
    });

    it('is disposed at the end of a using block', async () => {
      const listener = vi.fn<(change: StyleChange) => void>();
      {
        using model = createModel();
        model.on('change', listener);
        model.setGroup('basemap', lineGroup('tdt'));
      }
      await nextMicrotask();

      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('the 3D model layer slot (ADR 0147)', () => {
    it('has no slot without sceneBelow: the model layer goes on top', () => {
      using model = createModel();
      model.setGroups({ basemap: lineGroup('roads'), business: lineGroup('parcels') });

      expect(model.sceneBefore).toBeUndefined();
    });

    it('places the model layer under the first layer of the declared group or any group above it', async () => {
      using model = slotted();
      const changes: StyleChange[] = [];
      model.on('change', change => changes.push(change));

      model.setGroups({ basemap: lineGroup('roads'), business: lineGroup('parcels') });
      expect(model.sceneBefore).toBe('parcels-line');
      await nextMicrotask();
      expect(changes.at(-1)?.sceneBefore).toBe('parcels-line');

      // 声明的分组空了，上面的分组还有图层
      model.setGroups({ business: EMPTY, highlight: lineGroup('picked') });
      expect(model.sceneBefore).toBe('picked-line');
      await nextMicrotask();
      expect(changes.at(-1)?.sceneBefore).toBe('picked-line');

      // 以上都空了：在最上面，通知里也没有这一项
      model.setGroup('highlight', EMPTY);
      expect(model.sceneBefore).toBeUndefined();
      await nextMicrotask();
      expect(changes.at(-1)).not.toHaveProperty('sceneBefore');
    });

    it('rejects a slot that is not a declared group', () => {
      expect(
        () => new StyleModel({ groups: ['basemap'], sceneBelow: 'labels' as 'basemap' })
      ).toThrow('三维模型层所在的分组 labels 没有声明');
    });
  });

  describe('the runtime slot under a layer (ADR 0161)', () => {
    it('places the model layer under the slot layer when it is below the ceiling group', async () => {
      using model = stacked();
      const changes = listen(model);
      await nextMicrotask();
      changes.length = 0;
      const revision = model.revision;

      model.setSceneSlot('rivers-line');

      expect(model.sceneSlot).toBe('rivers-line');
      expect(model.sceneBefore).toBe('rivers-line');
      expect(model.revision).toBe(revision + 1);
      await nextMicrotask();
      // 只有位置变了：没有样式命令也要通知，视图按 sceneBefore 挪模型层
      expect(changes).toHaveLength(1);
      expect(changes[0].commands).toStrictEqual([]);
      expect(changes[0].sceneBefore).toBe('rivers-line');
      expect(changes[0].fromRevision).toBe(revision);
      expect(changes[0].toRevision).toBe(revision + 1);
    });

    it('falls back to the ceiling group when the slot layer is missing, at or above the ceiling', async () => {
      using model = stacked();
      model.setSceneSlot('rivers-line');
      const changes = listen(model);

      // 图层还没提交：按上限；提交以后插槽生效
      model.setSceneSlot('canals-line');
      expect(model.sceneBefore).toBe('picked-line');
      model.setGroup('business', {
        sources: { parcels: geojson(), canals: geojson() },
        layers: [line('parcels-line', 'parcels'), line('canals-line', 'canals')]
      });
      expect(model.sceneBefore).toBe('canals-line');
      // 插槽的图层删掉了：回到上限
      model.setGroup('business', lineGroup('parcels'));
      expect(model.sceneBefore).toBe('picked-line');
      // 插槽正好是上限分组的第一层：和按上限放是同一个位置（上限分组的后面几层、更上面的分组见下一个用例）
      model.setSceneSlot('picked-line');
      expect(model.sceneBefore).toBe('picked-line');
      await nextMicrotask();
      expect(changes.at(-1)?.sceneBefore).toBe('picked-line');
    });

    it('does not count or notify a slot change that leaves the position as it is', async () => {
      using model = stacked();
      const changes = listen(model);
      await nextMicrotask();
      changes.length = 0;
      const revision = model.revision;

      // 不在样式里的图层：位置还是上限
      model.setSceneSlot('canals-line');
      model.setSceneSlot('canals-line');

      expect(model.sceneSlot).toBe('canals-line');
      expect(model.revision).toBe(revision);
      await nextMicrotask();
      expect(changes).toStrictEqual([]);
    });

    it('notifies once when the slot moves away and back within one tick', async () => {
      using model = stacked();
      const changes = listen(model);
      await nextMicrotask();
      changes.length = 0;

      model.setSceneSlot('rivers-line');
      model.setSceneSlot(undefined);
      await nextMicrotask();

      // 和上次通知的位置一样，也没有命令：不通知
      expect(changes).toStrictEqual([]);
      expect(model.sceneBefore).toBe('picked-line');
    });

    it('ignores a slot on a later layer of the ceiling group or in a group above it: the ceiling group stays on top', async () => {
      using model = new StyleModel({ groups: ['basemap', 'business', 'highlight', 'labels'], sceneBelow: 'highlight' });
      model.setGroups({
        business: lineGroup('parcels'),
        highlight: { sources: { picked: geojson() }, layers: [line('picked-line', 'picked'), line('picked-casing', 'picked')] },
        labels: lineGroup('names')
      });
      const changes = listen(model);

      // 上限分组的第二层、上限以上的分组：都回到上限分组的第一层
      model.setSceneSlot('picked-casing');
      expect(model.sceneBefore).toBe('picked-line');
      model.setSceneSlot('names-line');
      expect(model.sceneBefore).toBe('picked-line');
      // 上限以下的照常生效
      model.setSceneSlot('parcels-line');
      expect(model.sceneBefore).toBe('parcels-line');
      model.setSceneSlot('picked-casing');
      expect(model.sceneBefore).toBe('picked-line');
      await nextMicrotask();
      expect(changes.at(-1)?.sceneBefore).toBe('picked-line');
    });

    it('works without a ceiling group: the slot alone decides, otherwise on top', () => {
      using model = createModel();
      model.setGroups({ basemap: lineGroup('roads'), business: lineGroup('parcels') });
      model.setSceneSlot('parcels-line');
      expect(model.sceneBefore).toBe('parcels-line');
      model.setSceneSlot(undefined);
      expect(model.sceneBefore).toBeUndefined();
    });
  });
});

describe('StyleModel.layerIdsOf（ADR 0174）', () => {
  it('给出这些分组当前的图层 ID；空的分组没有，不认识的分组抛错', () => {
    using model = new StyleModel({ groups: ['basemap', 'business', 'measure'] });
    model.setGroups({ basemap: lineGroup('tdt'), business: lineGroup('dltb') });

    expect([...model.layerIdsOf(['business', 'measure'])]).toStrictEqual(['dltb-line']);
    expect(model.layerIdsOf([]).size).toBe(0);
    expect(() => model.layerIdsOf(['labels'])).toThrow('没有分组 labels');
  });
});

describe('StyleModel.clipFrom（ADR 0199）', () => {
  it('未声明 clipFrom 或其之前没有图层时 clipAfter 为 undefined；有底图时取底图最后一层', async () => {
    using without = createModel();
    without.setGroups({ basemap: lineGroup('tdt'), business: lineGroup('dltb') });
    expect(without.clipAfter).toBeUndefined();

    using model = new StyleModel({ groups: ['basemap', 'business', 'mask'], clipFrom: 'business' });
    const changes = listen(model);
    expect(model.clipAfter).toBeUndefined();

    model.setGroup('business', lineGroup('dltb'));
    expect(model.clipAfter).toBeUndefined();

    model.setGroup('basemap', {
      sources: { bg: geojson(), tdt: geojson() },
      layers: [line('basemap-bg', 'bg'), line('basemap-tdt', 'tdt')]
    });
    expect(model.clipAfter).toBe('basemap-tdt');
    await nextMicrotask();
    expect(changes.at(-1)?.clipAfter).toBe('basemap-tdt');

    model.setGroup('basemap', EMPTY);
    expect(model.clipAfter).toBeUndefined();
    await nextMicrotask();
    expect(changes.at(-1)?.clipAfter).toBeUndefined();
  });

  it('声明不存在的 clipFrom 分组时抛错', () => {
    expect(() => new StyleModel({ groups: ['basemap', 'business'], clipFrom: 'missing' as 'basemap' })).toThrow(
      '区划裁剪起点的分组 missing 没有声明'
    );
  });
});
