import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { regionTreeResponse } from '@/shared/map/region/test-data';
import { IndustryStatsPanel } from './IndustryStatsPanel';

const server = setupServer(
  mock.get('/backend/api/query/region/tree', () => HttpResponse.json(regionTreeResponse()))
);

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
});

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

// 按区划回显一份统计；failing 里的区划回出错的信封，held 里的等到放行才返回
function mockStats({ failing = new Set<string>(), held = new Set<string>() } = {}) {
  const requested: string[] = [];
  let release: (() => void) | undefined;
  const released = new Promise<void>(resolve => {
    release = resolve;
  });
  server.use(
    mock.get('/backend/api/statistics/industry-space', async ({ request }) => {
      const xzqdm = new URL(request.url).searchParams.get('xzqdm') ?? '';
      requested.push(xzqdm);
      if (held.has(xzqdm)) {
        await released;
      }
      if (failing.has(xzqdm)) {
        return HttpResponse.json({ code: 500, msg: '系统异常', success: false, data: null });
      }
      const data = {
        year: 2025,
        xzqdm,
        parcels: { count: 2, area: 30_000 },
        enterprises: null,
        buildings: null,
        industries: [{ name: '纺织业', parcels: 2, area: 30_000, enterprises: 0 }],
        spaces: []
      };
      return HttpResponse.json({ code: 200, msg: '操作成功', success: true, data });
    })
  );
  return { requested, release: () => release?.(), failing };
}

function mountPanel(region: string | null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return mount(IndustryStatsPanel, {
    props: { region },
    global: { plugins: [[VueQueryPlugin, { queryClient }]] }
  });
}

type PanelWrapper = ReturnType<typeof mountPanel>;

// 范围行的文字、是否标为忙；没有时为 null
function scopeOf(wrapper: PanelWrapper): string | null {
  const scope = wrapper.find('p');
  return scope.exists() ? scope.text() : null;
}

function busyOf(wrapper: PanelWrapper): string | null {
  const body = wrapper.find('[aria-busy]');
  return body.exists() ? (body.attributes('aria-busy') ?? null) : null;
}

describe('IndustryStatsPanel', () => {
  it('没有选区划时统计全省', async () => {
    const { requested } = mockStats();
    const wrapper = mountPanel(null);

    await vi.waitFor(() => expect(scopeOf(wrapper)).toBe('江苏省 · 2025'));
    expect(requested).toStrictEqual(['320000']);
  });

  it('换区划：新的回来以前显示上一个区划的、标为忙，回来以后换成新的', async () => {
    const { requested, release } = mockStats({ held: new Set(['320102']) });
    const wrapper = mountPanel('320100');
    await vi.waitFor(() => expect(scopeOf(wrapper)).toBe('南京市 · 2025'));

    await wrapper.setProps({ region: '320102' });
    await vi.waitFor(() => expect(requested).toStrictEqual(['320100', '320102']));
    expect(scopeOf(wrapper)).toBe('南京市 · 2025');
    expect(busyOf(wrapper)).toBe('true');

    release();
    await vi.waitFor(() => expect(scopeOf(wrapper)).toBe('南京市 / 玄武区 · 2025'));
    expect(busyOf(wrapper)).toBe('false');
  });

  it('新区划失败时只出提示，不显示上一个区划的数；重试成功后显示', async () => {
    const { failing } = mockStats({ failing: new Set(['320102']) });
    const wrapper = mountPanel('320100');
    await vi.waitFor(() => expect(scopeOf(wrapper)).toBe('南京市 · 2025'));

    await wrapper.setProps({ region: '320102' });
    await vi.waitFor(() => expect(wrapper.find('[data-notice=error]').exists()).toBe(true));
    expect(wrapper.get('[data-notice=error]').text()).toBe('统计失败：系统异常重试');
    expect(scopeOf(wrapper)).toBeNull();

    failing.clear();
    await wrapper.get('[data-notice=error] button').trigger('click');
    await vi.waitFor(() => expect(scopeOf(wrapper)).toBe('南京市 / 玄武区 · 2025'));
    expect(wrapper.find('[data-notice]').exists()).toBe(false);
  });

  it('新区划失败后重试：重试期间也不拿上一个区划的数占位，又失败时回到提示', async () => {
    const held = new Set<string>();
    const { requested, release } = mockStats({ failing: new Set(['320102']), held });
    const wrapper = mountPanel('320100');
    await vi.waitFor(() => expect(scopeOf(wrapper)).toBe('南京市 · 2025'));
    await wrapper.setProps({ region: '320102' });
    await vi.waitFor(() => expect(wrapper.find('[data-notice=error]').exists()).toBe(true));

    held.add('320102');
    await wrapper.get('[data-notice=error] button').trigger('click');
    await vi.waitFor(() => expect(requested).toStrictEqual(['320100', '320102', '320102']));
    await nextTick();

    expect(scopeOf(wrapper)).toBeNull();
    expect(wrapper.text()).not.toContain('纺织业');

    release();
    await vi.waitFor(() => expect(wrapper.find('[data-notice=error]').exists()).toBe(true));
    expect(scopeOf(wrapper)).toBeNull();
  });
});
