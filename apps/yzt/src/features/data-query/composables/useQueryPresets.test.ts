import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { createMemoryStore } from '@/shared/storage/key-value-store';
import type { PreferenceScope } from '@/shared/storage/preference-scope';
import { PREFERENCE_WRITE_DEBOUNCE } from '@/shared/storage/use-preference';
import { required } from '@/shared/testing/required';
import { EMPTY_CONDITIONS } from '../conditions';
import type { QueryPresetPayload } from '../query-presets';
import { useQueryPresets } from './useQueryPresets';

const PAYLOAD: QueryPresetPayload = {
  objects: [
    {
      code: 'bgdc_dltb',
      year: 2025,
      name: '地类图斑',
      checked: true,
      conditions: {
        added: ['DLBM'],
        values: { DLBM: { control: 'SELECT', values: ['0101'] } },
        match: 'AND'
      },
      conditionCount: 1
    }
  ],
  currentKey: 'bgdc_dltb_2025',
  scope: { kind: 'region', code: '320100', label: '江苏省 / 南京市' }
};

async function flushReads() {
  await Promise.resolve();
  await Promise.resolve();
}

function makeScope(store = createMemoryStore()): { scope: PreferenceScope; abort: () => void } {
  const controller = new AbortController();
  return {
    scope: {
      store,
      key: name => `admin/${name}`,
      signal: controller.signal,
      onError: () => undefined
    },
    abort: () => controller.abort()
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('useQueryPresets 持久化与操作', () => {
  it('从偏好存储恢复常用方案与历史查询，并在保存、置顶、重命名、收藏、清空后防抖写入', async () => {
    vi.useFakeTimers();
    const store = createMemoryStore({
      'admin/data-query-presets': {
        version: 1,
        value: {
          saved: [
            { id: 's1', name: '旧普通', pinned: false, ...PAYLOAD },
            { id: 's2', name: '旧置顶', pinned: true, ...PAYLOAD }
          ],
          history: [{ id: 'h1', savedAt: 1000, ...PAYLOAD }]
        }
      }
    });
    const { scope } = makeScope(store);
    let tick = 5000;
    const effect = effectScope();
    const owner = required(
      effect.run(() => useQueryPresets({ preferences: scope, now: () => (tick += 1000) })),
      '查询方案拥有者'
    );

    await flushReads();
    // 恢复时自动规范化置顶顺序
    expect(owner.saved.value.map(item => item.id)).toStrictEqual(['s2', 's1']);
    expect(owner.history.value.map(item => item.id)).toStrictEqual(['h1']);

    const created = owner.save('新方案', PAYLOAD);
    expect(created?.name).toBe('新方案');
    expect(owner.saved.value.map(item => item.name)).toStrictEqual(['旧置顶', '新方案', '旧普通']);

    owner.togglePin(required(created, '新方案').id);
    expect(owner.saved.value[0]?.name).toBe('新方案');

    owner.rename(required(created, '新方案').id, '重命名方案');
    expect(owner.saved.value[0]?.name).toBe('重命名方案');

    // 记录另一条历史并收藏为常用方案
    owner.recordHistory({
      objects: [{ code: 'bgdc_gdzl', year: 2025, name: '耕地资源', checked: true, conditions: EMPTY_CONDITIONS, conditionCount: 0 }],
      currentKey: 'bgdc_gdzl_2025',
      scope: { kind: 'province' }
    });
    expect(owner.history.value).toHaveLength(2);
    const promoted = owner.promoteHistory(required(owner.history.value[0], '最新历史').id);
    expect(promoted?.name).toBe('耕地资源 2025 · 江苏省');

    await vi.advanceTimersByTimeAsync(PREFERENCE_WRITE_DEBOUNCE);
    const persisted = store.entries.get('admin/data-query-presets') as {
      version: number;
      value: { saved: readonly { name: string }[]; history: readonly unknown[] };
    };
    expect(persisted.version).toBe(1);
    expect(persisted.value.saved.map(item => item.name)).toStrictEqual([
      '重命名方案',
      '旧置顶',
      '耕地资源 2025 · 江苏省',
      '旧普通'
    ]);
    expect(persisted.value.history).toHaveLength(2);

    owner.clearSaved();
    owner.clearHistory();
    expect(owner.saved.value).toHaveLength(0);
    expect(owner.history.value).toHaveLength(0);
    effect.stop();
  });

  it('无偏好范围时在内存中照常工作，不依赖持久化', () => {
    const effect = effectScope();
    const owner = required(
      effect.run(() => useQueryPresets()),
      '内存方案拥有者'
    );
    const saved = owner.save('仅内存方案', PAYLOAD);
    expect(saved?.name).toBe('仅内存方案');
    expect(owner.saved.value).toHaveLength(1);
    owner.removeSaved(required(saved, '已保存').id);
    expect(owner.saved.value).toHaveLength(0);
    effect.stop();
  });

  it('首屏异步读取完成前写入新方案或历史时，旧库记录不会被覆写清空，而是在恢复后合并写回', async () => {
    vi.useFakeTimers();
    const memory = createMemoryStore();
    let resolveRead: ((value: unknown) => void) | undefined;
    const deferredStore = {
      ...memory,
      get: () =>
        new Promise(resolve => {
          resolveRead = resolve;
        })
    };
    const { scope } = makeScope(deferredStore);
    let tick = 5000;
    const effect = effectScope();
    const owner = required(
      effect.run(() => useQueryPresets({ preferences: scope, now: () => (tick += 1000) })),
      '延迟读取的方案拥有者'
    );

    // 异步读取完成前先新增一条方案与一条历史
    owner.save('首屏新方案', PAYLOAD);
    owner.recordHistory({
      objects: [
        { code: 'bgdc_gdzl', year: 2025, name: '耕地资源', checked: true, conditions: EMPTY_CONDITIONS, conditionCount: 0 }
      ],
      currentKey: 'bgdc_gdzl_2025',
      scope: { kind: 'province' }
    });

    // 此时旧库才返回历史已保存的数据
    required(resolveRead, '延迟读取回调')({
      version: 1,
      value: {
        saved: [{ id: 's-old', name: '原有方案', pinned: true, ...PAYLOAD }],
        history: [{ id: 'h-old', savedAt: 1000, ...PAYLOAD }]
      }
    });
    await flushReads();

    expect(owner.saved.value.map(item => item.name)).toStrictEqual(['原有方案', '首屏新方案']);
    expect(owner.history.value).toHaveLength(2);
    expect(owner.history.value[1]?.id).toBe('h-old');

    await vi.advanceTimersByTimeAsync(PREFERENCE_WRITE_DEBOUNCE);
    const persisted = memory.entries.get('admin/data-query-presets') as {
      value: { saved: readonly { name: string }[]; history: readonly { id: string }[] };
    };
    expect(persisted.value.saved.map(item => item.name)).toStrictEqual(['原有方案', '首屏新方案']);
    expect(persisted.value.history).toHaveLength(2);
    effect.stop();
  });
});
