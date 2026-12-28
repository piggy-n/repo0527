import { computed, type ComputedRef, getCurrentScope, shallowRef } from 'vue';
import type { PreferenceScope } from '@/shared/storage/preference-scope';
import { usePreference } from '@/shared/storage/use-preference';
import {
  clonePresetPayload,
  defaultPresetName,
  EMPTY_QUERY_PRESETS,
  type HistoryQueryRecord,
  MAX_HISTORY_QUERIES,
  MAX_PRESET_NAME_LENGTH,
  normalizeSavedOrder,
  type QueryPresetPayload,
  type SavedQueryPreset,
  type StoredQueryPresets,
  storedQueryPresetsSchema,
  withPinnedToggled,
  withRecordedHistory,
  withRemovedById,
  withRenamedPreset,
  withSavedPreset
} from '../query-presets';

export interface QueryPresetsOptions {
  /** 页面提供的偏好范围；未传或未登录时不读写 IndexedDB，仅在当前会话内存中维护 */
  readonly preferences?: PreferenceScope | null;
  /** 测试时注入时间源 */
  readonly now?: () => number;
}

/** 本地查询方案与历史查询拥有者（经 shared/storage usePreference 持久化至 IndexedDB） */
export interface QueryPresets {
  readonly saved: ComputedRef<readonly SavedQueryPreset[]>;
  readonly history: ComputedRef<readonly HistoryQueryRecord[]>;
  /** 将当前查询快照保存为常用方案（名称为空时返回 null） */
  readonly save: (name: string, payload: QueryPresetPayload) => SavedQueryPreset | null;
  /** 将一条历史查询收藏到常用方案 */
  readonly promoteHistory: (id: string) => SavedQueryPreset | null;
  readonly togglePin: (id: string) => void;
  readonly rename: (id: string, name: string) => void;
  readonly removeSaved: (id: string) => void;
  readonly clearSaved: () => void;
  /** 记录一次已提交查询到历史查询（相同内容去重并刷新时间） */
  readonly recordHistory: (payload: QueryPresetPayload) => void;
  readonly removeHistory: (id: string) => void;
  readonly clearHistory: () => void;
}

const PREFERENCE_VERSION = 1;

function createId(prefix: string, now: () => number, seq: number): string {
  return `${prefix}-${now()}-${seq}`;
}

export function useQueryPresets(options: QueryPresetsOptions = {}): QueryPresets {
  if (!getCurrentScope()) {
    throw new Error('useQueryPresets 只能在组件的 setup 或 effectScope 中调用');
  }
  const now = options.now ?? Date.now;
  const state = shallowRef<StoredQueryPresets>(EMPTY_QUERY_PRESETS);
  let nextSeq = 1;

  if (options.preferences) {
    usePreference(options.preferences, {
      name: 'data-query-presets',
      version: PREFERENCE_VERSION,
      schema: storedQueryPresetsSchema,
      snapshot: () => state.value,
      restore: stored => {
        if (!stored) {
          return;
        }
        state.value = {
          saved: normalizeSavedOrder(stored.saved),
          history: stored.history.slice(0, MAX_HISTORY_QUERIES)
        };
      }
    });
  }

  const update = (next: StoredQueryPresets) => {
    state.value = next;
  };

  return {
    saved: computed(() => state.value.saved),
    history: computed(() => state.value.history),
    save: (rawName, payload) => {
      const name = rawName.trim().slice(0, MAX_PRESET_NAME_LENGTH);
      if (name === '' || payload.objects.length === 0) {
        return null;
      }
      const entry: SavedQueryPreset = {
        id: createId('preset', now, nextSeq++),
        name,
        pinned: false,
        ...clonePresetPayload(payload)
      };
      update({ ...state.value, saved: withSavedPreset(state.value.saved, entry) });
      return entry;
    },
    promoteHistory: id => {
      const target = state.value.history.find(item => item.id === id);
      if (!target || target.objects.length === 0) {
        return null;
      }
      const entry: SavedQueryPreset = {
        id: createId('preset', now, nextSeq++),
        name: defaultPresetName(target.objects, target.scope),
        pinned: false,
        ...clonePresetPayload(target)
      };
      update({ ...state.value, saved: withSavedPreset(state.value.saved, entry) });
      return entry;
    },
    togglePin: id => {
      const nextSaved = withPinnedToggled(state.value.saved, id);
      if (nextSaved !== state.value.saved) {
        update({ ...state.value, saved: nextSaved });
      }
    },
    rename: (id, name) => {
      const nextSaved = withRenamedPreset(state.value.saved, id, name);
      if (nextSaved !== state.value.saved) {
        update({ ...state.value, saved: nextSaved });
      }
    },
    removeSaved: id => {
      const nextSaved = withRemovedById(state.value.saved, id);
      if (nextSaved !== state.value.saved) {
        update({ ...state.value, saved: nextSaved });
      }
    },
    clearSaved: () => {
      if (state.value.saved.length > 0) {
        update({ ...state.value, saved: [] });
      }
    },
    recordHistory: payload => {
      if (payload.objects.length === 0) {
        return;
      }
      const record: HistoryQueryRecord = {
        id: createId('history', now, nextSeq++),
        savedAt: now(),
        ...clonePresetPayload(payload)
      };
      update({ ...state.value, history: withRecordedHistory(state.value.history, record) });
    },
    removeHistory: id => {
      const nextHistory = withRemovedById(state.value.history, id);
      if (nextHistory !== state.value.history) {
        update({ ...state.value, history: nextHistory });
      }
    },
    clearHistory: () => {
      if (state.value.history.length > 0) {
        update({ ...state.value, history: [] });
      }
    }
  };
}
