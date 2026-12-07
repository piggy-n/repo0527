import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { ElMessage, ElMessageBox, type MessageBoxData } from 'element-plus';
import { createPinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IndicatorApi } from '@/features/monitoring-indicators/api';
import type { IndicatorLeaf, IndicatorTreeNode } from '@/features/monitoring-indicators/indicator-tree';
import { resultLayersOf } from '@/features/monitoring-indicators/result-layers';
import type { SessionGuard } from '@/shared/auth/session-guard';
import { ApiError } from '@/shared/http/errors';
import { required } from '@/shared/testing/required';
import { SpaceMonitoringIndicatorsPage } from './SpaceMonitoringIndicatorsPage';

const leaf = (code: string, name: string, dataId: string | null): IndicatorLeaf => ({
  kind: 'leaf',
  code,
  dataId,
  name,
  disabled: false,
  status: null,
  result: dataId === null ? null : '40.04%',
  reason: null
});

const treeOf = (dataId: string | null): IndicatorTreeNode[] => [
  { kind: 'group', code: 'A', name: '教育便利性', children: [leaf('A-32', '社区小学步行10分钟覆盖率（%）', dataId)] }
];

// 成果数据包：每个用例自己决定返回
const exportResult = vi.fn<IndicatorApi['exportResult']>();

const API: IndicatorApi = {
  fetchTree: source => Promise.resolve(treeOf(source === 'result' ? 'e3472ce215e0420baec22477cb48721b' : null)),
  verifyCalculation: () => Promise.resolve(false),
  startCalculation: () => Promise.resolve(),
  fetchProgress: () => Promise.resolve(null),
  fetchResult: id =>
    Promise.resolve({
      analysisId: id,
      value: '40.04%',
      layers: resultLayersOf([{ key: 'xxp', name: '社区小学', geometry: 'point' }])
    }),
  exportResult: (...args) => exportResult(...args)
};

const GUARD: SessionGuard = { capture: () => 'session', isCurrent: () => true, assertCurrent: () => undefined };

