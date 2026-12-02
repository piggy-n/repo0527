// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { lazily } from './lazily';

describe('lazily', () => {
  it('第一次调用时才加载，之后共用同一次加载', async () => {
    const load = vi.fn<() => Promise<string>>(() => Promise.resolve('加载好了'));
    const get = lazily(load);

    expect(load).not.toHaveBeenCalled();
    expect(await Promise.all([get(), get()])).toStrictEqual(['加载好了', '加载好了']);
    expect(await get()).toBe('加载好了');
    expect(load).toHaveBeenCalledOnce();
  });

  it('加载失败时下次重新加载', async () => {
    const load = vi.fn<() => Promise<string>>();
    load.mockRejectedValueOnce(new Error('网络错误')).mockResolvedValueOnce('第二次');
    const get = lazily(load);

    const results = [await get().catch((error: unknown) => error), await get().catch((error: unknown) => error)];

    expect(results).toStrictEqual([new Error('网络错误'), '第二次']);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
