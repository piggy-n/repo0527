import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { DOMWrapper, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { regionGeometryResponse, regionTreeResponse } from '@/shared/map/region/test-data';
import { resourceTreeResponse } from '@/shared/resource-catalog/test-data';
import { DataQueryPage } from './DataQueryPage';

// 查询面板请求资源目录、区划目录/边界与查询结果
const server = setupServer(
  mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(resourceTreeResponse())),
  mock.get('*/resource-min-zooms.json', () => HttpResponse.json({})),
  mock.get('/backend/api/query/region/tree', () => HttpResponse.json(regionTreeResponse())),
  mock.get('/backend/api/query/region/tree/geometry', () => HttpResponse.json(regionGeometryResponse())),
  mock.get('/backend/resource-management/layer/attribute-dict', () =>
    HttpResponse.json({ code: 200, data: [] })
  ),
  mock.get('/backend/api/query/attr/page', () =>
    HttpResponse.json({
      total: 1,
      pageNum: 1,
      pageSize: 100,
      size: 1,
      startRow: 1,
      endRow: 1,
      pages: 1,
      list: [{ guid: 'a'.repeat(32), dlmc: '旱地' }]
    })
  ),
  mock.get('/backend/api/query/attr/byId', () =>
    HttpResponse.json([{ code: 'dlmc', name: '地类名称', value: '旱地', important: 'true' }])
  ),
  mock.get('/backend/api/query/scope/geojson', () =>
    HttpResponse.json([{ guid: 'a'.repeat(32), geom: '{"type":"Point","coordinates":[118.8,32.05]}' }])
  )
);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn<() => void>();
});

afterEach(() => {
  vi.unstubAllGlobals();
  // 浮层挂在 body 下，不随组件卸载
  document.body.innerHTML = '';
});

// jsdom 没有 matchMedia：窄屏时模拟一个始终匹配的版本，否则按宽屏
function stubNarrow() {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }));
}

// 画布用真实的 MapLibre，jsdom 里创建不出来；这里只看地图上的工具
function mountPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return mount(DataQueryPage, {
    // 导出与列设置 ElPopover 的开关依赖 Element 过渡钩子，关闭默认过渡替身
    global: {
      plugins: [createPinia(), [VueQueryPlugin, { queryClient }]],
      stubs: { MapCanvas: true, transition: false }
    },
    attachTo: document.body
  });
}

const ENTRY = '[aria-label="地图视角"] button[aria-label="行政区边界"]';
const popover = () => {
  const element = document.querySelector('[data-map-options="boundaries"]');
  return element instanceof HTMLElement ? new DOMWrapper(element) : null;
};
const popoverShown = () => popover()?.isVisible() === true;
const levelChecked = (label: string) =>
  popover()?.get<HTMLInputElement>(`label[aria-label="${label}"] input`).element.checked;
const pressed = (wrapper: VueWrapper) => wrapper.get(ENTRY).attributes('aria-pressed');

