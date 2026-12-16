import { z } from 'zod';
import { labelStyleOverrideShape } from '@/shared/map/label-style';
import type { SceneModel } from './catalog';
import { type ModelLabelOverride, nextModelLabelOverride } from './model-labels';

/**
 * 记下的三维模型（ADR 0167）：加入的模型（图层里的先后，最上面的在前）、隐藏的、白膜换过的效果；
 * 名称（ADR 0194）是后加的可选项，版本不变：关掉名称的、改过外观的。
 * 除了类型，还要自洽：加入的不重复，隐藏的、换过效果的、名称的两项都是加入了的
 */
export const storedSceneModelsSchema = z
  .object({
    added: z.array(z.string().min(1)),
    hidden: z.array(z.string().min(1)),
    effects: z.record(z.string(), z.string().min(1)),
    unlabeled: z.array(z.string().min(1)).optional(),
    labels: z.record(z.string(), z.object(labelStyleOverrideShape)).optional()
  })
  .refine(
    ({ added, hidden, effects, unlabeled = [], labels = {} }) =>
      new Set(added).size === added.length &&
      hidden.every(id => added.includes(id)) &&
      Object.keys(effects).every(id => added.includes(id)) &&
      unlabeled.every(id => added.includes(id)) &&
      Object.keys(labels).every(id => added.includes(id)),
    { message: '加入的模型有重复，或者隐藏的、换过效果的、名称设置过的没有加入' }
  );

export type StoredSceneModels = z.infer<typeof storedSceneModelsSchema>;

/** 模型拥有者里要记下的几项 */
export interface SceneModelsRecord {
  readonly added: readonly string[];
  readonly hidden: ReadonlySet<string>;
  readonly effects: ReadonlyMap<string, string>;
  /** 关掉名称的模型 */
  readonly unlabeled: ReadonlySet<string>;
  /** 名称改过的外观 */
  readonly labels: ReadonlyMap<string, ModelLabelOverride>;
}

/** 当前状态的存储格式：只记加入了的模型的隐藏、效果和名称 */
export function toStoredSceneModels({ added, hidden, effects, unlabeled, labels }: SceneModelsRecord): StoredSceneModels {
  return {
    added: [...added],
    hidden: added.filter(id => hidden.has(id)),
    effects: Object.fromEntries(added.flatMap(id => (effects.has(id) ? [[id, effects.get(id) ?? '']] : []))),
    unlabeled: added.filter(id => unlabeled.has(id)),
    labels: Object.fromEntries(added.flatMap(id => (labels.has(id) ? [[id, labels.get(id) ?? {}]] : [])))
  };
}

/**
 * 记下的模型按清单合并（ADR 0167）：清单里没有了的（换了服务器、站点缺这个模型，ADR 0164）丢掉；
 * 换过的效果只留白膜、清单里还有的那一种，其余按默认效果
 */
export function restoredSceneModels(stored: StoredSceneModels, models: readonly SceneModel[]): SceneModelsRecord {
  const known = new Map(models.map(model => [model.id, model]));
  const added = stored.added.filter(id => known.has(id));
  const effects = new Map(
    Object.entries(stored.effects).filter(([id, effectId]) => {
      const model = known.get(id);
      return model?.kind === 'white' && model.effects.some(effect => effect.id === effectId);
    })
  );
  // 外观按现在的默认再整理一次：和默认相同的项不留，整理完空了的不记
  const labels = new Map(
    Object.entries(stored.labels ?? {}).flatMap(([id, override]): [string, ModelLabelOverride][] => {
      const next = nextModelLabelOverride(undefined, override);
      return known.has(id) && Object.keys(next).length > 0 ? [[id, next]] : [];
    })
  );
  return {
    added,
    hidden: new Set(stored.hidden.filter(id => known.has(id))),
    effects,
    unlabeled: new Set((stored.unlabeled ?? []).filter(id => known.has(id))),
    labels
  };
}