afterEach(() => {
  exportResult.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

// 画布用真实的 MapLibre，jsdom 里创建不出来；这里只看面板，换成空的替身
async function mountPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = mount(SpaceMonitoringIndicatorsPage, {
    props: { api: API, sessionGuard: GUARD },
    global: { plugins: [createPinia(), [VueQueryPlugin, { queryClient }]], stubs: { MapCanvas: true } },
    attachTo: document.body
  });
  await flushPromises();
  return wrapper;
}

const shown = (wrapper: VueWrapper, selector: string) => {
  const element = wrapper.find(selector);
  return element.exists() && element.isVisible();
};

async function check(wrapper: VueWrapper, name: string) {
  const box = required(
    wrapper.findAll('.el-checkbox').find(item => item.isVisible() && item.text() === name),
    `${name} 的复选框`
  );
  await box.get('input').setValue(true);
}

async function startCalculation(wrapper: VueWrapper) {
  vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue('confirm' as MessageBoxData);
  await check(wrapper, '社区小学步行10分钟覆盖率（%）');
  const start = required(
    wrapper.findAll('button').find(button => button.text() === '开始计算'),
    '开始计算按钮'
  );
  await start.trigger('click');
  await flushPromises();
}

const ENTRY = '[aria-label="地图视角"] button[aria-label="行政区边界"]';
// 行政区边界的浮层挂在 body 下
const boundariesPopover = () => {
  const element = document.querySelector('[data-map-options="boundaries"]');
  return element instanceof HTMLElement ? new DOMWrapper(element) : null;
};
const popoverShown = () => boundariesPopover()?.isVisible() === true;
const levelChecked = (label: string) =>
  boundariesPopover()?.get<HTMLInputElement>(`label[aria-label="${label}"] input`).element.checked;
const pressed = (wrapper: VueWrapper) => wrapper.get(ENTRY).attributes('aria-pressed');

const tabNamed = (wrapper: VueWrapper, name: string) =>
  required(
    wrapper.findAll('[role="tab"]').find(item => item.text() === name),
    `${name}页签`
  );

// 记下交给浏览器保存的文件名；jsdom 没有 URL.createObjectURL
function stubSave() {
  const saved: string[] = [];
  class TestURL extends URL {
    static override createObjectURL = () => 'blob:test';
    static override revokeObjectURL = () => undefined;
  }
  vi.stubGlobal('URL', TestURL);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
  return saved;
}

const INDICATOR = '社区小学步行10分钟覆盖率（%）';
const EXPORT = `button[aria-label="导出${INDICATOR}的成果数据包"]`;

describe('SpaceMonitoringIndicatorsPage', () => {
  it('指标后面和成果标题栏都能导出成果数据包：按记录 ID 请求，导出中两处都转圈、不重复，点了不改选择', async () => {
    const saved = stubSave();
    let finish: (() => void) | undefined;
    exportResult.mockImplementation(
      ({ name }) =>
        new Promise(resolve => {
          finish = () => resolve({ blob: new Blob(['zip']), fileName: `${name}.zip` });
        })
    );
    const wrapper = await mountPage();
    await tabNamed(wrapper, '指标展示').trigger('click');
    await check(wrapper, INDICATOR);
    await flushPromises();
    const [inList, inResult] = wrapper.findAll(EXPORT);
    expect(required(inResult, '成果标题栏的导出').element.closest('[data-indicator-result]')).not.toBeNull();
    expect(required(inList, '指标后面的导出').element.closest('[data-indicator-result]')).toBeNull();

    await required(inList, '指标后面的导出').trigger('click');
    expect(exportResult).toHaveBeenCalledTimes(1);
    expect(exportResult.mock.calls[0]?.[0]).toEqual({ id: 'e3472ce215e0420baec22477cb48721b', name: INDICATOR });
    expect(wrapper.findAll(EXPORT).map(button => button.attributes('aria-disabled'))).toEqual(['true', 'true']);
    await required(inResult, '成果标题栏的导出').trigger('click');
    expect(exportResult).toHaveBeenCalledTimes(1);
    // 点导出不会取消勾选，成果还在
    expect(wrapper.find('[data-indicator-result]').exists()).toBe(true);

    finish?.();
    await flushPromises();
    expect(saved).toEqual([`${INDICATOR}.zip`]);
    expect(wrapper.findAll(EXPORT).map(button => button.attributes('aria-disabled'))).toEqual([undefined, undefined]);
  });

  it('导出失败时提示指标名称和后端的原因，可以再点', async () => {
    const error = vi.spyOn(ElMessage, 'error').mockReturnValue({ close: () => undefined });
    exportResult.mockRejectedValue(new ApiError({ kind: 'business', message: '成果数据包不存在' }));
    const wrapper = await mountPage();
    await tabNamed(wrapper, '指标展示').trigger('click');
    await check(wrapper, INDICATOR);
    await flushPromises();
    await wrapper.findAll(EXPORT)[1]?.trigger('click');
    await flushPromises();
    expect(error).toHaveBeenCalledWith(`「${INDICATOR}」导出失败：成果数据包不存在`);
    expect(wrapper.findAll(EXPORT)[1]?.attributes('aria-disabled')).toBeUndefined();
  });

  it('宽屏时指标面板和进度一起显示', async () => {
    const wrapper = await mountPage();
    await startCalculation(wrapper);

    expect(shown(wrapper, '[data-calculation-progress]')).toBe(true);
    expect(wrapper.find('button[aria-label="展开监测指标"]').exists()).toBe(false);
  });

  it('窄屏时开始计算让出左边、显示进度；展开指标面板时进度隐藏，收起后回来', async () => {
    stubNarrow();
    const wrapper = await mountPage();
    // 先收起再展开指标面板：最后操作的是左边
    await wrapper.get('button[aria-label="收起监测指标"]').trigger('click');
    await wrapper.get('button[aria-label="展开监测指标"]').trigger('click');
    await startCalculation(wrapper);

    expect(shown(wrapper, '[data-calculation-progress]')).toBe(true);
    expect(wrapper.find('button[aria-label="展开监测指标"]').exists()).toBe(true);

    await wrapper.get('button[aria-label="展开监测指标"]').trigger('click');
    expect(shown(wrapper, '[data-calculation-progress]')).toBe(false);

    await wrapper.get('button[aria-label="收起监测指标"]').trigger('click');
    expect(shown(wrapper, '[data-calculation-progress]')).toBe(true);
  });

  it('展示页签选中指标后显示成果；切回计算再回来要重新选', async () => {
    const wrapper = await mountPage();
    const tab = (name: string) =>
      required(
        wrapper.findAll('[role="tab"]').find(item => item.text() === name),
        `${name}页签`
      );

    await tab('指标展示').trigger('click');
    await check(wrapper, '社区小学步行10分钟覆盖率（%）');
    await flushPromises();
    expect(wrapper.get('[data-indicator-result]').text()).toContain('40.04%');

    await tab('指标计算').trigger('click');
    expect(wrapper.find('[data-indicator-result]').exists()).toBe(false);
    await tab('指标展示').trigger('click');
    expect(wrapper.find('[data-indicator-result]').exists()).toBe(false);
  });

  describe('行政区边界（ADR 0128）', () => {
    it('入口在控制栏，默认省、市、县界都显示；两个页签都能用，切页签算点外部，浮层关闭（ADR 0146）', async () => {
      const wrapper = await mountPage();
      expect(popoverShown()).toBe(false);

      await wrapper.get(ENTRY).trigger('click');
      expect(pressed(wrapper)).toBe('true');
      await vi.waitFor(() => expect(popoverShown()).toBe(true));
      expect(levelChecked('省界')).toBe(true);
      expect(levelChecked('市界')).toBe(true);
      expect(levelChecked('县界')).toBe(true);

      await tabNamed(wrapper, '指标展示').trigger('click');
      expect(pressed(wrapper)).toBe('false');
      await vi.waitFor(() => expect(popoverShown()).toBe(false));

      await wrapper.get(ENTRY).trigger('click');
      expect(pressed(wrapper)).toBe('true');
      await vi.waitFor(() => expect(popoverShown()).toBe(true));
    });

    it('成果面板里没有重复的入口，也没有单独的工具栏', async () => {
      const wrapper = await mountPage();
      await tabNamed(wrapper, '指标展示').trigger('click');
      await check(wrapper, '社区小学步行10分钟覆盖率（%）');
      await flushPromises();

      const result = wrapper.get('[data-indicator-result]');
      expect(result.text()).not.toContain('行政区');
      expect(result.find('label[aria-label="省界"]').exists()).toBe(false);
      expect(wrapper.findAll('[role="toolbar"]')).toHaveLength(1);
    });

    it('窄屏时点入口让出左边；展开指标面板时浮层隐藏，打开的状态保留', async () => {
      stubNarrow();
      const wrapper = await mountPage();
      await wrapper.get('button[aria-label="收起监测指标"]').trigger('click');
      await wrapper.get('button[aria-label="展开监测指标"]').trigger('click');

      await wrapper.get(ENTRY).trigger('click');
      await vi.waitFor(() => expect(popoverShown()).toBe(true));
      expect(wrapper.find('button[aria-label="展开监测指标"]').exists()).toBe(true);

      await wrapper.get('button[aria-label="展开监测指标"]').trigger('click');
      expect(pressed(wrapper)).toBe('false');
      await vi.waitFor(() => expect(popoverShown()).toBe(false));

      await wrapper.get(ENTRY).trigger('click');
      expect(pressed(wrapper)).toBe('true');
      await vi.waitFor(() => expect(popoverShown()).toBe(true));
    });
  });
});
