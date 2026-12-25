import { diff } from '@maplibre/maplibre-gl-style-spec';
import type {
  DiffCommand,
  GeoJSONSourceSpecification,
  SourceSpecification,
  StyleSpecification
} from '@maplibre/maplibre-gl-style-spec';
import { sameImageFormat, type StyleImage, type StyleImages } from './style-image';

/** 样式图片的命令（ADR 0045 第 4 节）：style-spec 的 diff 不管图片 */
export type ImageCommand =
  | { readonly command: 'addImage'; readonly args: [id: string, image: StyleImage] }
  | { readonly command: 'updateImage'; readonly args: [id: string, image: StyleImage] }
  | { readonly command: 'removeImage'; readonly args: [id: string] };

/** 一条样式命令：按 `command` 分支后，`args` 的类型自动收窄 */
export type StyleCommand = DiffCommand | ImageCommand;

/** 样式快照：样式规范加上样式图片（图片不在样式规范里） */
export interface StyleSnapshot {
  readonly style: StyleSpecification;
  readonly images: StyleImages;
  /**
   * MapLibre 引擎的三维模型层插在这个图层下面（ADR 0147 第 2 节、ADR 0161）：插槽生效时是插槽的图层，否则是页面声明的
   * sceneBelow 分组及以上的第一个图层；都没有时在最上面。不在样式规范里，对比快照时不看它，只有它变了也会通知
   */
  readonly sceneBefore?: string;
  /**
   * 业务区划裁剪从这个图层上面开始（即 clipFrom 之前最后一个底图图层的 ID）：底图保留不被带有 mx:clip-mask 的掩码层裁掉，
   * 没有声明 clipFrom 或其之前没有图层时为 undefined
   */
  readonly clipAfter?: string;
}

// style-spec 的 deepEqual 不先比较引用，数据留在样式里就要逐个比坐标；两边换成同一个占位值后视为相同
const DATA_PLACEHOLDER: GeoJSONSourceSpecification['data'] = { type: 'FeatureCollection', features: [] };

function withoutGeoJsonData(style: StyleSpecification): StyleSpecification {
  let sources: Record<string, SourceSpecification> | undefined;
  for (const [id, source] of Object.entries(style.sources)) {
    if (source.type === 'geojson') {
      sources ??= { ...style.sources };
      sources[id] = { ...source, data: DATA_PLACEHOLDER };
    }
  }
  return sources ? { ...style, sources } : style;
}

// MapLibre 的 setLayerZoomRange 把 undefined 当作"不修改"，去掉了的缩放范围要删除图层再按原位置添加
function readdForRemovedZoomRange(
  before: StyleSpecification,
  after: StyleSpecification,
  layerId: string
): StyleCommand[] | undefined {
  const previous = before.layers.find(layer => layer.id === layerId);
  const index = after.layers.findIndex(layer => layer.id === layerId);
  if (previous === undefined || index === -1) {
    return undefined;
  }
  const next = after.layers[index];
  const removed =
    (previous.minzoom !== undefined && next.minzoom === undefined) ||
    (previous.maxzoom !== undefined && next.maxzoom === undefined);
  if (!removed) {
    return undefined;
  }
  // 图层属性的命令排在调整顺序之后，此时地图里的顺序已与新快照一致
  return [
    { command: 'removeLayer', args: [layerId] },
    { command: 'addLayer', args: [next, after.layers.at(index + 1)?.id] }
  ];
}

/**
 * 两份样式里同 ID 图层的 metadata 都相同：style-spec 的 diff 不比较 metadata，只改了它时没有命令，
 * 但适配器按它做事（如卷帘的一侧），快照还要交给视图
 */
export function sameLayerMetadata(before: StyleSpecification, after: StyleSpecification): boolean {
  const previous = new Map(before.layers.map(layer => [layer.id, layer.metadata]));
  // metadata 按样式规范是 JSON
  return after.layers.every(layer => JSON.stringify(previous.get(layer.id)) === JSON.stringify(layer.metadata));
}

/** 对比两份样式快照：GeoJSON 数据按引用比较，其余交给 style-spec（ADR 0022） */
export function diffStyle(before: StyleSpecification, after: StyleSpecification): StyleCommand[] {
  const commands: StyleCommand[] = [];
  // 重建的数据源，数据已经随 addSource 带上，不再单独更新
  const rebuiltSources = new Set<string>();

  for (const command of diff(withoutGeoJsonData(before), withoutGeoJsonData(after))) {
    if (command.command === 'setStyle') {
      // diff 失败时的退路，换回带真实数据的样式
      return [{ command: 'setStyle', args: [after] }];
    }
    if (command.command === 'addSource') {
      const [id] = command.args;
      rebuiltSources.add(id);
      commands.push({ command: 'addSource', args: [id, after.sources[id]] });
      continue;
    }
    if (command.command === 'setLayerZoomRange') {
      const readd = readdForRemovedZoomRange(before, after, command.args[0]);
      if (readd !== undefined) {
        commands.push(...readd);
        continue;
      }
    }
    commands.push(command);
  }

  for (const [id, source] of Object.entries(after.sources)) {
    const previous = before.sources[id];
    if (
      source.type === 'geojson' &&
      previous?.type === 'geojson' &&
      !rebuiltSources.has(id) &&
      previous.data !== source.data
    ) {
      commands.push({ command: 'setGeoJSONSourceData', args: [id, source.data] });
    }
  }

  return commands;
}

/**
 * 对比两份快照的图片，按引用比较：新出现的添加；换了对象的，格式相同时只换像素，不同时先删除再添加；
 * 没有了的删除。删除要等引用它的图层先改掉，所以单独返回、排在样式命令之后
 */
function diffImages(before: StyleImages, after: StyleImages): { leading: ImageCommand[]; trailing: ImageCommand[] } {
  const leading: ImageCommand[] = [];
  for (const [id, image] of Object.entries(after)) {
    const previous = before[id];
    if (previous === undefined) {
      leading.push({ command: 'addImage', args: [id, image] });
    } else if (previous !== image) {
      if (sameImageFormat(previous, image)) {
        leading.push({ command: 'updateImage', args: [id, image] });
      } else {
        leading.push({ command: 'removeImage', args: [id] }, { command: 'addImage', args: [id, image] });
      }
    }
  }
  const trailing: ImageCommand[] = Object.keys(before)
    .filter(id => !Object.hasOwn(after, id))
    .map(id => ({ command: 'removeImage', args: [id] }));
  return { leading, trailing };
}

/** 对比两份快照（ADR 0022、0045）：图片的添加、替换在样式命令之前，删除在之后；样式整体重建时不再单独处理图片 */
export function diffSnapshot(before: StyleSnapshot, after: StyleSnapshot): StyleCommand[] {
  const style = diffStyle(before.style, after.style);
  if (style.some(({ command }) => command === 'setStyle')) {
    return style;
  }
  const { leading, trailing } = diffImages(before.images, after.images);
  return [...leading, ...style, ...trailing];
}