describe('DataQueryPage 的行政区边界', () => {
  it('入口在控制栏，没有单独的工具栏；默认只显示省界，底图卡还在', async () => {
    const wrapper = mountPage();
    // 只有控制栏，没有行政区边界的工具栏
    expect(wrapper.findAll('[role="toolbar"]').map(toolbar => toolbar.attributes('aria-label'))).toStrictEqual([
      '地图视角'
    ]);
    expect(wrapper.find('button[aria-label^="底图："]').exists()).toBe(true);
    expect(popoverShown()).toBe(false);

    await wrapper.get(ENTRY).trigger('click');
    expect(pressed(wrapper)).toBe('true');
    await vi.waitFor(() => expect(popoverShown()).toBe(true));
    expect(levelChecked('省界')).toBe(true);
    expect(levelChecked('市界')).toBe(false);
    expect(levelChecked('县界')).toBe(false);
  });

  it('窄屏时点入口让出左边；展开查询面板时浮层隐藏，打开的状态保留', async () => {
    stubNarrow();
    const wrapper = mountPage();
    const toggleLeft = (label: string) => wrapper.get(`button[aria-label="${label}"]`).trigger('click');
    // 先收起再展开查询面板：最后操作的是左边
    await toggleLeft('收起数据查询');
    await toggleLeft('展开数据查询');

    await wrapper.get(ENTRY).trigger('click');
    await vi.waitFor(() => expect(popoverShown()).toBe(true));
    expect(wrapper.find('button[aria-label="展开数据查询"]').exists()).toBe(true);

    await toggleLeft('展开数据查询');
    expect(pressed(wrapper)).toBe('false');
    await vi.waitFor(() => expect(popoverShown()).toBe(false));

    await wrapper.get(ENTRY).trigger('click');
    expect(pressed(wrapper)).toBe('true');
    await vi.waitFor(() => expect(popoverShown()).toBe(true));
  });

  it('点选入口无结果时置灰；查询后可激活点选，结果全屏最大化时隐藏右上工具区并关闭浮层与点选态', async () => {
    const wrapper = mountPage();
    const pickBtn = () => wrapper.get('[aria-label="地图视角"] button[aria-label="点选要素"]');
    expect(pickBtn().attributes('disabled')).toBeDefined();
    expect(pickBtn().attributes('aria-pressed')).toBe('false');

    // 选择地类图斑并提交属性查询
    const pickObjectBtn = wrapper.findAll('button').find(btn => btn.text().includes('选择资源'));
    expect(pickObjectBtn).toBeDefined();
    await pickObjectBtn?.trigger('click');
    await vi.waitFor(() => expect(wrapper.text()).toContain('地类图斑'));
    const yearBtn = wrapper.findAll('button').find(btn => btn.text().trim() === '2022');
    expect(yearBtn).toBeDefined();
    await yearBtn?.trigger('click');
    const doneBtn = wrapper.findAll('button').find(btn => btn.text().trim() === '完成');
    await doneBtn?.trigger('click');
    const queryBtn = wrapper.findAll('button').find(btn => btn.text().trim() === '查询');
    await queryBtn?.trigger('click');

    await vi.waitFor(() => expect(wrapper.find('[data-query-result]').exists()).toBe(true));
    expect(pickBtn().attributes('disabled')).toBeUndefined();

    // 激活点选并打开行政区边界浮层
    await pickBtn().trigger('click');
    expect(pickBtn().attributes('aria-pressed')).toBe('true');
    await wrapper.get(ENTRY).trigger('click');
    await vi.waitFor(() => expect(popoverShown()).toBe(true));

    // 最大化查询结果：覆盖右上区域（隐藏工具区与底图卡）、关闭边界浮层并退出点选
    await wrapper.get('button[aria-label="最大化查询结果"]').trigger('click');
    await vi.waitFor(() => {
      expect(wrapper.get('[aria-label="地图视角"]').isVisible()).toBe(false);
      expect(popoverShown()).toBe(false);
      expect(pickBtn().attributes('aria-pressed')).toBe('false');
    });

    // 还原查询结果：右上工具区重新可见
    await wrapper.get('button[aria-label="还原查询结果"]').trigger('click');
    await vi.waitFor(() => expect(wrapper.get('[aria-label="地图视角"]').isVisible()).toBe(true));
  });

  it('浏览态焦点位于画布容器时按 Esc 可关闭资源详情；点选态下画布容器内 Esc 交给工具不重复触发', async () => {
    const wrapper = mountPage();
    // 选资源并提交属性查询
    const pickObjectBtn = wrapper.findAll('button').find(btn => btn.text().includes('选择资源'));
    await pickObjectBtn?.trigger('click');
    await vi.waitFor(() => expect(wrapper.text()).toContain('地类图斑'));
    await wrapper
      .findAll('button')
      .find(btn => btn.text().trim() === '2022')
      ?.trigger('click');
    await wrapper
      .findAll('button')
      .find(btn => btn.text().trim() === '完成')
      ?.trigger('click');
    await wrapper
      .findAll('button')
      .find(btn => btn.text().trim() === '查询')
      ?.trigger('click');
    // 表格查询含 4 阶段 Loading 过渡（约 1040ms），放宽等待超时以待表格显现
    await vi.waitFor(
      () => expect(wrapper.findAll('button').some(btn => btn.text().trim() === '定位')).toBe(true),
      { timeout: 2500 }
    );

    // 点结果表行「定位」打开资源详情（此时处于浏览态 browse）
    await wrapper
      .findAll('button')
      .find(btn => btn.text().trim() === '定位')
      ?.trigger('click');
    await vi.waitFor(() => expect(wrapper.find('[data-query-detail-window]').exists()).toBe(true));

    // 打开结果栏「导出」与「列设置」浮层后按 Esc：只收起对应浮层，不穿透关闭资源详情
    await wrapper.get('button[aria-label="导出"]').trigger('click');
    await vi.waitFor(() =>
      expect(wrapper.get('button[aria-label="导出"]').attributes('aria-expanded')).toBe('true')
    );
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(wrapper.get('button[aria-label="导出"]').attributes('aria-expanded')).toBe('false')
    );
    expect(wrapper.find('[data-query-detail-window]').exists()).toBe(true);

    await wrapper.get('button[aria-label="列设置"]').trigger('click');
    await vi.waitFor(() =>
      expect(wrapper.get('button[aria-label="列设置"]').attributes('aria-expanded')).toBe('true')
    );
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(wrapper.get('button[aria-label="列设置"]').attributes('aria-expanded')).toBe('false')
    );
    expect(wrapper.find('[data-query-detail-window]').exists()).toBe(true);

    // 模拟焦点落在 .maplibregl-canvas-container 上按 Esc：浏览态应正常关闭详情卡
    const canvas = document.createElement('div');
    canvas.className = 'maplibregl-canvas-container';
    document.body.appendChild(canvas);
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(wrapper.find('[data-query-detail-window]').exists()).toBe(false));

    // 激活点选工具后在画布容器内按 Esc：window 监听让给地图工具，不额外直接退出点选态
    const pickBtn = wrapper.get('[aria-label="地图视角"] button[aria-label="点选要素"]');
    await pickBtn.trigger('click');
    expect(pickBtn.attributes('aria-pressed')).toBe('true');
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await Promise.resolve();
    expect(pickBtn.attributes('aria-pressed')).toBe('true');
  });
});
