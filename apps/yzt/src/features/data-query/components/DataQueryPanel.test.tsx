import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { HttpResponse, http as mock } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { regionGeometryResponse, regionTreeResponse } from '@/shared/map/region/test-data';
import { resourceTreeResponse } from '@/shared/resource-catalog/test-data';
import { required } from '@/shared/testing/required';
import { EMPTY_CONDITIONS, withValue } from '../conditions';
import { type DataQuery, useDataQuery } from '../composables/useDataQuery';
import { DataQueryPanel } from './DataQueryPanel';

const server = setupServer(
  mock.get('/backend/resource-map/base/tree', () => HttpResponse.json(resourceTreeResponse())),
  mock.get('*/resource-min-zooms.json', () => HttpResponse.json({})),
  mock.get('/backend/api/query/region/tree', () => HttpResponse.json(regionTreeResponse())),
  mock.get('/backend/api/query/region/tree/geometry', () => HttpResponse.json(regionGeometryResponse())),
  mock.get('/backend/api/query/attr/page', () =>
    HttpResponse.json({ total: 1, pageNum: 1, pages: 1, list: [{ mc: '测试' }] })
  ),
  mock.get('/backend/resource-management/layer/attribute-dict', () =>
    HttpResponse.json({
      code: 200,
      success: true,
      data: [
        {
          attrId: 'a1',
          name: '名称',
          code: 'MC',
          fieldType: 'Char',
          enable: 'true',
          enableImportant: 'true',
          control: 'INPUT',
          dict: null,
          dictName: null,
          dictItems: []
        }
      ]
    })
  )
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  document.body.innerHTML = '';
});
afterAll(() => server.close());

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };

