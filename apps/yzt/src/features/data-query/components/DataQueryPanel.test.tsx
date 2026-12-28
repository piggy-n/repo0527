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
});
