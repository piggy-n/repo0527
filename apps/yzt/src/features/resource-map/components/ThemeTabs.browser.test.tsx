import 'element-plus/dist/index.css';
import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { MxPanel } from '@mx/ui';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick, shallowRef, type VNode } from 'vue';
import { buildCatalog } from '@/shared/resource-catalog/catalog';
import { required } from '@/shared/testing/required';
import { type ResourceLayers, useResourceLayers } from '../composables/useResourceLayers';
import { type ResourceSymbols, useResourceSymbols } from '../composables/useResourceSymbols';
import { THEMED_CODE } from '../test-themes';
import { LayerLegend } from './LayerLegend';
import { ResourceLegend } from './ResourceLegend';

// 专题用测试的登记（test-themes.ts），名称换成真实长度的两个和一个比整行还长的，检查换行和省略
vi.mock('../style-registry', async importOriginal => {
  const actual = await importOriginal<typeof import('../style-registry')>();
  const { THEMED_CODE: code, THEMED_STYLE: style } = await import('../test-themes');
  const [stage, tag] = style.themes?.others ?? [];
  if (!stage || !tag) {
    throw new Error('测试的专题登记少了');
  }
  const themes = {
    label: '空间类型',
    others: [
      { ...stage, label: '产业阶段' },
      { ...tag, label: '用来检查省略的一个比整行还要长得多的专题名称' }
    ]
  };
  return {
    ...actual,
    resourceStyle: (item: string) => (item === code ? { ...style, themes } : actual.resourceStyle(item))
  };
});

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };
const CATALOG = buildCatalog([
  { code: null, name: '测试', children: [{ code: THEMED_CODE, name: '产业面', geoType: 'Polygon', yearList: [2026] }] }
]);
// 与页面一致的布局令牌，feature 测试不反向导入 app
const TOKENS = {
  '--space-xs': '4px',
  '--space-sm': '8px',
  '--space-md': '12px',
  '--space-lg': '16px',
  '--space-xl': '24px',
  '--font-size-xs': '12px',
  '--font-size-base': '14px',
  '--font-size-lg': '16px',
  '--font-weight-semibold': '600'
};

// 宽度固定的容器里挂上页面的两个拥有者和要看的组件；浮层的内容区左右各留 16（同 LayerPopover）
function setup(width: number, render: (layers: ResourceLayers, symbols: ResourceSymbols) => VNode) {
  const host = document.body.appendChild(document.createElement('div'));
  host.style.width = `${width}px`;
  const tokens = host.appendChild(document.createElement('style'));
  tokens.textContent = `:root { ${Object.entries(TOKENS).map(([key, value]) => `${key}: ${value};`).join(' ')} }`;
  const Page = defineComponent(() => {
    const map = provideMap({ groups: ['resources'], camera: CAMERA });
    const catalog = shallowRef(CATALOG);
    const symbols = useResourceSymbols({ catalog });
    const layers = useResourceLayers(map, { catalog, tileBase: 'http://localhost/tiles/', symbols });
    layers.add([THEMED_CODE]);
    return () => render(layers, symbols);
  });
  const wrapper = mount(Page, { attachTo: host });
  return {
    wrapper,
    [Symbol.dispose]() {
      wrapper.unmount();
      host.remove();
    }
  };
}

const tabs = () => [...document.querySelectorAll<HTMLElement>('[data-legend-theme]')];

// 专题标签都在容器里：不横向溢出，每个标签的右边不超过一行的右边，名称放不下时省略；字号 12、高 24
function expectFits(scroller: HTMLElement) {
  expect(scroller.scrollWidth).toBe(scroller.clientWidth);
  const row = required(document.querySelector<HTMLElement>('[data-legend-themes]'), '专题标签一行');
  expect(row.scrollWidth).toBe(row.clientWidth);
  const right = row.getBoundingClientRect().right;
  for (const tab of tabs()) {
    const rect = tab.getBoundingClientRect();
    expect(rect.right).toBeLessThanOrEqual(right);
    expect(rect.height).toBe(24);
    expect(getComputedStyle(tab).fontSize).toBe('12px');
  }
  const [base, stage, long] = tabs().map(tab => tab.getBoundingClientRect());
  // 两个常见长度的名称在一行；放不下的换到下一行并省略
  expect(base?.top).toBe(stage?.top);
  expect(long?.top).toBeGreaterThan(stage?.top ?? 0);
  const label = required(tabs()[2]?.firstElementChild, '长名称');
  expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
}

describe('专题标签（真实布局）', () => {
  it.each([320, 280, 240])('%s 像素的右侧"图例"页：标签在子图例上面、缩进同子图例，不横向溢出', async width => {
    using ctx = setup(width, (layers, symbols) => (
      <MxPanel floating headerTone="muted" title="图例" style={{ height: '360px', flex: 'none', ...TOKENS }}>
        {{ default: () => [<ResourceLegend layers={layers} symbols={symbols} />] }}
      </MxPanel>
    ));
    const scroller = required(ctx.wrapper.get('[data-resource-legend]').element.parentElement, '图例的滚动容器');
    expectFits(scroller);
    // 和子图例左对齐
    const first = required(document.querySelector('[data-value] button'), '子图例的第一类').getBoundingClientRect();
    const row = required(document.querySelector('[data-legend-themes]'), '专题标签一行').getBoundingClientRect();
    expect(row.left).toBe(first.left);
    expect(row.bottom).toBeLessThanOrEqual(first.top);

    // 切到产业阶段后照样放得下
    required(tabs()[1], '产业阶段').click();
    await nextTick();
    expect(tabs()[1]?.getAttribute('aria-selected')).toBe('true');
    expectFits(scroller);
  });

  it('300 像素的图层浮层：标签在子图例上面，不横向溢出', () => {
    using ctx = setup(300, (layers, symbols) => (
      <div style={{ boxSizing: 'border-box', width: '300px', padding: '0 16px', overflow: 'auto', ...TOKENS }}>
        <LayerLegend layers={layers} symbols={symbols} code={THEMED_CODE} />
      </div>
    ));
    const scroller = required(ctx.wrapper.element instanceof HTMLElement ? ctx.wrapper.element : null, '浮层的内容区');
    expectFits(scroller);
    const first = required(document.querySelector('[data-value] button'), '子图例的第一类').getBoundingClientRect();
    const row = required(document.querySelector('[data-legend-themes]'), '专题标签一行').getBoundingClientRect();
    expect(row.bottom).toBeLessThanOrEqual(first.top);
  });
});