async function mountPanel() {
  let query: DataQuery | undefined;
  const Host = defineComponent({
    setup() {
      const map = provideMap({ groups: [], camera: CAMERA });
      const owner = useDataQuery({ map });
      query = owner;
      return () => <DataQueryPanel query={owner} />;
    }
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = mount(Host, {
    global: { plugins: [[VueQueryPlugin, { queryClient }]] },
    attachTo: document.body
  });
  const owner = required(query, '数据查询拥有者');
  await vi.waitFor(() => expect(owner.catalogStatus.value).toBe('ready'));
  return { wrapper, query: owner };
}

describe('DataQueryPanel 折叠、聚焦与资源目录交互', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn<() => void>();
  });

  it('步骤 ③ 收起时点击摘要字段自动展开并闪烁；折叠 ① ② 显示摘要；禁用清除按钮由 span 包裹', async () => {
    const { wrapper, query } = await mountPanel();
    query.layers.toggleYear('bgdc_dltb', 2022);
    await vi.waitFor(() => expect(query.fieldsOf('bgdc_dltb_2022').status).toBe('ready'));
    await flushPromises();

    // 禁用态清除属性条件按钮外包 span，保证 ElTooltip 悬停与移出事件正常
    const clearBtn = wrapper.get('button[aria-label="清除属性条件"]');
    expect(clearBtn.attributes('disabled')).toBeDefined();
    expect(clearBtn.element.parentElement?.tagName).toBe('SPAN');

    // 折叠 ① 和 ② 后标题旁显示简短摘要
    await wrapper.get('button[aria-label="收起查询对象"]').trigger('click');
    expect(wrapper.get('[data-query-step="objects"]').text()).toContain('1 项');
    await wrapper.get('button[aria-label="收起查询范围"]').trigger('click');
    expect(wrapper.get('[data-query-step="scope"]').text()).toContain('江苏省');

    // 填条件后折叠 ③，触发 focusField 应自动展开 ③ 并挂载并闪烁对应字段卡片
    query.layers.setConditions(
      'bgdc_dltb_2022',
      withValue(EMPTY_CONDITIONS, 'MC', { control: 'INPUT', items: [{ operator: 'EQ', text: '甲' }], join: 'OR' })
    );
    await wrapper.get('button[aria-label="收起属性条件"]').trigger('click');
    expect(wrapper.find('[data-condition-form]').exists()).toBe(false);

    query.focusField('bgdc_dltb_2022', 'MC');
    await flushPromises();
    expect(wrapper.find('[data-condition-form]').exists()).toBe(true);
    expect(wrapper.get('[data-condition-field="MC"]').classes().some(name => name.includes('flash'))).toBe(true);
  });

  it('资源目录底栏显示上限 8；关闭目录清空搜索词，重新打开展示全量树', async () => {
    const { wrapper } = await mountPanel();
    const pickEmpty = required(
      wrapper.findAll('button').find(button => button.text().includes('选择资源')),
      '选择资源按钮'
    );
    await pickEmpty.trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-resource-picker]').text()).toContain('已选 0 / 8');

    const search = wrapper.get<HTMLInputElement>('[data-resource-picker] input[aria-label="搜索资源"]');
    await search.setValue('坑塘');
    await flushPromises();
    await wrapper.get('[data-resource-picker] button[aria-label="返回"]').trigger('click');
    await flushPromises();

    // 重新打开后搜索框已清空
    const reopen = required(
      wrapper.findAll('button').find(button => button.text().includes('选择资源')),
      '重新打开选择资源按钮'
    );
    await reopen.trigger('click');
    await flushPromises();
    expect(wrapper.get<HTMLInputElement>('[data-resource-picker] input[aria-label="搜索资源"]').element.value).toBe('');
  });

  it('步骤 ③ 下划线页签点击 × 同步移除对应查询对象', async () => {
    const { wrapper, query } = await mountPanel();
    query.layers.toggleYear('bgdc_dltb', 2022);
    query.layers.toggleYear('bgdc_dltb', 2023);
    await flushPromises();

    const removeTabBtn = wrapper.get('[data-query-step="conditions"] button[aria-label="移除页签：地类图斑 2023"]');
    await removeTabBtn.trigger('click');
    await flushPromises();
    expect(query.layers.entries.value.map(entry => entry.key)).toStrictEqual(['bgdc_dltb_2022']);
  });

  it('结果过时时底部查询按钮文案切为“重新查询”，再次查询后恢复为“查询”', async () => {
    const { wrapper, query } = await mountPanel();
    query.layers.toggleYear('bgdc_dltb', 2022);
    await vi.waitFor(() => expect(query.fieldsOf('bgdc_dltb_2022').status).toBe('ready'));
    await flushPromises();

    const primaryBtn = () => wrapper.get('footer button.el-button--primary');
    expect(primaryBtn().text()).toBe('查询');

    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    expect(primaryBtn().text()).toBe('查询');

    // 修改查询范围造成结果过时：主按钮变为「重新查询」
    query.scope.setRegion('320100');
    await flushPromises();
    expect(query.stale.value).toBe(true);
    expect(primaryBtn().text()).toBe('重新查询');

    // 重新提交后恢复「查询」
    expect(query.submit()).toStrictEqual({ kind: 'submitted' });
    await flushPromises();
    expect(query.stale.value).toBe(false);
    expect(primaryBtn().text()).toBe('查询');
  });

  it('保存方案与查询方案浮层支持点击外部与 Esc 关闭；重命名编辑态按 Esc 先退出编辑，点击历史时间下拉不误关', async () => {
    const { wrapper, query } = await mountPanel();
    query.layers.toggleYear('bgdc_dltb', 2022);
    await flushPromises();

    // 打开保存方案浮层 -> 单击外部关闭（useLightDismiss 监听 document capture 的 pointerdown + click）
    await wrapper.get('[data-save-preset-trigger]').trigger('click');
    expect(wrapper.find('input[data-save-preset-input]').exists()).toBe(true);
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10, detail: 1 }));
    await flushPromises();
    expect(wrapper.find('input[data-save-preset-input]').exists()).toBe(false);

    // 存入一条常用方案并打开查询方案浮层
    query.savePreset('测试方案');
    await wrapper.get('[data-query-presets-trigger]').trigger('click');
    expect(wrapper.find('[data-presets-tab="saved"]').exists()).toBe(true);

    // 点击挂到 body 的时间筛选下拉 popper（.mx-query-presets-popper）不关闭浮层
    const popper = document.createElement('div');
    popper.className = 'mx-query-presets-popper';
    document.body.appendChild(popper);
    popper.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 20, clientY: 20 }));
    popper.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 20, clientY: 20, detail: 1 }));
    await flushPromises();
    expect(wrapper.find('[data-presets-tab="saved"]').exists()).toBe(true);

    // 进入内联重命名后按第一次 Esc 仅取消重命名，浮层保持打开；第二次 Esc 关闭浮层
    await wrapper.get('[data-preset-action="rename"]').trigger('click');
    expect(wrapper.find('input[data-preset-rename-input]').exists()).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(wrapper.find('input[data-preset-rename-input]').exists()).toBe(false);
    expect(wrapper.find('[data-presets-tab="saved"]').exists()).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-presets-tab="saved"]').exists()).toBe(false);
  });

  it('行尾标注按钮仅展开标注浮层（不自动开启开关），与查询方案互斥，取消勾选时自动关闭', async () => {
    const { wrapper, query } = await mountPanel();
    query.layers.toggleYear('bgdc_dltb', 2022);
    await flushPromises();

    // 点击行尾标注图标打开浮层，但保持显示标注开关默认关闭（1.A）
    await wrapper.get('[data-label-trigger="bgdc_dltb_2022"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-label-editor="bgdc_dltb_2022"]').exists()).toBe(true);
    expect(query.labels.targetOf('bgdc_dltb_2022').labeled).toBe(false);

    // 打开开关后拥有者状态更新，地图分组输出标注层
    query.labels.setLabeled('bgdc_dltb_2022', true);
    await flushPromises();
    expect(query.labels.deriveLabelsGroup().layers.map(layer => layer.id)).toStrictEqual(['query-labels-bgdc_dltb_2022']);

    // 打开查询方案浮层时与标注浮层互斥
    await wrapper.get('[data-query-presets-trigger]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-label-editor="bgdc_dltb_2022"]').exists()).toBe(false);
    expect(wrapper.find('[data-presets-tab="saved"]').exists()).toBe(true);

    // 重新打开标注浮层后取消勾选该对象，浮层自动关闭
    await wrapper.get('[data-label-trigger="bgdc_dltb_2022"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-label-editor="bgdc_dltb_2022"]').exists()).toBe(true);

    query.layers.setChecked('bgdc_dltb_2022', false);
    await flushPromises();
    expect(wrapper.find('[data-label-editor="bgdc_dltb_2022"]').exists()).toBe(false);
    expect(wrapper.get('[data-label-trigger="bgdc_dltb_2022"]').attributes('disabled')).toBeDefined();
  });

  it('浮层内展开下拉框或取色器时按 Esc 放行给子控件，不抢先关闭外层浮层', async () => {
    const { wrapper, query } = await mountPanel();
    query.layers.toggleYear('bgdc_dltb', 2022);
    await flushPromises();
    await wrapper.get('[data-query-presets-trigger]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-presets-tab="saved"]').exists()).toBe(true);

    // 模拟已展开的 Element Plus 下拉框（aria-hidden="false" 且可见）
    const openSelect = document.createElement('div');
    openSelect.className = 'el-popper el-select__popper';
    openSelect.setAttribute('aria-hidden', 'false');
    document.body.appendChild(openSelect);
    const childHeard = vi.fn<() => void>();
    openSelect.addEventListener('keydown', childHeard);

    openSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(childHeard).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-presets-tab="saved"]').exists()).toBe(true);

    // 子下拉收起（aria-hidden="true"）后再按 Esc，外层浮层正常关闭
    openSelect.setAttribute('aria-hidden', 'true');
    openSelect.style.display = 'none';
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-presets-tab="saved"]').exists()).toBe(false);
  });

  it('条件查询执行期间底栏切换为“查询中…”与“取消查询”，智能问数解析期间展示“取消”并均可点击中止', async () => {
    const abortSpy = vi.spyOn(XMLHttpRequest.prototype, 'abort');
    const pendingReleases: (() => void)[] = [];
    server.use(
      mock.get('/backend/api/query/attr/page', async () => {
        await new Promise<void>(resolve => {
          pendingReleases.push(resolve);
        });
        return HttpResponse.json({ total: 1, pageNum: 1, pages: 1, list: [{ mc: '测试' }] });
      })
    );

    try {
      const { wrapper, query } = await mountPanel();
      query.layers.toggleYear('bgdc_dltb', 2022);
      await flushPromises();

      // 提交查询：底栏右侧次按钮从「清空结果」切为「取消查询」
      query.submit();
      await vi.waitFor(() => expect(wrapper.find('[data-query-cancel]').exists()).toBe(true));
      expect(wrapper.text()).toContain('查询中…');
      expect(wrapper.get('[data-query-cancel]').text()).toBe('取消查询');

      const abortsBefore = abortSpy.mock.calls.length;
      await wrapper.get('[data-query-cancel]').trigger('click');
      await flushPromises();
      expect(abortSpy.mock.calls.length).toBeGreaterThan(abortsBefore);
      expect(wrapper.find('[data-query-cancel]').exists()).toBe(false);
      expect(wrapper.text()).toContain('清空结果');

      // 切到智能问数点击提问：解析中展示「取消」按钮，点击立即中止解析
      query.setMode('ai');
      await flushPromises();
      const askPromise = query.ask();
      await flushPromises();
      expect(wrapper.find('[data-ai-cancel]').exists()).toBe(true);
      expect(wrapper.text()).toContain('解析中…');
      await wrapper.get('[data-ai-cancel]').trigger('click');
      expect(await askPromise).toStrictEqual({ kind: 'canceled' });
      await flushPromises();
      expect(wrapper.find('[data-ai-cancel]').exists()).toBe(false);
    } finally {
      for (const release of pendingReleases) {
        release();
      }
      abortSpy.mockRestore();
    }
  });
});
