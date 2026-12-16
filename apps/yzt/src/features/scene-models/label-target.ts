import type { LabelEditTarget } from '@/shared/map/label-style';
import type { SceneModels } from './composables/useSceneModels';

/** 模型的名称交给标注编辑器（ADR 0194）：文字就是模型的名称，没有字段、放置可选 */
export function modelLabelTarget(models: SceneModels, id: string): LabelEditTarget {
  const model = models.models.value.find(item => item.id === id);
  return {
    key: id,
    name: model?.name ?? id,
    labeled: models.labeledOf(id),
    label: model ? models.labelOf(id) : null,
    fields: [],
    placements: [],
    customized: models.hasLabelOverride(id),
    setLabeled: labeled => models.setLabeled(id, labeled),
    set: ({ field: _field, placement: _placement, ...patch }) => models.setLabel(id, patch),
    preview: (field, color) => models.previewLabelColor(id, field, color),
    clearPreview: key => models.clearLabelPreview(key),
    reset: () => models.resetLabel(id)
  };
}
