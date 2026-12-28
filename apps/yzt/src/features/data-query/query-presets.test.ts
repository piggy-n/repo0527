// @vitest-environment node
import type { DrawnShape } from '@mx/map-tools';
import { describe, expect, it } from 'vitest';
import { EMPTY_CONDITIONS } from './conditions';
import {
  defaultPresetName,
  formatHistoryTime,
  type HistoryQueryRecord,
  matchesHistoryTime,
  matchesPresetKeyword,
  MAX_HISTORY_QUERIES,
  mergeStoredPresets,
  type PresetObject,
  presetConditionCount,
  presetScopeText,
  type SavedQueryPreset,
  storedQueryPresetsSchema,
  withPinnedToggled,
  withRecordedHistory,
  withRemovedById,
  withRenamedPreset,
  withSavedPreset
} from './query-presets';

const SAMPLE_SHAPE: DrawnShape = {
  kind: 'rectangle',
  pixelSize: 0.001,
  polygon: {
    type: 'Polygon',
    coordinates: [
      [
        [118.7, 32.0],
        [118.9, 32.0],
        [118.9, 32.2],
        [118.7, 32.2],
        [118.7, 32.0]
      ]
    ]
  }
};

const OBJ_DLTB: PresetObject = {
  code: 'bgdc_dltb',
  year: 2025,
  name: '地类图斑',
  checked: true,
  conditions: {
    added: ['DLBM'],
    values: { DLBM: { control: 'SELECT', values: ['0101', '0103'] } },
    match: 'AND'
  },
  conditionCount: 1
};

const OBJ_GDZL: PresetObject = {
  code: 'bgdc_gdzl',
  year: 2025,
  name: '耕地资源',
  checked: true,
  conditions: EMPTY_CONDITIONS,
  conditionCount: 0
};

function makeSaved(id: string, name: string, pinned = false): SavedQueryPreset {
  return {
    id,
    name,
    pinned,
    objects: [OBJ_DLTB],
    currentKey: 'bgdc_dltb_2025',
    scope: { kind: 'region', code: '320100', label: '江苏省 / 南京市' }
  };
}

