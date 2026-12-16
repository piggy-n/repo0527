import type { LabelEditTarget } from '@/shared/map/label-style';
import type { ResourceLayers } from './composables/useResourceLayers';
import type { ResourceSymbols } from './composables/useResourceSymbols';
import { labelFieldsOf } from './label-fields';
import { LABEL_PLACEMENT_NAMES, LABEL_PLACEMENTS, PLACEMENTS_OF } from './labels';

/** 资源的标注交给标注编辑器（ADR 0160）：显隐在资源图层，样式在符号；没有这个资源时没有可标注的内容 */
export function resourceLabelTarget(layers: ResourceLayers, symbols: ResourceSymbols, code: string): LabelEditTarget {
  const resource = layers.state.value.catalog?.resources.get(code);
  return {
    key: code,
    name: resource?.name ?? code,
    labeled: layers.state.value.displays.get(code)?.labeled ?? false,
    label: resource ? symbols.labelOf(code) : null,
    fields: labelFieldsOf(code),
    placements: resource
      ? PLACEMENTS_OF[resource.geometry].map(key => ({ key, name: LABEL_PLACEMENTS[key] }))
      : [],
    customized: symbols.hasLabelOverride(code),
    setLabeled: labeled => layers.setLabeled(code, labeled),
    set: ({ placement, ...patch }) => {
      const known = LABEL_PLACEMENT_NAMES.find(name => name === placement);
      if (placement !== undefined && known === undefined) {
        throw new RangeError(`没有放置方式 ${placement}`);
      }
      symbols.setLabel(code, known === undefined ? patch : { ...patch, placement: known });
    },
    preview: (field, color) => symbols.previewLabelColor(code, field, color),
    clearPreview: key => symbols.clearLabelPreview(key),
    reset: () => symbols.resetLabel(code)
  };
}