describe('query-presets 纯逻辑与 schema 校验', () => {
  it('校验含行政区与绘制几何（含 pixelSize: null）的存储结构，单条损坏时仅剔除损坏项而非整包作废', () => {
    const valid = {
      saved: [
        {
          ...makeSaved('p1', '框选方案', true),
          scope: { kind: 'shape', shape: SAMPLE_SHAPE }
        },
        {
          ...makeSaved('p-null-px', '无像素尺寸方案', false),
          scope: { kind: 'shape', shape: { ...SAMPLE_SHAPE, pixelSize: null } }
        }
      ],
      history: [
        {
          id: 'h1',
          savedAt: 1_700_000_000_000,
          objects: [OBJ_DLTB, OBJ_GDZL],
          currentKey: 'bgdc_dltb_2025',
          scope: { kind: 'province' }
        }
      ]
    };
    const parsedValid = storedQueryPresetsSchema.safeParse(valid);
    expect(parsedValid.success).toBe(true);
    expect(parsedValid.data?.saved).toHaveLength(2);

    // 含空对象与坏几何的损坏项只会被逐项剔除，保留同批合法记录
    const mixed = storedQueryPresetsSchema.safeParse({
      saved: [
        makeSaved('p-good', '正常方案'),
        { ...makeSaved('p-empty', '空方案'), objects: [] },
        {
          ...makeSaved('p-bad-geom', '坏几何'),
          scope: {
            kind: 'shape',
            shape: { kind: 'polygon', pixelSize: 0.001, polygon: { type: 'Polygon', coordinates: [[[118, 32]]] } }
          }
        }
      ],
      history: [
        { id: 'h-bad', savedAt: -1, objects: [], currentKey: null, scope: { kind: 'province' } },
        {
          id: 'h-good',
          savedAt: 1_700_000_000_000,
          objects: [OBJ_DLTB],
          currentKey: 'bgdc_dltb_2025',
          scope: { kind: 'province' }
        }
      ]
    });
    expect(mixed.success).toBe(true);
    expect(mixed.data?.saved.map(item => item.id)).toStrictEqual(['p-good']);
    expect(mixed.data?.history.map(item => item.id)).toStrictEqual(['h-good']);
  });

  it('mergeStoredPresets 将恢复前新增的方案与历史合并到旧库之上且不丢失旧记录', () => {
    const oldSaved = makeSaved('s-old', '旧方案', true);
    const newSaved = makeSaved('s-new', '新方案', false);
    const oldHistory: HistoryQueryRecord = {
      id: 'h-old',
      savedAt: 1000,
      objects: [OBJ_DLTB],
      currentKey: 'bgdc_dltb_2025',
      scope: { kind: 'province' }
    };
    const newHistory: HistoryQueryRecord = {
      id: 'h-new',
      savedAt: 2000,
      objects: [OBJ_GDZL],
      currentKey: 'bgdc_gdzl_2025',
      scope: { kind: 'province' }
    };
    const merged = mergeStoredPresets(
      { saved: [oldSaved], history: [oldHistory] },
      { saved: [newSaved], history: [newHistory] }
    );
    expect(merged.saved.map(item => item.id)).toStrictEqual(['s-old', 's-new']);
    expect(merged.history.map(item => item.id)).toStrictEqual(['h-new', 'h-old']);
  });

  it('常用方案的保存、置顶/取消置顶、重命名与删除顺序符合规则', () => {
    let list: readonly SavedQueryPreset[] = [makeSaved('p1', '方案一', true), makeSaved('p2', '方案二', false)];

    // 新增非置顶方案插入在置顶项之后、非置顶区首位
    list = withSavedPreset(list, makeSaved('p3', '方案三', false));
    expect(list.map(item => `${item.id}:${item.pinned}`)).toStrictEqual(['p1:true', 'p3:false', 'p2:false']);

    // 置顶 p2：跃升至置顶区首位
    list = withPinnedToggled(list, 'p2');
    expect(list.map(item => `${item.id}:${item.pinned}`)).toStrictEqual(['p2:true', 'p1:true', 'p3:false']);

    // 取消置顶 p1：退回非置顶区首位
    list = withPinnedToggled(list, 'p1');
    expect(list.map(item => `${item.id}:${item.pinned}`)).toStrictEqual(['p2:true', 'p1:false', 'p3:false']);

    // 重命名去除首尾空格，空白名不改动
    list = withRenamedPreset(list, 'p3', '  水田专题  ');
    expect(list.find(item => item.id === 'p3')?.name).toBe('水田专题');
    expect(withRenamedPreset(list, 'p3', '   ')).toBe(list);

    // 删除指定项
    list = withRemovedById(list, 'p1');
    expect(list.map(item => item.id)).toStrictEqual(['p2', 'p3']);
  });

  it('历史查询按内容去重刷新到顶部，并按 200 条上限滚动淘汰最早记录', () => {
    const base: HistoryQueryRecord = {
      id: 'h1',
      savedAt: 1000,
      objects: [OBJ_DLTB],
      currentKey: 'bgdc_dltb_2025',
      scope: { kind: 'region', code: '320100', label: '江苏省 / 南京市' }
    };
    const other: HistoryQueryRecord = {
      id: 'h2',
      savedAt: 2000,
      objects: [OBJ_GDZL],
      currentKey: 'bgdc_gdzl_2025',
      scope: { kind: 'province' }
    };
    let history = withRecordedHistory([other, base], { ...base, id: 'h3', savedAt: 3000 });
    expect(history.map(item => item.id)).toStrictEqual(['h3', 'h2']);

    // 超过 MAX_HISTORY_QUERIES 时自动截断到 200 条
    const many: HistoryQueryRecord[] = Array.from({ length: MAX_HISTORY_QUERIES }, (_, idx) => ({
      id: `item-${idx}`,
      savedAt: idx + 1,
      objects: [{ ...OBJ_DLTB, year: 2000 + idx }],
      currentKey: `bgdc_dltb_${2000 + idx}`,
      scope: { kind: 'province' }
    }));
    history = withRecordedHistory(many, {
      id: 'newest',
      savedAt: 999_999,
      objects: [OBJ_GDZL],
      currentKey: 'bgdc_gdzl_2025',
      scope: { kind: 'province' }
    });
    expect(history).toHaveLength(MAX_HISTORY_QUERIES);
    expect(history[0]?.id).toBe('newest');
    expect(history.at(-1)?.id).toBe(`item-${MAX_HISTORY_QUERIES - 2}`);
  });

  it('关键词、时间范围筛选、默认名称与相对时间展示正确', () => {
    const preset = makeSaved('p1', '南京水田核查');
    expect(presetScopeText(preset.scope)).toBe('江苏省 / 南京市');
    expect(presetScopeText({ kind: 'shape', shape: SAMPLE_SHAPE })).toBe('框选区域');
    expect(presetConditionCount([OBJ_DLTB, OBJ_GDZL])).toBe(1);
    expect(defaultPresetName([OBJ_DLTB], preset.scope)).toBe('地类图斑 2025 · 南京市');
    expect(defaultPresetName([OBJ_DLTB, OBJ_GDZL], { kind: 'province' })).toBe('地类图斑 2025 等 2 项 · 江苏省');

    expect(matchesPresetKeyword(preset, '水田')).toBe(true);
    expect(matchesPresetKeyword(preset, '南京')).toBe(true);
    expect(matchesPresetKeyword(preset, '2025')).toBe(true);
    expect(matchesPresetKeyword(preset, '无锡')).toBe(false);

    const now = new Date(2026, 11, 27, 15, 30, 0).getTime();
    const tenMinAgo = now - 10 * 60 * 1000;
    const earlierToday = new Date(2026, 11, 27, 9, 5, 0).getTime();
    const fiveDaysAgo = now - 5 * 24 * 60 * 60 * 1000;
    const fortyDaysAgo = now - 40 * 24 * 60 * 60 * 1000;

    expect(formatHistoryTime(now - 20_000, now)).toBe('刚刚');
    expect(formatHistoryTime(tenMinAgo, now)).toBe('10 分钟前');
    expect(formatHistoryTime(earlierToday, now)).toBe('今天 09:05');
    expect(formatHistoryTime(fiveDaysAgo, now)).toBe('12-22 15:30');

    expect(matchesHistoryTime(earlierToday, 'today', now)).toBe(true);
    expect(matchesHistoryTime(fiveDaysAgo, 'today', now)).toBe(false);
    expect(matchesHistoryTime(fiveDaysAgo, '7d', now)).toBe(true);
    expect(matchesHistoryTime(fortyDaysAgo, '30d', now)).toBe(false);
    expect(matchesHistoryTime(fortyDaysAgo, 'all', now)).toBe(true);
  });
});
